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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-docs-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const LIB = await bundle(path.join(root, "src", "library.ts"), "lib");
const MCP = await bundle(path.join(root, "src", "mcp.ts"), "mcp");
const OAUTH = await bundle(path.join(root, "src", "mcp-oauth.ts"), "oauth");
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
const EMAIL_A = "person-a@example.invalid", EMAIL_B = "person-b@example.invalid";
const A = await AUTH.accountIdFor(EMAIL_A), B = await AUTH.accountIdFor(EMAIL_B);
const TOK_A = "cadsi_ag_" + "A".repeat(43), TOK_B = "cadsi_ag_" + "B".repeat(43);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const D = { rail: id(1), caps: id(2), design: id(3), other: id(4), bpart: id(5), cpart: id(6) };

function makeWorld() {
  const ctx = ctxFor(path.join(dir, `w${Math.random().toString(36).slice(2)}.sqlite`));
  const authStore = new AUTH.AuthStore(ctx, {});
  const store = new Proxy(authStore, { get(t, p) {
    if (p === "agentGrant") return async (token) => token === TOK_A ? { account_id: A, token_id: "agt_a", scope: "libraries:write" } : token === TOK_B ? { account_id: B, token_id: "agt_b", scope: "libraries:write" } : { error: "invalid_token" };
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

// Seed like the library sync does: the files exist, then each was absorbed into a document.
async function seeded() {
  const w = makeWorld();
  await w.upload(TOK_A, "NGP/NGP%20Acc%20Rail%20revJ.step", "step rail");
  await w.upload(TOK_A, "NGP/NGP%20Acc%20Rail%20revJ%20End%20Caps.step", "step caps");
  await w.upload(TOK_A, "NGP/Assembly.step", "step asm");
  await w.upload(TOK_A, "Misc/plain.step", "never absorbed");
  await w.upload(TOK_B, "B/B%20part.step", "b step");
  const s = w.authStore;
  await s.cadRecord(A, "NGP/NGP Acc Rail revJ.step", D.rail, "part", "h1", 3, "sh");
  await s.cadDocNote(A, D.rail, { name: "NGP Acc Rail revJ", kind: "part", revision: 3, file_path: "NGP/NGP Acc Rail revJ.step", state: "present", checked: true });
  await s.cadRecord(A, "NGP/NGP Acc Rail revJ End Caps.step", D.caps, "part", "h2", 1, "sh");     // no note: name comes from the file
  await s.cadRecord(A, "NGP/Assembly.step", D.design, "design", "h3", 1, "sh");
  await s.cadDocNote(A, D.design, { name: "NGP Assembly", kind: "design", revision: 1, file_path: "NGP/Assembly.step", state: "present", checked: true });
  await s.cadRecord(B, "B/B part.step", D.bpart, "part", "h4", 1, "sh");
  await s.setCadFolder(A, "f-lib-a"); await s.setCadFolder(B, "f-lib-b");
  w.cad.hits.length = 0;
  return w;
}
const docState = (w) => JSON.stringify([...w.cad.docs.values()].sort((a, b) => a.id.localeCompare(b.id)));
const without = (w, ...ids) => JSON.stringify([...w.cad.docs.values()].filter((d) => !ids.includes(d.id)).sort((a, b) => a.id.localeCompare(b.id)));
const P = "/api/v1/agent/library/documents";


// ======================= MCP sign-in (src/mcp-oauth.ts + src/mcp.ts) =======================
// Run: node test/mcp_oauth_test.mjs (from studio-worker). Fakes only: local SQLite AuthStore, fake CAD, no network.
const logged = [];
for (const k of ["log", "info", "warn", "error", "debug"]) { const orig = console[k]; console[k] = (...a) => { logged.push(a.map(String).join(" ")); if (k === "log" && String(a[0]).startsWith("ok -")) orig(...a); }; }
const ORIGIN = "https://cadsi.test";
const REDIRECT = "https://bot.example/oauth/callback";
const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const pkce = () => { const verifier = b64url(crypto.getRandomValues(new Uint8Array(32))); return { verifier, challenge: b64url(require_sha(verifier)) }; };
import { createHash } from "node:crypto";
function require_sha(v) { return createHash("sha256").update(v).digest(); }
const secrets = new Set();
const keep = (v) => { if (v) secrets.add(String(v)); return v; };

async function session(w, email) {
  const code = await w.authStore.newCode(email);
  const { token } = await w.authStore.verifyCode(email, code);
  keep(token); keep(code);
  return "__Host-cadsi_session=" + token;
}
const O = async (w, method, p, { body, form, cookie, headers = {} } = {}) => {
  const h = { ...headers };
  let b;
  if (body !== undefined) { h["content-type"] = "application/json"; b = JSON.stringify(body); }
  if (form !== undefined) { h["content-type"] = "application/x-www-form-urlencoded"; b = new URLSearchParams(form).toString(); }
  if (cookie) h.cookie = cookie;
  const res = await OAUTH.handleMcpOAuth(new Request(ORIGIN + p, { method, headers: h, body: b, redirect: "manual" }), w.env);
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json: j, text, headers: res.headers };
};
let rpcId = 0;
const mcp = async (w, token, method, params = {}) => {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await MCP.handleMcp(new Request(ORIGIN + "/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) }), w.env);
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* none */ }
  return { status: res.status, json: j, headers: res.headers };
};
const toolData = (r) => { try { return JSON.parse(r.json.result.content[0].text); } catch { return null; } };
async function register(w, extra = {}) {
  const r = await O(w, "POST", "/mcp/register", { body: { client_name: "Test Bot", redirect_uris: [REDIRECT], ...extra } });
  assert.equal(r.status, 201, r.text); return r.json;
}
/** authorize → (sign-in) → consent page; returns { handle, csrf, page } */
async function toConsent(w, client, cookie, { challenge, state = "st-123" } = {}) {
  const q = new URLSearchParams({ client_id: client.client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state, scope: "libraries:write", resource: ORIGIN + "/mcp" });
  let r = await O(w, "GET", "/mcp/authorize?" + q);
  assert.equal(r.status, 302); const loc = r.headers.get("location"); assert.match(loc, /^\/mcp\/authorize\?request=mcpr_/);
  const handle = new URL(ORIGIN + loc).searchParams.get("request"); keep(handle);
  r = await O(w, "GET", loc, { cookie });
  if (!cookie) return { handle, page: r };
  assert.equal(r.status, 200); assert.match(r.text, /Connect a Bot to CAD SI/);
  const csrf = /name="csrf" value="([^"]+)"/.exec(r.text)[1]; keep(csrf);
  return { handle, csrf, page: r };
}
const decide = (w, cookie, handle, csrf, decision, origin = ORIGIN) => O(w, "POST", "/mcp/authorize", { cookie, form: { request: handle, csrf, decision }, headers: origin ? { origin } : {} });
async function fullFlow(w, cookie) {
  const client = await register(w);
  const { verifier, challenge } = pkce();
  const { handle, csrf } = await toConsent(w, client, cookie, { challenge });
  const d = await decide(w, cookie, handle, csrf, "allow");
  assert.equal(d.status, 303, d.text);
  const back = new URL(d.headers.get("location"));
  assert.equal(back.origin + back.pathname, REDIRECT); assert.equal(back.searchParams.get("state"), "st-123"); assert.equal(back.searchParams.get("iss"), ORIGIN);
  const code = keep(back.searchParams.get("code"));
  const t = await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier, resource: ORIGIN + "/mcp" } });
  assert.equal(t.status, 200, t.text); keep(t.json.access_token); keep(t.json.refresh_token);
  return { client, code, verifier, tokens: t.json };
}

