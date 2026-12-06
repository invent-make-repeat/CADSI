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
const LCAD = await bundle(path.join(root, "src", "library-cad.ts"), "lcad");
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


// ======================= Security class (src/doc-class.ts; MCP set_document_class and classification params) =======================
// Run: node test/doc_class_test.mjs (from studio-worker). Fakes only: local SQLite AuthStore, fake CAD, no network.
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


const call = async (w, token, name, args) => {
  const r = await mcp(w, token, "tools/call", { name, arguments: args });
  const c = r.json?.result?.content?.[0]?.text ?? "";
  let data = null; try { data = JSON.parse(c); } catch { /* text */ }
  return { status: r.status, isError: !!r.json?.result?.isError, text: c, data };
};
const audit = (w, id = null) => w.authStore.classAuditList(A, id);
const PART = (n) => `from steve import Model\n\nmodel = Model()\nmodel.box("b", ${n}, 1, 1)\nresult = model.result()\n`;

// ---- C1. set_document_class on a Part: the CAD server's class route, audited; get_document / read_document_source report it ----
{
  const w = await seeded();
  let r = await call(w, TOK_A, "get_document", { document_id: D.rail });
  assert.equal(r.data.classification, "unclassified", "no class chosen yet (counts as confidential)");
  r = await call(w, TOK_A, "set_document_class", { document_id: D.rail, classification: "internal" });
  assert.equal(r.isError, false, r.text); assert.equal(r.data.classification, "internal"); assert.equal(r.data.previous, "unclassified"); assert.equal(r.data.audited, true);
  assert.equal(w.cad.docs.get(D.rail).classification, "internal");
  const put = w.cad.hits.filter((h) => h.m === "PUT" && h.p === `/v1/documents/${D.rail}/classification`);
  assert.equal(put.length, 1, "through the CAD server's own class route"); assert.deepEqual(put[0].body, { classification: "internal" });
  assert.equal((await call(w, TOK_A, "get_document", { document_id: D.rail })).data.classification, "internal");
  const src = (await call(w, TOK_A, "read_document_source", { document_id: D.rail })).data;
  assert.equal(src.classification, "internal"); assert.equal(src.revision, 3);
  const log = await audit(w, D.rail);
  assert.equal(log.length, 1); assert.equal(log[0].actor, "agt_a"); assert.equal(log[0].before, "unclassified"); assert.equal(log[0].after, "internal"); assert.equal(log[0].via, "set_document_class"); assert.equal(log[0].target_kind, "document");
  ok("class: set_document_class goes through the CAD server's class route, is audited (token id, before, after), and get_document / read_document_source report the class");
}

// ---- C2. refusals: invalid class, both or neither id, another account's document, the CAD server's share check ----
{
  const w = await seeded();
  const before = JSON.stringify([...w.cad.docs.values()].map((d) => d.classification));
  for (const bad of ["secret", "Public", "pending", ""]) {
    const r = await call(w, TOK_A, "set_document_class", { document_id: D.rail, classification: bad });
    assert.equal(r.isError, true, bad);
  }
  assert.equal((await call(w, TOK_A, "set_document_class", { classification: "public" })).isError, true, "no id");
  assert.equal((await call(w, TOK_A, "set_document_class", { document_id: D.rail, page_id: "pgd_x", classification: "public" })).isError, true, "both ids");
  let r = await call(w, TOK_B, "set_document_class", { document_id: D.rail, classification: "public" });
  assert.equal(r.isError, true); assert.equal(r.data.detail.code, "not_found", "another account's document: the same 404");
  r = await call(w, TOK_A, "set_document_class", { document_id: D.other, classification: "public" });
  assert.equal(r.isError, true, "a workspace document outside A's library");
  assert.equal(JSON.stringify([...w.cad.docs.values()].map((d) => d.classification)), before, "nothing changed");
  assert.equal((await audit(w)).length, 0, "nothing audited");
  // the CAD server's own Internal <-> Public check (live share address) still applies
  Object.assign(w.cad.docs.get(D.caps), { classification: "internal", share_live: true });
  r = await call(w, TOK_A, "set_document_class", { document_id: D.caps, classification: "public" });
  assert.equal(r.isError, true); assert.equal(r.data.detail.code, "class_refused"); assert.match(r.data.detail.message, /share address/);
  assert.equal(w.cad.docs.get(D.caps).classification, "internal"); assert.equal((await audit(w)).length, 0);
  // the agent API route answers the same for HTTP callers
  const http = await w.call("POST", `/api/v1/agent/library/documents/${D.rail}/class`, { body: { classification: "confidential" } });
  assert.equal(http.status, 200); assert.equal(http.json.classification, "confidential");
  const get = await w.call("GET", `/api/v1/agent/library/documents/${D.rail}/class`);
  assert.equal(get.json.classification, "confidential"); assert.equal(get.json.pending, false);
  assert.equal((await w.call("POST", `/api/v1/agent/library/documents/${D.rail}/class`, { token: TOK_B, body: { classification: "public" } })).status, 404);
  ok("class: invalid levels, missing/duplicate ids, other accounts' and unlisted documents refused with nothing changed or audited; the CAD server's share check still decides Internal/Public; HTTP route same");
}

