// Project share: share a whole project in one action. The root is a Product (its Designs/Parts and its page docs) or a Design;
// every document they link is added too, through links at any depth, each once. It reuses folder share's model: people by
// email, each a Reviewer or an Editor, live documents only (nothing is copied, no share link, exports stay off). Because the
// documents of one project sit in different folders, the share is recorded per item (AuthStore item_shares), and roleOf
// counts it like a folder share on that one item.
//
// Rules (enforced here, in the Worker; tested in test/project_share_test.mjs):
// - Only items the caller owns are shared. Anything else in the project (an item they only edit or review, or a linked
//   document they can't open at all) is skipped and listed in the reply; nothing fails silently.
// - Confidential cost access is never part of a project share. A body that asks for it (any cost / confidential / grant
//   field) is refused with nothing changed; that stays on the per-document grant (src/private-costs.ts). A Public document
//   that holds cost records is skipped, because on Public anyone who can open it may read its costs.
// - Making documents Public is optional ("make_public": true) and needs "confirm_public": true; without it the reply is a
//   409 public_warning naming every document that would become Public, and nothing changes. A document holding
//   confidential data is never made Public here (its own Classify dialog has that warning). Agents never make anything
//   Public through this route.
// - Additive: people already on an item keep their place unless named here (then their role is set as asked). Folder
//   shares are not touched.
import { FROM, domainAllowed, normalizeEmail, store, type Person } from "./auth";
import type { LibraryCadEnv } from "./library-cad";
import { cadClassOf, setCadClass } from "./doc-class";
import { documentsWithCosts, libraryOf, publicExposure, sweepGrants } from "./confidential";
import { folderTree, roleOf, scopeFor, treeChanged, type Role, type Scope, type ShareEnv, type Tree } from "./shares";

export const PROJECT_SHARE_WEB = /^\/studio\/(products|documents)\/([^/]+)\/project-share$/;
const PRODUCT_ID = /^prd_[a-z0-9]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_ITEMS = 200, MAX_DEPTH = 16, MAX_PEOPLE = 50;
// RFC 2606 reserved test domain: can never receive mail or sign in, so a share to it is inert. Accepted for checks; never emailed.
const TEST_DOMAIN = "example.invalid";
const ALLOWED_KEYS = new Set(["members", "make_public", "confirm_public", "notify"]);
const TOOL_KEYS = new Set(["members", "notify", "dry_run"]);
const COST_KEY = /cost|confidential|grant|price|amount/i;

type Env = ShareEnv & LibraryCadEnv;
export type ItemType = "product" | "document" | "page";
export interface Item { type: ItemType; id: string; name: string; kind: string | null; can_share: boolean; reason?: string; note?: string; public?: boolean; has_cost?: boolean; depth: number; owned?: boolean }

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json({ detail: { code, message, ...extra } }, status);

async function cad<T>(env: Env, path: string): Promise<{ status: number; body: T | null }> {
  const stub = env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> };
  const r = await stub.fetch(new Request(new URL(path, "https://cadsi.internal")));
  if (!r.ok) { await r.body?.cancel(); return { status: r.status, body: null }; }
  return { status: r.status, body: await r.json<T>() };
}

async function documentIndex(env: Env): Promise<Map<string, { name: string; kind: string }>> {
  const out = new Map<string, { name: string; kind: string }>();
  for (let offset = 0, page = 0; page < 500; page++, offset += 100) {
    const list = (await cad<{ documents: { id: string; name: string; kind: string }[] }>(env, "/v1/documents?limit=100&offset=" + offset)).body?.documents ?? [];
    for (const d of list) out.set(d.id, { name: d.name, kind: d.kind });
    if (list.length < 100) break;
  }
  return out;
}

interface ProductRow { id: string; account_id: string; name: string; state: string; folder_id: string; design_ids: { id: string; name: string; kind: string }[]; docs_ids: string[] }
interface PageRow { id: string; account_id: string; name: string; state: string; folder_id: string | null }

