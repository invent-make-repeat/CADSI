// Part number and Description: the Worker's request checks (src/library-meta.ts) and the MCP tool's mapping (src/mcp-meta.ts).
// Local only, no network.   Run: node test/library_meta_test.mjs   (from studio-worker)
import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-meta-"));
const out = path.join(dir, "meta.mjs");
await build({ entryPoints: ["src/mcp-meta.ts"], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent",
  external: ["cloudflare:*", "node:*"], plugins: [{ name: "stub", setup(b) { b.onResolve({ filter: /^\.\/(library|auth|library-cad)$/ }, (a) => ({ path: a.path, namespace: "stub" })); b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: 'export const AGENT_PREFIX = "/api/v1/agent"; export const store = () => ({});', loader: "js" })); } }] });
const meta = await build({ entryPoints: ["src/library-meta.ts"], bundle: true, format: "esm", platform: "node", outfile: path.join(dir, "lib.mjs"), logLevel: "silent",
  plugins: [{ name: "stub", setup(b) { b.onResolve({ filter: /^\.\/(auth|library-cad)$/ }, (a) => ({ path: a.path, namespace: "stub" })); b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const store = () => globalThis.__store ?? ({}); export const cadJson = async (_e, path, method) => globalThis.__cad ? globalThis.__cad(path, method) : ({});", loader: "js" })); } }] });
void meta;
const { METADATA_TOOLS } = await import(out);
const { metadataBody, linkedView, handleMetadata } = await import(path.join(dir, "lib.mjs"));

const ok = (b) => { const r = metadataBody(b); assert.ok("send" in r, JSON.stringify(r)); return r.send; };
const bad = (b) => { const r = metadataBody(b); assert.ok("problem" in r, "should be refused: " + JSON.stringify(b)); return r.problem; };

// Fields are trimmed; "" and null clear; fields left out are not sent.
assert.deepEqual(ok({ part_number: "  K02 ", description: "Entry sign" }), { part_number: "K02", description: "Entry sign" });
assert.deepEqual(ok({ description: null }), { description: "" });
assert.deepEqual(ok({ part_number: "" }), { part_number: "" });
assert.ok(!("description" in ok({ part_number: "K02" })));
// Limits and shapes.
bad({}); bad({ part_number: 5 }); bad({ part_number: "a".repeat(65) }); bad({ part_number: "a\nb" }); bad({ description: "x".repeat(501) }); bad({ description: "bad\u0000text" });
assert.ok(ok({ description: "line one\nline two" }).description.includes("\n"));
// Instance overrides.
assert.deepEqual(ok({ instance_properties: { signage: { description: "Sign" }, gone: null } }), { instance_properties: { signage: { description: "Sign" }, gone: null } });
bad({ instance_properties: [] }); bad({ instance_properties: { a: { color: "x" } } }); bad({ instance_properties: { "": {} } }); bad({ instance_properties: { a: { part_number: 1 } } });

// The MCP tool: one tool, maps to the metadata route with only the fields given; refuses a missing id.
assert.equal(METADATA_TOOLS.length, 1);
const tool = METADATA_TOOLS[0];
assert.equal(tool.name, "set_document_metadata");
assert.equal(typeof tool.call({ part_number: "x" }), "string");
const call = tool.call({ document_id: "9f6afb0c-299f-46ed-988a-4a7eb5fe7afb", description: "Hi", expected_revision: 3, extra: 1 });
assert.equal(call.method, "POST");
assert.equal(call.path, "/api/v1/agent/library/documents/9f6afb0c-299f-46ed-988a-4a7eb5fe7afb/metadata");
assert.deepEqual(call.body, { description: "Hi", expected_revision: 3 });
assert.equal(tool.annotations.destructiveHint, false);
console.log("ok - part number and description: request checks and MCP tool mapping");

// Linked instances: read only, the origin's current values; the origin's values are left out when the caller can't read it.
globalThis.__store = { cadOwnsDocument: async (_a, id) => id === "mine", cadLock: async () => true, cadDocNote: async () => {} };
const rows = [
  { instance: "acc_rail", link: "acc_rail", document_id: "mine", name: "Rail", kind: "part", pinned_revision: 2, latest_revision: 3, part_number: "NGP-ACC-RAIL", description: "Rail piece" },
  { instance: "ring", link: "ring", document_id: "theirs", name: "Secret", kind: "design", pinned_revision: 1, latest_revision: 2, part_number: "SECRET-1", description: "Hidden" },
];
const view = await linkedView({}, "acct", rows);
assert.deepEqual(view[0].effective, { part_number: "NGP-ACC-RAIL", description: "Rail piece" });
assert.equal(view[0].editable, false); assert.equal(view[0].edit_in, "mine"); assert.equal(view[0].readable, true); assert.equal(view[0].override, null);
assert.equal(view[1].readable, false);
assert.ok(!JSON.stringify(view[1]).includes("SECRET") && !JSON.stringify(view[1]).includes("Hidden") && !JSON.stringify(view[1]).includes("Secret"));
assert.equal(await linkedView({}, "acct", undefined), undefined);
// GET carries them; a POST the CAD server refuses for a linked instance says to edit the origin.
globalThis.__cad = (p, m) => m === "PUT" ? Promise.reject(new Error("CAD server PUT /v1/documents/<id>/properties: 422 \"acc_rail\" is a linked part or assembly, so it is read only in this design. Edit its part number and description in the origin document (id mine).")) : { status: 200, body: { id: "d1", name: "Pod", revision: 3, instance_properties: { f001: { part_number: "F1" } }, ignored_linked_overrides: 2, linked_instances: rows } };
const got = await (await handleMetadata(new Request("https://x/", { method: "GET" }), {}, "acct", "d1", null)).json();
assert.equal(got.linked_instances.length, 2); assert.equal(got.ignored_linked_overrides, 2); assert.deepEqual(Object.keys(got.instance_properties), ["f001"]);
const refused = await handleMetadata(new Request("https://x/", { method: "POST", body: JSON.stringify({ instance_properties: { acc_rail: { description: "x" } } }) }), {}, "acct", "d1", "owner");
assert.equal(refused.status, 400);
const refusedBody = await refused.json();
assert.equal(refusedBody.detail.code, "linked_instance"); assert.match(refusedBody.detail.message, /origin document/);
console.log("ok - linked instances: origin values, access respected, overrides refused");
console.log("all passed");
fs.rmSync(dir, { recursive: true, force: true });
