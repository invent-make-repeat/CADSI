"""Coincident identical solids (a reference STEP that holds one extrusion three times in the same place): each new body
that shares faces with an existing one (two extrudes of the same sketch share its profile face) becomes its own copy,
so the part is a compound of separate solids, nothing fused or dropped, and the preview mesh lines up with its faces."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "vendor"))

from steve import Model  # noqa: E402

PTS = [(0, 0), (20, 0), (20, 10), (0, 10)]


def rails(n=3):
    m = Model()
    with m.sketch("sk", on="XY") as s:
        s.polyline("profile", PTS, closed=True)
        s.circle("bore", (10, 5), 2)
    for i in range(n):
        m.extrude(f"rail_{i}", "sk", distance=50, op="new", body=f"rail_{i}")
    return m


class CoincidentSolids(unittest.TestCase):
    def test_bodies_are_separate_solids(self):
        m = rails()
        self.assertEqual([(f.id, f.status) for f in m.features if f.status != "ok"], [])
        bodies = list(m.bodies.values())
        self.assertEqual(len(bodies), 3)
        one = bodies[0].Volume()
        for b in bodies:
            self.assertAlmostEqual(b.Volume(), one, places=6)
        faces = [set(b.Faces()) for b in bodies]
        self.assertFalse(faces[0] & faces[1] or faces[0] & faces[2] or faces[1] & faces[2], "no face is shared")
        result = m.result()
        self.assertEqual(len(result.Solids()), 3)
        self.assertAlmostEqual(result.Volume(), 3 * one, places=4)

    def test_names_follow_the_copy(self):
        m = rails(2)
        later = set(m.bodies["rail_1"].Faces())
        named = [f for name, fs in m.names.faces.items() if name.startswith("rail_1") for f in fs]
        self.assertTrue(named and all(f in later for f in named), "the copy's faces carry the second extrude's names")
        first = set(m.bodies["rail_0"].Faces())
        named0 = [f for name, fs in m.names.faces.items() if name.startswith("rail_0") for f in fs]
        self.assertTrue(named0 and all(f in first for f in named0), "the first body keeps its own names")

    def test_extent_is_the_union_of_bodies(self):
        m = rails()
        self.assertAlmostEqual(m._extent(), (20 ** 2 + 10 ** 2 + 50 ** 2) ** 0.5, places=4)

    def test_unshared_bodies_are_untouched(self):
        m = Model()
        a = m.box("a", 10, 10, 10, op="new", body="a")
        m.box("b", 10, 10, 10, at=(30, 0, 0), op="new", body="b")
        self.assertEqual(len(m.result().Solids()), 2)


if __name__ == "__main__":
    unittest.main()
