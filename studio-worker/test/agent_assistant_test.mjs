// (harness copied from library_docs_test.mjs) Unit test for the agent API's absorbed-document routes (src/library-docs.ts) and the file-delete reply (src/library.ts).
// Local only: the real handler and the real AuthStore SQL (node:sqlite), a fake R2, and a fake CAD server held in memory
// that records every request. Nothing here touches production, a token, or the network.
// Run: node test/library_docs_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-assist-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const LIB = await bundle(path.join(root, "src", "library.ts"), "lib");
const MCP = await bundle(path.join(root, "src", "mcp.ts"), "mcp");
const AUTH = await bundle(path.join(root, "src", "auth.ts"), "auth");

function ctxFor(file) {
  const db = new DatabaseSync(file);
  return { db, storage: { sql: { exec(sql, ...params) {
    const stmt = db.prepare(sql);
    const returnsRows = /^\s*(select|pragma)/i.test(sql);
    const rows = returnsRows ? stmt.all(...params) : (stmt.run(...params), []);
    return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } } } };
}

globalThis.scheduler = { wait: () => new Promise((r) => setTimeout(r, 1)) };
let passed = 0;
const UUIDRE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOB = () => TOK_B;
const ok = (name) => { passed++; console.log("ok -", name); };

// ---- fixtures ----
const A = "acct_" + "a".repeat(32), B = "acct_" + "b".repeat(32);
const TOK_A = "cadsi_ag_" + "A".repeat(43), TOK_B = "cadsi_ag_" + "B".repeat(43), TOK_RL = "cadsi_ag_" + "R".repeat(43);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const D = { rail: id(1), caps: id(2), design: id(3), other: id(4), bpart: id(5), cpart: id(6) };