// ---- O1. metadata and the 401 challenge ----
{
  const w = await seeded();
  let r = await O(w, "GET", "/.well-known/oauth-protected-resource");
  assert.equal(r.status, 200); assert.equal(r.json.resource, ORIGIN + "/mcp"); assert.deepEqual(r.json.authorization_servers, [ORIGIN]);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.equal((await O(w, "GET", "/.well-known/oauth-protected-resource/mcp")).json.resource, ORIGIN + "/mcp");
  r = await O(w, "GET", "/.well-known/oauth-authorization-server");
  assert.equal(r.json.issuer, ORIGIN); assert.equal(r.json.authorization_endpoint, ORIGIN + "/mcp/authorize"); assert.equal(r.json.token_endpoint, ORIGIN + "/mcp/token");
  assert.equal(r.json.registration_endpoint, ORIGIN + "/mcp/register"); assert.equal(r.json.revocation_endpoint, ORIGIN + "/mcp/revoke");
  assert.deepEqual(r.json.code_challenge_methods_supported, ["S256"]); assert.deepEqual(r.json.token_endpoint_auth_methods_supported, ["none"]);
  assert.ok(!JSON.stringify(r.json).includes("auth.cadsi"), "no other hostname");
  const u = await mcp(w, null, "initialize");
  assert.equal(u.status, 401); assert.match(u.headers.get("www-authenticate"), /^Bearer realm="cadsi", resource_metadata="https:\/\/cadsi\.test\/\.well-known\/oauth-protected-resource"$/);
  const bad = await mcp(w, "cadsi_mt_" + "Z".repeat(43), "initialize");
  assert.equal(bad.status, 401); assert.match(bad.headers.get("www-authenticate"), /resource_metadata=.*error="invalid_token"/);
  assert.equal((await O(w, "OPTIONS", "/mcp/token")).status, 204);
  ok("OAuth: protected-resource and authorization-server metadata (CORS, S256, none auth, no other host); /mcp 401 carries WWW-Authenticate resource_metadata");
}

