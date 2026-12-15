// Folder share on cadsi.studio. A CAD SI folder (with everything in it, nested folders too) is shared with people by
// email, each as a Reviewer or an Editor. Nothing is copied: they open the live documents here, after signing in with
// a CAD SI email code like everyone else. The invitation link is only the folder's address on this site; it grants nothing.
//
// Who sees and may change what (decided here, in the Worker, before anything reaches the CAD server):
// - An item's role for a person comes from its folder chain (the item, then each parent folder up to the top):
//   owning the item or any folder up the chain makes them its owner; a folder up the chain shared with their email
//   gives that role (Editor beats Reviewer). Owner and Editor may change it; a Reviewer may only open and view it.
// - Every account sees only what it owns and what is shared with it. Items with no recorded owner anywhere up their
//   chain (made before folder share) belong to the workspace owner: the person account that already had them, chosen
//   once by AuthStore.chooseWorkspaceOwner. Nobody else sees them unless a folder holding them is shared.
// - Everyone else gets the same 404 as for an id that doesn't exist.
// - Only the folder's owner sees and changes who it is shared with. Recipients must be in the allowed sign-in domains
//   (checked by hash, like sign-in).
import { FROM, domainAllowed, normalizeEmail, store, type AuthEnv, type Person } from "./auth";

export type Role = "owner" | "editor" | "reviewer";
const RANK: Record<Role, number> = { reviewer: 1, editor: 2, owner: 3 };
const better = (a: Role | null, b: Role | null): Role | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
export const canChange = (role: Role | null) => role === "owner" || role === "editor";

export interface ShareEnv extends AuthEnv { CAD: DurableObjectNamespace }
export interface Scope { me: string; workspaceOwner: boolean; owners: Map<string, string>; shares: Map<string, Role>; reviewerAnywhere: boolean; items?: Map<string, Role> }
export interface Tree { folderParent: Map<string, string | null>; folderName: Map<string, string>; docFolder: Map<string, string | null>; folderLibrary?: Set<string> }

const SHARE_MAX = 50;
const INVITE_ROUNDS_PER_HOUR = 30;   // finished shares that invite someone new, per owner per hour

export async function scopeFor(env: ShareEnv, person: Person): Promise<Scope> {
  const raw = await store(env).shareAccess(person.id, person.email);
  return {
    me: person.id, workspaceOwner: raw.workspaceOwner,
    owners: new Map(raw.owners.map(([kind, id, acct]) => [`${kind}:${id}`, acct])),
    shares: new Map(raw.shares.map(([id, role]) => [id, (role === "editor" ? "editor" : "reviewer") as Role])),
    reviewerAnywhere: raw.reviewerAnywhere,
    // Project share (src/project-share.ts): items shared one by one (a document, a Product or a page doc).
    items: new Map((raw.items ?? []).map(([id, role]) => [id, (role === "editor" ? "editor" : "reviewer") as Role])),
  };
}

/** The workspace owner, and nothing anywhere is owned by anyone else or shared with them: everything is theirs. */
export const unrestricted = (a: Scope) => a.workspaceOwner && a.shares.size === 0 && !a.items?.size && [...a.owners.values()].every((o) => o === a.me);

async function cadList<T>(env: ShareEnv, path: string): Promise<T | null> {
  const stub = env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> };
  const r = await stub.fetch(new Request(new URL(path, "https://cadsi.internal")));
  if (!r.ok) { await r.body?.cancel(); return null; }
  return r.json<T>();
}

// The folder tree changes only through this Worker; a short cache keeps a burst of requests from re-reading it.
let cached: { at: number; tree: Tree } | null = null;
const TREE_MS = 3000;
export const treeChanged = () => { cached = null; };

/** Every folder's parent and every document's folder (live and in Trash), from the CAD server's list endpoints. */
export async function folderTree(env: ShareEnv): Promise<Tree> {
  if (cached && Date.now() - cached.at < TREE_MS) return cached.tree;
  const tree: Tree = { folderParent: new Map(), folderName: new Map(), docFolder: new Map(), folderLibrary: new Set() };
  const folders = await cadList<{ folders: { id: string; name: string; parent_id: string | null; library?: boolean }[] }>(env, "/v1/folders");
  for (const f of folders?.folders ?? []) { tree.folderParent.set(f.id, f.parent_id ?? null); tree.folderName.set(f.id, f.name); if (f.library) tree.folderLibrary!.add(f.id); }
  for (let offset = 0, page = 0; page < 500; page++, offset += 100) {
    const list = (await cadList<{ documents: { id: string; folder_id?: string | null }[] }>(env, `/v1/documents?limit=100&offset=${offset}`))?.documents ?? [];
    for (const d of list) tree.docFolder.set(d.id, d.folder_id ?? null);
    if (list.length < 100) break;
  }
  for (const d of (await cadList<{ documents: { id: string; folder_id?: string | null }[] }>(env, "/v1/trash"))?.documents ?? []) tree.docFolder.set(d.id, d.folder_id ?? null);
  cached = { at: Date.now(), tree };
  return tree;
}

