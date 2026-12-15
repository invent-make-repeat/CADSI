// Project share (src/project-share.ts): expansion through links, cost access never granted, Public needs an explicit
// confirm, unpermitted documents skipped and reported. Local only: the real handlers and AuthStore SQL (node:sqlite), a fake
// CAD server, placeholder addresses, no token, no network.   Run: node test/project_share_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-pshare-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const PS = await bundle(path.join(root, "src", "project-share.ts"), "ps");
const SH = await bundle(path.join(root, "src", "shares.ts"), "sh");
const AUTH = await bundle(path.join(root, "src", "auth.ts"), "auth");
globalThis.fetch = async () => { throw new Error("no outbound calls in tests"); };
const origLog = console.log;
console.log = (...a) => { const line = a.map(String).join(" "); if (line.startsWith("ok -")) origLog(line); };
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };

function ctxFor(file) {
  const db = new DatabaseSync(file);
  const sql = { exec(q, ...params) {
    const stmt = db.prepare(q);
    const rows = /^\s*(select|pragma)/i.test(q) ? stmt.all(...params) : (stmt.run(...params), []);
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } };
  return { db, storage: { sql, transactionSync(fn) { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } } } };
}
const E = { owner: "owner@example.invalid", other: "other@example.invalid", guest: "guest@example.invalid" };
const id = (n) => n.toString(16).repeat(8).slice(0, 8) + "-1111-4111-8111-" + n.toString(16).repeat(12).slice(0, 12);
const D = { design: id(1), a: id(2), b: id(3), c: id(4), other: id(5), pub: id(6), sub: id(7) };