// ---- O2. full happy path: DCR → authorize → sign-in → consent → token → /mcp; grant listed ----
{
  const w = await seeded();
  const client = await register(w);
  assert.ok(client.client_id.startsWith("mcp_")); assert.equal(client.token_endpoint_auth_method, "none"); assert.deepEqual(client.redirect_uris, [REDIRECT]);
  const { verifier, challenge } = pkce();
  // not signed in: the CAD SI sign-in page, naming the client, using the normal email-code routes
  const before = await toConsent(w, client, null, { challenge });
  assert.equal(before.page.status, 200); assert.match(before.page.text, /Sign in to CAD SI/); assert.match(before.page.text, /Test Bot/); assert.match(before.page.text, /Unverified/);
  assert.match(before.page.text, /\/mcp\/signin\.js/); assert.match(before.page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const js = await O(w, "GET", "/mcp/signin.js"); assert.match(js.text, /\/v1\/auth\/email\/request/); assert.match(js.text, /\/v1\/auth\/email\/verify/);
  const cookie = await session(w, EMAIL_A);
  let r = await O(w, "GET", "/mcp/authorize?request=" + before.handle, { cookie });
  assert.equal(r.status, 200); assert.match(r.text, /Connect a Bot to CAD SI/); assert.match(r.text, /Test Bot/); assert.match(r.text, /Unverified/); assert.match(r.text, /bot\.example/);
  assert.match(r.text, /Allow/); assert.match(r.text, /Deny/); assert.match(r.text, new RegExp(EMAIL_A.replace(/\./g, "\\.")));
  const csrf = keep(/name="csrf" value="([^"]+)"/.exec(r.text)[1]);
  const d = await decide(w, cookie, before.handle, csrf, "allow");
  assert.equal(d.status, 303);
  const back = new URL(d.headers.get("location"));
  const code = keep(back.searchParams.get("code")); assert.ok(code.startsWith("cadsi_mc_")); assert.equal(back.searchParams.get("state"), "st-123");
  const t = await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier } });
  assert.equal(t.status, 200, t.text); keep(t.json.access_token); keep(t.json.refresh_token);
  assert.ok(t.json.access_token.startsWith("cadsi_mt_")); assert.ok(t.json.refresh_token.startsWith("cadsi_mr_")); assert.equal(t.json.token_type, "Bearer");
  assert.equal(t.json.expires_in, 3600); assert.equal(t.json.scope, "libraries:write"); assert.equal(t.headers.get("cache-control"), "no-store");
  // the code works once
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier } })).json.error, "invalid_grant");
  // /mcp with the access token: same tools and scoping as A's agent token
  const tok = t.json.access_token;
  assert.equal((await mcp(w, tok, "initialize", { protocolVersion: "2025-06-18" })).status, 200);
  let who = toolData(await mcp(w, tok, "tools/call", { name: "whoami", arguments: {} }));
  assert.equal(who.account, A); assert.ok(who.token_id.startsWith("grt_")); assert.equal(who.scope, "libraries:write");
  const docs = toolData(await mcp(w, tok, "tools/call", { name: "list_documents", arguments: {} }));
  assert.ok(docs.documents.some((x) => x.id === D.rail)); assert.ok(!docs.documents.some((x) => x.id === D.bpart), "only the signed-in account's library");
  const src = toolData(await mcp(w, tok, "tools/call", { name: "read_document_source", arguments: { document_id: D.design } }));
  assert.equal(src.revision, 1, "top-level revision"); assert.equal(src.document.revision, 1);
  const foreign = await mcp(w, tok, "tools/call", { name: "read_document_source", arguments: { document_id: D.bpart } });
  assert.equal(foreign.json.result.isError, true);
  // the access token is for /mcp only: the agent API's own routes refuse it
  const direct = await LIB.handleAgentLibrary(new Request(ORIGIN + "/api/v1/agent/token", { headers: { authorization: "Bearer " + tok } }), w.env);
  assert.equal(direct.status, 401);
  // listed in Connected Bots with name, client, created, last used
  const grants = await w.authStore.listMcpGrants(A);
  assert.equal(grants.length, 1); assert.equal(grants[0].name, "Test Bot"); assert.equal(grants[0].client_id, client.client_id); assert.equal(grants[0].redirect_host, "bot.example");
  assert.ok(grants[0].created_at && grants[0].last_used); assert.equal(grants[0].active, true);
  assert.equal((await w.authStore.listMcpGrants(B)).length, 0);
  ok("OAuth: DCR, authorize, sign-in page (normal email-code routes), consent (name, Unverified, host, email), code once, token, /mcp tools scoped like the agent token, read_document_source revision, /api/v1/agent refuses it, grant listed");
}