/** This person's role for a folder ("f") or document ("d"), or null when they may not see it at all. */
export function roleOf(kind: "f" | "d", id: string, a: Scope, t: Tree): Role | null {
  let best: Role | null = null, ownedChain = false;
  if (kind === "d") {
    const owner = a.owners.get(`d:${id}`);
    if (owner) { if (owner === a.me) return "owner"; ownedChain = true; }
    best = a.items?.get(id) ?? null;   // a project share of this one document
  }
  let at: string | null = kind === "d" ? t.docFolder.get(id) ?? null : id;
  for (let n = 0; at && n < 18; n++) {
    const owner = a.owners.get(`f:${at}`);
    if (owner) { if (owner === a.me) return "owner"; ownedChain = true; }
    best = better(best, a.shares.get(at) ?? null);
    at = t.folderParent.get(at) ?? null;
  }
  if (best) return best;
  return !ownedChain && a.workspaceOwner ? "owner" : null;
}

/** Where a new or moved item would go: the role there (null at the top level means "the person's own top level"). */
export function roleAt(folderId: string | null, a: Scope, t: Tree): Role | null {
  return folderId ? roleOf("f", folderId, a, t) : "owner";
}

/** The account that owns a folder's chain (nearest explicit owner going up), or null when nobody does. */
export function chainOwner(folderId: string | null, a: Scope, t: Tree): string | null {
  for (let at = folderId, n = 0; at && n < 18; n++) {
    const owner = a.owners.get(`f:${at}`);
    if (owner) return owner;
    at = t.folderParent.get(at) ?? null;
  }
  return null;
}