// ---- C3. classification when creating: create_document, absorb_source_folder, create_page_doc, write_library_file ----
{
  const w = await seeded();
  let r = await call(w, TOK_A, "create_document", { name: "Bracket", kind: "part", code: PART(2), classification: "internal" });
  assert.equal(r.isError, false, r.text); assert.equal(r.data.classification, "internal"); assert.equal(r.data.classification_set, true);
  const made = r.data.document.id;
  assert.equal(w.cad.docs.get(made).classification, "internal");
  assert.equal((await audit(w, made))[0].via, "create_document");
  // without a class: left for the owner to choose (pending, counts as confidential); nothing picks one
  r = await call(w, TOK_A, "create_document", { name: "No class", kind: "part", code: PART(3) });
  assert.equal(w.cad.docs.get(r.data.document.id).classification, "pending"); assert.equal(r.data.classification, undefined);
  // an invalid class creates nothing
  const count = w.cad.docs.size;
  r = await call(w, TOK_A, "create_document", { name: "Bad class", kind: "part", code: PART(4), classification: "top-secret" });
  assert.equal(r.isError, true); assert.equal(r.data.detail.code, "invalid_class"); assert.equal(w.cad.docs.size, count, "nothing created");
  // absorb a source folder with a class
  await call(w, TOK_A, "write_library_file", { path: "Src/hinge/main.py", text: PART(5) });
  r = await call(w, TOK_A, "absorb_source_folder", { folder: "Src/hinge", classification: "public" });
  assert.equal(r.isError, false, r.text); assert.equal(r.data.classification, "public");
  assert.equal(w.cad.docs.get(r.data.document.id).classification, "public"); assert.equal((await audit(w, r.data.document.id))[0].via, "absorb_source_folder");
  // a page doc with a class
  r = await call(w, TOK_A, "create_page_doc", { name: "Spec", files: [{ path: "index.html", text: "<!doctype html><title>Spec</title><p>hi</p>" }], classification: "confidential" });
  assert.equal(r.isError, false, r.text); assert.equal(r.data.classification_set, true); assert.equal(r.data.page_doc.classification, "confidential");
  const page = r.data.page_doc.id;
  assert.equal((await call(w, TOK_A, "get_page_doc", { page_id: page })).data.page_doc.classification, "confidential");
  assert.equal((await audit(w, page))[0].via, "create_page_doc");
  r = await call(w, TOK_A, "create_page_doc", { name: "Spec 2", files: [{ path: "index.html", text: "<!doctype html><title>x</title>" }], classification: "nope" });
  assert.equal(r.isError, true); assert.equal((await w.authStore.pageDocs(A)).length, 1, "invalid class: no page doc made");
  // a library file with a class: applied when the library sync absorbs it, audited with the token that asked (fresh world: only this file)
  {
  const w = makeWorld();
  r = await call(w, TOK_A, "write_library_file", { path: "NGP/New part.step", text: "step new", classification: "internal" });
  assert.equal(r.isError, false, r.text); assert.equal(r.data.classification.requested, "internal");
  assert.equal(w.cad.hits.length, 0, "the upload never wakes CAD");
  const hitsBefore = w.cad.hits.length;
  const sync = await LCAD.syncLibraryToCad(w.env, A, new Set());
  assert.deepEqual(sync.classified, [{ path: "NGP/New part.step", classification: "internal" }], JSON.stringify(sync));
  const newId = (await w.authStore.cadDocumentForPath(A, "NGP/New part.step")).document_id;
  assert.equal(w.cad.docs.get(newId).classification, "internal");
  const entry = (await audit(w, newId))[0]; assert.equal(entry.via, "write_library_file"); assert.equal(entry.actor, "agt_a");
  assert.equal((await w.authStore.libraryClassWanted(A)).length, 0, "applied once");
  assert.ok(w.cad.hits.length > hitsBefore);
  }
  assert.equal((await call(w, TOK_A, "write_library_file", { path: "x.step", text: "s", classification: "secret" })).isError, true, "invalid class refused at upload");
  ok("class: create_document, absorb_source_folder, create_page_doc and write_library_file take an optional class (invalid creates nothing; none leaves it unclassified); each set is audited");
}

