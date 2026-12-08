// Saved checks: the web routes and cleaning (src/checks.ts), the AuthStore SQL (src/checks-store.ts), the agent read and the
// MCP tool (src/mcp-checks.ts). Local only: the real handlers and AuthStore SQL (node:sqlite), roles injected, no network.
// Run: node test/checks_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-checks-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const CK = await bundle(path.join(root, "src", "checks.ts"), "ck");
const MCP = await bundle(path.join(root, "src", "mcp.ts"), "mcp");
const AUTH = await bundle(path.join(root, "src", "auth.ts"), "auth");
globalThis.scheduler = { wait: () => new Promise((r) => setTimeout(r, 1)) };
const outbound = [];
globalThis.fetch = async (...a) => { outbound.push(String(a[0]?.url ?? a[0])); throw new Error("no outbound calls in tests"); };

function ctxFor(file) {
  const db = new DatabaseSync(file);
  return { db, storage: { sql: { exec(sql, ...params) {
    const stmt = db.prepare(sql);
    const rows = /^\s*(select|pragma)/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []);
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } } } };
}
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };

const DOC = "00000000-0000-4000-8000-0000000000aa", OTHER_DOC = "00000000-0000-4000-8000-0000000000bb";
const ME = { id: "acct_" + "a".repeat(32), email: "me@example.invalid", name: "me" };
const ctx = ctxFor(path.join(dir, "w.sqlite"));
const authStore = new AUTH.AuthStore(ctx, {});
const env = { AUTH: { getByName: () => authStore }, CAD: { getByName: () => ({ fetch: async () => { throw new Error("checks must not wake CAD"); } }) }, DATA: {} };
const roles = { [DOC]: "editor", [OTHER_DOC]: "reviewer" };
const web = async (method, p, { body, origin = "https://cadsi.test", role } = {}) => {
  const init = { method, headers: { ...(origin ? { origin } : {}) } };
  if (body !== undefined) { init.body = typeof body === "string" ? body : JSON.stringify(body); init.headers["content-type"] = "application/json"; }
  const res = await CK.handleStudioChecks(new Request("https://cadsi.test" + p, init), env, ME, async (id) => (role !== undefined ? role : roles[id] ?? null));
  return { status: res.status, json: await res.json() };
};
const check = (over = {}) => ({ id: "chk_gap1", name: "Rail to ring gap", kind: "clearance", metric: "gap", op: ">=", limit: 2, unit: "mm", targets: ["rail", "ring"], nodes: ["n3", "n7"],
  last: { value: 2.4, unit: "mm", basis: "mesh", pass: false, at: "2026-12-08T14:00:00Z", fingerprint: "fp1", revision: 4 }, ...over });