/** Every item of the project, the root first, each once; with whether the caller may share it (and why not). */
export async function expandProject(env: Env, person: Person, root: { type: "product" | "document"; id: string }): Promise<{ items: Item[]; root: Item } | null> {
  const a: Scope = await scopeFor(env, person);
  const t: Tree = await folderTree(env);
  const items: Item[] = [];
  const seen = new Set<string>();
  const index = await documentIndex(env);
  const docRole = (id: string): Role | null => roleOf("d", id, a, t);
  const pushDoc = (id: string, depth: number) => {
    if (seen.has(id) || items.length >= MAX_ITEMS) return false;
    seen.add(id);
    const role = docRole(id), meta = index.get(id);
    if (!role || !meta) { items.push({ type: "document", id, name: "A linked document you can't open", kind: null, can_share: false, reason: "You can't open it, so it can't be shared from here.", depth }); return false; }
    items.push({ type: "document", id, name: meta.name, kind: meta.kind, can_share: role === "owner", owned: role === "owner", ...(role === "owner" ? {} : { reason: "You " + (role === "editor" ? "edit" : "review") + " it but don't own it; only its owner can share it." }), depth });
    return true;
  };
  const walk = async (id: string, depth: number) => {
    if (depth >= MAX_DEPTH) return;
    const got = await cad<{ linked_instances?: { document_id: string | null }[] }>(env, "/v1/documents/" + id + "/material");
    for (const l of got.body?.linked_instances ?? []) {
      if (!l.document_id || !UUID.test(l.document_id)) continue;
      if (pushDoc(l.document_id, depth + 1)) await walk(l.document_id, depth + 1);
    }
  };
  if (root.type === "product") {
    const p = (PRODUCT_ID.test(root.id) ? await store(env).productAny(root.id) : null) as ProductRow | null;
    if (!p || p.state !== "present") return null;
    let pRole: Role | null = p.account_id === person.id ? "owner" : null;
    if (!pRole) { const f = roleOf("f", p.folder_id, a, t); pRole = f ? (f === "owner" ? "editor" : f) : a.items?.get(p.id) ?? null; }
    if (!pRole) return null;
    items.push({ type: "product", id: p.id, name: p.name, kind: "product", can_share: p.account_id === person.id, owned: p.account_id === person.id, ...(p.account_id === person.id ? {} : { reason: "Only the Product's owner can share it." }), depth: 0 });
    seen.add(p.id);
    for (const d of p.design_ids) if (pushDoc(d.id, 1)) await walk(d.id, 1);
    for (const pid of p.docs_ids) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      const pg = (await store(env).pageDocAny(pid)) as PageRow | null;
      if (!pg || pg.state !== "present") continue;
      const mine = pg.account_id === person.id;
      items.push({ type: "page", id: pg.id, name: pg.name, kind: "page_doc", can_share: mine, owned: mine, ...(mine ? {} : { reason: "Only the page doc's owner can share it." }), depth: 1 });
    }
  } else {
    if (!UUID.test(root.id) || !docRole(root.id) || !index.has(root.id)) return null;
    pushDoc(root.id, 0);
    await walk(root.id, 0);
    // A Design shared on its own also brings the Product that holds it, when the caller owns that Product, so the people
    // it is shared with see the project in File › Products. Only the Product itself: its other Designs are not added.
    const holders = ((await store(env).productsAll()) as ProductRow[]).filter((p) => p.state === "present" && p.account_id === person.id && !seen.has(p.id) && p.design_ids.some((d) => d.id === root.id));
    for (const p of holders) {
      seen.add(p.id);
      items.splice(1, 0, { type: "product", id: p.id, name: p.name, kind: "product", can_share: true, owned: true, note: "Included: the Product that holds this design, so people see it in File › Products.", depth: 1 });
    }
  }
  // Class and cost facts for the CAD documents that can be shared (labels only; never an amount).
  const shareable = items.filter((i) => i.type === "document" && i.can_share);
  const held = new Set(await documentsWithCosts(env, shareable.map((i) => i.id)));
  for (const i of shareable) {
    const c = await cadClassOf(env, i.id);
    i.public = !!c && !c.pending && !c.legacy && c.classification === "public";
    i.has_cost = held.has(i.id);
    if (i.public && i.has_cost) { i.can_share = false; i.reason = "It is Public and has cost records, so anyone it is shared with could read its costs. Share it on its own after deciding about its costs."; }
  }
  return { items, root: items[0]! };
}

