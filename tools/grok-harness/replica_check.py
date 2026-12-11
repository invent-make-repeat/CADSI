"""Replica cases (cases/replica_*.yaml): rebuild a public STEP part from plain-English timeline prompts, then check
that the result is an exact replica of the STEP.

A case lists `steps` (one feature per prompt, sent as a user would type them, each in a fresh chat on the same
document, starting from fixtures/replica_starter.py) and a `step_model` under fixtures/replica/ (CC-BY 3.0 parts from
FreeCAD-library, see fixtures/replica/LICENSES.md). fixtures/replica/refs/<model>.py is a source that passed, so the
check itself is tested offline (test_replica.py).

Exact replica = volume and area within rel_tol, bounds within abs_len, the same face types and counts, the same
solid count, symmetric-difference volume <= rel_tol * volume, and a sampled two-way Hausdorff distance <= hausdorff.
Same placement and orientation are required. Volume and area use adaptive integration (precise on spline-trimmed faces). OCCT booleans can return 0 for identical shapes with coincident faces;
when cut + common volumes don't add up, the symmetric difference is taken from the Hausdorff distance.

Multi-solid parts (an assembly-like STEP with several bodies, e.g. a bearing with its housing): each built solid is
paired with one reference solid (closest bounding box, then volume), every pair must pass the single-solid check, and the
whole-part totals (volume, area, bounds, face types, solid count) must match too. Pair results are under 'pairs'.

Same-surface faces count once (face normalisation, applied to the reference and the rebuild alike): faces that lie on
one underlying analytic surface and touch along an edge are one face, so a cone split at its seam, coplanar faces left
by a join and a hole drawn from two arcs do not change the face counts, types or per-solid pairs. A surface of
revolution whose generatrix is a circle arc coplanar with the axis (a true circle, or a spline that follows one within
1e-5 mm) is a torus (or a sphere), so TORUS and REVOLUTION
labels of the same geometry are equal. Only the face counting is normalised: volume, area, bounds, symmetric
difference and Hausdorff limits are untouched, and faces that are disjoint or on different surfaces still count apart.
Bounds are read per solid (a compound with coincident solids can report +-1e100 for the whole shape). A symmetric
difference that cannot be compared yet (different solid counts) is reported as None ("n/a") and still fails.

Free-form faces (BSPLINE, BEZIER, OFFSET, REVOLUTION, EXTRUSION, OTHER): many STEP exporters write threads, fillets on
odd edges or sweeps as splines, and an equal shape rebuilt in CAD SI may use a different number of spline patches or
an analytic face. Exact counts are still required for analytic types (PLANE, CYLINDER, CONE, SPHERE, TORUS); free-form
faces are compared by their total area within `freeform_area_tol` (relative) instead of by count, and the geometry is
held to the volume, symdiff and Hausdorff limits, which a case may loosen (`rel_tol`, `hausdorff`) for approximated
surfaces such as modelled threads.
"""
from __future__ import annotations

import hashlib
import tempfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPLICA_DIR = ROOT / 'fixtures' / 'replica'
STARTER = ROOT / 'fixtures' / 'replica_starter.py'
DEFAULTS = {'rel_tol': 1e-4, 'abs_len': 1e-3, 'hausdorff': 1e-3, 'freeform_area_tol': 0.02}
ANALYTIC = {'PLANE', 'CYLINDER', 'CONE', 'SPHERE', 'TORUS'}


def step_path(model: dict) -> Path:
    path = REPLICA_DIR / str(model['path'])
    if model.get('sha256') and hashlib.sha256(path.read_bytes()).hexdigest() != model['sha256']:
        raise ValueError(f'{path.name} does not match its sha256')
    return path


def load_step(path):
    import cadquery as cq
    return cq.importers.importStep(str(path)).val()


VOID = 1e90          # an OCCT bounding box with no content reads +-1e100


def _exact_box(part) -> list[float]:
    """Optimal box from the geometry only: no triangulation, no shape tolerance."""
    from OCP.Bnd import Bnd_Box
    from OCP.BRepBndLib import BRepBndLib
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(part.wrapped, box, False, False)
    if box.IsVoid():
        return [VOID * 10, VOID * 10, VOID * 10, -VOID * 10, -VOID * 10, -VOID * 10]
    lo, hi = box.CornerMin(), box.CornerMax()
    return [lo.X(), lo.Y(), lo.Z(), hi.X(), hi.Y(), hi.Z()]


