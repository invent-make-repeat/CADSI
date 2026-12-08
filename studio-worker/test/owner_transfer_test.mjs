// Workspace ownership transfer (src/owner-transfer.ts, src/owner-transfer-store.ts): preflight, start, cancel, decline,
// expiry, accept (R2 copy first, then one transaction), clash refusal, gates, and what stays personal. Local only: the real
// handlers and AuthStore SQL (node:sqlite), a fake R2 bucket, placeholder addresses, no token, no network.
// Run: node test/owner_transfer_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-transfer-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const OS = await bundle(path.join(root, "src", "owner-settings.ts"), "os");
const OT = await bundle(path.join(root, "src", "owner-transfer.ts"), "ot");
const FB = await bundle(path.join(root, "src", "feedback.ts"), "fb");
const AUTH = await bundle(path.join(root, "src", "auth.ts"), "auth");
globalThis.fetch = async () => { throw new Error("no outbound calls in tests"); };
const logged = [];
const origLog = console.log;
console.log = (...a) => { const line = a.map(String).join(" "); if (line.startsWith("ok -")) origLog(line); else logged.push(line); };
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };
const sha = (t) => createHash("sha256").update(t).digest("hex");

function ctxFor(file) {
  const db = new DatabaseSync(file);
  const sql = { exec(q, ...params) {
    const stmt = db.prepare(q);
    const rows = /^\s*(select|pragma)/i.test(q) ? stmt.all(...params) : (stmt.run(...params), []);
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } };
  return { db, storage: { sql, transactionSync(fn) { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } } } };
}
function fakeR2() {
  const m = new Map();
  return { m, failOn: null,
    async head(k) { const v = m.get(k); return v ? { size: v.bytes.byteLength } : null; },
    async get(k) { const v = m.get(k); return v ? { size: v.bytes.byteLength, httpMetadata: v.meta, body: null, arrayBuffer: async () => v.bytes.slice().buffer } : null; },
    async put(k, data, o) { if (this.failOn && k.includes(this.failOn)) throw new Error("r2 down"); m.set(k, { bytes: new Uint8Array(data), meta: o?.httpMetadata }); } };
}

const E = { owner: "owner@example.invalid", next: "next@example.invalid", user: "user@example.invalid", blocked: "someone@blocked.invalid", nobody: "nobody@example.invalid" };
const ID = Object.fromEntries(await Promise.all(Object.entries(E).map(async ([k, e]) => [k, await AUTH.accountIdFor(e)])));
const P = Object.fromEntries(Object.keys(E).map((k) => [k, { id: ID[k], email: E[k], name: k }]));
const D1 = "11111111-1111-4111-8111-111111111111", D2 = "22222222-2222-4222-8222-222222222222", F1 = "33333333-3333-4333-8333-333333333333", F2 = "44444444-4444-4444-8444-444444444444";
const BLOB = "b".repeat(64);

