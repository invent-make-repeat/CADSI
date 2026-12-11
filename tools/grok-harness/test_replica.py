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


class FaceNormalisation(unittest.TestCase):
    """Faces on the same surface that touch count once, in the reference and the rebuild alike (ruling: seam-split
    cones/cylinders, coplanar faces left by a join, holes drawn from two arcs); torus and surface-of-revolution labels
    of the same geometry are equal. Volume, area, symdiff and Hausdorff limits are not loosened."""

    @staticmethod
    def raw_and_norm(shape):
        norm, raw = rc.face_types(shape)
        return norm, raw

    def test_coplanar_faces_left_by_an_unclean_join_count_once(self):
        import cadquery as cq
        a = cq.Workplane().box(10, 10, 10)
        joined = a.union(cq.Workplane().box(10, 10, 10).translate((10, 0, 0)), clean=False).val()
        one = cq.Workplane().box(20, 10, 10).translate((5, 0, 0)).val()
        norm, raw = self.raw_and_norm(joined)
        self.assertGreater(raw['PLANE'], 6)
        self.assertEqual(norm, {'PLANE': 6})
        r = rc.compare_shapes(joined, one)
        self.assertTrue(r['replica'], r['checks'])
        self.assertTrue(r['checks']['face_types'])

    def test_seam_split_cylinder_and_cone_count_once(self):
        import cadquery as cq
        z = cq.Vector(0, 0, 1)
        for make in (lambda ang, rot: cq.Solid.makeCylinder(5, 8, cq.Vector(0, 0, 0), z, ang).rotate(cq.Vector(0, 0, 0), z, rot),
                     lambda ang, rot: cq.Solid.makeCone(6, 3, 8, cq.Vector(0, 0, 0), z, ang).rotate(cq.Vector(0, 0, 0), z, rot)):
            halves = cq.Workplane().add(make(180, 0)).union(cq.Workplane().add(make(180, 180)), clean=False).val()
            whole = make(360, 0)
            nh, rh = self.raw_and_norm(halves)
            nw, rw = self.raw_and_norm(whole)
            kind = 'CYLINDER' if 'CYLINDER' in nw else 'CONE'
            self.assertGreater(rh[kind], rw[kind], 'the halves really are split')
            self.assertEqual(nh, nw)
            r = rc.compare_shapes(halves, whole)
            self.assertTrue(r['replica'], r['checks'])

    def test_different_surfaces_and_disjoint_coplanar_faces_still_count_apart(self):
        import cadquery as cq
        # a groove across the top: the two top faces are coplanar but do not touch, so they stay two faces
        grooved = cq.Workplane().box(30, 10, 10).cut(cq.Workplane().box(4, 10, 6).translate((0, 0, 2))).val()
        norm, raw = self.raw_and_norm(grooved)
        self.assertEqual(norm, raw)
        self.assertEqual(norm['PLANE'], 10)
        # a step: touching faces on different planes do not merge
        step = cq.Workplane().box(10, 10, 10).union(cq.Workplane().box(10, 10, 6).translate((10, 0, -2)), clean=False).val()
        n2, r2 = self.raw_and_norm(step)
        self.assertEqual((r2['PLANE'], n2['PLANE']), (11, 8))   # bottom and both sides merge (3 merges); the two different-height tops do not
        # coaxial cylinders of different radius never merge
        tube = cq.Solid.makeCylinder(5, 8).cut(cq.Solid.makeCylinder(3, 8))
        self.assertEqual(self.raw_and_norm(tube)[0]['CYLINDER'], 2)

    def test_normalisation_does_not_loosen_geometry_limits(self):
        import cadquery as cq
        joined = cq.Workplane().box(10, 10, 10).union(cq.Workplane().box(10, 10, 10).translate((10, 0, 0)), clean=False).val()
        longer = cq.Workplane().box(20.01, 10, 10).translate((5.005, 0, 0)).val()
        r = rc.compare_shapes(joined, longer)
        self.assertTrue(r['checks']['face_types'])
        self.assertFalse(r['replica'])
        self.assertFalse(r['checks']['volume'])
        self.assertFalse(r['checks']['bounds'])
        # extra material on one end: the same face counts but the geometry differs
        taller = cq.Workplane().box(20, 10, 10.5).translate((5, 0, 0.25)).val()
        self.assertFalse(rc.compare_shapes(taller, joined)['replica'])

    def test_surface_of_revolution_of_a_circle_is_a_torus(self):
        import cadquery as cq
        ref = rc.load_step(rc.REPLICA_DIR / '66_sol_pneu.step')
        norm, raw = self.raw_and_norm(ref)
        self.assertIn('REVOLUTION', raw)
        self.assertEqual(norm.get('TORUS'), raw['REVOLUTION'])
        self.assertNotIn('REVOLUTION', norm)
        self.assertEqual(rc.props(ref)['freeform_area'], 0)
        # a real torus compares equal to a torus stored as a surface of revolution only if the geometry matches
        torus = cq.Solid.makeTorus(10, 2)
        self.assertEqual(self.raw_and_norm(torus)[0], {'TORUS': 1})
        self.assertFalse(rc.compare_shapes(torus, ref)['replica'])

    def test_unmerged_reference_and_merged_rebuild_in_either_direction(self):
        import cadquery as cq
        joined = cq.Workplane().box(10, 10, 10).union(cq.Workplane().box(10, 10, 10).translate((10, 0, 0)), clean=False).val()
        one = cq.Workplane().box(20, 10, 10).translate((5, 0, 0)).val()
        self.assertTrue(rc.compare_shapes(one, joined)['replica'])
        self.assertTrue(rc.compare_shapes(joined, one)['replica'])


