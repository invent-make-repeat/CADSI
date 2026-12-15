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


// ======================= MCP (src/mcp.ts) =======================
// Run: node test/mcp_test.mjs (from studio-worker). Fakes only: no token, no network, no production.
const logged = [];
for (const k of ["log", "info", "warn", "error", "debug"]) { const orig = console[k]; console[k] = (...a) => { logged.push(a.map(String).join(" ")); if (k === "log" && String(a[0]).startsWith("ok -")) orig(...a); }; }
const PART = (n, extra = "") => `from steve import Model\n${extra}\nmodel = Model()\nmodel.box("b", ${n}, 1, 1)\nresult = model.result()\n`;
let rpcId = 0;
const mcp = async (w, method, params, { token = TOK_A, raw, httpMethod = "POST", notification = false } = {}) => {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (token) headers.authorization = "Bearer " + token;
  const msg = notification ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id: ++rpcId, method, params };
  const init = { method: httpMethod, headers };
  if (httpMethod === "POST") init.body = raw ?? JSON.stringify(msg);
  const res = await MCP.handleMcp(new Request("https://cadsi.test/mcp", init), w.env);
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* none */ }
  return { status: res.status, json: j, text, headers: res.headers };
};
const tool = async (w, name, args, opts) => {
  const r = await mcp(w, "tools/call", { name, arguments: args }, opts);
  const content = r.json?.result?.content ?? [];
  const first = content[0]?.text ?? "";
  let data = null; try { data = JSON.parse(first); } catch { /* text */ }
  return { ...r, isError: !!r.json?.result?.isError, text0: first, data, content };
};

// ---- M1. 401 without a token, before anything else ----
{
  const w = await seeded();
  for (const [what, opts] of [["POST no token", { token: null }], ["GET no token", { token: null, httpMethod: "GET" }], ["DELETE no token", { token: null, httpMethod: "DELETE" }],
    ["malformed token", { token: "not-a-token" }], ["unknown token", { token: "cadsi_ag_" + "Z".repeat(43) }]]) {
    const r = await mcp(w, "initialize", { protocolVersion: "2025-06-18" }, opts);
    assert.equal(r.status, 401, what); assert.match(r.headers.get("www-authenticate") ?? "", /^Bearer realm="cadsi"/, what);
  }
  const r = await tool(w, "list_documents", {}, { token: "cadsi_ag_" + "Z".repeat(43) });
  assert.equal(r.status, 401, "tools/call with an unknown token is 401");
  assert.equal(w.cad.hits.length, 0, "nothing reached CAD");
  assert.equal((await mcp(w, "x", {}, { token: "cadsi_ag_" + "Z".repeat(43), raw: "{}" })).status, 401, "bad body + unknown token is 401");
  assert.equal((await mcp(w, "x", {}, { token: "cadsi_ag_" + "Z".repeat(43), raw: "{nope" })).status, 401, "unparsable body + unknown token is 401");
  const rl = await mcp(w, "tools/list", {}, { token: TOK_RL });
  assert.equal(rl.status, 429, "rate limit applies to MCP too");
  ok("MCP: 401 without a valid token (POST, GET, DELETE, malformed, unknown, tools/call), 429 when rate limited, CAD untouched");
}