// ---- C4. page docs: set_document_class with page_id; Reviewers can't; OAuth-signed-in Bots too ----
{
  const w = await seeded();
  const cookieA = await session(w, EMAIL_A); await session(w, EMAIL_B);
  // a folder owned by B and shared with A as an Editor: A can nest a page doc there
  await w.authStore.setCadOwner("f", "f-plain", B);
  w.ctx.storage.sql.exec("INSERT INTO folder_shares (folder_id, email, role, added_by, created_at, updated_at) VALUES ('f-plain', ?, 'editor', ?, 0, 0)", EMAIL_A, B);
  let r = await call(w, TOK_A, "create_page_doc", { name: "Shared spec", files: [{ path: "index.html", text: "<!doctype html><title>x</title>" }], folder_id: "f-plain" });
  assert.equal(r.isError, false, r.text); const page = r.data.page_doc.id;
  assert.equal(r.data.page_doc.classification, "unclassified");
  r = await call(w, TOK_A, "set_document_class", { page_id: page, classification: "internal" });
  assert.equal(r.isError, false, r.text); assert.equal(r.data.classification, "internal"); assert.equal(r.data.previous, "unclassified");
  // A becomes a Reviewer there: the class can't be changed any more
  w.ctx.storage.sql.exec("UPDATE folder_shares SET role = 'reviewer' WHERE folder_id = 'f-plain' AND email = ?", EMAIL_A);
  r = await call(w, TOK_A, "set_document_class", { page_id: page, classification: "public" });
  assert.equal(r.isError, true); assert.equal(r.data.detail.code, "reviewer");
  assert.equal((await w.authStore.pageDoc(A, page)).classification, "internal", "unchanged");
  assert.equal((await audit(w, page)).length, 1, "only the allowed change is audited");
  // B (a different account) can't reach A's page doc at all
  assert.equal((await call(w, TOK_B, "set_document_class", { page_id: page, classification: "public" })).data.detail.code, "not_found");
  // an OAuth-signed-in Bot sets a class like an agent token, and the audit names its connection
  const client = (await O(w, "POST", "/mcp/register", { body: { client_name: "Class Bot", redirect_uris: [REDIRECT] } })).json;
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32))), challenge = b64url(require_sha(verifier));
  const q = new URLSearchParams({ client_id: client.client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s" });
  const handle = new URL(ORIGIN + (await O(w, "GET", "/mcp/authorize?" + q)).headers.get("location")).searchParams.get("request");
  const csrf = /name="csrf" value="([^"]+)"/.exec((await O(w, "GET", "/mcp/authorize?request=" + handle, { cookie: cookieA })).text)[1];
  const code = new URL((await O(w, "POST", "/mcp/authorize", { cookie: cookieA, form: { request: handle, csrf, decision: "allow" }, headers: { origin: ORIGIN } })).headers.get("location")).searchParams.get("code");
  const tok = (await O(w, "POST", "/mcp/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier } })).json.access_token;
  r = await call(w, tok, "set_document_class", { document_id: D.design, classification: "internal" });
  assert.equal(r.isError, false, r.text);
  assert.ok((await audit(w, D.design))[0].actor.startsWith("grt_"), "audit names the Bot connection");
  ok("class: page docs via page_id; a Reviewer of the page doc's folder can't change it; other accounts get 404; OAuth Bots too, audited by connection");
}

// ---- C5. no tokens in logs ----
{
  assert.ok(!logged.some((l) => /cadsi_(ag|mt|mr|mc|ws)_[A-Za-z0-9_-]{20}/.test(l)), "no token in logs");
  assert.ok(logged.some((l) => l.includes('"kind":"class-change"')), "class changes are logged (without tokens)");
  ok(`class: no tokens in logs (${logged.length} log lines)`);
}