function makeWorld() {
  const ctx = ctxFor(path.join(dir, `w${Math.random().toString(36).slice(2)}.sqlite`));
  const authStore = new AUTH.AuthStore(ctx, {});
  const store = new Proxy(authStore, { get(t, p) {
    if (p === "agentGrant") return async (token) => token === TOK_RL ? { error: "rate_limited" } : token === TOK_A ? { account_id: A, token_id: "agt_a", scope: "libraries:write" } : token === TOK_B ? { account_id: B, token_id: "agt_b", scope: "libraries:write" } : { error: "invalid_token" };
    const v = t[p]; return typeof v === "function" ? v.bind(t) : v;
  } });
  // fake CAD server, in memory
  const cad = { hits: [], docs: new Map(), folders: [], builds: new Map(), docFiles: {} };
  const doc = (i, name, kind, extra = {}) => ({ id: i, name, kind, revision: 1, code: `code-${name}`, files: {}, links: {}, folder_id: null, preview_build_id: null, updated_at: "t", ...extra });
  const put = (d) => cad.docs.set(d.id, d);
  cad.folders = [
    { id: "f-lib-a", name: "Agent library", parent_id: null, library: true },
    { id: "f-sub-a", name: "Rails", parent_id: "f-lib-a", library: false },
    { id: "f-plain", name: "Mine", parent_id: null, library: false },
    { id: "f-lib-b", name: "Agent library", parent_id: null, library: true },
    { id: "f-sub-b", name: "Secret", parent_id: "f-lib-b", library: false },
  ];
  put(doc(D.rail, "NGP Acc Rail revJ", "part", { folder_id: "f-lib-a", revision: 3 }));
  put(doc(D.caps, "NGP Acc Rail revJ End Caps", "part", { folder_id: "f-lib-a" }));
  put(doc(D.design, "NGP Assembly", "design", { folder_id: "f-lib-a", links: { rail: { document_id: D.rail, revision: 3 }, theirs: { document_id: D.bpart, revision: 1 } },
    code: `from steve import Design\nfrom links import rail\nfrom links import theirs\nfrom components.lid import lid\nfrom components.base import base\n\ndesign = Design()\ndesign.add(lid)\ndesign.add(base)\ndesign.add(rail)\n# design.rigid("ghost", a, b)\ndesign.revolute("hinge", base, lid, axis=base.face("body.end"), limits=(0, 90))\ndesign.rigid("fix", base, rail)\nresult = design.result()\n`,
    files: { "params.py": "w = 1\n", "components/lid.py": 'from steve import Component\nlid = Component("lid", name="Lid \\"A\\"")\n', "components/base.py": "from steve import Component\nbase = Component('base', name='Base')\n" } }));
  put(doc(D.other, "Someone's own part", "part", { folder_id: "f-plain" }));        // not absorbed by anyone
  put(doc(D.bpart, "B part", "part", { folder_id: "f-lib-b" }));                      // account B's
  for (let n = 0; n < 130; n++) put(doc(id(1000 + n), `filler ${n}`, "part"));         // forces paging
  const respond = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const stub = { async fetch(request) {
    const url = new URL(request.url), m = request.method;
    if (m === "POST" && url.pathname === "/v1/imports") {
      const fd = await request.formData(); const file = fd.get("file"); const bytes = new Uint8Array(await file.arrayBuffer());
      const text = new TextDecoder().decode(bytes);
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      cad.hits.push({ m, p: url.pathname, body: null });
      const solids = Number(/SOLIDS=(\d+)/.exec(text)?.[1] ?? 1);
      if (text.includes("BADSTEP")) return respond({ sha256, status: "failed", error: "The geometry kernel couldn't read this file.", solids: null, solid_names: [], part_code: "" });
      return respond({ sha256, name: "x", filename: "x.step", status: "ready", error: null, solids, solid_names: Array.from({ length: solids }, (_, i) => `Solid ${i + 1}`), part_code: "" });
    }
    const bodyText = m === "GET" ? "" : await request.text();
    const body = bodyText ? JSON.parse(bodyText) : null;
    cad.hits.push({ m, p: url.pathname, body });
    if (m === "GET" && url.pathname === "/v1/documents") {
      const all = [...cad.docs.values()].filter((d) => !d.deleted_at);
      const off = Number(url.searchParams.get("offset") ?? 0), lim = Math.min(Number(url.searchParams.get("limit") ?? 100), 100);
      return respond({ documents: all.slice(off, off + lim) });
    }
    let b;
    if (m === "POST" && url.pathname === "/v1/builds") {
      const id2 = "build-" + (cad.builds.size + 1); cad.builds.set(id2, { id: id2, status: "queued", polls: 0, ...body });
      return respond({ id: id2, status: "queued" }, 202);
    }
    if ((b = /^\/v1\/builds\/([^/]+)$/.exec(url.pathname)) && m === "GET") {
      const e = cad.builds.get(b[1]); e.status = e.code.includes("BUILD_FAIL") ? "failed" : "succeeded";
      if (e.status === "failed") e.error = e.code.includes("BUILD_FAIL_SKETCH") ? "The model has no bodies yet. Profile: Sketch 'Profile' could not be solved. Conflicting constraints: k5, k6. Body: Sketch profile has an error: fix it first."
        : e.code.includes("BUILD_FAIL_SYNTAX") ? "'(' was never closed (model.py, line 2)" : "name 'boom' is not defined";
      return respond({ id: e.id, status: e.status, error: e.error });
    }
    let dd;
    if ((dd = /^\/__cadsi\/docs\/([^/]+)$/.exec(url.pathname))) {
      const d = cad.docs.get(dd[1]);
      if (!d || d.deleted_at) return respond({ detail: "Document not found" }, 404);
      const files = (cad.docFiles[dd[1]] ??= {});
      if (m === "GET") {
        const one = url.searchParams.get("path");
        if (one !== null) return files[one] === undefined ? respond({ detail: "No such docs file." }, 404) : new Response(files[one]);
        return respond({ document_id: dd[1], files: Object.keys(files).sort().map((p) => ({ path: p, size: files[p].length, sha256: "x" })) });
      }
      const next = { ...files, ...body.files };
      const problems = [];
      for (const [p, text] of Object.entries(body.files)) if (p.endsWith(".md") && !text.startsWith("---")) problems.push({ file: p, line: 1, code: text.split("\n")[0], what: "docs error", why: "node file must start with --- front matter" });
      if (Object.values(next).filter((x) => /type: design/.test(x)).length !== 1) problems.push({ file: "nodes", line: 0, code: "", what: "docs error", why: "need exactly one design node" });
      if (problems.length) return respond({ stored: false, problems }, 422);
      cad.docFiles[dd[1]] = next;
      return respond({ stored: true, changed: Object.keys(body.files).sort(), unchanged: [], pages: Object.keys(next).filter((p) => p.endsWith(".md")).map((p) => p.slice(6, -3)).sort(), files: Object.keys(next).sort().map((p) => ({ path: p })) });
    }
    let cl;
    if ((cl = /^\/v1\/documents\/([^/]+)\/classification$/.exec(url.pathname))) {
      // Like the CAD server's class route (cad_documents.py + doc_class.py + cad_share.class_change_problem).
      const d = cad.docs.get(cl[1]);
      if (!d) return respond({ detail: "Document not found" }, 404);
      const levels = ["public", "internal", "confidential"];
      const info = () => ({ classification: levels.includes(d.classification) ? d.classification : "confidential", pending: d.classification === "pending", legacy: d.classification === undefined });
      if (m === "GET") return respond(info());
      if (m !== "PUT") return respond({ detail: "method" }, 405);
      if (!levels.includes(body?.classification)) return respond({ detail: "Choose public, internal or confidential." }, 422);
      const pair = new Set([d.classification, body.classification]);
      if (d.share_live && pair.size === 2 && pair.has("public") && pair.has("internal")) return respond({ detail: "The class stays Internal: the share address asks for a sign-in. It can't become Public until that changes." }, 409);
      d.classification = body.classification;
      return respond(info());
    }
    if (m === "GET" && url.pathname === "/v1/trash") return respond({ documents: [...cad.docs.values()].filter((d) => d.deleted_at) });
    if (m === "GET" && url.pathname === "/v1/folders") return respond({ folders: cad.folders });
    let r;
    if ((r = /^\/v1\/documents\/([^/]+)$/.exec(url.pathname)) && m === "PUT") {
      const d = cad.docs.get(r[1]);
      if (!d) return respond({ detail: "Document not found" }, 404);
      if (body.revision !== d.revision) return respond({ detail: "Document changed. Reopen or reconcile your edits." }, 409);
      Object.assign(d, { name: body.name, code: body.code, files: body.files, links: body.links, preview_build_id: body.preview_build_id, message: body.message, revision: d.revision + 1 });
      return respond(d);
    }
    if ((r = /^\/v1\/documents\/([^/]+)\/folder$/.exec(url.pathname)) && m === "POST") {
      const d = cad.docs.get(r[1]);
      if (!d) return respond({ detail: "Document not found" }, 404);
      d.folder_id = body.folder_id;
      return respond({ document_id: d.id, folder_id: d.folder_id, folder_path: null });
    }
    if (m === "POST" && url.pathname === "/v1/documents") {
      const nid = id(9000 + (cad.created = (cad.created ?? 0) + 1));
      const d = { id: nid, name: body.name, kind: body.kind, code: body.code, files: body.files ?? {}, links: body.links ?? {}, revision: 1, folder_id: null, preview_build_id: body.preview_build_id, message: body.message, updated_at: "t", classification: "pending" };
      cad.docs.set(nid, d); return respond(d, 201);
    }
    if (m === "POST" && url.pathname === "/v1/folders") { const f = { id: "f-new-" + cad.folders.length, name: body.name, parent_id: body.parent_id, library: false }; cad.folders.push(f); return respond(f); }
    if ((b = /^\/v1\/folders\/([^/]+)$/.exec(url.pathname)) && m === "POST") { const f = cad.folders.find((x) => x.id === b[1]); Object.assign(f, body); return respond(f); }
    if (m === "POST" && url.pathname === "/v1/trash") {
      const moved = [], skipped = [];
      for (const i of body.ids) { const d = cad.docs.get(i); if (!d || d.deleted_at) skipped.push({ id: i, reason: "Document not found or already in Trash." }); else { d.deleted_at = "now"; moved.push({ document: structuredClone(d), used_by: "" }); } }
      return respond({ moved, skipped });
    }
    return respond({ detail: "unexpected request in test: " + m + " " + url.pathname }, 500);
  } };
  const r2 = new Map();
  const DATA = {
    async get(k) { const v = r2.get(k); return v ? { body: new Response(v).body, arrayBuffer: () => new Response(v).arrayBuffer() } : null; },
    async put(k, v) { r2.set(k, v); }, async delete(k) { r2.delete(k); },
  };
  const env = { AUTH: { getByName: () => store }, CAD: { getByName: () => stub }, DATA };
  const call = async (method, p, { token = TOK_A, body, headers = {} } = {}) => {
    const init = { method, headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers } };
    if (body !== undefined) { init.body = typeof body === "string" ? body : JSON.stringify(body); init.headers = { "content-type": "application/json", ...init.headers }; }
    const res = await LIB.handleAgentLibrary(new Request("https://cadsi.test" + p, init), env);
    const text = await res.text();
    let j = null; try { j = JSON.parse(text); } catch { /* none */ }
    return { status: res.status, json: j, text, headers: res.headers };
  };
  const upload = async (token, p, text) => {
    const bytes = new TextEncoder().encode(text);
    const res = await LIB.handleAgentLibrary(new Request("https://cadsi.test/api/v1/agent/library/files/" + p, { method: "PUT", headers: { authorization: "Bearer " + token, "content-length": String(bytes.length), "content-type": "application/step" }, body: bytes }), env);
    assert.equal(res.status, 201);
    return res.json();
  };
  return { ctx, authStore: store, cad, call, upload, env, r2, D };
}

