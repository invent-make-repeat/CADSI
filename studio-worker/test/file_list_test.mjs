// File › Open's list (src/file-list.ts): the Worker pages /v1/documents for GET /v1/files, so a shared file older than the
// workspace's newest 100 still reaches the person it was shared with. Local only: the real AuthStore SQL (node:sqlite), a fake
// CAD server, placeholder addresses, no token, no network.   Run: node test/file_list_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-files-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const bundle = async (entry, name) => {
  const out = path.join(dir, name + ".mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
  return import(out);
};
const FL = await bundle(path.join(root, "src", "file-list.ts"), "fl");
const SH = await bundle(path.join(root, "src", "shares.ts"), "sh");
const AUTH = await bundle(path.join(root, "src", "auth.ts"), "auth");
globalThis.fetch = async () => { throw new Error("no outbound calls in tests"); };
const origLog = console.log;
console.log = (...a) => { const line = a.map(String).join(" "); if (line.startsWith("ok -")) origLog(line); };
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };

const db = new DatabaseSync(path.join(dir, "w.sqlite"));
const sql = { exec(q, ...params) {
  const stmt = db.prepare(q);
  const rows = /^\s*(select|pragma)/i.test(q) ? stmt.all(...params) : (stmt.run(...params), []);
  return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
} };
const s = new AUTH.AuthStore({ storage: { sql, transactionSync(fn) { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } } } }, {});
const owner = await s.ensureAccount("owner@example.invalid");
await s.workspaceOwnerId();
const guest = await s.ensureAccount("guest@example.invalid");
await s.setCadOwner("f", "lib", owner.id);

// 250 live files in the owner's folder (newest first by updated_at), one trashed, a study and a CAM program among them.
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const docs = [];
for (let n = 0; n < 250; n++) docs.push({ id: id(n), name: (n === 249 ? "Old shared pod" : "Doc " + n), kind: n === 10 ? "study" : n === 11 ? "program" : "design", folder_id: "lib", updated_at: String(100000 - n).padStart(8, "0") });
docs.push({ id: id(999), name: "Gone", kind: "design", folder_id: "lib", updated_at: "99999999", deleted_at: "x" });
const OLD = id(249);
const calls = [];
// Fake CAD server: /v1/documents honours search, kind, limit (max 100) and offset like cad_server.py; /v1/files returns
// only the newest 100 and ignores paging (the bug).
const live = (q) => docs.filter((d) => !d.deleted_at && d.name.toLowerCase().includes((q.get("search") ?? "").toLowerCase()) && (!q.get("kind") || q.get("kind") === d.kind)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
const r = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const cadFetch = async (p) => {
  const u = new URL(p, "https://cadsi.internal");
  calls.push(u.pathname + u.search);
  if (u.pathname === "/v1/documents") { const off = Number(u.searchParams.get("offset") ?? 0), lim = Math.min(Number(u.searchParams.get("limit") ?? 100), 100); return r({ documents: live(u.searchParams).slice(off, off + lim) }); }
  if (u.pathname === "/v1/files") return r({ files: live(u.searchParams).slice(0, 100) });
  if (u.pathname === "/v1/folders") return r({ folders: [{ id: "lib", name: "NGP", parent_id: null }] });
  if (u.pathname === "/v1/trash") return r({ documents: [] });
  return r({ detail: "unexpected" }, 500);
};
const env = { AUTH: { getByName: () => new Proxy(s, { get: (t, p) => (typeof t[p] === "function" ? t[p].bind(t) : t[p]) }) }, CAD: { getByName: () => ({ fetch: (req) => cadFetch(new URL(req.url).pathname + new URL(req.url).search) }) } };

// The recipient has a project share on the oldest file only.
await s.itemShareAdd([OLD], owner.id, [{ email: "guest@example.invalid", role: "reviewer" }]);
const a = await SH.scopeFor(env, guest), t = await SH.folderTree(env);
const visible = (files) => files.filter((d) => !!SH.roleOf("d", d.id, a, t));

{
  const before = (await (await cadFetch("/v1/files")).json()).files;
  assert.equal(before.length, 100);
  assert.equal(visible(before).length, 0, "the old CAD list hides the shared file");
  ok("the CAD server's /v1/files alone would show the recipient nothing (the bug)");
  calls.length = 0;
  const res = await FL.allFiles(cadFetch, new URLSearchParams());
  assert.equal(res.status, 200);
  const all = (await res.json()).files;
  assert.equal(all.length, 250, "every live file, trashed ones left out");
  assert.equal(new Set(all.map((d) => d.id)).size, 250, "each once");
  assert.ok(calls.every((c) => c.startsWith("/v1/documents?")) && calls.length === 3, calls.join(" "));
  assert.ok(all.some((d) => d.kind === "study") && all.some((d) => d.kind === "program"), "studies and CAM programs kept");
  assert.deepEqual(all.map((d) => d.id), live(new URLSearchParams()).map((d) => d.id), "newest first, same order as the CAD list");
  const seen = visible(all);
  assert.deepEqual(seen.map((d) => d.id), [OLD]);
  ok("with more than 100 files a recipient still sees a shared file older than the newest 100 (and only that)");
  const ownerScope = await SH.scopeFor(env, owner);
  assert.equal(all.filter((d) => !!SH.roleOf("d", d.id, ownerScope, t)).length, 250);
  ok("the owner's File › Open lists every file, not just the newest 100");
}
{
  const byName = (await (await FL.allFiles(cadFetch, new URLSearchParams({ search: "old SHARED" }))).json()).files;
  assert.deepEqual(byName.map((d) => d.id), [OLD]);
  const studies = (await (await FL.allFiles(cadFetch, new URLSearchParams({ kind: "study" }))).json()).files;
  assert.deepEqual(studies.map((d) => d.kind), ["study"]);
  ok("search and kind are passed through to every page");
  const failing = await FL.allFiles(async () => new Response("no", { status: 503 }), new URLSearchParams());
  assert.equal(failing.status, 503);
  ok("a failed CAD page is returned as it came, not as an empty list");
}
origLog(passed + " passed");