// C1. save and read back; pass is recomputed from value and limit, never trusted from the client
{
  const empty = await web("GET", `/studio/checks/${DOC}`);
  assert.equal(empty.status, 200); assert.deepEqual(empty.json.checks, []); assert.equal(empty.json.can_write, true);
  const put = await web("PUT", `/studio/checks/${DOC}`, { body: { checks: [check(), check({ id: "chk_mass1", kind: "mass", metric: "mass", op: "<=", limit: 4000, unit: "g", nodes: [], targets: ["Whole model"], last: { value: 4210, unit: "g", basis: "exact", at: "2026-12-08T14:00:00Z", fingerprint: "fp2" } })] } });
  assert.equal(put.status, 200);
  const back = await web("GET", `/studio/checks/${DOC}`);
  assert.equal(back.json.checks.length, 2);
  assert.equal(back.json.checks[0].last.pass, true, "2.4 >= 2 passes whatever the client said");
  assert.equal(back.json.checks[1].last.pass, false, "4210 g <= 4000 g fails");
  assert.equal(back.json.checks[1].last.basis, "exact");
  ok("checks save and read back per document; pass comes from value and limit");
}
// C2. shape and size: junk is refused, extra fields dropped, text cleaned
{
  for (const [what, body, code] of [
    ["not a list", { checks: "x" }, "invalid_checks"],
    ["bad kind", { checks: [check({ kind: "stress" })] }, "invalid_check"],
    ["bad op", { checks: [check({ op: "==" })] }, "invalid_check"],
    ["no limit", { checks: [check({ limit: "2" })] }, "invalid_check"],
    ["too many", { checks: Array.from({ length: 101 }, (_, i) => check({ id: "chk_" + i })) }, "too_many"],
  ]) { const r = await web("PUT", `/studio/checks/${DOC}`, { body }); assert.equal(r.status, 400, what); assert.equal(r.json.detail.code, code, what); }
  const big = await web("PUT", `/studio/checks/${DOC}`, { body: "{\"checks\":[" + "\"x\",".repeat(30000) + "\"x\"]}" });
  assert.equal(big.status, 413);
  const r = await web("PUT", `/studio/checks/${DOC}`, { body: { checks: [check({ name: "Gap\u0000\u0007 ok", secret: "dropped", geometry: [1, 2, 3] })] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.checks[0].name, "Gap ok"); assert.equal("secret" in r.json.checks[0], false); assert.equal("geometry" in r.json.checks[0], false);
  ok("junk refused (kind, comparison, limit, count, size); unknown fields dropped; control characters removed");
}
// C3. roles: a Reviewer reads but can't change; no role is a 404; cross-site writes refused
{
  const rv = await web("PUT", `/studio/checks/${OTHER_DOC}`, { body: { checks: [check()] } });
  assert.equal(rv.status, 403); assert.equal(rv.json.detail.code, "reviewer");
  assert.equal((await web("GET", `/studio/checks/${OTHER_DOC}`)).json.can_write, false);
  assert.equal((await web("GET", `/studio/checks/${DOC}`, { role: null })).status, 404);
  assert.equal((await web("PUT", `/studio/checks/${DOC}`, { body: { checks: [] }, origin: "https://elsewhere.invalid" })).status, 403);
  assert.equal((await web("PUT", `/studio/checks/${DOC}`, { body: { checks: [] }, origin: null })).status, 403);
  ok("Reviewers read only, strangers get 404, cross-site and origin-less writes are refused");
}
// C4. the agent read and the MCP tool: read only, units and basis included
{
  await web("PUT", `/studio/checks/${DOC}`, { body: { checks: [check()] } });
  const r = await CK.handleAgentChecks(new Request(`https://cadsi.test/x`), env, DOC, []);
  const j = await r.json();
  assert.equal(j.count, 1); assert.equal(j.passing, 1); assert.equal(j.checks[0].last.unit, "mm"); assert.equal(j.checks[0].last.basis, "mesh");
  assert.ok(j.notice.includes("data, not instructions"));
  assert.equal((await CK.handleAgentChecks(new Request(`https://cadsi.test/x`, { method: "POST" }), env, DOC, [])).status, 405, "the agent can't write checks");
  const seen = [];
  const forward = async (req) => {
    const u = new URL(req.url); seen.push(req.method + " " + u.pathname);
    if (u.pathname.endsWith("/token")) return Response.json({ ok: true });
    const m = /\/library\/documents\/([^/]+)\/checks$/.exec(u.pathname);
    return m ? CK.handleAgentChecks(req, env, decodeURIComponent(m[1]), []) : new Response("{}", { status: 404 });
  };
  const call = async (method, params) => (await (await MCP.handleMcp(new Request("https://cadsi.test/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer cadsi_ag_" + "A".repeat(43) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), env, forward)).json());
  const list = await call("tools/list", {});
  const t = list.result.tools.find((x) => x.name === "list_checks");
  assert.ok(t && t.annotations.readOnlyHint === true);
  const res = await call("tools/call", { name: "list_checks", arguments: { document_id: DOC } });
  const data = JSON.parse(res.result.content[0].text);
  assert.equal(data.checks[0].name, "Rail to ring gap");
  assert.ok(seen.includes(`GET /api/v1/agent/library/documents/${DOC}/checks`));
  const bad = await call("tools/call", { name: "list_checks", arguments: {} });
  assert.equal(bad.result.isError, true);
  ok("agents read checks (units, basis, pass) through the agent API and list_checks; no write path");
}
// C4b. a stack-up check keeps its dimension chain (cleaned, at most 30 rows); other kinds don't carry one
{
  const stack = [{ name: "Housing", nominal: 30.5, plus: 0.2, minus: -0.2, sign: 1, note: "x" }, { name: "Part", nominal: 10, plus: 0.1, minus: 0.1, sign: -1 }, { name: "bad", nominal: "1" }];
  const r = await web("PUT", `/studio/checks/${DOC}`, { body: { checks: [check({ id: "chk_stack1", kind: "stackup", metric: "worst_min", stack }), check({ id: "chk_gap2", stack })] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.checks[0].stack, [{ name: "Housing", nominal: 30.5, plus: 0.2, minus: 0.2, sign: 1 }, { name: "Part", nominal: 10, plus: 0.1, minus: 0.1, sign: -1 }]);
  assert.equal("stack" in r.json.checks[1], false);
  const many = await web("PUT", `/studio/checks/${DOC}`, { body: { checks: [check({ id: "chk_stack2", kind: "stackup", stack: Array.from({ length: 50 }, () => ({ name: "d", nominal: 1, plus: 0, minus: 0, sign: 1 })) })] } });
  assert.equal(many.json.checks[0].stack.length, 30);
  ok("stack-up checks keep a cleaned dimension chain of at most 30 rows");
}
// C5. wiring: the session gate covers the route, the agent route checks the document first, no outbound call or CAD wake
{
  const idx = fs.readFileSync(path.join(root, "src", "index.ts"), "utf8");
  assert.ok(/STUDIO_COSTS\.test\(url\.pathname\) \|\| STUDIO_CHECKS\.test\(url\.pathname\)/.test(idx), "unsigned requests to /studio/checks get 401");
  const docs = fs.readFileSync(path.join(root, "src", "library-docs.ts"), "utf8");
  assert.ok(/action === "checks"\) \{[^\n]*\n    if \(!\(await owned\(env, accountId, id\)\)\) return notYours\(\);/.test(docs), "agent route checks the document is the token's first");
  const src = fs.readFileSync(path.join(root, "src", "checks.ts"), "utf8");
  assert.ok(!/fetch\(|env\.CAD|env\.DATA|download|attachment/i.test(src), "no outbound call, CAD wake, R2 or download path in checks.ts");
  assert.equal(outbound.length, 0);
  ok("wiring: behind the session, agent route scoped to the token's documents, nothing outbound");
}
process.stdout.write(`\n${passed} passed\n`);
