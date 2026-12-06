// Agent library → CAD SI documents: turns STEP files an agent put in a person's agent library into ordinary CAD SI
// documents in that person's library folder (a CAD SI folder with library: true), through the CAD server's own API
// (POST /v1/imports, /v1/documents, /v1/folders), exactly as the web app's Import does. No second document system.
//
// - Runs only when the signed-in person asks (POST /studio/library/sync, sent by the web app when File → Open or
//   File → Libraries is used) and only when a file is new or changed. Then it wakes the CAD server; otherwise it doesn't.
// - The agent's bytes stay in R2 cadsi/libraries/<account>/ + library_files. The CAD server keeps its own
//   content-addressed copy of each import inside its workspace, as it does for every Import; nothing is written
//   to cadsi/data/ by this Worker directly.
// - One solid → a part (the import's part code). Several solids → a design with one component per solid, the same
//   source the Import dialog writes for "a component per solid".
// - Never overwrites the person's edits: a replaced file becomes a new revision only if the document's source (code and
//   files) still equals what this Worker last wrote; saving without changing the source is not an edit. If it differs, their document is left alone and the update waits
//   until they take it (then it is a new revision; theirs stays in the document's history). Links in designs pin a
//   revision, so no design changes until it updates the link.
import { store } from "./auth";
import { libraryKey, type LibraryEnv } from "./library";
import { componentsOf } from "./library-source";
import { readLevel, setCadClass } from "./doc-class";

export interface LibraryCadEnv extends LibraryEnv { CAD: DurableObjectNamespace }

export const IMPORTABLE = /\.(step|stp)$/i;
export const FOLDER_NAME = "Agent library";
const PER_CALL = 3;                 // files turned into documents per sync request; the app asks again for the rest
const IMPORT_WAIT_MS = 180_000;
const BUILD_WAIT_MS = 120_000;

type Row = Awaited<ReturnType<ReturnType<typeof store>["cadFiles"]>>[number];
export interface ImportRecord { sha256: string; name: string; filename: string; status: string; error: string | null; solids: number | null; solid_names: string[]; part_code: string }
export interface Doc { id: string; name: string; kind: string; revision: number; code: string; files?: Record<string, string>; deleted_at?: string | null }

/** What a file is now, from the Worker's own records only (no CAD server). */
export function cadState(r: Row): "not_importable" | "new" | "changed" | "current" | "update_waiting" | "failed" {
  if (!IMPORTABLE.test(r.path)) return "not_importable";
  if (r.failed_sha256 === r.sha256) return "failed";
  if (!r.document_id) return "new";
  if (r.imported_sha256 === r.sha256) return "current";
  if (r.waiting_sha256 === r.sha256) return "update_waiting";
  return "changed";
}

export const cadView = (r: Row) => ({
  state: cadState(r), document_id: r.document_id, kind: r.kind, revision: r.revision,
  ...(r.failed_sha256 === r.sha256 && r.error ? { error: r.error } : {}),
});

const stem = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "") || "Imported";

