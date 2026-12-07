// Hosted /agent-tokens page (src/auth.ts agentTokensPage): the chrome matches the rest of the app, form and token
// semantics are unchanged, the secret is shown once, and status / Grok test-run controls are labelled without red vs green.
// Local only: the real AuthStore SQL (node:sqlite) and handleAuth. No network, no live token.
// Run: node test/agent_tokens_page_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-agt-page-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const out = path.join(dir, "auth.mjs");
await build({ entryPoints: [path.join(root, "src", "auth.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
const AUTH = await import(out);
globalThis.scheduler = { wait: () => new Promise((r) => setTimeout(r, 1)) };

function ctxFor(file) {
  const db = new DatabaseSync(file);
  return { db, storage: { sql: { exec(sql, ...params) {
    const stmt = db.prepare(sql);
    const returnsRows = /^\s*(select|pragma)/i.test(sql);
    const rows = returnsRows ? stmt.all(...params) : (stmt.run(...params), []);
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } } } };
}

let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };
const logged = [];
for (const k of ["log", "info", "warn", "error", "debug"]) {
  const orig = console[k];
  console[k] = (...a) => { logged.push(a.map(String).join(" ")); if (k === "log" && String(a[0]).startsWith("ok -")) orig(...a); };
}

const PERSON = { id: "acct_" + "a".repeat(32), email: "owner@example.invalid", name: "owner" };
const OTHER = { id: "acct_" + "b".repeat(32), email: "other@example.invalid", name: "other" };
const ctxStub = { waitUntil() {} };

function world() {
  const ctx = ctxFor(path.join(dir, `w${Math.random().toString(36).slice(2)}.sqlite`));
  const store = new AUTH.AuthStore(ctx, {});
  const env = { AUTH: { getByName: () => store } };
  const go = async (method, path, { person = PERSON, body, origin = "https://cadsi.test", headers = {} } = {}) => {
    const init = { method, headers: { ...(origin ? { origin } : {}), ...headers } };
    if (body !== undefined) { init.body = body; init.headers["content-type"] = headers["content-type"] ?? "application/x-www-form-urlencoded"; }
    const res = await AUTH.handleAuth(new Request("https://cadsi.test" + path, init), env, ctxStub, person);
    assert.ok(res, "handleAuth should handle " + path);
    const text = await res.text();
    return { status: res.status, text, headers: res.headers, store };
  };
  return { store, env, go };
}

const form = (fields) => new URLSearchParams(fields).toString();

// ---- unsigned and chrome ----
{
  const { go } = world();
  const unsigned = await go("GET", "/agent-tokens", { person: null, origin: null });
  assert.equal(unsigned.status, 401);
  assert.match(unsigned.text, /Sign in to CAD SI at the main page first/);
  assert.match(unsigned.text, /class="topbar"/);
  assert.match(unsigned.text, /id="wordmark">CAD SI</);
  assert.match(unsigned.text, /class="page-name">Agent tokens</);
  assert.match(unsigned.text, /href="\/"/);
  assert.match(unsigned.text, /--topbar-h:40px/);
  assert.match(unsigned.text, /--font-sans:'Inter Variable'/);
  assert.match(unsigned.text, /prefers-color-scheme:light/);
  assert.ok(!/id="agent-tokens-form"/.test(unsigned.text), "the create form stays off until the person is signed in");
  assert.equal(unsigned.headers.get("content-security-policy")?.includes("img-src 'self'"), true);
  assert.equal(unsigned.headers.get("cache-control"), "no-store");
  assert.ok(!unsigned.text.includes("<script"), "no script on the signed-out page");
  ok("unsigned: 401, same toolbar and typography, form withheld, no script");
}

{
  const { go } = world();
  const page = await go("GET", "/agent-tokens");
  assert.equal(page.status, 200);
  const html = page.text;
  assert.match(html, /id="agent-tokens-page"/);
  assert.match(html, /class="topbar"/);
  assert.match(html, /class="card"/);
  assert.match(html, /id="agent-tokens-create-card"/);
  assert.match(html, /id="agent-tokens-list-card"/);
  assert.match(html, /class="btn primary"/);
  assert.match(html, /No agent tokens yet/);
  assert.match(html, /placeholder="Label, e.g. Agent01"/);
  assert.match(html, /name="days"[^>]*value="90"/);
  assert.match(html, /name="cost_scope" value="costs:read"/);
  assert.match(html, /name="cost_scope" value="costs:write"/);
  assert.match(html, /name="test_scope" value="assistant:test"/);
  assert.match(html, /Grok test runs \(assistant:test, zz-harness- documents only\)/);
  assert.match(html, /<th>Label<\/th><th>Access<\/th><th>Created<\/th><th>Last used<\/th><th>Expires<\/th><th>Status<\/th>/);
  assert.match(html, /--r-lg:8px/);
  assert.match(html, /height:var\(--topbar-h\)/);
  // Colorblind-safe: status badges are labelled and never red against green.
  assert.match(html, /\.badge\[data-kind="active"\]\{color:var\(--azure\)/);
  assert.match(html, /\.badge\[data-kind="test-on"\]\{color:var\(--iris\)/);
  assert.match(html, /\.badge\[data-kind="test-off"\]\{color:var\(--amber\)/);
  const css = html.slice(html.indexOf("<style"), html.indexOf("</style>"));
  assert.ok(!/--danger|--success|#ff0000|#00ff00|\bred\b|\bgreen\b/i.test(css), "page CSS has no red/green status pairing");
  ok("signed-in empty page: cards, form fields and colour-safe badges match the app chrome");
}

// ---- create, one-time secret, copy control, logs ----
{
  const { go } = world();
  const made = await go("POST", "/agent-tokens", { body: form({ action: "create", label: "Form agent A", days: "30" }) });
  assert.equal(made.status, 200);
  const secret = (made.text.match(/cadsi_ag_[A-Za-z0-9_-]+/) || [])[0] || "";
  assert.equal(secret.length, 52);
  assert.equal(made.text.split(secret).length - 1, 1, "the secret appears once");
  assert.match(made.text, /id="copy-token"/);
  assert.match(made.text, /id="agent-token-secret"/);
  assert.match(made.text, /href="#agent-token-secret"/);
  assert.match(made.text, /src="\/agent-tokens-copy.js"/);
  assert.ok(!made.text.includes("agent-tokens-copy.js?"));
  assert.match(made.text, /Form agent A/);
  assert.match(made.text, /data-kind="active">Active</);
  assert.match(made.text, /data-kind="test-off">Grok test runs: Off</);
  assert.match(made.text, /Allow Grok test runs/);
  assert.match(made.text, /libraries:write/);
  const reload = await go("GET", "/agent-tokens");
  assert.ok(!reload.text.includes(secret), "reload does not show the secret");
  assert.ok(!reload.text.includes('id="copy-token"'));
  assert.ok(!reload.text.includes("<script"));
  assert.match(reload.text, /Form agent A/);
  const js = await go("GET", "/agent-tokens-copy.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type") || "", /javascript/);
  assert.match(js.text, /agent-token-secret/);
  assert.ok(!js.text.includes("cadsi_ag_"), "copy script carries no secret");
  const unsignedJs = await go("GET", "/agent-tokens-copy.js", { person: null });
  assert.equal(unsignedJs.status, 401);
  assert.ok(!logged.some((l) => l.includes("cadsi_ag_")), "no token value in logs");
  ok("create: secret once with copy control, gone on reload, never logged; copy script stays behind the session");
}

// ---- scopes, test-runs toggle, revoke, isolation, cross-site ----
{
  const { go, store } = world();
  const withScopes = await go("POST", "/agent-tokens", { body: form({ action: "create", label: "Scoped agent", days: "7", cost_scope: "costs:read" }) + "&cost_scope=costs:write&test_scope=assistant%3Atest" });
  assert.equal(withScopes.status, 200);
  const secret = (withScopes.text.match(/cadsi_ag_[A-Za-z0-9_-]+/) || [])[0];
  assert.ok(secret);
  assert.match(withScopes.text, /costs:read/);
  assert.match(withScopes.text, /costs:write/);
  assert.match(withScopes.text, /assistant:test/);
  assert.match(withScopes.text, /data-kind="test-on">Grok test runs: On</);
  assert.match(withScopes.text, /Turn off Grok test runs/);
  const listed = async () => (await store.listAgentTokens(PERSON.id)).find((t) => t.label === "Scoped agent");
  const before = await listed();
  assert.ok(before && before.scope.split(" ").includes("assistant:test") && before.scope.split(" ").includes("costs:read"));
  const off = await go("POST", "/agent-tokens", { body: form({ action: "test_scope", id: before.id, on: "0" }) });
  assert.equal(off.status, 200);
  assert.match(off.text, /Grok test runs are off for that token/);
  assert.match(off.text, /data-kind="test-off">Grok test runs: Off</);
  assert.match(off.text, /Allow Grok test runs/);
  assert.ok(!off.text.includes(secret), "toggling test runs does not show the secret again");
  const after = await listed();
  assert.ok(after && !after.scope.split(" ").includes("assistant:test"), "scope bit cleared; the same token is not reissued");
  assert.ok(after.scope.split(" ").includes("costs:read") && after.scope.split(" ").includes("libraries:write"));
  const id = after.id;

  const evil = await go("POST", "/agent-tokens", { body: form({ action: "create", label: "Evil", days: "1" }), origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  assert.match(evil.text, /Cross-site request refused/);

  const other = await go("GET", "/agent-tokens", { person: OTHER });
  assert.ok(!other.text.includes("Scoped agent") && !other.text.includes(secret), "another account does not see this token or its secret");

  const revoked = await go("POST", "/agent-tokens", { body: form({ action: "revoke", id }) });
  assert.equal(revoked.status, 200);
  assert.match(revoked.text, /Revoked\./);
  assert.match(revoked.text, /Scoped agent/);
  assert.match(revoked.text, /data-kind="revoked">Revoked</);
  assert.ok(!revoked.text.includes("Allow Grok test runs") || !revoked.text.includes(`value="${id}"`));
  const gone = await listed();
  assert.ok(gone && gone.revoked_at && !gone.active);
  ok("scopes and Grok test-runs toggle keep their meaning; revoke and cross-site stay as they were");
}

process.stdout.write(`\n${passed} passed\n`);
