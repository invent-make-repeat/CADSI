// Unit test for the agent API's absorbed-document routes (src/library-docs.ts) and the file-delete reply (src/library.ts).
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

// ---- 1. auth and routing ----
{
  const w = await seeded();
  assert.equal((await w.call("GET", P, { token: null })).status, 401);
  assert.equal((await w.call("GET", P, { token: "cadsi_ag_" + "Z".repeat(43) })).status, 401);
  assert.equal((await w.call("DELETE", `${P}/${D.rail}`, { token: null })).status, 401);
  assert.equal((await w.call("POST", P, { body: {} })).status, 400, "POST on the collection creates from source (STE-47); an empty body is refused before CAD");
  assert.equal((await w.call("PUT", `${P}/${D.rail}`, { body: {} })).status, 405);
  assert.equal((await w.call("GET", `${P}/${D.rail}/rename`)).status, 405);
  assert.equal((await w.call("GET", `${P}/${D.rail}/components`)).status, 404, "unknown sub-route");
  assert.equal((await w.call("POST", `${P}/${D.rail}/source`, { body: {} })).status, 405);
  assert.equal((await w.call("GET", `${P}/${D.rail}/revisions`)).status, 405);
  assert.equal((await w.call("GET", `${P}/${D.design}/pins`)).status, 405);
  assert.equal((await w.call("GET", `/api/v1/agent/library/links/resolve`)).status, 405);
  assert.equal((await w.call("GET", `/api/v1/agent/library/links/resolve`, { token: null })).status, 401);
  assert.equal((await w.call("GET", `${P}/not-a-uuid`)).status, 404);
  assert.equal(w.cad.hits.length, 0);
  ok("token required; unknown/unsupported routes refused without touching CAD");
}

// ---- 2. list: includes documents whose file was deleted; does not wake CAD; refresh does ----
{
  const w = await seeded();
  let r = await w.call("GET", P);
  assert.equal(r.status, 200);
  assert.equal(r.json.documents.length, 3, "only account A's three absorbed documents (not B's, not unabsorbed)");
  assert.equal(r.json.woke_cad, false);
  assert.equal(w.cad.hits.length, 0, "listing records does not reach CAD");
  const byName = Object.fromEntries(r.json.documents.map((d) => [d.name, d]));
  assert.equal(byName["NGP Acc Rail revJ"].kind, "part"); assert.equal(byName["NGP Acc Rail revJ"].revision, 3);
  assert.equal(byName["NGP Acc Rail revJ"].file.path, "NGP/NGP Acc Rail revJ.step"); assert.equal(byName["NGP Acc Rail revJ"].file.exists, true);
  assert.equal(byName["NGP Acc Rail revJ End Caps"].name_from, "file_name", "unnamed record falls back to the file name and says so");
  assert.equal(byName["NGP Assembly"].kind, "design");
  assert.ok(!r.text.includes(D.bpart) && !r.text.includes("B part"), "another account's document never appears");
  // delete the files through the agent API: the documents stay in the list, with file.exists false
  for (const p of ["NGP/NGP%20Acc%20Rail%20revJ.step", "NGP/NGP%20Acc%20Rail%20revJ%20End%20Caps.step", "NGP/Assembly.step"]) {
    const d = await w.call("DELETE", "/api/v1/agent/library/files/" + p);
    assert.equal(d.status, 200);
  }
  assert.equal((await w.call("GET", "/api/v1/agent/library")).json.files.some((f) => f.path.startsWith("NGP/")), false, "file list no longer has the NGP files");
  r = await w.call("GET", P);
  assert.equal(r.json.documents.length, 3, "documents remain listed after their files were deleted");
  assert.ok(r.json.documents.every((d) => d.file && d.file.exists === false && d.file.path.startsWith("NGP/") && d.state === "present"));
  assert.equal(w.cad.hits.length, 0, "still no CAD request");
  // refresh=1 asks CAD (paged), updates records
  w.cad.docs.get(D.caps).name = "NGP Acc Rail revJ End Caps (renamed in app)";
  r = await w.call("GET", P + "?refresh=1");
  assert.equal(r.json.woke_cad, true);
  assert.equal(w.cad.hits.filter((h) => h.p === "/v1/documents").length, 2, "130+ filler documents are paged (100 per call)");
  assert.ok(r.json.documents.some((d) => d.name === "NGP Acc Rail revJ End Caps (renamed in app)" && d.checked.source === "cad"));
  assert.ok(w.cad.hits.every((h) => h.m === "GET"), "refresh only reads");
  assert.equal((await w.call("GET", P)).json.documents.find((d) => d.id === D.caps).name, "NGP Acc Rail revJ End Caps (renamed in app)", "refresh is remembered");
  w.cad.docs.get(D.rail).deleted_at = "x"; w.cad.docs.delete(D.design);
  r = await w.call("GET", P + "?refresh=1");
  assert.equal(r.json.documents.find((d) => d.id === D.rail).state, "in_trash");
  assert.equal(r.json.documents.find((d) => d.id === D.design).state, "missing");
  ok("list covers documents whose file was deleted; records-only does not wake CAD; refresh=1 does and says so; paging; trash/missing states");
}

// ---- 3. file delete reply ----
{
  const w = await seeded();
  const before = docState(w);
  let r = await w.call("DELETE", "/api/v1/agent/library/files/NGP/NGP%20Acc%20Rail%20revJ.step");
  assert.equal(r.status, 200);
  assert.equal(r.json.deleted, true);
  assert.equal(r.json.absorbed_document.removed, false);
  assert.equal(r.json.absorbed_document.status, "still_there");
  assert.equal(r.json.absorbed_document.id, D.rail); assert.equal(r.json.absorbed_document.kind, "part");
  assert.match(r.json.absorbed_document.message, /NOT deleted and is still there/);
  assert.equal(w.cad.hits.length, 0, "file delete never calls CAD");
  assert.equal(docState(w), before, "no document changed");
  assert.equal((await w.call("GET", "/api/v1/agent/library/files/NGP/NGP%20Acc%20Rail%20revJ.step")).status, 404, "the file is gone");
  // a never-absorbed file keeps the old 204
  r = await w.call("DELETE", "/api/v1/agent/library/files/Misc/plain.step");
  assert.equal(r.status, 204); assert.equal(r.headers.get("x-cadsi-absorbed-document"), "none");
  assert.equal((await w.call("DELETE", "/api/v1/agent/library/files/Misc/plain.step")).status, 404);
  // document already in trash, then its file deleted: the reply says so
  assert.equal((await w.call("DELETE", `${P}/${D.caps}`)).status, 200);
  r = await w.call("DELETE", "/api/v1/agent/library/files/NGP/NGP%20Acc%20Rail%20revJ%20End%20Caps.step");
  assert.equal(r.status, 200); assert.equal(r.json.absorbed_document.status, "in_trash"); assert.equal(r.json.absorbed_document.removed, false);
  // another account cannot delete A's file
  assert.equal((await w.call("DELETE", "/api/v1/agent/library/files/NGP/Assembly.step", { token: TOK_B })).status, 404);
  ok("file delete says the absorbed document is still there / in trash and never deletes it; unabsorbed file stays 204");
}

// ---- 4. rename ----
{
  const w = await seeded();
  const others = without(w, D.rail);
  let r = await w.call("POST", `${P}/${D.rail}/rename`, { body: { name: "NGP Acc Rail revK" } });
  assert.equal(r.status, 200); assert.equal(r.json.changed, true); assert.equal(r.json.previous_name, "NGP Acc Rail revJ");
  assert.equal(r.json.document.name, "NGP Acc Rail revK"); assert.equal(r.json.document.revision, 4);
  assert.equal(without(w, D.rail), others, "no other document changed");
  const puts = w.cad.hits.filter((h) => h.m === "PUT");
  assert.equal(puts.length, 1); assert.equal(puts[0].p, `/v1/documents/${D.rail}`);
  assert.equal(puts[0].body.code, "code-NGP Acc Rail revJ", "source (code/files/links) is unchanged by a rename");
  assert.equal(w.cad.hits.filter((h) => !["GET"].includes(h.m)).length, 1, "the only write is that one PUT");
  assert.equal((await w.call("GET", `${P}/${D.rail}`)).json.document.name, "NGP Acc Rail revK", "list/get show the new name");
  // same name: no change; bad names; guards
  w.cad.hits.length = 0;
  assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { body: { name: "NGP Acc Rail revK" } })).json.changed, false);
  for (const bad of [{}, { name: "" }, { name: "   " }, { name: "x".repeat(121) }, { name: "a\nb" }, { name: 5 }]) assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { body: bad })).status, 400);
  assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { body: { name: "Z", expected_name: "something else" } })).status, 409);
  assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { body: { name: "Z", expected_revision: 1 } })).status, 409);
  assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { body: "not json" })).status, 400);
  assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { body: { name: "Z" }, headers: { "content-type": "text/plain" } })).status, 415);
  assert.equal(w.cad.hits.filter((h) => h.m !== "GET").length, 0, "none of those wrote");
  assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { body: { name: "Z" } })).status, 200);
  assert.equal(w.cad.hits.filter((h) => h.m !== "GET").length, 1, "only the last, valid rename wrote");
  // not yours: another account's document, an unabsorbed document, and an unknown id: same 404, no CAD call
  w.cad.hits.length = 0;
  for (const target of [D.bpart, D.other, id(999)]) {
    r = await w.call("POST", `${P}/${target}/rename`, { body: { name: "Hijack" } });
    assert.equal(r.status, 404); assert.equal(r.json.detail.code, "not_found");
  }
  assert.equal((await w.call("POST", `${P}/${D.rail}/rename`, { token: TOK_B, body: { name: "Hijack" } })).status, 404, "B cannot rename A's");
  assert.equal(w.cad.hits.length, 0, "refused before CAD");
  assert.equal(w.cad.docs.get(D.bpart).name, "B part"); assert.equal(w.cad.docs.get(D.other).name, "Someone's own part");
  ok("rename: one document, new revision, no other change; invalid/guarded/foreign requests refused");
}

// ---- 5. rename of a trashed doc / conflict / document gone ----
{
  const w = await seeded();
  w.cad.docs.get(D.caps).deleted_at = "x";
  let r = await w.call("POST", `${P}/${D.caps}/rename`, { body: { name: "new" } });
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "in_trash");
  w.cad.docs.delete(D.design);
  r = await w.call("POST", `${P}/${D.design}/rename`, { body: { name: "new" } });
  assert.equal(r.status, 404); assert.equal(r.json.detail.code, "document_gone");
  assert.equal((await w.call("GET", `${P}/${D.design}`)).json.document.state, "missing");
  assert.equal(w.cad.hits.filter((h) => h.m !== "GET").length, 0);
  // revision changes between the snapshot and the PUT: CAD answers 409, we refuse and say so
  const stub = w.env.CAD.getByName();
  const real = stub.fetch;
  stub.fetch = async (req) => { if (req.method === "PUT") w.cad.docs.get(D.rail).revision += 1; return real(req); };
  r = await w.call("POST", `${P}/${D.rail}/rename`, { body: { name: "new" } });
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "changed");
  assert.equal(w.cad.docs.get(D.rail).name, "NGP Acc Rail revJ");
  ok("rename refuses a trashed, vanished or concurrently changed document");
}