function world({ seed = true } = {}) {
  const ctx = ctxFor(path.join(dir, `w${Math.random().toString(36).slice(2)}.sqlite`));
  const s = new AUTH.AuthStore(ctx, {});
  const run = (q, ...p) => ctx.db.prepare(q).run(...p);
  const all = (q, ...p) => ctx.db.prepare(q).all(...p);
  const now = Date.now();
  for (const k of ["owner", "next", "user", "blocked"]) run("INSERT INTO accounts (id, email, name, created_at, last_sign_in) VALUES (?, ?, ?, ?, ?)", ID[k], E[k], k, now, now);
  run("INSERT INTO meta (k, v) VALUES ('workspace_owner', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", ID.owner);
  const store = new Proxy(s, { get(t, p) { const v = t[p]; return typeof v === "function" ? v.bind(t) : v; } });
  const DATA = fakeR2();
  const env = { AUTH: { getByName: () => store }, DATA };
  if (seed) {
    run("INSERT INTO cad_owner (kind, item_id, account_id, created_at) VALUES ('f', ?, ?, ?)", F1, ID.owner, now);
    run("INSERT INTO cad_owner (kind, item_id, account_id, created_at) VALUES ('d', ?, ?, ?)", D1, ID.owner, now);
    run("INSERT INTO library_cad_folder (account_id, folder_id, updated_at) VALUES (?, ?, ?)", ID.owner, F2, now);
    run("INSERT INTO library_files (account_id, path, sha256, size, content_type, updated_at, updated_by) VALUES (?, 'parts/a.step', ?, 5, 'model/step', ?, 'x')", ID.owner, "c".repeat(64), now);
    run("INSERT INTO library_cad (account_id, path, document_id, kind, updated_at) VALUES (?, 'parts/a.step', ?, 'part', ?)", ID.owner, D2, now);
    run("INSERT INTO library_cad_docs (account_id, document_id, name, state, updated_at) VALUES (?, ?, 'a', 'present', ?)", ID.owner, D2, now);
    run("INSERT INTO page_docs (id, account_id, name, revision, state, entry, folder_id, folder_path, linked, created_at, updated_at, updated_by) VALUES ('pgd_aaaaaaaaaaaaaaaaaaaaaaaa', ?, 'Guide', 1, 'present', 'index.html', NULL, NULL, '[]', ?, ?, 'x')", ID.owner, now, now);
    run("INSERT INTO page_blobs (account_id, sha256, size) VALUES (?, ?, 3)", ID.owner, BLOB);
    run("INSERT INTO page_doc_files (doc_id, revision, path, sha256, size, content_type) VALUES ('pgd_aaaaaaaaaaaaaaaaaaaaaaaa', 1, 'index.html', ?, 3, 'text/html')", BLOB);
    // uploaded page files that no page doc uses any more (the live "1973"): never copied
    for (let i = 0; i < 5; i++) { const h = String(i).repeat(64).slice(0, 64); run("INSERT INTO page_blobs (account_id, sha256, size) VALUES (?, ?, 9)", ID.owner, h); DATA.m.set(`cadsi/pages/${ID.owner}/blobs/${h}`, { bytes: new Uint8Array(9) }); }
    run("INSERT INTO products (id, account_id, name, revision, state, folder_id, design_ids, docs_ids, created_at, updated_at, updated_by) VALUES ('prd_1', ?, 'Thing', 1, 'present', ?, '[]', '[]', ?, ?, 'x')", ID.owner, F1, now, now);
    run("INSERT INTO folder_shares (folder_id, email, role, added_by, created_at, updated_at) VALUES (?, ?, 'reviewer', ?, ?, ?)", F1, E.user, ID.owner, now, now);
    run("INSERT INTO conf_owner (library_key, account_id, email, set_at, set_by) VALUES (?, ?, ?, ?, ?)", "a:" + ID.owner, ID.owner, E.owner, now, ID.owner);
    run("INSERT INTO cost_sidecar (document_id, library_key, cost_revision, data, updated_at, updated_by) VALUES (?, ?, 1, '{}', ?, ?)", D1, "a:" + ID.owner, now, ID.owner);
    // personal items
    run("INSERT INTO tokens (hash, kind, account_id, client_id, scope, family, expires_at) VALUES ('h1', 'web', ?, 'web', 'web', 'f', ?)", ID.owner, now + 1e9);
    run("INSERT INTO agent_tokens (id, account_id, client_id, label, scope, log_id, created_at, expires_at) VALUES ('at_1', ?, 'agent', 'bot', 'designs:read', 'l', ?, ?)", ID.owner, now, now + 1e9);
    run("INSERT INTO mcp_grants (id, account_id, client_id, name, redirect_host, scope, created_at) VALUES ('mg_1', ?, 'c', 'app', 'h', 's', ?)", ID.owner, now);
    DATA.m.set(`cadsi/pages/${ID.owner}/blobs/${BLOB}`, { bytes: new Uint8Array([1, 2, 3]), meta: { contentType: "text/html" } });
    DATA.m.set(`cadsi/libraries/${ID.owner}/parts/a.step`, { bytes: new Uint8Array([1, 2, 3, 4, 5]), meta: { contentType: "model/step" } });
  }
  const req = async (handler, who, method, p, body, origin = "https://cadsi.test") => {
    const init = { method, headers: { origin } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers["content-type"] = "application/json"; }
    const res = await handler(new Request("https://cadsi.test" + p, init), env, P[who]);
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* none */ }
    return { status: res.status, json };
  };
  const owner = (who, method, p, body) => req(OS.handleOwnerSettings, who, method, p, body);
  const target = (who, method, p, body) => req(OT.handleOwnership, who, method, p, body);
  return { ctx, s, env, DATA, run, all, owner, target, req };
}
const START = (email = E.next) => ({ email, confirm: "TRANSFER OWNERSHIP" });

