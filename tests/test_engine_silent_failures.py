"""The engine no longer fails silently: a feature that did not apply shows up in the build result, bad references and
selectors say what is wrong, patterns of nothing or of a sketch are refused, a fillet on a seam names it, and a cut or
hole that does nothing warns. Offline, no model calls. Run under the CAD runtime (OCP 8):

    PYTHONPATH=vendor:src python -m unittest tests.test_engine_silent_failures
"""
import json
import os
import tempfile
import unittest
from pathlib import Path

import upstream_runtime
upstream_runtime.enable_old_ocp_names()
from steve import Model
from steve.model import BOX_FACE_ALIASES, FeatureError
from steve_desktop import cad_kernel


def failed(model: Model, feature_id: str):
    feature = model.feature(feature_id)
    assert feature is not None and feature.status == "error", (feature_id, [(f.id, f.status) for f in model.features])
    return feature.error


def plate() -> Model:
    model = Model()
    model.box("plate", 80, 50, 6)
    return model


class UnknownReferences(unittest.TestCase):  # item 2
    def test_unknown_box_face_lists_the_faces_and_the_convention(self):
        model = plate()
        model.hole("h", on="plate.nothere", points=[(0, 0)], diameter=5)
        text = failed(model, "h")
        self.assertIn("Unknown face reference 'plate.nothere'", text)
        for name in ("top", "bottom", "front", "back", "left", "right"):
            self.assertIn(name, text)
        self.assertIn("+X", text)

    def test_placeholder_reference_is_called_a_placeholder(self):
        model = plate()
        model.hole("h", on="<extrude>.top", points=[(0, 0)], diameter=5)
        self.assertIn("placeholder", failed(model, "h"))

    def test_unknown_feature_lists_the_features_so_far(self):
        model = plate()
        model.hole("h", on="nothing.top", points=[(0, 0)], diameter=5)
        text = failed(model, "h")
        self.assertIn("No feature or body is called 'nothing'", text)
        self.assertIn("plate", text)

    def test_extrude_top_suggests_its_real_faces(self):
        model = plate()
        with model.sketch("s", on="XY") as s:
            s.circle("c", (0, 0), 10)
        model.extrude("e", "s", 5)
        model.hole("h", on="e.top", points=[(0, 0)], diameter=2)
        self.assertIn("'e' has the faces end", failed(model, "h"))

    def test_failed_feature_is_named_as_the_reason(self):
        model = plate()
        model.hole("bad", on="plate.nothere", points=[(0, 0)], diameter=5)
        model.fillet("f", "bad.wall(0)", 1)
        self.assertIn("Feature 'bad' failed", failed(model, "f"))

    def test_edge_between_an_unknown_face_names_the_face(self):
        model = plate()
        model.fillet("f", "edge(plate.top|plate.nothing)", 1)
        text = failed(model, "f")
        self.assertIn("unknown face 'plate.nothing'", text)
        self.assertNotIn("no longer exists", text)

    def test_a_consumed_edge_keeps_its_old_message(self):
        model = plate()
        model.fillet("f", "edge(plate.top|plate.front)", 1)
        model.fillet("g", "edge(plate.top|plate.front)", 1)
        # The first fillet consumed the sharp edge, but both faces still exist: not called unknown.
        if model.feature("g").status == "error":
            self.assertNotIn("unknown face", model.feature("g").error)


class PatternErrors(unittest.TestCase):  # item 3
    def test_pattern_of_a_sketch_is_refused_by_name(self):
        model = plate()
        with model.sketch("s", on="XY") as s:
            s.circle("c", (10, 0), 2)
        model.circular_pattern("pat", "Z", 6, features=["s"])
        text = failed(model, "pat")
        self.assertIn("is a sketch", text)
        self.assertIn("can't be patterned", text)

    def test_pattern_of_nothing_is_refused(self):
        for make in (lambda m: m.circular_pattern("pat", "Z", 4, features=[]),
                     lambda m: m.linear_pattern("pat", (1, 0, 0), 10, 3, features=[])):
            model = plate()
            make(model)
            self.assertIn("Nothing to repeat", failed(model, "pat"))

    def test_pattern_of_an_unknown_feature_is_still_refused(self):
        model = plate()
        model.circular_pattern("pat", "Z", 4, features=["nothing"])
        self.assertIn("can't be patterned", failed(model, "pat"))

    def test_a_real_pattern_still_works(self):
        model = plate()
        model.hole("h", on="plate.top", points=[(10, 0)], diameter=3)
        model.circular_pattern("pat", "Z", 4, features=["h"])
        self.assertEqual(model.feature("pat").status, "ok")


