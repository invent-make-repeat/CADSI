// Unit test for the CAD image switch (src/index.ts CadContainer.ensureImage). Local only: the real Durable Object class
// with node:sqlite storage, a fake R2 and a fake container runtime held in memory. No network, no token, no deploy.
// Run: node test/image_switch_test.mjs   (from studio-worker)
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-imgswitch-"));
fs.writeFileSync(path.join(dir, "cf-stub.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
const root = path.resolve(import.meta.dirname, "..");
const out = path.join(dir, "index.mjs");
await build({ entryPoints: [path.join(root, "src", "index.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", alias: { "cloudflare:workers": path.join(dir, "cf-stub.mjs") } });
const { CadContainer } = await import(out);
const EXPECTED = /IMAGE_VERSION = "([^"]+)"/.exec(fs.readFileSync(path.join(root, "src", "image-version.ts"), "utf8"))[1];
globalThis.scheduler = { wait: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2))) };
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };

// A fake container runtime: one instance at a time. `old` = the 9:22-style image (no image_version, no builds_running).
function runtime({ old = true, files = {}, builds = [], manifestFails = false } = {}) {
  const trace = [];
  const rt = { trace, destroyed: 0, starts: 0, ids: 0, inst: null, manifestFails };
  const instance = (version, f, b, started) => ({ version, files: new Map(Object.entries(f)), builds: b, started, id: ++rt.ids });
  rt.inst = instance(old ? null : EXPECTED, files, builds, true);
  rt.starts = 0;
  rt.container = {
    get running() { return rt.inst !== null; },
    images: { cad: "cad-image" },
    start() { rt.starts++; trace.push("start"); rt.inst = instance(EXPECTED, {}, [], false); },
    async destroy() { rt.destroyed++; trace.push("destroy"); rt.inst = null; },
    async setInactivityTimeout() {},
    getTcpPort() { return { fetch: async (u, init = {}) => {
      const url = new URL(String(u)); const i = rt.inst; const m = init.method ?? "GET";
      if (!i) throw new Error("container not running");
      if (url.pathname === "/health") return Response.json(i.version ? { ok: true, image_version: i.version } : { ok: true });
      if (url.pathname === "/__cadsi/status") {
        const s = { started: i.started, restored: 0 };
        if (i.version) s.builds_running = i.builds.filter((b) => b.status === "queued" || b.status === "running").length;
        return Response.json(s);
      }
      if (url.pathname === "/v1/builds") return Response.json({ builds: i.builds });
      if (url.pathname === "/__cadsi/manifest") {
        if (rt.manifestFails) return new Response("no", { status: 500 });
        return Response.json({ files: Object.fromEntries([...i.files].map(([p, v]) => [p, ["sha-" + v, v.length]])), skipped: [] });
      }
      if (url.pathname === "/__cadsi/file" && m === "PUT") { i.files.set(url.searchParams.get("path"), Buffer.from(await new Response(init.body).arrayBuffer()).toString()); trace.push("restore " + url.searchParams.get("path")); return Response.json({ ok: true }); }
      if (url.pathname === "/__cadsi/file") { const v = i.files.get(url.searchParams.get("path")); return v === undefined ? new Response("", { status: 404 }) : new Response(v); }
      if (url.pathname === "/__cadsi/start") { i.started = true; trace.push("cad-start"); return Response.json({ ok: true }); }
      if (url.pathname === "/v1/slow-write" && rt.hold) await rt.hold;
      return Response.json({ served_by: i.version ?? "old", instance: i.id });
    } }; },
  };
  return rt;
}
function r2() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? { arrayBuffer: async () => new TextEncoder().encode(m.get(k)).buffer } : null; },
    async put(k, v) { m.set(k, Buffer.from(v).toString()); }, async delete(k) { m.delete(k); } };
}
function durable(rt, data) {
  const db = new DatabaseSync(":memory:");
  const ctx = { container: rt.container, alarmAt: null,
    storage: { sql: { exec(sql, ...params) { const s = db.prepare(sql); const rows = /^\s*select/i.test(sql) ? s.all(...params) : (s.run(...params), []); return { toArray: () => rows, one: () => rows[0] }; } },
      async setAlarm(t) { ctx.alarmAt = t; } },
    blockConcurrencyWhile: (f) => f(), waitUntil() {} };
  const d = new CadContainer(ctx, { DATA: data });
  d.events = () => db.prepare("SELECT kind, detail FROM events ORDER BY rowid").all();
  return { d, ctx };
}
const keys = (data) => [...data.m.keys()].map((k) => k.replace(/^.*?(catalog\.json|docs\/.*|projects\/.*)$/, "$1")).sort();

