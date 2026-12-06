// Comments through the Worker path: the identity header the Worker adds for the CAD server (src/comments-who.ts), the agent API
// routes (src/library-comments.ts) and the MCP tools (src/mcp-comments.ts). Local only: a fake CAD stub that records requests.
// Run: node test/comments_test.mjs   (from studio-worker)
import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-comments-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const WHO = await bundle(path.join(root, "src", "comments-who.ts"), "who");
const LC = await bundle(path.join(root, "src", "library-comments.ts"), "lc");
const MC = await bundle(path.join(root, "src", "mcp-comments.ts"), "mc");
const MCP = await bundle(path.join(root, "src", "mcp.ts"), "mcp");
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };
const ID = "00000000-0000-4000-8000-000000000001", CID = "a".repeat(32);

// ---- the identity header ----
{
  const forged = new Headers({ "x-cadsi-who": '{"name":"Someone else","via":"web"}', "content-type": "application/json" });
  let h = WHO.withWho(forged, `/v1/documents/${ID}/comments`, { name: "casey", email: "Casey@Example.INVALID" });
  assert.deepEqual(JSON.parse(h.get("x-cadsi-who")), { name: "casey", via: "web", email: "casey@example.invalid" }, "the Worker's own value replaces a forged one, and email is normalized");
  assert.equal(h.get("x-cadsi-comment-scope"), null, "a client-sent scope is dropped until the Worker sets one");
  const scoped = WHO.withCommentScope(h, `/v1/documents/${ID}/comments`, "own");
  assert.equal(scoped.get("x-cadsi-comment-scope"), "own");
  const forgedScope = new Headers({ "x-cadsi-comment-scope": "any" });
  assert.equal(WHO.withCommentScope(forgedScope, `/v1/documents/${ID}/comments`, "own").get("x-cadsi-comment-scope"), "own", "a client-sent scope is replaced");
  assert.deepEqual(JSON.parse(WHO.withWho(new Headers(), `/v1/documents/${ID}/comments`, { name: "casey" }).get("x-cadsi-who")), { name: "casey", via: "web" }, "no email is sent when the person has none");
  for (const p of [`/v1/documents/${ID}/comments/${CID}`, `/v1/documents/${ID}/comments?branch=main`.split("?")[0]]) assert.ok(WHO.withWho(new Headers(), p, { name: "casey" }).get("x-cadsi-who"), p);
  for (const p of [`/v1/documents/${ID}`, `/v1/documents/${ID}/docs`, "/v1/builds", `/v1/documents/${ID}/commentsx`]) assert.equal(WHO.withWho(forged, p, { name: "casey", email: "casey@example.invalid" }).get("x-cadsi-who"), null, p + " carries no identity (and a forged header is dropped)");
  assert.equal(forged.get("x-cadsi-who") !== null, true, "the incoming headers are not changed");
  assert.deepEqual(JSON.parse(WHO.withWho(new Headers(), `/v1/documents/${ID}/comments`, { name: "x".repeat(500) }).get("x-cadsi-who")).name.length, 120);
  const src = fs.readFileSync(path.join(root, "src", "index.ts"), "utf8");
  assert.match(src, /headers = withWho\(headers, path, person\)/, "scopedCad adds it before anything reaches CAD");
  assert.match(src, /withCommentScope\(headers, path, scope\)/, "scopedCad tells CAD whether delete is own-only");
  assert.match(src, /reviewerMayWriteComments\(path, method\)/, "a Reviewer may write comments through scopedCad");
  assert.match(src, /method === "POST" \|\| method === "PATCH" \|\| method === "DELETE"/, "a Reviewer may POST, PATCH or DELETE comments; CAD enforces ownership");
  ok("comments: the Worker tells CAD who is writing, drops a client-sent header, and only on comment routes");
}