export interface Plan { share: Item[]; skipped: Item[]; becomePublic: Item[]; notPublic: { item: Item; reason: string }[] }

/** What a share would do: which items get the people, which are skipped, which would become Public (only with make_public). */
export async function planShare(env: Env, items: Item[], makePublic: boolean): Promise<Plan> {
  const share = items.filter((i) => i.can_share), skipped = items.filter((i) => !i.can_share);
  const becomePublic: Item[] = [], notPublic: { item: Item; reason: string }[] = [];
  if (makePublic) {
    for (const i of share) {
      if (i.type !== "document") { notPublic.push({ item: i, reason: i.type === "product" ? "A Product has no class of its own." : "Set a page doc's class from its own Classify dialog." }); continue; }
      if (i.public) continue;
      if ((await publicExposure(env, i.id)).length) { notPublic.push({ item: i, reason: "It holds confidential data. Make it Public from its own Classify dialog, after that warning." }); continue; }
      becomePublic.push(i);
    }
  }
  return { share, skipped, becomePublic, notPublic };
}

/** Body checks. Cost access is refused before anything else is read. */
export async function readRequest(body: Record<string, unknown> | null, me: Person, env: Env, tool = false): Promise<{ members: { email: string; role: "reviewer" | "editor" }[]; makePublic: boolean; confirm: boolean; notify: boolean; dryRun: boolean } | Response> {
  if (!body) return err(400, "invalid_request", "Send a JSON object.");
  if (tool) {
    const pub = Object.keys(body).filter((k) => /public/i.test(k));
    if (pub.length) return err(422, "no_public_here", "share_project never makes anything Public and has no Public option. Make a document Public in the CAD SI app, after its warning. Nothing was changed.");
    if ("dry_run" in body && typeof body.dry_run !== "boolean") return err(400, "invalid_request", '"dry_run" must be true or false. Nothing was changed.');
  }
  const costAsk = (o: Record<string, unknown>) => Object.keys(o).some((k) => COST_KEY.test(k));
  const list = body.members;
  if (costAsk(body) || (Array.isArray(list) && list.some((m) => m && typeof m === "object" && costAsk(m as Record<string, unknown>))))
    return err(422, "cost_access_not_here", "A project share never gives confidential cost access. That stays on each document's own confidential access grant. Nothing was changed.");
  const unknown = Object.keys(body).filter((k) => !(tool ? TOOL_KEYS : ALLOWED_KEYS).has(k));
  if (unknown.length) return err(400, "invalid_request", "Unknown field: " + unknown[0]!.slice(0, 40) + ". Nothing was changed.");
  if (!Array.isArray(list) || !list.length) return err(400, "invalid_request", 'Send {"members": [{"email": "...", "role": "reviewer" | "editor"}]}.');
  if (list.length > MAX_PEOPLE) return err(422, "too_many", "A project can be shared with at most " + MAX_PEOPLE + " people at once.");
  const members: { email: string; role: "reviewer" | "editor" }[] = [], problems: { email: string; problem: string }[] = [], seen = new Set<string>();
  for (const item of list) {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    if (Object.keys(o).some((k) => k !== "email" && k !== "role")) { problems.push({ email: String(o.email ?? "").slice(0, 254), problem: "Only an email and a role (Reviewer or Editor) can be given." }); continue; }
    const email = normalizeEmail(o.email);
    if (!email) { problems.push({ email: String(o.email ?? "").slice(0, 254), problem: "Enter a valid email address." }); continue; }
    if (email === me.email) { problems.push({ email, problem: "That's you." }); continue; }
    if (!email.endsWith("@" + TEST_DOMAIN) && !(await domainAllowed(email, env))) { problems.push({ email, problem: "That address can't sign in to CAD SI, so nothing can be shared with it." }); continue; }
    if (o.role !== "reviewer" && o.role !== "editor") { problems.push({ email, problem: "Choose Reviewer or Editor." }); continue; }
    if (seen.has(email)) continue;
    seen.add(email);
    members.push({ email, role: o.role });
  }
  if (problems.length) return err(422, "not_allowed", "Some addresses can't be added, so nothing was changed.", { problems });
  return { members, makePublic: body.make_public === true, confirm: body.confirm_public === true, notify: body.notify !== false, dryRun: tool && body.dry_run !== false };
}

