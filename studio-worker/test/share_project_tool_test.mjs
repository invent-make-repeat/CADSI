// MCP tool share_project (src/mcp-share.ts, src/project-share.ts): dry run changes nothing, cost fields get 422, no Public
// path, audit entries are written, skipped items carry reasons, scope and ownership limits. Local only: real MCP handler,
// agent API, AuthStore SQL (node:sqlite), a fake CAD server, placeholder addresses and test-minted tokens. No network.
// Run: node test/share_project_tool_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-sharetool-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const MCP = await bundle(path.join(root, "src", "mcp.ts"), "mcp");
const SH = await bundle(path.join(root, "src", "shares.ts"), "sh");
const AUTH = await bundle(path.join(root, "src", "auth.ts"), "auth");
globalThis.fetch = async () => { throw new Error("no outbound calls in tests"); };
const origLog = console.log;
console.log = (...a) => { if (a.map(String).join(" ").startsWith("ok -")) origLog(...a); };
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
const E = { owner: "owner@example.invalid", other: "other@example.invalid", guest: "guest@example.invalid", guest2: "guest2@example.invalid" };
const id = (n) => n.toString(16).repeat(8).slice(0, 8) + "-1111-4111-8111-" + n.toString(16).repeat(12).slice(0, 12);
const D = { design: id(1), a: id(2), b: id(3), sub: id(7), other: id(5), pub: id(6) };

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
    { id: D.b, name: "Walls", kind: "part", folder_id: "lib" }, { id: D.sub, name: "Bolt", kind: "part", folder_id: "lib" },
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
  for (const d of [D.pub, D.b]) ctx.db.prepare("INSERT INTO cost_sidecar (document_id, library_key, cost_revision, data, updated_at, updated_by) VALUES (?, ?, 1, ?, 1, ?)").run(d, "f:lib", JSON.stringify({ document: { amount: 1 } }), P.owner.id);
  for (const d of docs) if (d.folder_id === "lib") ctx.db.prepare("INSERT INTO library_cad_docs (account_id, document_id, name, state, updated_at) VALUES (?, ?, ?, 'present', 1)").run(P.owner.id, d.id, d.name);
  ctx.db.prepare("INSERT INTO library_cad_docs (account_id, document_id, name, state, updated_at) VALUES (?, ?, ?, 'present', 1)").run(P.other.id, D.other, "Secret thing");
  const prd = "prd_" + "a".repeat(24);
  const made = await s.productCommit({ accountId: P.owner.id, id: prd, create: true, baseRevision: 0, name: "Next Gen Pod", folderId: "lib", designIds: [{ id: D.design, name: "Pod", kind: "design" }], docsIds: [], by: P.owner.id, message: "Created" });
  assert.ok(!("error" in made), JSON.stringify(made));
  const tok = {};
  tok.owner = (await s.mintAgentToken(P.owner.id, "test", 1, [])).token;
  tok.other = (await s.mintAgentToken(P.other.id, "test", 1, [])).token;
  return { env, s, P, cad, prd, db: ctx.db, tok };
}
let rpcId = 0;
const mcp = async (w, method, params, token) => {
  const res = await MCP.handleMcp(new Request("https://cadsi.test/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) }), w.env);
  return res.json();
};
const tool = async (w, args, token = w.tok.owner, name = "share_project") => {
  const j = await mcp(w, "tools/call", { name, arguments: args }, token);
  const text = j.result?.content?.[0]?.text ?? "";
  let data = null; try { data = JSON.parse(text); } catch { /* text */ }
  return { isError: !!j.result?.isError, text, data, raw: j };
};
const roleFor = async (w, who, docId) => SH.roleOf("d", docId, await SH.scopeFor(w.env, w.P[who]), await SH.folderTree(w.env));
const shares = (w) => w.db.prepare("SELECT COUNT(*) AS n FROM item_shares").get().n;
const audits = (w) => { try { return w.db.prepare("SELECT * FROM conf_audit WHERE action = 'project_shared'").all(); } catch { return []; } };

{
  const w = await world();
  const list = await mcp(w, "tools/list", {}, w.tok.owner);
  const t = list.result.tools.find((x) => x.name === "share_project");
  assert.ok(t, "share_project is listed");
  assert.deepEqual(t.inputSchema.required, ["product_id", "emails", "role"]);
  assert.ok(!Object.keys(t.inputSchema.properties).some((k) => /public/i.test(k)), "no Public option");
  ok("tools/list offers share_project with product_id, emails, role, dry_run and no Public option");

  // Dry run (default) changes nothing.
  const dry = await tool(w, { product_id: w.prd, emails: [E.guest], role: "reviewer" });
  assert.ok(!dry.isError, dry.text);
  assert.equal(dry.data.dry_run, true); assert.equal(dry.data.changed, false);
  assert.deepEqual(new Set(dry.data.shared.map((x) => x.id)), new Set([w.prd, D.design, D.a, D.b, D.sub]));
  assert.equal(shares(w), 0); assert.equal(audits(w).length, 0);
  for (const d of [D.design, D.sub]) assert.equal(await roleFor(w, "guest", d), null);
  ok("a dry run (the default) returns the lists and changes nothing, with no audit entry");
  // Skipped items carry reasons.
  const sk = new Map(dry.data.skipped.map((x) => [x.id, x]));
  assert.ok(sk.has(D.other) && sk.get(D.other).reason && !JSON.stringify(sk.get(D.other)).includes("Secret"));
  assert.match(sk.get(D.pub).reason, /Public and has cost records/);
  assert.ok(dry.data.skipped.every((x) => typeof x.reason === "string" && x.reason.length > 0));
  ok("every skipped item carries its reason");

  // Cost / confidential fields: 422.
  for (const extra of [{ cost_access: true }, { confidential: true }, { grant_costs: ["*"] }]) {
    const c = await tool(w, { product_id: w.prd, emails: [E.guest], role: "editor", dry_run: false, ...extra });
    assert.ok(c.isError, JSON.stringify(c.raw));
    assert.equal(c.data?.detail?.code, "cost_access_not_here", c.text);
  }
  assert.equal(shares(w), 0);
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM conf_grants").get().n, 0);
  ok("cost or confidential fields are refused with 422 cost_access_not_here and nothing changes");

  // No Public path.
  for (const extra of [{ make_public: true }, { make_public: true, confirm_public: true }, { public: true }]) {
    const p = await tool(w, { product_id: w.prd, emails: [E.guest], role: "editor", dry_run: false, ...extra });
    assert.ok(p.isError); assert.equal(p.data?.detail?.code, "no_public_here", p.text);
  }
  assert.equal(w.cad.puts.length, 0); assert.equal(shares(w), 0);
  ok("there is no way to make anything Public through the tool");

  // Real share: all shareable items, audited.
  const real = await tool(w, { product_id: w.prd, emails: [E.guest, E.guest2], role: "Editor", dry_run: false });
  assert.ok(!real.isError, real.text);
  assert.equal(real.data.dry_run, false);
  assert.deepEqual(new Set(real.data.shared.map((x) => x.id)), new Set([w.prd, D.design, D.a, D.b, D.sub]));
  assert.equal(real.data.skipped.length, 2);
  for (const d of [D.design, D.a, D.b, D.sub]) assert.equal(await roleFor(w, "guest", d), "editor");
  assert.equal(await roleFor(w, "guest", D.other), null);
  const au = audits(w);
  assert.equal(au.length, 5 * 2, "one audit entry per shared item and recipient");
  assert.equal(real.data.audited, 10);
  assert.ok(au.every((x) => x.via === "share_project (MCP)" && [E.guest, E.guest2].includes(x.target_email)));
  assert.ok(!JSON.stringify(au).includes("amount"));
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM conf_grants").get().n, 0);
  ok("dry_run false shares every shareable item and writes the access audit entries; no cost grant");

  // Design root works too.
  const des = await tool(w, { product_id: D.a, emails: [E.guest2], role: "reviewer" });
  assert.ok(!des.isError, des.text);
  assert.deepEqual(new Set(des.data.shared.map((x) => x.id)), new Set([D.a, D.sub, D.b]));
  ok("a Design is accepted as the root");

  // Limits: another account's document/Product is 404.
  const foreign = await tool(w, { product_id: w.prd, emails: [E.guest], role: "reviewer", dry_run: false }, w.tok.other);
  assert.ok(foreign.isError); assert.match(foreign.text, /No such Product/);
  const foreignDoc = await tool(w, { product_id: D.design, emails: [E.guest], role: "reviewer" }, w.tok.other);
  assert.ok(foreignDoc.isError);
  ok("only the token's own Products and documents");
  // Bad input.
  const bad = await tool(w, { product_id: w.prd, emails: [E.guest], role: "owner", dry_run: false });
  assert.ok(bad.isError);
  ok("an unknown role is refused");
}

// Invite email status per recipient. A made-up domain is allowed for sign-in in this test store only, so sent/failed can be exercised.
{
  const w = await world();
  const { createHash } = await import("node:crypto");
  const h = createHash("sha256").update("allowed.test").digest("hex");
  const cur = JSON.parse(w.db.prepare("SELECT v FROM meta WHERE k='owner_settings'").get()?.v ?? "{}");
  w.db.prepare("INSERT INTO meta (k, v) VALUES ('owner_settings', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify({ ...cur, domains_added: [...(cur.domains_added ?? []), h] }));
  w.env.EMAIL.send = async (m) => { if (m.to.startsWith("bounces@")) throw Object.assign(new Error("nope"), { code: "E_DELIVERY_FAILED" }); w.env.mail.push(m); };

  const dry = await tool(w, { product_id: w.prd, emails: [E.guest, "new@allowed.test"], role: "reviewer" });
  assert.ok(!dry.isError, dry.text);
  assert.deepEqual(dry.data.emails.map((x) => x.status), ["skipped_test_address", "would_send"]);
  assert.equal(w.env.mail.length, 0, "a dry run sends nothing");
  ok("dry run reports per recipient what would happen (skipped_test_address, would_send) and sends nothing");

  const real = await tool(w, { product_id: w.prd, emails: [E.guest, "new@allowed.test", "bounces@allowed.test"], role: "reviewer", dry_run: false });
  assert.ok(!real.isError, real.text);
  const st = Object.fromEntries(real.data.emails.map((x) => [x.email, x]));
  assert.equal(st[E.guest].status, "skipped_test_address");
  assert.equal(st["new@allowed.test"].status, "sent");
  assert.equal(st["bounces@allowed.test"].status, "failed");
  assert.match(st["bounces@allowed.test"].reason, /could not be sent \(E_DELIVERY_FAILED\)/);
  assert.deepEqual(w.env.mail.map((m) => m.to), ["new@allowed.test"]);
  assert.equal(shares(w) > 0, true, "a failed email does not undo the share");
  ok("a real share emails new recipients and reports sent / failed (with reason) / skipped_test_address");

  const again = await tool(w, { product_id: w.prd, emails: ["new@allowed.test", "bounces@allowed.test"], role: "reviewer", dry_run: false });
  assert.ok(!again.isError, again.text);
  assert.deepEqual(again.data.emails.map((x) => x.status), ["not_sent_already_had_access", "not_sent_already_had_access"]);
  assert.equal(w.env.mail.length, 1);
  const dryAgain = await tool(w, { product_id: w.prd, emails: ["new@allowed.test"], role: "reviewer" });
  assert.equal(dryAgain.data.emails[0].status, "not_sent_already_had_access");
  ok("recipients who already had access are not emailed again (not_sent_already_had_access)");
}
origLog(passed + " passed");