// ---- agent routes ----
function world(role = "owner") {
  const hits = [];
  const answer = (url, m) => m === "DELETE" ? new Response(null, { status: 204 }) : new Response(JSON.stringify({ comments: [], url: url.pathname + url.search }), { status: m === "POST" ? 201 : 200, headers: { "content-type": "application/json" } });
  const env = {
    AUTH: { getByName: () => ({ accountEmail: async () => "casey@example.invalid" }) },
    CAD: { getByName: () => ({ async fetch(request) {
      const url = new URL(request.url);
      hits.push({ m: request.method, p: url.pathname + url.search, who: request.headers.get("x-cadsi-who"), body: request.method === "GET" ? null : await request.text() });
      return answer(url, request.method);
    } }) },
  };
  const call = (method, rest, body, query = "") => LC.handleComments(new Request("https://cadsi.studio/api/v1/agent/library/documents/" + ID + "/comments" + query, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), env, "acct_x", ID, rest, role);
  return { hits, call };
}
{
  const w = world();
  let r = await w.call("GET", [], undefined, "?status=open&for_agents=1&branch=wider&junk=1");
  assert.equal(r.status, 200);
  assert.equal(w.hits[0].p, `/v1/documents/${ID}/comments?status=open&branch=wider&for_agents=true`, "only known filters are passed on");
  assert.deepEqual(JSON.parse(w.hits[0].who), { name: "casey", via: "AI agent (MCP)", email: "casey@example.invalid" }, "an agent is recorded as an agent, with the account email and no raw domain shown as the name");
  r = await w.call("POST", [], { body: "Done", parent_id: "p1", author: "person", who: { name: "x" }, status: "resolved" });
  assert.equal(r.status, 201);
  assert.deepEqual(JSON.parse(w.hits[1].body), { body: "Done", parent_id: "p1" }, "only body, parent, for_agents and branch are passed on");
  r = await w.call("POST", [CID, "resolve"], {});
  assert.equal(r.status, 200);
  assert.equal(w.hits[2].m, "PATCH"); assert.equal(w.hits[2].p, `/v1/documents/${ID}/comments/${CID}`); assert.deepEqual(JSON.parse(w.hits[2].body), { status: "resolved" });
  await w.call("POST", [CID, "resolve"], { status: "open" });
  assert.deepEqual(JSON.parse(w.hits[3].body), { status: "open" });
  assert.equal((await w.call("POST", [CID, "resolve"], { status: "bogus" })).status, 400);
  assert.equal((await w.call("POST", ["nope", "resolve"], {})).status, 404);
  assert.equal((await w.call("DELETE", [], undefined)).status, 405, "an agent can't delete comments");
  assert.equal((await w.call("DELETE", [CID], undefined)).status, 404);
  assert.equal(w.hits.length, 4, "refusals never reach CAD");
  ok("comments agent API: list filters, reply, resolve and reopen reach CAD as the agent; nothing else passes");
}
{
  for (const role of ["viewer", null]) {
    const w = world(role);
    assert.equal((await w.call("POST", [], { body: "x" })).status, 404, String(role));
    assert.equal((await w.call("POST", [CID, "resolve"], {})).status, 404, String(role));
    assert.equal(w.hits.length, 0, "no write reaches CAD for " + role);
  }
  const reviewer = world("reviewer");
  assert.equal((await reviewer.call("GET", [])).status, 200, "a Reviewer can read comments");
  assert.equal((await reviewer.call("POST", [], { body: "Looks good" })).status, 201, "a Reviewer may add a comment");
  assert.equal((await reviewer.call("POST", [CID, "resolve"], {})).status, 200, "a Reviewer may resolve a comment");
  assert.equal((await reviewer.call("DELETE", [], undefined)).status, 405, "a Reviewer still can't delete through the agent API");
  assert.ok(reviewer.hits.length >= 3, "Reviewer add and resolve reach CAD");
  const w = world("editor");
  assert.equal((await w.call("POST", [], { body: "x" })).status, 201);
  ok("comments agent API: a Reviewer may add, reply and resolve; the agent API still has no delete; anyone without a role still cannot write");
}

// ---- MCP tools ----
{
  const by = Object.fromEntries(MC.COMMENT_TOOLS.map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(by), ["list_comments", "add_comment", "resolve_comment"]);
  assert.deepEqual(by.list_comments.call({ document_id: ID, for_agents: true, status: "open" }), { method: "GET", path: `/api/v1/agent/library/documents/${ID}/comments`, query: { status: "open", for_agents: "true" } });
  assert.deepEqual(by.add_comment.call({ document_id: ID, body: "hi", parent_id: CID }), { method: "POST", path: `/api/v1/agent/library/documents/${ID}/comments`, body: { body: "hi", parent_id: CID } });
  assert.deepEqual(by.resolve_comment.call({ document_id: ID, comment_id: CID }), { method: "POST", path: `/api/v1/agent/library/documents/${ID}/comments/${CID}/resolve`, body: {} });
  assert.equal(typeof by.add_comment.call({ document_id: ID }), "string");
  assert.equal(by.list_comments.annotations.readOnlyHint, true);
  assert.ok(["list_comments", "add_comment", "resolve_comment"].every((n) => MCP.TOOLS.some((t) => t.name === n)), "registered");
  assert.ok(!MCP.TOOLS.some((t) => /delete_comment/.test(t.name)), "no delete tool");
  ok("comments MCP tools: list_comments, add_comment, resolve_comment map onto the agent API; no delete");
}
console.log(`\n${passed} passed`);