// T1. owner-only routes: 403 for anyone else; ownership routes 403 for a non-target
{
  const w = world();
  await w.s.ownerDomainAdd(sha("example.invalid"));
  for (const [m, p, b] of [["GET", "/studio/owner/transfer/preflight?email=" + E.next], ["GET", "/studio/owner/transfer"], ["POST", "/studio/owner/transfer", START()], ["DELETE", "/studio/owner/transfer"]]) {
    const r = await w.owner("user", m, p, b);
    assert.equal(r.status, 403, `${m} ${p}`); assert.equal(r.json.detail.code, "owner_only");
  }
  ok("non-owner gets 403 owner_only on every transfer route");
  assert.equal((await w.target("next", "POST", "/studio/ownership/accept")).json.detail.code, "no_offer");
  await w.owner("owner", "POST", "/studio/owner/transfer", START());
  const wrong = await w.target("user", "POST", "/studio/ownership/accept");
  assert.equal(wrong.status, 403); assert.equal(wrong.json.detail.code, "not_offered_to_you");
  assert.equal((await w.target("owner", "POST", "/studio/ownership/decline")).status, 403);
  assert.equal(await w.s.transferOfferedTo(ID.next), true);
  ok("accept/decline: only the offered account (wrong account 403; no offer 404)");
  const xs = await w.target("next", "POST", "/studio/ownership/accept", undefined);
  assert.equal(xs.status, 200);
  const cross = await w.req(OT.handleOwnership, "next", "POST", "/studio/ownership/accept", undefined, "https://evil.invalid");
  assert.equal(cross.status, 403);
  ok("cross-site accept refused");
}

// T2. start checks: confirm phrase, unknown account, own account, domain rules; preflight counts
{
  const w = world();
  await w.s.ownerDomainAdd(sha("example.invalid"));
  assert.equal((await w.owner("owner", "POST", "/studio/owner/transfer", { email: E.next, confirm: "yes" })).json.detail.code, "confirm_required");
  assert.equal((await w.owner("owner", "POST", "/studio/owner/transfer", START(E.nobody))).json.detail.code, "no_account");
  assert.equal((await w.owner("owner", "POST", "/studio/owner/transfer", START(E.owner))).json.detail.code, "already_owner");
  const blocked = await w.owner("owner", "POST", "/studio/owner/transfer", START(E.blocked));
  assert.equal(blocked.status, 403); assert.equal(blocked.json.detail.code, "domain_not_allowed");
  assert.equal(await w.s.transferPending(), null);
  ok("start refuses: missing phrase, unknown account, own account, disallowed domain (nothing stored)");
  const pre = await w.owner("owner", "GET", "/studio/owner/transfer/preflight?email=" + encodeURIComponent(E.next));
  assert.equal(pre.status, 200);
  assert.deepEqual(pre.json.clashes, []);
  assert.equal(pre.json.counts.cad_owner, 2); assert.equal(pre.json.counts.page_docs, 1); assert.equal(pre.json.counts.products, 1);
  assert.deepEqual(pre.json.r2, { page_blobs: 1, library_files: 1 });
  assert.equal(pre.json.moves.shares_given, 1);
  ok("preflight: per-table counts, R2 objects to copy, no clashes");
}