// ---- O3. PKCE required, bad redirect rejected, registration rules ----
{
  const w = await seeded();
  const client = await register(w);
  const base = { client_id: client.client_id, redirect_uri: REDIRECT, response_type: "code", state: "s" };
  let r = await O(w, "GET", "/mcp/authorize?" + new URLSearchParams(base));
  assert.equal(r.status, 302); let loc = new URL(r.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, REDIRECT); assert.equal(loc.searchParams.get("error"), "invalid_request"); assert.match(loc.searchParams.get("error_description"), /PKCE/);
  r = await O(w, "GET", "/mcp/authorize?" + new URLSearchParams({ ...base, code_challenge: "x".repeat(43), code_challenge_method: "plain" }));
  assert.equal(new URL(r.headers.get("location")).searchParams.get("error"), "invalid_request", "plain is refused");
  // a redirect not registered exactly: an error page, never a redirect
  for (const bad of [REDIRECT + "/", REDIRECT + "?x=1", "https://bot.example/oauth/callbacK", "https://evil.example/cb"]) {
    r = await O(w, "GET", "/mcp/authorize?" + new URLSearchParams({ ...base, redirect_uri: bad, code_challenge: "x".repeat(43), code_challenge_method: "S256" }));
    assert.equal(r.status, 400, bad); assert.equal(r.headers.get("location"), null); assert.match(r.text, /return address doesn&#39;t match/);
  }
  r = await O(w, "GET", "/mcp/authorize?" + new URLSearchParams({ ...base, client_id: "mcp_nope", code_challenge: "x".repeat(43), code_challenge_method: "S256" }));
  assert.equal(r.status, 400); assert.equal(r.headers.get("location"), null);
  r = await O(w, "GET", "/mcp/authorize?" + new URLSearchParams({ ...base, code_challenge: "x".repeat(43), code_challenge_method: "S256", resource: "https://other.example/mcp" }));
  assert.equal(new URL(r.headers.get("location")).searchParams.get("error"), "invalid_target");
  // token: verifier required and must match; redirect must match
  const cookie = await session(w, EMAIL_A);
  const { verifier, challenge } = pkce();
  const c1 = await toConsent(w, client, cookie, { challenge });
  let code = keep(new URL((await decide(w, cookie, c1.handle, c1.csrf, "allow")).headers.get("location")).searchParams.get("code"));
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id } })).json.error, "invalid_request");
  const c2 = await toConsent(w, client, cookie, { challenge });
  code = keep(new URL((await decide(w, cookie, c2.handle, c2.csrf, "allow")).headers.get("location")).searchParams.get("code"));
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: pkce().verifier } })).json.error, "invalid_grant", "wrong verifier");
  const c3 = await toConsent(w, client, cookie, { challenge });
  code = keep(new URL((await decide(w, cookie, c3.handle, c3.csrf, "allow")).headers.get("location")).searchParams.get("code"));
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: "https://bot.example/other", client_id: client.client_id, code_verifier: verifier } })).json.error, "invalid_grant", "redirect mismatch");
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code: "x", redirect_uri: REDIRECT, client_id: "mcp_unknown", code_verifier: verifier } })).status, 401);
  // registration: unsafe redirect URIs refused
  for (const bad of ["http://bot.example/cb", "javascript:alert(1)", "https://bot.example/cb#frag", "https://u:p@bot.example/cb", ORIGIN + "/cb", "myapp:/cb", "data:text/html,x"]) {
    const rr = await O(w, "POST", "/mcp/register", { body: { client_name: "x", redirect_uris: [bad] } });
    assert.equal(rr.status, 400, bad); assert.equal(rr.json.error, "invalid_redirect_uri", bad);
  }
  for (const good of ["http://127.0.0.1:33418/callback", "http://localhost/cb", "com.example.bot:/oauth", "https://bot.example/cb?app=1"]) {
    assert.equal((await O(w, "POST", "/mcp/register", { body: { redirect_uris: [good] } })).status, 201, good);
  }
  const named = await O(w, "POST", "/mcp/register", { body: { client_name: "<script>alert(1)</script>Evil", redirect_uris: [REDIRECT] } });
  assert.ok(!named.json.client_name.includes("<"), "name sanitized");
  ok("OAuth: PKCE S256 required (missing/plain/wrong verifier refused), exact redirect match (error page, no redirect), invalid_target, unknown client, safe registration rules, name sanitized");
}

