"""Helix, 3D curve and ISO thread features (steve/model.py, steve/helix.py): geometry checked against the reference
parts they were built for (a split key ring and a 2020 T-nut's M5 thread; volumes, areas and bounds from their STEPs)."""
import json
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "vendor"))

from steve import Model  # noqa: E402
from steve.helix import COARSE_PITCH, minor_diameter, parse_size, size_for, thread_profile  # noqa: E402

TNUT = [(-3, 0), (3, 0), (3, -1.5), (4.5, -1.5), (4.5, -3.3), (3.3, -4.5), (-3.3, -4.5), (-4.5, -3.3), (-4.5, -1.5), (-3, -1.5)]


def tnut(thread_angle=None):
    m = Model()
    with m.sketch("tnut_profile", on="YZ") as s:
        s.polyline("outline", TNUT, closed=True)
    m.extrude("tnut", "tnut_profile", distance=10, both=True)
    m.cylinder("core", radius=2.067, height=6, at=(0, 0, -5), direction=(0, 0, 1), op="cut")
    m.cone("csk1", radius1=2.9, radius2=2.067, height=0.833, at=(0, 0, 0), direction=(0, 0, -1), op="cut")
    m.cone("csk2", radius1=2.9, radius2=2.067, height=0.833, at=(0, 0, -4.5), direction=(0, 0, 1), op="cut")
    if thread_angle is not None:
        m.thread("m5", "M5", at=(0, 0, -4.1), length=3.7, internal=True, start_angle=thread_angle)
    return m


def ok(test, m):
    bad = [(f.id, f.error) for f in m.features if f.status != "ok"]
    test.assertEqual(bad, [])


class SizeTests(unittest.TestCase):
    def test_sizes(self):
        self.assertEqual(parse_size("M5"), (5.0, 0.8, "M5"))
        self.assertEqual(parse_size("M8x1"), (8.0, 1.0, "M8x1"))
        self.assertEqual(parse_size("m8 x 1.25"), (8.0, 1.25, "M8x1.25"))
        self.assertEqual(parse_size("M10", pitch=1.25)[2], "M10x1.25")
        for bad in ("5", "M", "M5x", "UNC"):
            with self.assertRaises(ValueError):
                parse_size(bad)
        with self.assertRaises(ValueError):
            parse_size("M5x0.8", pitch=0.5)
        self.assertAlmostEqual(minor_diameter(5, 0.8), 4.134, places=3)
        self.assertEqual(size_for(4.134, internal=True)[2], "M5")
        self.assertEqual(size_for(8.0, internal=False)[2], "M8")
        self.assertIsNone(size_for(9.0, internal=False))
        self.assertEqual(COARSE_PITCH[12.0], 1.75)

    def test_profile_turns_do_not_overlap(self):
        for internal in (True, False):
            pts = thread_profile(8, 1.25, internal)
            width = max(z for _, z in pts) - min(z for _, z in pts)
            self.assertLess(width, 1.25)


class HelixTests(unittest.TestCase):
    def test_key_ring(self):
        """The split key ring: a 0.45 mm wire on a 8.95 mm helix, pitch 0.9, 640° (reference STEP: V 63.5997, A 283.956)."""
        m = Model()
        m.helix("coil", pitch=0.9, height=1.6, radius=8.95)
        with m.sketch("wire_sk", on="coil.start") as s:
            s.circle("c", (0, 0), 0.45)
        m.sweep("ring", "wire_sk", "coil")
        ok(self, m)
        ring = m.bodies["ring"]
        self.assertTrue(ring.isValid())
        self.assertEqual(len(ring.Solids()), 1)
        self.assertAlmostEqual(ring.Volume(), 63.5997, delta=63.5997 * 5e-4)
        self.assertAlmostEqual(ring.Area(), 283.956, delta=283.956 * 5e-4)
        bb = ring.BoundingBox()
        for got, want in zip((bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax), (-9.4, -9.4, -0.45, 9.4, 9.4, 2.05)):
            self.assertAlmostEqual(got, want, delta=2e-3)
        self.assertIn("ring.along(coil)", m.names.faces)
        summary = m.summary()
        self.assertEqual(summary["curves"]["coil"]["kind"], "helix")
        self.assertAlmostEqual(summary["curves"]["coil"]["length"], 99.985, delta=0.01)
        self.assertEqual(m.feature("coil").detail["hand"], "right")

    def test_hand_taper_axis(self):
        m = Model()
        m.helix("r", pitch=2, height=4, radius=5)
        m.helix("l", pitch=2, height=4, radius=5, lefthand=True)
        m.helix("t", pitch=2, height=10, radius=5, taper=10)
        m.helix("x", pitch=2, turns=3, diameter=10, at=(1, 2, 3), direction=(1, 0, 0))
        ok(self, m)
        self.assertGreater(m.curves["r"].positionAt(0.05).y, 0)
        self.assertLess(m.curves["l"].positionAt(0.05).y, 0)
        end = m.curves["t"].endPoint()
        self.assertGreater(math.hypot(end.x, end.y), 5.5)
        self.assertAlmostEqual(m.curves["x"].endPoint().x - m.curves["x"].startPoint().x, 6, places=6)
        self.assertEqual(m.feature("x").detail["turns"], 3)

    def test_errors(self):
        m = Model()
        m.helix("a", pitch=1, radius=3)
        m.helix("b", pitch=0, height=3, radius=3)
        m.helix("c", pitch=1, height=3, radius=3, taper=80)
        m.curve("d", [(0, 0, 0)])
        for fid in "abcd":
            self.assertEqual(m.feature(fid).status, "error", fid)

    def test_curve_sweep_and_cache(self):
        m = Model()
        m.curve("route", [(0, 0, 0), (20, 0, 10), (40, 15, 10)])
        with m.sketch("tube_sk", on="route.start") as s:
            s.circle("c", (0, 0), 2)
        m.sweep("tube", "tube_sk", "route")
        m.curve("zig", [(0, 0, 0), (10, 0, 0), (10, 10, 5)], kind="polyline")
        ok(self, m)
        length = m.curves["route"].Length()
        self.assertAlmostEqual(m.bodies["tube"].Volume(), math.pi * 4 * length, delta=math.pi * 4 * length * 1e-3)
        self.assertEqual(len(m.curves["zig"].Edges()), 2)
        record = json.loads(json.dumps(m._record()))
        restored = Model.__new__(Model)
        Model.__init__(restored)
        restored._restore(record)
        self.assertAlmostEqual(restored.curves["route"].Length(), length, places=6)
        self.assertIn("route.start", restored.planes)
        self.assertEqual(restored.summary()["curves"]["zig"]["kind"], "polyline")