// T3. cancel, decline and expiry
{
  const w = world();
  await w.s.ownerDomainAdd(sha("example.invalid"));
  const st = await w.owner("owner", "POST", "/studio/owner/transfer", START());
  assert.equal(st.status, 201); assert.equal(st.json.pending.email, E.next);
  assert.equal((await w.owner("owner", "GET", "/studio/owner/transfer")).json.pending.email, E.next);
  await w.owner("owner", "DELETE", "/studio/owner/transfer");
  assert.equal(await w.s.transferPending(), null);
  assert.equal((await w.target("next", "POST", "/studio/ownership/accept")).json.detail.code, "no_offer");
  ok("cancel withdraws the offer");
  await w.owner("owner", "POST", "/studio/owner/transfer", START());
  const dec = await w.target("next", "POST", "/studio/ownership/decline");
  assert.equal(dec.json.declined, true);
  assert.equal(await w.s.workspaceOwnerId(), ID.owner);
  assert.equal(await w.s.transferPending(), null);
  ok("decline clears the offer; owner unchanged");
  await w.owner("owner", "POST", "/studio/owner/transfer", START());
  const p = await w.s.transferPending(); await w.s.transferSetPending({ ...p, expires_at: Date.now() - 1 });
  assert.equal(await w.s.transferOfferedTo(ID.next), false);
  const ex = await w.target("next", "POST", "/studio/ownership/accept");
  assert.equal(ex.status, 410); assert.equal(ex.json.detail.code, "offer_expired");
  assert.equal(await w.s.workspaceOwnerId(), ID.owner);
  ok("an expired offer is refused (410) and nothing moves");
}

// T4. clash refusal: start and accept
{
  const w = world();
  await w.s.ownerDomainAdd(sha("example.invalid"));
  w.run("INSERT INTO page_docs (id, account_id, name, revision, state, entry, folder_id, folder_path, linked, created_at, updated_at, updated_by) VALUES ('pgd_bbbbbbbbbbbbbbbbbbbbbbbb', ?, 'Mine', 1, 'present', 'index.html', NULL, NULL, '[]', 1, 1, 'x')", ID.next);
  w.run("INSERT INTO library_cad_folder (account_id, folder_id, updated_at) VALUES (?, 'other', 1)", ID.next);
  const pre = await w.owner("owner", "GET", "/studio/owner/transfer/preflight?email=" + E.next);
  // Both have an Agent library folder: a real clash. The target's page doc "Mine" vs the owner's "Guide": no clash.
  assert.deepEqual(pre.json.clashes.map((c) => c.code).sort(), ["agent_library_folder"]);
  const st = await w.owner("owner", "POST", "/studio/owner/transfer", START());
  assert.equal(st.status, 409); assert.equal(st.json.detail.code, "transfer_clash");
  assert.equal(await w.s.transferPending(), null);
  ok("preflight lists clashes and start refuses (409, nothing offered)");
  w.run("DELETE FROM library_cad_folder WHERE account_id = ?", ID.next);
  await w.owner("owner", "POST", "/studio/owner/transfer", START());
  w.run("INSERT INTO cost_settings (library_key, currency, set_at, set_by) VALUES (?, 'USD', 1, 'x')", "a:" + ID.next);
  const acc = await w.target("next", "POST", "/studio/ownership/accept");
  assert.equal(acc.status, 409); assert.equal(acc.json.detail.code, "transfer_clash");
  assert.equal(await w.s.workspaceOwnerId(), ID.owner);
  assert.equal(w.DATA.m.has(`cadsi/pages/${ID.next}/blobs/${BLOB}`), false);
  ok("accept re-runs the preflight: a new clash aborts before any copy or rewrite");
}

