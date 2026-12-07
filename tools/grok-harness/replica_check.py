"""Replica cases (cases/replica_*.yaml): rebuild a public STEP part from plain-English timeline prompts, then check
that the result is an exact replica of the STEP.

A case lists `steps` (one feature per prompt, sent as a user would type them, each in a fresh chat on the same
document, starting from fixtures/replica_starter.py) and a `step_model` under fixtures/replica/ (CC-BY 3.0 parts from
FreeCAD-library, see fixtures/replica/LICENSES.md). fixtures/replica/refs/<model>.py is a source that passed, so the
check itself is tested offline (test_replica.py).

Exact replica = volume and area within rel_tol, bounds within abs_len, the same face types and counts, the same
solid count, symmetric-difference volume <= rel_tol * volume, and a sampled two-way Hausdorff distance <= hausdorff.
Same placement and orientation are required. OCCT booleans can return 0 for identical shapes with coincident faces;
when cut + common volumes don't add up, the symmetric difference is taken from the Hausdorff distance.

Multi-solid parts (an assembly-like STEP with several bodies, e.g. a bearing with its housing): each built solid is
paired with one reference solid (closest bounding box, then volume), every pair must pass the single-solid check, and the
whole-part totals (volume, area, bounds, face types, solid count) must match too. Pair results are under 'pairs'.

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


def props(s) -> dict:
    bb = s.BoundingBox()
    return {'volume': s.Volume(), 'area': s.Area(), 'bounds': [round(v, 4) for v in (bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax)],
            'faces': dict(sorted(Counter(f.geomType() for f in s.Faces()).items())), 'solids': len(s.Solids()),
            'freeform_area': sum(f.Area() for f in s.Faces() if f.geomType() not in ANALYTIC)}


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
        d1, d2, common = got.cut(ref).Volume(), ref.cut(got).Volume(), got.intersect(ref).Volume()
    except Exception as exc:
        d1 = d2 = common = float('nan')
        out['bool_error'] = repr(exc)[:200]
    tol_v = rel_tol * b['volume']
    out['bool_consistent'] = abs(d1 + common - a['volume']) <= tol_v and abs(d2 + common - b['volume']) <= tol_v
    out['hausdorff'] = hausdorff(got, ref)
    if not out['bool_consistent']:
        d1 = d2 = 0.0 if out['hausdorff'] <= max_hausdorff / 10 else float('inf')
        out['symdiff_from'] = 'hausdorff'
    out['symdiff'] = d1 + d2
    out['symdiff_pct'] = 100 * out['symdiff'] / b['volume'] if b['volume'] else None
    out['checks'] = {
        'volume': abs(a['volume'] - b['volume']) <= tol_v,
        'area': abs(a['area'] - b['area']) <= rel_tol * b['area'],
        'bounds': all(abs(x - y) <= abs_len for x, y in zip(a['bounds'], b['bounds'])),
        **_face_checks(a, b, freeform_area_tol),
        'solids': a['solids'] == b['solids'],
        'symdiff': out['symdiff'] == out['symdiff'] and out['symdiff'] <= tol_v,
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
    out['symdiff'] = sum(p['symdiff'] for p in out['pairs']) if len(gs) == len(rs) else float('inf')
    out['symdiff_pct'] = 100 * out['symdiff'] / b['volume'] if b['volume'] else None
    out['hausdorff'] = max((p['hausdorff'] for p in out['pairs']), default=float('inf'))
    out['checks'] = {
        'volume': abs(a['volume'] - b['volume']) <= tol_v,
        'area': abs(a['area'] - b['area']) <= rel_tol * b['area'],
        'bounds': all(abs(x - y) <= abs_len for x, y in zip(a['bounds'], b['bounds'])),
        **_face_checks(a, b, freeform_area_tol),
        'solids': len(gs) == len(rs),
        'pairs': len(out['pairs']) == len(rs) and all(p['replica'] for p in out['pairs']),
        'symdiff': out['symdiff'] == out['symdiff'] and out['symdiff'] <= tol_v,
        'hausdorff': out['hausdorff'] <= max_hausdorff,
    }
    out['replica'] = all(out['checks'].values())
    return out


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
