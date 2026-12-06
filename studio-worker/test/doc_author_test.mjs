// Who made each saved version (src/doc-author.ts) and undoing a Bot change: the author header the Worker sets for a person
// and for a Bot (agent token label), a forged header dropped, never an email, and Undo allowed only in Edit mode.
// Local only, with a fake CAD stub that records requests. Run: node test/doc_author_test.mjs   (from studio-worker)
import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-author-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const A = await bundle(path.join(root, "src", "doc-author.ts"), "author");
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };
const ID = "00000000-0000-4000-8000-000000000001";
const read = (h) => { const v = h.get("x-cadsi-author"); return v === null ? null : JSON.parse(v); };

// ---- a person ----
{
  const forged = new Headers({ "x-cadsi-author": '{"kind":"bot","name":"Forged"}', "content-type": "application/json" });
  const h = A.withAuthor(forged, A.personAuthor({ name: "casey" }));
  assert.deepEqual(read(h), { kind: "person", name: "casey" }, "the Worker's own value replaces a forged one");
  assert.equal(read(A.withAuthor(forged, null)), null, "a forged header is dropped when the Worker names nobody");
  assert.equal(forged.get("x-cadsi-author") !== null, true, "the incoming headers are not changed");
  assert.deepEqual(read(A.withAuthor(new Headers(), A.personAuthor({ name: "casey@example.invalid" }))), { kind: "person", name: "casey" }, "a display name is never an email");
  assert.deepEqual(read(A.withAuthor(new Headers(), A.personAuthor({ name: "" }))), { kind: "person", name: "Someone" });
  assert.equal(read(A.withAuthor(new Headers(), A.personAuthor({ name: "x".repeat(500) }))).name.length, 120);
  const accent = A.withAuthor(new Headers(), A.personAuthor({ name: "Zoë" }));
  assert.deepEqual(read(accent), { kind: "person", name: "Zoë" }, "a name with accents survives as a valid header");
  ok("attribution: a person is recorded by display name (never email); a client-sent author header is dropped");
}

// ---- a Bot (agent token label) through the wrapped CAD binding ----
{
  const hits = [];
  const stub = { async fetch(request) { hits.push({ m: request.method, p: new URL(request.url).pathname, author: read(request.headers), body: await request.text() }); return new Response("{}", { headers: { "content-type": "application/json" } }); } };
  const ns = { getByName: () => stub, get: () => stub, idFromName: (n) => n };
  const cad = A.authoredCad(ns, A.botAuthor("Agent01"));
  await cad.getByName("studio").fetch(new Request("https://cadsi.internal/v1/documents/" + ID, { method: "PUT", headers: { "x-cadsi-author": '{"kind":"person","name":"Forged"}', "content-type": "application/json" }, body: JSON.stringify({ code: "x" }) }));
  await cad.getByName("studio").fetch(new Request("https://cadsi.internal/v1/documents", { method: "POST", body: "{}" }));
  await cad.getByName("studio").fetch("https://cadsi.internal/v1/documents/" + ID);
  assert.deepEqual(hits.map((h) => h.author), Array(3).fill({ kind: "bot", name: "Agent01" }), "every request a Bot's call makes names the Bot, whatever it sent");
  assert.equal(hits[0].body, '{"code":"x"}', "the body is passed on unchanged");
  assert.deepEqual(A.botAuthor("  ").name, "Bot", "an unlabeled Bot is still a Bot");
  assert.equal(A.botAuthor("ci@bot.example").name, "ci", "a label that looks like an address is not shown as one");
  const plain = A.authoredCad(ns, A.botAuthor("Other"));
  await plain.getByName("studio").fetch(new Request("https://cadsi.internal/x", { method: "PUT", body: "a" }));
  assert.equal(hits[3].author.name, "Other", "one Bot's wrapper never leaks into another's");
  ok("attribution: a Bot's saves reach CAD named by its token label, and a forged author header is replaced");
}

// ---- undo: Edit mode only ----
{
  const p = `/v1/documents/${ID}/history/undo`;
  assert.equal(A.undoRefused("POST", p, "edit"), null, "Edit mode may undo");
  for (const mode of [null, "review", "view", ""]) {
    const r = A.undoRefused("POST", p, mode);
    assert.equal(r.status, 403, `mode ${mode} refused`);
    assert.equal((await r.json()).detail.code, "review_mode");
  }
  assert.equal(A.undoRefused("GET", p, "edit").status, 405);
  assert.equal(A.undoRefused("POST", `/v1/documents/${ID}/history/restore`, null), null, "other routes are not touched here");
  assert.equal(A.undoRefused("POST", `/v1/documents/${ID}/history/undo/x`, null), null);
  ok("undo: refused outside Edit mode (Review mode) and for anything but POST");
}

// ---- wiring ----
{
  const index = fs.readFileSync(path.join(root, "src", "index.ts"), "utf8");
  assert.match(index, /headers = withAuthor\(headers, personAuthor\(person\)\)/, "scopedCad names the signed-in person before anything reaches CAD");
  assert.match(index, /undoRefused\(method, path, request\.headers\.get\("x-cadsi-mode"\)\)/, "scopedCad refuses undo outside Edit mode");
  assert.match(index, /mutating && !VIEW_POSTS\.test\(path\) && !reviewerMayWriteComments\(path, method\) && !canChange\(role\)\) return reviewerRefused\(\)/, "a Reviewer or viewer's change (undo included) is refused by the share role check");
  assert.ok(index.indexOf("undoRefused(") < index.indexOf("const a: Scope = await scopeFor"), "the mode check comes before CAD is reached");
  const lib = fs.readFileSync(path.join(root, "src", "library.ts"), "utf8");
  assert.match(lib, /authoredCad\(env\.CAD, botAuthor\(await store\(env\)\.agentLabel\(tokenId\)\)\)/, "every agent request wraps CAD with the Bot's author");
  assert.ok(lib.indexOf("authoredCad(") < lib.indexOf("handleAgentDocuments(request"), "wrapped before any document route runs");
  const auth = fs.readFileSync(path.join(root, "src", "auth.ts"), "utf8");
  assert.match(auth, /async agentLabel\(tokenId: string\)/);
  assert.match(auth, /SELECT label FROM agent_tokens WHERE id = \?/);
  assert.match(auth, /SELECT name FROM mcp_grants WHERE id = \?/);
  ok("wiring: the Worker sets the author for people and Bots, and checks undo before CAD sees it");
}
console.log(`\n${passed} passed`);