class ThreadTests(unittest.TestCase):
    def test_tnut_m5(self):
        """The T-nut's M5 x 0.8 internal thread (reference STEP: V 266.5409, A 376.842), at any start angle: one
        boolean of the long groove misses the countersink cones at some, and the feature recuts it in pieces."""
        for angle in (0, 180):
            m = tnut(angle)
            ok(self, m)
            body = m.bodies["tnut"]
            self.assertTrue(body.isValid())
            self.assertEqual(len(body.Solids()), 1)
            self.assertAlmostEqual(body.Volume(), 266.5409, delta=0.02)
            self.assertAlmostEqual(body.Area(), 376.842, delta=0.1)
        for key in ("root", "flank_a", "flank_b"):
            self.assertIn(f"m5.{key}", m.names.faces)
        detail = m.feature("m5").detail
        self.assertEqual((detail["size"], detail["pitch"], detail["internal"], detail["minor"]), ("M5", 0.8, True, 4.134))
        self.assertEqual(m.summary()["threads"][0]["size"], "M5")

    def test_external_from_face(self):
        m = Model()
        m.cylinder("shaft", radius=4, height=20)
        before = m.bodies["shaft"].Volume()
        m.thread("t", on="shaft.side")
        ok(self, m)
        detail = m.feature("t").detail
        self.assertEqual((detail["size"], detail["internal"], detail["length"]), ("M8", False, 20.0))
        removed = before - m.bodies["shaft"].Volume()
        # The ISO groove from the major to the minor diameter over 16 turns: about 176 mm3.
        self.assertGreater(removed, 150)
        self.assertLess(removed, 200)
        self.assertTrue(m.bodies["shaft"].isValid())

    def test_cosmetic_and_inferred_internal(self):
        m = Model()
        m.box("blk", 20, 20, 10)
        m.cylinder("h", radius=6.647 / 2, height=12, at=(0, 0, -6), op="cut")
        volume = m.bodies["blk"].Volume()
        m.thread("ct", on="h.side", modeled=False)
        ok(self, m)
        self.assertEqual(m.bodies["blk"].Volume(), volume)
        thread = m.summary()["threads"][0]
        self.assertEqual((thread["size"], thread["internal"], thread["modeled"], thread["length"]), ("M8", True, False, 10.0))

    def test_errors(self):
        m = Model()
        m.box("blk", 20, 20, 10)
        m.thread("a", "M5", at=(0, 0, 0), length=3)          # internal= missing
        m.thread("b", "M5x", at=(0, 0, 0), length=3, internal=True)
        m.thread("c", "M5", at=(50, 0, 0), length=3, internal=True)   # misses the body
        m.thread("d", on="blk.top")                           # not a cylinder
        for fid in "abcd":
            self.assertEqual(m.feature(fid).status, "error", fid)
        self.assertAlmostEqual(m.bodies["blk"].Volume(), 4000, places=6)

    def test_size_mismatch_warns(self):
        m = Model()
        m.box("blk", 20, 20, 10)
        m.cylinder("h", radius=2.0, height=12, at=(0, 0, -6), op="cut")
        m.thread("w", "M6", on="h.side", modeled=False)
        self.assertEqual(m.feature("w").status, "ok")
        self.assertIn("minor diameter", m.feature("w").warning)


if __name__ == "__main__":
    unittest.main()
