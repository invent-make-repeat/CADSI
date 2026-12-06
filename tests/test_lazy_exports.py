import json
import tempfile
import unittest
from pathlib import Path

from steve_desktop.cad_document import bracket
from steve_desktop.cad_kernel import ASSEMBLY_STEP, MODEL_BREP, export, solids_ready
from steve_desktop.cad_service import CadProject


TWO = {
    'name': 'Two', 'kind': 'design',
    'code': (
        'from steve import Design, Component\n'
        'a=Component("a"); a.add("body", __import__("cadquery").Workplane("XY").box(10,10,10).val(), op="new")\n'
        'b=Component("b"); b.add("body", __import__("cadquery").Workplane("XY").box(8,8,8).val(), op="new")\n'
        'design=Design(); design.add(a, at=(0,0,0)); design.add(b, at=(20,0,0))\n'
        'result=design.result()\n'
    ),
    'files': {},
}


class LazyExportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_part_build_skips_solids_and_export_caches_them(self):
        project = CadProject.create(self.root / 'part')
        result = project.build(bracket())
        folder = project.revision_folder(result['revision'])
        self.assertFalse((folder / MODEL_BREP).exists())
        self.assertFalse((folder / ASSEMBLY_STEP).exists())
        self.assertFalse(solids_ready(folder))
        geometry = json.loads((folder / 'geometry.json').read_text(encoding='utf-8'))
        self.assertTrue(geometry['faces'])
        self.assertTrue(geometry['edges'])
        self.assertTrue((folder / 'preview.glb').exists())
        self.assertTrue((folder / 'topology.json').exists())
        exported = project.export('STEP', result['revision'])
        self.assertTrue(Path(exported['path']).read_bytes().startswith(b'ISO-10303-21'))
        self.assertTrue((folder / MODEL_BREP).exists())
        self.assertFalse((folder / ASSEMBLY_STEP).exists())
        stl = project.export('STL', result['revision'])
        self.assertGreater(Path(stl['path']).stat().st_size, 80)

    def test_design_export_without_cache_leaves_the_revision_clean(self):
        project = CadProject.create(self.root / 'design')
        result = project.build(TWO)
        folder = project.revision_folder(result['revision'])
        self.assertFalse((folder / ASSEMBLY_STEP).exists())
        self.assertFalse((folder / MODEL_BREP).exists())
        destination = self.root / 'out.step'
        export(folder, destination, 'STEP', cache=False)
        self.assertTrue(destination.read_bytes().startswith(b'ISO-10303-21'))
        self.assertFalse((folder / ASSEMBLY_STEP).exists())
        self.assertFalse((folder / MODEL_BREP).exists())
        project.export('STEP', result['revision'])
        self.assertTrue((folder / ASSEMBLY_STEP).exists())
        self.assertTrue((folder / MODEL_BREP).exists())
