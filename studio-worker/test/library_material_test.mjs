// Materials: the Worker's checks and flows (src/library-material.ts) and the MCP tools' mapping (src/mcp-material.ts).
// Local only, no network.   Run: node test/library_material_test.mjs   (from studio-worker)
import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-mat-"));
const stub = { name: "stub", setup(b) { b.onResolve({ filter: /^\.\/(auth|library-cad|library)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
  b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: 'export const AGENT_PREFIX = "/api/v1/agent"; export const store = () => globalThis.__store; export const cadJson = async (_e, p, method, body) => globalThis.__cad(p, method, body);', loader: "js" })); } };
await build({ entryPoints: ["src/library-material.ts"], bundle: true, format: "esm", platform: "node", outfile: path.join(dir, "lib.mjs"), logLevel: "silent", plugins: [stub] });
await build({ entryPoints: ["src/mcp-material.ts"], bundle: true, format: "esm", platform: "node", outfile: path.join(dir, "mcp.mjs"), logLevel: "silent", plugins: [stub] });
const { handleMaterials, handleDocMaterial, materialsView, resolveMaterial, CATEGORIES } = await import(path.join(dir, "lib.mjs"));
const { MATERIAL_TOOLS } = await import(path.join(dir, "mcp.mjs"));

const locks = [];
globalThis.__store = { cadLock: async (_a, on) => { locks.push(on); return true; }, cadOwnsDocument: async (_a, id) => id !== "foreign-origin" };
let customs = [{ id: "my:aaa", name: "Mixed wall package", category: "other", description: "pkg", color: null, properties: { density: 0.5 }, library: "acct_one" },
  { id: "my:other", name: "Their secret", category: "other", properties: { density: 1 }, library: "acct_two" },
  { id: "my:legacy", name: "Old shared", category: "steel", properties: { density: 7.8 } }];