class FilletErrors(unittest.TestCase):  # item 4
    def test_fillet_too_big_fails_with_the_size_that_fits(self):
        model = plate()
        model.fillet("f", "select(edges, '|Z')", 100)
        text = failed(model, "f")
        self.assertIn("doesn't fit", text)

    def test_fillet_on_a_seam_edge_names_the_seam(self):
        model = Model()
        model.cylinder("cyl", radius=10, height=20)
        model.fillet("f", "select(edges, '|Z')", 1)
        text = failed(model, "f")
        self.assertIn("is a seam", text)
        self.assertIn("%CIRCLE", text)

    def test_chamfer_on_a_seam_edge_names_the_seam(self):
        model = Model()
        model.cylinder("cyl", radius=10, height=20)
        model.chamfer("c", "select(edges, '|Z')", 1)
        self.assertIn("is a seam", failed(model, "c"))

    def test_fillet_of_the_circular_ends_still_works(self):
        model = Model()
        model.cylinder("cyl", radius=10, height=20)
        model.fillet("f", "select(edges, '%CIRCLE')", 3)
        self.assertEqual(model.feature("f").status, "ok")


class SelectorErrors(unittest.TestCase):  # item 5
    def test_a_selector_that_does_not_parse_is_readable(self):
        model = plate()
        model.fillet("f", "select(edges, '>>>Z')", 1)
        text = failed(model, "f")
        self.assertIn("isn't a valid CadQuery selector", text)
        self.assertIn('">Z"', text)
        for raw in ("Expected", "ParseException", "found", "pyparsing"):
            self.assertNotIn(raw, text)

    def test_a_reference_inside_select_gets_the_hint(self):
        model = plate()
        model.fillet("f", "select(edges, 'plate.top')", 1)
        self.assertIn("isn't a selector", failed(model, "f"))

    def test_a_valid_selector_still_works(self):
        model = plate()
        model.fillet("f", "select(edges, '|Z')", 2)
        self.assertEqual(model.feature("f").status, "ok")


class BoxFaceNames(unittest.TestCase):  # item 6
    def test_existing_names_keep_their_directions(self):
        model = plate()
        normals = {name: tuple(round(v) for v in model.faces(f"plate.{name}")[0].normalAt().toTuple())
                   for name in ("front", "back", "left", "right", "top", "bottom")}
        self.assertEqual(normals, {"front": (1, 0, 0), "back": (-1, 0, 0), "left": (0, -1, 0), "right": (0, 1, 0),
                                   "top": (0, 0, 1), "bottom": (0, 0, -1)})

    def test_aliases_reach_the_same_face_and_are_never_stored(self):
        model = plate()
        for alias, name in BOX_FACE_ALIASES.items():
            self.assertEqual(model.faces(f"plate.{alias}"), model.faces(f"plate.{name}"))
        self.assertFalse([n for n in model.names.faces if n.rsplit(".", 1)[-1] in BOX_FACE_ALIASES])

    def test_aliases_only_apply_to_boxes(self):
        model = Model()
        model.cylinder("cyl", radius=5, height=5)
        with self.assertRaises(FeatureError):
            model.faces("cyl.x_max")

    def test_aliases_work_for_holes(self):
        model = plate()
        model.hole("h", on="plate.z_max", points=[(0, 0)], diameter=4)
        self.assertEqual(model.feature("h").status, "ok")

    def test_docs_state_the_convention(self):
        doc = Model.box.__doc__
        self.assertIn("+X", doc)
        self.assertIn("x_max", doc)


class PrimitiveAnchors(unittest.TestCase):  # item 7
    def test_documented_anchors_are_the_real_ones(self):
        model = Model()
        model.box("b", 10, 10, 10)
        model.cylinder("c", radius=2, height=10, at=(30, 0, 0), op="new")
        model.cone("k", radius1=3, radius2=1, height=10, at=(60, 0, 0), op="new")
        bounds = {name: model.bodies[name].BoundingBox() for name in model.bodies}
        self.assertAlmostEqual(bounds["b"].zmin, -5), self.assertAlmostEqual(bounds["b"].zmax, 5)
        self.assertAlmostEqual(bounds["c"].zmin, 0), self.assertAlmostEqual(bounds["c"].zmax, 10)
        self.assertAlmostEqual(bounds["k"].zmin, 0), self.assertAlmostEqual(bounds["k"].zmax, 10)

    def test_api_reference_text_says_so(self):
        self.assertIn("centred on `at`", Model.box.__doc__)
        self.assertIn("anchored at their bottom", Model.box.__doc__)
        self.assertIn("sits on it", Model.cylinder.__doc__)
        self.assertIn("Anchored at the bottom", Model.cone.__doc__)

    def test_assistant_prompt_matches_the_anchors(self):
        from steve_desktop import runtime
        self.assertNotIn("primitives are centred", runtime.XAI_CAD_NOTE)
        self.assertIn("boxes are centred", runtime.XAI_CAD_NOTE)
        self.assertIn("cylinders and cones sit on their bottom", runtime.XAI_CAD_NOTE)