// ===================== Grok test runs and the geometry summary (src/agent-assistant.ts) =====================
// Local only: fake CAD, fake xAI (globalThis.fetch), real AuthStore SQL. No network, no token, no key.
const ASSIST = await bundle(path.join(root, "src", "agent-assistant.ts"), "assist");
const TOK_T = "cadsi_ag_" + "T".repeat(43);
const ZZ = id(7);
async function testWorld({ key = "test-key-not-real", scope = "libraries:write assistant:test", cls = "internal", name = "zz-harness-plate" } = {}) {
  const w = makeWorld();
  const base = w.env.CAD.getByName();
  w.cad.docs.set(ZZ, { id: ZZ, name, kind: "part", revision: 1, code: "import cadquery as cq\nresult = cq.Workplane().box(10, 10, 2)\n", files: {}, links: {}, folder_id: "f-lib-a", preview_build_id: "b0", updated_at: "t", classification: cls });
  await w.authStore.cadDocNote(A, ZZ, { name, kind: "part", revision: 1, state: "present", checked: true });
  w.authors = [];
  const geo = (d) => ({ document_id: d.id, revision: d.revision, built: true, solids: 1, volume: d.revision * 100, area: 10, bounds: [-5, 5, -5, 5, -1, 1], face_types: { PLANE: 6 }, faces: [{ id: "face:0", type: "PLANE" }], edges: [], ...(String(d.code).includes("BADFACE") ? { feature_problems: [{ id: "h1", kind: "hole", status: "error", error: "Unknown face reference 'body.top'." }] } : {}) });
  const stub = { async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "GET") w.authors.push(request.headers.get("x-cadsi-author"));
    let g;
    if ((g = /^\/__cadsi\/geometry\/(.+)$/.exec(url.pathname))) { const d = w.cad.docs.get(g[1]); return d ? Response.json(geo(d)) : Response.json({ detail: "nf" }, { status: 404 }); }
    if (url.pathname === "/__cadsi/api-reference") return Response.json({ class: url.searchParams.get("class_name"), methods: [] });
    return base.fetch(request);
  } };
  w.env.CAD = { getByName: () => stub };
  w.env.XAI_API_KEY_TESTS = key;
  const realGrant = w.authStore.agentGrant;
  w.env.AUTH = { getByName: () => new Proxy(w.authStore, { get(t, p) {
    if (p === "agentGrant") return async (tok) => tok === TOK_T ? { account_id: A, token_id: "agt_t", scope } : tok === TOK_A ? { account_id: A, token_id: "agt_a", scope: "libraries:write costs:read" } : { error: "invalid_token" };
    const v = t[p]; return typeof v === "function" ? v.bind(t) : v; } }) };
  return w;
}
const callAs = async (w, token, method, p, body) => {
  const init = { method, headers: { authorization: "Bearer " + token } };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers["content-type"] = "application/json"; }
  const res = await LIB.handleAgentLibrary(new Request("https://cadsi.test" + p, init), w.env);
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch {}
  return { status: res.status, json: j, text };
};
const AP = (d = ZZ) => `/api/v1/agent/library/documents/${d}/assistant`;
const GP = (d = ZZ) => `/api/v1/agent/library/documents/${d}/geometry`;
// Fake xAI: first turn asks for cad_read, second builds, third answers.
const realFetch = globalThis.fetch;
let xaiCalls = [];
function fakeXai(script) {
  let i = 0;
  globalThis.fetch = async (u, init) => {
    assert.equal(String(u), "https://api.x.ai/v1/chat/completions");
    xaiCalls.push({ auth: init.headers.authorization, body: JSON.parse(init.body) });
    const step = script[Math.min(i++, script.length - 1)];
    if (step.status) return new Response("no", { status: step.status });
    const { __usage, ...message } = step;
    return Response.json({ choices: [{ message }], ...(__usage ? { usage: __usage } : {}) });
  };
}
const tc = (name, args = {}) => ({ content: "", tool_calls: [{ id: "c" + Math.random(), type: "function", function: { name, arguments: JSON.stringify(args) } }] });

