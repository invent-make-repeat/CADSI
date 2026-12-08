// Private costs, stage 1: every leak path in the review, against the real handlers and the real AuthStore SQL (node:sqlite),
// with a fake CAD server held in memory that records every request. Nothing here touches production, a token or the network.
// Run: node test/private_costs_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-costs-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const entry = path.join(dir, "entry.ts");
fs.writeFileSync(entry, ["auth", "private-costs", "confidential", "doc-class", "mcp", "shares"].map((m, i) => `export * as M${i} from ${JSON.stringify(path.join(root, "src", m + ".ts"))};`).join("\n"));
await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: path.join(dir, "b.mjs"), logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
const B = await import(path.join(dir, "b.mjs"));
const [AUTH, PC, CONF, DC, MCP, SH] = [B.M0, B.M1, B.M2, B.M3, B.M4, B.M5];

const logs = [];
const realLog = console.log;
console.log = (...a) => { logs.push(a.join(" ")); };
let passed = 0;
const ok = (name) => { passed++; realLog("ok -", name); };

function ctxFor(file) {
  const db = new DatabaseSync(file);
  return { storage: { sql: { exec(sql, ...params) {
    const stmt = db.prepare(sql);
    const rows = /^\s*(select|pragma)/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []);
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } } } };
}
AUTH.allowDomainHashForTests(crypto.createHash("sha256").update("example.invalid").digest("hex"));
const E = { owner: "owner@example.invalid", editor: "editor@example.invalid", reviewer: "reviewer@example.invalid", outsider: "outsider@example.invalid" };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const D = { part: id(1), design: id(2), copy: id(3), other: id(4) };
const AMOUNT = 4321.987;   // a distinctive amount: it must never show up anywhere but the cost replies

async function world() {
  const authStore = new AUTH.AuthStore(ctxFor(path.join(dir, `w${Math.random().toString(36).slice(2)}.sqlite`)), {});
  const P = {};
  P.owner = await authStore.ensureAccount(E.owner);
  await authStore.workspaceOwnerId();
  for (const k of ["editor", "reviewer", "outsider"]) P[k] = await authStore.ensureAccount(E[k]);
  await authStore.setCadOwner("f", "lib", P.owner.id);
  await authStore.folderShareReplace("lib", P.owner.id, false, [{ email: E.editor, role: "editor" }, { email: E.reviewer, role: "reviewer" }]);
  const cad = { hits: [], classes: { [D.part]: "confidential", [D.design]: "internal", [D.copy]: "confidential", [D.other]: "confidential" }, trash: new Set() };
  const docs = [
    { id: D.part, name: "Rail", kind: "part", revision: 3, folder_id: "lib" },
    { id: D.design, name: "Pod", kind: "design", revision: 5, folder_id: "lib" },
    { id: D.copy, name: "Rail copy", kind: "part", revision: 1, folder_id: "lib" },
    { id: D.other, name: "Elsewhere", kind: "part", revision: 1, folder_id: "solo" },
  ];
  const r = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const env = {
    AUTH: { getByName: () => new Proxy(authStore, { get: (t, p) => (typeof t[p] === "function" ? t[p].bind(t) : t[p]) }) },
    mail: [],
    EMAIL: { send: async (m) => { env.mail.push(m); } },
    CAD: { getByName: () => ({ async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? null : await request.text();
      cad.hits.push({ m: request.method, p: url.pathname + url.search, body });
      if (url.pathname === "/v1/folders") return r({ folders: [{ id: "lib", name: "NGP library", parent_id: null, library: true }, { id: "solo", name: "Solo", parent_id: null, library: false }] });
      if (url.pathname === "/v1/documents") return r({ documents: docs.filter((d) => !cad.trash.has(d.id)) });
      if (url.pathname === "/v1/trash") return r({ documents: docs.filter((d) => cad.trash.has(d.id)) });
      let m = /^\/v1\/documents\/([^/]+)\/classification$/.exec(url.pathname);
      if (m) {
        if (request.method === "PUT") cad.classes[m[1]] = JSON.parse(body).classification;
        return r({ classification: cad.classes[m[1]], pending: false, legacy: false });
      }
      m = /^\/v1\/documents\/([^/]+)\/material$/.exec(url.pathname);
      if (m) {
        const d = docs.find((x) => x.id === m[1]);
        if (!d) return r({ detail: "nope" }, 404);
        return r(d.kind === "part" ? { document_id: d.id, kind: "part", revision: d.revision, components: {}, linked_instances: [] }
          : { document_id: d.id, kind: "design", revision: d.revision, components: { f001: {}, f002: {} }, linked_instances: [{ instance: "rail", link: "Rail", document_id: D.part }] });
      }
      return r({ detail: "unexpected" }, 500);
    } }) },
  };
  return { env, P, cad, authStore };
}