class CompoundBounds(unittest.TestCase):
    """Bounds come from the real solids; stray infinite edges in a STEP compound make Shape.BoundingBox() read +-1e100
    (model 35's reference)."""

    @staticmethod
    def with_infinite_edge():
        import cadquery as cq
        from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge
        from OCP.gp import gp_Dir, gp_Lin, gp_Pnt
        line = cq.Shape.cast(BRepBuilderAPI_MakeEdge(gp_Lin(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0))).Edge())
        box = cq.Solid.makeBox(10, 20, 30)
        return cq.Compound.makeCompound([box, line]), box

    def test_infinite_edge_does_not_blow_up_the_bounds(self):
        comp, box = self.with_infinite_edge()
        bb = comp.BoundingBox()
        self.assertGreater(bb.xmax, 1e50, 'the plain bounding box really is infinite here')
        self.assertEqual(rc.real_bounds(comp), [0.0, 0.0, 0.0, 10.0, 20.0, 30.0])
        self.assertEqual(rc.props(comp)['bounds'], [0.0, 0.0, 0.0, 10.0, 20.0, 30.0])

    def test_bounds_are_the_union_of_all_solids(self):
        import cadquery as cq
        comp = cq.Compound.makeCompound([cq.Solid.makeBox(5, 5, 5), cq.Solid.makeBox(5, 5, 5).moved(cq.Location(cq.Vector(20, -3, 1)))])
        self.assertEqual(rc.real_bounds(comp), [0.0, -3.0, 0.0, 25.0, 5.0, 6.0])

    def test_compare_uses_real_bounds_when_the_reference_compound_is_infinite(self):
        comp, box = self.with_infinite_edge()
        r = rc.compare_shapes(box, comp)
        self.assertTrue(r['checks']['bounds'])
        self.assertEqual(r['ref']['bounds'], [0.0, 0.0, 0.0, 10.0, 20.0, 30.0])


class IntermediateSymdiff(unittest.TestCase):
    """symdiff is None ('n/a') while a step is not comparable yet; the check still fails and the final check is unchanged."""

    def test_different_solid_counts_report_na_not_inf(self):
        import cadquery as cq
        two = CheckerShapes.two_bodies()
        r = rc.compare_shapes(cq.Solid.makeBox(10, 10, 10), two)
        self.assertIsNone(r['symdiff'])
        self.assertIsNone(r['symdiff_pct'])
        self.assertEqual(rc.fmt_symdiff(r), 'n/a')
        self.assertFalse(r['checks']['symdiff'])
        self.assertFalse(r['replica'])
        import json
        self.assertNotIn('Infinity', json.dumps(r, default=str))

    def test_comparable_steps_keep_a_number_and_the_final_check(self):
        r = rc.compare_shapes(CheckerShapes.two_bodies(), CheckerShapes.two_bodies(order=-1))
        self.assertEqual(r['symdiff'], 0)
        self.assertTrue(r['checks']['symdiff'] and r['replica'])
        self.assertNotEqual(rc.fmt_symdiff(r), 'n/a')
        import cadquery as cq
        one = rc.compare_shapes(cq.Solid.makeBox(10, 10, 10), cq.Solid.makeBox(10, 10, 10.5))
        self.assertIsNotNone(one['symdiff'])
        self.assertFalse(one['replica'])

    def test_a_missing_solid_in_the_rebuild_is_na(self):
        import cadquery as cq
        r = rc.compare_shapes(CheckerShapes.two_bodies(), cq.Solid.makeBox(10, 10, 10))
        self.assertIsNone(r['symdiff'])
        self.assertFalse(r['replica'])