// T5. an R2 copy failure aborts before any rewrite
{
  const w = world();
  await w.s.ownerDomainAdd(sha("example.invalid"));
  await w.owner("owner", "POST", "/studio/owner/transfer", START());
  w.DATA.failOn = "cadsi/libraries/" + ID.next;
  const r = await w.target("next", "POST", "/studio/ownership/accept");
  assert.equal(r.status, 502); assert.equal(r.json.detail.code, "copy_failed");
  assert.equal(await w.s.workspaceOwnerId(), ID.owner);
  assert.equal(w.all("SELECT COUNT(*) AS n FROM cad_owner WHERE account_id = ?", ID.owner)[0].n, 2);
  assert.ok(await w.s.transferPending(), "offer kept so it can be retried");
  ok("R2 copy failure: nothing rewritten, offer kept for a retry");
}

// T6. accept: full move, R2 copy, record, personal items stay, gates follow
{
  const w = world();
  await w.s.ownerDomainAdd(sha("example.invalid"));
  await w.owner("owner", "POST", "/studio/owner/transfer", START());
  const r = await w.target("next", "POST", "/studio/ownership/accept");
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.accepted, true); assert.equal(r.json.copied, 2);
  assert.equal(await w.s.workspaceOwnerId(), ID.next);
  ok("accept makes the other account the workspace owner");
  const n = (q, ...p) => w.all(q, ...p)[0].n;
  for (const t of ["cad_owner", "library_cad_folder", "library_cad", "library_cad_docs", "library_files", "page_docs", "products"]) {
    assert.equal(n(`SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ?`, ID.owner), 0, t);
    assert.ok(n(`SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ?`, ID.next) > 0, t);
  }
  assert.equal(n("SELECT COUNT(*) AS n FROM page_blobs WHERE account_id = ? AND sha256 = ?", ID.next, BLOB), 1, "used blob indexed for the new owner");
  assert.equal(n("SELECT COUNT(*) AS n FROM page_blobs WHERE account_id = ?", ID.owner), 6, "unused blobs stay with the old account");
  assert.equal(await w.s.cadOwnsDocument(ID.next, D2), true); assert.equal(await w.s.cadOwnsDocument(ID.owner, D2), false);
  ok("explicitly owned rows moved (folders, documents, agent library, page docs, Products); agent access follows");
  assert.equal(n("SELECT COUNT(*) AS n FROM conf_owner WHERE library_key = ? AND account_id = ? AND email = ?", "a:" + ID.next, ID.next, E.next), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM cost_sidecar WHERE library_key = ?", "a:" + ID.next), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM conf_owner WHERE library_key = ?", "a:" + ID.owner), 0);
  ok("confidential and cost records re-keyed to the new owner's workspace library");
  assert.equal(n("SELECT COUNT(*) AS n FROM folder_shares WHERE added_by = ? AND email = ?", ID.next, E.user), 1);
  ok("shares given stay valid with the new owner as sharer");
  const scopeNew = await w.s.shareAccess(ID.next, E.next), scopeOld = await w.s.shareAccess(ID.owner, E.owner);
  assert.equal(scopeNew.workspaceOwner, true); assert.equal(scopeOld.workspaceOwner, false);
  assert.ok(!scopeOld.owners.some(([, , a]) => a === ID.owner), "old account owns nothing");
  assert.deepEqual(scopeOld.shares, []);
  ok("unrecorded-owner items follow the workspace owner; the old account owns nothing and has no shares");
  assert.equal(w.DATA.m.get(`cadsi/pages/${ID.next}/blobs/${BLOB}`).bytes.byteLength, 3);
  assert.equal(w.DATA.m.get(`cadsi/libraries/${ID.next}/parts/a.step`).bytes.byteLength, 5);
  assert.ok(w.DATA.m.has(`cadsi/pages/${ID.owner}/blobs/${BLOB}`) && w.DATA.m.has(`cadsi/libraries/${ID.owner}/parts/a.step`));
  ok("R2: page blobs and library files copied to the new prefixes (sizes checked); old objects kept");
  assert.equal(n("SELECT COUNT(*) AS n FROM tokens WHERE account_id = ?", ID.owner), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM agent_tokens WHERE account_id = ?", ID.owner), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM mcp_grants WHERE account_id = ?", ID.owner), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM tokens WHERE account_id = ?", ID.next), 0);
  ok("personal items stay: sign-ins, agent tokens and MCP grants");
  const log = await w.s.transferLog();
  assert.equal(log.length, 1); assert.equal(log[0].from, ID.owner); assert.equal(log[0].to, ID.next); assert.equal(log[0].counts.page_docs, 1);
  assert.ok(!JSON.stringify(log).includes("@"), "no email in the record");
  assert.equal(await w.s.transferPending(), null);
  ok("transfer record kept in meta (ids and counts, no email); offer cleared");
  assert.equal((await w.owner("owner", "GET", "/studio/owner/settings")).status, 403);
  assert.equal((await w.owner("next", "GET", "/studio/owner/settings")).status, 200);
  const fbOld = await w.req(FB.handleStudioFeedback, "owner", "POST", "/studio/feedback/" + "5".repeat(8) + "-5555-4555-8555-" + "5".repeat(12) + "/approve");
  const fbNew = await w.req(FB.handleStudioFeedback, "next", "POST", "/studio/feedback/" + "5".repeat(8) + "-5555-4555-8555-" + "5".repeat(12) + "/approve");
  assert.equal(fbOld.status, 403); assert.equal(fbNew.status, 404);
  ok("gates follow: old owner 403 on owner settings and feedback; new owner passes both");
  assert.ok(!logged.some((l) => l.includes("@example.invalid")), "no email in logs");
  ok("no email in any log line");
  // Rollback = transfer back the same way: the old account is empty, so no clash.
  await w.owner("next", "POST", "/studio/owner/transfer", START(E.owner));
  const back = await w.target("owner", "POST", "/studio/ownership/accept");
  assert.equal(back.status, 200); assert.equal(await w.s.workspaceOwnerId(), ID.owner);
  assert.equal(n("SELECT COUNT(*) AS n FROM page_docs WHERE account_id = ?", ID.owner), 1);
  assert.equal((await w.s.transferLog()).length, 2);
  ok("rollback by transferring back works (no clash, everything returns)");
}
// T7. atomic: a failure inside the rewrite leaves nothing half-moved
{
  const w = world();
  w.run("CREATE TRIGGER boom BEFORE UPDATE ON products BEGIN SELECT RAISE(ABORT, 'boom'); END");
  await assert.rejects(() => w.s.transferApply(ID.owner, ID.next));
  assert.equal(await w.s.workspaceOwnerId(), ID.owner);
  assert.equal(w.all("SELECT COUNT(*) AS n FROM cad_owner WHERE account_id = ?", ID.owner)[0].n, 2);
  assert.equal(w.all("SELECT COUNT(*) AS n FROM page_docs WHERE account_id = ?", ID.owner)[0].n, 1);
  ok("the rewrite is one transaction: a failure part-way changes nothing");
}
origLog(`\n${passed} passed`);