def real_bounds(s) -> list[float]:
    """Bounding box from the real solids (union of per-solid optimal boxes). Shape.BoundingBox() on a compound of coincident
    solids can return +-1e100; a solid or compound whose optimal box is void falls back to its tessellated points."""
    parts = list(s.Solids()) or [s]
    lo, hi = [float('inf')] * 3, [float('-inf')] * 3
    for part in parts:
        v = _exact_box(part)  # From the surfaces, not the tolerances (a STEP solid read 0.0026 mm past its faces).
        if any(abs(x) >= VOID for x in v):
            pts = [(p.x, p.y, p.z) for p in _samples(part)] or [(0.0, 0.0, 0.0)]
            v = [min(p[i] for p in pts) for i in range(3)] + [max(p[i] for p in pts) for i in range(3)]
        lo = [min(a, b) for a, b in zip(lo, v[:3])]
        hi = [max(a, b) for a, b in zip(hi, v[3:])]
    return [round(x, 4) for x in lo + hi]


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def _norm(a):
    return sum(x * x for x in a) ** 0.5


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _unit(a):
    n = _norm(a)
    return tuple(x / n for x in a)


def _xyz(p):
    return (p.X(), p.Y(), p.Z())


def _perp(v, d):
    k = _dot(v, d)
    return tuple(a - k * b for a, b in zip(v, d))


CIRCLE_FIT_TOL = 1e-5   # mm: a spline generatrix within this of a circle counts as that circle


