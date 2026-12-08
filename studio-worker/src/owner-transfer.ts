// Workspace ownership transfer (hosted CAD SI). The workspace owner offers the role, and everything they own, to another
// existing account; that account accepts or declines within 24 hours. A full move: folders, documents, the agent library,
// page docs, Products, confidential and cost records of the owner's own workspace library, and the shares they gave.
// Personal items stay with the old account: agent tokens, sign-ins, MCP grants, feedback reports and personal settings.
//
//   GET    /studio/owner/transfer/preflight?email=   (owner)  what would move, and any clash that refuses it
//   GET    /studio/owner/transfer                    (owner)  the pending offer, if any
//   POST   /studio/owner/transfer {email, confirm}   (owner)  offer it (confirm: TRANSFER OWNERSHIP)
//   DELETE /studio/owner/transfer                    (owner)  withdraw the offer
//   GET    /studio/ownership                         (anyone signed in) whether an offer waits for me
//   POST   /studio/ownership/accept | /decline       (only the offered account)
//
// Accept copies R2 objects first (page doc blobs and agent library files to the new account's prefixes, each size checked;
// the old objects are kept), then rewrites every ownership row in one transaction. A failed copy changes nothing.
// Logs carry counts only, never an email.
import { accountIdFor, domainAllowed, normalizeEmail, store, type AuthEnv, type Person } from "./auth";
import { libraryKey } from "./library";
import { treeChanged } from "./shares";
import { TRANSFER_CONFIRM, TRANSFER_MS } from "./owner-transfer-store";

export interface TransferEnv extends AuthEnv { DATA: R2Bucket }
type Json = Record<string, unknown>;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const err = (status: number, code: string, message: string, extra: Json = {}) => json({ detail: { code, message, ...extra } }, status);

export const TRANSFER_PATH = "/studio/owner/transfer";
export const isTransferPath = (path: string) => path === TRANSFER_PATH || path.startsWith(TRANSFER_PATH + "/");
export const OWNERSHIP_PATH = "/studio/ownership";
export const isOwnershipPath = (path: string) => path === OWNERSHIP_PATH || path.startsWith(OWNERSHIP_PATH + "/");
const pageKey = (acct: string, sha: string) => `cadsi/pages/${acct}/blobs/${sha}`;

async function readObject(request: Request): Promise<Json | Response> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return err(415, "unsupported_media_type", "Send JSON.");
  const text = await request.text();
  if (text.length > 4096) return err(413, "too_large", "Too large.");
  try { const v = JSON.parse(text) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) return v as Json; } catch { /* below */ }
  return err(400, "invalid_json", "Send a JSON object.");
}

async function target(env: TransferEnv, raw: unknown, owner: Person): Promise<{ id: string; email: string } | Response> {
  const email = normalizeEmail(raw);
  if (!email) return err(400, "invalid_email", "Enter the other account's email address.");
  const id = await accountIdFor(email);
  if (id === owner.id) return err(400, "already_owner", "That is your own account; it owns the workspace already.");
  const found = await store(env).transferAccount(id);
  if (!found) return err(404, "no_account", "No CAD SI account uses that email. Sign in with it once first, then try again.");
  if (!(await domainAllowed(email, env))) return err(403, "domain_not_allowed", "That email's domain isn't allowed to sign in, so it can't own the workspace.");
  return found;
}

const planView = (plan: Awaited<ReturnType<ReturnType<typeof store>["transferPlan"]>>) => ({
  counts: plan.counts, r2: plan.r2, clashes: plan.clashes,
  moves: {
    folders_and_documents: plan.counts.cad_owner! + plan.counts.library_cad_docs! + plan.counts.library_cad_folder!,
    agent_library_files: plan.counts.library_files!, page_docs: plan.counts.page_docs!, products: plan.counts.products!,
    confidential_and_cost_records: Object.entries(plan.counts).filter(([k]) => k.endsWith("_library") && k !== "conf_audit_library").reduce((n, [, v]) => n + v, 0),
    shares_given: plan.counts.folder_shares_added_by!,
  },
});

/** Owner routes. The caller (handleOwnerSettings) has already checked the owner gate and same-origin for changes. */
export async function handleOwnerTransfer(request: Request, env: TransferEnv, person: Person): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method, s = store(env);
  if (path === TRANSFER_PATH + "/preflight") {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET.");
    const t = await target(env, url.searchParams.get("email"), person);
    if (t instanceof Response) return t;
    return json({ target: { email: t.email }, confirm: TRANSFER_CONFIRM, ...planView(await s.transferPlan(person.id, t.id)) });
  }
  if (path !== TRANSFER_PATH) return err(404, "not_found", "Not found.");
  if (method === "GET") {
    const p = await s.transferPending();
    const live = p && p.from === person.id && p.expires_at > Date.now() ? p : null;
    return json({ pending: live ? { email: (await s.transferAccount(live.to))?.email ?? null, expires_at: new Date(live.expires_at).toISOString() } : null, confirm: TRANSFER_CONFIRM });
  }
  if (method === "DELETE") {
    await s.transferSetPending(null);
    console.log(JSON.stringify({ kind: "owner-transfer-cancelled" }));
    return json({ pending: null });
  }
  if (method !== "POST") return err(405, "method_not_allowed", "Use GET, POST or DELETE.");
  const body = await readObject(request);
  if (body instanceof Response) return body;
  if (body.confirm !== TRANSFER_CONFIRM) return err(400, "confirm_required", `Type ${TRANSFER_CONFIRM} to offer the workspace.`);
  const t = await target(env, body.email, person);
  if (t instanceof Response) return t;
  const plan = await s.transferPlan(person.id, t.id);
  if (plan.clashes.length) return err(409, "transfer_clash", "The other account already holds things that would collide, so nothing was offered.", { clashes: plan.clashes });
  const now = Date.now();
  await s.transferSetPending({ from: person.id, to: t.id, at: now, expires_at: now + TRANSFER_MS });
  console.log(JSON.stringify({ kind: "owner-transfer-offered" }));
  return json({ pending: { email: t.email, expires_at: new Date(now + TRANSFER_MS).toISOString() }, ...planView(plan) }, 201);
}