// ---- O4. Deny, CSRF on consent ----
{
  const w = await seeded();
  const client = await register(w);
  const cookie = await session(w, EMAIL_A), cookieB = await session(w, EMAIL_B);
  const { challenge } = pkce();
  let c = await toConsent(w, client, cookie, { challenge });
  let d = await decide(w, cookie, c.handle, c.csrf, "deny");
  assert.equal(d.status, 303); let loc = new URL(d.headers.get("location"));
  assert.equal(loc.searchParams.get("error"), "access_denied"); assert.equal(loc.searchParams.get("code"), null); assert.equal(loc.searchParams.get("state"), "st-123");
  assert.equal((await w.authStore.listMcpGrants(A)).length, 0, "no grant after Deny");
  { const r = await decide(w, cookie, c.handle, c.csrf, "allow");   // used up: restarts on a fresh consent page, never grants
    assert.equal(r.status, 303); assert.match(r.headers.get("location"), /^\/mcp\/authorize\?request=mcpr_/); assert.ok(!r.headers.get("location").includes("code="), "a used request restarts, it doesn't grant"); }
  assert.equal((await w.authStore.listMcpGrants(A)).length, 0, "no grant from the replay");
  c = await toConsent(w, client, cookie, { challenge });
  assert.equal((await decide(w, cookie, c.handle, c.csrf, "allow", "https://evil.example")).status, 403, "cross-site Origin refused");
  assert.equal((await decide(w, cookie, c.handle, c.csrf, "allow", null)).status, 403, "no Origin and no same-origin Sec-Fetch-Site refused");
  assert.equal((await decide(w, cookie, c.handle, "wrong" + c.csrf.slice(5), "allow")).status, 403, "wrong CSRF value refused");
  assert.equal((await decide(w, cookieB, c.handle, c.csrf, "allow")).status, 403, "another account can't use this consent");
  assert.equal((await decide(w, null, c.handle, c.csrf, "allow")).status, 401, "signed out refused");
  assert.equal((await w.authStore.listMcpGrants(A)).length, 0);
  d = await decide(w, cookie, c.handle, c.csrf, "allow");
  assert.equal(d.status, 303, "the genuine consent still works after refused attempts");
  // re-rendering the consent page consumes nothing: the earlier page's value and the reloaded one both work, once
  c = await toConsent(w, client, cookie, { challenge });
  const old = c.csrf;
  const again = await O(w, "GET", "/mcp/authorize?request=" + c.handle, { cookie });
  const fresh = keep(/name="csrf" value="([^"]+)"/.exec(again.text)[1]);
  assert.equal((await decide(w, cookie, c.handle, old, "allow")).status, 303, "the first page still works after a reload");
  { const r = await decide(w, cookie, c.handle, fresh, "allow");
    assert.equal(r.status, 303, "a second Allow restarts rather than dead-ending");
    assert.match(r.headers.get("location"), /^\/mcp\/authorize\?request=mcpr_/);
  }
  ok("OAuth: Deny returns access_denied with state and makes no grant; consent needs same origin, the page's CSRF value, the same account and a session; one use");
}

