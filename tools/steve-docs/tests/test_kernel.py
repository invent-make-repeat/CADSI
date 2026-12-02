"""End to end with STEVE's real CAD kernel: a new revision built by CadProject goes stale."""
import importlib.util
import unittest

from helpers import ROOT, TempProject

HAVE_KERNEL = importlib.util.find_spec('cadquery') is not None and importlib.util.find_spec('psutil') is not None


@unittest.skipUnless(HAVE_KERNEL, 'CadQuery / STEVE kernel deps not installed')
class KernelTests(unittest.TestCase):
    def test_new_revision_from_steve_kernel(self):
        import sys
        sys.path.insert(0, str(ROOT))
        import make_sample
        from steve_docs import build as docs
        with TempProject() as t:
            revision = make_sample.build(t.project, 8, 'Holes to 8 mm')
            report = docs.status(t.project)
            self.assertEqual(report['revision'], revision)
            pins = {k: v['status'] for k, v in report['pins'].items()}
            self.assertEqual(pins['feat-holes'], 'stale')
            self.assertEqual(pins['feat-round-corners'], 'moved')
            statements = {s.id: s.status for s in report['statements']['feat-holes']}
            self.assertEqual(statements['HS-holes-1'], 'contradicted')
            docs.build(t.project, t.out)
            self.assertIn('<dt>Diameter</dt><dd>8 mm</dd>', (t.out / 'feat-holes.html').read_text())
            docs.regen(t.project)
            docs.pin(t.project)
            report = docs.status(t.project)
            self.assertEqual({v['status'] for v in report['pins'].values()}, {'current'})
            self.assertEqual({v for p in report['prose'].values() for v in p.values()}, {'current'})


if __name__ == '__main__':
    unittest.main()