// T8. the target has its own data with no clash: allowed, and the target keeps its data (the owner's case: target has an
// Agent library folder, page docs and Products; the owner has no recorded rows of its own, only unused uploaded page files)
{
  const w = world({ seed: false });
  await w.s.ownerDomainAdd(sha("example.invalid"));
  const now = Date.now();
  for (let i = 0; i < 7; i++) w.run("INSERT INTO page_blobs (account_id, sha256, size) VALUES (?, ?, 9)", ID.owner, ("abcdef0"[i]).repeat(64));
  w.run("INSERT INTO library_cad_folder (account_id, folder_id, updated_at) VALUES (?, 'target-lib', ?)", ID.next, now);
  w.run("INSERT INTO page_docs (id, account_id, name, revision, state, entry, folder_id, folder_path, linked, created_at, updated_at, updated_by) VALUES ('pgd_cccccccccccccccccccccccc', ?, 'Mine', 1, 'present', 'index.html', NULL, NULL, '[]', 1, 1, 'x')", ID.next);
  w.run("INSERT INTO products (id, account_id, name, revision, state, folder_id, design_ids, docs_ids, created_at, updated_at, updated_by) VALUES ('prd_t', ?, 'Theirs', 1, 'present', 'target-lib', '[]', '[]', 1, 1, 'x')", ID.next);
  w.run("INSERT INTO cost_settings (library_key, currency, set_at, set_by) VALUES (?, 'USD', 1, 'x')", "a:" + ID.next);
  const before = w.all("SELECT k, v FROM meta ORDER BY k").filter((r) => r.k !== "pepper");
  const pre = await w.owner("owner", "GET", "/studio/owner/transfer/preflight?email=" + E.next);
  assert.equal(pre.status, 200); assert.deepEqual(pre.json.clashes, []);
  assert.deepEqual(pre.json.r2, { page_blobs: 0, library_files: 0 });
  assert.deepEqual(w.all("SELECT k, v FROM meta ORDER BY k").filter((r) => r.k !== "pepper"), before, "preflight wrote nothing");
  ok("target's own Agent library folder, page docs, Products and cost records with nothing of the owner's to move: no clash");
  ok("unused uploaded page files (no page doc uses them) are not counted to copy; preflight is read-only");
  assert.equal((await w.owner("owner", "POST", "/studio/owner/transfer", START())).status, 201);
  const acc = await w.target("next", "POST", "/studio/ownership/accept");
  assert.equal(acc.status, 200, JSON.stringify(acc.json)); assert.equal(acc.json.copied, 0);
  const n = (q, ...p) => w.all(q, ...p)[0].n;
  assert.equal(await w.s.workspaceOwnerId(), ID.next);
  assert.equal(n("SELECT COUNT(*) AS n FROM library_cad_folder WHERE account_id = ? AND folder_id = 'target-lib'", ID.next), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM page_docs WHERE account_id = ?", ID.next), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM products WHERE account_id = ?", ID.next), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM cost_settings WHERE library_key = ?", "a:" + ID.next), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM page_blobs WHERE account_id = ?", ID.owner), 7, "unused blobs stay with the old account");
  ok("accept succeeds; the target keeps its own data; nothing copied");
}

// T9. real collisions: same library path; same present page doc name
{
  const w = world();
  await w.s.ownerDomainAdd(sha("example.invalid"));
  w.run("INSERT INTO library_files (account_id, path, sha256, size, content_type, updated_at, updated_by) VALUES (?, 'parts/a.step', ?, 5, 'model/step', 1, 'x')", ID.next, "d".repeat(64));
  w.run("INSERT INTO page_docs (id, account_id, name, revision, state, entry, folder_id, folder_path, linked, created_at, updated_at, updated_by) VALUES ('pgd_dddddddddddddddddddddddd', ?, 'Guide', 1, 'present', 'index.html', NULL, NULL, '[]', 1, 1, 'x')", ID.next);
  const pre = await w.owner("owner", "GET", "/studio/owner/transfer/preflight?email=" + E.next);
  assert.deepEqual(pre.json.clashes.map((c) => c.code).sort(), ["library_paths", "page_docs"]);
  const st = await w.owner("owner", "POST", "/studio/owner/transfer", START());
  assert.equal(st.status, 409);
  ok("real collisions (same agent library path, same present page doc name) refuse");
}