let calls = [];
globalThis.__cad = async (p, method = "GET", body) => {
  calls.push([method, p, body]);
  if (p === "/v1/materials" && method === "GET") return { status: 200, body: { materials: customs } };
  if (p === "/v1/materials" && method === "POST") { const m = { ...body, id: "my:new1", updated_at: "x" }; customs.push(m); return { status: 201, body: m }; }
  return globalThis.__cadDoc(p, method, body);
};
const req = (url, init) => new Request("https://x.test" + url, init);
const post = (url, body) => req(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const env = {};

// list: standard (kg/m3) and this library's custom materials; another library's are never listed.
let r = await (await handleMaterials(req("/api/v1/agent/library/materials?query=stainless+304"), env, "acct_one")).json();
const s304 = r.standard.find((m) => m.id === "stainless-304"); assert.deepEqual([s304.density_kg_m3, s304.source], [7800, "standard"]);
r = await (await handleMaterials(req("/api/v1/agent/library/materials?source=custom"), env, "acct_one")).json();
assert.deepEqual(r.custom.map((m) => [m.id, m.scope]).sort(), [["my:aaa", "library"], ["my:legacy", "workspace"]]);
assert.ok(!r.custom.some((m) => m.id === "my:other"));
assert.equal(r.custom.find((m) => m.id === "my:aaa").density_kg_m3, 500);
r = await (await handleMaterials(req("/api/v1/agent/library/materials?limit=3"), env, "acct_one")).json();
assert.equal(r.standard.length, 3); assert.equal(r.truncated, true);
assert.equal((await handleMaterials(req("/api/v1/agent/library/materials?category=nope"), env, "acct_one")).status, 400);
const all = await (await handleMaterials(req("/api/v1/agent/library/materials"), env, "acct_one")).json();
assert.equal(all.standard.length, 352); assert.ok(all.standard.every((m) => m.density_kg_m3 === null || m.density_kg_m3 > 0));
for (const id of ["steel-a36", "stainless-304", "aluminum-6061-t6", "fdm-pla", "fdm-petg", "abs", "pc", "wood-plywood-hardwood", "wood-mdf", "glass-soda-lime", "acrylic-glass", "silicone-rubber", "concrete", "copper"]) assert.ok(all.standard.some((m) => m.id === id), id);

// create: validated, deduped against standard and custom names, scoped to the library, density kg/m3 → g/cm3.
const create = (b) => handleMaterials(post("/api/v1/agent/library/materials", b), env, "acct_one");
for (const b of [{}, { name: "x" }, { name: "x", density_kg_m3: 0 }, { name: "x", density_kg_m3: 40000 }, { name: "x", density_kg_m3: "5" }, { name: "x", density_kg_m3: 5, color: "red" }, { name: "x", density_kg_m3: 5, category: "bogus" }, { name: "", density_kg_m3: 5 }]) assert.equal((await create(b)).status, 400, JSON.stringify(b));
calls = [];
let made = await create({ name: "  Mixed   package space ", density_kg_m3: 400, description: "Generic mixed material", color: "#ABCDEF" });
assert.equal(made.status, 201); made = await made.json();
assert.equal(made.created, true); assert.equal(made.material.id, "my:new1"); assert.equal(made.material.density_kg_m3, 400);
const sent = calls.find((c) => c[0] === "POST")[2];
assert.deepEqual([sent.name, sent.library, sent.properties.density, sent.color, sent.category], ["Mixed package space", "acct_one", 0.4, "#abcdef", "other"]);
for (const name of ["mixed wall package", "Stainless 304", "ABS"]) { const d = await (await create({ name, density_kg_m3: 1000 })).json(); assert.equal(d.created, false, name); assert.equal(d.reason, "duplicate_name"); }
assert.equal(calls.filter((c) => c[0] === "POST").length, 1);
assert.deepEqual(locks.filter((x) => x === true).length, locks.filter((x) => x === false).length);

// Names resolve to ids; another library's material does not exist for this one.
const mine = (await (await handleMaterials(req("/x?source=custom"), env, "acct_one")).json()).custom;
assert.deepEqual(resolveMaterial("Stainless 304", mine), { id: "stainless-304" });
assert.deepEqual(resolveMaterial("my:aaa", mine), { id: "my:aaa" });
assert.ok("error" in resolveMaterial("my:other", mine));

// A document's materials view: own components, linked instance pinned vs latest, origin not readable.
const cadView = { document_id: "d1", revision: 4, kind: "design", document: { applies: false, note: "n" },
  components: { f001: { material: "steel-a36", bodies: {}, editable: true }, f002: { material: null, bodies: {}, editable: true } },
  linked_instances: [
    { instance: "ring", link: "ring", document_id: "o1", pinned_revision: 2, latest_revision: 3, kind: "part", pinned: { material: "abs" }, latest: { material: "pc" } },
    { instance: "walls", link: "walls", document_id: "o2", pinned_revision: 1, latest_revision: 1, kind: "design", pinned: { components: { a: "wood-mdf" }, component_count: 2 }, latest: { components: { a: "wood-mdf" }, component_count: 2 } },
    { instance: "secret", link: "secret", document_id: "foreign-origin", pinned_revision: 1, latest_revision: 1, kind: "part", pinned: { material: "abs" }, latest: { material: "abs" } }] };
globalThis.__cadDoc = async (p) => p === "/v1/documents/d1/material" ? { status: 200, body: cadView } : { status: 404, body: null };
const v = await materialsView(env, "acct_one", "d1");
assert.equal(v.components.f001.material.name, "ASTM A36 structural steel"); assert.equal(v.components.f002.material, null);
const [ring, walls, secret] = v.linked_instances;
assert.deepEqual([ring.editable, ring.inherited.from_revision, ring.inherited.material.id, ring.origin_latest.material.id, ring.differs], [false, 2, "abs", "pc", true]);
assert.match(ring.note, /pins: latest/);
assert.equal(walls.differs, false); assert.equal(walls.inherited.components.a.id, "wood-mdf");
assert.equal(secret.readable, false); assert.ok(!JSON.stringify(secret).includes("abs"));

// set_material: reviewers refused, names resolved, linked refused (container's code passes through), build check, revision saved.
const doc = { id: "d1", name: "Pod", kind: "design", revision: 4, code: "x", files: { "components/f001.py": "a" }, links: { ring: { document_id: "o1", revision: 2 } } };
let saved = null, built = [];
const deps = { buildCheck: async (...a) => { built.push(a); return { status: globalThis.__buildStatus ?? "succeeded", id: "b1" }; }, note: async () => {} };
globalThis.__cadDoc = async (p, method, body) => {
  if (p === "/v1/documents/d1/material") return { status: 200, body: cadView };
  if (p === "/v1/documents/d1/material/edit") {
    if (body.components?.ring) throw new Error("CAD server POST /v1/documents/<id>/material/edit: 422 linked_instance: \"ring\" is a linked part or assembly. Set the material on its origin document (id o1).");
    return { status: 200, body: { revision: 4, code: "x", files: { "components/f001.py": "b" }, changed: !globalThis.__same, message: "Changed material of f001", changes: Object.entries(body.components ?? { document: body.material }).map(([target, to]) => ({ target, from: null, to, changed: !globalThis.__same })) } };
  }
  if (p === "/v1/documents/d1" && method === "GET") return { status: 200, body: doc };
  if (p === "/v1/documents/d1" && method === "PUT") { saved = body; return { status: 200, body: { ...doc, revision: 5 } }; }
  return { status: 404, body: null };
};
const setm = (body, role = "owner") => handleDocMaterial(post("/x", body), env, "acct_one", "d1", role, deps);
assert.equal((await setm({ components: { f001: "steel-a36" } }, "reviewer")).status, 403);
assert.equal((await setm({ components: { f001: "steel-a36" } }, null)).status, 404);
assert.equal(saved, null);
for (const b of [{}, { material: 5 }, { components: [] }, { components: { f001: "no such material" } }, { components: { f001: "my:other" } }, { material: "x", expected_revision: 0 }]) assert.equal((await setm(b)).status, 400, JSON.stringify(b));
let res = await setm({ components: { f001: "Stainless 304" } });
assert.equal(res.status, 200); res = await res.json();
assert.deepEqual([res.changed, res.previous_revision, res.revision, res.build.status], [true, 4, 5, "succeeded"]);
assert.equal(res.changes[0].target, "component f001"); assert.equal(res.changes[0].to, "stainless-304");
assert.equal(saved.preview_build_id, "b1"); assert.equal(saved.revision, 4); assert.equal(saved.message, "Changed material of f001"); assert.deepEqual(saved.links, doc.links);
assert.ok(res.materials.components);
const linked = await setm({ components: { ring: "abs" } });
assert.equal(linked.status, 400); const lj = await linked.json(); assert.equal(lj.detail.code, "linked_instance"); assert.match(lj.detail.message, /origin document/);
globalThis.__same = true; saved = null; built = [];
res = await (await setm({ components: { f001: "steel-a36" } })).json();
assert.equal(res.changed, false); assert.equal(saved, null); assert.equal(built.length, 0);
globalThis.__same = false; globalThis.__buildStatus = "failed";
const failed = await setm({ components: { f001: "steel-a36" } }); assert.equal(failed.status, 422); assert.equal((await failed.json()).detail.code, "build_failed"); assert.equal(saved, null);
const skipped = await setm({ components: { f001: "steel-a36" }, skip_build: true }); assert.equal(skipped.status, 200); assert.equal(saved.preview_build_id, null);
assert.equal(locks.filter((x) => x === true).length, locks.filter((x) => x === false).length);
console.log("ok - materials: list, create (deduped, scoped), view (pinned vs latest), set (reviewer, linked, build check)");

// MCP tools.
assert.deepEqual(MATERIAL_TOOLS.map((t) => t.name), ["list_materials", "create_material", "set_material"]);
const [list, createT, setT] = MATERIAL_TOOLS;
assert.deepEqual(list.call({ query: "plywood", limit: 5 }), { method: "GET", path: "/api/v1/agent/library/materials", query: { query: "plywood", category: undefined, source: undefined, limit: "5" } });
assert.equal(typeof createT.call({ name: "x" }), "string");
assert.deepEqual(createT.call({ name: "Mixed", density_kg_m3: 400, extra: 1 }).body, { name: "Mixed", density_kg_m3: 400 });
assert.equal(typeof setT.call({}), "string");
let c = setT.call({ document_id: "9f6afb0c-299f-46ed-988a-4a7eb5fe7afb", components: { f001: "steel-a36" }, expected_revision: 3 });
assert.equal(c.path, "/api/v1/agent/library/documents/9f6afb0c-299f-46ed-988a-4a7eb5fe7afb/material"); assert.deepEqual(c.body, { components: { f001: "steel-a36" }, expected_revision: 3 });
assert.deepEqual(setT.call({ document_id: "d", clear_material: true }).body, { material: null });
assert.ok(setT.inputSchema.properties.components && !setT.annotations.destructiveHint);
assert.ok(CATEGORIES.includes("other"));
console.log("ok - MCP tool mapping");
