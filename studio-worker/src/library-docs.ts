// Agent API: the documents an agent's library files were absorbed as (CAD SI Parts and Designs in the "Agent library" folder).
//
// Routes (all under /api/v1/agent/library, agent token only; "wakes CAD" says whether the call reaches the CAD server):
//   GET    documents[?path=<library path>][&refresh=1]  list absorbed documents, including those whose library file was
//                                                        already deleted (file.exists false). Worker records only, no CAD wake;
//                                                        refresh=1 asks CAD (WAKES CAD). With path=, also says whether that
//                                                        file is absorbed yet, pending, or why not (the absorb receipt).
//   GET    documents/folders                            folders a document can be moved to (WAKES CAD)
//   POST   documents/folders          {name, parent_id?|parent_path?}   a subfolder inside this account's own library folder
//                                                        (default parent: the library folder); an existing one of that
//                                                        name is returned, not duplicated              (WAKES CAD)
//   GET    documents/<id>[?refresh=1]                   one document (records; refresh=1 WAKES CAD)
//   GET    documents/<id>/source                        read-back: source, components, links, joints, pinned revisions, class (WAKES CAD)
//   GET    documents/<id>?class=1                       also the current security class (WAKES CAD)
//   GET    documents/<id>/class, POST documents/<id>/class {classification}   read / set public, internal or confidential,
//                                                        through the CAD server's class route, with an audit entry (WAKES CAD)
//   "classification" on POST documents and POST absorb  sets the class of what was made (only when the owner asked)
//   POST   documents/<id>/rename      {name}            new revision, same source (WAKES CAD)
//   POST   documents/<id>/move        {folder_id|folder_path}                                 (WAKES CAD)
//   POST   documents/<id>/revisions   {source|from_file, links?, ...}   update in place: a new revision of THIS document
//                                                                                          (WAKES CAD; runs a build check)
//   POST   documents/<id>/pins        {pins: "latest"|{instance: "latest"|revision}, expected_revision?, message?}
//                                   pin linked parts/assemblies; same source; a build always runs (geometry can change)
//   DELETE documents/<id>                               moves it to CAD SI Trash                (WAKES CAD)
//   POST   links/resolve              {names?, links?, source?}   resolve `from links import` names to documents (WAKES CAD)
//   POST   documents                  {name, source, kind?, links?, folder_*?}  create a Part/Design from source (WAKES CAD)
//   POST   absorb                     {folder, ...}   absorb a library source folder (main.py [+ params.py, components/])
//                                                    into a new document, or a revision of the one it became   (WAKES CAD)
//   GET    documents/<id>/docs[/<path>]                 the document's /docs tree files (STE-55; WAKES CAD)
//   PUT    documents/<id>/docs/<path>, POST documents/<id>/docs {files}   store docs, checked by the docs build (WAKES CAD)
//   PUT    files/<path> (library.ts)                    stores the file; the reply carries an absorb receipt (never wakes CAD)
//
// Rules (all enforced here, tested in test/library_docs_test.mjs):
// - Token only; this file never sees a request that library.ts has not already authenticated. The account id comes from the
//   token and nothing else. A document is "the account's" only if the Worker's own records say its library absorbed it
//   (AuthStore.cadOwnsDocument); any other id, including another account's, answers the same 404.
// - Each change names exactly one document by id in the URL, sends only requests for that id to the CAD server, and
//   never touches any other document. Optional expected_name / expected_revision refuse the change if the document is no
//   longer what the caller saw.
// - The list and a single GET answer from the Worker's records and do NOT wake CAD (refresh=1 asks CAD, and says so).
//   Read-back, link resolution and every change reach the CAD server (read-back and resolution only read it); changes run
//   one at a time per account (the same lock as the library sync).
// - Absorbing a library file into a document is asynchronous and is NOT done by uploading: it happens when the signed-in
//   person next opens CAD SI (library sync). The receipt on PUT says pending vs absorbed.
// - CAD SI has no hard delete of documents: DELETE moves to Trash, where the person can restore it.
// - Deleting a library FILE (library.ts) never deletes its document; the file-delete reply says where the document stands.
// - Links are only ever pinned to this account's own absorbed documents, by exact document name or id. No alias is guessed:
//   the caller names the alias (`links: {"rail": "NGP Acc Rail revJ"}`) or the import name must equal a document name.
//
// STE-47/53 (Design/Part source): agent source is checked for the engine's file layout and kind only (library-check.ts; never
// run, imported or evaluated in the Worker; the hosted build decides what is accepted), its
// links resolved to this account's documents, then built on the hosted CAD SI build, and only then created (POST documents,
// POST absorb) or added as a revision (documents/<id>/revisions with source, POST absorb on a folder that already became a
// document). A refusal lists every problem with file, line, code, what and why; nothing is created or changed.
// - `documentView()` is the one place a document's public shape is built; `owned()` is the one ownership check.
import { store } from "./auth";
import { libraryPath, libraryKey } from "./library";
import { IMPORTABLE, PYTHON, RESERVED, cadJson, cadState, documentSource, ensureFolder, importFile, sourceHash, type Doc, type LibraryCadEnv } from "./library-cad";
import { componentsOf, jointsOf, linkImports } from "./library-source";
import { buildProblems, checkAgentSource, engineFile, type LinkUse, type Problem } from "./library-check";
import { INVALID_CLASS, cadClassOf, classLabel, classReply, readLevel, setCadClass, type ClassLevel } from "./doc-class";
import { folderTree, roleOf, scopeFor, treeChanged, type ShareEnv } from "./shares";
import { handleMetadata } from "./library-meta";
import { handleComments } from "./library-comments";
import { handleDocMaterial, materialsView } from "./library-material";
import { AGENT_COST_ACTIONS, handleAgentCosts } from "./private-costs";
import { sweepGrants } from "./confidential";
import { handleAgentChecks } from "./checks";

const DOCS = "/api/v1/agent/library/documents";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME_MAX = 120;
const SOURCE_BODY_MAX = 6 * 1024 * 1024;

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: HeadersInit = {}) =>
  json({ detail: { code, message, ...extra } }, status, headers);

interface Folder { id: string; name: string; parent_id: string | null; library?: boolean }
interface Pin { document_id: string; revision: number; component?: string }
interface CadDoc extends Doc { folder_id?: string | null; links?: Record<string, Pin>; preview_build_id?: string | null }
interface Snapshot { docs: Map<string, CadDoc>; trashed: Map<string, CadDoc>; folders: Folder[] }
type Record_ = Awaited<ReturnType<ReturnType<typeof store>["cadDocuments"]>>[number];

const stem = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);

/** Everything the CAD server holds that these routes need, read without touching anyone's "open document" (list endpoints only). */
async function snapshot(env: LibraryCadEnv): Promise<Snapshot> {
  const docs = new Map<string, CadDoc>();
  for (let offset = 0, page = 0; page < 500; page++, offset += 100) {
    const got = await cadJson<{ documents: CadDoc[] }>(env, `/v1/documents?limit=100&offset=${offset}`);
    const list = got.body?.documents ?? [];
    for (const d of list) docs.set(d.id, d);
    if (list.length < 100) break;
  }
  const trash = await cadJson<{ documents: CadDoc[] }>(env, "/v1/trash");
  const trashed = new Map((trash.body?.documents ?? []).map((d) => [d.id, d]));
  const folders = (await cadJson<{ folders: Folder[] }>(env, "/v1/folders")).body?.folders ?? [];
  return { docs, trashed, folders };
}

function folderPath(folders: Folder[], id: string | null | undefined): string | null {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parts: string[] = [];
  for (let at = id ?? null, n = 0; at; n++) {
    const f = byId.get(at);
    if (!f || n > 16) return null;
    parts.unshift(f.name);
    at = f.parent_id;
  }
  return parts.length ? parts.join("/") : null;
}

/** Folders that belong to other accounts' agent libraries, with everything inside them: never a target. */
async function foreignFolders(env: LibraryCadEnv, accountId: string, folders: Folder[]): Promise<Set<string>> {
  const hidden = new Set((await store(env).cadForeign(accountId)).folders);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) if (f.parent_id && hidden.has(f.parent_id) && !hidden.has(f.id)) { hidden.add(f.id); grew = true; }
  }
  return hidden;
}

const componentsFor = (d: { code?: string; files?: Record<string, string> }) => componentsOf(d.code ?? "", d.files).map(({ id, name }) => ({ id, name }));

/** A document's public shape. `live` is what the CAD server said just now (refresh), if it was asked. */
function documentView(r: Record_, live?: { snap: Snapshot }) {
  let name = r.name, kind = r.kind, revision = r.revision, state = r.state, folderId = r.folder_id;
  let source = "worker_records", at = r.checked_at;
  let components: { id: string; name: string | null }[] | null = r.components;
  if (live) {
    const d = live.snap.docs.get(r.id) ?? live.snap.trashed.get(r.id);
    if (d) { components = componentsFor(d); name = d.name; kind = d.kind; revision = d.revision; folderId = d.folder_id ?? null; state = live.snap.trashed.has(r.id) ? "in_trash" : "present"; }
    else state = "missing";
    source = "cad"; at = Date.now();
  }
  const folders = live?.snap.folders;
  return {
    id: r.id,
    name: name ?? (r.file_path ? stem(r.file_path) : null),
    ...(name === null ? { name_from: r.file_path ? "file_name" : "unknown" } : {}),
    kind, revision,
    components,                              // [{id, name}] declared in the source; null = not known yet (read documents/<id>/source)
    state,                                   // present | in_trash | missing (CAD SI no longer has it)
    ...(folders ? { folder: folderId ? { id: folderId, path: folderPath(folders, folderId) } : null } : {}),
    file: r.file_path ? { path: r.file_path, exists: r.file_exists } : null,
    checked: { source, at: iso(at) },        // worker_records = what this Worker last saw; cad = asked CAD just now
  };
}

/** Records of this account's documents, optionally refreshed from the CAD server (which wakes it). */
async function records(env: LibraryCadEnv, accountId: string, refresh: boolean) {
  let rows = await store(env).cadDocuments(accountId);
  let snap: Snapshot | undefined;
  if (refresh) {
    snap = await snapshot(env);
    for (const r of rows) {
      const d = snap.docs.get(r.id) ?? snap.trashed.get(r.id);
      await store(env).cadDocNote(accountId, r.id, d
        ? { name: d.name, kind: d.kind, revision: d.revision, folder_id: d.folder_id ?? null, state: snap.trashed.has(r.id) ? "in_trash" : "present", checked: true, components: componentsFor(d) }
        : { state: "missing", checked: true });
    }
    rows = await store(env).cadDocuments(accountId);
  }
  return { rows, snap };
}