def _circle_fit(curve, tol=CIRCLE_FIT_TOL, n=33):
    """(centre, normal, radius) when a curve (adaptor) follows one circle arc within tol at n samples, else None."""
    t0, t1 = curve.FirstParameter(), curve.LastParameter()
    if not (abs(t0) < 1e50 and abs(t1) < 1e50) or t1 <= t0:
        return None
    pts = [_xyz(curve.Value(t0 + (t1 - t0) * i / (n - 1))) for i in range(n)]
    a, b, c = pts[0], pts[n // 2], pts[-1]
    ab, ac = _sub(b, a), _sub(c, a)
    nrm = _cross(ab, ac)
    nn = _norm(nrm)
    if nn <= 1e-12 * max(_norm(ab), _norm(ac), 1e-12) ** 2:
        return None                        # (near) straight: not an arc
    # circumcentre of a, b, c
    ab2, ac2 = _dot(ab, ab), _dot(ac, ac)
    k = _cross(nrm, ab)
    k2 = _cross(ac, nrm)
    centre = tuple(a[i] + (ab2 * k2[i] + ac2 * k[i]) / (2 * nn * nn) for i in range(3))
    r = _norm(_sub(a, centre))
    nu = _unit(nrm)
    for p in pts:
        if abs(_norm(_sub(p, centre)) - r) > tol or abs(_dot(_sub(p, centre), nu)) > tol:
            return None
    return centre, nu, r


def _surface(face):
    """(type, params, concave) of an analytic face; (geomType, None, None) for anything else. Surfaces of revolution
    generated by a circle coplanar with the axis come back as TORUS (or SPHERE). params compare in _same_surface."""
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.BRepGProp import BRepGProp_Face
    from OCP.BRepTools import BRepTools
    from OCP.GeomAbs import GeomAbs_Circle
    from OCP.gp import gp_Pnt, gp_Vec
    kind = face.geomType()
    if kind not in ANALYTIC and kind != 'REVOLUTION':
        return kind, None, None
    ad = BRepAdaptor_Surface(face.wrapped, True)
    umin, umax, vmin, vmax = BRepTools.UVBounds_s(face.wrapped)
    pnt, vec = gp_Pnt(), gp_Vec()
    BRepGProp_Face(face.wrapped).Normal(0.5 * (umin + umax), 0.5 * (vmin + vmax), pnt, vec)
    n, p = _unit((vec.X(), vec.Y(), vec.Z())), _xyz(pnt)
    if kind == 'PLANE':
        return kind, (n, _dot(n, p)), False
    if kind == 'REVOLUTION':
        basis = ad.BasisCurve()
        if basis.GetType() == GeomAbs_Circle:
            circ = basis.Circle()
            c, cn, r = _xyz(circ.Location()), _xyz(circ.Axis().Direction()), circ.Radius()
        else:
            fit = _circle_fit(basis)      # a spline generatrix that follows a circle (some exporters write arcs this way)
            if fit is None:
                return kind, None, None
            c, cn, r = fit
        ax = ad.AxeOfRevolution()
        o, d = _xyz(ax.Location()), _xyz(ax.Direction())
        if abs(_dot(cn, d)) > 1e-7 or abs(_dot(_sub(o, c), cn)) > 1e-7:
            return kind, None, None          # circle not in a plane through the axis: a general revolution
        t = _dot(_sub(c, o), d)
        foot = tuple(a + t * b for a, b in zip(o, d))
        major = _norm(_sub(c, foot))
        if major < 1e-9:
            return 'SPHERE', (c, r), _dot(n, _sub(p, c)) < 0
        return 'TORUS', (foot, d, major, r), _dot(n, _sub(p, c)) < 0
    if kind == 'CYLINDER':
        cy = ad.Cylinder()
        o, d = _xyz(cy.Location()), _xyz(cy.Axis().Direction())
        return kind, (o, d, cy.Radius()), _dot(n, _perp(_sub(p, o), d)) < 0
    if kind == 'CONE':
        co = ad.Cone()
        ap, d, ang = _xyz(co.Apex()), _xyz(co.Axis().Direction()), co.SemiAngle()
        if ang < 0:
            d = tuple(-x for x in d)
        return kind, (ap, d, abs(ang)), _dot(n, _perp(_sub(p, ap), d)) < 0
    if kind == 'SPHERE':
        sp = ad.Sphere()
        c = _xyz(sp.Location())
        return kind, (c, sp.Radius()), _dot(n, _sub(p, c)) < 0
    to = ad.Torus()
    c, d = _xyz(to.Location()), _xyz(to.Axis().Direction())
    rad = _perp(_sub(p, c), d)
    ru = _unit(rad) if _norm(rad) > 1e-12 else rad
    tube = _sub(p, tuple(a + to.MajorRadius() * b for a, b in zip(c, ru)))
    return kind, (c, d, to.MajorRadius(), to.MinorRadius()), _dot(n, tube) < 0


def _same_surface(a, b, tol=1e-5) -> bool:
    (ka, pa, ca), (kb, pb, cb) = a, b
    if ka != kb or pa is None or pb is None or ca != cb:
        return False
    close = lambda u, v: _norm(_sub(u, v)) <= tol
    parallel = lambda u, v: _norm(_cross(u, v)) <= 1e-7
    on_line = lambda o1, d1, o2: _norm(_cross(_sub(o2, o1), d1)) <= tol
    if ka == 'PLANE':
        return _norm(_sub(pa[0], pb[0])) <= 1e-7 and abs(pa[1] - pb[1]) <= tol
    if ka == 'CYLINDER':
        return parallel(pa[1], pb[1]) and abs(pa[2] - pb[2]) <= tol and on_line(pa[0], pa[1], pb[0])
    if ka == 'CONE':
        return close(pa[0], pb[0]) and _norm(_sub(pa[1], pb[1])) <= 1e-7 and abs(pa[2] - pb[2]) <= 1e-7
    if ka == 'SPHERE':
        return close(pa[0], pb[0]) and abs(pa[1] - pb[1]) <= tol
    return (parallel(pa[1], pb[1]) and abs(pa[2] - pb[2]) <= tol and abs(pa[3] - pb[3]) <= tol
            and on_line(pa[0], pa[1], pb[0]) and abs(_dot(_sub(pa[0], pb[0]), pa[1])) <= tol)


def face_types(s) -> tuple[dict, dict]:
    """(normalised, raw) face counts by type. Normalised: analytic faces on the same surface that share an edge count
    once (per solid), and circle-generated surfaces of revolution count as TORUS/SPHERE."""
    raw = Counter(f.geomType() for f in s.Faces())
    norm = Counter()
    for part in (list(s.Solids()) or [s]):
        faces = list(part.Faces())
        info = [_surface(f) for f in faces]
        parent = list(range(len(faces)))

        def root(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i
        by_edge: dict = {}
        for i, f in enumerate(faces):
            for e in f.Edges():
                bucket = by_edge.setdefault(e.hashCode(), [])
                for entry in bucket:
                    if entry[0].isSame(e):
                        entry[1].add(i)
                        break
                else:
                    bucket.append((e, {i}))
        for bucket in by_edge.values():
            for _, members in bucket:
                idx = sorted(members)
                for a in range(len(idx)):
                    for b in range(a + 1, len(idx)):
                        if _same_surface(info[idx[a]], info[idx[b]]):
                            parent[root(idx[a])] = root(idx[b])
        for i in range(len(faces)):
            if root(i) == i:
                norm[info[i][0]] += 1
    return dict(sorted(norm.items())), dict(sorted(raw.items()))


PRECISE_EPS = 1e-9   # relative error target for the adaptive volume and area integration


def volume(s) -> float:
    """Volume by adaptive integration. Shape.Volume() uses a fixed Gauss order, which is off by 0.02% on a STEP whose
    cylinders are trimmed by spline edges (the GT2 pulley hub reads 2237.93 for a true 2238.448)."""
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps
    g = GProp_GProps()
    BRepGProp.VolumeProperties_s(s.wrapped, g, PRECISE_EPS)
    return g.Mass()


def area(s) -> float:
    """Area by adaptive integration (see volume)."""
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps
    g = GProp_GProps()
    BRepGProp.SurfaceProperties_s(s.wrapped, g, PRECISE_EPS)
    return g.Mass()


def props(s) -> dict:
    norm, raw = face_types(s)
    return {'volume': volume(s), 'area': area(s), 'bounds': real_bounds(s), 'faces': norm, 'faces_raw': raw, 'solids': len(s.Solids()),
            'freeform_area': sum(f.Area() for f in s.Faces() if _surface(f)[0] not in ANALYTIC)}


def _face_checks(a, b, freeform_area_tol):
    """Analytic face counts must be equal; free-form faces compare by total area (counts are exporter-dependent)."""
    if not any(t not in ANALYTIC for t in list(a['faces']) + list(b['faces'])):
        return {'face_types': a['faces'] == b['faces']}
    an = lambda d: {k: v for k, v in d.items() if k in ANALYTIC}
    fa, fb = a['freeform_area'], b['freeform_area']
    return {'face_types': an(a['faces']) == an(b['faces']),
            'freeform_area': abs(fa - fb) <= freeform_area_tol * max(fb, 1e-9)}


def _samples(shape, tol=0.05):
    pts = []
    for f in shape.Faces():
        vs, _ = f.tessellate(tol, 0.2)
        pts += vs
    for e in shape.Edges():
        for t in (0.25, 0.5, 0.75):
            pts.append(e.positionAt(t))
    return pts


def hausdorff(a, b) -> float:
    """Largest distance from sampled boundary points of each shape to the other shape's boundary (mm)."""
    import cadquery as cq
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape
    from OCP.gp import gp_Pnt
    worst = 0.0
    for src, dst in ((a, b), (b, a)):
        shell = cq.Compound.makeCompound(dst.Faces()).wrapped
        for p in _samples(src):
            d = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(p.x, p.y, p.z)).Vertex(), shell)
            if d.IsDone():
                worst = max(worst, d.Value())
    return worst