// ---- 6. move ----
{
  const w = await seeded();
  const others = without(w, D.rail);
  let r = await w.call("POST", `${P}/${D.rail}/move`, { body: { folder_id: "f-sub-a" } });
  assert.equal(r.status, 200); assert.equal(r.json.changed, true); assert.equal(r.json.document.folder.path, "Agent library/Rails");
  assert.equal(w.cad.docs.get(D.rail).folder_id, "f-sub-a");
  assert.equal(without(w, D.rail), others, "no other document moved");
  const writes = w.cad.hits.filter((h) => h.m !== "GET");
  assert.deepEqual(writes.map((h) => h.p), [`/v1/documents/${D.rail}/folder`]);
  // by path, back; same folder; root
  r = await w.call("POST", `${P}/${D.rail}/move`, { body: { folder_path: "Agent library" } });
  assert.equal(r.json.changed, true); assert.equal(w.cad.docs.get(D.rail).folder_id, "f-lib-a");
  assert.equal((await w.call("POST", `${P}/${D.rail}/move`, { body: { folder_path: "Agent library" } })).json.changed, false);
  r = await w.call("POST", `${P}/${D.rail}/move`, { body: { folder_id: null } });
  assert.equal(r.json.changed, true); assert.equal(w.cad.docs.get(D.rail).folder_id, null); assert.equal(r.json.document.folder, null);
  assert.equal((await w.call("POST", `${P}/${D.rail}/move`, { body: { folder_id: "f-plain" } })).status, 200, "a plain folder of the workspace is fine");
  // refused: another account's library folder (and anything in it), unknown, malformed, ambiguous, both/neither
  w.cad.hits.length = 0;
  const before = docState(w);
  for (const body of [{ folder_id: "f-lib-b" }, { folder_id: "f-sub-b" }, { folder_id: "nope" }, { folder_id: 7 }, { folder_path: "Nope" }, { folder_path: "Agent library/Secret" }, { folder_path: "a//b" },
    {}, { folder_id: "f-plain", folder_path: "Mine" }]) {
    r = await w.call("POST", `${P}/${D.rail}/move`, { body });
    assert.ok(r.status === 400 || r.status === 404, JSON.stringify(body) + " -> " + r.status);
  }
  assert.equal(w.cad.hits.filter((h) => h.m !== "GET").length, 0); assert.equal(docState(w), before);
  // foreign / unabsorbed documents
  for (const target of [D.bpart, D.other]) assert.equal((await w.call("POST", `${P}/${target}/move`, { body: { folder_id: "f-plain" } })).status, 404);
  assert.equal((await w.call("POST", `${P}/${D.design}/move`, { token: TOK_B, body: { folder_id: "f-plain" } })).status, 404);
  assert.equal(docState(w), before);
  // trashed
  w.cad.docs.get(D.caps).deleted_at = "x";
  assert.equal((await w.call("POST", `${P}/${D.caps}/move`, { body: { folder_id: "f-plain" } })).json.detail.code, "in_trash");
  // folder list: never B's library folder or what is in it
  r = await w.call("GET", P + "/folders");
  const ids = r.json.folders.map((f) => f.id);
  assert.deepEqual(ids.sort(), ["f-lib-a", "f-plain", "f-sub-a"]);
  ok("move: exactly one document, by id or path, root allowed; foreign/unknown/ambiguous folders and documents refused");
}