const call = (w, who, method, rest, body, headers = {}) => {
  const url = "https://cadsi.studio/studio/costs/" + rest;
  const h = { origin: "https://cadsi.studio", ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  return PC.handleStudioCosts(new Request(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), w.env, w.P[who]).then(async (res) => ({ status: res.status, json: await res.json(), text: "" }));
};
const EDIT = { "x-cadsi-mode": "edit" };
const agent = (w, who, scope, method, docId, action, rest = [], body) => PC.handleAgentCosts(
  new Request("https://cadsi.studio/api/v1/agent/library/documents/" + docId + "/" + [action, ...rest].join("/"), { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
  w.env, w.P[who].id, scope, docId, action, rest).then(async (res) => ({ status: res.status, json: await res.json() }));
const S0 = "libraries:write", SR = "libraries:write costs:read", SRW = "libraries:write costs:read costs:write";
const codeFrom = (m) => /code is (\d{6})/.exec(m.text)[1];
async function setOwner(w, who = "owner", email = E.owner) {
  let r = await call(w, who, "POST", D.part + "/owner/code", { action: "set", email }, EDIT);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await call(w, who, "POST", D.part + "/owner/confirm", { action: "set", email, code: codeFrom(w.env.mail.at(-1)) }, EDIT);
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
async function chooseCurrency(w, who = "owner", currency = "USD") {
  const r = await call(w, who, "PUT", D.part + "/currency", { currency }, EDIT);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.currency, currency);
  assert.equal(r.json.currency_chosen, true);
}
const QUOTE = { amount: AMOUNT, source_type: "quote", as_of_date: "2026-12-01" };

// ---- 1. Nobody has cost access until the Confidential Owner is named ----
{
  const w = await world();
  for (const who of ["owner", "editor", "reviewer"]) {
    const r = await call(w, who, "GET", D.part);
    assert.equal(r.status, 403, who); assert.equal(r.json.detail.code, "cost_private");
  }
  assert.equal((await call(w, "owner", "PUT", D.part, QUOTE, EDIT)).json.detail.code, "cost_private", "the library owner can't write before naming one");
  assert.equal((await agent(w, "owner", SRW, "GET", D.part, "costs")).json.detail.code, "cost_private", "get_cost refused before it is set");
  assert.equal((await call(w, "outsider", "GET", D.part)).status, 404, "no role: the same 404 as a missing document");
  let a = await call(w, "owner", "GET", D.part + "/access");
  assert.equal(a.json.can_set_confidential_owner, true); assert.equal(a.json.confidential_owner_set, false); assert.equal(a.json.library.name, "NGP library");
  a = await call(w, "editor", "GET", D.part + "/access");
  assert.equal(a.json.can_read, false); assert.equal(a.json.library, undefined, "an Editor without access learns nothing about the library's owner");
  ok("before the Confidential Owner is set: every role, the library owner and agents are refused (cost_private); no role is a 404");
}

// ---- 2. First set: library owner, signed-in session, emailed code ----
{
  const w = await world();
  assert.equal((await call(w, "editor", "POST", D.part + "/owner/code", { action: "set", email: E.editor }, EDIT)).status, 403, "an Editor can't name one");
  assert.equal((await call(w, "owner", "POST", D.part + "/owner/code", { action: "set", email: E.owner })).json.detail.code, "review_mode", "no edit header (Review mode) is refused");
  assert.equal((await call(w, "owner", "POST", D.part + "/owner/code", { action: "set", email: E.owner }, { ...EDIT, origin: "https://evil.invalid" })).json.detail.code, "cross_site");
  let r = await call(w, "owner", "POST", D.part + "/owner/code", { action: "set", email: E.owner }, EDIT);
  assert.equal(r.status, 200); assert.equal(w.env.mail.at(-1).to, E.owner, "the code goes to the signed-in person");
  const code = codeFrom(w.env.mail.at(-1));
  r = await call(w, "owner", "POST", D.part + "/owner/confirm", { action: "set", email: E.owner, code: code === "000000" ? "111111" : "000000" }, EDIT);
  assert.equal(r.json.detail.code, "invalid_code");
  r = await call(w, "owner", "POST", D.part + "/owner/confirm", { action: "set", email: E.editor, code }, EDIT);
  assert.equal(r.json.detail.code, "invalid_code", "a code is bound to the person it names");
  r = await call(w, "owner", "POST", D.part + "/owner/confirm", { action: "set", email: E.owner, code }, EDIT);
  assert.equal(r.status, 200); assert.equal(r.json.confidential_owner, E.owner);
  assert.equal((await call(w, "owner", "POST", D.part + "/owner/confirm", { action: "set", email: E.owner, code }, EDIT)).status, 403, "a code works once, and a second first set is refused");
  const audit = await call(w, "owner", "GET", D.part + "/audit");
  assert.equal(audit.json.entries[0].action, "confidential_owner_set");
  // The document in a plain folder is a different library (the owner's workspace): still nobody there.
  assert.equal((await call(w, "owner", "GET", D.other)).json.detail.code, "cost_private", "another library is not covered");
  assert.ok(!logs.some((l) => l.includes(code)), "the code is never logged");
  ok("first set: only the library owner, only in Edit, same-origin, with a one-time emailed code bound to the named person; audited; per library");
}

// ---- 2b. First currency pick (Confidential Owner only, before any costs) ----
{
  const w = await world();
  await setOwner(w);
  let unseen = await call(w, "owner", "GET", D.part);
  assert.equal(unseen.json.currency, null, "get_cost returns currency: null until it is chosen");
  assert.equal(unseen.json.currency_chosen, false);
  assert.equal((await call(w, "owner", "GET", D.part + "/access")).json.currency, null);
  assert.equal((await call(w, "owner", "PUT", D.part, QUOTE, EDIT)).json.detail.code, "currency_not_chosen", "amounts are refused until the owner chooses a currency");
  assert.equal((await agent(w, "owner", SRW, "POST", D.part, "costs", [], { amount: 1, source_type: "quote", as_of_date: "2026-12-01" })).json.detail.code, "currency_not_chosen");
  assert.equal((await call(w, "editor", "PUT", D.part + "/currency", { currency: "EUR" }, EDIT)).status, 403, "only the Confidential Owner chooses it");
  assert.equal((await call(w, "owner", "PUT", D.part + "/currency", { currency: "EUR" })).json.detail.code, "review_mode");
  let r = await agent(w, "owner", SRW, "POST", D.part, "costs", [], { currency: "EUR", amount: 1, source_type: "quote", as_of_date: "2026-12-01" });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.currency, "EUR"); assert.equal(r.json.currency_chosen, true, "set_cost may pick the currency on the first write");
  assert.equal((await agent(w, "owner", SRW, "POST", D.part, "costs", [], { currency: "GBP", amount: 2, source_type: "quote", as_of_date: "2026-12-01" })).json.detail.code, "currency_mismatch", "after the first pick it must match");
  const w2 = await world();
  await setOwner(w2);
  r = await call(w2, "owner", "PUT", D.part + "/currency", { currency: "GBP" }, EDIT);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.currency, "GBP");
  const rec = await call(w2, "owner", "GET", D.part);
  assert.equal(rec.json.currency, "GBP"); assert.equal(rec.json.currency_chosen, true);
  assert.equal((await call(w2, "owner", "PUT", D.part + "/currency", { currency: "USD" }, EDIT)).json.detail.code, "currency_in_use");
  ok("first currency pick: Confidential Owner only, in Edit; set_cost can pick it on the first write; the dedicated route can too; afterwards it can't be changed");
}

// ---- 3. Records: validation, cost_revision, origin-only, no build ----
{
  const w = await world();
  await setOwner(w);
  assert.equal((await call(w, "owner", "PUT", D.part, QUOTE, EDIT)).json.detail.code, "currency_not_chosen");
  await chooseCurrency(w, "owner", "USD");
  let r = await call(w, "owner", "PUT", D.part, QUOTE, EDIT);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.cost_revision, 1); assert.equal(r.json.document.amount, AMOUNT); assert.equal(r.json.document.as_of_revision, 3); assert.equal(r.json.currency, "USD");
  assert.equal((await call(w, "owner", "PUT", D.part, { amount: 1, source_type: "quote", as_of_date: null }, EDIT)).json.detail.code, "invalid_cost", "as_of_date required for a quote");
  assert.equal((await call(w, "owner", "PUT", D.part, { amount: 1, source_type: "estimate", note: null, as_of_date: null }, EDIT)).status, 400, "an estimate needs a note");
  assert.equal((await call(w, "owner", "PUT", D.part, { amount: 0 }, EDIT)).status, 400, "a true zero needs a note");
  assert.equal((await call(w, "owner", "PUT", D.part, { amount: 0, note: "supplied free" }, EDIT)).json.document.zero_entered, true);
  assert.equal((await call(w, "owner", "PUT", D.part, { pack_mode: "prorate" }, EDIT)).status, 400, "later-stage fields refused");
  assert.equal((await call(w, "owner", "PUT", D.part, { amount: 5, currency: "EUR" }, EDIT)).json.detail.code, "currency_mismatch", "no mixing once records exist");
  assert.equal((await call(w, "owner", "PUT", D.part, { amount: 5, expected_cost_revision: 1 }, EDIT)).json.detail.code, "cost_changed", "stale cost_revision");
  r = await call(w, "owner", "PUT", D.part, { ...QUOTE, expected_cost_revision: 2, expected_revision: 3 }, EDIT);
  assert.equal(r.json.cost_revision, 3);
  assert.equal((await call(w, "owner", "PUT", D.design, { components: { rail: QUOTE } }, EDIT)).json.detail.code, "linked_instance", "a linked instance is refused");
  assert.equal((await call(w, "owner", "PUT", D.design, { components: { f999: QUOTE } }, EDIT)).status, 400);
  assert.equal((await call(w, "owner", "PUT", D.design, QUOTE, EDIT)).status, 400, "a Design's own record is a later stage");
  r = await call(w, "owner", "PUT", D.design, { components: { f001: QUOTE, f002: { include_in_cost: false } } }, EDIT);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.components.f002.include_in_cost, false);
  r = await call(w, "owner", "PUT", D.design, { components: { f002: null } }, EDIT);
  assert.deepEqual(Object.keys(r.json.components), ["f001"]);
  assert.equal((await call(w, "owner", "PUT", D.part, { currency: "EUR" }, EDIT)).status, 400);
  assert.equal((await call(w, "owner", "PUT", D.part + "/currency", { currency: "EUR" }, EDIT)).json.detail.code, "currency_in_use");
  assert.ok(!w.cad.hits.some((h) => h.m !== "GET"), "a cost change sends nothing but reads to the CAD server: no build, no revision, nothing written there");
  assert.ok(!w.cad.hits.some((h) => /cost/i.test(h.p) || String(h.body ?? "").includes(String(AMOUNT))), "no CAD request ever names a cost");
  ok("records: quote/estimate/zero rules, stage-1-only fields, one currency, cost_revision, linked instances refused, own components only, nothing reaches CAD");
}