// ---- scope rules ----
{
  assert.equal(AUTH.agentScopeOk("libraries:write assistant:test"), false, "MCP check (default) refuses the test scope");
  assert.equal(AUTH.agentScopeOk("libraries:write assistant:test", true), true, "agent token check accepts it");
  assert.equal(AUTH.agentScopeOk("libraries:write costs:read"), true, "existing scopes unchanged");
  assert.equal(AUTH.agentScopeOk("assistant:test", true), false, "never alone");
  assert.equal(AUTH.scopeHas("libraries:write assistant:test costs:read", "costs:read"), true, "cost scope still read with the test scope");
  assert.equal(AUTH.scopeHasTest("libraries:write costs:read"), false);
  ok("assistant:test is agent-token only and leaves other scopes alone");
}
// ---- real AuthStore: mint with the box, toggle on an existing token, MCP refuses, lease + rate limit ----
{
  const ctx = ctxFor(path.join(dir, "auth-real.sqlite"));
  const s = new AUTH.AuthStore(ctx, {});
  s.person = () => ({ id: A });
  const minted = await s.mintAgentToken(A, "Harness", 30, ["costs:read"]);
  assert.equal(minted.meta.scope, "libraries:write costs:read");
  const g1 = await s.agentGrant(minted.token, "ip"); assert.equal(g1.scope, "libraries:write costs:read", "existing token unaffected");
  assert.equal(await s.setAgentTokenTestScope(A, minted.meta.id, true), "libraries:write costs:read assistant:test");
  const g2 = await s.agentGrant(minted.token, "ip"); assert.equal(g2.scope, "libraries:write costs:read assistant:test", "same secret now has the test scope");
  assert.equal(await s.setAgentTokenTestScope(B, minted.meta.id, true), null, "another account can't toggle it");
  assert.equal(await s.setAgentTokenTestScope(A, minted.meta.id, false), "libraries:write costs:read");
  const m2 = await s.mintAgentToken(A, "New", 30, [], true); assert.equal(m2.meta.scope, "libraries:write assistant:test", "mint with the box");
  // An MCP grant row holding the test scope is refused (it can't get one, but if it did).
  ctx.db.prepare("INSERT INTO mcp_grants (id, account_id, client_id, name, redirect_host, scope, created_at) VALUES ('mg_1', ?, 'c1', 'x', 'h', 'libraries:write assistant:test', 1)").run(A);
  assert.equal(AUTH.agentScopeOk("libraries:write assistant:test"), false);
  assert.equal(await s.assistantStart("agt_x", 60000), "ok");
  assert.equal(await s.assistantStart("agt_x", 60000), "busy", "one run at a time");
  await s.assistantEnd("agt_x");
  for (let i = 0; i < 59; i++) { assert.equal(await s.assistantStart("agt_x", 60000), "ok"); await s.assistantEnd("agt_x"); }
  assert.equal(await s.assistantStart("agt_x", 60000), "rate_limited", "per-token rate limit");
  const page = await AUTH.handleAuth?.toString ? true : true; void page;
  ok("test scope toggles on an existing token (owner only), mint checkbox, lease and rate limit");
}
// ---- gating ----
{
  let w = await testWorld();
  let r = await callAs(w, TOK_A, "POST", AP(), { prompt: "add a hole" });
  assert.equal(r.status, 403); assert.equal(r.json.detail.code, "missing_scope");
  r = await callAs(w, TOK_T, "POST", AP(id(4)), { prompt: "x" });
  assert.equal(r.status, 404, "not this library's document");
  w = await testWorld({ name: "plate" });
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "x" });
  assert.equal(r.status, 403); assert.equal(r.json.detail.code, "not_a_test_document");
  w = await testWorld({ cls: "pending" });
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "x" });
  assert.equal(r.json.detail.code, "class_refused", "unchosen class counts as confidential");
  w = await testWorld({ cls: "confidential" });
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "x" });
  assert.equal(r.json.detail.code, "class_refused");
  w = await testWorld({ key: "" });
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "x" });
  assert.equal(r.status, 503); assert.equal(r.json.detail.code, "not_configured");
  assert.ok(!r.text.includes("test-key"));
  r = await callAs(w, TOK_T, "POST", AP(), {});
  assert.equal(r.json.detail.code, "invalid_prompt");
  ok("scope, own library, zz-harness- name, class and missing-key gates");
}
// ---- a run: read, build (saved as the Bot), answer; conversation continues ----
{
  const w = await testWorld();
  xaiCalls = [];
  fakeXai([tc("cad_read"), tc("cad_build", { code: "import cadquery as cq\nresult = cq.Workplane().box(10, 10, 4)\n" }), tc("cad_inspect"), { content: "Done: the plate is 4 mm thick." }]);
  const r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make the plate 4 mm thick." });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, "done"); assert.equal(r.json.reply, "Done: the plate is 4 mm thick.");
  assert.equal(r.json.build.succeeded, 1); assert.equal(r.json.revision, 2); assert.equal(r.json.geometry.volume, 200);
  assert.deepEqual(r.json.tools_used, ["cad_read", "cad_build", "cad_inspect"]);
  assert.equal(xaiCalls[0].auth, "Bearer test-key-not-real");
  assert.ok(!r.text.includes("test-key"), "the key never comes back");
  const saved = w.authors.filter(Boolean).map((a) => JSON.parse(a));
  assert.ok(saved.length > 0 && saved.every((a) => a.kind === "bot"), "every save is the Bot's: " + JSON.stringify(saved));
  assert.ok(!xaiCalls[0].body.tools.some((t) => /cost/.test(t.function.name)), "no cost tool");
  xaiCalls = [];
  fakeXai([{ content: "It is 4 mm." }]);
  const r2 = await callAs(w, TOK_T, "POST", AP(), { prompt: "How thick is it?", conversation_id: r.json.conversation_id });
  assert.equal(r2.status, 200); assert.equal(xaiCalls[0].body.messages.filter((m) => m.role === "user").length, 2, "history carried");
  assert.ok(xaiCalls[0].body.messages.some((m) => m.role === "tool"), "tool calls and results are carried like the desktop does");
  assert.match(xaiCalls[0].body.messages[0].content, /CAD editing rules/, "the desktop's CAD rules are in the system prompt");
  // guidance field: appended to the system prompt, same scope, size-limited
  xaiCalls = []; fakeXai([{ content: "ok" }]);
  const rg = await callAs(w, TOK_T, "POST", AP(), { prompt: "hi", guidance: "Always check the numbers." });
  assert.equal(rg.status, 200); assert.match(xaiCalls[0].body.messages[0].content, /Always check the numbers\./);
  const rb = await callAs(w, TOK_T, "POST", AP(), { prompt: "hi", guidance: "x".repeat(30001) });
  assert.equal(rb.json.detail.code, "invalid_guidance");
  const rn = await callAs(w, TOK_A, "POST", AP(), { prompt: "hi", guidance: "x" });
  assert.equal(rn.json.detail.code, "missing_scope", "guidance needs the same scope");
  // a "Done" with no build for a build request is sent back for the work (twice at most); a question is not
  xaiCalls = []; fakeXai([{ content: "Done. It is built." }, tc("cad_read"), tc("cad_build", { code: "import cadquery as cq\nresult = cq.Workplane().box(10, 10, 5)\n" }), { content: "Done: 5 mm." }]);
  const rnu = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make the plate 5 mm thick" });
  assert.equal(rnu.json.reply, "Done: 5 mm."); assert.ok(rnu.json.build.succeeded >= 1);
  assert.match(JSON.stringify(xaiCalls[1].body.messages.at(-1)), /not run a successful cad_build/);
  xaiCalls = []; fakeXai([{ content: "Done." }, { content: "Done." }, { content: "Done." }]);
  const rnu2 = await callAs(w, TOK_T, "POST", AP(), { prompt: "Add a boss" });
  assert.equal(xaiCalls.length, 3, "two nudges at most"); assert.equal(rnu2.json.build.attempts, 0);
  assert.ok(rnu2.json.usage && typeof rnu2.json.usage.requests === "number");
  // a feature the engine skipped makes cad_build report a failed build, and a reply on top of it is sent back once
  xaiCalls = []; fakeXai([tc("cad_read"), tc("cad_build", { code: "# BADFACE\nimport cadquery as cq\nresult = cq.Workplane().box(10, 10, 6)\n" }), { content: "Done." }, { content: "Sorry, the hole is missing." }]);
  const rfp = await callAs(w, TOK_T, "POST", AP(), { prompt: "Add a hole on top" });
  const buildMsg = xaiCalls[2].body.messages.find((m) => m.role === "tool" && /BUILD FAILED/.test(m.content));
  assert.ok(buildMsg, "the tool result says BUILD FAILED"); assert.match(buildMsg.content, /Unknown face reference/);
  assert.equal(rfp.json.build.succeeded, 0); assert.equal(rfp.json.feature_problems_at_end, 1);
  assert.match(JSON.stringify(xaiCalls[3].body.messages.at(-1)), /did not apply/); assert.match(rfp.json.reply, /^Sorry, the hole is missing\./); assert.match(rfp.json.reply, /CAD SI check \(added by the server/); assert.match(rfp.json.reply, /Unknown face reference/); assert.equal(rfp.json.model_reply, "Sorry, the hole is missing.");
  ok("Grok run builds through the agent API as the Bot and returns reply, revision and geometry");
}
// ---- round cap and model errors ----
{
  const w = await testWorld();
  fakeXai([tc("cad_read")]);
  let r = await callAs(w, TOK_T, "POST", AP(), { prompt: "loop" });
  assert.equal(r.json.status, "round_limit"); assert.ok(r.json.tools_used.length <= 40);
  fakeXai([{ status: 401 }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "x" });
  assert.equal(r.json.status, "model_error"); assert.match(r.json.error, /XAI_API_KEY_TESTS/);
  ok("32-request cap and a refused key are reported, the lease is released");
}
// ---- build reliability: honest replies, vanished features, limits that still answer, context control, ids ----
{
  const lastTool = (calls, i = -1) => calls.at(i).body.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
  // (a) a good build carries a build_check; ids are made unique and the source saved with them
  let w = await testWorld();
  xaiCalls = [];
  fakeXai([tc("cad_read"), tc("cad_build", { code: 'model = Model()\nmodel.box("body", 10, 10, 4)\nmodel.cylinder("body", radius=2, op="cut")\nresult = model\n' }), { content: "Done." }]);
  let r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Build a plate with a hole" });
  assert.equal(r.json.status, "done"); assert.equal(r.json.reply, "Done.", "a clean build adds nothing to the reply");
  assert.ok(r.json.build_check && r.json.build_check.warnings.length === 0);
  assert.match(w.cad.docs.get(ZZ).code, /model\.cylinder\("body_2"/, "the later duplicate id is renamed in the saved source");
  assert.match(JSON.stringify(xaiCalls[2].body.messages.at(-1)), /ids_changed/);
  // (b) a build that fails after a good one: no "Done" gets through, once sent back, then added to the reply
  w = await testWorld();
  xaiCalls = []; fakeXai([tc("cad_read"), tc("cad_build", { code: 'model.box("a", 1, 1, 1)\n' }), tc("cad_build", { code: "# BUILD_FAIL_SYNTAX\n" }), { content: "Done." }, { content: "Done, as asked." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make it 5 mm wide" });
  assert.match(JSON.stringify(xaiCalls[4].body.messages.at(-1)), /latest build did not succeed/);
  assert.match(r.json.reply, /^Done, as asked\./); assert.match(r.json.reply, /last build did not succeed/); assert.equal(r.json.build.last_ok, false);
  // (c) features from the previous build vanish on a build that succeeds (model 76): sent back, then told in the reply
  w = await testWorld();
  const two = 'model = Model()\nmodel.box("base", 20, 20, 5)\nmodel.hole("top_0", on="base.top", points=[(1, 1)])\nmodel.hole("top_1", on="base.top", points=[(2, 2)])\nresult = model\n';
  const lost = 'model = Model()\nmodel.box("base", 20, 20, 5)\nmodel.hole("side_0", on="base.side", points=[(1, 1)])\nresult = model\n';
  xaiCalls = []; fakeXai([tc("cad_read"), tc("cad_build", { code: two }), tc("cad_build", { code: lost }), { content: "Done." }, { content: "Done, the side holes are in." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Add four blind holes on the side" });
  assert.match(lastTool(xaiCalls, 3), /dropped_features/); assert.match(lastTool(xaiCalls, 3), /top_0/);
  assert.match(JSON.stringify(xaiCalls[4].body.messages.at(-1)), /build check on your last build flagged/);
  assert.match(r.json.reply, /Build check: Feature\(s\) from the previous build are gone: top_0, top_1/);
  assert.deepEqual(r.json.build_check.dropped_features, ["top_0", "top_1"]);
  // an explicit removal request is not nagged
  w = await testWorld(); xaiCalls = [];
  fakeXai([tc("cad_read"), tc("cad_build", { code: two }), tc("cad_build", { code: lost }), { content: "Removed the two holes." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Remove the top holes and drop a side hole in" });
  assert.equal(r.json.reply, "Removed the two holes.", "the user asked to remove: expected, nothing added");
  // (d) an extrude that flips direction
  w = await testWorld(); xaiCalls = [];
  fakeXai([tc("cad_read"), tc("cad_build", { code: 'model.extrude("e", "sk", distance=5, op="new")\n' }), tc("cad_build", { code: 'model.extrude("e", "sk", distance=-5, op="new")\n' }), { content: "Done." }, { content: "Done." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make the plate thicker" });
  assert.match(r.json.reply, /changed direction/); assert.deepEqual(r.json.build_check.extrude_sign_flips, ["e"]);
  // (e) identical coincident bodies: built (the engine keeps them as separate solids), with a note to check the solid count
  w = await testWorld(); xaiCalls = [];
  const rev0 = w.cad.docs.get(ZZ).revision;
  fakeXai([tc("cad_read"), tc("cad_build", { code: 'model.extrude("r1", "sk", distance=9, op="new", body="a")\nmodel.extrude("r2", "sk", distance=9, op="new", body="b")\n' }), { content: "Done: two identical rails." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make two identical rails in the same place" });
  assert.match(lastTool(xaiCalls, 2), /separate solids/); assert.doesNotMatch(lastTool(xaiCalls, 2), /preflight/);
  assert.equal(w.cad.docs.get(ZZ).revision, rev0 + 1, "it was built and saved"); assert.equal(r.json.build.succeeded, 1);
  assert.equal(r.json.reply, "Done: two identical rails.");
  // (f) cad_inspect takes a bare or negative number instead of an error
  w = await testWorld(); xaiCalls = [];
  fakeXai([tc("cad_inspect", { entity: 0 }), tc("cad_inspect", { entity: "-1" }), { content: "ok" }]);
  await callAs(w, TOK_T, "POST", AP(), { prompt: "What is face 0?" });
  assert.match(lastTool(xaiCalls, 1), /face:0/); assert.match(lastTool(xaiCalls, 2), /Unknown topology id/);
  // (g) the round limit still answers: a last request without tools, and its text is the reply
  w = await testWorld(); xaiCalls = [];
  fakeXai([...Array.from({ length: 32 }, () => tc("cad_read")), { content: "I did not build anything: I only read the document." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "loop" });
  assert.equal(r.json.status, "round_limit"); assert.equal(xaiCalls.length, 33); assert.equal(xaiCalls.at(-1).body.tools, undefined, "the wrap-up request has no tools");
  assert.match(r.json.reply, /I did not build anything/); assert.match(r.json.reply, /stopped early: it hit the limit of 32 model requests/);
  // ... and when that last request fails too, the server still writes an honest reply
  fakeXai([...Array.from({ length: 32 }, () => tc("cad_read")), { status: 500 }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make a part" });
  assert.equal(r.json.status, "round_limit"); assert.ok(r.json.reply.length > 20); assert.match(r.json.reply, /stopped early/); assert.match(r.json.reply, /No successful build/);
  // a model error is not an empty reply either
  fakeXai([{ status: 401 }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "x" });
  assert.equal(r.json.status, "model_error"); assert.match(r.json.reply, /model call failed/);
  // (h) a run that has used up its context budget stops (900k tokens once), with a reply
  w = await testWorld(); xaiCalls = [];
  fakeXai([{ ...tc("cad_read"), __usage: { prompt_tokens: 200_000, completion_tokens: 10 } }, { ...tc("cad_read"), __usage: { prompt_tokens: 200_000, completion_tokens: 10 } }, { ...tc("cad_read"), __usage: { prompt_tokens: 100_000, completion_tokens: 10 } }, { content: "Stopped: nothing was changed." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make a part" });
  assert.equal(r.json.status, "token_limit"); assert.equal(xaiCalls.length, 4); assert.match(r.json.reply, /Stopped: nothing was changed\./); assert.match(r.json.reply, /limit on total context/);
  // (i) the same build error five times in a row ends the run; the third carries a stop hint
  w = await testWorld(); xaiCalls = [];
  fakeXai([tc("cad_read"), ...Array.from({ length: 5 }, (_, i) => tc("cad_build", { code: "# BUILD_FAIL_SYNTAX " + i + "\n" })), { content: "I could not get it to build: a syntax error." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "Make a part" });
  assert.equal(r.json.status, "stuck"); assert.equal(r.json.build.attempts, 5); assert.match(r.json.reply, /could not get it to build/); assert.match(r.json.reply, /same build error 5 times/);
  assert.match(xaiCalls[4].body.messages.filter((m) => m.role === "tool").at(-1).content, /same error 3 times in a row/);
  // (j) context growth: older tool results are shortened, so a long read-heavy turn stays small
  w = await testWorld(); xaiCalls = [];
  w.cad.docs.get(ZZ).code = "# " + "x".repeat(40_000) + "\nmodel.box('a', 1, 1, 1)\n";
  fakeXai([...Array.from({ length: 14 }, () => tc("cad_read")), { content: "Read it." }]);
  r = await callAs(w, TOK_T, "POST", AP(), { prompt: "What does it look like?" });
  const lastBody = xaiCalls.at(-1).body.messages;
  const sizes = lastBody.filter((m) => m.role === "tool").map((m) => m.content.length);
  assert.ok(sizes.filter((n) => n > 3500).length <= 5, "only the recent reads stay whole: " + sizes.join(","));
  assert.ok(Math.max(...sizes) <= 20_000 + 20, "no single result over the cap");
  ok("honest replies, vanished features, extrude flips, coincident bodies, unique and negative ids, limits that still answer, context control");
}
// ---- geometry summary: any token, own docs only, GET only ----
{
  const w = await testWorld();
  let r = await callAs(w, TOK_A, "GET", GP());
  assert.equal(r.status, 200); assert.equal(r.json.solids, 1); assert.equal(r.json.woke_cad, true);
  r = await callAs(w, TOK_A, "GET", GP(id(4))); assert.equal(r.status, 404);
  r = await callAs(w, TOK_A, "POST", GP()); assert.equal(r.status, 405);
  r = await callAs(w, TOK_A, "GET", GP() + "?revision=abc"); assert.equal(r.status, 400);
  const tools = MCP.TOOLS.map((t) => t.name);
  assert.ok(tools.includes("get_geometry_summary") && tools.includes("run_grok_test"));
  ok("geometry summary route and MCP tools");
}
globalThis.fetch = realFetch;
console.log(`${passed} passed`);
