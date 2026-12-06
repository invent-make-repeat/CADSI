// Materials for a connected Bot (MCP list_materials, create_material, set_material; src/mcp-material.ts).
//
// CAD SI already has one material system: a Part (main.py) or a Design's own component (components/<id>.py) carries
// `model.material("<id>")`, the build reports mass from the material's density, and a person's own materials ("my:" ids) are
// registered with every build. These routes only read and edit that statement, so every change is an ordinary revision of the
// document (same build check as any source revision) and nothing is stored beside the source.
//
//   GET  materials[?query=&category=&source=standard|custom|all&limit=]   the standard library (src/materials-lib.ts, kg/m3) and this library's custom materials
//   POST materials {name, density_kg_m3, description?, color?, category?}  a custom material of this library; a name that is already a standard or custom material returns that one (created: false)
//   GET  documents/<id>/material        a Part's material, a Design's own components' materials, and each linked instance's (read only)
//   POST documents/<id>/material {material?, components?, expected_revision?, skip_build?}   set (or null: clear) the material of a Part, or of a Design's OWN components;
//        a linked part or assembly is refused (400 linked_instance: set its origin document's material). Reviewers are refused.
// Custom materials belong to the library (account) that made them. Nothing here touches a security class or writes cost.
import { store } from "./auth";
import { cadJson, type Doc, type LibraryCadEnv } from "./library-cad";
import { STANDARD_MATERIALS } from "./materials-lib";

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200, headers: HeadersInit = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const err = (status: number, code: string, message: string, extra: Json = {}, headers: HeadersInit = {}) => json({ detail: { code, message, ...extra } }, status, headers);

export const CATEGORIES = ["aluminum", "cast-iron", "ceramic", "composite", "construction", "copper", "elastomer", "glass", "metal", "nickel", "other", "plastic", "precious", "printing", "stainless", "steel", "titanium", "wood"];
const COLOR = /^#[0-9a-fA-F]{6}$/;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const bare = (s: string) => norm(s.replace(/\s*\([^)]*\)\s*$/, ""));   // a standard name without its trailing designations: "Stainless 304"

interface Own { id: string; name: string; category: string; description?: string; color?: string | null; properties?: { density?: number }; library?: string; updated_at?: string }
export interface MaterialRow { id: string; name: string; category: string; density_kg_m3: number | null; color: string | null; source: "standard" | "custom"; description?: string; scope?: "library" | "workspace" }

const standardRow = (r: (typeof STANDARD_MATERIALS)[number]): MaterialRow => ({ id: r[0], name: r[1], category: r[2], density_kg_m3: r[3], color: r[4], source: "standard" });
const STANDARD = new Map(STANDARD_MATERIALS.map((r) => [r[0], standardRow(r)]));
const customRow = (m: Own, accountId: string): MaterialRow => ({ id: m.id, name: m.name, category: m.category, density_kg_m3: typeof m.properties?.density === "number" ? Math.round(m.properties.density * 1000 * 1000) / 1000 : null,
  color: m.color ?? null, source: "custom", description: m.description ?? "", scope: m.library === accountId ? "library" : "workspace" });

/** The custom materials this library can use: made by it, or by the workspace before materials were tagged (never another library's). */
export async function customMaterials(env: LibraryCadEnv, accountId: string): Promise<MaterialRow[]> {
  const got = await cadJson<{ materials?: Own[] }>(env, "/v1/materials");
  return (got.body?.materials ?? []).filter((m) => !m.library || m.library === accountId).map((m) => customRow(m, accountId)).sort((a, b) => a.name.localeCompare(b.name));
}

/** A material id, or an exact (case-insensitive) unique name, as the id model.material takes; null when it is neither. */
export function resolveMaterial(value: string, custom: MaterialRow[]): { id: string } | { error: string } {
  const v = value.trim();
  if (STANDARD.has(v) || custom.some((c) => c.id === v)) return { id: v };
  const everything = [...STANDARD.values(), ...custom];
  let hits = everything.filter((m) => norm(m.name) === norm(v));
  if (!hits.length) hits = everything.filter((m) => m.source === "standard" && bare(m.name) === bare(v));
  if (hits.length === 1) return { id: hits[0]!.id };
  if (hits.length > 1) return { error: `"${v.slice(0, 60)}" names more than one material (${hits.map((h) => h.id).join(", ")}); send the id.` };
  return { error: "" };
}

const describe = (id: string | null | undefined, custom: MaterialRow[]) => {
  if (!id) return null;
  const m = STANDARD.get(id) ?? custom.find((c) => c.id === id);
  return m ? { id, name: m.name, density_kg_m3: m.density_kg_m3, source: m.source, category: m.category } : { id, name: null, density_kg_m3: null, source: "unknown", note: "Not a standard material or one of this library's custom materials." };
};