// ---- 4. Leak paths: roles, grants, Review mode, Public, agents ----
{
  const w = await world();
  await setOwner(w);
  await chooseCurrency(w);
  await call(w, "owner", "PUT", D.part, QUOTE, EDIT);
  await call(w, "owner", "PUT", D.design, { components: { f001: QUOTE } }, EDIT);
  const noAmount = (r, what) => assert.ok(!JSON.stringify(r.json).includes(String(AMOUNT)), what + ": no amount");
  for (const who of ["editor", "reviewer"]) {
    let r = await call(w, who, "GET", D.part); assert.equal(r.json.detail.code, "cost_private", who); noAmount(r, who);
    r = await call(w, who, "GET", D.part + "/grants"); assert.equal(r.status, 403); noAmount(r, who + " grants");
    r = await call(w, who, "GET", D.part + "/audit"); assert.equal(r.status, 403);
    r = await call(w, who, "PUT", D.part, { amount: 1 }, EDIT); assert.equal(r.status, 403);
  }
  ok("an Editor or Reviewer without a grant gets cost_private on read, write, grants and audit, with no amount");

  assert.equal((await call(w, "owner", "PUT", D.part, { amount: 2 })).json.detail.code, "review_mode", "Review mode blocks a write even for the Confidential Owner");
  assert.equal((await call(w, "owner", "POST", D.part + "/grants", { email: E.reviewer })).json.detail.code, "review_mode", "and a grant");
  ok("Review mode (no edit header) blocks every cost, grant and currency write, owners included");

  assert.equal((await call(w, "owner", "POST", D.part + "/grants", { email: E.outsider }, EDIT)).json.detail.code, "no_role", "access never opens a document");
  assert.equal((await call(w, "editor", "POST", D.part + "/grants", { email: E.reviewer }, EDIT)).status, 403, "only the Confidential Owner grants");
  let r = await call(w, "owner", "POST", D.part + "/grants", { email: E.reviewer, note: "reviews pricing" }, EDIT);
  assert.equal(r.status, 200); assert.equal(r.json.grants.length, 1);
  r = await call(w, "reviewer", "GET", D.part); assert.equal(r.status, 200); assert.equal(r.json.document.amount, AMOUNT, "a granted Reviewer may read (Review mode too)");
  assert.equal((await call(w, "reviewer", "PUT", D.part, { amount: 1 }, EDIT)).status, 403, "a granted Reviewer still can't write");
  assert.equal((await call(w, "reviewer", "GET", D.design)).status, 403, "a grant is per document");
  assert.equal((await call(w, "reviewer", "POST", D.part + "/grants", { email: E.editor }, EDIT)).status, 403, "a grantee can't grant");
  await call(w, "owner", "POST", D.part + "/grants", { email: E.editor }, EDIT);
  assert.equal((await call(w, "editor", "PUT", D.part, { note: "checked" }, EDIT)).status, 200, "a granted Editor may write");
  ok("grants: only the Confidential Owner, only to someone with a role, per document; granted Reviewer reads only, granted Editor writes");

  // Role loss revokes; a re-share doesn't restore.
  await w.authStore.folderShareReplace("lib", w.P.owner.id, false, [{ email: E.editor, role: "editor" }]);
  SH.treeChanged();
  assert.equal(await CONF.sweepGrants(w.env), 1);
  await w.authStore.folderShareReplace("lib", w.P.owner.id, false, [{ email: E.editor, role: "editor" }, { email: E.reviewer, role: "reviewer" }]);
  SH.treeChanged(); await CONF.sweepGrants(w.env);
  assert.equal((await call(w, "reviewer", "GET", D.part)).json.detail.code, "cost_private", "re-shared, still no cost access");
  let audit = await call(w, "owner", "GET", D.part + "/audit");
  assert.ok(audit.json.entries.some((e) => e.action === "access_revoked_role_lost" && e.target === E.reviewer));
  ok("losing every role revokes the grant (audited); a later re-share does not bring it back");

  // Copy and Trash.
  assert.equal((await call(w, "owner", "GET", D.copy)).json.document, null, "a copy (new id) inherits no cost");
  w.cad.trash.add(D.part); SH.treeChanged();
  assert.equal((await call(w, "owner", "GET", D.part)).json.document.amount, AMOUNT, "Trash keeps the cost with the same document");
  w.cad.trash.delete(D.part); SH.treeChanged();
  ok("copy/move to a new id carries no cost; Trash and restore keep it with the same id");

  // Agents: scopes default off, inherited only from the account's own access.
  r = await agent(w, "owner", S0, "GET", D.part, "costs"); assert.equal(r.json.detail.code, "cost_private", "libraries:write alone gives no cost access"); noAmount(r, "agent no scope");
  r = await agent(w, "owner", SR, "GET", D.part, "costs"); assert.equal(r.status, 200); assert.equal(r.json.document.amount, AMOUNT);
  assert.equal((await agent(w, "owner", SR, "POST", D.part, "costs", [], { amount: 3 })).json.detail.code, "cost_private", "costs:read can't write");
  assert.equal((await agent(w, "owner", SRW, "POST", D.part, "costs", [], { amount: 3, source_type: "quote", as_of_date: "2026-12-02" })).status, 200);
  r = await agent(w, "reviewer", SRW, "GET", D.part, "costs"); assert.equal(r.json.detail.code, "cost_private", "a token inherits only its account's access");
  assert.equal((await agent(w, "editor", SRW, "GET", D.part, "confidential-access")).status, 403, "only the Confidential Owner's token lists access");
  assert.equal((await agent(w, "owner", SR, "GET", D.part, "confidential-access")).status, 200);
  assert.equal((await agent(w, "owner", SR, "GET", D.part, "access-audit")).status, 200);
  assert.equal((await agent(w, "owner", SR, "POST", D.part, "confidential-access", [], { email: E.reviewer })).status, 403, "grant needs costs:write");
  assert.equal((await agent(w, "owner", SRW, "POST", D.part, "confidential-access", ["transfer"], { email: E.editor })).status, 404, "no transfer on the agent API");
  assert.equal((await agent(w, "owner", SRW, "POST", D.part, "costs", ["owner"], { action: "transfer" })).status, 404);
  const names = MCP.TOOLS.map((t) => t.name);
  for (const n of ["set_cost", "get_cost", "grant_confidential_access", "revoke_confidential_access", "list_confidential_access", "list_access_audit"]) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => /transfer|owner|recover/.test(n)), "no transfer, owner or recovery tool");
  assert.ok(!MCP.TOOLS.find((t) => t.name === "get_document").description.includes("cost"), "get_document does not mention or carry cost");
  const setCost = MCP.TOOLS.find((t) => t.name === "set_cost");
  assert.match(setCost.description, /Confidential Owner can pick it on the first set_cost/);
  assert.match(setCost.description, /currency_not_chosen/);
  assert.match(setCost.inputSchema.properties.currency.description, /first set_cost/);
  const getCost = MCP.TOOLS.find((t) => t.name === "get_cost");
  assert.match(getCost.description, /currency is null/);

  ok("agents/MCP: cost scopes off by default and never enough alone; read vs write scope; grant/list/audit Confidential Owner only; no transfer tool or route");

  // Public class: readable by anyone who can open it; agents can't make it Public; the app warns and needs the confirm value.
  let g = await CONF.publicGuard(w.env, w.P.editor, D.design, JSON.stringify({ classification: "public" }), null);
  assert.equal((await g.json()).detail.code, "public_needs_access", "an Editor without access can't make it Public");
  g = await CONF.publicGuard(w.env, w.P.reviewer, D.design, JSON.stringify({ classification: "public" }), null);
  assert.equal((await g.json()).detail.code, "public_needs_access", "someone without access can't make it Public");
  g = await CONF.publicGuard(w.env, w.P.owner, D.design, JSON.stringify({ classification: "public" }), null);
  assert.equal(g.status, 409);
  const warn = (await g.json()).detail;
  assert.equal(warn.code, "public_warning");
  assert.ok(warn.exposed.includes("Cost on component f001")); assert.ok(warn.exposed.some((x) => x.startsWith('Linked "Rail"')), "linked children with costs are listed");
  assert.ok(!JSON.stringify(warn).includes(String(AMOUNT)), "the warning lists what, never how much"); assert.match(warn.message, /can't be recalled/);
  assert.ok(await CONF.publicGuard(w.env, w.P.owner, D.design, JSON.stringify({ classification: "public" }), "cpw_wrong") instanceof Response, "a wrong confirm value warns again");
  g = await CONF.publicGuard(w.env, w.P.owner, D.design, JSON.stringify({ classification: "public" }), null);
  const token = (await g.json()).detail.confirm_token;
  const after = await CONF.publicGuard(w.env, w.P.owner, D.design, JSON.stringify({ classification: "public" }), token);
  assert.equal(typeof after, "function", "confirmed: the change goes ahead");
  w.cad.classes[D.design] = "public"; await after();
  audit = await call(w, "owner", "GET", D.part + "/audit");
  const pub = audit.json.entries.find((e) => e.action === "class_set_public");
  assert.ok(pub && pub.detail.listed.length >= 2); assert.ok(!JSON.stringify(audit.json).includes(String(AMOUNT)), "the trail has no amounts");
  r = await call(w, "editor", "GET", D.design); assert.equal(r.status, 200, "Public: anyone who can open it may read its cost");
  assert.equal((await call(w, "reviewer", "PUT", D.design, { components: { f001: { note: "x" } } }, EDIT)).status, 403, "Public still needs access to write");
  const back = await CONF.publicGuard(w.env, w.P.owner, D.design, JSON.stringify({ classification: "internal" }), null);
  assert.equal(typeof back, "function"); w.cad.classes[D.design] = "internal"; await back();
  assert.equal((await call(w, "editor", "GET", D.design)).json.detail.code, "cost_private", "back to Internal: protection returns");
  const set = await DC.setCadClass(w.env, { accountId: w.P.owner.id, actor: "agt_x", id: D.part, level: "public", via: "set_document_class" });
  assert.equal(set.ok, false); assert.equal(set.code, "public_needs_person", "an agent or token never makes it Public");
  assert.equal(w.cad.classes[D.part], "confidential");
  assert.equal(await CONF.publicGuard(w.env, w.P.owner, D.copy, JSON.stringify({ classification: "public" }), null), null, "no confidential data: no warning");
  ok("Public: warning lists own and linked children's cost records (no amounts), needs access plus a one-time confirm, is audited both ways; agents refused; Public is readable, protection returns on Internal");
}