class TransportGuard(unittest.TestCase):
    """A prompt that hits a transport drop or a non-2xx stops the run instead of moving on with the step unapplied."""

    def test_transport_errors_stop_the_run(self):
        import http.client
        import json
        import socket
        import ssl
        import urllib.error
        import replica_guard as rg
        errors = [urllib.error.URLError(ssl.SSLEOFError(8, 'EOF occurred in violation of protocol')), ConnectionResetError('reset'),
                  TimeoutError('timed out'), socket.timeout('timed out'), http.client.IncompleteRead(b'x'), json.JSONDecodeError('bad', '{', 1)]
        for exc in errors:
            def ask(doc, prompt, conv, exc=exc):
                raise exc
            with self.assertRaises(rg.TransportDrop, msg=repr(exc)) as cm:
                rg.guarded_ask(ask, 'doc', 'p')
            self.assertIn('may not be applied', str(cm.exception))

    def test_non_2xx_statuses_stop_the_run(self):
        import replica_guard as rg
        for status, body in ((409, {'detail': {'code': 'conflict'}}), (409, {}), (429, {}), (500, {}), (502, {}), (504, {}), (0, {})):
            with self.assertRaises(rg.TransportDrop, msg=str(status)) as cm:
                rg.guarded_ask(lambda d, p, c, s=status, b=body: (s, b), 'doc', 'p')
            self.assertIn(f'HTTP {status}', str(cm.exception))

    def test_success_passes_through_and_programming_errors_are_not_swallowed(self):
        import replica_guard as rg
        self.assertEqual(rg.guarded_ask(lambda d, p, c: (200, {'reply': 'ok'}), 'doc', 'p', 'conv'), (200, {'reply': 'ok'}))
        seen = []
        rg.guarded_ask(lambda d, p, c: seen.append((d, p, c)) or (200, {}), 'doc', 'prompt', 'conv')
        self.assertEqual(seen, [('doc', 'prompt', 'conv')])
        def broken(d, p, c):
            raise KeyError('bug')
        with self.assertRaises(KeyError):
            rg.guarded_ask(broken, 'doc', 'p')


class FreshChecks(unittest.TestCase):
    """A check is recorded against the build it just fetched: source and geometry must be the same revision."""

    @staticmethod
    def feed(*pairs):
        """source/geometry fakes serving (source_rev, geo_rev, built) triples in order; the last one repeats."""
        calls = {'i': 0}
        seq = list(pairs)
        def current():
            return seq[min(calls['i'], len(seq) - 1)]
        def source(doc):
            return {'revision': current()[0], 'source': {'code': 'x'}}
        def geometry(doc):
            c = current()
            calls['i'] += 1
            return {'revision': c[1], 'built': c[2], 'build_id': 'b%s' % c[1]}
        return source, geometry

    def test_matching_revision_is_accepted_and_recorded(self):
        import replica_guard as rg
        src, geo = self.feed((7, 7, True))
        got = rg.fetch_fresh(src, geo, 'doc', sleep=lambda s: None)
        self.assertEqual((got['revision'], got['build_id']), (7, 'b7'))
        self.assertTrue(got['fetched_at'])

    def test_a_previous_build_is_not_accepted_until_it_catches_up(self):
        import replica_guard as rg
        waits = []
        src, geo = self.feed((8, 7, True), (8, 7, True), (8, 8, False), (8, 8, True))
        got = rg.fetch_fresh(src, geo, 'doc', sleep=waits.append)
        self.assertEqual(got['revision'], 8)
        self.assertEqual(got['build_id'], 'b8')
        self.assertEqual(len(waits), 3)

    def test_a_build_that_never_catches_up_is_stale(self):
        import replica_guard as rg
        src, geo = self.feed((9, 8, True))
        with self.assertRaises(rg.StaleBuild) as cm:
            rg.fetch_fresh(src, geo, 'doc', tries=3, sleep=lambda s: None)
        self.assertIn('build does not match', str(cm.exception))

    def test_unbuilt_geometry_is_stale(self):
        import replica_guard as rg
        src, geo = self.feed((4, 4, False))
        with self.assertRaises(rg.StaleBuild):
            rg.fetch_fresh(src, geo, 'doc', tries=2, sleep=lambda s: None)

    def test_the_source_moving_during_the_read_is_retried(self):
        import replica_guard as rg
        state = {'n': 0}
        def source(doc):
            state['n'] += 1
            return {'revision': 5 if state['n'] == 1 else 6}
        got = rg.fetch_fresh(source, lambda doc: {'revision': 6, 'built': True, 'build_id': 'b6'}, 'doc', sleep=lambda s: None)
        self.assertEqual(got['revision'], 6)

    def test_a_dropped_read_is_retried_then_reported(self):
        import ssl
        import urllib.error
        import replica_guard as rg
        n = {'i': 0}
        def source(doc):
            n['i'] += 1
            if n['i'] == 1:
                raise urllib.error.URLError(ssl.SSLEOFError(8, 'EOF'))
            return {'revision': 3}
        got = rg.fetch_fresh(source, lambda doc: {'revision': 3, 'built': True}, 'doc', sleep=lambda s: None)
        self.assertEqual(got['revision'], 3)
        def dead(doc):
            raise ConnectionResetError('reset')
        with self.assertRaises(rg.StaleBuild) as cm:
            rg.fetch_fresh(dead, dead, 'doc', tries=2, sleep=lambda s: None)
        self.assertIn('read dropped', str(cm.exception))


