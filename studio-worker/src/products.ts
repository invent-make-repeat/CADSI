// Products: the top-level object of a library (STE product view). A Product is a document of its own, created like a
// Part or Design, but it has no geometry and never needs a CAD build: it is a name, where it lives, the Design(s) it
// holds and its docs (page docs, src/pages.ts). Every change is a new revision; Trash is a state; nothing is deleted.
//
// Where a Product may live: only the top folder of a library (a folder marked as a library that is not itself inside
// another library), and only one there. Subfolders of a library and plain folders can't hold one. Enforced on create,
// move and restore (here) and on every folder change that would break it (productFolderGuard, called by index.ts
// before a folder change reaches the CAD server): turning the library flag off, moving the folder (or a folder above
// it) so it ends up inside another library, marking a folder above it as a library, or deleting the folder.
//
// Web app routes (CAD SI session; index.ts has checked it):
//   GET  /studio/products                         Products this person may open (own, plus those in folders shared with them)
//   POST /studio/products                         create {name, folder_id, design_ids, docs_ids?, message?}
//   GET  /studio/products/<id>                    one Product with its revisions
//   POST /studio/products/<id>/open               what the Product view shows: the Product and a view address for its docs
//   POST /studio/products/<id>/revisions          update {name?, design_ids?, docs_ids?, expected_revision?, message?}
//   POST /studio/products/<id>/move               {folder_id}: to another library's top folder
//   POST /studio/products/<id>/trash|restore      owner only
//   .../export|package|share|download|step        403 exports_off (exports stay off)
// Reading and opening never wake the CAD container for the owner; changes that name a folder or a Design read the CAD
// server's folder and document lists (that wakes it, like any change in the app).
import { store, type Person } from "./auth";
import { PAGE_LIMITS, type PagesEnv } from "./pages";
import { canChange, folderTree, roleOf, scopeFor, treeChanged, type Role, type Scope, type Tree } from "./shares";

export const STUDIO_PRODUCTS = "/studio/products";
export const isStudioProductsPath = (p: string) => p === STUDIO_PRODUCTS || p.startsWith(STUDIO_PRODUCTS + "/");
const PRODUCT_ID = /^prd_[a-z0-9]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAGE_ID = /^pgd_[a-z0-9]{24}$/;
const NAME_MAX = 120;
const MAX_DESIGNS = 20, MAX_DOCS = 20;

type DesignRef = { id: string; name: string; kind: string };
interface ProductRow { id: string; account_id: string; name: string; revision: number; state: string; folder_id: string; design_ids: DesignRef[]; docs_ids: string[]; created_at: number; updated_at: number }
interface CadFolder { id: string; name: string; parent_id: string | null; library?: boolean }

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json({ detail: { code, message, ...extra } }, status);
const notFound = () => err(404, "not_found", "No such Product.");
const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
const newId = () => "prd_" + [...crypto.getRandomValues(new Uint8Array(24))].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const validName = (v: unknown): string | null => {
  const name = typeof v === "string" ? v.trim() : "";
  return name && name.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
};

async function cad<T>(env: PagesEnv, path: string): Promise<T | null> {
  const stub = env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> };
  const r = await stub.fetch(new Request(new URL(path, "https://cadsi.internal")));
  if (!r.ok) { await r.body?.cancel(); return null; }
  return r.json<T>();
}
const cadFolders = async (env: PagesEnv) => (await cad<{ folders: CadFolder[] }>(env, "/v1/folders"))?.folders ?? null;
async function cadDocument(env: PagesEnv, id: string): Promise<{ id: string; name: string; kind: string; deleted_at?: string | null } | null> {
  for (let offset = 0, page = 0; page < 500; page++, offset += 100) {
    const list = (await cad<{ documents: { id: string; name: string; kind: string }[] }>(env, `/v1/documents?limit=100&offset=${offset}`))?.documents ?? [];
    const hit = list.find((d) => d.id === id);
    if (hit) return hit;
    if (list.length < 100) break;
  }
  return null;
}

/** Why a folder can't hold a Product, or null when it can: it must be a library, and not inside another library. */
export function libraryRule(folders: Map<string, CadFolder>, folderId: string): null | { code: string; message: string } {
  const f = folders.get(folderId);
  if (!f) return { code: "no_such_folder", message: "No such folder." };
  if (!f.library) return { code: "not_a_library", message: `"${f.name}" isn't a library. A Product lives only in the top folder of a library (right-click a folder in Open and choose Use as library).` };
  for (let at = f.parent_id, n = 0; at && n < 18; n++) {
    const up = folders.get(at);
    if (!up) break;
    if (up.library) return { code: "inside_a_library", message: `"${f.name}" is inside the library "${up.name}". A Product lives only in the top folder of a library, not in a subfolder.` };
    at = up.parent_id;
  }
  return null;
}

