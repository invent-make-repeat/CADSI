"""The kernel still rejects invalid geometry after the post-mesh validity check was removed."""
import os
import tempfile
import unittest
from pathlib import Path

from steve_desktop import cad_kernel


# A self-intersecting extrusion: CadQuery returns a solid, but OCCT reports it invalid.
INVALID_CODE = (
    'import cadquery as cq\n'
    'result = cq.Workplane("XY").moveTo(0, 0).lineTo(10, 0).lineTo(0, 10).lineTo(10, 10).close().extrude(5)\n'
)


class KernelValidityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.cwd = Path.cwd()

    def tearDown(self):
        os.chdir(self.cwd)
        self.temp.cleanup()

    def test_invalid_geometry_is_still_flagged(self):
        folder = Path(self.temp.name) / 'invalid'
        folder.mkdir()
        document = {'name': 'Invalid', 'kind': 'part', 'code': INVALID_CODE, 'files': {}, 'links': {}, 'mode': 'preview'}
        with self.assertRaises(ValueError) as caught:
            cad_kernel.build(document, folder)
        self.assertIn('valid solid geometry', str(caught.exception).lower())

    def test_shape_of_still_flags_invalid_geometry(self):
        import cadquery as cq
        shape = cq.Workplane('XY').moveTo(0, 0).lineTo(10, 0).lineTo(0, 10).lineTo(10, 10).close().extrude(5).val()
        with self.assertRaises(ValueError) as caught:
            cad_kernel.shape_of(shape)
        self.assertEqual(str(caught.exception), 'The build produced invalid geometry.')
