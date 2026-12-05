"""A newly opened drawing shows solid (and surface) bodies, not sketches or construction."""
import unittest
import cadquery as cq
from steve.drawing import _bodies_only, project


def _normalized(lines):
    """Polylines comparable across HLR order: each line starts at its lesser end, then sorted."""
    out = []
    for line in lines:
        pts = tuple((round(x, 4), round(y, 4)) for x, y in line)
        if len(pts) >= 2 and pts[::-1] < pts:
            pts = pts[::-1]
        out.append(pts)
    return sorted(out)


class BodiesOnlyDrawingTests(unittest.TestCase):
    def test_projection_hides_sketches_and_construction(self):
        body = cq.Workplane("XY").box(40, 20, 10).val()
        # An unused sketch larger than the body, and a long construction line: both would otherwise
        # appear as extra visible edges in the front view.
        sketch = cq.Workplane("XY").rect(80, 80).wires().val()
        construction = cq.Edge.makeLine(cq.Vector(0, -200, 0), cq.Vector(0, 200, 0))
        mixed = cq.Compound.makeCompound([body, sketch, construction])
        mixed_visible, _ = project(mixed, "front", True, 0.01)
        body_visible, body_hidden = project(body, "front", True, 0.01)
        self.assertNotEqual(_normalized(mixed_visible), _normalized(body_visible),
                            "the unfiltered compound must include the sketch, so the filter is actually tested")
        filtered = _bodies_only(mixed)
        self.assertEqual(len(filtered.Solids()), 1)
        kept = list(filtered) if filtered.ShapeType() == "Compound" else [filtered]
        self.assertFalse(any(child.ShapeType() in ("Wire", "Edge", "Vertex") for child in kept))
        visible, hidden = project(filtered, "front", True, 0.01)
        self.assertEqual(_normalized(visible), _normalized(body_visible))
        self.assertEqual(_normalized(hidden), _normalized(body_hidden))
        # A part that is already only bodies is left alone, including a surface body kept beside a solid.
        surface = cq.Face.makeFromWires(cq.Workplane("XY").rect(15, 15).wires().val())
        both = cq.Compound.makeCompound([body, surface])
        self.assertIs(_bodies_only(both), both)
        self.assertEqual(len(_bodies_only(body).Solids()), 1)

    def test_construction_only_has_no_bodies(self):
        wire = cq.Workplane("XY").rect(80, 80).wires().val()
        empty = _bodies_only(wire)
        self.assertFalse(empty.Solids())
        self.assertFalse(empty.Faces())

    def test_model_part_drawing_shows_only_bodies(self):
        """A typical part: a sketch that's extruded, plus an unused sketch, a construction plane
        and an axis. The drawing views show the solid, not the construction geometry."""
        from steve.model import Model
        from steve.drawing import _source
        model = Model("plate")
        with model.sketch("outline", on="XY") as s:
            s.rect("r", (-20, -10), (20, 10))
        model.extrude("pad", "outline", 10)
        model.plane("lift", on="XY", offset=25)
        model.axis("spin", through=(0, 0, 0), direction=(0, 0, 1))
        with model.sketch("guide", on="lift") as s:
            s.line("mid", (-40, 0), (40, 0), construction=True)
            s.circle("c", (0, 0), 30)
        result = model.result()
        try:
            shape, *_ = _source(result)
        except ModuleNotFoundError as error:
            if "psutil" in str(error):
                self.skipTest("the full CAD stack is needed to resolve a modelled part")
            raise
        self.assertEqual(len(shape.Solids()), 1)
        visible, _ = project(shape, "front", True, 0.01)
        xs = [p[0] for line in visible for p in line]
        ys = [p[1] for line in visible for p in line]
        self.assertTrue(visible)
        # The body is 40 × 10 in the front view. The unused guide circle has radius 30 and would
        # reach ±30 if sketches or construction were drawn.
        self.assertLessEqual(max(abs(x) for x in xs), 20.05)
        self.assertGreaterEqual(min(ys), -0.05)
        self.assertLessEqual(max(ys), 10.05)


if __name__ == "__main__":
    unittest.main()