/**
 * Before a folder change reaches the CAD server: refuses (409 product_rule) any change that would leave a Product
 * somewhere it may not be. Returns null when the change is fine (or touches no folder that matters).
 */
export async function productFolderGuard(env: PagesEnv, method: string, path: string, text: string): Promise<Response | null> {
  const m = /^\/v1\/folders\/([^/]+)$/.exec(path);
  if (!m || (method !== "POST" && method !== "DELETE")) return null;
  const present = ((await store(env).productsAll()) as ProductRow[]).filter((p) => p.state === "present");
  if (!present.length) return null;
  const id = decodeURIComponent(m[1]!);
  if (method === "DELETE") {
    const here = present.find((p) => p.folder_id === id);
    return here ? err(409, "product_rule", `This folder holds the Product "${here.name}", so it can't be deleted. Move the Product to Trash first. Nothing was changed.`, { product: { id: here.id, name: here.name } }) : null;
  }
  let body: Record<string, unknown> = {};
  try { const v = JSON.parse(text); if (v && typeof v === "object") body = v; } catch { return null; }
  if (!("library" in body) && !("parent_id" in body)) return null;
  const list = await cadFolders(env);
  if (!list) return null; // the CAD server will answer the change itself
  const folders = new Map(list.map((f) => [f.id, { ...f }]));
  const f = folders.get(id);
  if (!f) return null;
  if ("library" in body) f.library = body.library === true;
  if ("parent_id" in body) f.parent_id = typeof body.parent_id === "string" ? body.parent_id : null;
  for (const p of present) {
    const broken = libraryRule(folders, p.folder_id);
    if (broken) {
      const why = p.folder_id === id && "library" in body && !f.library ? `This folder holds the Product "${p.name}", so it has to stay a library.` : `The Product "${p.name}" would end up somewhere a Product can't be: ${broken.message}`;
      return err(409, "product_rule", why + " Nothing was changed.", { product: { id: p.id, name: p.name }, rule: broken.code });
    }
  }
  return null;
}

/** The person's role for a Product: owner for their own; otherwise what folder share gives them where it lives. */
async function roleFor(env: PagesEnv, person: Person, p: ProductRow, ctx: { a?: Scope; t?: Tree }): Promise<Role | null> {
  if (p.account_id === person.id) return "owner";
  ctx.a ??= await scopeFor(env, person);
  const item = ctx.a.items?.get(p.id) ?? null;   // a project share of this Product
  if (!ctx.a.shares.size) return item;
  ctx.t ??= await folderTree(env);
  const role = roleOf("f", p.folder_id, ctx.a, ctx.t);
  const folder = role === "owner" ? "editor" : role;
  return folder === "editor" || item === "editor" ? "editor" : folder ?? item;
}

async function view(env: PagesEnv, p: ProductRow, role: Role) {
  const docs = [];
  for (const id of p.docs_ids) {
    const d = (await store(env).pageDocAny(id)) as { id: string; name: string; state: string } | null;
    docs.push({ id, name: d?.name ?? null, state: d?.state ?? "unknown" });
  }
  return {
    id: p.id, kind: "product", name: p.name, revision: p.revision, state: p.state, folder_id: p.folder_id,
    designs: p.design_ids, docs, role, created_at: iso(p.created_at), updated_at: iso(p.updated_at),
  };
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > 64 * 1024) return null;
  if (!text) return {};
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

/** Checks where a Product goes: the folder must be visible to the person, changeable by them, and a library's top folder. */
async function checkFolder(env: PagesEnv, person: Person, folderId: unknown): Promise<string | Response> {
  if (typeof folderId !== "string" || !UUID.test(folderId)) return err(400, "invalid_folder", 'Send "folder_id": the library folder the Product goes in.');
  const a = await scopeFor(env, person), t = await folderTree(env);
  const role = roleOf("f", folderId, a, t);
  if (!role) return err(404, "no_such_folder", "No such folder. Nothing was changed.");
  if (!canChange(role)) return err(403, "reviewer", "You're a Reviewer of that folder, so a Product can't be put there. Nothing was changed.");
  const list = await cadFolders(env);
  if (!list) return err(503, "cad_unavailable", "The CAD server didn't answer. Try again. Nothing was changed.");
  const broken = libraryRule(new Map(list.map((f) => [f.id, f])), folderId);
  if (broken) return err(422, broken.code, broken.message + " Nothing was changed.");
  return folderId;
}

