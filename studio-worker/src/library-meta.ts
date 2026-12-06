// Part number and Description of a document (kept in its record on the CAD server, beside the source, not in it).
//
//   GET  documents/<id>/metadata   {part_number, description, instance_properties, revision}      (WAKES CAD)
//   POST documents/<id>/metadata   {part_number?, description?, instance_properties?, expected_revision?}
//        A field left out stays; "" clears it. instance_properties is a design's override per placed instance
//        ({"<instance>": {part_number?, description?}}, null removes one). A new revision with the same source: the
//        history lists it and the preview stays. Only for the owner's or an editor's document.   (WAKES CAD)
//   A linked part or assembly placed in a design is READ ONLY there: GET lists it under linked_instances with its origin
//   document and the origin's current (latest revision) part_number/description (effective = inherited), and POST refuses an
//   override for it (400 linked_instance: edit the origin document). The origin's values are left out unless the caller can read it.
// library-docs.ts calls handleMetadata for the "metadata" action; mcp-meta.ts has the MCP tool.
import { store } from "./auth";
import { cadJson, type Doc, type LibraryCadEnv } from "./library-cad";

interface Props { part_number?: string; description?: string }
interface LinkedRow { instance: string; link: string; document_id: string | null; name?: string | null; kind?: string | null; pinned_revision?: number | null; latest_revision?: number | null; part_number?: string; description?: string; trashed?: boolean }
interface MetaDoc extends Doc { revision: number; part_number?: string; description?: string; instance_properties?: Record<string, Props>; linked_instances?: LinkedRow[]; ignored_linked_overrides?: number }

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const err = (status: number, code: string, message: string, headers: HeadersInit = {}) => json({ detail: { code, message } }, status, headers);
const FIELD = { part_number: "Part number", description: "Description" } as const;
const MAX = { part_number: 64, description: 500 } as const;

const shape = (d: MetaDoc, linked?: Record<string, unknown>[]) => ({
  document_id: d.id, name: d.name, revision: d.revision, part_number: d.part_number ?? "", description: d.description ?? "", instance_properties: d.instance_properties ?? {},
  ...(linked ? { linked_instances: linked, linked_note: LINKED_NOTE } : {}),
  ...(d.ignored_linked_overrides ? { ignored_linked_overrides: d.ignored_linked_overrides } : {}),
});
export const LINKED_NOTE = "Linked parts and assemblies are read only in a design: they show their origin document's current part number and description (effective = inherited) and take no override here. Edit the origin document (document_id in the row) with set_document_metadata. instance_properties holds overrides only for the design's own components.";
const LINKED_REFUSED = /read only in this design/;

/** The linked instances of a design for this caller: the origin's values only when the caller can read the origin (else omitted, not leaked). */
export async function linkedView(env: LibraryCadEnv, accountId: string, rows: LinkedRow[] | undefined): Promise<Record<string, unknown>[] | undefined> {
  if (!rows?.length) return rows ? [] : undefined;
  const can = new Map<string, boolean>();
  for (const r of rows) if (r.document_id && !can.has(r.document_id)) can.set(r.document_id, await store(env).cadOwnsDocument(accountId, r.document_id));
  return rows.map((r) => {
    const base = { instance: r.instance, link: r.link, document_id: r.document_id, pinned_revision: r.pinned_revision ?? null, editable: false, edit_in: r.document_id };
    if (!r.document_id || !can.get(r.document_id)) return { ...base, readable: false, note: "You can't read the origin document, so its part number and description are not shown." };
    const part_number = r.part_number ?? "", description = r.description ?? "";
    return { ...base, readable: true, name: r.name ?? null, kind: r.kind ?? null, latest_revision: r.latest_revision ?? null, ...(r.trashed ? { in_trash: true } : {}),
      part_number, description, override: null, effective: { part_number, description } };
  });
}