def _compare_one(got, ref, rel_tol, abs_len, max_hausdorff, freeform_area_tol) -> dict:
    a, b = props(got), props(ref)
    out = {'got': a, 'ref': b}
    try:
        d1, d2, common = volume(got.cut(ref)), volume(ref.cut(got)), volume(got.intersect(ref))
    except Exception as exc:
        d1 = d2 = common = float('nan')
        out['bool_error'] = repr(exc)[:200]
    tol_v = rel_tol * b['volume']
    out['bool_consistent'] = abs(d1 + common - a['volume']) <= tol_v and abs(d2 + common - b['volume']) <= tol_v
    out['hausdorff'] = hausdorff(got, ref)
    if not out['bool_consistent']:
        d1 = d2 = 0.0 if out['hausdorff'] <= max_hausdorff / 10 else float('nan')
        out['symdiff_from'] = 'hausdorff'
    # A boolean that cannot be trusted and a surface gap too big to call it zero: not comparable, reported as n/a (None).
    out['symdiff'] = d1 + d2 if d1 == d1 and d2 == d2 else None
    out['symdiff_pct'] = 100 * out['symdiff'] / b['volume'] if b['volume'] and out['symdiff'] is not None else None
    out['checks'] = {
        'volume': abs(a['volume'] - b['volume']) <= tol_v,
        'area': abs(a['area'] - b['area']) <= rel_tol * b['area'],
        'bounds': all(abs(x - y) <= abs_len for x, y in zip(a['bounds'], b['bounds'])),
        **_face_checks(a, b, freeform_area_tol),
        'solids': a['solids'] == b['solids'],
        'symdiff': out['symdiff'] is not None and out['symdiff'] <= tol_v,
        'hausdorff': out['hausdorff'] <= max_hausdorff,
    }
    out['replica'] = all(out['checks'].values())
    return out