const view = (i: Item) => ({ type: i.type, id: i.id, name: i.name, kind: i.kind, ...(i.public !== undefined ? { public: i.public } : {}), ...(i.reason ? { reason: i.reason } : {}), ...(i.note ? { note: i.note } : {}) });

export function publicWarning(plan: Plan) {
  const n = plan.becomePublic.length;
  return err(409, "public_warning", n + " document" + (n === 1 ? "" : "s") + " would become Public: anyone who can open " + (n === 1 ? "it" : "them") + " could see " + (n === 1 ? "it" : "them") + ". Send \"confirm_public\": true to go ahead. Nothing was changed.",
    { will_become_public: plan.becomePublic.map(view), count: n });
}

/** The preview the dialog shows before anything changes. */
export function previewBody(root: Item, items: Item[], plan: Plan) {
  return {
    root: view(root), documents: items.map(view), will_share: plan.share.map(view), skipped: plan.skipped.map(view),
    will_become_public: plan.becomePublic.map(view), not_made_public: plan.notPublic.map((x) => ({ ...view(x.item), reason: x.reason })),
    already_public: plan.share.filter((i) => i.public).map(view), cost_access: "never part of a project share",
  };
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return null;
  const text = await request.text();
  if (text.length > 64 * 1024) return null;
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

/** Access audit trail (conf_audit) for a real project share, used by the app's Share button, the agent route and the MCP
 *  tool alike: one project_shared entry per shared item and recipient; never an amount. source: app or agent. */
async function auditProjectShare(env: Env, person: Person, root: Item, plan: Plan, members: { email: string; role: string }[], source: "app" | "agent", actor: string, label: string): Promise<number> {
  const tr = await folderTree(env);
  const a = await scopeFor(env, person);
  const ws = await store(env).workspaceOwnerId();
  let n = 0;
  for (const i of plan.share) {
    const anchor = i.type === "document" ? i.id : plan.share.find((x) => x.type === "document")?.id ?? null;
    const lib = anchor ? libraryOf(anchor, a, tr, ws) : null;
    for (const m of members) {
      await store(env).confAuditShare({ libraryKey: lib?.key ?? "a:" + person.id, documentId: i.id, actor, actorEmail: person.email, targetEmail: m.email,
        detail: { source, role: m.role, item_type: i.type, item_name: i.name, root: { type: root.type, id: root.id, name: root.name }, shared: plan.share.length, skipped: plan.skipped.length }, via: label });
      n++;
    }
  }
  return n;
}

/** One distinct entry per item a project share made Public (app's opt-in only). */
async function auditProjectPublic(env: Env, person: Person, root: Item, item: Item): Promise<void> {
  const lib = libraryOf(item.id, await scopeFor(env, person), await folderTree(env), await store(env).workspaceOwnerId());
  await store(env).confAuditPublic({ libraryKey: lib.key, documentId: item.id, actor: person.id, actorEmail: person.email,
    detail: { source: "app", item_name: item.name, root: { type: root.type, id: root.id, name: root.name } } });
}

/** One project share (web app or agent). via: "app" (a person) or "agent" (never makes anything Public). */
export async function projectShare(request: Request, env: Env, ctx: ExecutionContext | null, person: Person, root: { type: "product" | "document"; id: string }, via: "app" | "agent" | "tool", actor?: string): Promise<Response> {
  const method = request.method;
  if (method !== "GET" && method !== "POST") return err(405, "method_not_allowed", "Use GET (preview) or POST (share).");
  const url = new URL(request.url);
  const expanded = await expandProject(env, person, root);
  if (!expanded) return err(404, "not_found", root.type === "product" ? "No such Product." : "Document not found.");
  if (!expanded.root.can_share) return err(403, "not_owner", "Only the owner can share this project. Nothing was changed.");
  if (method === "GET") {
    const plan = await planShare(env, expanded.items, url.searchParams.get("make_public") === "1");
    return json(previewBody(expanded.root, expanded.items, plan));
  }
  const req = await readRequest(await readJson(request), person, env, via === "tool");
  if (req instanceof Response) return req;
  const plan = await planShare(env, expanded.items, req.makePublic);
  if (req.dryRun) {
    const prev = new Set<string>();
    for (const i of plan.share) for (const m of await store(env).itemShareList(i.id)) prev.add(m.email);
    const emails = req.members.map((m) => ({ email: m.email, role: m.role, status: m.email.endsWith("@" + TEST_DOMAIN) ? "skipped_test_address" : prev.has(m.email) ? "not_sent_already_had_access" : "would_send" }));
    return json({ dry_run: true, changed: false, root: view(expanded.root), shared: plan.share.map(view), skipped: plan.skipped.map(view), members: req.members, emails,
    cost_access: "never part of a project share", note: "Dry run: nothing was shared. Call again with \"dry_run\": false to share." });
  }
  if (plan.becomePublic.length && !req.confirm) return publicWarning(plan);
  if (plan.becomePublic.length && via === "agent") return err(403, "public_needs_person", "Only a person can make documents Public, in the CAD SI app, after the warning. Nothing was changed.");
  if (!plan.share.length) return err(403, "nothing_to_share", "You don't own anything in this project that can be shared. Nothing was changed.", { skipped: plan.skipped.map(view) });
  const previous = new Set<string>();
  for (const i of plan.share) for (const m of await store(env).itemShareList(i.id)) previous.add(m.email);
  const fresh = req.members.filter((m) => !previous.has(m.email) && !m.email.endsWith("@" + TEST_DOMAIN));
  if (fresh.length && req.notify && !(await store(env).hit("share-invite:" + person.id, 30, 3600 * 1000))) return err(429, "rate_limited", "Too many invitations this hour. Try again later; nothing was changed.");
  const result = await store(env).itemShareAdd(plan.share.map((i) => i.id), person.id, req.members);
  treeChanged();
  // Access audit trail (conf_audit): every real share, from the app, the agent route or the MCP tool. Previews and dry runs
  // return before this point and write nothing.
  const source: "app" | "agent" = via === "app" ? "app" : "agent";
  const label = via === "app" ? "project share (CAD SI app)" : via === "tool" ? "share_project (MCP)" : "project share (agent API)";
  const audited = await auditProjectShare(env, person, expanded.root, plan, req.members, source, actor ?? person.id, label);
  const madePublic: Item[] = [], publicFailed: { item: Item; reason: string }[] = [];
  for (const i of plan.becomePublic) {
    const r = await setCadClass(env, { accountId: person.id, actor: person.id, id: i.id, level: "public", via: "project share (CAD SI app, confirmed)" });
    if (r.ok) { madePublic.push(i); await auditProjectPublic(env, person, expanded.root, i); } else publicFailed.push({ item: i, reason: r.message });
  }
  let invited = 0;
  const emails: { email: string; role: string; status: string; reason?: string }[] = [];
  if (via === "tool") {
    // The MCP tool waits for each invite so it can report per recipient: sent, failed (short reason),
    // not_sent_already_had_access, or skipped_test_address (example.invalid is never emailed).
    const name = expanded.root.name, link = url.origin + "/";
    for (const m of req.members) {
      if (m.email.endsWith("@" + TEST_DOMAIN)) { emails.push({ ...m, status: "skipped_test_address" }); continue; }
      if (!fresh.some((f) => f.email === m.email) || !result.added.includes(m.email)) { emails.push({ ...m, status: "not_sent_already_had_access" }); continue; }
      if (!req.notify) { emails.push({ ...m, status: "failed", reason: "Notifications were turned off." }); continue; }
      const what = m.role === "editor" ? "an Editor: you can open, view and change" : "a Reviewer: you can open and view";
      const text = person.name + " shared the CAD SI project \"" + name + "\" (" + plan.share.length + " items) with you as " + what + " them.\n\nOpen CAD SI: " + link + "\n\nSign in with this email address; CAD SI sends you a one-time code. Nothing is downloaded: you work on the live project on cadsi.studio.\n";
      try { await env.EMAIL.send({ to: m.email, from: FROM, subject: person.name + " shared a CAD SI project with you", text }); emails.push({ ...m, status: "sent" }); invited++; }
      catch (e) { const code = (e as { code?: string })?.code; emails.push({ ...m, status: "failed", reason: ("The invitation email could not be sent" + (typeof code === "string" ? " (" + code.slice(0, 40) + ")" : "") + ".").slice(0, 120) }); }
    }
  } else if (req.notify && ctx) {
    const name = expanded.root.name, link = url.origin + "/";
    for (const m of fresh) {
      if (!result.added.includes(m.email)) continue;
      invited++;
      const what = m.role === "editor" ? "an Editor: you can open, view and change" : "a Reviewer: you can open and view";
      const text = person.name + " shared the CAD SI project \"" + name + "\" (" + plan.share.length + " items) with you as " + what + " them.\n\nOpen CAD SI: " + link + "\n\nSign in with this email address; CAD SI sends you a one-time code. Nothing is downloaded: you work on the live project on cadsi.studio.\n";
      ctx.waitUntil(env.EMAIL.send({ to: m.email, from: FROM, subject: person.name + " shared a CAD SI project with you", text })
        .then(() => console.log(JSON.stringify({ kind: "project-share-invite-sent" })), (e: unknown) => console.log(JSON.stringify({ kind: "project-share-invite-failed", code: (e as { code?: string })?.code ?? "unknown" }))));
    }
  }
  return json({
    root: view(expanded.root), shared: plan.share.map(view), skipped: plan.skipped.map(view), members: req.members,
    made_public: madePublic.map(view), not_made_public: [...plan.notPublic, ...publicFailed].map((x) => ({ ...view(x.item), reason: x.reason })),
    invited, cost_access: "unchanged: a project share never gives confidential cost access",
    ...(via === "tool" ? { dry_run: false, audited, emails } : {}),
  });
}

/** Web app: /studio/products/<id>/project-share and /studio/documents/<id>/project-share (session checked by index.ts). */
export async function handleProjectShareWeb(request: Request, env: Env, ctx: ExecutionContext, person: Person): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  const m = PROJECT_SHARE_WEB.exec(url.pathname)!;
  return projectShare(request, env, ctx, person, { type: m[1] === "products" ? "product" : "document", id: decodeURIComponent(m[2]!) }, "app");
}

