// Workspace owner settings (src/owner-settings.ts, src/owner-routes.ts and their AuthStore SQL): non-owners get 403, bounds are
// enforced, and the session length applies to new sessions only. Local only: the real handlers and AuthStore SQL (node:sqlite),
// placeholder addresses, no token, no network.
// Run: node test/owner_settings_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-owner-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const OS = await bundle(path.join(root, "src", "owner-settings.ts"), "os");
const AUTH = await bundle(path.join(root, "src", "auth.ts"), "auth");
const OR = await bundle(path.join(root, "src", "owner-routes.ts"), "or");
globalThis.fetch = async () => { throw new Error("no outbound calls in tests"); };
const logged = [];
const origLog = console.log;
console.log = (...a) => { const line = a.map(String).join(" "); if (line.startsWith("ok -")) origLog(line); else logged.push(line); };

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
const sha = (t) => createHash("sha256").update(t).digest("hex");

const OWNER = "acct_" + "a".repeat(32), USER = "acct_" + "b".repeat(32);
const people = { [OWNER]: { id: OWNER, email: "owner@example.invalid", name: "owner" }, [USER]: { id: USER, email: "user@example.invalid", name: "user" } };
function world() {
  const ctx = ctxFor(path.join(dir, `w${Math.random().toString(36).slice(2)}.sqlite`));
  const s = new AUTH.AuthStore(ctx, {});
  ctx.db.prepare("INSERT INTO meta (k, v) VALUES ('workspace_owner', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(OWNER);
  const store = new Proxy(s, { get(t, p) { const v = t[p]; return typeof v === "function" ? v.bind(t) : v; } });
  const env = { AUTH: { getByName: () => store } };
  const call = async (who, method, p, body, { origin = "https://cadsi.test" } = {}) => {
    const init = { method, headers: { ...(origin ? { origin } : {}) } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers["content-type"] = "application/json"; }
    const res = await OS.handleOwnerSettings(new Request("https://cadsi.test" + p, init), env, people[who]);
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* none */ }
    return { status: res.status, json };
  };
  return { ctx, s, env, call };
}

// ---- O1. owner-only on the server: every route answers 403 owner_only to anyone else ----
{
  const w = world();
  for (const [m, p, b] of [["GET", "/studio/owner/settings"], ["PUT", "/studio/owner/settings", { session_hours: 2 }], ["POST", "/studio/owner/domains", { hash: sha("example.invalid") }],
    ["DELETE", "/studio/owner/domains/" + "0".repeat(64)], ["POST", "/studio/owner/sign-out", { scope: "everyone", confirm: OS.SIGN_OUT_EVERYONE }]]) {
    const r = await w.call(USER, m, p, b);
    assert.equal(r.status, 403, `${m} ${p}`); assert.equal(r.json.detail.code, "owner_only");
  }
  assert.equal(OS.normalizeOwnerSettings(JSON.parse(w.ctx.db.prepare("SELECT v FROM meta WHERE k='owner_settings'").get()?.v ?? "null")).session_hours, 168, "nothing changed");
  const mine = await w.call(OWNER, "GET", "/studio/owner/settings");
  assert.equal(mine.status, 200); assert.equal(mine.json.settings.session_hours, 168);
  assert.equal(mine.json.exports.off, true);
  const cross = await w.call(OWNER, "PUT", "/studio/owner/settings", { session_hours: 2 }, { origin: "https://elsewhere.test" });
  assert.equal(cross.status, 403, "changes are same-origin only");
  ok("owner settings routes: 403 owner_only for anyone but the workspace owner, cross-site changes refused");
}