const owned = (env: LibraryCadEnv, accountId: string, id: string) => store(env).cadOwnsDocument(accountId, id);
const notYours = () => err(404, "not_found", "No such document in your agent library.");

async function readBody(request: Request, cap = 16 * 1024): Promise<{ body: Record<string, unknown> } | { error: Response }> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) {
    return (request.headers.get("content-length") ?? "0") === "0" && !request.body ? { body: {} } : { error: err(415, "json_required", "Send a JSON body (content-type: application/json).") };
  }
  const text = await request.text();
  if (text.length > cap) return { error: err(413, "too_large", `The request is too large (at most ${cap} characters).`) };
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return { body: v as Record<string, unknown> };
  } catch { return { error: err(400, "invalid_json", "Send a JSON object.") }; }
}

/** Optional guards: refuse if the document is no longer what the caller saw. */
function expectations(body: Record<string, unknown>, doc: CadDoc): Response | null {
  if (body.expected_name !== undefined && body.expected_name !== doc.name) return err(409, "changed", "The document's name is not what you expected; nothing was changed.", { name: doc.name });
  if (body.expected_revision !== undefined && body.expected_revision !== doc.revision) return err(409, "changed", "The document's revision is not what you expected; nothing was changed.", { revision: doc.revision });
  return null;
}

const refusedByCad = (e: unknown) => {
  const message = e instanceof Error ? e.message.slice(0, 300) : "The CAD server refused the change.";
  if (/: 409\b/.test(message)) return err(409, "changed", "The document changed while it was being changed; nothing was changed. Read it again and retry.");
  return err(502, "cad_refused", message);
};

/** Run a create/absorb with an optional "classification" (checked first: an invalid class creates nothing), then set the
 *  class of the document it made or revised, through the CAD server's class route, with an audit entry. */
async function withClass(request: Request, env: LibraryCadEnv, accountId: string, actor: string, via: string, run: (r: Request) => Promise<Response>): Promise<Response> {
  let level: ClassLevel | undefined;
  try {
    const peek = await request.clone().json<Record<string, unknown>>();
    const l = peek && typeof peek === "object" ? readLevel(peek.classification) : undefined;
    if (l === "invalid") return err(400, "invalid_class", INVALID_CLASS);
    level = l;
  } catch { /* not JSON: the handler answers that */ }
  const res = await run(request);
  if (!level || (res.status !== 200 && res.status !== 201)) return res;
  const body = await res.json<Record<string, unknown>>();
  const id = (body.document as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string" || !UUID.test(id)) return json(body, res.status);
  const set = await setCadClass(env, { accountId, actor, id, level, via });
  return json({ ...body, ...classReply(set) }, res.status);
}

/** The account's role for one of its documents: a Reviewer (or no access) can't change its class. */
async function documentRole(env: LibraryCadEnv, accountId: string, id: string) {
  const email = (await store(env).accountEmail(accountId)) ?? "";
  const shareEnv = env as unknown as ShareEnv;
  return roleOf("d", id, await scopeFor(shareEnv, { id: accountId, email, name: "" }), await folderTree(shareEnv));
}

async function handleClass(request: Request, env: LibraryCadEnv, accountId: string, actor: string, id: string): Promise<Response> {
  if (request.method === "GET") {
    const info = await cadClassOf(env, id);
    if (!info) return err(502, "cad_refused", "The CAD server couldn't say this document's class.");
    return json({ document_id: id, ...info, unclassified_counts_as: "confidential", woke_cad: true });
  }
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.", {}, { allow: "GET, POST" });
  const parsed = await readBody(request);
  if ("error" in parsed) return parsed.error;
  const level = readLevel(parsed.body.classification);
  if (!level || level === "invalid") return err(400, "invalid_class", INVALID_CLASS);
  const role = await documentRole(env, accountId, id);
  if (role === "reviewer") return err(403, "reviewer", "You're a Reviewer here, so this document's class can't be changed. Nothing was changed.");
  if (role !== "owner" && role !== "editor") return notYours();
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
  try {
    const set = await setCadClass(env, { accountId, actor, id, level, via: "set_document_class" });
    if (!set.ok) return err(set.status, set.code, set.message);
    return json({ document_id: id, classification: set.classification.classification, previous: classLabel(set.previous), audited: true, woke_cad: true });
  } finally { await store(env).cadLock(accountId, false); }
}

export async function handleAgentDocuments(request: Request, env: LibraryCadEnv, accountId: string, path: string, actor = "agent", scope = ""): Promise<Response> {
  const method = request.method, url = new URL(request.url);
  const rest = path.slice(DOCS.length).replace(/^\//, "");
  const parts = rest === "" ? [] : rest.split("/");
  const refresh = /^(1|true|yes)$/i.test(url.searchParams.get("refresh") ?? "");

  if (parts.length === 0) {
    if (method === "POST") return withClass(request, env, accountId, actor, "create_document", (r) => createFromRequest(r, env, accountId));
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET to list documents or POST to create one from Design/Part source.", {}, { allow: "GET, POST" });
    const wanted = url.searchParams.get("path");
    let filePath: string | null = null;
    if (wanted !== null) {
      const checked = libraryPath(encodeURIComponent(wanted).replace(/%2F/g, "/"));
      if ("error" in checked) return err(400, "invalid_path", checked.error);
      filePath = checked.path;
    }
    const { rows, snap } = await records(env, accountId, refresh);
    const documents = rows.filter((r) => filePath === null || r.file_path === filePath).map((r) => documentView(r, snap ? { snap } : undefined))
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id));
    return json({
      documents, count: documents.length, checked: refresh ? "cad" : "worker_records", woke_cad: refresh,
      ...(filePath !== null ? { file: { path: filePath, absorb: await absorbReceipt(env, accountId, filePath) } } : {}),
    });
  }
  if (parts.length === 1 && parts[0] === "folders") {
    if (method === "POST") return createFolder(request, env, accountId);
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET to list folders or POST to make one in your library folder.", {}, { allow: "GET, POST" });
    const snap = await snapshot(env);
    const hidden = await foreignFolders(env, accountId, snap.folders);
    const folders = snap.folders.filter((f) => !hidden.has(f.id)).map((f) => ({ id: f.id, name: f.name, path: folderPath(snap.folders, f.id), parent_id: f.parent_id, library: !!f.library }));
    return json({ folders, root: "folder_id null moves a document to the top level", woke_cad: true });
  }
  const id = parts[0]!;
  if (!UUID.test(id)) return notYours();
  const action = parts[1];
  if (action === "project-share" && parts.length === 2) {   // Project share (src/project-share.ts): this document and every document it links
    if (!(await owned(env, accountId, id))) return notYours();
    const { handleProjectShareAgent } = await import("./project-share");
    return handleProjectShareAgent(request, env as unknown as Parameters<typeof handleProjectShareAgent>[1], accountId, scope, id);
  }
  if (action === "docs") return handleDocumentDocs(request, env, accountId, id, parts.slice(2).join("/"));
  if (action !== undefined && AGENT_COST_ACTIONS.includes(action)) {   // Private costs (src/private-costs.ts): scopes + confidential access
    if (!(await owned(env, accountId, id))) return notYours();
    try { return await handleAgentCosts(request, env, accountId, scope, id, action, parts.slice(2)); } catch (e) { return refusedByCad(e); }
  }
  if (action === "comments") {   // The Comments panel's threads, for an agent to read, answer and resolve (src/library-comments.ts)
    if (!(await owned(env, accountId, id))) return notYours();
    try { return await handleComments(request, env, accountId, id, parts.slice(2), await documentRole(env, accountId, id)); } catch (e) { return refusedByCad(e); }
  }
  if (parts.length > 2 || (action !== undefined && !["rename", "move", "source", "revisions", "pins", "class", "metadata", "material", "checks"].includes(action))) return err(404, "not_found", "Unknown agent API path.");
  if (action === "checks") {   // Saved checks people pinned in the app (src/checks.ts): read only, Worker + AuthStore
    if (!(await owned(env, accountId, id))) return notYours();
    return handleAgentChecks(request, env as unknown as Parameters<typeof handleAgentChecks>[1], id, parts.slice(2));
  }
  if (action === "metadata") {   // Part number and Description (src/library-meta.ts)
    if (!(await owned(env, accountId, id))) return notYours();
    try { return await handleMetadata(request, env, accountId, id, await documentRole(env, accountId, id)); } catch (e) { return refusedByCad(e); }
  }
  if (action === "material") {   // A Part's or a Design component's material: the model.material statement (src/library-material.ts)
    if (!(await owned(env, accountId, id))) return notYours();
    try {
      return await handleDocMaterial(request, env, accountId, id, await documentRole(env, accountId, id), {
        buildCheck: (e, name, kind, code, files, links) => buildCheck(e, name, kind, code, files, links as Record<string, Pin>),
        note: async (e, a, docId, saved) => { await store(e).cadDocNote(a, docId, { name: saved.name, revision: saved.revision, kind: saved.kind, components: componentsFor(saved), state: "present", checked: true }); },
      });
    } catch (e) { return refusedByCad(e); }
  }
  if (action === "class") {
    if (!(await owned(env, accountId, id))) return notYours();
    try { return await handleClass(request, env, accountId, actor, id); } catch (e) { return refusedByCad(e); }
  }

  if (action === undefined && method === "GET") {
    if (!(await owned(env, accountId, id))) return notYours();
    const { rows, snap } = await records(env, accountId, refresh);
    const row = rows.find((r) => r.id === id);
    if (!row) return notYours();
    const withClassInfo = /^(1|true|yes)$/i.test(url.searchParams.get("class") ?? "");
    const info = withClassInfo ? await cadClassOf(env, id) : null;
    const withMeta = /^(1|true|yes)$/i.test(url.searchParams.get("metadata") ?? "");   // Part number and Description (wakes CAD)
    const meta = withMeta ? await handleMetadata(new Request(request.url, { method: "GET" }), env, accountId, id, null).then((r) => r.json<Record<string, unknown>>()).catch(() => null) : null;
    const materials = withMeta ? await materialsView(env, accountId, id).catch(() => null) : null;   // model.material of the Part / own components / linked instances
    return json({ document: documentView(row, snap ? { snap } : undefined), ...(materials ? { materials } : {}), ...(withClassInfo ? { classification: classLabel(info), class_detail: info } : {}),
      ...(meta && "part_number" in meta ? { part_number: meta.part_number, description: meta.description, instance_properties: meta.instance_properties,
        ...(meta.linked_instances ? { linked_instances: meta.linked_instances, linked_note: meta.linked_note } : {}), ...(meta.ignored_linked_overrides ? { ignored_linked_overrides: meta.ignored_linked_overrides } : {}) } : {}), woke_cad: refresh || withClassInfo || withMeta });
  }
  if (action === "source") {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
    if (!(await owned(env, accountId, id))) return notYours();
    try { return await readSource(env, accountId, id); } catch (e) { return refusedByCad(e); }
  }
  const allowed = action === undefined ? "GET, DELETE" : "POST";
  if (method !== (action === undefined ? "DELETE" : "POST")) return err(405, "method_not_allowed", `Use ${allowed}.`, {}, { allow: allowed });

  // ---- A change: one named document, one account. ----
  if (!(await owned(env, accountId, id))) return notYours();
  const parsed = await readBody(request, action === "revisions" ? SOURCE_BODY_MAX : undefined);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
  try {
    const snap = await snapshot(env);
    const live = snap.docs.get(id), inTrash = snap.trashed.get(id);
    const doc = live ?? inTrash;
    if (!doc) {
      await store(env).cadDocNote(accountId, id, { state: "missing", checked: true });
      return err(404, "document_gone", "CAD SI no longer has this document, so nothing was changed.");
    }
    const mismatch = expectations(body, doc);
    if (mismatch) return mismatch;
    if (action === "rename") return await renameDocument(env, accountId, id, doc, !!inTrash, body);
    if (action === "move") { const moved = await moveDocument(env, accountId, id, doc, !!inTrash, snap, body); if (moved.ok) await sweepGrants(env); return moved; }
    if (action === "revisions") return await reviseDocument(env, accountId, id, doc, !!inTrash, snap, body);
    if (action === "pins") return await pinLinks(env, accountId, id, doc, !!inTrash, snap, body);
    return await deleteDocument(env, accountId, id, doc, !!inTrash, snap, body);
  } catch (e) {
    return refusedByCad(e);
  } finally { await store(env).cadLock(accountId, false); }
}