class Warnings(unittest.TestCase):  # the optional extras
    def cut_sketch(self, model, centre):
        with model.sketch("s", on="XY") as s:
            s.circle("c", centre, 3)

    def test_a_cut_that_removes_nothing_warns_and_changes_nothing(self):
        model = plate()
        before = model.bodies["plate"].Volume()
        self.cut_sketch(model, (300, 0))
        model.extrude("cut1", "s", 5, op="cut")
        self.assertEqual(model.feature("cut1").status, "ok")
        self.assertIn("removed nothing", model.feature("cut1").warning)
        self.assertAlmostEqual(model.bodies["plate"].Volume(), before)

    def test_a_cut_that_removes_material_does_not_warn(self):
        model = plate()
        self.cut_sketch(model, (0, 0))
        model.extrude("cut1", "s", 5, op="cut")
        self.assertIsNone(model.feature("cut1").warning)

    def test_holes_missing_the_face_warn(self):
        model = plate()
        model.hole("h", on="plate.top", points=[(200, 0)], diameter=4)
        self.assertIn("None of this hole's points lie on the face", model.feature("h").warning)
        model = plate()
        model.hole("h", on="plate.top", points=[(0, 0), (200, 0)], diameter=4)
        self.assertIn("1 of this hole's 2 points", model.feature("h").warning)

    def test_holes_on_the_face_do_not_warn(self):
        model = plate()
        model.hole("h", on="plate.top", points=[(0, 0), (10, 5)], diameter=4)
        self.assertIsNone(model.feature("h").warning)

    def test_warnings_reach_the_summary(self):
        model = plate()
        model.hole("h", on="plate.top", points=[(200, 0)], diameter=4)
        self.assertTrue(model.summary().get("warnings"))


class BuildResult(unittest.TestCase):  # item 1
    CODE = ('from steve import Model\n'
            'model = Model()\n'
            'model.box("plate", 80, 50, 6)\n'
            'model.hole("h", on="plate.nothere", points=[(0, 0)], diameter=5)\n'
            'result = model.result()\n')

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.cwd = Path.cwd()
        self.folder = Path(self.temp.name) / "build"
        self.folder.mkdir()

    def tearDown(self):
        os.chdir(self.cwd)
        self.temp.cleanup()

    def document(self, **extra):
        return {"name": "Plate", "kind": "part", "code": self.CODE, "files": {}, "links": {}, "mode": "preview", **extra}

    def test_the_definition_of_a_problem(self):
        problems = cad_kernel.feature_problems([
            {"id": "a", "kind": "box", "status": "ok"},
            {"id": "b", "kind": "hole", "status": "error", "error": "Unknown face reference 'x.y'."},
            {"id": "c", "kind": "fillet", "status": "suppressed"},
            {"id": "d", "kind": "box", "status": "ok", "warning": "advice only"},
        ])
        self.assertEqual(problems, [{"id": "b", "kind": "hole", "status": "error", "error": "Unknown face reference 'x.y'."}])

    def test_a_skipped_feature_is_in_the_build_result(self):
        metadata = cad_kernel.build(self.document(), self.folder)
        self.assertEqual([p["id"] for p in metadata["feature_problems"]], ["h"])
        self.assertIn("Unknown face reference", metadata["feature_problems"][0]["error"])
        written = json.loads((self.folder / "geometry.json").read_text())
        self.assertEqual(written["feature_problems"], metadata["feature_problems"])
        self.assertEqual(json.loads((self.folder / "studio-metadata.json").read_text())["feature_problems"], metadata["feature_problems"])

    def test_a_clean_build_has_no_feature_problems_key(self):
        code = self.CODE.replace("plate.nothere", "plate.top")
        metadata = cad_kernel.build(self.document(code=code), self.folder)
        self.assertNotIn("feature_problems", metadata)

    def test_strict_mode_fails_the_build(self):
        with self.assertRaises(ValueError) as caught:
            cad_kernel.build(self.document(strict_features=True), self.folder)
        self.assertIn("did not apply", str(caught.exception))
        self.assertIn("h:", str(caught.exception))

    def test_strict_mode_by_environment(self):
        os.environ["CADSI_STRICT_FEATURES"] = "1"
        try:
            with self.assertRaises(ValueError):
                cad_kernel.build(self.document(), self.folder)
        finally:
            del os.environ["CADSI_STRICT_FEATURES"]

    def test_strict_mode_leaves_a_clean_build_alone(self):
        code = self.CODE.replace("plate.nothere", "plate.top")
        metadata = cad_kernel.build(self.document(code=code, strict_features=True), self.folder)
        self.assertTrue(metadata["valid"])


if __name__ == "__main__":
    unittest.main()