// ---- O2. bounds and validation ----
{
  const w = world();
  for (const [body, code] of [[{ session_hours: 0 }, "out_of_bounds"], [{ session_hours: 721 }, "out_of_bounds"], [{ session_hours: 1.5 }, "out_of_bounds"], [{ session_hours: "24" }, "out_of_bounds"],
    [{ agent_token_max_days: 366 }, "out_of_bounds"], [{ mcp_access_minutes: 4 }, "out_of_bounds"], [{ mcp_refresh_days: 91 }, "out_of_bounds"],
    [{ agent_requests_per_hour: 59 }, "out_of_bounds"], [{ agent_mints_per_hour: 101 }, "out_of_bounds"], [{ agent_token_default_days: 200, agent_token_max_days: 100 }, "out_of_bounds"],
    [{ nope: 1 }, "unknown_setting"]]) {
    const r = await w.call(OWNER, "PUT", "/studio/owner/settings", body);
    assert.equal(r.status, 400, JSON.stringify(body)); assert.equal(r.json.detail.code, code, JSON.stringify(body));
  }
  const off = await w.call(OWNER, "PUT", "/studio/owner/settings", { exports_off: false });
  assert.equal(off.status, 409); assert.equal(off.json.detail.code, "exports_locked");
  const good = await w.call(OWNER, "PUT", "/studio/owner/settings", { session_hours: 1, agent_token_default_days: 30, agent_token_max_days: 120, mcp_access_minutes: 15, mcp_refresh_days: 7, agent_requests_per_hour: 600, agent_mints_per_hour: 5 });
  assert.equal(good.status, 200);
  assert.deepEqual([good.json.settings.session_hours, good.json.settings.agent_token_default_days, good.json.settings.agent_token_max_days, good.json.settings.mcp_access_minutes, good.json.settings.mcp_refresh_days], [1, 30, 120, 15, 7]);
  assert.equal(good.json.settings.exports_off, true);
  // Stored garbage reads back as defaults, never out of bounds.
  w.ctx.db.prepare("UPDATE meta SET v = ? WHERE k = 'owner_settings'").run(JSON.stringify({ session_hours: 99999, agent_token_max_days: -4, domains_added: ["nothex", sha("a.invalid")] }));
  const back = await w.call(OWNER, "GET", "/studio/owner/settings");
  assert.equal(back.json.settings.session_hours, 168); assert.equal(back.json.settings.agent_token_max_days, 365);
  assert.deepEqual(back.json.settings.domains_added, [sha("a.invalid")]);
  ok("bounds: whole numbers in range only, unknown fields refused, default never over max, exports stay off, stored values re-checked");
}

// ---- O3. the session length applies to new sessions; existing ones keep their expiry ----
{
  const w = world();
  const email = "user@example.invalid";
  const code1 = await w.s.newCode(email);
  const t0 = Date.now();
  const first = await w.s.verifyCode(email, code1);
  assert.equal(first.session_s, 168 * 3600, "7 days by default");
  const row1 = w.ctx.db.prepare("SELECT expires_at FROM tokens WHERE kind='web' ORDER BY expires_at").all();
  assert.ok(Math.abs(row1[0].expires_at - (t0 + 168 * 3600e3)) < 5000);
  await w.call(OWNER, "PUT", "/studio/owner/settings", { session_hours: 2 });
  const code2 = await w.s.newCode(email);
  const t1 = Date.now();
  const second = await w.s.verifyCode(email, code2);
  assert.equal(second.session_s, 2 * 3600, "new sessions get the new length (the cookie's Max-Age too)");
  const rows = w.ctx.db.prepare("SELECT expires_at FROM tokens WHERE kind='web' ORDER BY expires_at").all();
  assert.equal(rows.length, 2);
  assert.ok(Math.abs(rows[0].expires_at - (t1 + 2 * 3600e3)) < 5000, "the new one: 2 hours");
  assert.ok(Math.abs(rows[1].expires_at - (t0 + 168 * 3600e3)) < 5000, "the old one keeps its 7 days");
  ok("session timeout: new sessions use the owner's length, existing sessions keep their expiry");

  // Sign out: "me" ends only the owner's; "everyone" needs the typed confirmation.
  const c3 = await w.s.newCode("owner@example.invalid");
  const ownerIn = await w.s.verifyCode("owner@example.invalid", c3);
  // Make the account that just signed in the workspace owner (the earlier rows use a placeholder owner id).
  w.ctx.db.prepare("UPDATE meta SET v = ? WHERE k = 'workspace_owner'").run(ownerIn.person.id);
  people.realOwner = ownerIn.person;
  const me = await w.call("realOwner", "POST", "/studio/owner/sign-out", { scope: "me" });
  assert.equal(me.json.ended, 1);
  assert.equal(w.ctx.db.prepare("SELECT COUNT(*) AS n FROM tokens WHERE kind='web'").get().n, 2);
  const noConfirm = await w.call("realOwner", "POST", "/studio/owner/sign-out", { scope: "everyone" });
  assert.equal(noConfirm.status, 400); assert.equal(noConfirm.json.detail.code, "confirm_required");
  const all = await w.call("realOwner", "POST", "/studio/owner/sign-out", { scope: "everyone", confirm: OS.SIGN_OUT_EVERYONE });
  assert.equal(all.json.ended, 2);
  assert.equal(w.ctx.db.prepare("SELECT COUNT(*) AS n FROM tokens WHERE kind='web'").get().n, 0);
  ok("sign out everywhere: own sessions, or everyone's with the typed confirmation");
}