/** Agent API: /api/v1/agent/library/documents/<id>/project-share (the caller checked the token owns the document). */
export async function handleProjectShareAgent(request: Request, env: Env, accountId: string, scope: string, id: string): Promise<Response> {
  if (request.method === "POST" && !scope.split(/\s+/).includes("libraries:write")) return err(403, "scope", "This token can't share (needs libraries:write).");
  const email = (await store(env).accountEmail(accountId)) ?? "";
  const name = (await store(env).accountName(accountId)) ?? "A CAD SI user";
  return projectShare(request, env, null, { id: accountId, email, name }, { type: "document", id }, "agent");
}

const PRODUCT_ID_AGENT = /^prd_[a-z0-9]{24}$/;

/** MCP tool share_project (through /api/v1/agent/library/project-share/<id>): a Product or a Design/Part the token's
 *  account owns, plus every linked document. dry_run defaults to true. Never Public, never cost access. */
export async function handleProjectShareTool(request: Request, env: Env, accountId: string, scope: string, actor: string, id: string): Promise<Response> {
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use POST.");
  const isProduct = PRODUCT_ID_AGENT.test(id);
  if (!isProduct && !UUID.test(id)) return err(404, "not_found", "No such Product or document in your library.");
  if (isProduct) {
    const p = (await store(env).productAny(id)) as { account_id: string; state: string } | null;
    if (!p || p.account_id !== accountId || p.state !== "present") return err(404, "not_found", "No such Product in your library.");
  } else if (!(await store(env).cadOwnsDocument(accountId, id))) return err(404, "not_found", "No such Product or document in your library.");
  if (!scope.split(/\s+/).includes("libraries:write")) return err(403, "scope", "This token can't share (needs libraries:write).");
  const email = (await store(env).accountEmail(accountId)) ?? "";
  const name = (await store(env).accountName(accountId)) ?? "A CAD SI user";
  return projectShare(request, env, null, { id: accountId, email, name }, { type: isProduct ? "product" : "document", id }, "tool", actor);
}