def _revolved_spline_profile(elliptic=False):
    """A half-torus-like solid: a circle (or ellipse) arc in the XZ plane written as a B-spline, closed by a line, revolved
    360 deg about Z. OCCT keeps the curved face as a SurfaceOfRevolution with a spline generatrix (as some exporters do)."""
    import cadquery as cq
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeWire
    from OCP.BRepPrimAPI import BRepPrimAPI_MakeRevol
    from OCP.GC import GC_MakeArcOfCircle, GC_MakeArcOfEllipse
    from OCP.GeomConvert import GeomConvert
    from OCP.gp import gp_Ax1, gp_Ax2, gp_Circ, gp_Dir, gp_Elips, gp_Pnt
    ax = gp_Ax2(gp_Pnt(5, 0, 0), gp_Dir(0, 1, 0), gp_Dir(0, 0, 1))
    arc = (GC_MakeArcOfEllipse(gp_Elips(ax, 1.0, 0.6), 0.0, 3.141592653589793, True) if elliptic
           else GC_MakeArcOfCircle(gp_Circ(ax, 1.0), 0.0, 3.141592653589793, True)).Value()
    spline = GeomConvert.CurveToBSplineCurve_s(arc)
    e1 = BRepBuilderAPI_MakeEdge(spline).Edge()
    a, b = spline.Value(spline.FirstParameter()), spline.Value(spline.LastParameter())
    e2 = BRepBuilderAPI_MakeEdge(b, a).Edge()
    w = BRepBuilderAPI_MakeWire(e1, e2).Wire()
    face = BRepBuilderAPI_MakeFace(w, True).Face()
    return cq.Shape.cast(BRepPrimAPI_MakeRevol(face, gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 2 * 3.141592653589793).Shape())


class CheckerPrecision(unittest.TestCase):
    def test_volume_is_precise_on_spline_trimmed_reference(self):
        """GT2 pulley hub (model 85): spline edges where the set-screw hole meets the bore skew Shape.Volume() by 0.02%."""
        ref = rc.load_step(rc.REPLICA_DIR / '85_gt2_pulley_hub.step')
        self.assertAlmostEqual(rc.volume(ref), 2238.4478, delta=1e-3)
        self.assertAlmostEqual(rc.area(ref), 1793.1370, delta=1e-3)
        self.assertGreater(abs(ref.Volume() - 2238.4478), 1e-4 * 2238.4478)   # why the adaptive integration is needed
        self.assertAlmostEqual(rc.props(ref)['volume'], rc.volume(ref), places=9)

    def test_circular_spline_revolution_counts_as_torus(self):
        s = _revolved_spline_profile()
        norm, raw = rc.face_types(s)
        self.assertEqual(raw.get('REVOLUTION'), 1)
        self.assertEqual(norm.get('TORUS'), 1)
        self.assertNotIn('REVOLUTION', norm)
        kind, params, _ = rc._surface(next(f for f in s.Faces() if f.geomType() == 'REVOLUTION'))
        self.assertEqual(kind, 'TORUS')
        self.assertAlmostEqual(params[2], 5.0, places=6)
        self.assertAlmostEqual(params[3], 1.0, places=6)

    def test_non_circular_spline_revolution_stays_freeform(self):
        norm, raw = rc.face_types(_revolved_spline_profile(elliptic=True))
        self.assertEqual(norm.get('REVOLUTION'), 1)
        self.assertNotIn('TORUS', norm)

    def test_surface_distance_limit_stays_strict(self):
        self.assertEqual(rc.DEFAULTS['hausdorff'], 1e-3)


if __name__ == '__main__':
    unittest.main()