/** Copies one R2 object unless an identical-size copy is already there; throws if the source is missing or the size differs. */
async function copyObject(env: TransferEnv, from: string, to: string, size: number): Promise<void> {
  const there = await env.DATA.head(to);
  if (there && there.size === size) return;
  const src = await env.DATA.get(from);
  if (!src) throw new Error("source_missing");
  if (typeof FixedLengthStream === "undefined" || size === 0) await env.DATA.put(to, await src.arrayBuffer(), { httpMetadata: src.httpMetadata });
  else {
    const { readable, writable } = new FixedLengthStream(size);
    const piping = src.body.pipeTo(writable);
    await env.DATA.put(to, readable, { httpMetadata: src.httpMetadata });
    await piping;
  }
  const done = await env.DATA.head(to);
  if (!done || done.size !== size) throw new Error("size_mismatch");
}

/** The offered account's routes: see the offer, accept it, or decline it. Any other account gets 403. */
export async function handleOwnership(request: Request, env: TransferEnv, person: Person): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method, s = store(env);
  if (request.headers.get("sec-fetch-site") === "cross-site") return err(403, "cross_site", "Cross-site request refused.");
  if (method !== "GET" && request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  const p = await s.transferPending();
  if (path === OWNERSHIP_PATH && method === "GET") {
    const mine = !!p && p.to === person.id && p.expires_at > Date.now();
    return json({ offered: mine, expires_at: mine ? new Date(p!.expires_at).toISOString() : null, from: mine ? (await s.transferAccount(p!.from))?.email ?? null : null });
  }
  const action = path === OWNERSHIP_PATH + "/accept" ? "accept" : path === OWNERSHIP_PATH + "/decline" ? "decline" : null;
  if (!action) return err(404, "not_found", "Not found.");
  if (method !== "POST") return err(405, "method_not_allowed", "Use POST.");
  if (!p) return err(404, "no_offer", "There is no workspace ownership offer.");
  if (p.to !== person.id) return err(403, "not_offered_to_you", "This offer isn't for your account.");
  if (p.expires_at <= Date.now()) { await s.transferSetPending(null); return err(410, "offer_expired", "The offer expired. Ask the workspace owner to offer it again."); }
  if (action === "decline") {
    await s.transferSetPending(null);
    console.log(JSON.stringify({ kind: "owner-transfer-declined" }));
    return json({ declined: true });
  }
  if ((await s.workspaceOwnerId()) !== p.from) { await s.transferSetPending(null); return err(409, "owner_changed", "The workspace owner changed since the offer, so it no longer applies."); }
  const plan = await s.transferPlan(p.from, p.to);
  if (plan.clashes.length) return err(409, "transfer_clash", "Your account holds things that would collide, so nothing was moved.", { clashes: plan.clashes });
  // 1. Copy R2 first (old objects stay). Any failure stops here, before a single row changes.
  const objects = await s.transferObjects(p.from);
  let copied = 0;
  try {
    for (const b of objects.pages) { await copyObject(env, pageKey(p.from, b.sha256), pageKey(p.to, b.sha256), b.size); copied++; }
    for (const f of objects.library) { await copyObject(env, libraryKey(p.from, f.path), libraryKey(p.to, f.path), f.size); copied++; }
  } catch (e) {
    console.log(JSON.stringify({ kind: "owner-transfer-copy-failed", copied, total: objects.pages.length + objects.library.length, reason: e instanceof Error ? e.message : "unknown" }));
    return err(502, "copy_failed", "Copying the stored files failed, so nothing was moved. The workspace is unchanged; try again.", { copied, total: objects.pages.length + objects.library.length });
  }
  // 2. Every ownership row, in one transaction.
  let record;
  try { record = await s.transferApply(p.from, p.to); }
  catch { return err(409, "transfer_failed", "The move couldn't be completed, so nothing was changed."); }
  treeChanged();
  console.log(JSON.stringify({ kind: "owner-transfer-accepted", copied, counts: record.counts }));
  return json({ accepted: true, workspace_owner: true, copied, counts: record.counts });
}