export async function handleMaterials(request: Request, env: LibraryCadEnv, accountId: string): Promise<Response> {
  if (request.method === "GET") {
    const url = new URL(request.url);
    const query = norm(url.searchParams.get("query") ?? ""), category = url.searchParams.get("category") ?? "", source = url.searchParams.get("source") ?? "all";
    if (!["all", "standard", "custom"].includes(source)) return err(400, "invalid_source", 'source is "standard", "custom" or "all".');
    if (category && !CATEGORIES.includes(category)) return err(400, "invalid_category", `category is one of: ${CATEGORIES.join(", ")}.`);
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "500", 10) || 500, 1), 500);
    const words = query.split(" ").filter(Boolean);
    const keep = (m: MaterialRow) => (!category || m.category === category) && words.every((w) => `${m.id} ${m.name} ${m.category}`.toLowerCase().includes(w));
    const custom = source === "standard" ? [] : (await customMaterials(env, accountId)).filter(keep);
    const standardAll = source === "custom" ? [] : STANDARD_MATERIALS.map(standardRow).filter(keep);
    const standard = standardAll.slice(0, limit);
    return json({ standard, custom, standard_total: standardAll.length, ...(standardAll.length > standard.length ? { truncated: true, note: "More standard materials match; narrow it with query or category, or raise limit." } : {}),
      units: "density_kg_m3 is kg per cubic metre", categories: CATEGORIES, woke_cad: source !== "standard",
      how_to_use: "set_material takes an id (a standard id such as steel-a36, or a custom 'my:…' id) or an exact material name." });
  }
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use GET to list materials or POST to create a custom one.", {}, { allow: "GET, POST" });
  let body: Json;
  try { const v = await request.json<unknown>(); if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error(); body = v as Json; } catch { return err(400, "invalid_json", "Send a JSON object."); }
  const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) return err(400, "invalid_material", "name is text of 1 to 100 characters.");
  const density = body.density_kg_m3;
  if (typeof density !== "number" || !Number.isFinite(density) || density <= 0 || density > 30000) return err(400, "invalid_material", "density_kg_m3 is a number above 0 and at most 30000 (kg per cubic metre; water is 1000).");
  const description = body.description === undefined || body.description === null ? "" : body.description;
  if (typeof description !== "string" || description.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description)) return err(400, "invalid_material", "description is text of at most 1000 characters.");
  if (body.color !== undefined && body.color !== null && (typeof body.color !== "string" || !COLOR.test(body.color))) return err(400, "invalid_material", "color is a hex color such as #b08d57.");
  const category = body.category === undefined ? "other" : body.category;
  if (typeof category !== "string" || !CATEGORIES.includes(category)) return err(400, "invalid_material", `category is one of: ${CATEGORIES.join(", ")} (default other).`);
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
  try {
    const custom = await customMaterials(env, accountId);
    const same = [...STANDARD.values(), ...custom].find((m) => norm(m.name) === norm(name) || (m.source === "standard" && (m.id === norm(name) || bare(m.name) === bare(name))));
    if (same) return json({ created: false, reason: "duplicate_name", message: `${same.source === "standard" ? "A standard" : "A custom"} material is already called "${same.name}"; use it.`, material: same, woke_cad: true });
    const made = await cadJson<Own>(env, "/v1/materials", "POST", { name, category, description, color: typeof body.color === "string" ? body.color.toLowerCase() : null, properties: { density: density / 1000 }, library: accountId });
    if (!made.body?.id) return err(502, "cad_refused", "The CAD server did not create the material.");
    return json({ created: true, material: customRow(made.body, accountId), woke_cad: true }, 201);
  } catch (e) {
    return err(502, "cad_refused", e instanceof Error ? e.message.slice(0, 300) : "The CAD server did not create the material.");
  } finally { await store(env).cadLock(accountId, false); }
}

// ---- A document's materials ----

interface FileInfo { material: string | null; bodies: Record<string, string>; editable: boolean; reason?: string }
interface OriginInfo { material?: string | null; bodies?: Record<string, string>; components?: Record<string, string>; component_count?: number }
interface CadView { document_id: string; revision: number; kind: string; document: FileInfo & { applies: boolean; note?: string }; components: Record<string, FileInfo>;
  linked_instances: { instance: string; link: string; document_id: string | null; pinned_revision: number | null; latest_revision: number | null; kind: string | null; latest: OriginInfo | null; pinned: OriginInfo | null }[] }

const one = (f: FileInfo, custom: MaterialRow[]) => ({ material: describe(f.material, custom), ...(Object.keys(f.bodies ?? {}).length ? { body_overrides: Object.fromEntries(Object.entries(f.bodies).map(([b, id]) => [b, describe(id, custom)])) } : {}),
  editable: f.editable, ...(f.reason ? { reason: f.reason } : {}) });