// ---- O4b. regression (2:55 PM): sign-in, then consent, then Allow; double GET, HEAD, browser-like null Origin ----
{
  const w = await seeded();
  const client = await register(w);
  const { verifier, challenge } = pkce();
  // signed out: the sign-in page; then the email code signs in (a new session cookie) and the page reloads
  const before = await toConsent(w, client, null, { challenge });
  assert.match(before.page.text, /Sign in to CAD SI/);
  const cookie = await session(w, EMAIL_A);
  const g1 = await O(w, "GET", "/mcp/authorize?request=" + before.handle, { cookie });
  const g2 = await O(w, "GET", "/mcp/authorize?request=" + before.handle, { cookie }); // a second render or a prefetch
  await O(w, "HEAD", "/mcp/authorize?request=" + before.handle, { cookie });
  assert.equal(g1.status, 200); assert.equal(g2.status, 200);
  // the consent page's CSP lets the form's 303 go back to the Bot's registered return address (form-action governs redirects)
  const csp = g1.headers.get("content-security-policy");
  assert.ok(!/form-action/.test(csp), "no form-action: it would also govern every redirect hop after the 303 back to the Bot: " + csp);
  assert.match(csp, /default-src 'none'/);
  const v1 = keep(/name="csrf" value="([^"]+)"/.exec(g1.text)[1]);
  // the browser's real POST: Origin null (the page is no-referrer) and Sec-Fetch-Site same-origin
  const post = (csrf) => O(w, "POST", "/mcp/authorize", { cookie, form: { request: before.handle, csrf, decision: "allow" }, headers: { origin: "null", "sec-fetch-site": "same-origin" } });
  const d = await post(v1);
  assert.equal(d.status, 303, d.text);
  const back = new URL(d.headers.get("location"));
  assert.equal(back.origin + back.pathname, REDIRECT);
  const code = keep(back.searchParams.get("code"));
  const t = await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier } });
  assert.equal(t.status, 200, t.text); keep(t.json.access_token); keep(t.json.refresh_token);
  { const again = await post(v1); assert.equal(again.status, 303, "a repeat Allow restarts on a fresh consent page"); assert.ok(!again.headers.get("location").includes("code="), "and never grants"); }
  // lifetime about 10 minutes, measured from authorize
  const realNow = Date.now;
  try {
    const c9 = await toConsent(w, client, cookie, { challenge });
    const t0 = realNow();
    Date.now = () => t0 + 9 * 60 * 1000;
    assert.equal((await O(w, "GET", "/mcp/authorize?request=" + c9.handle, { cookie })).status, 200, "still open at 9 minutes");
    assert.equal((await decide(w, cookie, c9.handle, c9.csrf, "allow")).status, 303, "Allow works at 9 minutes");
    Date.now = realNow;
    const c11 = await toConsent(w, client, cookie, { challenge });
    const t1 = realNow();
    Date.now = () => t1 + 11 * 60 * 1000;
    const r11 = await decide(w, cookie, c11.handle, c11.csrf, "allow");
    assert.equal(r11.status, 303, "expired at 11 minutes: restarts, never grants"); assert.ok(!r11.headers.get("location").includes("code="));
    // the restarted request is a fresh, valid consent (a 30 minute old card still works)
    Date.now = () => t1 + 30 * 60 * 1000;
    const stale = await O(w, "GET", "/mcp/authorize?request=" + c11.handle, { cookie });
    assert.equal(stale.status, 302); const nh = /request=(mcpr_[A-Za-z0-9_-]{43})/.exec(stale.headers.get("location"))[1];
    const page2 = await O(w, "GET", "/mcp/authorize?request=" + nh, { cookie });
    assert.equal(page2.status, 200); assert.match(page2.text, /Connect a Bot to CAD SI/);
    const csrf2 = keep(/name="csrf" value="([^"]+)"/.exec(page2.text)[1]);
    const ok2 = await decide(w, cookie, nh, csrf2, "allow");
    assert.equal(ok2.status, 303); const b2 = new URL(ok2.headers.get("location"));
    assert.equal(b2.searchParams.get("state"), "st-123", "the restarted request keeps the Bot's own state"); assert.ok(b2.searchParams.get("code"));
    // a request older than a day, or unknown, ends with a plain message
    Date.now = () => t1 + 25 * 3600 * 1000;
    const dead = await O(w, "GET", "/mcp/authorize?request=" + c11.handle, { cookie });
    assert.equal(dead.status, 400); assert.match(dead.text, /Start connecting again/);
  } finally { Date.now = realNow; }
  // a custom-scheme or loopback return address is allowed exactly too
  assert.equal(OAUTH.formActionFor("http://127.0.0.1:33418/callback"), "'self' http://127.0.0.1:33418");
  assert.equal(OAUTH.formActionFor("cursor://anysphere.cursor-mcp/oauth/callback"), "'self' cursor:");
  assert.equal(OAUTH.formActionFor("com.example.bot:/oauth"), "'self' com.example.bot:");
  ok("OAuth regression: sign-in then consent then Allow works with a browser-like POST; double GET and HEAD consume nothing; no form-action in the consent CSP (it would govern redirect hops); one use; ~10 minute lifetime");
}