function cad(env: LibraryCadEnv, path: string, init: RequestInit = {}): Promise<Response> {
  const stub = env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> };
  return stub.fetch(new Request(new URL(path, "https://cadsi.internal"), init));
}
export async function cadJson<T>(env: LibraryCadEnv, path: string, method = "GET", body?: unknown): Promise<{ status: number; body: T }> {
  const r = await cad(env, path, body === undefined ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await r.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  if (r.status >= 400 && r.status !== 404) {
    const detail = (parsed as { detail?: unknown } | null)?.detail;
    throw new Error(`CAD server ${method} ${path.split("?")[0]!.replace(/[0-9a-f-]{36}/g, "<id>")}: ${r.status} ${typeof detail === "string" ? detail : ""}`.trim());
  }
  return { status: r.status, body: parsed as T };
}

/** The person's library folder in the CAD workspace: made (and marked library: true) if it isn't there. */
export async function ensureFolder(env: LibraryCadEnv, accountId: string): Promise<string> {
  const known = await store(env).cadFolder(accountId);
  const { body } = await cadJson<{ folders: { id: string; library: boolean }[] }>(env, "/v1/folders");
  const found = known ? body.folders.find((f) => f.id === known) : undefined;
  if (found) {
    if (!found.library) await cadJson(env, `/v1/folders/${found.id}`, "POST", { library: true });
    return found.id;
  }
  const made = await cadJson<{ id: string }>(env, "/v1/folders", "POST", { name: FOLDER_NAME, parent_id: null });
  await store(env).setCadFolder(accountId, made.body.id);
  await cadJson(env, `/v1/folders/${made.body.id}`, "POST", { library: true });
  return made.body.id;
}

/** Uploads the file to the CAD server's Import and waits for its kernel check. */
export async function importFile(env: LibraryCadEnv, accountId: string, r: Row): Promise<ImportRecord> {
  const object = await env.DATA.get(libraryKey(accountId, r.path));
  if (!object) throw new Error("The file is missing from the library.");
  const form = new FormData();
  form.append("file", new File([await object.arrayBuffer()], r.path.slice(r.path.lastIndexOf("/") + 1), { type: "application/octet-stream" }));
  const posted = await cad(env, "/v1/imports", { method: "POST", body: form });
  if (!posted.ok) throw new Error(`The CAD server refused the file (${posted.status}).`);
  let record = await posted.json<ImportRecord>();
  if (record.sha256 !== r.sha256) throw new Error("The CAD server stored different bytes than the library holds.");
  for (const until = Date.now() + IMPORT_WAIT_MS; record.status === "validating"; ) {
    if (Date.now() > until) throw new Error("The CAD server took too long to check the file.");
    await scheduler.wait(600);
    record = (await cadJson<ImportRecord>(env, `/v1/imports/${record.sha256}`)).body;
  }
  if (record.status !== "ready") throw new Error(record.error || "The geometry kernel couldn't read this file.");
  if (!record.solids) throw new Error("No solids in this file.");
  return record;
}

// ---- Document source, as the web app's Import writes it (cad-web state/imports.ts, state/design.ts) ----
const py = (text: string) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
export const RESERVED = new Set(["design", "result", "steve", "params", "components", "links", "cq", "cadquery", "model", "main"]);
export const PYTHON = new Set(["and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from",
  "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield", "none", "true", "false"]);
function componentId(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "c_$1").slice(0, 40) || "component";
  let id = base;
  for (let n = 2; taken.has(id) || RESERVED.has(id) || PYTHON.has(id); n++) id = `${base}_${n}`;
  return id;
}

export function documentSource(record: ImportRecord, name: string): { kind: "part" | "design"; code: string; files: Record<string, string> } {
  // The web app's part form (partCode in state/imports.ts), so the part opens as saved, not edited.
  if ((record.solids ?? 0) <= 1) {
    return { kind: "part", code: `import cadquery as cq\nfrom steve import Model\n\nmodel = Model()\n\nmodel.import_step("imported", ${py(record.sha256)}, name=${py(name)})\n\nresult = model.result()\n`, files: {} };
  }
  const files: Record<string, string> = { "params.py": "# Shared parameters: every component imports what it needs from here.\n" };
  const imports: string[] = [], adds: string[] = [];
  const taken = new Set<string>();
  for (let k = 1; k <= record.solids!; k++) {
    const solid = record.solid_names[k - 1] || `${name} ${k}`;
    const id = componentId(solid, taken);
    taken.add(id);
    files[`components/${id}.py`] = `from steve import Component\nfrom params import *  # noqa: F403\n\n${id} = Component(${py(id)}, name=${py(solid)})\n`
      + `${id}.import_step("import_1", ${py(record.sha256)}, name=${py(solid)}, solids=[${k}])\n`;
    imports.push(`from components.${id} import ${id}`);
    adds.push(`design.add(${id})`);
  }
  const code = `from steve import Design\n${imports.join("\n")}\n\ndesign = Design()\n\n${adds.join("\n")}\nresult = design.result()\n`;
  return { kind: "design", code, files };
}