// ---- Project grants: who has a project share, change a person's role, remove a person (owner only, web app). ----
// /studio/products/<id>/project-share/people and /studio/documents/<id>/project-share/people (session checked by index.ts).
// GET lists the people with a project share on any item of the project the owner owns. PUT {"email", "role"} sets that
// person's role on every such item they already have (it adds nobody). DELETE {"email"} removes them from all of those
// items. Every change is audited (conf_audit project_share_role_changed / project_unshared, one per item). Confidential
// cost access is never given here: a body asking for it is refused. After a change the role sweep runs (as after a folder
// share change), so a removed person's cost grants on documents they can no longer open end (access_revoked_role_lost).
export const PROJECT_GRANTS_WEB = /^\/studio\/(products|documents)\/([^/]+)\/project-share\/people$/;
const GRANT_KEYS = new Set(["email", "role"]);

export interface ProjectPerson { email: string; role: "reviewer" | "editor" | "mixed"; items: number; reviewer: number; editor: number }

/** Everyone with a project share on the items the owner owns in this project, sorted by email. */
export async function projectPeople(env: Env, owned: Item[]): Promise<ProjectPerson[]> {
  const by = new Map<string, { reviewer: number; editor: number }>();
  for (const i of owned) for (const m of await store(env).itemShareList(i.id)) {
    const e = by.get(m.email) ?? { reviewer: 0, editor: 0 };
    if (m.role === "editor") e.editor++; else e.reviewer++;
    by.set(m.email, e);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([email, n]) => ({
    email, role: n.editor && n.reviewer ? "mixed" : n.editor ? "editor" : "reviewer", items: n.editor + n.reviewer, reviewer: n.reviewer, editor: n.editor,
  }));
}