// ---- O5. refresh rotation, reuse detection, revoke ----
{
  const w = await seeded();
  const cookie = await session(w, EMAIL_A);
  const { client, tokens } = await fullFlow(w, cookie);
  let r = await O(w, "POST", "/mcp/token", { form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id } });
  assert.equal(r.status, 200); keep(r.json.access_token); keep(r.json.refresh_token);
  assert.notEqual(r.json.refresh_token, tokens.refresh_token, "rotated"); assert.notEqual(r.json.access_token, tokens.access_token);
  const second = r.json;
  assert.equal((await mcp(w, second.access_token, "tools/list")).status, 200);
  assert.equal((await mcp(w, tokens.access_token, "tools/list")).status, 200, "the earlier access token lives until it expires");
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "refresh_token", refresh_token: second.refresh_token, client_id: "mcp_someoneelse" } })).status, 401);
  // reuse of the first refresh token ends the whole grant
  r = await O(w, "POST", "/mcp/token", { form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id } });
  assert.equal(r.json.error, "invalid_grant");
  assert.equal((await mcp(w, second.access_token, "tools/list")).status, 401, "reuse killed the newer access token");
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "refresh_token", refresh_token: second.refresh_token, client_id: client.client_id } })).json.error, "invalid_grant", "and the newer refresh token");
  assert.equal((await w.authStore.listMcpGrants(A))[0].active, false);
  // owner revoke (Settings → Agent tokens → Connected Bots) kills access and refresh at once
  const f2 = await fullFlow(w, cookie);
  const grantId = (await w.authStore.listMcpGrants(A)).find((g) => g.active).id;
  const ctx = { waitUntil() {} };
  const AUTHH = AUTH;
  let res = await AUTHH.handleAuth(new Request(ORIGIN + "/v1/auth/mcp-grants", { headers: { cookie } }), w.env, ctx, await AUTHH.webPerson(new Request(ORIGIN, { headers: { cookie } }), w.env));
  const listed = await res.json(); assert.ok(listed.grants.some((g) => g.id === grantId && g.name === "Test Bot"));
  const me = await AUTHH.webPerson(new Request(ORIGIN, { headers: { cookie } }), w.env);
  res = await AUTHH.handleAuth(new Request(ORIGIN + "/v1/auth/mcp-grants/" + grantId, { method: "DELETE", headers: { cookie, origin: "https://evil.example" } }), w.env, ctx, me);
  assert.equal(res.status, 403, "cross-site revoke refused");
  const meB = await AUTHH.webPerson(new Request(ORIGIN, { headers: { cookie: await session(w, EMAIL_B) } }), w.env);
  res = await AUTHH.handleAuth(new Request(ORIGIN + "/v1/auth/mcp-grants/" + grantId, { method: "DELETE", headers: { origin: ORIGIN } }), w.env, ctx, meB);
  assert.equal(res.status, 404, "another account can't revoke it");
  res = await AUTHH.handleAuth(new Request(ORIGIN + "/v1/auth/mcp-grants/" + grantId, { method: "DELETE", headers: { cookie, origin: ORIGIN } }), w.env, ctx, me);
  assert.equal(res.status, 204);
  assert.equal((await mcp(w, f2.tokens.access_token, "tools/list")).status, 401, "access token dead at once");
  assert.equal((await O(w, "POST", "/mcp/token", { form: { grant_type: "refresh_token", refresh_token: f2.tokens.refresh_token, client_id: f2.client.client_id } })).json.error, "invalid_grant", "refresh token dead at once");
  // client-side revocation (RFC 7009) ends the grant too
  const f3 = await fullFlow(w, cookie);
  r = await O(w, "POST", "/mcp/revoke", { form: { token: f3.tokens.refresh_token, client_id: f3.client.client_id } });
  assert.equal(r.status, 200);
  assert.equal((await mcp(w, f3.tokens.access_token, "tools/list")).status, 401);
  assert.equal((await O(w, "POST", "/mcp/revoke", { form: { token: "cadsi_mt_unknown" } })).status, 200, "unknown token: 200, nothing said");
  // a signed-out account's grant (account gone) stops: covered by liveGrant/person check; revoked agent token unaffected
  ok("OAuth: refresh rotation, wrong client refused, reuse ends the whole grant, owner revoke (same-origin, own account) and client revoke kill access and refresh at once");
}