async function view(env: LibraryCadEnv, accountId: string, id: string, snap?: Snapshot) {
  const row = (await store(env).cadDocuments(accountId)).find((r) => r.id === id)!;
  return documentView(row, snap ? { snap } : undefined);
}

async function renameDocument(env: LibraryCadEnv, accountId: string, id: string, doc: CadDoc, trashed: boolean, body: Record<string, unknown>): Promise<Response> {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return err(400, "invalid_name", `Send "name" as text of 1 to ${NAME_MAX} characters, without control characters.`);
  if (trashed) return err(409, "in_trash", "The document is in CAD SI Trash; it can't be renamed there. Nothing was changed.");
  if (name === doc.name) return json({ changed: false, document: await view(env, accountId, id) });
  // CAD SI has no rename call: a rename is the web app's own way, a new revision with the same code, files and links.
  const saved = await cadJson<CadDoc>(env, `/v1/documents/${id}`, "PUT", {
    name, kind: doc.kind, code: doc.code, files: doc.files ?? {}, links: doc.links ?? {}, revision: doc.revision,
    preview_build_id: doc.preview_build_id ?? null, message: `Renamed from "${doc.name}" by the agent library API`.slice(0, 200),
  });
  if (saved.status !== 200 || saved.body?.id !== id || saved.body.name !== name) return err(502, "cad_refused", "The CAD server did not rename the document; nothing else was changed.");
  await store(env).cadDocNote(accountId, id, { name: saved.body.name, revision: saved.body.revision, kind: saved.body.kind, checked: true });
  return json({ changed: true, previous_name: doc.name, document: await view(env, accountId, id) });
}

async function moveDocument(env: LibraryCadEnv, accountId: string, id: string, doc: CadDoc, trashed: boolean, snap: Snapshot, body: Record<string, unknown>): Promise<Response> {
  if (trashed) return err(409, "in_trash", "The document is in CAD SI Trash; it can't be moved there. Nothing was changed.");
  const picked = await targetFolder(env, accountId, snap, body, true);
  if (picked instanceof Response) return picked;
  const target = picked.id;
  const from = doc.folder_id ?? null;
  if (from === target) return json({ changed: false, document: await view(env, accountId, id, snap) });
  const moved = await cadJson<{ document_id: string; folder_id: string | null }>(env, `/v1/documents/${id}/folder`, "POST", { folder_id: target });
  if (moved.status !== 200 || moved.body?.document_id !== id || (moved.body.folder_id ?? null) !== target) return err(502, "cad_refused", "The CAD server did not move the document; nothing else was changed.");
  await store(env).cadDocNote(accountId, id, { folder_id: target, checked: true });
  const after: Snapshot = { ...snap, docs: new Map(snap.docs).set(id, { ...doc, folder_id: target }) };
  return json({ changed: true, from_folder: from ? { id: from, path: folderPath(snap.folders, from) } : null, document: await view(env, accountId, id, after) });
}