const origin = (o: OriginInfo | null | undefined, custom: MaterialRow[]) => !o ? null
  : o.components !== undefined ? { components: Object.fromEntries(Object.entries(o.components).map(([c, id]) => [c, describe(id, custom)])), component_count: o.component_count ?? null }
    : { material: describe(o.material, custom), ...(o.bodies && Object.keys(o.bodies).length ? { body_overrides: Object.fromEntries(Object.entries(o.bodies).map(([b, id]) => [b, describe(id, custom)])) } : {}) };

export const MATERIAL_NOTE = "Material is the model.material statement in a Part's main.py or in a Design's own component file components/<id>.py; mass uses its density. A linked part or assembly shows its origin's material, read only here: inherited.pinned is what this design's build uses (the revision its link pins), origin_latest is the origin's newest revision; they differ until the link is updated. Change the origin document with set_material.";

/** The materials view of one document for this caller (wakes CAD). */
export async function materialsView(env: LibraryCadEnv, accountId: string, id: string): Promise<Json | null> {
  const got = await cadJson<CadView>(env, `/v1/documents/${id}/material`);
  if (got.status !== 200 || got.body?.document_id !== id) return null;
  const v = got.body, custom = await customMaterials(env, accountId);
  const can = new Map<string, boolean>();
  for (const r of v.linked_instances) if (r.document_id && !can.has(r.document_id)) can.set(r.document_id, await store(env).cadOwnsDocument(accountId, r.document_id));
  return {
    document_id: id, revision: v.revision, kind: v.kind,
    document: v.document.applies ? { applies: true, ...one(v.document, custom) } : { applies: false, note: v.document.note },
    components: Object.fromEntries(Object.entries(v.components).map(([c, f]) => [c, one(f, custom)])),
    linked_instances: v.linked_instances.map((r) => {
      const base = { instance: r.instance, link: r.link, document_id: r.document_id, pinned_revision: r.pinned_revision, latest_revision: r.latest_revision, editable: false, edit_in: r.document_id };
      if (!r.document_id || !can.get(r.document_id)) return { ...base, readable: false, note: "You can't read the origin document, so its material is not shown." };
      const pinned = origin(r.pinned, custom), latest = origin(r.latest, custom);
      const differs = JSON.stringify(pinned) !== JSON.stringify(latest);
      return { ...base, readable: true, inherited: { from_revision: r.pinned_revision, ...(pinned ?? { unavailable: true }) }, origin_latest: latest, differs,
        ...(differs ? { note: "The origin's latest material differs from the pinned revision this design builds with; update the link (pins: latest) to take it." } : {}) };
    }),
    note: MATERIAL_NOTE,
  };
}

export interface MaterialDeps {
  buildCheck: (env: LibraryCadEnv, name: string, kind: string, code: string, files: Record<string, string>, links: Record<string, unknown>) => Promise<{ status: "succeeded" | "failed" | "timed_out"; id?: string; error?: string }>;
  note: (env: LibraryCadEnv, accountId: string, id: string, saved: Doc) => Promise<void>;
}
interface PlanReply { code: string; files: Record<string, string>; changes: { target: string; from: string | null; to: string | null; changed: boolean }[]; changed: boolean; message: string | null }

/** Material text of a request's keys → ids (names resolved); null clears. A refusal is the reply. */
function ids(body: Json, custom: MaterialRow[]): { send: Json } | { problem: string } {
  const send: Json = {};
  const one_ = (v: unknown, where: string): string | null | { problem: string } => {
    if (v === null) return null;
    if (typeof v !== "string" || !v.trim() || v.length > 100) return { problem: `${where} is a material id or name (text), or null to clear it.` };
    const r = resolveMaterial(v, custom);
    if ("id" in r) return r.id;
    return { problem: r.error || `${where}: "${v.trim().slice(0, 60)}" is not a standard material or one of this library's custom materials (list_materials; create_material makes a custom one).` };
  };
  if (body.material !== undefined) { const r = one_(body.material, "material"); if (r !== null && typeof r === "object") return r; send.material = r; }
  if (body.components !== undefined) {
    if (body.components === null || typeof body.components !== "object" || Array.isArray(body.components) || !Object.keys(body.components).length) return { problem: 'components is an object {"<own component id>": "<material id or name>" | null}.' };
    const out: Json = {};
    for (const [c, v] of Object.entries(body.components as Json)) { const r = one_(v, `components.${c.slice(0, 40)}`); if (r !== null && typeof r === "object") return r; out[c] = r; }
    send.components = out;
  }
  if (!Object.keys(send).length) return { problem: "Send material (for a Part) or components (for a Design's own components)." };
  return { send };
}