// ---- O6. bearer agent tokens still work on /mcp; exports still off ----
{
  const w = await seeded();
  const r = await mcp(w, TOK_A, "tools/call", { name: "whoami", arguments: {} });
  assert.equal(r.status, 200); assert.equal(toolData(r).token_id, "agt_a");
  assert.equal((await mcp(w, TOK_B, "tools/call", { name: "read_document_source", arguments: { document_id: D.rail } })).json.result.isError, true);
  const tools = (await mcp(w, TOK_A, "tools/list")).json.result.tools.map((t) => t.name).join(" ");
  // share_project (owner-approved 2026-12-13) shares live documents inside CAD SI; it takes nothing off the server.
  assert.ok(!/export|download|step|mesh|share|trash|delete|restore/i.test(tools.replace("share_project", "")), "no export tools for OAuth or agent tokens (besides share_project)");
  const cookie = await session(w, EMAIL_A);
  const { tokens } = await fullFlow(w, cookie);
  const tools2 = (await mcp(w, tokens.access_token, "tools/list")).json.result.tools.map((t) => t.name).join(" ");
  assert.equal(tools2, tools, "a signed-in Bot gets exactly the agent tools");
  assert.ok(!w.cad.hits.some((h) => /export|step|mesh|package|share/i.test(h.p)), "no export route reached");
  ok("OAuth: bearer agent tokens unchanged on /mcp; OAuth Bots get the same tools; no export tools or export routes");
}

// ---- O6b. retries: orphan grants, JSON token body, wider preflight ----
{
  const w = await seeded();
  const client = await register(w);
  const cookie = await session(w, EMAIL_A);
  const { verifier, challenge } = pkce();
  // two Allows for the same Bot app where the Bot never came back for tokens: only the latest stays a connection
  let c = await toConsent(w, client, cookie, { challenge });
  assert.equal((await decide(w, cookie, c.handle, c.csrf, "allow")).status, 303);
  c = await toConsent(w, client, cookie, { challenge });
  const d = await decide(w, cookie, c.handle, c.csrf, "allow");
  assert.equal(d.status, 303);
  const grants = await w.authStore.listMcpGrants(A);
  assert.equal(grants.filter((g) => g.active).length, 1, "an unexchanged earlier Allow for the same Bot app is superseded");
  const code = keep(new URL(d.headers.get("location")).searchParams.get("code"));
  // a client that sends the token request as JSON still gets tokens
  const t = await O(w, "POST", "/mcp/token", { body: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier, resource: "https://cadsi.test/mcp/" } });
  assert.equal(t.status, 200, t.text); keep(t.json.access_token); keep(t.json.refresh_token);
  const pre = await O(w, "OPTIONS", "/mcp/token", { headers: { origin: "https://www.cursor.com", "access-control-request-method": "POST", "access-control-request-headers": "content-type, mcp-protocol-version, accept" } });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get("access-control-allow-headers"), /content-type/); assert.match(pre.headers.get("access-control-allow-headers"), /accept/);
  ok("OAuth retries: a used or expired link restarts on a fresh consent (never grants by itself); an unexchanged earlier Allow is superseded; JSON token bodies and the wider preflight work");
}

// ---- O7. nothing secret in logs ----
{
  const all = logged.join("\n");
  for (const s of secrets) assert.ok(!all.includes(s), "a token, code, CSRF value, session or request handle appeared in a log line");
  assert.ok(!/cadsi_(mt|mr|mc|ws|ag)_[A-Za-z0-9_-]{20}|mcpr_[A-Za-z0-9_-]{20}/.test(all), "no token-shaped value in logs");
  ok(`OAuth: no tokens, codes, CSRF values, sessions or request handles in logs (${secrets.size} secrets checked against ${logged.length} log lines)`);
}