async function deleteDocument(env: LibraryCadEnv, accountId: string, id: string, doc: CadDoc, trashed: boolean, snap: Snapshot, body: Record<string, unknown>): Promise<Response> {
  if (trashed) return err(409, "already_in_trash", "The document is already in CAD SI Trash. Nothing was changed.");
  const users = [...snap.docs.values()].filter((d) => d.id !== id && Object.values(d.links ?? {}).some((l) => l?.document_id === id));
  if (users.length && body.allow_in_use !== true) {
    return err(409, "in_use", `${users.length} other document${users.length === 1 ? " links" : "s link"} to this one, so it was not deleted. Send {"allow_in_use": true} to move it to Trash anyway; those documents are not changed.`,
      { used_by: users.slice(0, 20).map((d) => ({ name: d.name, kind: d.kind })) });
  }
  const done = await cadJson<{ moved?: { document?: { id?: string } }[]; skipped?: { reason?: string }[] }>(env, "/v1/trash", "POST", { ids: [id] });
  const moved = done.body?.moved ?? [];
  if (done.status !== 200 || moved.length !== 1 || moved[0]?.document?.id !== id) {
    return err(409, "not_deleted", `CAD SI did not move the document to Trash${done.body?.skipped?.[0]?.reason ? `: ${done.body.skipped[0].reason}` : ""}. Nothing was changed.`);
  }
  await store(env).cadDocNote(accountId, id, { state: "in_trash", checked: true });
  return json({
    deleted: true,
    where: "CAD SI Trash",
    recoverable: "The person can restore it from Trash in CAD SI. There is no permanent delete here.",
    library_file: "not touched",
    document: await view(env, accountId, id, { ...snap, docs: new Map([...snap.docs].filter(([k]) => k !== id)), trashed: new Map(snap.trashed).set(id, doc) }),
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Absorb receipt (for the PUT reply and ?path= listings). Records only: it never wakes CAD.

const ABSORB_HOW = "A library file becomes a CAD SI document when the signed-in person next opens CAD SI (File → Open or Libraries). "
  + "Uploading does not create the document and does not wake the CAD server.";

/** What became (or will become) of a library file as a CAD SI document, from the Worker's records. */
export async function absorbReceipt(env: LibraryCadEnv, accountId: string, filePath: string) {
  const row = await store(env).cadFileRow(accountId, filePath);
  const how_to_read = `GET /api/v1/agent/library/documents?path=${encodeURIComponent(filePath).replace(/%2F/g, "/")} (answers from records, no CAD wake)`;
  const base = { woke_cad: false, how_to_read };
  if (!row) return { status: "not_stored", reason: "That path is not in your library.", document: null, ...base };
  if (/\.py$/i.test(filePath)) return sourceReceipt(env, accountId, filePath, base);
  const state = cadState(row);
  const doc = row.document_id ? (await store(env).cadDocuments(accountId)).find((d) => d.id === row.document_id) : undefined;
  const document = doc ? documentView(doc) : null;
  switch (state) {
    case "not_importable":
      return { status: "not_absorbed", reason: "Only STEP files (.step, .stp) and Design/Part source folders (main.py, params.py, components/<id>.py) become CAD SI documents. This file is stored in your library only.", document: null, ...base };
    case "failed":
      return { status: "failed", reason: row.error || "The CAD server could not read this file.", document, ...base };
    case "current":
      return { status: "absorbed", document, ...base };
    case "update_waiting":
      return { status: "update_waiting", reason: "The document was edited in CAD SI after it was last written from this file, so the new file waits until the person takes it.", document, ...base };
    case "changed":
      return { status: "pending", reason: ABSORB_HOW, document, will_update_in_place: !!document, ...base };
    default:
      return { status: "pending", reason: ABSORB_HOW, document: null, ...base };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Read-back: documents/<id>/source (WAKES CAD: reads only, no changes)

async function readSource(env: LibraryCadEnv, accountId: string, id: string): Promise<Response> {
  const snap = await snapshot(env);
  const doc = snap.docs.get(id) ?? snap.trashed.get(id);
  if (!doc) {
    await store(env).cadDocNote(accountId, id, { state: "missing", checked: true });
    return err(404, "document_gone", "CAD SI no longer has this document.");
  }
  const mine = new Set((await store(env).cadDocuments(accountId)).map((r) => r.id));
  const inTrash = snap.trashed.has(id);
  await store(env).cadDocNote(accountId, id, { name: doc.name, kind: doc.kind, revision: doc.revision, folder_id: doc.folder_id ?? null, state: inTrash ? "in_trash" : "present", components: componentsFor(doc), checked: true });
  const links = Object.entries(doc.links ?? {}).map(([alias, pin]) => {
    const target = snap.docs.get(pin.document_id) ?? snap.trashed.get(pin.document_id);
    const yours = mine.has(pin.document_id);
    return {
      alias, document_id: pin.document_id, pinned_revision: pin.revision, ...(pin.component ? { component: pin.component } : {}),
      in_your_agent_library: yours,
      // Names and revisions of a document outside this account's library are not shown.
      name: yours ? target?.name ?? null : null, kind: yours ? target?.kind ?? null : null,
      latest_revision: yours ? target?.revision ?? null : null, up_to_date: yours && target ? target.revision === pin.revision : null,
      ...(yours && snap.trashed.has(pin.document_id) ? { trashed: true } : {}), ...(yours && !target ? { missing: true } : {}),
    };
  });
  const imports = linkImports(doc.code, doc.files);
  const { joints, couplings } = jointsOf(doc.code, doc.files);
  const info = await cadClassOf(env, id);
  return json({
    revision: doc.revision,               // the revision this source is; send it as expected_revision to update
    classification: classLabel(info),   // unclassified counts as confidential
    document: await view(env, accountId, id, snap),
    source: { code: doc.code, files: doc.files ?? {} },
    components: componentsOf(doc.code, doc.files),
    links,
    pinned_revisions: Object.fromEntries(Object.entries(doc.links ?? {}).map(([alias, pin]) => [alias, pin.revision])),
    link_imports: imports.map((i) => ({ name: i.name, files: i.files, bound: i.name in (doc.links ?? {}) })),
    joints, couplings,
    derived: "components, joints, couplings and link imports are read from the source text as written; no build was run, so a joint made by a loop or helper may be missing.",
    woke_cad: true,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Link resolution: names → this account's absorbed documents, pinned. (WAKES CAD: reads only)

interface Target { id: string; doc: CadDoc; trashed: boolean }
interface Resolved { requested: string; alias: string | null; document_id: string; name: string; kind: string; revision: number; latest_revision: number; component?: string }
interface Failed { requested: string; reason: string; message: string; candidates?: { document_id: string; revision: number }[] }
interface Want { requested: string; alias: string | null; spec: unknown; from?: string[] }

async function ownedTargets(env: LibraryCadEnv, accountId: string, snap: Snapshot): Promise<Map<string, Target>> {
  const out = new Map<string, Target>();
  for (const r of await store(env).cadDocuments(accountId)) {
    const live = snap.docs.get(r.id), gone = snap.trashed.get(r.id);
    if (live || gone) out.set(r.id, { id: r.id, doc: (live ?? gone)!, trashed: !live });
  }
  return out;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function resolveWants(wants: Want[], targets: Map<string, Target>): { resolved: Resolved[]; failed: Failed[] } {
  const resolved: Resolved[] = [], failed: Failed[] = [];
  const seenAlias = new Map<string, string>();
  for (const w of wants) {
    const fail = (reason: string, message: string, candidates?: Failed["candidates"]) => failed.push({ requested: w.requested, reason, message, ...(candidates ? { candidates } : {}) });
    if (w.requested === "*") { fail("wildcard_import", "`from links import *` can't be resolved: import each link by name."); continue; }
    if (w.alias !== null) {
      if (!IDENT.test(w.alias) || PYTHON.has(w.alias.toLowerCase()) || RESERVED.has(w.alias)) { fail("invalid_alias", `"${w.alias}" can't be used as a name in \`from links import\` (it must be a Python identifier that is not reserved).`); continue; }
    }
    let spec = w.spec, revision: unknown, component: unknown;
    if (spec !== null && typeof spec === "object" && !Array.isArray(spec)) {
      const o = spec as Record<string, unknown>;
      revision = o.revision; component = o.component;
      spec = o.document_id !== undefined ? o.document_id : o.document;
    }
    if (typeof spec !== "string" || !spec.trim()) { fail("invalid_spec", 'Give the document as its exact name or id (text), or {"document": ..., "revision": n, "component": "..."}.'); continue; }
    let target: Target | undefined;
    if (UUID.test(spec)) {
      target = targets.get(spec);
      if (!target) { fail("not_found", "No such document in your agent library."); continue; }
    } else {
      const same = [...targets.values()].filter((t) => t.doc.name === spec);
      const live = same.filter((t) => !t.trashed);
      if (live.length > 1) { fail("ambiguous", `More than one document in your agent library is named "${spec}"; use its id.`, live.map((t) => ({ document_id: t.id, revision: t.doc.revision }))); continue; }
      if (live.length === 0) { same.length ? fail("in_trash", `"${spec}" is in CAD SI Trash.`) : fail("not_found", `No document named exactly "${spec}" in your agent library (names are matched exactly, nothing is guessed).`); continue; }
      target = live[0]!;
    }
    if (target.trashed) { fail("in_trash", "That document is in CAD SI Trash."); continue; }
    const pin = revision === undefined ? target.doc.revision : revision;
    if (typeof pin !== "number" || !Number.isInteger(pin) || pin < 1 || pin > target.doc.revision) { fail("revision_unavailable", `"revision" must be a whole number from 1 to ${target.doc.revision}.`); continue; }
    if (component !== undefined) {
      if (typeof component !== "string" || target.doc.kind !== "design" || !componentsOf(target.doc.code, target.doc.files).some((c) => c.id === component)) {
        fail("no_such_component", `That document has no component "${String(component)}" (only Designs have components).`); continue;
      }
    }
    if (w.alias !== null) {
      const other = seenAlias.get(w.alias);
      if (other !== undefined && other !== `${target.id}@${pin}`) { fail("alias_conflict", `"${w.alias}" is asked for twice with different documents.`); continue; }
      seenAlias.set(w.alias, `${target.id}@${pin}`);
    }
    resolved.push({ requested: w.requested, alias: w.alias, document_id: target.id, name: target.doc.name, kind: target.doc.kind, revision: pin, latest_revision: target.doc.revision, ...(typeof component === "string" ? { component } : {}) });
  }
  return { resolved, failed };
}

const asField = (rs: Resolved[]): Record<string, Pin> =>
  Object.fromEntries(rs.filter((r) => r.alias !== null).map((r) => [r.alias!, { document_id: r.document_id, revision: r.revision, ...(r.component ? { component: r.component } : {}) }]));

const unresolved = (failed: Failed[], resolved: Resolved[]) => err(422, "unresolved_links",
  `${failed.length} name${failed.length === 1 ? "" : "s"} could not be resolved: ${failed.map((f) => f.requested).join(", ")}. Nothing was changed. No alias is guessed: map an alias to an exact document name or id with links: {"alias": "Document name"}.`,
  { failed, resolved });

/** POST /api/v1/agent/library/links/resolve — WAKES CAD (reads only). */
export async function handleAgentLinks(request: Request, env: LibraryCadEnv, accountId: string): Promise<Response> {
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
  const parsed = await readBody(request, SOURCE_BODY_MAX);
  if ("error" in parsed) return parsed.error;
  const b = parsed.body;
  const wants: Want[] = [];
  if (b.names !== undefined) {
    if (!Array.isArray(b.names) || b.names.length > 100 || b.names.some((n) => typeof n !== "string")) return err(400, "invalid_names", '"names" must be a list of up to 100 document names or ids.');
    for (const n of b.names as string[]) wants.push({ requested: n, alias: null, spec: n });
  }
  const mapped = new Set<string>();
  if (b.links !== undefined) {
    if (b.links === null || typeof b.links !== "object" || Array.isArray(b.links) || Object.keys(b.links).length > 100) return err(400, "invalid_links", '"links" must be an object of alias → document name or id.');
    for (const [alias, spec] of Object.entries(b.links as Record<string, unknown>)) { wants.push({ requested: alias, alias, spec }); mapped.add(alias); }
  }
  const src = b.source !== undefined && b.source !== null && typeof b.source === "object" ? b.source as Record<string, unknown> : b.code !== undefined ? b : null;
  if (b.source !== undefined && !src) return err(400, "invalid_source", '"source" must be {"code": "...", "files": {...}}.');
  if (src) {
    if (typeof src.code !== "string") return err(400, "invalid_source", '"source.code" must be text.');
    const files = src.files === undefined ? undefined : src.files as Record<string, string>;
    if (files !== undefined && (files === null || typeof files !== "object" || Array.isArray(files))) return err(400, "invalid_source", '"files" must be an object of path → text.');
    for (const imp of linkImports(src.code, files)) {
      if (mapped.has(imp.name)) continue;
      if (imp.name === "*") { wants.push({ requested: "*", alias: null, spec: null, from: imp.files }); continue; }
      wants.push({ requested: imp.name, alias: imp.name, spec: imp.name, from: imp.files });
    }
  }
  if (!wants.length) return err(400, "nothing_to_resolve", 'Send "names", "links" or "source".');
  try {
    const snap = await snapshot(env);
    const { resolved, failed } = resolveWants(wants, await ownedTargets(env, accountId, snap));
    if (failed.length) return unresolved(failed, resolved);
    return json({ resolved: true, links: resolved, links_field: asField(resolved), woke_cad: true,
      note: "links_field is ready to send as `links` to POST documents/<id>/revisions. Entries without an alias were asked for by name only; choose the alias you import them as." });
  } catch (e) { return refusedByCad(e); }
}

// ---------------------------------------------------------------------------------------------------------------------
// Update in place: documents/<id>/revisions (WAKES CAD, runs a build check, one revision of THIS document)

type Files = Record<string, string>;

/** The CAD server's own source limits, checked first so a refusal says why. */
function checkSource(s: Record<string, unknown>, doc: CadDoc): { code: string; files: Files } | Response {
  if (s.kind !== undefined && s.kind !== doc.kind) return err(422, "kind_change", `This document is a ${doc.kind}; a document's kind can't change, so a ${String(s.kind)} source was refused. Nothing was changed.`);
  if (typeof s.code !== "string" || !s.code.trim() || s.code.length > 1_000_000) return err(400, "invalid_source", '"source.code" must be Python source text of at most 1 MB.');
  let files: Files;
  if (s.files === undefined) files = doc.files ?? {};
  else {
    if (s.files === null || typeof s.files !== "object" || Array.isArray(s.files) || Object.keys(s.files).length > 200) return err(400, "invalid_source", '"source.files" must be an object of at most 200 path → text.');
    files = s.files as Files;
    for (const [name, text] of Object.entries(files)) {
      if (!name || name.startsWith("/") || name.split("/").includes("..") || name.includes(":") || name.includes("\\") || name.includes("\0")) return err(400, "invalid_source", `Source file "${name}" must stay inside the project.`);
      if (typeof text !== "string" || text.length > 2_000_000) return err(400, "invalid_source", `Source file "${name}" must be text of at most 2 MB.`);
    }
  }
  return { code: s.code, files };
}

/**
 * The links a new revision (or a new document: doc.id "") will pin. On any failure, ONE refusal listing every problem: the
 * static problems passed in (`problems`, from checkAgentSource) plus every link that did not resolve, each with its file,
 * line and code. `uses` are the link imports checkAgentSource found (with lines); without it they are read from the source.
 */
function finalLinks(doc: CadDoc, supplied: unknown, code: string, files: Files, targets: Map<string, Target>, snap: Snapshot, problems: Problem[] = [], uses?: LinkUse[]): { links: Record<string, Pin>; resolved: Resolved[] } | Response {
  let links: Record<string, Pin> = doc.links ?? {};
  const resolved: Resolved[] = [], failed: Failed[] = [], linkProblems: Problem[] = [];
  const mapped = new Set<string>(); // aliases the caller mapped (resolved or not): never re-resolved by name
  if (supplied !== undefined) {
    if (supplied === null || typeof supplied !== "object" || Array.isArray(supplied)) return err(400, "invalid_links", '"links" must be an object of alias → document name or id (it replaces this document\'s links).');
    const r = resolveWants(Object.entries(supplied as Record<string, unknown>).map(([alias, spec]) => ({ requested: alias, alias, spec })), targets);
    failed.push(...r.failed); resolved.push(...r.resolved);
    for (const f of r.failed) linkProblems.push({ file: "request", line: 0, code: `links[${JSON.stringify(f.requested)}]`, what: `link alias "${f.requested}"`, why: f.message });
    links = asField(r.resolved);
    for (const alias of Object.keys(supplied as Record<string, unknown>)) mapped.add(alias);
  }
  // Every name the source imports from `links` must be bound; an unbound one is resolved only by exact document name.
  const imported = uses ?? linkImports(code, files).map((i) => ({ name: i.name, file: i.files[0] === "main" ? "main.py" : i.files[0]!, line: 0, code: "" }));
  const firstUse = new Map<string, LinkUse>();
  for (const u of imported) if (!firstUse.has(u.name)) firstUse.set(u.name, u);
  const missing = [...firstUse.values()].filter((u) => !(u.name in links) && !mapped.has(u.name) && u.name !== "*");
  if (missing.length) {
    const r = resolveWants(missing.map((u) => ({ requested: u.name, alias: u.name, spec: u.name })), targets);
    failed.push(...r.failed); resolved.push(...r.resolved);
    for (const f of r.failed) {
      const u = firstUse.get(f.requested)!;
      linkProblems.push({ file: u.file, line: u.line, code: u.code, what: `from links import ${f.requested}`,
        why: `${f.message} Map it explicitly with "links": {"${f.requested}": "<exact document name or id>"}; nothing is guessed.` });
    }
    links = { ...links, ...asField(r.resolved) };
  }
  if (!uses && imported.some((u) => u.name === "*")) { failed.push({ requested: "*", reason: "wildcard_import", message: "`from links import *` can't be resolved: import each link by name." }); }
  if (problems.length || linkProblems.length || failed.length) {
    const all = [...problems, ...linkProblems];
    const code = problems.length ? "source_rejected" : "unresolved_links";
    const message = problems.length
      ? `The source was not accepted: ${all.length} problem${all.length === 1 ? "" : "s"}, each listed in "problems" with its file, line, code, what it is and why. Nothing was created or changed.`
      : `${failed.length} name${failed.length === 1 ? "" : "s"} could not be resolved: ${failed.map((f) => f.requested).join(", ")}. Nothing was changed. No alias is guessed: map an alias to an exact document name or id with links: {"alias": "Document name"}.`;
    return err(422, code, message, { problems: all, failed, resolved });
  }
  // A document may not (even indirectly) link itself.
  for (const [alias, pin] of Object.entries(links)) {
    if (!(alias in (doc.links ?? {})) || doc.links![alias]!.document_id !== pin.document_id) {
      const seen = new Set<string>(), stack = [pin.document_id];
      while (stack.length) {
        const at = stack.pop()!;
        if (at === doc.id) return err(422, "cyclic_link", `Linking "${alias}" would make this document depend on itself. Nothing was changed.`);
        if (seen.has(at)) continue;
        seen.add(at);
        for (const l of Object.values((snap.docs.get(at) ?? snap.trashed.get(at))?.links ?? {})) stack.push(l.document_id);
      }
    }
  }
  return { links, resolved };
}

const BUILD_WAIT_MS = 90_000;
/** Builds exactly this source on the CAD server so a new revision opens as saved, and so a source that doesn't build is refused. */
async function buildCheck(env: LibraryCadEnv, name: string, kind: string, code: string, files: Files, links: Record<string, Pin>): Promise<{ status: "succeeded" | "failed" | "timed_out"; id?: string; error?: string }> {
  try {
    const started = await cadJson<{ id: string; status: string; error?: unknown }>(env, "/v1/builds", "POST", { name, kind, code, files, links });
    let build = started.body;
    for (const until = Date.now() + BUILD_WAIT_MS; build.status === "queued" || build.status === "running"; ) {
      if (Date.now() > until) return { status: "timed_out", id: started.body.id };
      await scheduler.wait(700);
      build = (await cadJson<{ id: string; status: string; error?: unknown }>(env, `/v1/builds/${started.body.id}`)).body;
    }
    if (build.status === "succeeded") return { status: "succeeded", id: started.body.id };
    const e = build.error;
    return { status: "failed", id: started.body.id, error: (typeof e === "string" ? e : e ? JSON.stringify(e) : "The build failed.").slice(0, 800) };
  } catch (e) { return { status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 800) }; }
}

const sameFiles = (a: Files, b: Files) => { const ka = Object.keys(a).sort(), kb = Object.keys(b).sort(); return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]); };
const sameLinks = (a: Record<string, Pin>, b: Record<string, Pin>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

const REBUILD_NOTE = "Pinning a different revision of a linked part or assembly can change the design's geometry, parts list and drawings, so a hosted build always runs before the new revision is saved.";

async function pinLinks(env: LibraryCadEnv, accountId: string, id: string, doc: CadDoc, trashed: boolean, snap: Snapshot, body: Record<string, unknown>): Promise<Response> {
  if (trashed) return err(409, "in_trash", "The document is in CAD SI Trash; its linked revisions can't be updated there. Nothing was changed.");
  if (body.message !== undefined && (typeof body.message !== "string" || body.message.length > 200)) return err(400, "invalid_message", '"message" must be text of at most 200 characters.');
  const message = typeof body.message === "string" && body.message.trim() ? body.message.trim() : "Updated linked revisions";
  const current: Record<string, Pin> = { ...(doc.links ?? {}) };
  if (!Object.keys(current).length) return err(400, "no_links", "This document has no linked parts or assemblies to update. Nothing was changed.");
  const pins = body.pins;
  const allLatest = pins === "latest";
  if (!allLatest && (pins === null || typeof pins !== "object" || Array.isArray(pins) || !Object.keys(pins as object).length)) {
    return err(400, "invalid_pins", 'Send "pins": "latest" to pin every linked part or assembly to its origin\'s current revision, or "pins": {"<instance>": "latest" | revision}. Nothing was changed.');
  }
  const targets = await ownedTargets(env, accountId, snap);
  const next: Record<string, Pin> = {};
  for (const [alias, pin] of Object.entries(current)) next[alias] = { ...pin };
  const updated: { instance: string; document_id: string; from: number; to: number; latest_revision: number }[] = [];
  const skipped: { instance: string; reason: string; message: string }[] = [];
  const failed: { instance: string; reason: string; message: string }[] = [];
  const wanted = allLatest ? Object.keys(current) : Object.keys(pins as object);
  if (!allLatest) {
    for (const alias of wanted) {
      if (!(alias in current)) failed.push({ instance: alias, reason: "not_linked", message: `"${alias}" is not a linked instance of this document.` });
    }
  }
  for (const alias of wanted) {
    if (!(alias in current)) continue;
    const pin = current[alias]!;
    const target = targets.get(pin.document_id);
    const asked = allLatest ? "latest" : (pins as Record<string, unknown>)[alias];
    if (!target) {
      const rec = { instance: alias, reason: "not_found" as const, message: allLatest ? "The origin document is not in this library, so its pin was left unchanged." : "The origin document is not in this library, so its pin can't be changed." };
      (allLatest ? skipped : failed).push(rec);
      continue;
    }
    if (target.trashed) {
      const rec = { instance: alias, reason: "in_trash" as const, message: "The origin document is in CAD SI Trash." };
      (allLatest ? skipped : failed).push(rec);
      continue;
    }
    let to: number;
    if (asked === "latest") to = target.doc.revision;
    else if (typeof asked === "number" && Number.isInteger(asked)) to = asked;
    else {
      failed.push({ instance: alias, reason: "invalid_revision", message: `Pin "${alias}" to "latest" or a whole revision number from 1 to ${target.doc.revision}.` });
      continue;
    }
    if (to < 1 || to > target.doc.revision) {
      failed.push({ instance: alias, reason: "revision_unavailable", message: `"${alias}" can be pinned to a whole number from 1 to ${target.doc.revision} (its current revision).` });
      continue;
    }
    if (to !== pin.revision) {
      next[alias] = { ...pin, revision: to };
      updated.push({ instance: alias, document_id: pin.document_id, from: pin.revision, to, latest_revision: target.doc.revision });
    }
  }
  if (failed.length) return err(422, "invalid_pins", "Some linked revisions could not be updated, so nothing was changed.", { problems: failed });
  if (!updated.length) {
    return json({ updated: false, changed: false, reason: allLatest ? "Every linked part or assembly in this library is already pinned to its current revision." : "Those pins already match the requested revisions.",
      pins: current, skipped, rebuild: true, rebuild_note: REBUILD_NOTE, document: await view(env, accountId, id, snap), woke_cad: true });
  }
  const files = doc.files ?? {};
  const build = await buildCheck(env, doc.name, doc.kind, doc.code, files, next);
  if (build.status === "failed") return err(422, "build_failed", "The design does not build with those linked revisions, so no revision was added. Nothing was changed. Each problem is listed in \"problems\" with its file, line, code, what it is and why the engine doesn't accept it.", { build, problems: buildProblems(build.error ?? "", doc.code, files), updated_pins: updated, rebuild: true, rebuild_note: REBUILD_NOTE });
  if (build.status === "timed_out") return err(422, "build_timeout", "The hosted CAD SI build did not finish in time, so the linked revisions were not updated. Nothing was changed. Try again.", { build, updated_pins: updated, rebuild: true, rebuild_note: REBUILD_NOTE });
  const saved = await cadJson<CadDoc>(env, `/v1/documents/${id}`, "PUT", {
    name: doc.name, kind: doc.kind, code: doc.code, files, links: next, revision: doc.revision,
    preview_build_id: build.status === "succeeded" ? build.id : null, message: message.slice(0, 200),
  });
  if (saved.status !== 200 || saved.body?.id !== id || saved.body.revision !== doc.revision + 1) return err(502, "cad_refused", "The CAD server did not add the revision; nothing else was changed.");
  await store(env).cadDocNote(accountId, id, { name: saved.body.name, revision: saved.body.revision, kind: saved.body.kind, components: componentsFor(saved.body), state: "present", checked: true });
  return json({
    updated: true, changed: true, previous_revision: doc.revision, revision: saved.body.revision,
    via: { pins: true }, updated_pins: updated, skipped, links: next, pins: next, build,
    rebuild: true, rebuild_note: REBUILD_NOTE, document: await view(env, accountId, id), woke_cad: true,
  });
}

interface ReviseExtra { problems?: Problem[]; afterSave?: (saved: CadDoc) => Promise<void> }
async function reviseDocument(env: LibraryCadEnv, accountId: string, id: string, doc: CadDoc, trashed: boolean, snap: Snapshot, body: Record<string, unknown>, extra: ReviseExtra = {}): Promise<Response> {
  if (trashed) return err(409, "in_trash", "The document is in CAD SI Trash; it can't be revised there. Nothing was changed.");
  const hasSource = body.source !== undefined, hasFile = body.from_file !== undefined;
  if (hasSource === hasFile) return err(400, "invalid_source", 'Send exactly one of "source" ({"code": "...", "files": {...}}) or "from_file" (the library path of a STEP file). Nothing was changed.');
  if (body.message !== undefined && (typeof body.message !== "string" || body.message.length > 200)) return err(400, "invalid_message", '"message" must be text of at most 200 characters.');
  const message = typeof body.message === "string" && body.message.trim() ? body.message.trim() : "Updated in place through the agent library API";
  const skipBuild = body.skip_build === true;
  const targets = await ownedTargets(env, accountId, snap);

  let code: string, files: Files, links: Record<string, Pin>, resolved: Resolved[] = [];
  let fromFile: { path: string; sha256: string } | null = null;
  if (hasSource) {
    if (body.source === null || typeof body.source !== "object" || Array.isArray(body.source)) return err(400, "invalid_source", '"source" must be {"code": "...", "files": {...}}.');
    const checked = checkSource(body.source as Record<string, unknown>, doc);
    if (checked instanceof Response) return checked;
    ({ code, files } = checked);
    if (skipBuild) return err(400, "skip_build_not_allowed", '"skip_build" is only for "from_file": source from an agent must build before it is saved. Nothing was changed.');
    // STE-47: agent source is checked statically against the hosted build's Design/Part API before anything else.
    const analysis = checkAgentSource(code, files, doc.kind);
    const fl = finalLinks(doc, body.links, code, files, targets, snap, [...(extra.problems ?? []), ...analysis.problems], analysis.links);
    if (fl instanceof Response) return fl;
    ({ links, resolved } = fl);
  } else {
    // A STEP file already in the library becomes this document's next revision (the same source the library sync writes).
    if (typeof body.from_file !== "string") return err(400, "invalid_source", '"from_file" must be a library path.');
    if (body.expected_revision === undefined) return err(400, "expected_revision_required", 'Send "expected_revision" (read it from documents/<id>) so the file replaces the revision you saw. Nothing was changed.');
    if (body.links !== undefined) return err(400, "invalid_links", '"links" can only go with "source": a STEP file has no links.');
    const p = libraryPath(encodeURIComponent(body.from_file).replace(/%2F/g, "/"));
    if ("error" in p) return err(400, "invalid_path", p.error);
    if (!IMPORTABLE.test(p.path)) return err(422, "not_importable", "Only STEP files (.step, .stp) can become a revision. Nothing was changed.");
    const row = await store(env).cadFileRow(accountId, p.path);
    if (!row) return err(404, "no_such_file", "No such file in your library. Nothing was changed.");
    if (row.document_id && row.document_id !== id) return err(409, "file_belongs_to_other_document", "That file already became a different document. Nothing was changed.");
    try {
      const record = await importFile(env, accountId, row as never);
      const made = documentSource(record, doc.name);
      if (made.kind !== doc.kind) return err(422, "kind_mismatch", `That file has ${record.solids} solid${record.solids === 1 ? "" : "s"}, which makes a ${made.kind}; this document is a ${doc.kind}, and a document's kind can't change. Nothing was changed.`);
      ({ code, files } = made);
    } catch (e) { return err(422, "import_failed", e instanceof Error ? e.message.slice(0, 300) : "The CAD server could not read the file. Nothing was changed."); }
    links = {};
    fromFile = { path: p.path, sha256: row.sha256 };
    try { libraryKey(accountId, p.path); } catch { return err(403, "forbidden_path", "That path is outside your library."); }
  }

  if (code === doc.code && sameFiles(files, doc.files ?? {}) && sameLinks(links, doc.links ?? {})) {
    return json({ updated: false, changed: false, reason: "The source and links are identical to the current revision.", document: await view(env, accountId, id, snap), woke_cad: true });
  }
  let build: { status: string; id?: string; error?: string } = { status: "skipped" };
  if (!skipBuild) {
    build = await buildCheck(env, doc.name, doc.kind, code, files, links);
    if (build.status === "failed") return err(422, "build_failed", `The new source does not build on the hosted CAD SI build, so no revision was added. Nothing was changed.${fromFile ? ' Send "skip_build": true to save it anyway.' : ' Each problem is listed in "problems" with its file, line, code, what it is and why the engine doesn\'t accept it.'}`, { build, ...(fromFile ? {} : { problems: buildProblems(build.error ?? "", code, files) }) });
    if (build.status === "timed_out" && !fromFile) return err(422, "build_timeout", "The hosted CAD SI build did not finish in time, so it could not show the source is supported. No revision was added; nothing was changed. Try again.", { build });
  }
  const saved = await cadJson<CadDoc>(env, `/v1/documents/${id}`, "PUT", {
    name: doc.name, kind: doc.kind, code, files, links, revision: doc.revision,
    preview_build_id: build.status === "succeeded" ? build.id : null, message: message.slice(0, 200),
  });
  if (saved.status !== 200 || saved.body?.id !== id || saved.body.revision !== doc.revision + 1) return err(502, "cad_refused", "The CAD server did not add the revision; nothing else was changed.");
  await store(env).cadDocNote(accountId, id, { name: saved.body.name, revision: saved.body.revision, kind: saved.body.kind, components: componentsFor(saved.body), state: "present", checked: true });
  if (fromFile) await store(env).cadRecord(accountId, fromFile.path, id, doc.kind, fromFile.sha256, saved.body.revision, await sourceHash(saved.body));
  if (extra.afterSave) await extra.afterSave(saved.body);
  return json({
    updated: true, changed: true, previous_revision: doc.revision, revision: saved.body.revision,
    via: fromFile ? { from_file: fromFile.path } : { source: true },
    links: Object.fromEntries(Object.entries(links).map(([alias, pin]) => [alias, pin])),
    resolved_links: resolved,
    build,                                   // succeeded | skipped | timed_out (saved without a preview)
    document: await view(env, accountId, id),
    woke_cad: true,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// STE-47: Design/Part source from the agent becomes a real CAD SI document.
//   POST documents            {name, source: {code, files?}, kind?, links?, folder_id?|folder_path?, message?}   (WAKES CAD)
//   POST absorb               {folder, name?, document_id?, expected_revision?, expected_name?, links?, message?,
//                              folder_id?|folder_path?}  absorbs a library folder holding main.py [+ params.py,
//                              components/<id>.py]: creates the document, or adds a revision to the one this folder
//                              already became (or the one named by document_id).                                (WAKES CAD)
// Both check the source statically first (library-check.ts), resolve links to this account's own documents, run the hosted
// build, and only then create or revise. Any refusal lists every problem; nothing is created or changed.

/** POST documents/folders: a subfolder somewhere inside this account's own library folder, nowhere else. */
async function createFolder(request: Request, env: LibraryCadEnv, accountId: string): Promise<Response> {
  const parsed = await readBody(request);
  if ("error" in parsed) return parsed.error;
  const b = parsed.body;
  const name = validName(b.name);
  if (!name || name.length > 80 || name.includes("/")) return err(400, "invalid_name", 'Send "name" as text of 1 to 80 characters, without "/" or control characters.');
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
  try {
    const lib = await ensureFolder(env, accountId);
    const snap = await snapshot(env);
    let parent = lib;
    if (b.parent_id !== undefined || b.parent_path !== undefined) {
      const where = await targetFolder(env, accountId, snap, { ...(b.parent_id !== undefined ? { folder_id: b.parent_id } : {}), ...(b.parent_path !== undefined ? { folder_path: b.parent_path } : {}) }, true);
      if (where instanceof Response) return where;
      if (!where.id) return err(403, "outside_library", "New folders go inside your library folder. Nothing was changed.");
      parent = where.id;
    }
    // The parent must be the library folder or below it.
    const byId = new Map(snap.folders.map((f) => [f.id, f]));
    let at: string | null = parent, inside = false;
    for (let n = 0; at && n < 18; n++) { if (at === lib) { inside = true; break; } at = byId.get(at)?.parent_id ?? null; }
    if (!inside) return err(403, "outside_library", "New folders go inside your library folder. Nothing was changed.");
    const existing = snap.folders.find((f) => f.parent_id === parent && f.name === name);
    if (existing) return json({ created: false, folder: { id: existing.id, name, path: folderPath(snap.folders, existing.id), parent_id: parent }, woke_cad: true });
    const made = await cadJson<{ id: string }>(env, "/v1/folders", "POST", { name, parent_id: parent });
    if ((made.status !== 200 && made.status !== 201) || typeof made.body?.id !== "string") return err(502, "cad_refused", "The CAD server did not make the folder.");
    treeChanged();
    const folders = [...snap.folders, { id: made.body.id, name, parent_id: parent }];
    return json({ created: true, folder: { id: made.body.id, name, path: folderPath(folders, made.body.id), parent_id: parent }, woke_cad: true }, 201);
  } finally { await store(env).cadLock(accountId, false); }
}

/** `folder_id` (id or null for the top level) or `folder_path`; never another account's library folder. `need` = one is required. */
async function targetFolder(env: LibraryCadEnv, accountId: string, snap: Snapshot, body: Record<string, unknown>, need: boolean): Promise<{ id: string | null } | { id: undefined } | Response> {
  const hasId = Object.prototype.hasOwnProperty.call(body, "folder_id"), hasPath = typeof body.folder_path === "string";
  if (!hasId && !hasPath && !need) return { id: undefined };
  if (hasId === hasPath) return err(400, "invalid_folder", 'Send exactly one of "folder_id" (a folder id, or null for the top level) or "folder_path" (for example "Agent library/Rails").');
  const hidden = await foreignFolders(env, accountId, snap.folders);
  let target: string | null;
  if (hasId) {
    if (body.folder_id !== null && typeof body.folder_id !== "string") return err(400, "invalid_folder", '"folder_id" must be a folder id or null.');
    target = body.folder_id as string | null;
  } else {
    const names = (body.folder_path as string).split("/").map((x) => x.trim());
    if (names.some((x) => !x)) return err(400, "invalid_folder", "folder_path has an empty part.");
    let parent: string | null = null;
    for (const n of names) {
      const match: Folder[] = snap.folders.filter((f) => f.parent_id === parent && f.name === n && !hidden.has(f.id));
      if (match.length !== 1) return err(404, "no_such_folder", match.length ? `More than one folder is named "${n}" there; use folder_id.` : `No folder "${n}" there. Nothing was changed.`);
      parent = match[0]!.id;
    }
    target = parent;
  }
  if (target !== null && (!snap.folders.some((f) => f.id === target) || hidden.has(target))) return err(404, "no_such_folder", "No such folder. Nothing was changed.");
  return { id: target };
}

const validName = (v: unknown): string | null => {
  const name = typeof v === "string" ? v.trim() : "";
  return name && name.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
};

/** After every check passed: build, create, record as this account's, then place in the folder. */
async function createDocument(env: LibraryCadEnv, accountId: string, o: { name: string; kind: "part" | "design"; code: string; files: Files; links: Record<string, Pin>; resolved: Resolved[]; folderId: string | null | undefined; message: string; mapPath?: { path: string; hash: string } }): Promise<Response> {
  const build = await buildCheck(env, o.name, o.kind, o.code, o.files, o.links);
  if (build.status === "failed") return err(422, "build_failed", "The source does not build on the hosted CAD SI build, so no document was created. Each problem is listed in \"problems\" with its file, line, code, what it is and why the engine doesn't accept it.", { build, problems: buildProblems(build.error ?? "", o.code, o.files) });
  if (build.status === "timed_out") return err(422, "build_timeout", "The hosted CAD SI build did not finish in time, so it could not show the source is supported. No document was created. Try again.", { build });
  const made = await cadJson<CadDoc>(env, "/v1/documents", "POST", { name: o.name, kind: o.kind, code: o.code, files: o.files, links: o.links, preview_build_id: build.id, message: o.message.slice(0, 200) });
  if ((made.status !== 201 && made.status !== 200) || typeof made.body?.id !== "string" || !UUID.test(made.body.id)) return err(502, "cad_refused", "The CAD server did not create the document.");
  const id = made.body.id;
  // Recorded first, so it is this account's (and hidden from everyone else) before anything else happens.
  await store(env).cadDocNote(accountId, id, { name: made.body.name, kind: made.body.kind, revision: made.body.revision, components: componentsFor(made.body), state: "present", checked: true, ...(o.mapPath ? { file_path: o.mapPath.path } : {}) });
  if (o.mapPath) await store(env).cadRecord(accountId, o.mapPath.path, id, o.kind, o.mapPath.hash, made.body.revision, await sourceHash(made.body));
  let folder: Record<string, unknown>;
  try {
    const folderId = o.folderId === undefined ? await ensureFolder(env, accountId) : o.folderId;
    const placed = await cadJson<{ document_id: string; folder_id: string | null }>(env, `/v1/documents/${id}/folder`, "POST", { folder_id: folderId });
    folder = placed.status === 200 && placed.body?.document_id === id ? { placed: true } : { placed: false, error: "The CAD server did not place it in the folder." };
    if (placed.status === 200) await store(env).cadDocNote(accountId, id, { folder_id: folderId });
  } catch (e) { folder = { placed: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }; }
  return json({
    created: true, revision: made.body.revision, build, links: o.links, resolved_links: o.resolved, folder,
    document: await view(env, accountId, id), woke_cad: true,
  }, 201);
}

/** A name already used by one of this account's documents: refuse, and point at revising that document instead. */
function nameTaken(name: string, targets: Map<string, Target>): Response | null {
  const same = [...targets.values()].filter((t) => !t.trashed && t.doc.name === name);
  return same.length ? err(409, "name_taken", `Your agent library already has a document named "${name}". To change it, add a revision: POST ${DOCS}/<id>/revisions (or absorb with "document_id"). Nothing was created.`, { documents: same.map((t) => ({ id: t.id, kind: t.doc.kind, revision: t.doc.revision })) }) : null;
}

/** A source refused on static grounds alone (no link names to resolve) is answered without waking CAD. */
function staticRefusal(problems: Problem[], uses: LinkUse[], supplied: unknown): Response | null {
  if (!problems.length || uses.length || supplied !== undefined) return null;
  const r = finalLinks({ id: "", links: {} } as unknown as CadDoc, undefined, "", {}, new Map(), {} as Snapshot, problems, []);
  return r instanceof Response ? r : null;
}

async function createFromRequest(request: Request, env: LibraryCadEnv, accountId: string): Promise<Response> {
  const parsed = await readBody(request, SOURCE_BODY_MAX);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  const name = validName(body.name);
  if (!name) return err(400, "invalid_name", `Send "name" as text of 1 to ${NAME_MAX} characters, without control characters.`);
  if (body.kind !== undefined && body.kind !== "part" && body.kind !== "design") return err(400, "invalid_kind", '"kind" must be "part" or "design" (or left out: it is read from the source).');
  if (body.message !== undefined && (typeof body.message !== "string" || body.message.length > 200)) return err(400, "invalid_message", '"message" must be text of at most 200 characters.');
  if (body.source === null || typeof body.source !== "object" || Array.isArray(body.source)) return err(400, "invalid_source", '"source" must be {"code": "...", "files": {...}}.');
  const src = body.source as Record<string, unknown>;
  if (src.kind !== undefined && body.kind !== undefined && src.kind !== body.kind) return err(400, "invalid_kind", '"kind" and "source.kind" disagree.');
  const wantKind = (body.kind ?? src.kind) as string | undefined;
  const checked = checkSource({ ...src, files: src.files ?? {} }, { kind: wantKind ?? "", files: {} } as unknown as CadDoc);
  if (checked instanceof Response) return checked;
  const pre = checkAgentSource(checked.code, checked.files, wantKind);
  const refused = staticRefusal(pre.problems, pre.links, body.links);
  if (refused) return refused;
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
  try {
    const snap = await snapshot(env);
    const targets = await ownedTargets(env, accountId, snap);
    const taken = nameTaken(name, targets);
    if (taken) return taken;
    const folder = await targetFolder(env, accountId, snap, body, false);
    if (folder instanceof Response) return folder;
    const analysis = checkAgentSource(checked.code, checked.files, wantKind);
    const fl = finalLinks({ id: "", links: {} } as unknown as CadDoc, body.links, checked.code, checked.files, targets, snap, analysis.problems, analysis.links);
    if (fl instanceof Response) return fl;
    return await createDocument(env, accountId, { name, kind: analysis.kind!, code: checked.code, files: checked.files, links: fl.links, resolved: fl.resolved, folderId: folder.id,
      message: typeof body.message === "string" && body.message.trim() ? body.message.trim() : "Created through the agent library API" });
  } catch (e) { return refusedByCad(e); }
  finally { await store(env).cadLock(accountId, false); }
}

// ---- absorbing a source package (a library folder with main.py) ----

/** main.py plus the files the engine itself reads (library-check.ts engineFile): .py up to 3 folders deep, .csv tables. */
const isPackageFile = (rel: string) => rel === "main.py" || engineFile(rel);

/** The package folder a .py library path belongs to (X for X/main.py, X/params.py, X/components/y.py), else null. */
export function packageFolder(path: string): string | null {
  const m = /^(.+?)\/(main\.py|params\.py|(?:components|tools)\/[^/]+\.py)$/.exec(path);
  return m ? m[1]! : null;
}

async function packageFiles(env: LibraryCadEnv, accountId: string, folder: string) {
  const listed = await store(env).libraryList(accountId, folder + "/", "", 1000);
  const all = listed.files.map((f) => ({ ...f, rel: f.path.slice(folder.length + 1) }));
  // A subfolder with its own main.py is its own source folder, never part of this one.
  const nested = all.filter((f) => f.rel !== "main.py" && f.rel.endsWith("/main.py")).map((f) => f.rel.slice(0, -"main.py".length));
  return all.filter((f) => !nested.some((n) => f.rel.startsWith(n)));
}
async function packageHash(files: { rel: string; sha256: string }[]): Promise<string> {
  const text = JSON.stringify(files.filter((f) => isPackageFile(f.rel)).map((f) => [f.rel, f.sha256]).sort());
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** POST /api/v1/agent/library/absorb — WAKES CAD. */
export async function handleAgentAbsorb(request: Request, env: LibraryCadEnv, accountId: string, actor = "agent"): Promise<Response> {
  return withClass(request, env, accountId, actor, "absorb_source_folder", (r) => absorbFolder(r, env, accountId));
}
async function absorbFolder(request: Request, env: LibraryCadEnv, accountId: string): Promise<Response> {
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
  const parsed = await readBody(request);
  if ("error" in parsed) return parsed.error;
  const body = parsed.body;
  if (typeof body.folder !== "string") return err(400, "invalid_folder", 'Send "folder": the library folder that holds main.py (for example "NGP/Rail assembly").');
  const fp = libraryPath(encodeURIComponent(body.folder.replace(/\/+$/, "")).replace(/%2F/g, "/"));
  if ("error" in fp) return err(400, "invalid_path", fp.error);
  const folder = fp.path;
  if (body.message !== undefined && (typeof body.message !== "string" || body.message.length > 200)) return err(400, "invalid_message", '"message" must be text of at most 200 characters.');
  if (body.document_id !== undefined && (typeof body.document_id !== "string" || !UUID.test(body.document_id) || !(await owned(env, accountId, body.document_id)))) return notYours();
  const all = await packageFiles(env, accountId, folder);
  if (!all.length) return err(404, "no_such_folder", "No files under that folder in your library.");
  const early: Problem[] = [];
  const texts: Record<string, string> = {};
  for (const f of all) {
    if (!isPackageFile(f.rel)) { early.push({ file: f.rel, line: 0, code: "", what: "file the engine doesn't read", why: "A source folder holds main.py plus what the hosted CAD SI engine reads: .py files at lowercase paths up to 3 folders deep (params.py, components/lid.py, tools/rail.py; not model.py or steve.py) and lowercase .csv tables beside main.py. Move other files out of this folder; nothing here was absorbed." }); continue; }
    if (f.size > (f.rel === "main.py" ? 1_000_000 : 2_000_000)) { early.push({ file: f.rel, line: 0, code: "", what: "file too large", why: f.rel === "main.py" ? "main.py can be at most 1 MB." : "A source file can be at most 2 MB." }); continue; }
    const object = await env.DATA.get(libraryKey(accountId, f.path));
    if (!object) { early.push({ file: f.rel, line: 0, code: "", what: "file missing", why: "The library lists this file but its bytes are missing." }); continue; }
    try { texts[f.rel] = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await object.arrayBuffer()); }
    catch { early.push({ file: f.rel, line: 0, code: "", what: "not UTF-8 text", why: "Source files must be UTF-8 text." }); }
  }
  if (!("main.py" in texts) && !early.some((p) => p.file === "main.py")) early.push({ file: "main.py", line: 0, code: "", what: "missing main.py", why: `The folder has no main.py; a Design or Part starts there.` });
  const code = texts["main.py"] ?? "";
  const files = Object.fromEntries(Object.entries(texts).filter(([rel]) => rel !== "main.py"));
  const hash = await packageHash(all);
  const mainPath = `${folder}/main.py`;
  const row = await store(env).cadFileRow(accountId, mainPath);
  if (body.document_id !== undefined && row?.document_id && row.document_id !== body.document_id) return err(409, "file_belongs_to_other_document", "This folder already became a different document. Nothing was changed.");
  const pkg = { folder, files: all.map((f) => f.rel) };
  if (!row?.document_id && body.document_id === undefined) {
    const pre = checkAgentSource(code, files);
    const refused = staticRefusal([...early, ...(code ? pre.problems : [])], pre.links, body.links);
    if (refused) return refused;
  }
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
  try {
    const snap = await snapshot(env);
    const targets = await ownedTargets(env, accountId, snap);
    const explicit = body.document_id as string | undefined;
    // STE-56: a document only in Trash never blocks. If the document this folder became is in Trash (and the caller
    // didn't name it), the folder becomes a new document and is mapped to it; the trashed one is left in Trash as it is.
    const mappedInTrash = !explicit && !!row?.document_id && snap.trashed.has(row.document_id) && !snap.docs.has(row.document_id);
    const docId = explicit ?? (mappedInTrash ? null : row?.document_id ?? null);
    const doc = docId ? snap.docs.get(docId) : undefined;
    if (docId && !doc && (explicit || snap.trashed.has(docId))) {
      return snap.trashed.has(docId) ? err(409, "in_trash", "The document named by document_id is in CAD SI Trash; leave document_id out to make a new document from this folder. Nothing was changed.")
        : err(404, "document_gone", "CAD SI no longer has this document, so nothing was changed.");
    }
    if (doc) {
      // Re-absorb: a revision of the document this folder already became (or the one named).
      const mismatch = expectations(body, doc);
      if (mismatch) return mismatch;
      if (row?.document_id === doc.id && row.imported_sha256 === hash && !early.length) {
        return json({ absorbed: true, changed: false, reason: "These files are what the document was last made from.", package: pkg, document: await view(env, accountId, doc.id, snap), woke_cad: true });
      }
      if (row?.document_id === doc.id && row.source_hash && (await sourceHash(doc)) !== row.source_hash && body.expected_revision === undefined) {
        return err(409, "edited_in_cad_si", `The document was edited in CAD SI after it was last absorbed. Send "expected_revision": ${doc.revision} to replace that revision with these files (it stays in history). Nothing was changed.`);
      }
      const res = await reviseDocument(env, accountId, doc.id, doc, false, snap,
        { source: { code, files }, links: body.links, message: body.message ?? `Absorbed from the agent library folder ${folder}`.slice(0, 200) },
        { problems: early, afterSave: async (saved) => store(env).cadRecord(accountId, mainPath, doc.id, doc.kind, hash, saved.revision, await sourceHash(saved)) });
      if (!res.ok) return res;
      return json({ absorbed: true, ...(await res.json<Record<string, unknown>>()), package: pkg }, res.status);
    }
    // A new document from this folder.
    const name = body.name === undefined ? folder.slice(folder.lastIndexOf("/") + 1) : validName(body.name);
    if (!name) return err(400, "invalid_name", `Send "name" as text of 1 to ${NAME_MAX} characters, without control characters.`);
    const taken = nameTaken(name, targets);
    if (taken) return taken;
    const where = await targetFolder(env, accountId, snap, body, false);
    if (where instanceof Response) return where;
    const analysis = checkAgentSource(code, files);
    const fl = finalLinks({ id: "", links: {} } as unknown as CadDoc, body.links, code, files, targets, snap, [...early, ...(code ? analysis.problems : [])], analysis.links);
    if (fl instanceof Response) return fl;
    const res = await createDocument(env, accountId, { name, kind: analysis.kind!, code, files, links: fl.links, resolved: fl.resolved, folderId: where.id,
      message: typeof body.message === "string" && body.message.trim() ? body.message.trim() : `Absorbed from the agent library folder ${folder}`, mapPath: { path: mainPath, hash } });
    if (!res.ok) return res;
    return json({ absorbed: true, ...(await res.json<Record<string, unknown>>()), package: pkg, ...(mappedInTrash ? { replaced_in_trash: { document_id: row!.document_id, left_in_trash: true } } : {}) }, res.status);
  } catch (e) { return refusedByCad(e); }
  finally { await store(env).cadLock(accountId, false); }
}

/** Receipt for a .py library file (records only, no CAD wake). */
async function sourceReceipt(env: LibraryCadEnv, accountId: string, filePath: string, base: Record<string, unknown>) {
  const folder = packageFolder(filePath);
  if (!folder) return { status: "not_absorbed", reason: "A .py file is read only as part of a source folder: <folder>/main.py, <folder>/params.py, <folder>/components/<id>.py.", document: null, ...base };
  const files = await packageFiles(env, accountId, folder);
  const hash = await packageHash(files);
  const row = await store(env).cadFileRow(accountId, `${folder}/main.py`);
  const doc = row?.document_id ? (await store(env).cadDocuments(accountId)).find((d) => d.id === row.document_id) : undefined;
  const document = doc ? documentView(doc) : null;
  const absorb_with = { method: "POST", path: "/api/v1/agent/library/absorb", body: { folder } };
  if (row?.document_id && row.imported_sha256 === hash) return { status: "absorbed", document, package: folder, ...base };
  return {
    status: "awaiting_absorb", package: folder, document, ...(document ? { will_update_in_place: true } : {}),
    reason: (files.some((f) => f.rel === "main.py") ? "" : "The folder has no main.py yet. ")
      + "Design/Part source becomes a CAD SI document only when you ask: POST /api/v1/agent/library/absorb with this folder (wakes CAD, checks the source, creates or revises the document, and replies with it). Opening CAD SI does not absorb source.",
    absorb_with, ...base,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// STE-55: documentation next to a Part or Design, as the app's own /docs tree (tools/steve-docs): Markdown nodes in
// <project>/docs/nodes/<id>.md and data in <project>/docs/data/<id>.yaml|.yml|.json, inside that document's own CAD SI
// project. The app's Docs browser lists them and its Docs view opens them, like any project's docs. No second document
// system, nothing copied off cadsi.studio. Writes go to the CAD container's /__cadsi/docs route (reachable only from this
// Worker), which stores them only if the whole tree then passes the steve-docs build; otherwise nothing changes and every
// problem is listed. Only this account's own documents (same 404 otherwise); not while the document is in Trash.
//   GET  documents/<id>/docs                 the docs files (path, size, sha256)                       (WAKES CAD)
//   GET  documents/<id>/docs/<path>          one file's text                                           (WAKES CAD)
//   PUT  documents/<id>/docs/<path>          one file (body: the text)                                 (WAKES CAD)
//   POST documents/<id>/docs  {files: {path: text}}   several files at once, checked together          (WAKES CAD)
const DOC_FILE = /^(nodes\/[A-Za-z][A-Za-z0-9._-]{1,79}\.md|data\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(yaml|yml|json))$/;
const DOCS_BODY_MAX = 4 * 1024 * 1024;
const DOCS_HELP = "Docs files are nodes/<id>.md (Markdown with front matter; the file name is the node id) and data/<name>.yaml|.yml|.json.";

async function handleDocumentDocs(request: Request, env: LibraryCadEnv, accountId: string, id: string, rel: string): Promise<Response> {
  const method = request.method;
  if (!(await owned(env, accountId, id))) return notYours();
  if (rel && !DOC_FILE.test(rel)) return err(400, "invalid_docs_path", `"${rel.slice(0, 120)}" is not a docs file path. ${DOCS_HELP}`);
  const cadDocs = (suffix = "", init: RequestInit = {}) => {
    const stub = env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> };
    return stub.fetch(new Request(new URL(`/__cadsi/docs/${id}${suffix}`, "https://cadsi.internal"), init));
  };
  try {
    if (method === "GET") {
      const r = await cadDocs(rel ? `?path=${encodeURIComponent(rel)}` : "");
      if (r.status === 404) return rel ? err(404, "no_such_docs_file", "This document has no such docs file.") : err(404, "document_gone", "CAD SI no longer has this document (or it is in Trash).");
      if (!r.ok) return err(502, "cad_refused", `The CAD server answered ${r.status}.`);
      if (rel) return new Response(await r.text(), { headers: { "content-type": rel.endsWith(".md") ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8", "cache-control": "no-store" } });
      return json({ ...(await r.json<Record<string, unknown>>()), help: DOCS_HELP, woke_cad: true });
    }
    let files: Record<string, string>;
    if (method === "PUT" && rel) {
      const text = await request.text();
      if (text.length > DOCS_BODY_MAX) return err(413, "too_large", "A docs file can be at most 512 KB.");
      files = { [rel]: text };
    } else if (method === "POST" && !rel) {
      const parsed = await readBody(request, DOCS_BODY_MAX);
      if ("error" in parsed) return parsed.error;
      const f = parsed.body.files;
      if (f === null || typeof f !== "object" || Array.isArray(f) || !Object.keys(f).length) return err(400, "invalid_docs", `Send {"files": {"<path>": "<text>"}}. ${DOCS_HELP}`);
      for (const [k, v] of Object.entries(f)) {
        if (!DOC_FILE.test(k)) return err(400, "invalid_docs_path", `"${k.slice(0, 120)}" is not a docs file path. ${DOCS_HELP}`);
        if (typeof v !== "string") return err(400, "invalid_docs", `"${k}" must be text.`);
      }
      files = f as Record<string, string>;
    } else {
      const allow = rel ? "GET, PUT" : "GET, POST";
      return err(405, "method_not_allowed", `Use ${allow}.`, {}, { allow });
    }
    if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
    try {
      const snap = await snapshot(env);
      if (!snap.docs.has(id)) return snap.trashed.has(id) ? err(409, "in_trash", "The document is in CAD SI Trash; its docs can't be changed there. Nothing was changed.") : err(404, "document_gone", "CAD SI no longer has this document, so nothing was changed.");
      const r = await cadDocs("", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files }) });
      const body = await r.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
      if (r.status === 422) return err(422, "docs_rejected", `The docs were not stored: the CAD SI docs build found ${(body.problems as unknown[] | undefined)?.length ?? 0} problem(s), each listed in "problems" with its file, line, code, what and why. Nothing was changed.`, { problems: body.problems ?? [] });
      if (r.status === 400) return err(400, "invalid_docs", String((body as { detail?: unknown }).detail ?? "The CAD server refused the docs."));
      if (!r.ok) return err(502, "cad_refused", `The CAD server answered ${r.status}; nothing was changed.`);
      return json({ ...body, document: await view(env, accountId, id, snap), opens_in: "CAD SI: open the document; its Docs appear in the left browser and open in the Docs view.", woke_cad: true }, 200);
    } finally { await store(env).cadLock(accountId, false); }
  } catch (e) { return refusedByCad(e); }
}