export interface SyncResult {
  woke_cad: boolean; created: string[]; updated: string[]; waiting: string[]; failed: { path: string; error: string }[]; remaining: number; busy?: boolean;
  classified?: { path: string; classification: string }[]; class_failed?: { path: string; error: string }[];
}

/** Turns the person's new or changed agent-library STEP files into CAD SI documents (a few per call). */
export async function syncLibraryToCad(env: LibraryCadEnv, accountId: string, take: Set<string>): Promise<SyncResult> {
  const result: SyncResult = { woke_cad: false, created: [], updated: [], waiting: [], failed: [], remaining: 0 };
  const rows = await store(env).cadFiles(accountId);
  const todo = rows.filter((r) => { const s = cadState(r); return s === "new" || s === "changed" || (s === "update_waiting" && take.has(r.path)); });
  const wanted = await store(env).libraryClassWanted(accountId);
  if (!todo.length && !wanted.some((w) => rows.some((r) => r.path === w.path && r.document_id))) return result;   // nothing to do: the CAD server stays asleep
  if (!(await store(env).cadLock(accountId, true))) return { ...result, remaining: todo.length, busy: true };
  try {
    result.woke_cad = true;
    if (todo.length) {
      const folderId = await ensureFolder(env, accountId);
      await convert(env, accountId, folderId, todo.slice(0, PER_CALL), take, result);
    }
    await applyWantedClasses(env, accountId, wanted, result);
  } finally { await store(env).cadLock(accountId, false); }
  result.remaining = Math.max(0, todo.length - PER_CALL);
  return result;
}

/** A class asked for with a library file upload (x-cadsi-class), set once the file is a document: through the CAD server's
 *  class route (src/doc-class.ts), with an audit entry naming the token or connection that asked. */
async function applyWantedClasses(env: LibraryCadEnv, accountId: string, wanted: { path: string; classification: string; actor: string }[], result: SyncResult) {
  if (!wanted.length) return;
  const rows = new Map((await store(env).cadFiles(accountId)).map((r) => [r.path, r]));
  for (const w of wanted) {
    const r = rows.get(w.path), level = readLevel(w.classification);
    if (!r?.document_id || !level || level === "invalid") continue;
    const set = await setCadClass(env, { accountId, actor: w.actor, id: r.document_id, level, via: "write_library_file" });
    if (set.ok) { await store(env).libraryClassDone(accountId, w.path, w.classification); (result.classified ??= []).push({ path: w.path, classification: level }); }
    else {
      (result.class_failed ??= []).push({ path: w.path, error: set.message });
      // Refused for good (not a passing CAD outage): don't keep waking CAD to retry it.
      if (set.status !== 502) await store(env).libraryClassDone(accountId, w.path, w.classification);
    }
  }
}

async function convert(env: LibraryCadEnv, accountId: string, folderId: string, todo: Row[], take: Set<string>, result: SyncResult) {
  for (const r of todo) {
    try {
      const record = await importFile(env, accountId, r);
      const outcome = await upsert(env, accountId, folderId, r, record, take.has(r.path));
      result[outcome].push(r.path);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await store(env).cadFailed(accountId, r.path, r.sha256, error);
      result.failed.push({ path: r.path, error });
    }
  }
}