// ---- 5. Transfer, retained access, recovery ----
{
  const w = await world();
  await setOwner(w);
  await chooseCurrency(w);
  await call(w, "owner", "PUT", D.part, QUOTE, EDIT);
  assert.equal((await call(w, "editor", "POST", D.part + "/owner/code", { action: "transfer", email: E.editor }, EDIT)).status, 403, "only the Confidential Owner transfers");
  let r = await call(w, "owner", "POST", D.part + "/owner/code", { action: "transfer", email: E.editor }, EDIT);
  assert.equal(r.status, 200);
  r = await call(w, "owner", "POST", D.part + "/owner/confirm", { action: "transfer", email: E.editor, code: codeFrom(w.env.mail.at(-1)) }, EDIT);
  assert.equal(r.status, 200); assert.equal(r.json.confidential_owner, E.editor);
  assert.equal((await call(w, "owner", "GET", D.part)).status, 200, "the previous one keeps access as a retained grant");
  assert.equal((await call(w, "owner", "GET", D.part + "/grants")).status, 403, "but no longer manages it");
  r = await call(w, "editor", "POST", D.part + "/grants/revoke", { email: E.owner }, EDIT);
  assert.equal(r.status, 200);
  assert.equal((await call(w, "owner", "GET", D.part)).json.detail.code, "cost_private", "the new Confidential Owner can revoke it");
  assert.equal((await call(w, "editor", "POST", D.part + "/grants/revoke", { email: E.editor }, EDIT)).json.detail.code, "is_confidential_owner");
  // Recovery: a 404 without the secret, or with a wrong one.
  const rec = (secret, key, body) => PC.handleRecovery(new Request("https://cadsi.studio/ops/confidential-recovery", { method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-cadsi-recovery-key": key } : {}) }, body: JSON.stringify(body) }), w.env, secret);
  const SECRET = "s".repeat(40);
  assert.equal((await rec(undefined, SECRET, { document_id: D.part, email: E.owner, reason: "x" })).status, 404, "off without the Worker secret");
  assert.equal((await rec(SECRET, "wrong", { document_id: D.part, email: E.owner, reason: "x" })).status, 404);
  assert.equal((await rec(SECRET, SECRET, { document_id: D.part, email: E.owner })).status, 400, "a reason is required");
  assert.equal((await rec(SECRET, SECRET, { document_id: D.part, email: E.owner, reason: "previous owner left" })).status, 200);
  const audit = await call(w, "owner", "GET", D.part + "/audit");
  assert.deepEqual(audit.json.entries.slice(0, 1).map((e) => e.action), ["confidential_owner_recovered"]);
  assert.ok(audit.json.entries.some((e) => e.action === "confidential_owner_transferred"));
  ok("transfer: Confidential Owner only, emailed code; previous one keeps a revocable retained grant; operator recovery is off without the secret and audited");
}

// ---- 6. Token scopes ----
{
  assert.equal(AUTH.agentScopeOk("libraries:write"), true);
  assert.equal(AUTH.agentScopeOk("libraries:write costs:read costs:write"), true);
  assert.equal(AUTH.agentScopeOk("costs:read"), false, "never instead of libraries:write");
  assert.equal(AUTH.agentScopeOk("libraries:write admin"), false);
  assert.equal(AUTH.agentScopeOk("libraries:write costs:read costs:read"), false);
  assert.equal(AUTH.agentScopeString(["costs:write", "bogus"]), "libraries:write costs:write");
  const s = new AUTH.AuthStore(ctxFor(path.join(dir, "tok.sqlite")), {});
  const p = await s.ensureAccount(E.owner);
  const plain = await s.mintAgentToken(p.id, "plain", 30);
  const costs = await s.mintAgentToken(p.id, "costs", 30, ["costs:read"]);
  assert.equal((await s.agentGrant(plain.token, "1.1.1.1")).scope, "libraries:write", "existing-style tokens keep working, cost scopes off");
  assert.equal((await s.agentGrant(costs.token, "1.1.1.1")).scope, "libraries:write costs:read");
  ok("token scopes: costs:read/costs:write optional beside libraries:write, default off; existing tokens keep working");
}

// ---- 7. Nothing leaks into logs or other code paths ----
{
  assert.ok(!logs.some((l) => l.includes(String(AMOUNT))), "no amount in any log line");
  const src = (f) => fs.readFileSync(path.join(root, "src", f), "utf8");
  const callers = fs.readdirSync(path.join(root, "src")).filter((f) => f.endsWith(".ts") && /costGet|costPut|costHeld|cost_sidecar/.test(src(f)));
  assert.deepEqual(callers.sort(), ["auth.ts", "confidential.ts", "owner-transfer-store.ts", "private-costs.ts"], "only the cost modules touch the cost store");
  // The ownership transfer only re-keys a library (library_key); it never reads or writes cost data or amounts.
  assert.ok(!/SELECT[^"`]*\bdata\b|SET data|costGet|costPut/.test(src("owner-transfer-store.ts")), "the ownership transfer never reads cost data");
  assert.ok(!fs.readdirSync(path.join(root, "src")).some((f) => f.endsWith(".ts") && /fetch\([^)]*webhook|webhook_url|webhooks?\s*[:=]/i.test(src(f))), "no webhook sender exists");
  for (const f of ["library-meta.ts", "library-material.ts", "mcp-meta.ts", "pages.ts", "products.ts", "shares.ts", "library-comments.ts", "library.ts"]) if (fs.existsSync(path.join(root, "src", f))) assert.ok(!/private-costs|cost_revision|costGet/.test(src(f)), f + " has no cost code");
  const imports = [...src("library-docs.ts").matchAll(/import \{([^}]*)\} from "\.\/(private-costs|confidential)"/g)].map((m) => m[1].trim());
  assert.deepEqual(imports.join(",").split(",").map((x) => x.trim()).sort(), ["AGENT_COST_ACTIONS", "handleAgentCosts", "sweepGrants"], "get_document and history only route cost actions away; they never read cost");
  assert.ok(src("index.ts").includes("/^\\/v1\\/shares(\\/|$)/,") && src("index.ts").includes("(package|share)(\\/|$)/,"), "share links and published copies stay off (exports_off)");
  assert.ok(!fs.existsSync(path.join(root, "src", "cad_costs.ts")) && !src("private-costs.ts").includes("cost-profiles.json"), "not the build-timing names");
  ok("no amount in logs; only the cost modules touch the cost store; no webhook path; get_document and other payloads have no cost code");
}

console.log = realLog;
console.log(`${passed} passed`);