// ---- M2. handshake, tool list, GET ----
{
  const w = await seeded();
  let r = await mcp(w, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(r.status, 200); assert.equal(r.json.result.protocolVersion, "2025-06-18"); assert.equal(r.json.result.serverInfo.name, "cadsi-studio");
  assert.ok(r.json.result.capabilities.tools); assert.match(r.json.result.instructions, /expected_revision/);
  r = await mcp(w, "initialize", { protocolVersion: "1999-01-01" }); assert.equal(r.json.result.protocolVersion, "2025-06-18", "unknown version -> latest");
  r = await mcp(w, "notifications/initialized", {}, { notification: true }); assert.equal(r.status, 202);
  r = await mcp(w, "ping", {}); assert.deepEqual(r.json.result, {});
  r = await mcp(w, "tools/list", {});
  const names = r.json.result.tools.map((t) => t.name);
  for (const n of ["whoami", "list_library_files", "read_library_file", "write_library_file", "absorb_source_folder", "list_documents", "list_folders", "get_document", "read_document_source", "create_document", "update_document_source", "update_linked_pins", "rename_document", "move_document", "create_folder", "resolve_links", "list_document_docs", "read_document_doc", "write_document_docs", "list_page_docs", "get_page_doc", "read_page_doc_file", "create_page_doc", "update_page_doc", "list_comments", "add_comment", "resolve_comment"]) assert.ok(names.includes(n), n);
  for (const t of r.json.result.tools) { assert.ok(t.description.length > 20, t.name); assert.equal(t.inputSchema.type, "object", t.name); assert.ok(t.annotations, t.name); }
  assert.equal(r.json.result.tools.find((t) => t.name === "update_document_source").inputSchema.required.includes("expected_revision"), true);
  const pinsTool = r.json.result.tools.find((t) => t.name === "update_linked_pins");
  assert.equal(pinsTool.inputSchema.required.includes("expected_revision"), true);
  assert.equal(pinsTool.inputSchema.required.includes("pins"), true);
  assert.match(pinsTool.description, /build always runs/);
  r = await mcp(w, "tools/list", {}, { httpMethod: "GET" }); assert.equal(r.status, 405); assert.equal(r.headers.get("allow"), "POST");
  r = await mcp(w, "nope/what", {}); assert.equal(r.json.error.code, -32601);
  r = await mcp(w, "tools/call", { name: "no_such_tool", arguments: {} }); assert.equal(r.json.error.code, -32602);
  r = await mcp(w, "x", {}, { raw: "{not json" }); assert.equal(r.status, 400); assert.equal(r.json.error.code, -32700);
  ok("MCP: initialize (version negotiation, instructions), initialized notification 202, ping, tools/list with descriptions/schemas/annotations, GET 405, unknown method/tool, parse error");
}

// ---- M3. happy path: read, create, update with expected_revision and build results ----
{
  const w = await seeded();
  let r = await tool(w, "whoami", {});
  assert.equal(r.isError, false); assert.equal(r.data.account, A); assert.equal(r.data.token_id, "agt_a"); assert.ok(!r.text0.includes("cadsi_ag_"), "never echoes the token");
  r = await tool(w, "list_documents", {});
  assert.equal(r.isError, false); const ids = r.data.documents.map((d) => d.id);
  assert.ok(ids.includes(D.rail) && ids.includes(D.design)); assert.ok(!ids.includes(D.bpart), "B's document not listed");
  r = await tool(w, "read_document_source", { document_id: D.design });
  assert.equal(r.isError, false, r.text0); assert.equal(r.data.source.files["params.py"], "w = 1\n", "parameters come with the source"); assert.ok(r.data.source.code.includes("design.revolute"));
  r = await tool(w, "list_folders", {}); assert.ok(r.data.folders.some((f) => f.id === "f-lib-a")); assert.ok(!r.data.folders.some((f) => f.id === "f-lib-b"), "B's folders hidden");
  // create: success returns the build
  r = await tool(w, "create_document", { name: "MCP Spacer", kind: "part", code: PART(5), folder_path: "Agent library/Rails", message: "from a Bot" });
  assert.equal(r.isError, false, r.text0); assert.equal(r.data.created, true); assert.equal(r.data.build.status, "succeeded");
  const nid = r.data.document.id; assert.equal(w.cad.docs.get(nid).folder_id, "f-sub-a");
  // create: build failure comes back as a tool error with problems; nothing is created
  const n0 = w.cad.docs.size;
  r = await tool(w, "create_document", { name: "MCP Broken", kind: "part", code: PART(5, "# BUILD_FAIL") });
  assert.equal(r.isError, true); assert.equal(r.data.detail.code, "build_failed"); assert.ok(Array.isArray(r.data.detail.problems) && r.data.detail.problems.length > 0); assert.equal(w.cad.docs.size, n0);
  // update: expected_revision is required by the tool, checked by the API
  r = await tool(w, "update_document_source", { document_id: nid, code: PART(6) });
  assert.equal(r.isError, true); assert.match(r.text0, /expected_revision/);
  r = await tool(w, "update_document_source", { document_id: nid, code: PART(6), expected_revision: 7 });
  assert.equal(r.isError, true); assert.equal(w.cad.docs.get(nid).revision, 1, "stale revision changes nothing");
  r = await tool(w, "update_document_source", { document_id: nid, code: PART(6), expected_revision: 1, message: "wider" });
  assert.equal(r.isError, false, r.text0); assert.equal(w.cad.docs.get(nid).revision, 2); assert.equal(r.data.build.status, "succeeded"); assert.equal(w.cad.docs.get(nid).code, PART(6));
  // pin-only: expected_revision required; latest bumps rail when the origin moved
  r = await tool(w, "update_linked_pins", { document_id: D.design, pins: "latest" });
  assert.equal(r.isError, true); assert.match(r.text0, /expected_revision/);
  w.cad.docs.get(D.rail).revision = 5;
  r = await tool(w, "update_linked_pins", { document_id: D.design, pins: "latest", expected_revision: 1 });
  assert.equal(r.isError, false, r.text0); assert.equal(w.cad.docs.get(D.design).revision, 2);
  assert.equal(w.cad.docs.get(D.design).links.rail.revision, 5); assert.equal(r.data.build.status, "succeeded"); assert.equal(r.data.rebuild, true);
  r = await tool(w, "update_linked_pins", { document_id: D.design, pins: { rail: 2 }, expected_revision: 2 });
  assert.equal(r.isError, false, r.text0); assert.equal(w.cad.docs.get(D.design).links.rail.revision, 2);
  // library files and docs
  r = await tool(w, "write_library_file", { path: "Bot/notes/readme.md", text: "# hello\n" }); assert.equal(r.isError, false, r.text0);
  r = await tool(w, "read_library_file", { path: "Bot/notes/readme.md" }); assert.equal(r.text0, "# hello\n");
  r = await tool(w, "list_library_files", { prefix: "Bot/" }); assert.ok(JSON.stringify(r.data).includes("Bot/notes/readme.md"));
  r = await tool(w, "write_document_docs", { document_id: D.rail, files: { "nodes/rail.md": "---\ntype: design\n---\nRail.\n" } }); assert.equal(r.isError, false, r.text0);
  r = await tool(w, "read_document_doc", { document_id: D.rail, path: "nodes/rail.md" }); assert.match(r.text0, /type: design/);
  r = await tool(w, "write_document_docs", { document_id: D.rail, files: { "nodes/bad.md": "no front matter" } }); assert.equal(r.isError, true); assert.equal(r.data.detail.code, "docs_rejected");
  ok("MCP: whoami, list/read source+params, folders, create (build ok / build_failed with problems, nothing made), update needs and honors expected_revision, library file write/read/list, docs write/read/reject");
}

// ---- M4. one library's token can't touch another's; shared or foreign documents stay out of reach ----
{
  const w = await seeded();
  const before = docState(w);
  let r = await tool(w, "read_document_source", { document_id: D.rail }, { token: TOK_B });
  assert.equal(r.isError, true); assert.equal(r.status, 200); assert.ok(!r.text0.includes("NGP Acc Rail"), "no names leak");
  r = await tool(w, "update_document_source", { document_id: D.rail, code: PART(9), expected_revision: 3 }, { token: TOK_B }); assert.equal(r.isError, true);
  r = await tool(w, "update_linked_pins", { document_id: D.design, pins: "latest", expected_revision: 1 }, { token: TOK_B }); assert.equal(r.isError, true);
  r = await tool(w, "write_document_docs", { document_id: D.rail, files: { "nodes/x.md": "---\ntype: design\n---\n" } }, { token: TOK_B }); assert.equal(r.isError, true);
  r = await tool(w, "rename_document", { document_id: D.rail, name: "pwned" }, { token: TOK_B }); assert.equal(r.isError, true);
  r = await tool(w, "read_document_source", { document_id: D.bpart }); assert.equal(r.isError, true, "A can't read B's (even if B shared it in the app, the token reaches only A's own library)");
  r = await tool(w, "read_document_source", { document_id: D.other }); assert.equal(r.isError, true, "a document in the workspace that isn't in A's library is out of reach");
  r = await tool(w, "read_library_file", { path: "B/B part.step" }); assert.equal(r.isError, true, "B's files aren't in A's library");
  r = await tool(w, "read_library_file", { path: "../" + B + "/B/B part.step" }); assert.equal(r.isError, true, "no path escape");
  assert.equal(docState(w), before, "nothing changed");
  ok("MCP: a token works on its own library only: foreign/shared/unlisted documents, files and path escapes refused, nothing changed");
}

// ---- M5. limits and exports ----
{
  const w = await seeded();
  const files = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`components/c${i}.py`, "x = 1\n"]));
  let r = await tool(w, "create_document", { name: "Too many", kind: "part", code: PART(1), files });
  assert.equal(r.isError, true); assert.equal(r.data.detail.code, "invalid_source");
  r = await tool(w, "update_document_source", { document_id: D.rail, code: "x".repeat(7 * 1024 * 1024), expected_revision: 3 });
  assert.equal(r.isError, true, "over the source size cap");
  r = await mcp(w, "tools/call", { name: "write_library_file", arguments: { path: "big.txt", text: "x".repeat(10 * 1024 * 1024) } });
  assert.equal(r.status, 413, "MCP body cap");
  r = await mcp(w, "tools/list", {});
  const names = r.json.result.tools.map((t) => t.name).join(" ");
  // share_project (owner-approved 2026-12-13) shares live documents inside CAD SI; it takes nothing off the server.
  assert.ok(!/export|download|step|mesh|stl|share|trash|delete|restore/i.test(names.replace("share_project", "")), "no export, download, share, delete or Trash tools (besides share_project)");
  for (const t of MCP.TOOLS) {
    const args = { document_id: D.rail, page_id: "p", path: "a/b.md", folder: "f", name: "n", code: "c", text: "t", files: [], expected_revision: 1, classification: "internal", pins: "latest", density_kg_m3: 1000, body: "b", comment_id: "c", email: "person@example.invalid", prompt: "p", feedback_id: "11111111-1111-4111-8111-111111111111", product_id: D.rail, emails: ["person@example.invalid"], role: "reviewer" };
    if (t.name === "set_document_class") delete args.page_id;
    const c = t.call(args);
    assert.ok(typeof c === "object" && (c.path.startsWith("/api/v1/agent/library") || c.path.startsWith("/api/v1/agent/feedback") || c.path === "/api/v1/agent/token"), t.name + " stays on the agent API");
  }
  assert.ok(!w.cad.hits.some((h) => /export|step|mesh|package|share/i.test(h.p)), "no export route reached");
  ok("MCP: 200-file and source-size limits, 9 MiB body cap, no export/download/delete/Trash tools, every tool maps onto the agent API");
}

// ---- M6. never logs a token ----
assert.ok(!logged.some((l) => l.includes("cadsi_ag_")), "no token in any log line");
ok("MCP: no token in logs (" + logged.length + " log lines checked)");
console.log(`\n${passed} passed`);