export async function handleDocMaterial(request: Request, env: LibraryCadEnv, accountId: string, id: string, role: string | null, deps: MaterialDeps): Promise<Response> {
  if (request.method === "GET") {
    const v = await materialsView(env, accountId, id);
    return v ? json({ ...v, woke_cad: true }) : err(502, "cad_refused", "The CAD server couldn't read this document's material.");
  }
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.", {}, { allow: "GET, POST" });
  if (role === "reviewer") return err(403, "reviewer", "You're a Reviewer here, so this document can't be changed. Nothing was changed.");
  if (role !== "owner" && role !== "editor") return err(404, "not_found", "No such document in your agent library.");
  let body: Json;
  try { const v = await request.json<unknown>(); if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error(); body = v as Json; } catch { return err(400, "invalid_json", "Send a JSON object."); }
  if (body.expected_revision !== undefined && (!Number.isInteger(body.expected_revision) || (body.expected_revision as number) < 1)) return err(400, "invalid_material", "expected_revision is a whole number.");
  if (body.skip_build !== undefined && typeof body.skip_build !== "boolean") return err(400, "invalid_material", "skip_build is true or false.");
  if (!(await store(env).cadLock(accountId, true))) return err(409, "busy", "Another change or sync for this library is running. Try again in a moment.", {}, { "retry-after": "5" });
  try {
    const custom = await customMaterials(env, accountId);
    const checked = ids(body, custom);
    if ("problem" in checked) return err(400, "invalid_material", checked.problem + " Nothing was changed.");
    let planned: PlanReply;
    try {
      const r = await cadJson<PlanReply & { revision: number }>(env, `/v1/documents/${id}/material/edit`, "POST", { ...checked.send, ...(body.expected_revision !== undefined ? { revision: body.expected_revision } : {}) });
      if (r.status === 404) return err(404, "document_gone", "CAD SI no longer has this document, so nothing was changed.");
      if (r.status !== 200) return err(502, "cad_refused", "The CAD server could not plan the change.");
      planned = r.body;
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (/: 409 Document changed/.test(message)) return err(409, "changed", "The document changed since you read it; nothing was changed. Read it again and retry.");
      if (/: 409\b/.test(message)) return err(409, "in_trash", "The document is in CAD SI Trash; nothing was changed.");
      const m = /: 422 ([a-z_]+): (.*)$/s.exec(message);
      if (m) return err(400, m[1]!, `${m[2]!.slice(0, 400)} Nothing was changed.`);
      return err(502, "cad_refused", "The CAD server did not plan the change.");
    }
    const doc = (await cadJson<Doc & { links?: Record<string, unknown>; preview_build_id?: string | null }>(env, `/v1/documents/${id}`)).body;
    if (!doc || doc.id !== id) return err(404, "document_gone", "CAD SI no longer has this document, so nothing was changed.");
    const changes = planned.changes.map(({ target, from, to, changed }) => ({ target: target === "document" ? "document" : `component ${target}`, from, to, changed }));
    if (!planned.changed) return json({ changed: false, reason: "That material is already set.", revision: doc.revision, changes, ...(await shapeAfter(env, accountId, id)), woke_cad: true });
    let build: { status: string; id?: string; error?: string } = { status: "skipped" };
    if (body.skip_build !== true) {
      build = await deps.buildCheck(env, doc.name, doc.kind, planned.code, planned.files, doc.links ?? {});
      if (build.status === "failed") return err(422, "build_failed", 'The edited source does not build on the hosted CAD SI build, so no revision was added. Nothing was changed. (Send "skip_build": true to save the material anyway.)', { build });
      if (build.status === "timed_out") return err(422, "build_timeout", "The hosted CAD SI build did not finish in time. No revision was added; nothing was changed. Try again.", { build });
    }
    const saved = await cadJson<Doc>(env, `/v1/documents/${id}`, "PUT", { name: doc.name, kind: doc.kind, code: planned.code, files: planned.files, links: doc.links ?? {}, revision: doc.revision,
      preview_build_id: build.status === "succeeded" ? build.id : null, message: (planned.message ?? "Changed material").slice(0, 200) });
    if (saved.status !== 200 || saved.body?.id !== id || saved.body.revision !== doc.revision + 1) return err(502, "cad_refused", "The CAD server did not add the revision; nothing else was changed.");
    await deps.note(env, accountId, id, saved.body);
    return json({ changed: true, previous_revision: doc.revision, revision: saved.body.revision, changes, build, ...(await shapeAfter(env, accountId, id)), woke_cad: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (/: 409\b/.test(message)) return err(409, "changed", "The document changed while it was being changed; nothing was changed. Read it again and retry.");
    return err(502, "cad_refused", "The CAD server did not save the change.");
  } finally { await store(env).cadLock(accountId, false); }
}

const shapeAfter = async (env: LibraryCadEnv, accountId: string, id: string) => { const v = await materialsView(env, accountId, id).catch(() => null); return v ? { materials: v } : {}; };