def pair_solids(got_solids, ref_solids) -> list[tuple[int, int]]:
    """Greedy pairing: closest bounding boxes first (largest corner-coordinate difference), then volume. Centres alone
    can't tell concentric bodies apart (a sleeve inside a shell share one centre). Returns (got, ref) index pairs."""
    def box(s):
        bb = s.BoundingBox()
        return (bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax)
    def key(g, r):
        return (round(max(abs(x - y) for x, y in zip(box(g), box(r))), 6), abs(g.Volume() - r.Volume()) / max(r.Volume(), 1e-9))
    cand = sorted((key(g, r), i, j) for i, g in enumerate(got_solids) for j, r in enumerate(ref_solids))
    used_g, used_r, pairs = set(), set(), []
    for _, i, j in cand:
        if i not in used_g and j not in used_r:
            pairs.append((i, j)); used_g.add(i); used_r.add(j)
    return sorted(pairs, key=lambda p: p[1])


def compare_shapes(got, ref, rel_tol=DEFAULTS['rel_tol'], abs_len=DEFAULTS['abs_len'], max_hausdorff=DEFAULTS['hausdorff'],
                   freeform_area_tol=DEFAULTS['freeform_area_tol']) -> dict:
    gs, rs = got.Solids(), ref.Solids()
    if len(gs) <= 1 and len(rs) <= 1:
        return _compare_one(got, ref, rel_tol, abs_len, max_hausdorff, freeform_area_tol)
    a, b = props(got), props(ref)
    out = {'got': a, 'ref': b, 'pairs': []}
    for i, j in pair_solids(gs, rs):
        r = _compare_one(gs[i], rs[j], rel_tol, abs_len, max_hausdorff, freeform_area_tol)
        out['pairs'].append({'got_solid': i, 'ref_solid': j, 'replica': r['replica'],
                             'failed': [k for k, v in r['checks'].items() if not v], 'symdiff': r['symdiff'], 'hausdorff': r['hausdorff']})
    tol_v = rel_tol * b['volume']
    sd = [p['symdiff'] for p in out['pairs']]
    comparable = len(gs) == len(rs) and bool(sd) and all(v is not None for v in sd)
    out['symdiff'] = sum(sd) if comparable else None      # n/a until the solid counts match and every pair compares
    out['symdiff_pct'] = 100 * out['symdiff'] / b['volume'] if b['volume'] and out['symdiff'] is not None else None
    out['hausdorff'] = max((p['hausdorff'] for p in out['pairs']), default=None)
    out['checks'] = {
        'volume': abs(a['volume'] - b['volume']) <= tol_v,
        'area': abs(a['area'] - b['area']) <= rel_tol * b['area'],
        'bounds': all(abs(x - y) <= abs_len for x, y in zip(a['bounds'], b['bounds'])),
        **_face_checks(a, b, freeform_area_tol),
        'solids': len(gs) == len(rs),
        'pairs': len(out['pairs']) == len(rs) and all(p['replica'] for p in out['pairs']),
        'symdiff': out['symdiff'] is not None and out['symdiff'] <= tol_v,
        'hausdorff': out['hausdorff'] is not None and out['hausdorff'] <= max_hausdorff,
    }
    out['replica'] = all(out['checks'].values())
    return out


def fmt_symdiff(r: dict) -> str:
    """'n/a' while the step is not comparable yet (different solid counts, untrusted boolean), else volume and percent."""
    if r.get('symdiff') is None:
        return 'n/a'
    pct = r.get('symdiff_pct')
    return f"{r['symdiff']:.5f}" + (f' ({pct:.5f}%)' if pct is not None else '')


def shape_of_code(code: str):
    import step_edit as sx
    return sx.shape_from_code(code, tempfile.mkdtemp(), {})


def check_code(code: str, case_raw: dict) -> dict:
    """The replica check for one case's document source. Returns {'replica': bool, 'checks': {...}, ...}."""
    chk = next((c for c in case_raw.get('checks') or [] if c.get('kind') == 'replica'), {})
    tol = {**DEFAULTS, **{k: chk[k] for k in DEFAULTS if k in chk}}
    try:
        got = shape_of_code(code)
    except Exception as exc:
        return {'replica': False, 'checks': {'rebuild': False}, 'rebuild_error': repr(exc)[:300]}
    return compare_shapes(got, load_step(step_path(case_raw['step_model'])), tol['rel_tol'], tol['abs_len'], tol['hausdorff'],
                          tol['freeform_area_tol'])


def replica_cases(case_dir=None) -> dict:
    import yaml
    folder = Path(case_dir) if case_dir else ROOT / 'cases'
    out = {}
    for p in sorted(folder.glob('replica_*.yaml')):
        raw = yaml.safe_load(p.read_text(encoding='utf-8'))
        if isinstance(raw, dict) and raw.get('steps'):
            out[raw['id']] = raw
    return out