// 1. Old image running (kept awake by tabs), nothing building: store, stop, start the new image, restore, serve.
{
  const rt = runtime({ files: { "catalog.json": "{cat}", "projects/p1/main.py": "print(1)" } });
  const data = r2(); const { d } = durable(rt, data);
  const res = await d.fetch(new Request("http://do/v1/local/context"));
  const body = await res.json();
  assert.equal(rt.destroyed, 1); assert.equal(rt.starts, 1);
  assert.equal(body.served_by, EXPECTED, "the request after the switch is served by the new image");
  assert.deepEqual(keys(data), ["catalog.json", "projects/p1/main.py"], "every file stored in R2 before the stop");
  assert.deepEqual(rt.trace.filter((x) => !x.startsWith("restore")), ["destroy", "start", "cad-start"]);
  assert.ok(rt.trace.includes("restore catalog.json") && rt.trace.includes("restore projects/p1/main.py"), "files restored into the new image");
  assert.ok(rt.trace.indexOf("restore catalog.json") < rt.trace.indexOf("cad-start"), "restored before CAD starts");
  assert.ok(d.events().some((e) => e.kind === "image-switch" && e.detail.includes(EXPECTED)));
  const again = await (await d.fetch(new Request("http://do/v1/local/updates"))).json();
  assert.equal(rt.destroyed, 1, "only once"); assert.equal(again.served_by, EXPECTED);
  ok("old-image /health: files stored, old container stopped, new image started, files restored, served by new image");
}
// 2. Old image mid-build: no switch now; served by the old one; alarm set. After the build, the alarm switches.
{
  const builds = [{ id: "b1", status: "running" }];
  const rt = runtime({ files: { "catalog.json": "{cat}" }, builds });
  const data = r2(); const { d, ctx } = durable(rt, data);
  const body = await (await d.fetch(new Request("http://do/v1/builds/b1"))).json();
  assert.equal(body.served_by, "old"); assert.equal(rt.destroyed, 0); assert.ok(ctx.alarmAt, "recheck alarm set");
  assert.ok(d.events().some((e) => e.kind === "image-switch-waiting"));
  const again = await (await d.fetch(new Request("http://do/v1/builds/b1"))).json();
  assert.equal(again.served_by, "old"); assert.equal(rt.destroyed, 0, "still building: never interrupted");
  builds[0].status = "done";
  await d.alarm();
  assert.equal(rt.destroyed, 1); assert.equal(rt.starts, 1);
  assert.ok(rt.trace.includes("cad-start"), "new image restored and CAD started by the alarm");
  assert.equal((await (await d.fetch(new Request("http://do/v1/local/context"))).json()).served_by, EXPECTED);
  ok("old image with a running build: not switched mid-build; switched by the alarm once the build finished");
}
// 3. Old image, files cannot be stored: never stopped (no document can be lost).
{
  const rt = runtime({ files: { "catalog.json": "{cat}" }, manifestFails: true });
  const { d } = durable(rt, r2());
  const body = await (await d.fetch(new Request("http://do/v1/local/context"))).json();
  assert.equal(rt.destroyed, 0); assert.equal(body.served_by, "old");
  assert.ok(d.events().some((e) => e.kind === "image-switch-deferred"));
  ok("old image whose files cannot be stored first: not stopped");
}
// 4. Already the expected image: nothing happens.
{
  const rt = runtime({ old: false, files: { "catalog.json": "{cat}" } });
  const { d } = durable(rt, r2());
  const body = await (await d.fetch(new Request("http://do/v1/local/context"))).json();
  assert.equal(rt.destroyed, 0); assert.equal(rt.starts, 0); assert.equal(body.served_by, EXPECTED);
  ok("expected image running: no switch");
}
// 5. Old image running but CAD not started yet (nothing to store): switched straight away.
{
  const rt = runtime(); rt.inst.started = false;
  const { d } = durable(rt, r2());
  await d.fetch(new Request("http://do/health"));
  assert.equal(rt.destroyed, 1); assert.equal(rt.starts, 1);
  ok("old image with CAD not started: replaced before anything runs on it");
}
// 6. A change (e.g. a build being submitted) still on its way to the old container: no switch until it has answered.
{
  const builds = [{ id: "b1", status: "running" }];
  const rt = runtime({ files: { "catalog.json": "{cat}" }, builds });
  const { d } = durable(rt, r2());
  await d.fetch(new Request("http://do/v1/local/context")); // deferred: a build is running
  let release; rt.hold = new Promise((r) => { release = r; });
  const pending = d.fetch(new Request("http://do/v1/slow-write", { method: "POST", body: "{}" }));
  await new Promise((r) => setTimeout(r, 20));
  builds[0].status = "done";
  await d.alarm();
  assert.equal(rt.destroyed, 0, "a write in flight blocks the switch");
  assert.ok(d.events().some((e) => e.kind === "image-switch-waiting" && e.detail.includes("writes_in_flight")));
  release(); assert.equal((await (await pending).json()).served_by, "old");
  await d.alarm();
  assert.equal(rt.destroyed, 1); assert.equal(rt.starts, 1);
  ok("write in flight to the old container: switch waits for it, then happens");
}
// 7. The version file the image copies matches the Worker's constant.
{
  assert.equal(fs.readFileSync(path.join(root, "container", "image-version.txt"), "utf8").trim(), EXPECTED);
  assert.ok(fs.readFileSync(path.join(root, "container", "Dockerfile"), "utf8").includes("COPY container/image-version.txt /opt/cadsi/image-version.txt"));
  ok("image-version.txt (copied into the image) == IMAGE_VERSION (Worker)");
}
console.log(`${passed} passed`);