async function checkDesigns(env: PagesEnv, person: Person, raw: unknown): Promise<DesignRef[] | Response> {
  if (!Array.isArray(raw) || raw.length > MAX_DESIGNS || raw.some((v) => typeof v !== "string")) return err(400, "invalid_designs", `"design_ids" must be a list of up to ${MAX_DESIGNS} document ids.`);
  const a = await scopeFor(env, person), t = await folderTree(env);
  const out: DesignRef[] = [];
  for (const id of raw as string[]) {
    if (out.some((d) => d.id === id)) continue;
    const d = UUID.test(id) && roleOf("d", id, a, t) ? await cadDocument(env, id) : null;
    if (!d) return err(422, "unknown_document", `Document ${id.slice(0, 60)} isn't one you can open (or it is in Trash). Nothing was changed.`);
    if (d.kind !== "design" && d.kind !== "part") return err(422, "not_a_design", `"${d.name}" isn't a Design or Part. Nothing was changed.`);
    out.push({ id: d.id, name: d.name, kind: d.kind });
  }
  return out;
}

async function checkDocs(env: PagesEnv, person: Person, raw: unknown): Promise<string[] | Response> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_DOCS || raw.some((v) => typeof v !== "string")) return err(400, "invalid_docs", `"docs_ids" must be a list of up to ${MAX_DOCS} page doc ids.`);
  const out: string[] = [];
  for (const id of raw as string[]) {
    const d = (PAGE_ID.test(id) ? await store(env).pageDocAny(id) : null) as { id: string; account_id: string; folder_id: string | null; state: string } | null;
    let ok = !!d && d.state === "present";
    if (ok && d!.account_id !== person.id) {
      const a = await scopeFor(env, person);
      ok = !!d!.folder_id && a.shares.size > 0 && !!roleOf("f", d!.folder_id, a, await folderTree(env));
    }
    if (!ok) return err(422, "unknown_docs", `Docs ${id.slice(0, 60)} aren't page docs you can open (or they are in Trash). Nothing was changed.`);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

const commitError = (e: string, other?: string) =>
  e === "library_has_product" ? err(409, "library_has_product", `This library already has a Product${other ? ` ("${other}")` : ""}. A library holds one Product. Nothing was changed.`)
  : e === "name_taken" ? err(409, "name_taken", "You already have a Product with that name. Nothing was changed.")
  : e === "in_trash" ? err(409, "in_trash", "This Product is in Trash. Restore it first. Nothing was changed.")
  : err(409, "changed", "This Product changed since you opened it. Reload and try again. Nothing was changed.");

export async function handleStudioProducts(request: Request, env: PagesEnv, person: Person): Promise<Response> {
  const url = new URL(request.url), method = request.method;
  if (request.headers.get("sec-fetch-site") === "cross-site") return err(403, "cross_site", "Cross-site request refused.");
  const parts = url.pathname.slice(STUDIO_PRODUCTS.length).replace(/^\//, "").split("/").filter(Boolean);
  if (method !== "GET" && method !== "HEAD" && request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  if (parts.length === 0) {
    if (method === "GET") {
      const ctx: { a?: Scope; t?: Tree } = {};
      const out = [];
      for (const p of (await store(env).productsAll()) as ProductRow[]) {
        if (p.account_id !== person.id && p.state !== "present") continue;
        const role = await roleFor(env, person, p, ctx);
        if (role) out.push(await view(env, p, role));
      }
      return json({ products: out });
    }
    if (method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.");
    const b = await readBody(request);
    if (!b) return err(400, "invalid_json", "Send a JSON object.");
    const name = validName(b.name);
    if (!name) return err(400, "invalid_name", `Choose a name of 1 to ${NAME_MAX} characters.`);
    const folder = await checkFolder(env, person, b.folder_id); if (folder instanceof Response) return folder;
    const designs = await checkDesigns(env, person, b.design_ids ?? []); if (designs instanceof Response) return designs;
    const docs = await checkDocs(env, person, b.docs_ids); if (docs instanceof Response) return docs;
    // The library's owner owns its Product (an Editor making one in a shared library makes it for that library).
    const a = await scopeFor(env, person), t = await folderTree(env);
    let owner = person.id;
    for (let at: string | null = folder, n = 0; at && n < 18; n++) { const o = a.owners.get(`f:${at}`); if (o) { owner = o; break; } at = t.folderParent.get(at) ?? null; }
    const id = newId();
    const r = await store(env).productCommit({ accountId: owner, id, create: true, baseRevision: 0, name, folderId: folder, designIds: designs, docsIds: docs, by: person.id, message: typeof b.message === "string" ? b.message.slice(0, 500) : "Created" });
    if ("error" in r) return commitError(r.error, r.other);
    treeChanged();
    const row = (await store(env).productAny(id)) as ProductRow;
    return json({ product: await view(env, row, owner === person.id ? "owner" : "editor") }, 201);
  }
  const id = parts[0]!;
  const p = (PRODUCT_ID.test(id) ? await store(env).productAny(id) : null) as ProductRow | null;
  const role = p ? await roleFor(env, person, p, {}) : null;
  if (!p || !role || (p.state !== "present" && role !== "owner")) return notFound();
  const action = parts[1] ?? "";
  if (parts.length > 2) return err(404, "not_found", "Unknown path.");
  if (/^(export|package|share|download|step|archive)$/.test(action)) return err(403, "exports_off", "Exporting from CAD SI is turned off for now. Open and view it on cadsi.studio.");
  if (!action) {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET.");
    return json({ product: { ...(await view(env, p, role)), revisions: (await store(env).productRevisions(p.id)).map((r) => ({ ...r, created_at: iso(r.created_at) })) } });
  }
  if (method !== "POST") return err(405, "method_not_allowed", "Use POST.");
  if (action === "open") {
    if (p.state !== "present") return err(409, "in_trash", "This Product is in Trash. Restore it to open it.");
    let docs: { id: string; name: string; url: string; root: string; expires_at: string | null } | null = null;
    for (const docId of p.docs_ids) {
      const d = (await store(env).pageDocAny(docId)) as { id: string; name: string; revision: number; state: string; entry: string } | null;
      if (!d || d.state !== "present") continue;
      const v = await store(env).pageViewMint(d.id, d.revision, PAGE_LIMITS.viewTtlMs);
      docs = { id: d.id, name: d.name, url: `/studio/page-view/${v.token}/${d.entry.split("/").map(encodeURIComponent).join("/")}`, root: `/studio/page-view/${v.token}/`, expires_at: iso(v.expires_at) };
      break;
    }
    return json({ product: await view(env, p, role), docs });
  }
  if (!canChange(role)) return err(403, "reviewer", "You're a Reviewer here, so you can open and view this Product but not change it.");
  const b = await readBody(request);
  if (!b) return err(400, "invalid_json", "Send a JSON object.");
  if (action === "trash" || action === "restore") {
    if (role !== "owner") return err(403, "not_owner", "Only the Product's owner can move it to Trash or restore it.");
    if (action === "restore" && p.state !== "present") {
      // Where it was must still be a library's top folder.
      const list = await cadFolders(env);
      const broken = list ? libraryRule(new Map(list.map((f) => [f.id, f])), p.folder_id) : null;
      if (broken) return err(409, "product_rule", `It can't come back where it was: ${broken.message} Nothing was changed.`, { rule: broken.code });
    }
    const r = await store(env).productSetState(person.id, p.id, action === "trash" ? "in_trash" : "present");
    if (r !== "ok") return r === "not_found" ? notFound() : commitError(r);
    return json({ id: p.id, state: action === "trash" ? "in_trash" : "present" });
  }
  if (p.state !== "present") return commitError("in_trash");
  if (typeof b.expected_revision === "number" && b.expected_revision !== p.revision) return commitError("changed");
  let name = p.name, folder = p.folder_id, designs = p.design_ids, docs = p.docs_ids, message = "";
  if (action === "move") {
    const f = await checkFolder(env, person, b.folder_id); if (f instanceof Response) return f;
    folder = f; message = "Moved";
  } else if (action === "revisions") {
    if (b.name !== undefined) { const n = validName(b.name); if (!n) return err(400, "invalid_name", `Choose a name of 1 to ${NAME_MAX} characters.`); name = n; }
    if (b.design_ids !== undefined) { const d = await checkDesigns(env, person, b.design_ids); if (d instanceof Response) return d; designs = d; }
    if (b.docs_ids !== undefined) { const d = await checkDocs(env, person, b.docs_ids); if (d instanceof Response) return d; docs = d; }
    message = "Changed";
  } else return err(404, "not_found", "Unknown path.");
  if (typeof b.message === "string") message = b.message.slice(0, 500);
  const r = await store(env).productCommit({ accountId: p.account_id, id: p.id, create: false, baseRevision: p.revision, name, folderId: folder, designIds: designs, docsIds: docs, by: person.id, message });
  if ("error" in r) return commitError(r.error, r.other);
  return json({ product: await view(env, (await store(env).productAny(p.id)) as ProductRow, role) });
}