async function auditGrantChange(env: Env, person: Person, root: Item, owned: Item[], email: string, changes: { item_id: string; from: string }[], action: "project_share_role_changed" | "project_unshared", role: string | null): Promise<number> {
  const tr = await folderTree(env), a = await scopeFor(env, person), ws = await store(env).workspaceOwnerId();
  const byId = new Map(owned.map((i) => [i.id, i]));
  const anchorDoc = owned.find((x) => x.type === "document")?.id ?? null;
  let n = 0;
  for (const c of changes) {
    const i = byId.get(c.item_id);
    if (!i) continue;
    const anchor = i.type === "document" ? i.id : anchorDoc;
    const lib = anchor ? libraryOf(anchor, a, tr, ws) : null;
    await store(env).confAuditShare({ libraryKey: lib?.key ?? "a:" + person.id, documentId: i.id, actor: person.id, actorEmail: person.email, targetEmail: email, action,
      detail: { source: "app", from: c.from, ...(role ? { role } : {}), item_type: i.type, item_name: i.name, root: { type: root.type, id: root.id, name: root.name }, changed: changes.length },
      via: action === "project_unshared" ? "project grants: remove (CAD SI app)" : "project grants: role change (CAD SI app)" });
    n++;
  }
  return n;
}

export async function handleProjectGrantsWeb(request: Request, env: Env, person: Person): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  if (method !== "GET" && request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  if (method !== "GET" && method !== "PUT" && method !== "DELETE") return err(405, "method_not_allowed", "Use GET (list), PUT (change a role) or DELETE (remove a person).");
  const m = PROJECT_GRANTS_WEB.exec(url.pathname)!;
  const root = { type: m[1] === "products" ? "product" as const : "document" as const, id: decodeURIComponent(m[2]!) };
  const expanded = await expandProject(env, person, root);
  if (!expanded) return err(404, "not_found", root.type === "product" ? "No such Product." : "Document not found.");
  if (!expanded.root.owned) return err(403, "not_owner", "Only the owner can see or change who this project is shared with. Nothing was changed.");
  const owned = expanded.items.filter((i) => i.owned);
  const listBody = async () => ({ root: view(expanded.root), items: owned.length, people: await projectPeople(env, owned), cost_access: "never part of a project share" });
  if (method === "GET") return json(await listBody());
  const body = await readJson(request) ?? (method === "DELETE" && url.searchParams.get("email") ? { email: url.searchParams.get("email") } : null);
  if (!body) return err(400, "invalid_request", "Send a JSON object.");
  if (Object.keys(body).some((k) => COST_KEY.test(k))) return err(422, "cost_access_not_here", "A project share never gives confidential cost access. That stays on each document's own confidential access grant. Nothing was changed.");
  const unknown = Object.keys(body).filter((k) => !GRANT_KEYS.has(k) || (method === "DELETE" && k === "role"));
  if (unknown.length) return err(400, "invalid_request", "Unknown field: " + unknown[0]!.slice(0, 40) + ". Nothing was changed.");
  const email = normalizeEmail(body.email);
  if (!email) return err(400, "invalid_request", "Enter a valid email address. Nothing was changed.");
  const ids = owned.map((i) => i.id);
  const people = await projectPeople(env, owned);
  if (!people.some((p) => p.email === email)) return err(404, "not_shared", "This project isn't shared with that address. Nothing was changed.");
  if (method === "PUT") {
    if (body.role !== "reviewer" && body.role !== "editor") return err(400, "invalid_request", "Choose Reviewer or Editor. Nothing was changed.");
    const changed = await store(env).itemShareSetRole(ids, email, body.role);
    treeChanged();
    const audited = await auditGrantChange(env, person, expanded.root, owned, email, changed, "project_share_role_changed", body.role);
    const ended = await sweepGrants(env);
    return json({ ...(await listBody()), email, role: body.role, changed: changed.length, audited, cost_grants_ended: ended, cost_access: "unchanged: a role change never gives confidential cost access" });
  }
  const removed = await store(env).itemShareRemove(ids, email);
  treeChanged();
  const audited = await auditGrantChange(env, person, expanded.root, owned, email, removed, "project_unshared", null);
  // Same as a folder share change: any confidential cost grant whose holder has no role left on its document ends here.
  const ended = await sweepGrants(env);
  return json({ ...(await listBody()), email, removed: removed.length, audited, cost_grants_ended: ended, cost_access: "never given; grants on documents they can no longer open ended" });
}
