// Unit test for src/assistant-checks.ts (build-reliability helpers for Grok test runs). Local only, no network.
// Run: node test/assistant_checks_test.mjs   (from studio-worker)
import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadsi-checks-"));
const root = path.resolve(import.meta.dirname, "..");
const out = path.join(dir, "checks.mjs");
await build({ entryPoints: [path.join(root, "src", "assistant-checks.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent" });
const C = await import(out);
let passed = 0;
const ok = (n) => { passed++; console.log("ok -", n); };

// ---- duplicate ids: renamed when nothing else names them, refused when something does ----
{
  const src = 'model = Model()\nmodel.sketch("sk", on="XY")\nmodel.extrude("body", "sk", distance=5, op="new")\nmodel.cylinder("body", radius=2, op="cut")\nresult = model\n';
  const l = C.lintSource(src);
  assert.deepEqual(l.errors, []);
  assert.equal(l.renamed.length, 1); assert.equal(l.renamed[0].to, "body_2");
  assert.match(l.code, /model\.cylinder\("body_2"/); assert.match(l.code, /model\.extrude\("body", "sk"/);
  // three uses get body_2 and body_3; an existing body_2 is not reused
  const l3 = C.lintSource('model.box("a", 1, 1, 1)\nmodel.box("a", 2, 2, 2, op="join")\nmodel.box("a", 3, 3, 3, op="join")\nmodel.box("a_2", 1, 1, 1, op="join")\n');
  assert.deepEqual(l3.renamed.map((r) => r.to), ["a_3", "a_4"]); assert.deepEqual(l3.errors, []);
  // an id that other lines refer to by name can't be renamed safely: a clear error, nothing changed
  const ref = 'model.extrude("e", "sk", distance=5)\nmodel.extrude("e", "sk", distance=6, op="join")\nmodel.fillet("f", edges=["e.side(sk.side1)"])\n';
  const lr = C.lintSource(ref);
  assert.equal(lr.errors.length, 1); assert.match(lr.errors[0], /Feature id 'e' is used 2 times \(lines 1, 2\)/); assert.equal(lr.code, ref);
  // a comment or a different method is not a feature call
  assert.deepEqual(C.lintSource('# model.box("a", 1,1,1)\nmodel.box("a", 1, 1, 1)\nx = model.bodies("a")\n').renamed, []);
  ok("duplicate feature ids get their own ids (or a clear error when referenced)");
}
// ---- negative / invalid ids ----
{
  const l = C.lintSource('model.hole("hole_-1", on="top", points=[(1, 2)])\nmodel.fillet("f", edges=["hole_-1.rim"])\nmodel.box("Top", 1, 1, 1)\n');
  assert.deepEqual(l.errors, []);
  assert.match(l.code, /model\.hole\("hole_neg1"/); assert.match(l.code, /"hole_neg1\.rim"/); assert.match(l.code, /model\.box\("top"/);
  assert.equal(l.renamed.length, 2);
  const n = C.lintSource('model.cylinder(-3, radius=2)\nmodel.cylinder(7, radius=2)\nmodel.box("f_neg3", 1, 1, 1)\n');
  assert.match(n.code, /model\.cylinder\("f_neg3_2"/); assert.match(n.code, /model\.cylinder\("f_7"/);
  assert.equal(C.normalizeId("-3"), "neg3"); assert.equal(C.normalizeId("Hole 2"), "hole_2"); assert.equal(C.normalizeId("\u22125"), "neg5");
  ok("negative-number, capitalised, spaced and numeric ids become valid unique ids, references included");
}
// ---- identical coincident bodies ----
{
  const src = 'model.extrude("r1", "sk", distance=100, op="new", body="rail")\nmodel.extrude("r2", "sk", distance=100, op="new", body="rail_2")\nmodel.extrude("r3", "sk", distance=100, op="new", body="rail_3")\n';
  const l = C.lintSource(src);
  assert.deepEqual(l.errors, [], "the engine builds them as separate solids: never refused"); assert.equal(l.code, src);
  assert.equal(l.notes.length, 1); assert.match(l.notes[0], /'r1', 'r2', 'r3'/); assert.match(l.notes[0], /separate solids/);
  const apart = 'model.extrude("r1", "sk", distance=100, op="new", body="a")\nmodel.extrude("r2", "sk", distance=100, op="new", body="b", at=(30, 0, 0))\nmodel.box("x", 1, 1, 1)\nmodel.box("y", 1, 1, 1, op="join")\n';
  assert.deepEqual(C.lintSource(apart).errors, []); assert.equal(C.lintSource(apart).notes, undefined);
  ok("identical new bodies in the same place are noted, not refused; different positions are fine");
}
// ---- build check ----
{
  const intent = { change: false, flip: false };
  const prevSrc = 'model.sketch("sk", on="XY")\nmodel.extrude("plate", "sk", distance=10, op="new")\nmodel.hole("top_0", on="plate.top", points=[(1, 1)])\nmodel.hole("top_1", on="plate.top", points=[(2, 2)])\n';
  const prev = { solids: 1, volume: 1000, size: [10, 10, 10], features: [{ id: "plate" }, { id: "top_0" }, { id: "top_1" }] };
  // model 76: a step that built fine but rewrote the source without the two earlier holes
  const next = { solids: 1, volume: 980, size: [10, 10, 10], features: [{ id: "plate" }, { id: "side_0" }] };
  const nowSrc = 'model.sketch("sk", on="XY")\nmodel.extrude("plate", "sk", distance=10, op="new")\nmodel.hole("side_0", on="plate.side", points=[(1, 1)])\n';
  let c = C.buildCheck(prev, next, prevSrc, nowSrc, intent);
  assert.deepEqual(c.dropped_features, ["top_0", "top_1"]); assert.equal(c.unresolved.length, 1); assert.match(c.unresolved[0], /top_0, top_1/);
  assert.equal(c.volume.change_pct, -2); assert.deepEqual(c.size.after, [10, 10, 10]);
  // the same removal when the user asked for it is reported but not unresolved
  c = C.buildCheck(prev, next, prevSrc, nowSrc, { change: true, flip: false });
  assert.equal(c.dropped_features.length, 2); assert.equal(c.unresolved.length, 0); assert.equal(c.warnings.length, 1);
  // an extrude whose distance changed sign
  c = C.buildCheck({ solids: 1, volume: 100 }, { solids: 1, volume: 100.5 }, 'model.extrude("e", "sk", distance=5)\n', 'model.extrude("e", "sk", distance=-5)\n', intent);
  assert.deepEqual(c.extrude_sign_flips, ["e"]); assert.match(c.unresolved[0], /changed direction/);
  assert.equal(C.buildCheck({ solids: 1, volume: 100 }, { solids: 1, volume: 100.5 }, 'model.extrude("e", "sk", distance=5)\n', 'model.extrude("e", "sk", distance=-5)\n', { change: false, flip: true }).unresolved.length, 0);
  // a cut that removed nothing
  c = C.buildCheck({ solids: 1, volume: 9369 }, { solids: 1, volume: 9369 }, 'model.box("b", 1, 1, 1)\n', 'model.box("b", 1, 1, 1)\nmodel.box("c", 1, 1, 1, op="cut")\n', intent);
  assert.deepEqual(c.no_effect, ["c"]); assert.equal(c.unresolved.length, 1);
  // solid count, empty/invalid
  c = C.buildCheck({ solids: 1, volume: 1 }, { solids: 3, volume: 3 }, null, "", intent);
  assert.match(c.warnings[0], /from 1 to 3/); assert.equal(c.unresolved.length, 0);
  c = C.buildCheck({ solids: 1, volume: 1 }, { solids: 0, volume: 0, empty: true }, null, "", intent);
  assert.match(c.unresolved[0], /empty/);
  // nothing before: no false alarms
  c = C.buildCheck(null, { solids: 1, volume: 10 }, 'model.box("a", 1, 1, 1)\n', 'model.box("a", 1, 1, 1)\nmodel.box("b", 1, 1, 1, op="join")\n', intent);
  assert.deepEqual(c.warnings, []);
  ok("build check: dropped features, extrude sign flip, no-effect features, solid count, empty build");
}
// ---- context control ----
{
  const big = "x".repeat(50_000);
  const msgs = [{ role: "system", content: "s" }, { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [{ id: "1", function: { name: "cad_read", arguments: "{}" } }] }, { role: "tool", tool_call_id: "1", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "2", function: { name: "cad_build", arguments: JSON.stringify({ code: "y".repeat(8000), message: "m" }) } }] }, { role: "tool", tool_call_id: "2", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "3", function: { name: "cad_inspect", arguments: "{}" } }] }, { role: "tool", tool_call_id: "3", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "4", function: { name: "cad_read", arguments: "{}" } }] }, { role: "tool", tool_call_id: "4", content: big }];
  const saved = C.compactMessages(msgs, 2, 1000);
  assert.ok(saved > 100_000);
  assert.match(msgs[3].content, /older cad_read result removed/); assert.ok(msgs[5].content.length < 1100); assert.ok(msgs[7].content.length < 600 || /shortened/.test(msgs[7].content));
  assert.equal(msgs[9].content.length, 50_000, "the latest messages stay whole");
  const a = JSON.parse(msgs[4].tool_calls[0].function.arguments); assert.equal(a.message, "m"); assert.match(a.code, /older build code removed/);
  assert.equal(msgs[0].content, "s");
  const g = { revision: 1, volume: 5, faces: Array.from({ length: 500 }, (_, i) => ({ id: "face:" + i, type: "PLANE", center: [i, i, i], normal: [0, 0, 1] })), edges: Array.from({ length: 500 }, (_, i) => ({ id: "edge:" + i })) };
  const sg = C.shrinkGeometry(g, 8000);
  assert.ok(JSON.stringify(sg).length <= 8000); assert.equal(sg.faces_total, 500); assert.equal(sg.volume, 5); assert.deepEqual(C.shrinkGeometry({ a: 1 }, 100), { a: 1 });
  ok("context control: older tool output and build code shrink, recent messages stay, long geometry is cut with totals");
}
{
  const t = C.targetsOf("Build it. The total volume is 1144.871 mm3 and the overall size 21 x 3.73 x 52.3 mm.");
  assert.equal(t.volume, 1144.871); assert.deepEqual(t.size, [3.73, 21, 52.3]);
  assert.equal(C.targetsOf("make a box 10 x 10 x 10").volume, null);
  assert.equal(C.targetMisses(t, { volume: 1145.9013, size: [21, 3.73 + 0.42, 52.3] }).length, 2);
  assert.equal(C.targetMisses({ volume: 1144.871, size: null }, { volume: 1144.95 }).length, 0);
  const chk = C.buildCheck({ volume: 100, solids: 1 }, { volume: 82, solids: 1 }, "x", "x", { change: true, flip: false }, { volume: 100, size: null });
  assert.equal(chk.target_misses.length, 1); assert.ok(chk.unresolved.some((w) => w.includes("100 mm3")));
  ok("stated targets: a volume or overall size the build misses is an unresolved build_check warning");
}
{
  const prev = "from steve import Model\nmodel = Model()\nmodel.box('a', 1, 1, 1)\nresult = model.result()\n";
  const r1 = C.restoreResultLine("from steve import Model\nmodel = Model()\nmodel.box('a', 1, 1, 1)\n", prev);
  assert.equal(r1.restored, true); assert.ok(/\nresult = model\.result\(\)\n$/.test(r1.code));
  assert.equal(C.restoreResultLine(prev, prev).restored, false);
  assert.equal(C.restoreResultLine("x = 1\n", prev).restored, false);
  ok("a dropped final result = model.result() line is restored");
}
console.log(passed + " passed");
