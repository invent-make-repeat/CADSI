"""A shell that finishes with a smaller volume but an invalid solid is refused, the same way a no-op shell is.
The SK08 repro is a 1 mm shell of the bottom (-Z) face of tests/fixtures/sk08.step (FreeCAD SK08). Offline, no model
calls. Run under the CAD runtime (OCP 8):

    PYTHONPATH=vendor:src python -m unittest tests.test_engine_shell_validity
"""
import hashlib
import tempfile
import unittest
from pathlib import Path

import upstream_runtime
upstream_runtime.enable_old_ocp_names()
from steve import Model, imports

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "sk08.step"


def register_step(path: Path):
    data = path.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    root = Path(tempfile.mkdtemp())
    (root / f"{sha}.step").write_bytes(data)
    imports.register({sha: sha}, root)
    return sha


class InvalidShellIsRejected(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        assert FIXTURE.is_file(), f"missing fixture {FIXTURE}"
        cls.sha = register_step(FIXTURE)

    def import_sk08(self) -> Model:
        model = Model()
        model.import_step("part", self.sha)
        self.assertEqual(model.feature("part").status, "ok")
        return model

    def test_sk08_bottom_1mm_shell_is_rejected_and_the_body_is_unchanged(self):
        model = self.import_sk08()
        before = model.bodies["part"]
        volume, valid = before.Volume(), before.isValid()
        self.assertTrue(valid)
        model.shell("sh", "select(faces, '<Z')", 1)
        feature = model.feature("sh")
        self.assertEqual(feature.status, "error")
        text = feature.error
        self.assertIn("invalid geometry", text)
        self.assertIn("smaller thickness", text)
        self.assertIn("different face", text)
        after = model.bodies["part"]
        self.assertTrue(after.isValid())
        self.assertAlmostEqual(after.Volume(), volume)
        # The same solid, not a new invalid one with a coincidentally equal volume.
        self.assertTrue(after.isSame(before) or after.isEqual(before))

    def test_a_valid_open_shell_on_a_box_is_accepted(self):
        model = Model()
        model.box("b", 40, 30, 20)
        model.shell("sh", "b.bottom", 1)
        self.assertEqual(model.feature("sh").status, "ok")
        body = model.bodies["b"]
        self.assertTrue(body.isValid())
        self.assertTrue(all(shell.Closed() for shell in body.Shells()))
        self.assertLess(body.Volume(), 40 * 30 * 20)
        self.assertGreater(body.Volume(), 0)

    def test_a_valid_closed_shell_on_a_box_is_accepted(self):
        model = Model()
        model.box("b", 40, 30, 20)
        model.shell("sh", [], 2)
        self.assertEqual(model.feature("sh").status, "ok")
        body = model.bodies["b"]
        self.assertTrue(body.isValid())
        self.assertTrue(all(shell.Closed() for shell in body.Shells()))
        self.assertEqual(len(body.Shells()), 2)
        self.assertLess(body.Volume(), 40 * 30 * 20)

    def test_a_shell_that_does_not_hollow_is_still_refused(self):
        model = Model()
        model.box("b", 10, 10, 2)
        model.shell("sh", "b.top", 5)  # thicker than the body
        feature = model.feature("sh")
        self.assertEqual(feature.status, "error")
        self.assertTrue(
            any(phrase in feature.error for phrase in ("didn't hollow", "failed", "invalid geometry")),
            feature.error,
        )
        self.assertAlmostEqual(model.bodies["b"].Volume(), 200)
        self.assertTrue(model.bodies["b"].isValid())


if __name__ == "__main__":
    unittest.main()