// ---- O4. token lifetimes and rate limits follow the settings ----
{
  const w = world();
  await w.call(OWNER, "PUT", "/studio/owner/settings", { mcp_access_minutes: 10, mcp_refresh_days: 3, agent_mints_per_hour: 1 });
  const before = Date.now();
  const t = await w.s.mcpTokens("grt_" + "x".repeat(16), "mcp_client", "libraries:write", OWNER);
  assert.equal(t.expires_in, 600);
  const rows = Object.fromEntries(w.ctx.db.prepare("SELECT kind, expires_at FROM tokens WHERE family = ?").all("grt_" + "x".repeat(16)).map((r) => [r.kind, r.expires_at]));
  assert.ok(Math.abs(rows.mcp_access - (before + 600e3)) < 5000); assert.ok(Math.abs(rows.mcp_refresh - (before + 3 * 86400e3)) < 5000);
  const m1 = await w.s.mintAgentToken(OWNER, "one", 30);
  assert.ok(!("error" in m1));
  const m2 = await w.s.mintAgentToken(OWNER, "two", 30);
  assert.equal(m2.error, "rate_limited", "the owner's mint limit (1 an hour) applies");
  ok("MCP lifetimes and the agent mint limit follow the owner's settings");
}

// ---- O5. allowed domains: hashes only, add and remove, never the owner's own or the last one ----
{
  const w = world();
  const view = (await w.call(OWNER, "GET", "/studio/owner/settings")).json;
  // The built-in list comes from the Worker secret in this copy; for the test, allow one made-up domain the same way.
  if (!view.domains.builtin.length && typeof AUTH.allowDomainHashForTests === "function") AUTH.allowDomainHashForTests(sha("allowed.invalid"));
  const builtin = (await w.call(OWNER, "GET", "/studio/owner/settings")).json.domains.builtin;
  assert.ok(builtin.length >= 1 && builtin.every((h) => /^[0-9a-f]{64}$/.test(h)));
  const newHash = sha("partner.invalid");
  assert.equal(await AUTH.domainAllowed("someone@partner.invalid", w.env), false);
  const add = await w.call(OWNER, "POST", "/studio/owner/domains", { hash: newHash });
  assert.equal(add.status, 200); assert.ok(add.json.domains.effective.includes(newHash));
  assert.equal(await AUTH.domainAllowed("someone@partner.invalid", w.env), true, "an added hash lets that domain sign in");
  assert.equal((await w.call(OWNER, "POST", "/studio/owner/domains", { hash: "partner.invalid" })).json.detail.code, "invalid_hash", "a plain name is refused");
  const own = await w.call(OWNER, "DELETE", "/studio/owner/domains/" + sha("example.invalid"));
  assert.equal(own.status, 404, "the test owner's domain isn't on the list to begin with");
  const del = await w.call(OWNER, "DELETE", "/studio/owner/domains/" + newHash);
  assert.equal(del.status, 200);
  assert.equal(await AUTH.domainAllowed("someone@partner.invalid", w.env), false);
  // The owner's own domain can't be removed.
  await w.call(OWNER, "POST", "/studio/owner/domains", { hash: sha("example.invalid") });
  const self = await w.call(OWNER, "DELETE", "/studio/owner/domains/" + sha("example.invalid"));
  assert.equal(self.status, 409); assert.equal(self.json.detail.code, "own_domain");
  const stored = w.ctx.db.prepare("SELECT v FROM meta WHERE k='owner_settings'").get().v;
  assert.ok(!stored.includes("partner") && !stored.includes("example.invalid"), "no domain name is stored");
  assert.ok(!logged.some((l) => l.includes("partner") || l.includes("example.invalid")), "no domain name is logged");
  ok("allowed domains: only SHA-256 hashes stored, add/remove work, own domain protected, names never stored or logged");
}

// ---- O6. moved CAD settings: changing them is owner-only; reading stays open ----
{
  assert.equal(OR.ownerOnlyCadRoute("PUT", "/v1/settings/cloud-storage", null), true);
  assert.equal(OR.ownerOnlyCadRoute("DELETE", "/v1/settings/cloud-storage", null), true);
  assert.equal(OR.ownerOnlyCadRoute("GET", "/v1/settings/cloud-storage", null), false);
  assert.equal(OR.ownerOnlyCadRoute("PUT", "/v1/assistant/settings/agent", "{}"), true);
  assert.equal(OR.ownerOnlyCadRoute("PUT", "/v1/settings", JSON.stringify({ "classification.default": "internal" })), true);
  assert.equal(OR.ownerOnlyCadRoute("PUT", "/v1/settings", JSON.stringify({ "display.grid": true })), false, "personal settings stay open");
  assert.equal(OR.ownerOnlyCadRoute("GET", "/v1/settings", null), false);
  const index = fs.readFileSync(path.join(root, "src", "index.ts"), "utf8");
  assert.match(index, /ownerOnlyCadRoute\([\s\S]{0,200}\)\s*&& \(await store\(env\)\.workspaceOwnerId\(\)\) !== person\.id\)/);
  assert.match(index, /status: 403/);
  ok("moved workspace settings: the Worker refuses changes from anyone but the owner (403), reads stay open");
}

console.log = origLog;
console.log(`\n${passed} passed`);
