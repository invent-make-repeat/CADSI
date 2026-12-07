"""Offline tests for the replica cases (cases/replica_*.yaml) and their exact-replica check. No model, no network:

    python -m unittest test_replica.py
"""
import hashlib
import unittest
from pathlib import Path

import registry
import replica_check as rc

HERE = Path(__file__).resolve().parent


class ReplicaCases(unittest.TestCase):
    def test_cases_are_registered_and_well_formed(self):
        cases = registry.load_cases()
        ids = [c for c in cases if c.startswith('replica_')]
        self.assertGreaterEqual(len(ids), 5)
        raws = rc.replica_cases()
        self.assertEqual(sorted(ids), sorted(raws))
        for cid, raw in raws.items():
            self.assertIn('replica', cases[cid].tags)
            self.assertEqual(cases[cid].fixture, 'replica_starter')
            self.assertTrue(raw['steps'] and all(s['prompt'].strip() for s in raw['steps']), cid)
            self.assertEqual(raw['steps'][0]['prompt'], cases[cid].prompt)
            m = raw['step_model']
            path = rc.REPLICA_DIR / m['path']
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), m['sha256'], cid)
            self.assertTrue(m['license'] and m['source_url'] and m['author'], cid)
            self.assertIn(m['path'], (rc.REPLICA_DIR / 'LICENSES.md').read_text(encoding='utf-8'))
            self.assertTrue((HERE / raw['reference']).is_file(), cid)

    def test_suite_registers_replica_cases(self):
        import suite
        for cid in rc.replica_cases():
            self.assertEqual(suite.T[cid]['group'], 'replica')
            self.assertTrue(suite.T[cid]['replica_steps'])

    def test_reference_sources_pass_and_starter_fails(self):
        starter = rc.STARTER.read_text(encoding='utf-8')
        for cid, raw in rc.replica_cases().items():
            res = rc.check_code((HERE / raw['reference']).read_text(encoding='utf-8'), raw)
            self.assertTrue(res['replica'], f"{cid}: {[k for k, v in res['checks'].items() if not v]}")
            self.assertFalse(rc.check_code(starter, raw)['replica'], cid)

    def test_small_changes_fail(self):
        raw = rc.replica_cases()['replica_din125_m8_washer']
        good = (HERE / raw['reference']).read_text(encoding='utf-8')
        for bad in (good.replace('diameter=8.4', 'diameter=8.5'), good.replace('height=1.8', 'height=1.81'),
                    good.replace('at=(0, 0, 0)', 'at=(0.01, 0, 0)')):
            self.assertNotEqual(bad, good)
            self.assertFalse(rc.check_code(bad, raw)['replica'])


class CheckerShapes(unittest.TestCase):
    """Multi-solid pairing and free-form face handling in replica_check.compare_shapes (no case files needed)."""

    @staticmethod
    def two_bodies(dx=0.0, order=1):
        import cadquery as cq
        a = cq.Solid.makeBox(10, 10, 10)
        b = cq.Solid.makeCylinder(3, 8, cq.Vector(20 + dx, 5, 0))
        return cq.Compound.makeCompound([a, b][::order])

    def test_multi_solid_pairs_regardless_of_order(self):
        r = rc.compare_shapes(self.two_bodies(order=-1), self.two_bodies())
        self.assertTrue(r['replica'], r['checks'])
        self.assertEqual(len(r['pairs']), 2)
        self.assertTrue(all(p['replica'] for p in r['pairs']))

    def test_multi_solid_moved_or_missing_body_fails(self):
        import cadquery as cq
        moved = rc.compare_shapes(self.two_bodies(dx=0.1), self.two_bodies())
        self.assertFalse(moved['replica'])
        self.assertFalse(moved['checks']['pairs'])
        self.assertEqual(sorted(p['replica'] for p in moved['pairs']), [False, True])
        fused = rc.compare_shapes(cq.Solid.makeBox(10, 10, 10), self.two_bodies())
        self.assertFalse(fused['replica'])
        self.assertFalse(fused['checks']['solids'])

    def test_concentric_bodies_pair_by_box_not_centre(self):
        import cadquery as cq
        def tube(ro, ri, h, y0):
            return cq.Solid.makeCylinder(ro, h, cq.Vector(0, y0, 0), cq.Vector(0, 1, 0)).cut(
                cq.Solid.makeCylinder(ri, h, cq.Vector(0, y0, 0), cq.Vector(0, 1, 0)))
        shell, sleeve = tube(7.5, 6.2, 24, -12), tube(6.2, 4, 22.4, -11.2)
        ref = cq.Compound.makeCompound([sleeve, shell])
        r = rc.compare_shapes(cq.Compound.makeCompound([shell, sleeve]), ref)
        self.assertTrue(r['replica'], r.get('pairs'))

    @staticmethod
    def nurbs(shape):
        import cadquery as cq
        from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
        return cq.Shape.cast(BRepBuilderAPI_NurbsConvert(shape.wrapped, True).Shape())

    def test_freeform_faces_compare_by_area_not_count(self):
        import cadquery as cq
        ref = cq.Solid.makeBox(10, 10, 4).fuse(cq.Solid.makeCylinder(3, 6, cq.Vector(5, 5, 4)))
        ref = cq.Shape.cast(ref.wrapped)
        spl = self.nurbs(ref)
        self.assertIn('BSPLINE', rc.props(spl)['faces'])
        same = rc.compare_shapes(spl, spl)
        self.assertTrue(same['replica'], same['checks'])
        self.assertIn('freeform_area', same['checks'])
        bigger = self.nurbs(cq.Shape.cast(cq.Solid.makeBox(10, 10, 4).fuse(cq.Solid.makeCylinder(3.2, 6, cq.Vector(5, 5, 4))).wrapped))
        r = rc.compare_shapes(bigger, spl)
        self.assertFalse(r['replica'])
        self.assertFalse(r['checks']['hausdorff'])
        # analytic counts stay exact: an analytic rebuild of a spline-faced reference is reported, not waved through
        self.assertFalse(rc.compare_shapes(ref, spl)['checks']['face_types'])
        # analytic-only parts keep the exact-count check and have no free-form check
        self.assertNotIn('freeform_area', rc.compare_shapes(ref, ref)['checks'])


if __name__ == '__main__':
    unittest.main()