/** Checks the request's fields (text, short, no control characters); returns what to send to the CAD server, or the refusal text. */
export function metadataBody(body: Record<string, unknown>): { send: Record<string, unknown> } | { problem: string } {
  const send: Record<string, unknown> = {};
  const text = (key: "part_number" | "description", v: unknown): string | null => {
    if (v === null) return "";
    if (typeof v !== "string") return null;
    const t = v.trim();
    if (t.length > MAX[key] || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(t) || (key === "part_number" && t.includes("\n"))) return null;
    return t;
  };
  for (const key of ["part_number", "description"] as const) {
    if (body[key] === undefined) continue;
    const t = text(key, body[key]);
    if (t === null) return { problem: `${FIELD[key]} must be text of at most ${MAX[key]} characters${key === "part_number" ? ", on one line" : ""}.` };
    send[key] = t;
  }
  if (body.instance_properties !== undefined) {
    const given = body.instance_properties;
    if (given === null || typeof given !== "object" || Array.isArray(given)) return { problem: "instance_properties is an object of instance names." };
    const out: Record<string, unknown> = {};
    for (const [name, v] of Object.entries(given as Record<string, unknown>)) {
      if (!name.trim() || name.length > 128) return { problem: "An instance name is 1 to 128 characters." };
      if (v === null) { out[name] = null; continue; }
      if (typeof v !== "object" || Array.isArray(v) || Object.keys(v as object).some((k) => k !== "part_number" && k !== "description")) return { problem: "An instance override holds part_number and description only (or null to remove it)." };
      const one: Record<string, string> = {};
      for (const key of ["part_number", "description"] as const) {
        const raw = (v as Record<string, unknown>)[key];
        if (raw === undefined) continue;
        const t = text(key, raw);
        if (t === null) return { problem: `${FIELD[key]} of "${name}" must be short text.` };
        one[key] = t;
      }
      out[name] = one;
    }
    send.instance_properties = out;
  }
  if (!Object.keys(send).length) return { problem: "Send part_number, description or instance_properties." };
  return { send };
}

export async function handleMetadata(request: Request, env: LibraryCadEnv, accountId: string, id: string, role: string | null): Promise<Response> {
  if (request.method === "GET") {
    const got = await cadJson<MetaDoc>(env, `/v1/documents/${id}`);
    if (got.status !== 200 || got.body?.id !== id) return err(502, "cad_refused", "The CAD server couldn't read this document.");
    return json({ ...shape(got.body, await linkedView(env, accountId, got.body.linked_instances)), woke_cad: true });
  }
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.", { allow: "GET, POST" });
  if (role === "reviewer") return err(403, "reviewer", "You're a Reviewer here, so this document can't be changed. Nothing was changed.");
  if (role !== "owner" && role !== "editor") return err(404, "not_found", "No such document in your agent library.");
  let body: Record<string, unknown>;
  try {
    const v = await request.json<unknown>();
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error();
    body = v as Record<string, unknown>;
  } catch { return err(400, "invalid_json", "Send a JSON object."); }
  const checked = metadataBody(body);
  if ("problem" in checked) return err(400, "invalid_metadata", checked.problem);
  if (body.expected_revision !== undefined && !Number.isInteger(body.expected_revision)) return err(400, "invalid_metadata", "expected_revision is a whole number.");
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", { "retry-after": "5" });
  try {
    const saved = await cadJson<MetaDoc>(env, `/v1/documents/${id}/properties`, "PUT", { ...checked.send, ...(body.expected_revision !== undefined ? { revision: body.expected_revision } : {}) });
    if (saved.status === 404) return err(404, "document_gone", "CAD SI no longer has this document, so nothing was changed.");
    if (saved.status !== 200 || saved.body?.id !== id) return err(502, "cad_refused", "The CAD server did not save the change.");
    await store(env).cadDocNote(accountId, id, { name: saved.body.name, revision: saved.body.revision, checked: true });
    return json({ changed: true, ...shape(saved.body), woke_cad: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (/: 409\b/.test(message)) return err(409, "changed", "The document changed while it was being changed; nothing was changed. Read it again and retry.");
    if (/: 422\b/.test(message) && LINKED_REFUSED.test(message)) return err(400, "linked_instance", `${message.replace(/^.*?: 422 /, "").slice(0, 300)} Nothing was changed.`);
    if (/: 422\b/.test(message)) return err(400, "invalid_metadata", "The CAD server refused those values; nothing was changed.");
    return err(502, "cad_refused", "The CAD server did not save the change.");
  } finally { await store(env).cadLock(accountId, false); }
}