/** Hash of what a document's source is: its code and files, exactly as the CAD server holds them. */
export async function sourceHash(doc: { code: string; files?: Record<string, string> }): Promise<string> {
  const files = Object.fromEntries(Object.entries(doc.files ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const bytes = new TextEncoder().encode(JSON.stringify({ code: doc.code, files }));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A successful preview build of exactly this source, so the document opens as saved (with its model) instead of "Edited",
 * and Open shows its picture. The CAD server is already awake for this sync. null if it doesn't build in time or fails;
 * the document is made without a preview then.
 */
export async function previewBuild(env: LibraryCadEnv, name: string, source: { kind: string; code: string; files: Record<string, string> }): Promise<string | null> {
  try {
    const started = await cadJson<{ id: string; status: string }>(env, "/v1/builds", "POST", { name, kind: source.kind, code: source.code, files: source.files, links: {} });
    let build = started.body;
    for (const until = Date.now() + BUILD_WAIT_MS; build.status === "queued" || build.status === "running"; ) {
      if (Date.now() > until) return null;
      await scheduler.wait(700);
      build = (await cadJson<{ id: string; status: string }>(env, `/v1/builds/${started.body.id}`)).body;
    }
    return build.status === "succeeded" ? build.id : null;
  } catch { return null; }
}

async function upsert(env: LibraryCadEnv, accountId: string, folderId: string, r: Row, record: ImportRecord, taking: boolean): Promise<"created" | "updated" | "waiting"> {
  const file = r.path.slice(r.path.lastIndexOf("/") + 1);
  if (r.document_id) {
    const got = await cadJson<Doc>(env, `/v1/documents/${r.document_id}`);
    const doc = got.status === 200 ? got.body : null;
    if (doc && !doc.deleted_at) {
      const source = documentSource(record, doc.name);
      if (doc.kind === source.kind) {
        // Edited means the SOURCE differs from what this Worker last wrote. A save that left the source alone (new
        // revision number, same code and files) is not an edit, so the agent's file still becomes the next revision.
        const edited = !r.source_hash || (await sourceHash(doc)) !== r.source_hash;
        if (edited && !taking) { await store(env).cadWaiting(accountId, r.path, r.sha256); return "waiting"; }
        const message = edited ? `Agent library update of ${file} (taken over your edits; they stay in history)` : `Agent library update of ${file}`;
        const preview = await previewBuild(env, doc.name, source);
        const saved = await cadJson<Doc>(env, `/v1/documents/${doc.id}`, "PUT", { name: doc.name, kind: source.kind, code: source.code, files: source.files, links: {}, revision: doc.revision, preview_build_id: preview, message: message.slice(0, 200) });
        await store(env).cadRecord(accountId, r.path, doc.id, source.kind, r.sha256, saved.body.revision, await sourceHash(saved.body));
        await store(env).cadDocNote(accountId, doc.id, { name: saved.body.name ?? doc.name, kind: source.kind, revision: saved.body.revision, file_path: r.path, state: "present", checked: true, components: componentsOf(source.code, source.files).map(({ id, name }) => ({ id, name })) });
        return "updated";
      }
      // One solid became several (or the reverse): a document's kind can't change, so it gets a new document and the
      // old one is left as it is (still the person's, still in its folder).
      await store(env).cadRetire(accountId, doc.id, { name: doc.name, kind: doc.kind, revision: doc.revision, file_path: r.path });
    }
  }
  const name = stem(r.path);
  const source = documentSource(record, name);
  const preview = await previewBuild(env, name, source);
  const made = await cadJson<Doc>(env, "/v1/documents", "POST", { name, kind: source.kind, code: source.code, files: source.files, links: {}, preview_build_id: preview, message: `From the agent library (${file})` });
  // Recorded before anything else, so it is hidden from other people from the start.
  await store(env).cadRecord(accountId, r.path, made.body.id, source.kind, r.sha256, made.body.revision, await sourceHash(made.body));
  await store(env).cadDocNote(accountId, made.body.id, { name: made.body.name ?? name, kind: source.kind, revision: made.body.revision, file_path: r.path, state: "present", checked: true, components: componentsOf(source.code, source.files).map(({ id, name }) => ({ id, name })) });
  await cadJson(env, `/v1/documents/${made.body.id}/folder`, "POST", { folder_id: folderId });
  return "created";
}
