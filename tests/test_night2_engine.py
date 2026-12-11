"""Engine fixes from the second overnight replica run: ruled lofts with flat sides make planes, tiny sketch gaps close
(and real gaps are reported), arcs whose end angle is below the start wrap counter-clockwise, and custom threads."""
import math
import unittest

from steve import Model


def kinds(shape):
    out = {}
    for face in shape.Faces():
        out[face.geomType()] = out.get(face.geomType(), 0) + 1
    return out


class RuledLoftPlanes(unittest.TestCase):
    def test_rectangles_give_planes(self):
        m = Model()
        m.plane("p2", on="XY", offset=10)
        with m.sketch("a", on="XY") as s:
            s.rect("r", (-10, -5), (10, 5))
        with m.sketch("b", on="p2") as s:
            s.rect("r", (-5, -3), (5, 3))
        m.loft("lf", ["a", "b"], ruled=True)
        self.assertEqual(m.feature("lf").status, "ok")
        shape = m.result()
        self.assertEqual(kinds(shape), {"PLANE": 6})
        self.assertTrue(shape.isValid())
        self.assertAlmostEqual(shape.Volume(), 3700 / 3, places=4)
        self.assertTrue(any(k.startswith("lf.side(") for k in m.names.faces))

    def test_twisted_and_round_stay_curved(self):
        m = Model()
        m.plane("p2", on="XY", offset=10)
        with m.sketch("a", on="XY") as s:
            s.polygon("h", (0, 0), 10, 6)
        with m.sketch("b", on="p2") as s:
            s.polygon("h", (0, 0), 5, 6, rotation=10)
        m.loft("lf", ["a", "b"], ruled=True)
        self.assertEqual(kinds(m.result()).get("BSPLINE"), 6)


class SketchGaps(unittest.TestCase):
    def outline(self, gap):
        m = Model()
        m.box("other", 5, 5, 5, at=(50, 0, 0))
        with m.sketch("g", on="XY") as s:
            s.line("l1", (0, 0), (10, 0))
            s.line("l2", (10, 0), (10, 10))
            s.arc("a1", (5, 10), 5, 0, 180)
            s.line("l3", (gap, 10), (0, 0))
        m.extrude("e", "g", distance=2, op="new", body="part")
        return m

    def test_tiny_gaps_close(self):
        for gap in (1e-6, 1e-5, 1e-4):
            m = self.outline(gap)
            self.assertEqual(m.feature("e").status, "ok", gap)
            self.assertIn("part", m.bodies)
            self.assertAlmostEqual(m.bodies["part"].Volume(), 2 * (100 + math.pi * 12.5), places=3)

    def test_real_gap_is_an_error(self):
        m = self.outline(0.01)
        self.assertEqual(m.feature("e").status, "error")
        self.assertIn("doesn't close", m.feature("e").error)
        self.assertIn("l3", m.feature("e").error)


class ArcDirection(unittest.TestCase):
    def test_end_below_start_wraps_ccw(self):
        areas = []
        for end in (-142.6, 217.4, 577.4):
            m = Model()
            with m.sketch("g", on="XY") as s:
                s.arc("a1", (0, 0), 10, 180, end)
                p = (10 * math.cos(math.radians(217.4)), 10 * math.sin(math.radians(217.4)))
                s.line("l1", p, (-10, 0))
            m.extrude("e", "g", distance=1)
            areas.append(m.result().Volume())
        expected = 50 * (math.radians(37.4) - math.sin(math.radians(37.4)))
        for a in areas:
            self.assertAlmostEqual(a, expected, places=6)


class CustomThread(unittest.TestCase):
    def test_custom_diameters_flats_and_start(self):
        vols = []
        for start in (0, 90):
            m = Model()
            m.box("blk", 10, 10, 6, at=(-5, -5, 0), centered=False)
            m.cylinder("bore", radius=2.1, height=8, at=(0, 0, -1), op="cut")
            m.thread("t", pitch=0.8, major_diameter=5.0, minor_diameter=4.2, internal=True, at=(0, 0, 1), length=4,
                     start_angle=start, x_dir=(1, 0, 0), crest_flat=0.1)
            f = m.feature("t")
            self.assertEqual(f.status, "ok", f.error)
            self.assertEqual(f.detail["major"], 5.0)
            self.assertEqual(f.detail["minor"], 4.2)
            self.assertTrue(m.result().isValid())
            vols.append(m.result().Volume())
        self.assertAlmostEqual(vols[0], vols[1], delta=0.05)

    def test_iso_default_unchanged(self):
        m = Model()
        m.box("blk", 10, 10, 6, at=(-5, -5, 0), centered=False)
        m.cylinder("bore", radius=2.067, height=8, at=(0, 0, -1), op="cut")
        m.thread("m5", "M5", at=(0, 0, 1), length=4, internal=True)
        f = m.feature("m5")
        self.assertEqual(f.status, "ok", f.error)
        self.assertEqual(f.detail["size"], "M5")
        self.assertAlmostEqual(f.detail["minor"], 5 - 1.0825 * 0.8, places=3)

    def test_impossible_flats_refused(self):
        m = Model()
        m.box("blk", 10, 10, 6, at=(-5, -5, 0), centered=False)
        m.thread("t", pitch=0.8, major_diameter=5.0, minor_diameter=3.0, internal=True, at=(0, 0, 1), length=4)
        self.assertEqual(m.feature("t").status, "error")


if __name__ == "__main__":
    unittest.main(verbosity=1)