/** After a person made or moved an item to a place with no recorded owner: it is recorded as theirs. */
export async function recordOwner(env: ShareEnv, kind: "f" | "d", id: string, folderId: string | null, a: Scope, t: Tree) {
  if (a.owners.has(`${kind}:${id}`) || chainOwner(folderId, a, t)) return;
  await store(env).setCadOwner(kind, id, a.me);
  a.owners.set(`${kind}:${id}`, a.me);
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP: /studio/folders/{id}/share and /studio/access (session required; the caller has checked it).

export const SHARE_PATH = /^\/studio\/(folders\/([^/]+)\/share(\/check)?|access)$/;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json({ detail: { code, message, ...extra } }, status);
const notFound = () => err(404, "not_found", "Folder not found.");

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return null;
  const text = await request.text();
  if (text.length > 64 * 1024) return null;
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

/** May this person manage the folder's share list? "claim": yes, and the folder has no owner yet (they become it). */
function manager(folderId: string, a: Scope, t: Tree): "owner" | "claim" | null {
  if (!t.folderParent.has(folderId)) return null;
  const owner = chainOwner(folderId, a, t);
  if (owner) return owner === a.me ? "owner" : null;
  return a.workspaceOwner ? "claim" : null;
}

async function checkRecipient(raw: unknown, me: Person): Promise<{ email: string } | { problem: string }> {
  const email = normalizeEmail(raw);
  if (!email) return { problem: "Enter a valid email address." };
  if (email === me.email) return { problem: "You own this folder already." };
  if (!(await domainAllowed(email))) return { problem: "That address can't sign in to CAD SI, so the folder can't be shared with it." };
  return { email };
}

function inviteBodies(folder: string, role: Role, from: string, link: string) {
  const what = role === "editor" ? "an Editor: you can open, view and change" : "a Reviewer: you can open and view";
  const text = `${from} shared the CAD SI folder "${folder}" with you as ${what} its parts and designs.\n\nOpen it: ${link}\n\nSign in with this email address; CAD SI sends you a one-time code. Nothing is downloaded: you work on the live folder on cadsi.studio.\n`;
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#111">
<p>${esc(from)} shared the CAD SI folder <b>${esc(folder)}</b> with you as ${esc(what)} its parts and designs.</p>
<p><a href="${esc(link)}" style="display:inline-block;padding:10px 16px;background:#1f4fd6;color:#fff;border-radius:6px;text-decoration:none;font-weight:600">Open the folder</a></p>
<p style="color:#555">Sign in with this email address; CAD SI sends you a one-time code. Nothing is downloaded: you work on the live folder on cadsi.studio.</p></body></html>`;
  return { text, html };
}

export async function handleShares(request: Request, env: ShareEnv, ctx: ExecutionContext, person: Person): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  const m = SHARE_PATH.exec(url.pathname)!;
  if (method !== "GET" && request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  const a = await scopeFor(env, person);
  const t = await folderTree(env);

  if (m[1] === "access") {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET.");
    const doc = url.searchParams.get("document"), folder = url.searchParams.get("folder");
    const kind = doc ? "d" : "f", id = doc ?? folder ?? "";
    if (!id) return err(400, "invalid_request", "Name a document or a folder.");
    const role = roleOf(kind, id, a, t);
    if (!role || (kind === "f" && !t.folderParent.has(id))) return err(404, "not_found", doc ? "Document not found." : "Folder not found.");
    const top = kind === "f" ? id : t.docFolder.get(id) ?? null;
    return json({ role, can_edit: canChange(role), can_manage_share: kind === "f" ? !!manager(id, a, t) : false, folder_id: top });
  }

  const folderId = decodeURIComponent(m[2]!);
  const role = roleOf("f", folderId, a, t);
  if (!role || !t.folderParent.has(folderId)) return notFound();
  const manages = manager(folderId, a, t);
  const name = t.folderName.get(folderId) ?? "Folder";

  if (m[3]) {   // POST .../share/check {email}: may this address be added? (Nothing is saved.)
    if (method !== "POST") return err(405, "method_not_allowed", "Use POST.");
    if (!manages) return err(403, "not_owner", "Only the folder's owner can change who it is shared with.");
    if (!(await store(env).hit("share-check:" + person.id, 300, 3600 * 1000))) return err(429, "rate_limited", "Too many checks. Try again later.");
    const body = await readBody(request);
    const checked = await checkRecipient(body?.email, person);
    if ("problem" in checked) return err(422, "not_allowed", checked.problem);
    return json({ email: checked.email, ok: true });
  }

  if (method === "GET") {
    if (!manages) return json({ folder: { id: folderId, name }, role, can_manage: false, members: null });
    const members = await store(env).folderShareList(folderId);
    return json({ folder: { id: folderId, name }, role: "owner", can_manage: true, members: members.map((x) => ({ email: x.email, role: x.role })) });
  }
  if (method !== "PUT") return err(405, "method_not_allowed", "Use GET or PUT.");
  if (!manages) return err(403, "not_owner", "Only the folder's owner can change who it is shared with.");
  const body = await readBody(request);
  const list = body?.members;
  if (!Array.isArray(list)) return err(400, "invalid_request", 'Send {"members": [{"email": "...", "role": "reviewer" | "editor"}]}.');
  if (list.length > SHARE_MAX) return err(422, "too_many", `A folder can be shared with at most ${SHARE_MAX} people.`);
  const members: { email: string; role: string }[] = [];
  const problems: { email: string; problem: string }[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const raw = (item as { email?: unknown })?.email, r = (item as { role?: unknown })?.role;
    const checked = await checkRecipient(raw, person);
    if ("problem" in checked) { problems.push({ email: typeof raw === "string" ? raw.slice(0, 254) : "", problem: checked.problem }); continue; }
    if (r !== "reviewer" && r !== "editor") { problems.push({ email: checked.email, problem: "Choose Reviewer or Editor." }); continue; }
    if (seen.has(checked.email)) continue;
    seen.add(checked.email);
    members.push({ email: checked.email, role: r });
  }
  // All or nothing: one address that can't be shared with refuses the whole change, so nothing is half-applied.
  if (problems.length) return err(422, "not_allowed", "Some addresses can't be added, so nothing was changed.", { problems });
  const previous = new Set((await store(env).folderShareList(folderId)).map((x) => x.email));
  const fresh = members.filter((x) => !previous.has(x.email)).length;
  if (fresh && !(await store(env).hit("share-invite:" + person.id, INVITE_ROUNDS_PER_HOUR, 3600 * 1000))) {
    return err(429, "rate_limited", "Too many invitations this hour. Try again later; nothing was changed.");
  }
  const result = await store(env).folderShareReplace(folderId, person.id, manages === "claim", members);
  if ("error" in result) return err(403, "not_owner", "Only the folder's owner can change who it is shared with.");
  // One invitation per person newly on the list. Moving someone between Reviewer and Editor, or removing them, sends nothing.
  const link = `${url.origin}/?folder=${encodeURIComponent(folderId)}`;
  const roles = new Map(members.map((x) => [x.email, x.role as Role]));
  for (const email of result.added) {
    ctx.waitUntil(env.EMAIL.send({ to: email, from: FROM, subject: `${person.name} shared a CAD SI folder with you`, ...inviteBodies(name, roles.get(email) ?? "reviewer", person.name, link) })
      .then(() => console.log(JSON.stringify({ kind: "share-invite-sent" })),
            (e: unknown) => console.log(JSON.stringify({ kind: "share-invite-failed", code: (e as { code?: string })?.code ?? "unknown" }))));
  }
  treeChanged();
  return json({ folder: { id: folderId, name }, role: "owner", can_manage: true, members: result.members.map((x) => ({ email: x.email, role: x.role })), invited: result.added.length });
}