// ---- 6b. make a folder (inside the account's own library folder only) ----
{
  const w = await seeded();
  const P = "/api/v1/agent/library/documents";
  let r = await w.call("POST", P + "/folders", { body: { name: "cadsi" } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.folder.parent_id, "f-lib-a"); assert.equal(r.json.folder.path, "Agent library/cadsi");
  const made = r.json.folder.id;
  r = await w.call("POST", P + "/folders", { body: { name: "cadsi" } });
  assert.equal(r.status, 200); assert.equal(r.json.created, false); assert.equal(r.json.folder.id, made);
  r = await w.call("POST", P + "/folders", { body: { name: "deeper", parent_path: "Agent library/Rails" } });
  assert.equal(r.status, 201); assert.equal(r.json.folder.parent_id, "f-sub-a");
  for (const body of [{ name: "x", parent_id: "f-plain" }, { name: "x", parent_id: null }]) assert.equal((await w.call("POST", P + "/folders", { body })).json.detail.code, "outside_library");
  assert.equal((await w.call("POST", P + "/folders", { body: { name: "x", parent_id: "f-sub-b" } })).status, 404);
  for (const name of ["", "a/b", "x".repeat(81), 5]) assert.equal((await w.call("POST", P + "/folders", { body: { name } })).json.detail.code, "invalid_name");
  r = await w.call("POST", P + "/folders", { token: TOK_B, body: { name: "cadsi" } });
  assert.equal(r.status, 201); assert.equal(r.json.folder.parent_id, "f-lib-b");
  r = await w.call("POST", `${P}/${D.rail}/move`, { body: { folder_path: "Agent library/cadsi" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  ok("folders: made only inside the token's own library folder, existing name reused, bad names refused, documents can move in");
}

// ---- 7. delete ----
{
  const w = await seeded();
  const others = without(w, D.caps);
  let r = await w.call("DELETE", `${P}/${D.caps}`);
  assert.equal(r.status, 200); assert.equal(r.json.deleted, true); assert.equal(r.json.document.state, "in_trash"); assert.equal(r.json.library_file, "not touched");
  assert.ok(w.cad.docs.get(D.caps).deleted_at);
  assert.equal(without(w, D.caps), others, "no other document changed");
  const writes = w.cad.hits.filter((h) => h.m !== "GET");
  assert.equal(writes.length, 1); assert.deepEqual(writes[0].body, { ids: [D.caps] });
  assert.equal((await w.call("GET", "/api/v1/agent/library/files/NGP/NGP%20Acc%20Rail%20revJ%20End%20Caps.step")).status, 200, "the library file is untouched");
  assert.equal((await w.call("GET", `${P}/${D.caps}`)).json.document.state, "in_trash");
  r = await w.call("DELETE", `${P}/${D.caps}`);
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "already_in_trash");
  // in use: D.design links D.rail
  const before = docState(w);
  r = await w.call("DELETE", `${P}/${D.rail}`);
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "in_use"); assert.equal(r.json.detail.used_by[0].name, "NGP Assembly");
  assert.equal(docState(w), before);
  r = await w.call("DELETE", `${P}/${D.rail}`, { body: { allow_in_use: true } });
  assert.equal(r.status, 200); assert.ok(w.cad.docs.get(D.rail).deleted_at);
  assert.ok(!w.cad.docs.get(D.design).deleted_at && w.cad.docs.get(D.design).revision === 1, "the design that linked it is untouched");
  // guards, foreign, unabsorbed, gone
  assert.equal((await w.call("DELETE", `${P}/${D.design}`, { body: { expected_name: "other" } })).status, 409);
  assert.equal((await w.call("DELETE", `${P}/${D.design}`, { token: TOK_B })).status, 404);
  for (const target of [D.bpart, D.other, id(999)]) assert.equal((await w.call("DELETE", `${P}/${target}`)).status, 404);
  assert.ok(!w.cad.docs.get(D.bpart).deleted_at && !w.cad.docs.get(D.other).deleted_at && !w.cad.docs.get(D.design).deleted_at);
  w.cad.docs.delete(D.design);
  assert.equal((await w.call("DELETE", `${P}/${D.design}`)).json.detail.code, "document_gone");
  ok("delete: moves exactly one document to Trash, library file untouched; in-use/guard/foreign/unabsorbed/gone refused");
}

// ---- 8. lock ----
{
  const w = await seeded();
  assert.equal(await w.authStore.cadLock(A, true), true);
  const r = await w.call("DELETE", `${P}/${D.caps}`);
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "busy");
  assert.equal(w.cad.hits.length, 0); assert.ok(!w.cad.docs.get(D.caps).deleted_at);
  await w.authStore.cadLock(A, false);
  assert.equal((await w.call("DELETE", `${P}/${D.caps}`)).status, 200);
  assert.equal(await w.authStore.cadLock(A, true), true, "lock is released after a change (even a refused one)");
  await w.authStore.cadLock(A, false);
  await w.call("POST", `${P}/${D.caps}/rename`, { body: { name: "x" } });
  assert.equal(await w.authStore.cadLock(A, true), true, "lock released after a refusal");
  ok("changes wait for the sync lock and always release it");
}

// ---- 9. a file that now maps to a different document leaves the old one listed ----
{
  const w = await seeded();
  const nd = id(77);
  await w.authStore.cadRecord(A, "NGP/Assembly.step", nd, "design", "h9", 1, "sh");
  const names = (await w.call("GET", P)).json.documents;
  const old = names.find((d) => d.id === D.design);
  assert.ok(old && old.file.path === "NGP/Assembly.step" && old.name === "NGP Assembly", "old document stays listed with its name and file");
  assert.equal((await w.authStore.cadForeign(B)).documents.includes(D.design), true, "and stays hidden from other accounts");
  ok("remapped file keeps the previous document listed and hidden");
}

// ---- 10. existing production data (made by the previous Worker code) keeps working ----
// Needs a saved copy of the earlier source (src.bak-before-agent-doc-ops-*), which is not in git: skipped when absent.
const legacySrc = fs.readdirSync(root).find((n) => n.startsWith("src.bak-before-agent-doc-ops-"));
if (!legacySrc) console.log("skip - legacy-data group (no saved earlier source)");
else {
  const oldAuth = await bundle(path.join(root, legacySrc, "auth.ts"), "oldauth");
  const file = path.join(dir, "legacy.sqlite");
  const ctx = ctxFor(file);
  const old = new oldAuth.AuthStore(ctx, {});
  assert.equal(typeof old.cadDocuments, "undefined");
  await old.libraryRecord(A, "agt_a", "NGP/Old.step", "s", 4, "application/step");
  await old.cadRecord(A, "NGP/Old.step", D.rail, "part", "s", 2, "sh");
  await old.libraryRemove(A, "agt_a", "NGP/Old.step");           // deleted by the previous code: library_cad row stays
  await old.cadRetire(A, D.caps);
  ctx.db.close();
  const ctx2 = ctxFor(file);
  const fresh = new AUTH.AuthStore(ctx2, {});
  const docs = await fresh.cadDocuments(A);
  assert.equal(docs.length, 2);
  const rail = docs.find((d) => d.id === D.rail);
  assert.equal(rail.file_path, "NGP/Old.step"); assert.equal(rail.file_exists, false); assert.equal(rail.kind, "part"); assert.equal(rail.revision, 2); assert.equal(rail.state, "present");
  assert.equal(docs.find((d) => d.id === D.caps).retired, true);
  assert.equal(await fresh.cadOwnsDocument(A, D.rail), true); assert.equal(await fresh.cadOwnsDocument(B, D.rail), false);
  ok("data written by the previous code lists correctly, including documents whose file was already deleted");
}


const PART = (n, extra = "") => `from steve import Model\n${extra}\nmodel = Model()\nmodel.box("b", ${n}, 1, 1)\nresult = model.result()\n`;
const DESIGN = (imports, adds = "") => `from steve import Design\n${imports}\n\ndesign = Design()\n${adds}result = design.result()\n`;
const R = (w) => w.cad.hits.filter((h) => h.m !== "GET");
const writesOnly = (w) => w.cad.hits.filter((h) => h.m === "PUT" || (h.m === "POST" && (h.p === "/v1/trash" || h.p.endsWith("/folder"))));

// ---- 11. absorb receipt on PUT ----
{
  const w = await seeded();
  const put = async (p, text, ct = "application/step") => {
    const bytes = new TextEncoder().encode(text);
    const res = await LIB.handleAgentLibrary(new Request("https://cadsi.test/api/v1/agent/library/files/" + p, { method: "PUT", headers: { authorization: "Bearer " + TOK_A, "content-length": String(bytes.length), "content-type": ct }, body: bytes }), w.env);
    return { status: res.status, json: await res.json() };
  };
  w.cad.hits.length = 0;
  // not absorbable
  let r = await put("Notes/readme.txt", "hello", "text/plain");
  assert.equal(r.status, 201);
  assert.deepEqual(Object.keys(r.json).slice(0, 5), ["path", "size", "sha256", "content_type", "updated_at"], "the existing 201 fields are all still there");
  assert.equal(r.json.absorb.status, "not_absorbed"); assert.match(r.json.absorb.reason, /Only STEP files/); assert.equal(r.json.absorb.document, null);
  // new STEP: pending, no document invented
  r = await put("NGP/new%20rail.step", "SOLIDS=1");
  assert.equal(r.json.absorb.status, "pending"); assert.equal(r.json.absorb.document, null); assert.equal(r.json.absorb.woke_cad, false);
  assert.match(r.json.absorb.reason, /next opens CAD SI/); assert.match(r.json.absorb.how_to_read, /documents\?path=NGP\/new%20rail\.step/);
  assert.equal(w.cad.hits.length, 0, "upload never wakes CAD");
  assert.equal((await w.authStore.cadDocuments(A)).length, 3, "no document was created by uploading");
  // listing by path shows the same receipt, still records-only
  let l = await w.call("GET", `${P}?path=NGP/new%20rail.step`);
  assert.equal(l.status, 200); assert.equal(l.json.documents.length, 0); assert.equal(l.json.file.absorb.status, "pending"); assert.equal(l.json.woke_cad, false);
  assert.equal((await w.call("GET", `${P}?path=../x`)).status, 400);
  // absorbed file, new bytes: pending, naming the document that will be updated in place
  const sha1 = (await w.upload(TOK_A, "NGP/Rail%20v2.step", "SOLIDS=1")).sha256;
  await w.authStore.cadRecord(A, "NGP/Rail v2.step", id(50), "part", sha1, 1, "sh");
  await w.authStore.cadDocNote(A, id(50), { name: "Rail v2", kind: "part", revision: 1, components: [], checked: true });
  r = await put("NGP/Rail%20v2.step", "SOLIDS=1");           // same bytes: current
  assert.equal(r.json.absorb.status, "absorbed"); assert.equal(r.json.absorb.document.id, id(50)); assert.equal(r.json.absorb.document.name, "Rail v2");
  assert.deepEqual(r.json.absorb.document.components, []); assert.equal(r.json.absorb.document.kind, "part");
  r = await put("NGP/Rail%20v2.step", "SOLIDS=1 changed");
  assert.equal(r.json.absorb.status, "pending"); assert.equal(r.json.absorb.will_update_in_place, true); assert.equal(r.json.absorb.document.id, id(50));
  // design with components
  const shaD = (await w.upload(TOK_A, "NGP/Multi.step", "SOLIDS=2")).sha256;
  await w.authStore.cadRecord(A, "NGP/Multi.step", id(51), "design", shaD, 1, "sh");
  await w.authStore.cadDocNote(A, id(51), { name: "Multi", kind: "design", revision: 1, components: [{ id: "solid_1", name: "Solid 1" }, { id: "solid_2", name: "Solid 2" }], checked: true });
  r = await put("NGP/Multi.step", "SOLIDS=2");
  assert.equal(r.json.absorb.status, "absorbed"); assert.deepEqual(r.json.absorb.document.components.map((c) => c.name), ["Solid 1", "Solid 2"]); assert.equal(r.json.absorb.document.kind, "design");
  // failed, then waiting
  const shaF = (await w.upload(TOK_A, "NGP/Bad.step", "BADSTEP")).sha256;
  await w.authStore.cadFailed(A, "NGP/Bad.step", shaF, "The geometry kernel couldn't read this file.");
  r = await put("NGP/Bad.step", "BADSTEP");
  assert.equal(r.json.absorb.status, "failed"); assert.match(r.json.absorb.reason, /geometry kernel/);
  r = await put("NGP/Bad.step", "BADSTEP fixed"); assert.equal(r.json.absorb.status, "pending");
  const shaW = (await w.upload(TOK_A, "NGP/Edited.step", "SOLIDS=1")).sha256;
  await w.authStore.cadRecord(A, "NGP/Edited.step", id(52), "part", "old", 1, "sh");
  await w.authStore.cadWaiting(A, "NGP/Edited.step", shaW);
  r = await put("NGP/Edited.step", "SOLIDS=1"); assert.equal(r.json.absorb.status, "update_waiting");
  assert.equal(w.cad.hits.length, 0, "no receipt ever reached CAD");
  // B cannot see A's receipts
  assert.equal((await w.call("GET", `${P}?path=NGP/Multi.step`, { token: TOK_B })).json.documents.length, 0);
  assert.equal((await w.call("GET", `${P}?path=NGP/Multi.step`, { token: TOK_B })).json.file.absorb.status, "not_stored");
  ok("absorb receipt: pending vs absorbed vs not_absorbed vs failed vs update_waiting; never invents a document; never wakes CAD; 201 shape kept");
}

// ---- 12. read-back ----
{
  const w = await seeded();
  const before = docState(w);
  let r = await w.call("GET", `${P}/${D.design}/source`);
  assert.equal(r.status, 200); assert.equal(r.json.woke_cad, true);
  assert.match(r.json.source.code, /from links import rail/); assert.ok(r.json.source.files["components/lid.py"]);
  assert.deepEqual(r.json.components.map((c) => [c.id, c.name, c.file]), [["lid", 'Lid "A"', "components/lid.py"], ["base", "Base", "components/base.py"]]);
  assert.deepEqual(r.json.pinned_revisions, { rail: 3, theirs: 1 });
  const rail = r.json.links.find((l) => l.alias === "rail");
  assert.deepEqual([rail.document_id, rail.pinned_revision, rail.latest_revision, rail.up_to_date, rail.name, rail.kind, rail.in_your_agent_library], [D.rail, 3, 3, true, "NGP Acc Rail revJ", "part", true]);
  const theirs = r.json.links.find((l) => l.alias === "theirs");
  assert.equal(theirs.in_your_agent_library, false); assert.equal(theirs.name, null); assert.equal(theirs.latest_revision, null, "another account's document: id and pin only");
  assert.ok(!r.text.includes("B part"));
  assert.deepEqual(r.json.joints.map((j) => [j.name, j.type, j.parent, j.child]), [["hinge", "revolute", "base", "lid"], ["fix", "rigid", "base", "rail"]], "commented-out joint is not reported");
  assert.equal(r.json.joints[0].limits, "(0, 90)"); assert.equal(r.json.joints[0].axis, 'base.face("body.end")');
  assert.deepEqual(r.json.link_imports.map((i) => [i.name, i.bound]), [["rail", true], ["theirs", true]]);
  assert.match(r.json.derived, /no build was run/);
  assert.equal(r.json.document.name, "NGP Assembly"); assert.equal(r.json.document.components.length, 2);
  assert.ok(w.cad.hits.every((h) => h.m === "GET"), "read-back only reads");
  assert.equal(docState(w), before);
  assert.equal((await w.call("GET", `${P}`)).json.documents.find((d) => d.id === D.design).components.length, 2, "components are remembered for the records-only list");
  // pinned revision behind
  w.cad.docs.get(D.rail).revision = 5;
  r = await w.call("GET", `${P}/${D.design}/source`);
  const l2 = r.json.links.find((l) => l.alias === "rail"); assert.deepEqual([l2.pinned_revision, l2.latest_revision, l2.up_to_date], [3, 5, false]);
  // a part: no components
  r = await w.call("GET", `${P}/${D.rail}/source`);
  assert.deepEqual(r.json.components, []); assert.deepEqual(r.json.links, []); assert.deepEqual(r.json.joints, []);
  // trashed is readable; gone is 404 document_gone; not yours is the ordinary 404
  w.cad.docs.get(D.caps).deleted_at = "x";
  assert.equal((await w.call("GET", `${P}/${D.caps}/source`)).json.document.state, "in_trash");
  w.cad.docs.delete(D.rail);
  assert.equal((await w.call("GET", `${P}/${D.rail}/source`)).json.detail.code, "document_gone");
  w.cad.hits.length = 0;
  for (const target of [D.bpart, D.other, id(999)]) { const x = await w.call("GET", `${P}/${target}/source`); assert.equal(x.status, 404); assert.equal(x.json.detail.code, "not_found"); }
  assert.equal((await w.call("GET", `${P}/${D.design}/source`, { token: TOK_B })).status, 404);
  assert.equal((await w.call("GET", `${P}/${D.design}/source`, { token: null })).status, 401);
  assert.equal(w.cad.hits.length, 0, "not-yours is refused before CAD");
  ok("read-back: source, components, links with pinned vs latest, joints, imports; foreign link targets redacted; same 404 for foreign/unknown");
}

// ---- 13. link resolution ----
{
  const w = await seeded();
  const L = "/api/v1/agent/library/links/resolve";
  let r = await w.call("POST", L, { body: { names: ["NGP Acc Rail revJ", "NGP Acc Rail revJ End Caps"] } });
  assert.equal(r.status, 200); assert.equal(r.json.resolved, true); assert.equal(r.json.woke_cad, true);
  assert.deepEqual(r.json.links.map((x) => [x.requested, x.document_id, x.name, x.revision, x.alias]), [["NGP Acc Rail revJ", D.rail, "NGP Acc Rail revJ", 3, null], ["NGP Acc Rail revJ End Caps", D.caps, "NGP Acc Rail revJ End Caps", 1, null]]);
  assert.deepEqual(r.json.links_field, {}, "no alias is invented for a name");
  assert.ok(w.cad.hits.every((h) => h.m === "GET"), "resolution reads only");
  // explicit aliases, by name or id, with revision and component
  r = await w.call("POST", L, { body: { links: { rail: "NGP Acc Rail revJ", caps: { document: "NGP Acc Rail revJ End Caps", revision: 1 }, asm: D.design, lid: { document: "NGP Assembly", component: "lid" } } } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.links_field, { rail: { document_id: D.rail, revision: 3 }, caps: { document_id: D.caps, revision: 1 }, asm: { document_id: D.design, revision: 1 }, lid: { document_id: D.design, revision: 1, component: "lid" } });
  // from source: imports resolved by exact document name or by the explicit mapping; every failure listed
  const code = "from links import rail, caps, ngp_missing\nfrom links import NGP_typo as t\nimport links\nx = links.other\n";
  r = await w.call("POST", L, { body: { source: { code }, links: { rail: "NGP Acc Rail revJ" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "unresolved_links");
  assert.deepEqual(r.json.detail.failed.map((f) => f.requested).sort(), ["caps", "ngp_missing", "NGP_typo", "other"].sort(), "every failed name is listed");
  assert.ok(r.json.detail.failed.every((f) => f.reason === "not_found"));
  assert.deepEqual(r.json.detail.resolved.map((x) => x.alias), ["rail"]);
  assert.match(r.json.detail.message, /Nothing was changed.*No alias is guessed/s);
  assert.ok(R(w).length === 0);
  // a Python-identifier document name resolves by itself; mapping fixes the rest
  w.cad.docs.set(id(60), { id: id(60), name: "bracket", kind: "part", revision: 2, code: "c", files: {}, links: {}, folder_id: null });
  await w.authStore.cadRecord(A, "Misc/bracket.step", id(60), "part", "h", 2, "sh");
  r = await w.call("POST", L, { body: { source: { code: "from links import bracket, rail" }, links: { rail: "NGP Acc Rail revJ" } } });
  assert.equal(r.status, 200); assert.deepEqual(r.json.links_field.bracket, { document_id: id(60), revision: 2 });
  // no guessing: case, spacing, other accounts, unabsorbed, trash, ambiguity, bad specs
  const fails = async (body, reason, n = 1) => { const x = await w.call("POST", L, { body }); assert.equal(x.status, 422, JSON.stringify(body)); assert.equal(x.json.detail.failed.length, n); assert.equal(x.json.detail.failed[0].reason, reason, JSON.stringify(x.json.detail.failed)); return x; };
  await fails({ names: ["ngp acc rail revj"] }, "not_found");
  await fails({ names: ["NGP Acc Rail"] }, "not_found");
  await fails({ names: ["B part"] }, "not_found");                      // another account's, by name
  await fails({ names: [D.bpart] }, "not_found");                       // ... and by id
  await fails({ names: ["Someone's own part"] }, "not_found");          // exists in the workspace, not absorbed by this library
  await fails({ names: [D.other] }, "not_found");
  w.cad.docs.get(D.caps).deleted_at = "x";
  await fails({ names: ["NGP Acc Rail revJ End Caps"] }, "in_trash");
  w.cad.docs.get(D.caps).deleted_at = undefined;
  w.cad.docs.set(id(61), { ...w.cad.docs.get(D.rail), id: id(61) }); await w.authStore.cadRecord(A, "Misc/dup.step", id(61), "part", "h", 1, "sh");
  const amb = await fails({ names: ["NGP Acc Rail revJ"] }, "ambiguous"); assert.equal(amb.json.detail.failed[0].candidates.length, 2);
  await fails({ links: { "not valid": "NGP Assembly" } }, "invalid_alias");
  await fails({ links: { import: "NGP Assembly" } }, "invalid_alias");
  await fails({ links: { design: "NGP Assembly" } }, "invalid_alias");
  await fails({ links: { a: "NGP Assembly" , b: 5 } }, "invalid_spec");
  await fails({ links: { a: { document: "NGP Assembly", revision: 9 } } }, "revision_unavailable");
  await fails({ links: { a: { document: "NGP Assembly", component: "nope" } } }, "no_such_component");
  await fails({ links: { a: { document: "NGP Acc Rail revJ End Caps", component: "lid" } } }, "no_such_component");
  await fails({ source: { code: "from links import *" } }, "wildcard_import");
  const mix = await w.call("POST", L, { body: { names: ["NGP Assembly", "Nope 1", "Nope 2"] } });
  assert.deepEqual(mix.json.detail.failed.map((f) => f.requested), ["Nope 1", "Nope 2"]); assert.equal(mix.json.detail.resolved.length, 1);
  // request errors
  for (const bad of [{}, { names: "x" }, { names: [1] }, { links: [] }, { source: 5 }, { source: { code: 5 } }]) assert.equal((await w.call("POST", L, { body: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await w.call("POST", L, { body: { names: ["x"] }, token: null })).status, 401);
  assert.equal(R(w).length, 0, "no resolution ever wrote anything");
  ok("link resolution: exact names/ids to real document id + pinned revision; every failure listed; nothing guessed; foreign/unabsorbed/trashed/ambiguous refused");
}

// ---- 14. update in place: source ----
{
  const w = await seeded();
  const src = { code: PART(2), files: {} };
  const others = without(w, D.rail);
  let r = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { source: src, expected_name: "NGP Acc Rail revJ", expected_revision: 3, message: "thicker" } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.updated, true); assert.equal(r.json.previous_revision, 3); assert.equal(r.json.revision, 4);
  assert.equal(r.json.build.status, "succeeded"); assert.equal(r.json.woke_cad, true); assert.equal(r.json.document.revision, 4); assert.equal(r.json.document.name, "NGP Acc Rail revJ");
  const d = w.cad.docs.get(D.rail);
  assert.equal(d.code, src.code); assert.deepEqual(d.files, src.files); assert.equal(d.message, "thicker"); assert.equal(d.revision, 4); assert.equal(d.name, "NGP Acc Rail revJ");
  assert.ok(d.preview_build_id, "preview build attached"); assert.equal(d.folder_id, "f-lib-a", "folder untouched");
  assert.equal(without(w, D.rail), others, "no other document changed");
  const writes = writesOnly(w); assert.equal(writes.length, 1); assert.equal(writes[0].p, `/v1/documents/${D.rail}`);
  assert.equal(w.cad.builds.size, 1);
  // read-back and receipts agree; the library file mapping is untouched
  assert.equal((await w.call("GET", `${P}/${D.rail}`)).json.document.revision, 4);
  // omitted files keep the current ones; identical source changes nothing
  w.cad.hits.length = 0;
  r = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { source: { code: src.code } } });
  assert.equal(r.json.changed, false); assert.equal(writesOnly(w).length, 0); assert.equal(w.cad.docs.get(D.rail).revision, 4);
  r = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { source: { code: PART(3) } } });
  assert.equal(r.json.revision, 5); assert.deepEqual(w.cad.docs.get(D.rail).files, src.files, "files kept when omitted");
  // refusals: nothing changes
  const snapshotBefore = docState(w); w.cad.hits.length = 0;
  const refuse = async (target, body, status, code, token = TOK_A) => { const x = await w.call("POST", `${P}/${target}/revisions`, { body, token }); assert.equal(x.status, status, JSON.stringify(body) + x.text); assert.equal(x.json.detail.code, code); };
  await refuse(D.rail, { source: { code: "x = 1" }, expected_revision: 1 }, 409, "changed");
  await refuse(D.rail, { source: { code: "x = 1" }, expected_name: "nope" }, 409, "changed");
  await refuse(D.rail, { source: { code: "x = 1", kind: "design" } }, 422, "kind_change");
  await refuse(D.rail, { source: { code: 5 } }, 400, "invalid_source");
  await refuse(D.rail, { source: { code: " " } }, 400, "invalid_source");
  await refuse(D.rail, { source: { code: "x", files: [] } }, 400, "invalid_source");
  await refuse(D.rail, { source: { code: "x", files: { "../evil.py": "x" } } }, 400, "invalid_source");
  await refuse(D.rail, { source: { code: "x", files: { "/abs.py": "x" } } }, 400, "invalid_source");
  await refuse(D.rail, { source: { code: "x", files: { "a.py": 3 } } }, 400, "invalid_source");
  await refuse(D.rail, {}, 400, "invalid_source");
  await refuse(D.rail, { source: { code: "x" }, from_file: "a.step", expected_revision: 5 }, 400, "invalid_source");
  await refuse(D.rail, { source: { code: "x" }, message: "m".repeat(201) }, 400, "invalid_message");
  await refuse(D.bpart, { source: { code: "x = 1" } }, 404, "not_found");
  await refuse(D.other, { source: { code: "x = 1" } }, 404, "not_found");
  await refuse(D.rail, { source: { code: "x = 1" } }, 404, "not_found", TOK_B);
  assert.equal(writesOnly(w).length, 0); assert.equal(docState(w), snapshotBefore);
  // build failure refuses, skip_build saves
  r = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { source: { code: PART(4) + "# BUILD_FAIL\n" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "build_failed"); assert.match(r.json.detail.build.error, /boom/);
  assert.equal(writesOnly(w).length, 0); assert.equal(w.cad.docs.get(D.rail).revision, 5);
  r = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { source: { code: PART(4) + "# BUILD_FAIL\n" }, skip_build: true } });
  assert.equal(r.status, 400); assert.equal(r.json.detail.code, "skip_build_not_allowed", "agent source must build (STE-47)"); assert.equal(w.cad.docs.get(D.rail).revision, 5);
  // trashed / gone / busy
  w.cad.docs.get(D.caps).deleted_at = "x";
  await refuse(D.caps, { source: { code: "y = 1" } }, 409, "in_trash");
  w.cad.docs.delete(D.design);
  await refuse(D.design, { source: { code: "y = 1" } }, 404, "document_gone");
  assert.equal(await w.authStore.cadLock(A, true), true);
  await refuse(D.rail, { source: { code: "y = 7" } }, 409, "busy");
  await w.authStore.cadLock(A, false);
  assert.equal(await w.authStore.cadLock(A, true), true, "lock released after every outcome"); await w.authStore.cadLock(A, false);
  ok("update in place from source: one revision of the named document only; guards, kind, source limits, build check, foreign/trashed/busy refused");
}

// ---- 15. update in place: links ----
{
  const w = await seeded();
  const code = DESIGN("from links import rail\nfrom links import caps", "design.add(rail)\ndesign.add(caps)\n");
  // unresolved imports: refused, every name listed, nothing written
  let r = await w.call("POST", `${P}/${D.design}/revisions`, { body: { source: { code: DESIGN("from links import rail, zed, yy") }, links: { rail: "NGP Acc Rail revJ" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "unresolved_links"); assert.deepEqual(r.json.detail.failed.map((f) => f.requested), ["zed", "yy"]);
  assert.equal(writesOnly(w).length, 0);
  // an unbound import that is not already linked, with no mapping: refused (no guessed alias for "NGP Acc Rail revJ")
  r = await w.call("POST", `${P}/${D.caps}/revisions`, { body: { source: { code: PART(1, "from links import NGP_Acc_Rail_revJ") } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.failed[0].requested, "NGP_Acc_Rail_revJ");
  // explicit mapping by name, by id, pinned at an older revision
  r = await w.call("POST", `${P}/${D.design}/revisions`, { body: { source: { code }, links: { rail: "NGP Acc Rail revJ", caps: { document: D.caps, revision: 1 } }, expected_revision: 1 } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.revision, 2);
  assert.deepEqual(w.cad.docs.get(D.design).links, { rail: { document_id: D.rail, revision: 3 }, caps: { document_id: D.caps, revision: 1 } }, "links replaced by exactly what was asked, 'theirs' dropped");
  assert.deepEqual(r.json.links, w.cad.docs.get(D.design).links);
  const bld = [...w.cad.builds.values()].pop(); assert.deepEqual(bld.links, w.cad.docs.get(D.design).links, "the build check used the same pinned links");
  // omitting links keeps them; an import bound by exact doc name is added at the current revision
  w.cad.docs.set(id(60), { id: id(60), name: "bracket", kind: "part", revision: 2, code: "c", files: {}, links: {}, folder_id: null });
  await w.authStore.cadRecord(A, "Misc/bracket.step", id(60), "part", "h", 2, "sh");
  r = await w.call("POST", `${P}/${D.design}/revisions`, { body: { source: { code: code.replace("from links import caps", "from links import caps\nfrom links import bracket") } } });
  assert.equal(r.status, 200, r.text); assert.deepEqual(w.cad.docs.get(D.design).links.bracket, { document_id: id(60), revision: 2 });
  assert.deepEqual(w.cad.docs.get(D.design).links.rail, { document_id: D.rail, revision: 3 }, "existing pins kept");
  // other account's document cannot be linked, by id or name
  for (const links of [{ x: D.bpart }, { x: "B part" }, { x: D.other }]) {
    const x = await w.call("POST", `${P}/${D.design}/revisions`, { body: { source: { code: DESIGN("from links import x") }, links } });
    assert.equal(x.status, 422); assert.equal(x.json.detail.failed[0].reason, "not_found");
  }
  // cycles and self links
  let x = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { source: { code: PART(1, "from links import me") }, links: { me: D.rail } } });
  assert.equal(x.status, 422); assert.equal(x.json.detail.code, "cyclic_link");
  x = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { source: { code: PART(1, "from links import asm") }, links: { asm: "NGP Assembly" } } });
  assert.equal(x.json.detail.code, "cyclic_link", "the design already links the rail");
  assert.equal(w.cad.docs.get(D.rail).revision, 3, "no revision written by refused requests");
  x = await w.call("POST", `${P}/${D.design}/revisions`, { body: { source: { code: "x = 1\n" }, links: [] } });
  assert.equal(x.json.detail.code, "invalid_links");
  assert.deepEqual(Object.keys(w.cad.docs.get(D.caps).links), [], "other documents' links untouched");
  ok("update in place: links pinned to this account's documents only, replaced as asked, every unresolved import listed, cycles refused");
}

// ---- 16. update in place: STEP file ----
{
  const w = await seeded();
  const up = (p, text) => w.upload(TOK_A, p, text);
  await up("NGP/rail%20new.step", "SOLIDS=1");
  const others = without(w, D.rail);
  let r = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { from_file: "NGP/rail new.step" } });
  assert.equal(r.status, 400); assert.equal(r.json.detail.code, "expected_revision_required");
  w.cad.hits.length = 0;
  r = await w.call("POST", `${P}/${D.rail}/revisions`, { body: { from_file: "NGP/rail new.step", expected_revision: 3 } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.revision, 4); assert.deepEqual(r.json.via, { from_file: "NGP/rail new.step" });
  const d = w.cad.docs.get(D.rail);
  assert.equal(d.name, "NGP Acc Rail revJ", "name kept"); assert.match(d.code, /import_step\("imported", "[0-9a-f]{64}", name="NGP Acc Rail revJ"\)/); assert.deepEqual(d.links, {});
  assert.equal(without(w, D.rail), others);
  assert.equal(writesOnly(w).length, 1);
  assert.equal(w.cad.hits.filter((h) => h.p === "/v1/imports").length, 1);
  // the file now maps to this document, so the library sync will not make another one, and the receipt says absorbed
  const rec = await w.call("GET", `${P}?path=NGP/rail new.step`.replace(" ", "%20"));
  assert.equal(rec.json.file.absorb.status, "absorbed"); assert.equal(rec.json.documents[0].id, D.rail); assert.equal(rec.json.documents[0].revision, 4);
  // refusals
  const before = docState(w); w.cad.hits.length = 0;
  const refuse = async (body, status, code, target = D.rail) => { const x = await w.call("POST", `${P}/${target}/revisions`, { body }); assert.equal(x.status, status, JSON.stringify(body) + x.text); assert.equal(x.json.detail.code, code); };
  await up("NGP/multi.step", "SOLIDS=3");
  await refuse({ from_file: "NGP/multi.step", expected_revision: 4 }, 422, "kind_mismatch");          // a Design from a part document
  await refuse({ from_file: "NGP/nothere.step", expected_revision: 4 }, 404, "no_such_file");
  await up("NGP/other.step", "SOLIDS=1");
  await w.authStore.cadRecord(A, "NGP/other.step", D.caps, "part", "h", 1, "sh");
  await refuse({ from_file: "NGP/other.step", expected_revision: 4 }, 409, "file_belongs_to_other_document");
  await up("NGP/notes.txt", "x");
  await refuse({ from_file: "NGP/notes.txt", expected_revision: 4 }, 422, "not_importable");
  await refuse({ from_file: "../x.step", expected_revision: 4 }, 400, "invalid_path");
  await refuse({ from_file: 5, expected_revision: 4 }, 400, "invalid_source");
  await refuse({ from_file: "NGP/rail new.step", expected_revision: 3 }, 409, "changed");
  await refuse({ from_file: "NGP/rail new.step", expected_revision: 4, links: {} }, 400, "invalid_links");
  await up("NGP/bad.step", "BADSTEP");
  await refuse({ from_file: "NGP/bad.step", expected_revision: 4 }, 422, "import_failed");
  await refuse({ from_file: "NGP/rail new.step", expected_revision: 1 }, 404, "not_found", D.bpart);       // B's document
  assert.equal(writesOnly(w).length, 0); assert.equal(docState(w), before);
  // B cannot use A's file for its own document
  const bx = await w.call("POST", `${P}/${D.bpart}/revisions`, { token: TOK_B, body: { from_file: "NGP/rail new.step", expected_revision: 1 } });
  assert.equal(bx.status, 404); assert.equal(w.cad.docs.get(D.bpart).revision, 1);
  // a design document from a many-solid file
  await w.upload(TOK_A, "NGP/asm.step", "SOLIDS=2");
  r = await w.call("POST", `${P}/${D.design}/revisions`, { body: { from_file: "NGP/asm.step", expected_revision: 1 } });
  assert.equal(r.status, 200, r.text); assert.equal(w.cad.docs.get(D.design).kind, "design"); assert.deepEqual(r.json.document.components.map((c) => c.name), ["Solid 1", "Solid 2"]);
  ok("update in place from a STEP file: new revision of the named document, mapping recorded, kind/file/ownership refusals");
}

// ---- 17. a table made without the components column (earlier local build) is upgraded in place ----
{
  const file = path.join(dir, "nocomp.sqlite");
  const ctx = ctxFor(file);
  ctx.db.exec("CREATE TABLE library_cad_docs (account_id TEXT NOT NULL, document_id TEXT NOT NULL, name TEXT, kind TEXT, revision INTEGER, file_path TEXT, state TEXT NOT NULL DEFAULT 'present', folder_id TEXT, checked_at INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY (account_id, document_id))");
  ctx.db.prepare("INSERT INTO library_cad_docs (account_id, document_id, name, updated_at) VALUES (?, ?, 'old', 1)").run(A, D.rail);
  const fresh = new AUTH.AuthStore(ctx, {});
  assert.deepEqual((await fresh.cadDocuments(A)).map((d) => [d.name, d.components]), [["old", null]]);
  await fresh.cadDocNote(A, D.rail, { components: [{ id: "a", name: "A" }] });
  assert.deepEqual((await fresh.cadDocuments(A))[0].components, [{ id: "a", name: "A" }]);
  ok("older notes table gains the components column");
}

// ================= STE-47: Design/Part source =================
const CHECK = await bundle(path.join(root, "src", "library-check.ts"), "check");
const CADLIB = await bundle(path.join(root, "src", "library-cad.ts"), "cadlib");
const ONE_FILE_DESIGN = `from steve import Design
from links import rail, caps

design = Design()
design.add(rail)
design.add(caps)
design.rigid("fix", rail, caps)
design.revolute("hinge", rail, caps, axis=rail.face("body.end"), limits=(0, 90))
design.slider("slide", rail, caps, axis=rail.edge("e"), limits=(0, 10))
design.cylindrical("spin", rail, caps, axis=rail.face("body.side"))
result = design.result()
`;

// ---- 18. STE-53: the engine decides. Only the engine's own file layout and kind are checked before the build ----
{
  let c = CHECK.checkAgentSource(ONE_FILE_DESIGN, {});
  assert.deepEqual(c.problems, []); assert.equal(c.kind, "design"); assert.deepEqual(c.links.map((l) => [l.name, l.line]), [["rail", 2], ["caps", 2]]);
  c = CHECK.checkAgentSource('import cadquery as cq\nresult = cq.Workplane("XY").box(1, 2, 3)\n', {});
  assert.deepEqual(c.problems, []); assert.equal(c.kind, "part", "CadQuery alone is a Part");
  // what the old check refused and the engine builds: all accepted now (NGP's four scripts used these)
  const NGP = ["import math", "import cadquery as cq", "from cadquery.selectors import Selector", "from OCP.BRepClass3d import BRepClass3d_SolidClassifier",
    "from OCP.gp import gp_Pnt", "from OCP.TopAbs import TopAbs_IN", "", "class AlongY(Selector):", "    def __init__(self, tol=1e-3):", "        self.tol = tol",
    "    def filter(self, objs):", "        return [e for e in objs if abs(e.startPoint().x - e.endPoint().x) < self.tol]", "",
    "class AtXZ(Selector):", "    def __init__(self, x, z):", "        self.x, self.z = x, z", "    def filter(self, objs):", "        return objs", "",
    "w = cq.Workplane('XY').box(20, 40, 10).edges(AlongY()).fillet(1 + 0 * math.pi)", "c = BRepClass3d_SolidClassifier(w.val().wrapped, gp_Pnt(0, 0, 0), 1e-6)",
    "assert c.State() == TopAbs_IN", "x = getattr(w, 'val')", "result = w", ""].join("\n");
  c = CHECK.checkAgentSource(NGP, {}); assert.deepEqual(c.problems, []); assert.equal(c.kind, "part");
  assert.deepEqual(CHECK.engineDiagnostics(NGP, {}), [], "nothing in it is unknown to the engine");
  c = CHECK.checkAgentSource('from steve import Model\nimport os, json\nm = Model()\nresult = m.result()\n', {}); assert.deepEqual(c.problems, []);
  // the engine's file layout: lowercase .py up to 3 folders deep, .csv tables; Parts may have files too
  c = CHECK.checkAgentSource('import cadquery as cq\nfrom tools.rail import make\nresult = make()\n', { "tools/rail.py": "def make():\n    return 1\n", "holes.csv": "x,y\n", "a/b/c/d.py": "", "params.py": "w = 1\n" });
  assert.deepEqual(c.problems, []);
  c = CHECK.checkAgentSource(PART(1), { "notes.txt": "x", "components/Bad Name.py": "", "model.py": "", "steve.py": "", "a/b/c/d/e.py": "", "Holes.csv": "" });
  assert.deepEqual(c.problems.map((p) => p.file).sort(), ["Holes.csv", "a/b/c/d/e.py", "components/Bad Name.py", "model.py", "notes.txt", "steve.py"]);
  assert.ok(c.problems.every((p) => p.file && typeof p.line === "number" && typeof p.code === "string" && p.what && p.why));
  // kind can't change; link wildcards can't be pinned
  c = CHECK.checkAgentSource(ONE_FILE_DESIGN, {}, "part"); assert.ok(c.problems.some((p) => /kind can't change/.test(p.why)));
  c = CHECK.checkAgentSource("from steve import Design\nfrom links import *\ndesign = Design()\nresult = design.result()\n", {}); assert.ok(c.problems.some((p) => p.line === 2 && p.what === "from links import *"));
  // diagnostics (used only when the build fails): modules the engine doesn't have, steve members that don't exist; strings/comments ignored
  const diag = CHECK.engineDiagnostics('from steve import Model\nimport not_a_real_module\n# import also_not_real\nm = Model()\nm.not_real()\nnote = "import nope"\nresult = m.result()\n', {});
  assert.deepEqual(diag.map((p) => `${p.line}:${p.what}`), ["2:import not_a_real_module", "5:m.not_real"]);
  // build failures → problems with file, line, code, what, why
  let bp = CHECK.buildProblems("name 'boom' is not defined", "x = 1\ny = boom + 1\n", { "tools/a.py": "z = boom\n" });
  assert.deepEqual(bp.map((p) => `${p.file}:${p.line}:${p.code}`), ["main.py:2:y = boom + 1", "tools/a.py:1:z = boom"]);
  assert.ok(bp.every((p) => /stopped with: name 'boom' is not defined/.test(p.why)));
  bp = CHECK.buildProblems("'(' was never closed (model.py, line 2)", "import cadquery as cq\nresult = cq.Workplane('XY').box(1, 1, 1\n", {});
  assert.deepEqual(bp.map((p) => `${p.file}:${p.line}:${p.what}`), ["main.py:2:syntax error"]);
  bp = CHECK.buildProblems("'Workplane' object has no attribute 'nonexistent_call'", "import cadquery as cq\nresult = cq.Workplane('XY').box(1, 1, 1).nonexistent_call()\n", {});
  assert.deepEqual(bp.map((p) => p.line), [2]);
  const SK = 'from steve import Model\nmodel = Model()\nwith model.sketch("profile", on="XY") as s:\n    s.polyline("outline", [(0, 0), (40, 0), (40, 20), (0, 20)])\n    s.length("outline.side0", 50)\n    s.length("outline.side0", 60)\nmodel.extrude("body", "profile", distance=5)\nresult = model.result()\n';
  bp = CHECK.buildProblems("The model has no bodies yet. Profile: Sketch 'Profile' could not be solved. Conflicting constraints: k5, k6. Body: Sketch profile has an error: fix it first.", SK, {});
  assert.deepEqual(bp.map((p) => `${p.line}:${p.what}`), ["3:sketch the engine could not solve", "5:constraint length(...) in that sketch", "6:constraint length(...) in that sketch"]);
  assert.match(bp[1].why, /conflicting constraints k5, k6/);
  bp = CHECK.buildProblems("No module named 'not_real'", "import not_real\nimport math\nresult = 1\n", {});
  assert.deepEqual(bp.map((p) => `${p.line}:${p.what}`), ["1:import not_real"], "the diagnostic for the same line is not repeated");
  bp = CHECK.buildProblems("something odd", "result = 1\n", {}); assert.deepEqual(bp.map((p) => `${p.file}:${p.line}`), ["main.py:0"]);
  ok("STE-53: engine-built syntax accepted (math, selectors, classes, OCP); only the engine's file layout and kind refused up front; build errors become file/line problems");
}

// ---- 19. POST documents: create from source ----
{
  const w = await seeded();
  const before = docState(w);
  let r = await w.call("POST", P, { body: { name: "NGP Rail Assembly", source: { code: ONE_FILE_DESIGN }, links: { rail: "NGP Acc Rail revJ", caps: "NGP Acc Rail revJ End Caps" } } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.created, true); assert.equal(r.json.woke_cad, true); assert.equal(r.json.build.status, "succeeded"); assert.deepEqual(r.json.folder, { placed: true });
  const nd = r.json.document;
  assert.ok(UUIDRE.test(nd.id)); assert.equal(nd.name, "NGP Rail Assembly"); assert.equal(nd.kind, "design"); assert.equal(nd.revision, 1); assert.deepEqual(nd.components, []);
  assert.deepEqual(r.json.links, { rail: { document_id: D.rail, revision: 3 }, caps: { document_id: D.caps, revision: 1 } });
  const made = w.cad.docs.get(nd.id);
  assert.equal(made.folder_id, "f-lib-a", "placed in the account's Agent library folder"); assert.ok(made.preview_build_id); assert.equal(made.code, ONE_FILE_DESIGN);
  assert.equal(without(w, nd.id), before, "no other document changed");
  assert.ok((await w.call("GET", P)).json.documents.some((d) => d.id === nd.id && d.file === null), "listed as this account's");
  assert.equal((await w.authStore.cadForeign(B)).documents.includes(nd.id), true, "hidden from other accounts");
  assert.equal((await w.call("GET", `${P}/${nd.id}`, { token: TOB() })).status, 404, "B can't see it");
  r = await w.call("GET", `${P}/${nd.id}/source`);
  assert.deepEqual(r.json.joints.map((j) => j.type), ["rigid", "revolute", "slider", "cylindrical"]);
  // a Part, with components named in the reply
  r = await w.call("POST", P, { body: { name: "Spacer", kind: "part", source: { code: PART(5) }, folder_path: "Agent library/Rails" } });
  assert.equal(r.status, 201, r.text); assert.equal(r.json.document.kind, "part"); assert.equal(w.cad.docs.get(r.json.document.id).folder_id, "f-sub-a");
  r = await w.call("POST", P, { body: { name: "Rig", source: { code: 'from steve import Design\nfrom components.lid import lid\n\ndesign = Design()\ndesign.add(lid)\nresult = design.result()\n', files: { "params.py": "w = 1\n", "components/lid.py": 'from steve import Component\nlid = Component("lid", name="Lid")\n' } } } });
  assert.equal(r.status, 201, r.text); assert.deepEqual(r.json.document.components, [{ id: "lid", name: "Lid" }]);
  // refusals: nothing created, no build run for a static rejection
  const count = () => w.cad.docs.size;
  const n0 = count(), b0 = w.cad.builds.size;
  r = await w.call("POST", P, { body: { name: "Bad", source: { code: "from steve import Design\nimport os\nfrom links import rail, nope, also_nope\ndesign = Design()\ndesign.fly()\nresult = design.result()\n", files: { "Notes.txt": "x" } }, links: { rail: "NGP Acc Rail revJ" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "source_rejected");
  assert.deepEqual(r.json.detail.problems.map((p) => `${p.file}:${p.line}:${p.what}`).sort(), ["Notes.txt:0:file the engine doesn't read", "main.py:3:from links import also_nope", "main.py:3:from links import nope"].sort());
  assert.match(r.json.detail.message, /Nothing was created or changed/);
  assert.equal(count(), n0); assert.equal(w.cad.builds.size, b0, "refused source is never built");
  r = await w.call("POST", P, { body: { name: "Links only", source: { code: "from steve import Design\nfrom links import nope\ndesign = Design()\nresult = design.result()\n" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "unresolved_links"); assert.equal(count(), n0);
  const h0 = w.cad.hits.length;
  r = await w.call("POST", P, { body: { name: "Static", source: { code: "import os\nresult = 1\n", files: { "model.py": "x = 1" } } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "source_rejected"); assert.equal(w.cad.hits.length, h0, "a refusal on file layout alone never wakes CAD");
  r = await w.call("POST", P, { body: { name: "Unmapped", source: { code: ONE_FILE_DESIGN } } });
  assert.equal(r.status, 422); assert.deepEqual(r.json.detail.failed.map((f) => f.requested), ["rail", "caps"], "import names that are not document names are not guessed");
  r = await w.call("POST", P, { body: { name: "Theirs", source: { code: ONE_FILE_DESIGN }, links: { rail: "B part", caps: D.bpart } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.failed.length, 2, JSON.stringify(r.json.detail));
  r = await w.call("POST", P, { body: { name: "Fails", source: { code: PART(1) + "x = boom\n# BUILD_FAIL\n" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "build_failed"); assert.equal(count(), n0);
  assert.ok(r.json.detail.problems.some((p) => p.file === "main.py" && p.code === "x = boom" && /not defined/.test(p.why)), JSON.stringify(r.json.detail.problems));
  // STE-54: a sketch the hosted solver can't solve is refused with the sketch and each of its constraints; nothing created
  r = await w.call("POST", P, { body: { name: "Bad sketch", source: { code: 'from steve import Model\nmodel = Model()\nwith model.sketch("profile", on="XY") as s:\n    s.polyline("o", [(0, 0), (40, 0), (40, 20)])\n    s.length("o.side0", 50)\n    s.length("o.side0", 60)\nmodel.extrude("b", "profile", distance=5)\nresult = model.result()\n# BUILD_FAIL_SKETCH\n' } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "build_failed"); assert.equal(count(), n0);
  assert.deepEqual(r.json.detail.problems.map((p) => p.line), [3, 5, 6]);
  // STE-53: what the engine builds is created (the fake build succeeds, as the real engine did for this script)
  r = await w.call("POST", P, { body: { name: "NGP style", source: { code: "import math\nimport cadquery as cq\nfrom cadquery.selectors import Selector\nfrom OCP.gp import gp_Pnt\n\nclass AlongY(Selector):\n    def __init__(self):\n        self.t = 1\n\nresult = cq.Workplane('XY').box(1, 2, 3)\n", files: { "tools/rail.py": "x = 1\n", "holes.csv": "x,y\n" } } } });
  assert.equal(r.status, 201, r.text); assert.equal(r.json.document.kind, "part");
  assert.deepEqual(Object.keys(w.cad.docs.get(r.json.document.id).files).sort(), ["holes.csv", "tools/rail.py"]);
  const nAfter = count();
  r = await w.call("POST", P, { body: { name: "NGP Acc Rail revJ", source: { code: PART(1) } } });
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "name_taken"); assert.equal(r.json.detail.documents[0].id, D.rail);
  for (const [body, code] of [[{ source: { code: PART(1) } }, "invalid_name"], [{ name: "x", kind: "shop", source: { code: PART(1) } }, "invalid_kind"], [{ name: "x" }, "invalid_source"],
    [{ name: "x", source: { code: PART(1) }, folder_id: "f-lib-b" }, "no_such_folder"], [{ name: "x", source: { code: ONE_FILE_DESIGN }, kind: "part" }, "source_rejected"], [{ name: "x", source: { code: PART(1) }, skip_build: true, message: 5 }, "invalid_message"]]) {
    r = await w.call("POST", P, { body }); assert.equal(r.json.detail.code, code, JSON.stringify(body) + r.text);
  }
  assert.equal(count(), nAfter);
  assert.equal((await w.call("POST", P, { token: null, body: { name: "x", source: { code: PART(1) } } })).status, 401);
  assert.equal(await w.authStore.cadLock(A, true), true);
  assert.equal((await w.call("POST", P, { body: { name: "Locked", source: { code: PART(1) } } })).json.detail.code, "busy");
  await w.authStore.cadLock(A, false);
  ok("POST documents: real document returned (id, name, kind, revision, components), placed, owned, hidden from others; every refusal creates nothing");
}

// ---- 20. absorb a source folder from the library: create, then revise in place ----
{
  const w = await seeded();
  const putText = async (p, text) => {
    const bytes = new TextEncoder().encode(text);
    const res = await LIB.handleAgentLibrary(new Request("https://cadsi.test/api/v1/agent/library/files/" + p, { method: "PUT", headers: { authorization: "Bearer " + TOK_A, "content-length": String(bytes.length), "content-type": "text/x-python" }, body: bytes }), w.env);
    assert.equal(res.status, 201); return res.json();
  };
  const ABS = "/api/v1/agent/library/absorb";
  let up = await putText("NGP/Rail%20Assembly/main.py", ONE_FILE_DESIGN);
  assert.equal(up.absorb.status, "awaiting_absorb"); assert.deepEqual(up.absorb.absorb_with.body, { folder: "NGP/Rail Assembly" }); assert.equal(up.absorb.document, null);
  assert.equal(w.cad.hits.length, 0, "uploading source never wakes CAD");
  const before = docState(w);
  let r = await w.call("POST", ABS, { body: { folder: "NGP/Rail Assembly", links: { rail: "NGP Acc Rail revJ", caps: "NGP Acc Rail revJ End Caps" } } });
  assert.equal(r.status, 201, r.text); assert.equal(r.json.absorbed, true); assert.equal(r.json.created, true);
  const doc = r.json.document; assert.equal(doc.name, "Rail Assembly"); assert.equal(doc.kind, "design"); assert.equal(doc.revision, 1); assert.equal(doc.file.path, "NGP/Rail Assembly/main.py");
  assert.deepEqual(r.json.package, { folder: "NGP/Rail Assembly", files: ["main.py"] });
  assert.equal(without(w, doc.id), before);
  let rec = await w.call("GET", `${P}?path=NGP/Rail%20Assembly/main.py`);
  assert.equal(rec.json.file.absorb.status, "absorbed"); assert.equal(rec.json.documents[0].id, doc.id); assert.equal(rec.json.woke_cad, false);
  // unchanged: no new revision
  r = await w.call("POST", ABS, { body: { folder: "NGP/Rail Assembly", links: { rail: "NGP Acc Rail revJ", caps: "NGP Acc Rail revJ End Caps" } } });
  assert.equal(r.status, 200); assert.equal(r.json.changed, false);
  // a later upload adds params.py and components/: the same document gets a revision, nothing new is created
  await putText("NGP/Rail%20Assembly/params.py", "width = 12\n");
  up = await putText("NGP/Rail%20Assembly/components/bracket.py", 'from steve import Component\nfrom params import width\n\nbracket = Component("bracket", name="Bracket")\nbracket.box("b", width, 2, 2)\n');
  assert.equal(up.absorb.status, "awaiting_absorb"); assert.equal(up.absorb.will_update_in_place, true); assert.equal(up.absorb.document.id, doc.id);
  await putText("NGP/Rail%20Assembly/main.py", ONE_FILE_DESIGN.replace("from links import rail, caps", "from links import rail, caps\nfrom components.bracket import bracket").replace("design.add(caps)", "design.add(caps)\ndesign.add(bracket)"));
  const n0 = w.cad.docs.size;
  r = await w.call("POST", ABS, { body: { folder: "NGP/Rail Assembly" } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.updated, true); assert.equal(r.json.revision, 2); assert.equal(r.json.document.id, doc.id);
  assert.deepEqual(r.json.document.components, [{ id: "bracket", name: "Bracket" }]);
  assert.equal(w.cad.docs.size, n0, "no new document");
  assert.deepEqual(Object.keys(w.cad.docs.get(doc.id).files).sort(), ["components/bracket.py", "params.py"]);
  assert.deepEqual(w.cad.docs.get(doc.id).links, { rail: { document_id: D.rail, revision: 3 }, caps: { document_id: D.caps, revision: 1 } }, "existing pins kept when links are omitted");
  assert.equal((await w.call("GET", `${P}?path=NGP/Rail%20Assembly/params.py`)).json.file.absorb.status, "absorbed");
  // edited in CAD SI since: refused unless expected_revision
  w.cad.docs.get(doc.id).code += "# edited by the person\n"; w.cad.docs.get(doc.id).revision = 3;
  await putText("NGP/Rail%20Assembly/params.py", "width = 14\n");
  r = await w.call("POST", ABS, { body: { folder: "NGP/Rail Assembly" } });
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "edited_in_cad_si");
  r = await w.call("POST", ABS, { body: { folder: "NGP/Rail Assembly", expected_revision: 3 } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.revision, 4);
  // a bad package: every problem, nothing created or revised
  await putText("NGP/Bad/main.py", "from steve import Design\nimport subprocess\ndesign = Design()\nresult = design.result()\n");
  await putText("NGP/Bad/readme.md", "x");
  await putText("NGP/Bad/components/lid.py", "lid = 1\n");
  const n1 = w.cad.docs.size, b1 = w.cad.builds.size;
  const h1 = w.cad.hits.length;
  r = await w.call("POST", ABS, { body: { folder: "NGP/Bad" } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "source_rejected");
  assert.deepEqual(r.json.detail.problems.map((p) => `${p.file}:${p.line}:${p.what}`).sort(), ["readme.md:0:file the engine doesn't read"]);
  assert.equal(w.cad.docs.size, n1); assert.equal(w.cad.builds.size, b1); assert.equal(w.cad.hits.length, h1, "bad package refused without waking CAD");
  assert.equal((await w.call("GET", `${P}?path=NGP/Bad/main.py`)).json.file.absorb.status, "awaiting_absorb");
  // no main.py, no folder, bad input
  await putText("NGP/NoMain/params.py", "x = 1\n");
  r = await w.call("POST", ABS, { body: { folder: "NGP/NoMain" } }); assert.equal(r.status, 422); assert.ok(r.json.detail.problems.some((p) => p.what === "missing main.py"));
  assert.equal((await w.call("POST", ABS, { body: { folder: "NGP/Nothing" } })).status, 404);
  assert.equal((await w.call("POST", ABS, { body: { folder: "../x" } })).status, 400);
  assert.equal((await w.call("POST", ABS, { body: {} })).status, 400);
  assert.equal((await w.call("GET", ABS)).status, 405);
  assert.equal((await w.call("POST", ABS, { token: null, body: { folder: "NGP/Rail Assembly" } })).status, 401);
  // B can't absorb A's folder (it isn't in B's library) or into A's document
  assert.equal((await w.call("POST", ABS, { token: TOB(), body: { folder: "NGP/Rail Assembly" } })).status, 404);
  // naming an existing document: a revision of exactly that one
  await putText("NGP/Rail%20v3/main.py", PART(9));
  const rail0 = w.cad.docs.get(D.rail).revision;
  r = await w.call("POST", ABS, { body: { folder: "NGP/Rail v3", document_id: D.rail, expected_revision: rail0 } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.document.id, D.rail); assert.equal(w.cad.docs.get(D.rail).revision, rail0 + 1);
  assert.equal((await w.call("POST", ABS, { body: { folder: "NGP/Rail v3", document_id: D.caps } })).json.detail.code, "file_belongs_to_other_document");
  for (const bad of [D.bpart, D.other, id(999), "nope"]) assert.equal((await w.call("POST", ABS, { body: { folder: "NGP/Rail v3", document_id: bad } })).status, 404);
  await putText("NGP/Design%20into%20part/main.py", ONE_FILE_DESIGN);
  r = await w.call("POST", ABS, { body: { folder: "NGP/Design into part", document_id: D.caps, links: { rail: "NGP Acc Rail revJ", caps: "NGP Acc Rail revJ End Caps" } } });
  assert.equal(r.status, 422); assert.ok(r.json.detail.problems.some((p) => /kind can't change/.test(p.why)), "a Design can't become a revision of a Part");
  // the person's library sync ignores source files (only STEP is imported there)
  const rows = await w.authStore.cadFiles(A);
  assert.ok(rows.filter((x) => x.path.endsWith(".py")).every((x) => CADLIB.cadState(x) === "not_importable"));
  ok("absorb: a source folder becomes a real document, then revisions of the same one; edited/kind/ownership/bad-package refusals; sync leaves source alone");
}

// ---- 21. STE-56 names and Trash; absorb of the engine's file layout ----
{
  const w = await seeded();
  const putText = async (p, text) => {
    const bytes = new TextEncoder().encode(text);
    const res = await LIB.handleAgentLibrary(new Request("https://cadsi.test/api/v1/agent/library/files/" + p, { method: "PUT", headers: { authorization: "Bearer " + TOK_A, "content-length": String(bytes.length), "content-type": "text/x-python" }, body: bytes }), w.env);
    assert.equal(res.status, 201); return res.json();
  };
  const ABS = "/api/v1/agent/library/absorb";
  // absorb takes tools/*.py and .csv tables; a subfolder with its own main.py is not part of it
  await putText("NGP/Ring/main.py", "import cadquery as cq\nfrom tools.ring import make\nresult = make()\n");
  await putText("NGP/Ring/tools/ring.py", "def make():\n    return 1\n");
  await putText("NGP/Ring/holes.csv", "x,y\n1,2\n");
  await putText("NGP/Ring/sub/main.py", "result = 2\n");
  let r = await w.call("POST", ABS, { body: { folder: "NGP/Ring" } });
  assert.equal(r.status, 201, r.text); assert.deepEqual(r.json.package.files.sort(), ["holes.csv", "main.py", "tools/ring.py"]);
  const ring = r.json.document.id;
  assert.deepEqual(Object.keys(w.cad.docs.get(ring).files).sort(), ["holes.csv", "tools/ring.py"]);
  // the document this folder became goes to Trash: absorbing again makes a new document and maps the folder to it
  assert.equal((await w.call("DELETE", `${P}/${ring}`)).status, 200);
  await putText("NGP/Ring/holes.csv", "x,y\n3,4\n");
  const n0 = w.cad.docs.size;
  r = await w.call("POST", ABS, { body: { folder: "NGP/Ring" } });
  assert.equal(r.status, 201, r.text); assert.equal(r.json.created, true); assert.notEqual(r.json.document.id, ring);
  assert.equal(r.json.document.name, "Ring", "the same name is free: the other one is only in Trash");
  assert.deepEqual(r.json.replaced_in_trash, { document_id: ring, left_in_trash: true });
  assert.equal(w.cad.docs.size, n0 + 1); assert.equal(w.cad.docs.get(ring).deleted_at, "now", "the trashed one is left in Trash, not restored or deleted");
  const mapped = await w.call("GET", `${P}?path=NGP/Ring/main.py`);
  assert.equal(mapped.json.file.absorb.document.id, r.json.document.id, "the folder now maps to the new document");
  assert.equal(mapped.json.file.absorb.status, "absorbed");
  assert.equal((await w.call("GET", `${P}/${ring}`)).status, 200, "the trashed one is still this account's");
  // naming the trashed one explicitly still refuses
  r = await w.call("POST", ABS, { body: { folder: "NGP/Ring", document_id: ring } });
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "file_belongs_to_other_document");
  // create: a same-name document only in Trash doesn't block; then a name shared by a present and a trashed one resolves to the present one
  assert.equal((await w.call("DELETE", `${P}/${D.caps}`)).status, 200);
  r = await w.call("POST", P, { body: { name: "NGP Acc Rail revJ End Caps", source: { code: PART(2) } } });
  assert.equal(r.status, 201, r.text);
  const present = r.json.document.id;
  r = await w.call("POST", "/api/v1/agent/library/links/resolve", { body: { names: ["NGP Acc Rail revJ End Caps"] } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.links[0].document_id, present, "the present document wins");
  r = await w.call("POST", P, { body: { name: "Uses caps", source: { code: "from steve import Design\nfrom links import caps\ndesign = Design()\ndesign.add(caps)\nresult = design.result()\n" }, links: { caps: "NGP Acc Rail revJ End Caps" } } });
  assert.equal(r.status, 201, r.text); assert.equal(r.json.links.caps.document_id, present);
  // a name only in Trash still can't be linked (nothing is restored)
  { const del = await w.call("DELETE", `${P}/${present}`, { body: { allow_in_use: true } }); assert.equal(del.status, 200, del.text); }
  r = await w.call("POST", "/api/v1/agent/library/links/resolve", { body: { names: ["NGP Acc Rail revJ End Caps"] } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.failed[0].reason, "in_trash");
  ok("STE-56: a trashed document never blocks a name or an absorb; a present document wins; nothing restored or deleted; absorb takes tools/*.py and .csv");
}

// ---- 22. STE-55 docs next to a Part or Design ----
{
  const w = await seeded();
  const DOCSP = `${P}/${D.rail}/docs`;
  const DESIGN_NODE = "---\nid: overview\ntype: design\ntitle: Rail\n---\n## Overview\n";
  const REC = "---\nid: rail-notes\ntype: record\ntitle: Rail notes\nparent: overview\n---\n## Decision\nUse 6 mm.\n";
  let r = await w.call("GET", DOCSP); assert.equal(r.status, 200, r.text); assert.deepEqual(r.json.files, []); assert.equal(r.json.woke_cad, true);
  // refused as a whole: nothing stored, every problem listed
  r = await w.call("POST", DOCSP, { body: { files: { "nodes/rail-notes.md": "# no front matter\n" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "docs_rejected"); assert.equal(r.json.detail.problems.length, 2);
  assert.deepEqual(w.cad.docFiles[D.rail], {});
  r = await w.call("POST", DOCSP, { body: { files: { "nodes/overview.md": DESIGN_NODE, "nodes/rail-notes.md": REC, "data/specs.yaml": "w: 6\n" } } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.stored, true); assert.deepEqual(r.json.pages, ["overview", "rail-notes"]); assert.equal(r.json.document.id, D.rail);
  r = await w.call("PUT", `${DOCSP}/nodes/rail-notes.md`, { body: REC + "\nMore.\n", headers: { "content-type": "text/markdown" } });
  assert.equal(r.status, 200, r.text); assert.deepEqual(r.json.changed, ["nodes/rail-notes.md"]);
  r = await w.call("GET", `${DOCSP}/nodes/rail-notes.md`); assert.equal(r.status, 200); assert.equal(r.text, REC + "\nMore.\n"); assert.match(r.headers.get("content-type"), /markdown/);
  assert.equal((await w.call("GET", `${DOCSP}/nodes/none.md`)).status, 404);
  // only the docs layout; never checks.py or anything outside docs/
  for (const bad of ["checks.py", "nodes/../x.md", "nodes/x.html", "data/x.py", "policy.yaml"]) {
    r = await w.call("POST", DOCSP, { body: { files: { [bad]: "x" } } }); assert.equal(r.status, 400, bad);
  }
  assert.equal((await w.call("PUT", `${DOCSP}/checks.py`, { body: "x" })).status, 400);
  assert.equal((await w.call("DELETE", `${DOCSP}/nodes/rail-notes.md`)).status, 405, "no delete");
  // another account, an unabsorbed document, an unknown id: the same 404, and nothing reaches CAD
  const h = w.cad.hits.length;
  for (const [token, docId] of [[TOB(), D.rail], [TOK_A, D.other], [TOK_A, D.bpart], [TOK_A, id(777)]]) {
    r = await w.call("POST", `${P}/${docId}/docs`, { token, body: { files: { "nodes/overview.md": DESIGN_NODE } } }); assert.equal(r.status, 404); assert.equal(r.json.detail.code, "not_found");
    assert.equal((await w.call("GET", `${P}/${docId}/docs`, { token })).status, 404);
  }
  assert.equal(w.cad.hits.length, h, "foreign/unknown never wake CAD");
  assert.equal((await w.call("GET", DOCSP, { token: null })).status, 401, "token only");
  // in Trash: not changed
  assert.equal((await w.call("DELETE", `${P}/${D.caps}`)).status, 200);
  r = await w.call("POST", `${P}/${D.caps}/docs`, { body: { files: { "nodes/overview.md": DESIGN_NODE } } }); assert.equal(r.status, 409); assert.equal(r.json.detail.code, "in_trash");
  ok("STE-55: docs stored next to the document as its /docs tree, checked as a whole by the docs build; read back; layout only; same 404; token only; not in Trash");
}


// ---- pin-only update of linked revisions (POST documents/<id>/pins) ----
{
  const w = await seeded();
  const PIN = `${P}/${D.design}/pins`;
  assert.equal((await w.call("GET", PIN)).status, 405);
  assert.equal((await w.call("POST", PIN, { token: null, body: { pins: "latest" } })).status, 401);
  const h0 = w.cad.hits.length;
  for (const [token, docId] of [[TOB(), D.design], [TOK_A, D.other], [TOK_A, D.bpart], [TOK_A, id(777)]]) {
    const r = await w.call("POST", `${P}/${docId}/pins`, { token, body: { pins: "latest" } });
    assert.equal(r.status, 404, String(docId));
    assert.equal(r.json.detail.code, "not_found");
  }
  assert.equal(w.cad.hits.length, h0, "foreign/unknown pins never wake CAD");
  // a part with no links
  let r = await w.call("POST", `${P}/${D.rail}/pins`, { body: { pins: "latest" } });
  assert.equal(r.status, 400); assert.equal(r.json.detail.code, "no_links");
  r = await w.call("POST", PIN, { body: { pins: [] } });
  assert.equal(r.status, 400); assert.equal(r.json.detail.code, "invalid_pins");
  r = await w.call("POST", PIN, { body: { pins: { nope: "latest" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "invalid_pins");
  assert.equal(r.json.detail.problems[0].reason, "not_linked");
  r = await w.call("POST", PIN, { body: { pins: { theirs: "latest" } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "invalid_pins");
  assert.equal(r.json.detail.problems[0].reason, "not_found", "a named pin to an origin outside the library is refused");
  r = await w.call("POST", PIN, { body: { pins: { rail: 9 } } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.problems[0].reason, "revision_unavailable");
  r = await w.call("POST", PIN, { body: { pins: "latest", expected_revision: 99 } });
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "changed");
  // already at latest for rail (pinned 3, rail is 3); theirs is skipped
  r = await w.call("POST", PIN, { body: { pins: "latest", expected_revision: 1 } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.changed, false);
  assert.ok(r.json.skipped.some((s) => s.instance === "theirs" && s.reason === "not_found"));
  assert.equal(r.json.rebuild, true);
  assert.match(r.json.rebuild_note, /build always runs/);
  // bump the origin, then pin all to latest: only rail moves; source stays; a build runs
  w.cad.docs.get(D.rail).revision = 5;
  const beforeCode = w.cad.docs.get(D.design).code;
  r = await w.call("POST", PIN, { body: { pins: "latest", expected_revision: 1, message: "pin rail to current" } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.changed, true);
  assert.equal(r.json.previous_revision, 1); assert.equal(r.json.revision, 2);
  assert.equal(r.json.via.pins, true); assert.equal(r.json.build.status, "succeeded");
  assert.deepEqual(r.json.updated_pins, [{ instance: "rail", document_id: D.rail, from: 3, to: 5, latest_revision: 5 }]);
  assert.equal(w.cad.docs.get(D.design).links.rail.revision, 5);
  assert.equal(w.cad.docs.get(D.design).links.theirs.revision, 1, "foreign pin left alone");
  assert.equal(w.cad.docs.get(D.design).code, beforeCode, "source is unchanged");
  const bld = [...w.cad.builds.values()].pop();
  assert.deepEqual(bld.links, w.cad.docs.get(D.design).links, "the build used the new pins");
  // map: pin rail back to 2 (still a valid revision of the origin)
  r = await w.call("POST", PIN, { body: { pins: { rail: 2 }, expected_revision: 2 } });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.changed, true);
  assert.equal(w.cad.docs.get(D.design).links.rail.revision, 2);
  assert.equal(w.cad.docs.get(D.design).revision, 3);
  r = await w.call("POST", PIN, { body: { pins: { rail: 2 }, expected_revision: 3 } });
  assert.equal(r.status, 200); assert.equal(r.json.changed, false);
  // build failure changes nothing
  const rev = w.cad.docs.get(D.design).revision;
  const links = JSON.stringify(w.cad.docs.get(D.design).links);
  w.cad.docs.get(D.design).code += "\n# BUILD_FAIL\n";
  r = await w.call("POST", PIN, { body: { pins: { rail: 5 }, expected_revision: rev } });
  assert.equal(r.status, 422); assert.equal(r.json.detail.code, "build_failed");
  assert.equal(w.cad.docs.get(D.design).revision, rev);
  assert.equal(JSON.stringify(w.cad.docs.get(D.design).links), links);
  // in Trash
  assert.equal((await w.call("DELETE", `${P}/${D.caps}`)).status, 200);
  r = await w.call("POST", `${P}/${D.caps}/pins`, { body: { pins: "latest" } });
  assert.equal(r.status, 409); assert.equal(r.json.detail.code, "in_trash");
  ok("pins: latest or a map, source unchanged, build required, foreign pins skipped or refused, same 404, not in Trash, build_failed changes nothing");
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nall passed (${passed} groups)`);