async function world() {
  const ctx = ctxFor(path.join(dir, "w" + Math.random().toString(36).slice(2) + ".sqlite"));
  const s = new AUTH.AuthStore(ctx, {});
  const P = {};
  P.owner = await s.ensureAccount(E.owner);
  await s.workspaceOwnerId();
  P.other = await s.ensureAccount(E.other);
  P.guest = await s.ensureAccount(E.guest);
  await s.setCadOwner("f", "lib", P.owner.id);
  await s.setCadOwner("f", "solo", P.other.id);
  const cad = { classes: { [D.pub]: "public" }, puts: [] };
  const docs = [
    { id: D.design, name: "Pod", kind: "design", folder_id: "lib" }, { id: D.a, name: "Ring", kind: "design", folder_id: "lib" },
    { id: D.b, name: "Walls", kind: "part", folder_id: "lib" }, { id: D.c, name: "Trim", kind: "part", folder_id: "lib" },
    { id: D.sub, name: "Bolt", kind: "part", folder_id: "lib" },
    { id: D.other, name: "Secret thing", kind: "part", folder_id: "solo" }, { id: D.pub, name: "Rail", kind: "part", folder_id: "lib" },
  ];
  const links = { [D.design]: [D.a, D.b, D.other, D.pub], [D.a]: [D.sub, D.b] };
  const r = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const env = {
    AUTH: { getByName: () => new Proxy(s, { get: (t, p) => (typeof t[p] === "function" ? t[p].bind(t) : t[p]) }) },
    mail: [], EMAIL: { send: async (m) => { env.mail.push(m); } },
    CAD: { getByName: () => ({ async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      if (url.pathname === "/v1/folders") return r({ folders: [{ id: "lib", name: "NGP", parent_id: null, library: true }, { id: "solo", name: "Solo", parent_id: null }] });
      if (url.pathname === "/v1/documents") return r({ documents: docs });
      if (url.pathname === "/v1/trash") return r({ documents: [] });
      let m = /^\/v1\/documents\/([^/]+)\/classification$/.exec(url.pathname);
      if (m) { if (request.method === "PUT") { cad.classes[m[1]] = JSON.parse(body).classification; cad.puts.push(m[1]); } return r({ classification: cad.classes[m[1]] ?? "internal", pending: false, legacy: false }); }
      m = /^\/v1\/documents\/([^/]+)\/material$/.exec(url.pathname);
      if (m) return r({ document_id: m[1], linked_instances: (links[m[1]] ?? []).map((d, i) => ({ instance: "l" + i, link: "L" + i, document_id: d })) });
      return r({ detail: "unexpected" }, 500);
    } }) },
  };
  // A cost record on the Public Rail (so a share must skip it), and on Walls (still shared; cost access stays off).
  for (const d of [D.pub, D.b]) ctx.db.prepare("INSERT INTO cost_sidecar (document_id, library_key, cost_revision, data, updated_at, updated_by) VALUES (?, ?, 1, ?, 1, ?)").run(d, "f:lib", JSON.stringify({ document: { amount: 1 } }), P.owner.id);
  const prd = "prd_" + "a".repeat(24);
  const made = await s.productCommit({ accountId: P.owner.id, id: prd, create: true, baseRevision: 0, name: "Next Gen Pod", folderId: "lib", designIds: [{ id: D.design, name: "Pod", kind: "design" }], docsIds: [], by: P.owner.id, message: "Created" });
  assert.ok(!("error" in made), JSON.stringify(made));
  return { env, s, P, cad, prd, db: ctx.db };
}
const call = (w, who, method, root, body, q = "") => PS.handleProjectShareWeb(new Request("https://cadsi.studio/studio/" + root + "/project-share" + q,
  { method, headers: { origin: "https://cadsi.studio", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }),
  w.env, { waitUntil() {} }, w.P[who]).then(async (res) => ({ status: res.status, json: await res.json() }));
const roleFor = async (w, who, docId) => SH.roleOf("d", docId, await SH.scopeFor(w.env, w.P[who]), await SH.folderTree(w.env));

// 1. Expansion: the Product, its Design, every linked document at any depth, once each.
{
  const w = await world();
  const r = await call(w, "owner", "GET", "products/" + w.prd);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const ids = r.json.documents.map((d) => d.id);
  assert.deepEqual(new Set(ids), new Set([w.prd, D.design, D.a, D.b, D.other, D.pub, D.sub]));
  assert.equal(ids.length, new Set(ids).size, "deduplicated");
  assert.deepEqual(new Set(r.json.will_share.map((d) => d.id)), new Set([w.prd, D.design, D.a, D.b, D.sub]));
  ok("preview expands a Product to every linked document, recursively and deduplicated");
  for (const d of [D.design, D.a, D.b, D.sub]) assert.equal(await roleFor(w, "guest", d), null);
  const s = await call(w, "owner", "POST", "products/" + w.prd, { members: [{ email: E.guest, role: "reviewer" }] });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  for (const d of [D.design, D.a, D.b, D.sub]) assert.equal(await roleFor(w, "guest", d), "reviewer");
  assert.equal(await roleFor(w, "guest", D.other), null);
  assert.equal(w.env.mail.length, 0, "test-domain addresses are never emailed");
  ok("project share gives every shareable document in the project the chosen role");
  // 4. Unpermitted docs are skipped and reported (no name leak for one the owner can't open); Public+cost skipped.
  const sk = new Map(s.json.skipped.map((d) => [d.id, d]));
  assert.ok(sk.has(D.other) && !JSON.stringify(sk.get(D.other)).includes("Secret"), "can't-open doc reported without its name");
  assert.match(sk.get(D.pub).reason, /Public and has cost records/);
  assert.equal(await roleFor(w, "guest", D.pub), null);
  ok("documents the caller can't share are skipped and listed (Public with costs too)");
  // 2. Cost access: none granted, and a request for it is refused with nothing changed.
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM conf_grants").get().n, 0);
  for (const body of [{ members: [{ email: E.other, role: "editor" }], cost_access: true }, { members: [{ email: E.other, role: "editor", confidential: true }] }, { members: [{ email: E.other, role: "editor" }], grant_costs: ["*"] }]) {
    const c = await call(w, "owner", "POST", "products/" + w.prd, body);
    assert.equal(c.status, 422); assert.equal(c.json.detail.code, "cost_access_not_here");
  }
  assert.equal(await roleFor(w, "other", D.design), null, "refused request changed nothing");
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM conf_grants").get().n, 0);
  ok("a project share never includes a cost grant; asking for one is refused");
  // A recipient who is not the owner can't re-share; an editor role on an item isn't enough either.
  const g = await call(w, "guest", "POST", "products/" + w.prd, { members: [{ email: E.other, role: "editor" }] });
  assert.equal(g.status, 403);
  ok("only the owner can share the project");
}
// 3. Public: refused without the explicit confirm (409 naming the documents), applied with it, never by an agent.
{
  const w = await world();
  const before = await call(w, "owner", "GET", "products/" + w.prd, null, "?make_public=1");
  const would = before.json.will_become_public.map((d) => d.id);
  // Pod and Ring link Walls, which has cost records: they count as holding confidential data (like the Classify warning).
  assert.deepEqual(would, [D.sub], JSON.stringify(before.json.will_become_public));
  assert.ok([D.design, D.a, D.b].every((d) => before.json.not_made_public.some((x) => x.id === d)));
  const nope = await call(w, "owner", "POST", "products/" + w.prd, { members: [{ email: E.guest, role: "reviewer" }], make_public: true });
  assert.equal(nope.status, 409); assert.equal(nope.json.detail.code, "public_warning");
  assert.equal(nope.json.detail.count, would.length);
  assert.equal(w.cad.puts.length, 0); assert.equal(await roleFor(w, "guest", D.sub), null, "nothing changed without confirm");
  ok("making anything Public without confirm_public is refused with the list, nothing changed");
  const agentReq = (body) => PS.handleProjectShareAgent(new Request("https://cadsi.studio/api/v1/agent/library/documents/" + D.design + "/project-share", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), w.env, w.P.owner.id, "libraries:write", D.design);
  const ag = await agentReq({ members: [{ email: E.guest, role: "reviewer" }], make_public: true, confirm_public: true });
  assert.equal(ag.status, 403); assert.equal((await ag.json()).detail.code, "public_needs_person");
  ok("an agent never makes anything Public through a project share");
  const yes = await call(w, "owner", "POST", "products/" + w.prd, { members: [{ email: E.guest, role: "reviewer" }], make_public: true, confirm_public: true });
  assert.equal(yes.status, 200, JSON.stringify(yes.json));
  assert.ok(!w.cad.puts.includes(D.b), "Walls holds cost data: never made Public here");
  assert.ok(yes.json.not_made_public.some((d) => d.id === D.b));
  assert.deepEqual(new Set(w.cad.puts), new Set(would));
  ok("with the explicit confirm only documents without confidential data become Public");
  const ok2 = await agentReq({ members: [{ email: E.other, role: "editor" }] });
  assert.equal(ok2.status, 200);
  assert.equal(await roleFor(w, "other", D.sub), "editor");
  ok("agent project share from a Design root expands through its links");
}

// Access audit trail: real button shares write entries; previews write none; Public entries only when items were made Public.
{
  const w = await world();
  const rows = (action) => w.db.prepare("SELECT * FROM conf_audit WHERE action = ?").all(action);
  await call(w, "owner", "GET", "products/" + w.prd);
  await call(w, "owner", "GET", "products/" + w.prd, null, "?make_public=1");
  assert.equal(rows("project_shared").length + rows("project_share_made_public").length, 0);
  ok("a preview (with or without make_public) writes no audit entries");
  const s = await call(w, "owner", "POST", "products/" + w.prd, { members: [{ email: E.guest, role: "reviewer" }, { email: E.other, role: "editor" }] });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  const sh = rows("project_shared");
  assert.equal(sh.length, s.json.shared.length * 2, "one entry per shared item and recipient");
  assert.ok(sh.every((x) => [E.guest, E.other].includes(x.target_email) && x.actor_email === E.owner && x.via === "project share (CAD SI app)"));
  assert.ok(sh.every((x) => { const d = JSON.parse(x.detail); return d.source === "app" && d.role && d.item_name; }));
  assert.ok(!JSON.stringify(sh).includes("amount"));
  assert.equal(rows("project_share_made_public").length, 0);
  ok("a button share writes one project_shared entry per shared item and recipient (source app), and no Public entries");
  const refused = await call(w, "owner", "POST", "products/" + w.prd, { members: [{ email: E.guest, role: "reviewer" }], make_public: true });
  assert.equal(refused.status, 409);
  assert.equal(rows("project_share_made_public").length, 0);
  const pub = await call(w, "owner", "POST", "products/" + w.prd, { members: [{ email: E.guest, role: "reviewer" }], make_public: true, confirm_public: true });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  const pe = rows("project_share_made_public");
  assert.ok(pub.json.made_public.length > 0);
  assert.deepEqual(new Set(pe.map((x) => x.document_id)), new Set(pub.json.made_public.map((x) => x.id)));
  assert.ok(pe.every((x) => x.new_class === "public" && x.actor_email === E.owner && JSON.parse(x.detail).source === "app"));
  ok("Public entries appear only when items were made Public (one per item), not when the Public request was refused");
  const w2 = await world();
  const ag = await PS.handleProjectShareAgent(new Request("https://cadsi.studio/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ members: [{ email: E.guest, role: "reviewer" }] }) }), w2.env, w2.P.owner.id, "libraries:write", D.design);
  assert.equal(ag.status, 200);
  const ar = w2.db.prepare("SELECT * FROM conf_audit WHERE action = 'project_shared'").all();
  assert.ok(ar.length > 0 && ar.every((x) => JSON.parse(x.detail).source === "agent"));
  ok("the agent route writes the same entries, tagged source agent");
}
origLog(passed + " passed");
