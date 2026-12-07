"""Random STEP edit sequences: import a public STEP part, send plain-English edit prompts one at a time,
and check after each prompt that the requested change happened and nothing unrelated moved.

The STEP files are third-party, so they are NOT stored in this repository. A case file
(`cases/step_*.yaml`, tag `step-edit`) names its model by corpus path and sha256, and the file is
loaded at run time from the corpus folder:

    CADSI_STEP_CORPUS=/path/to/cadsi-step-edit-corpus   (default: /workspace/cadsi-step-edit-corpus)

When the corpus (or the named file) is missing, step-edit cases are skipped rather than failed.

Every check compares the part *before* a prompt with the part *after* it, so a live run is scored
step by step even when an earlier step went wrong. Check kinds are listed in `CHECK_KINDS`.
Geometry is read from an exact CadQuery shape (`features()`), the same way offline and live.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import time
from pathlib import Path

DEFAULT_CORPUS = Path('/workspace/cadsi-step-edit-corpus')
AXES = {'X': (1.0, 0.0, 0.0), 'Y': (0.0, 1.0, 0.0), 'Z': (0.0, 0.0, 1.0)}


class CorpusMissing(RuntimeError):
    pass


def corpus_root() -> Path:
    return Path(os.environ.get('CADSI_STEP_CORPUS') or DEFAULT_CORPUS)


def is_step_edit(case) -> bool:
    tags = case.get('tags') if isinstance(case, dict) else getattr(case, 'tags', None)
    return 'step-edit' in (tags or [])


def model_file(model: dict) -> Path:
    path = corpus_root() / str(model.get('path') or '')
    if not model.get('path') or not path.is_file():
        raise CorpusMissing(f'STEP model not found: {path}')
    if model.get('sha256') and hashlib.sha256(path.read_bytes()).hexdigest() != model['sha256']:
        raise CorpusMissing(f'STEP model changed on disk: {path}')
    return path


# --- vector helpers ---------------------------------------------------------------------------------
def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _mul(a, k):
    return (a[0] * k, a[1] * k, a[2] * k)


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _norm(a):
    return math.sqrt(_dot(a, a))


def _unit(a):
    n = _norm(a) or 1.0
    return (a[0] / n, a[1] / n, a[2] / n)


def _canon(d):
    """Direction with a fixed sign (first clearly non-zero component positive)."""
    for c in d:
        if abs(c) > 1e-6:
            return d if c > 0 else _mul(d, -1)
    return d


def line_distance(p, origin, direction):
    v = _sub(p, origin)
    t = _dot(v, direction)
    return _norm(_sub(v, _mul(direction, t)))


def axis_name(d):
    d = _canon(d)
    for k, v in AXES.items():
        if abs(_dot(d, v)) > 0.999:
            return k
    return None


# --- geometry summary --------------------------------------------------------------------------------
def features(shape) -> dict:
    """Exact geometry summary of a CadQuery shape: holes, bosses, rounds, planes, bbox, volume."""
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.GeomAbs import GeomAbs_Cylinder, GeomAbs_Cone
    bb = shape.BoundingBox()
    types: dict[str, int] = {}
    cyls, planes, cones = [], [], []
    for f in shape.Faces():
        t = f.geomType()
        types[t] = types.get(t, 0) + 1
        if t == 'PLANE':
            n = f.normalAt().toTuple()
            planes.append({'normal': [round(x, 6) for x in n], 'center': list(f.Center().toTuple()), 'area': f.Area()})
            continue
        ad = BRepAdaptor_Surface(f.wrapped)
        if ad.GetType() == GeomAbs_Cone:
            ax = ad.Cone().Axis()
            cones.append({'axis': list(_canon(_unit((ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z())))),
                          'origin': [ax.Location().X(), ax.Location().Y(), ax.Location().Z()], 'area': f.Area()})
            continue
        if ad.GetType() != GeomAbs_Cylinder:
            continue
        cyl = ad.Cylinder()
        ax = cyl.Axis()
        d = _unit((ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()))
        o = (ax.Location().X(), ax.Location().Y(), ax.Location().Z())
        r = cyl.Radius()
        u0, u1 = ad.FirstUParameter(), ad.LastUParameter()
        v0, v1 = ad.FirstVParameter(), ad.LastVParameter()
        um, vm = (u0 + u1) / 2, (v0 + v1) / 2
        p = ad.Value(um, vm)
        p = (p.X(), p.Y(), p.Z())
        import cadquery as cq
        n = f.normalAt(cq.Vector(*p)).toTuple()
        radial = _sub(_sub(p, o), _mul(d, _dot(_sub(p, o), d)))
        concave = _dot(n, radial) < 0
        cd = _canon(d)
        # axial coordinates measured along the canonical direction from the world origin
        ts = [_dot(v.toTuple(), cd) for v in f.Vertices()]
        if not ts:
            sgn = 1.0 if cd == d else -1.0
            ts = [_dot(o, cd) + sgn * v0, _dot(o, cd) + sgn * v1]
        # point on the axis nearest the world origin (stable line key)
        base = _sub(o, _mul(cd, _dot(o, cd)))
        cyls.append({'r': r, 'axis': cd, 'base': base, 'span': abs(u1 - u0), 'concave': concave,
                     't0': min(ts), 't1': max(ts), 'area': f.Area()})
    groups = []
    for c in cyls:
        for g in groups:
            if g['concave'] == c['concave'] and abs(g['r'] - c['r']) < 1e-3 and abs(_dot(g['axis'], c['axis'])) > 0.9999 \
                    and line_distance(c['base'], g['base'], g['axis']) < 1e-3:
                g['span'] += c['span']
                g['t0'] = min(g['t0'], c['t0'])
                g['t1'] = max(g['t1'], c['t1'])
                g['n'] += 1
                break
        else:
            groups.append({**c, 'n': 1})
    holes, bosses, rounds = [], [], []
    for g in groups:
        full = g['span'] > 2 * math.pi * 0.83
        mid = _add(g['base'], _mul(g['axis'], (g['t0'] + g['t1']) / 2))
        rec = {'d': round(2 * g['r'], 4), 'axis': [round(x, 6) for x in g['axis']], 'center': [round(x, 4) for x in mid],
               'length': round(g['t1'] - g['t0'], 4)}
        if g['t1'] - g['t0'] < 0.25:
            continue  # a sliver ring left by a boolean, not a feature
        if full and g['concave']:
            holes.append(rec)
        elif full:
            bosses.append(rec)
        elif not g['concave']:
            rounds.append({**rec, 'span': round(g['span'], 3)})
    return {'vol': shape.Volume(), 'area': shape.Area(), 'solids': len(shape.Solids()),
            'bounds': [bb.xmin, bb.xmax, bb.ymin, bb.ymax, bb.zmin, bb.zmax], 'types': types, 'nfaces': len(shape.Faces()),
            'holes': holes, 'bosses': bosses, 'rounds': rounds, 'planes': planes, 'cones': cones}


def _dims(b):
    return [b[1] - b[0], b[3] - b[2], b[5] - b[4]]


def find_hole(feats, center, axis, d=None, pos_tol=0.3, d_tol=0.06, key='holes'):
    axis = _canon(tuple(axis))
    for h in feats[key]:
        if abs(_dot(tuple(h['axis']), axis)) < 0.999:
            continue
        if line_distance(tuple(center), tuple(h['center']), tuple(h['axis'])) > pos_tol:
            continue
        if d is not None and abs(h['d'] - d) > d_tol:
            continue
        return h
    return None


# --- checks ---------------------------------------------------------------------------------------------
CHECK_KINDS = {
    'one_solid': 'the part is still one solid',
    'bbox_same': 'overall bounding box unchanged (tol mm)',
    'bbox_delta': 'bounding box size along `axis` changed by `delta` (tol); other two sizes unchanged',
    'bbox_side_kept': 'the bounding-box `side` (min|max) along `axis` did not move (tol)',
    'volume_delta': 'after.vol - before.vol within [min, max] mm^3',
    'volume_ratio': 'after.vol / before.vol within [min, max]',
    'hole_at': 'a full round hole of diameter `d` (d_tol) on the line through `center` along `axis` (pos_tol)',
    'hole_count_delta': 'number of round holes changed by `delta`',
    'holes_kept': 'every earlier hole is still there (same line, same diameter) except those on `except` lines',
    'holes_shifted_ok': 'every earlier hole is still there, unmoved or moved by +-`delta` along `axis` (stretch)',
    'boss_at': 'a full round boss (outside cylinder) of diameter `d` on the line through `center` along `axis`',
    'round_gain': 'at least `min` more convex partial cylinders (fillets) of radius `r` (r_tol)',
    'plane_gain': 'at least `min` more planar faces',
    'cone_gain': 'at least `min` more conical faces',
    'chamfer_planes': 'at least `min` new planar faces whose normal is tilted (not along X, Y or Z)',
    'plane_at': 'a planar face with normal `normal` through `point` (tol) with area near `area` (rel_tol)',
}


def _bbox_same(b, a, tol):
    return all(abs(x - y) <= tol for x, y in zip(b['bounds'], a['bounds']))


def _holes_kept(b, a, excepts=(), tol=0.3):
    for h in b['holes']:
        if any(abs(_dot(tuple(h['axis']), _canon(tuple(e['axis'])))) > 0.999 and
               line_distance(tuple(e['center']), tuple(h['center']), tuple(h['axis'])) < max(tol, 0.5) for e in excepts):
            continue
        if not find_hole(a, h['center'], h['axis'], h['d'], pos_tol=tol):
            return False
    return True


def evaluate_check(c: dict, b: dict, a: dict) -> bool:
    k = c['kind']
    try:
        if k == 'one_solid':
            return a['solids'] == 1 and a['vol'] > 1
        if k == 'bbox_same':
            return _bbox_same(b, a, float(c.get('tol', 0.05)))
        if k == 'bbox_delta':
            i = 'XYZ'.index(c['axis'])
            db, da = _dims(b['bounds']), _dims(a['bounds'])
            tol = float(c.get('tol', 0.1))
            return abs(da[i] - db[i] - c['delta']) <= tol and all(abs(da[j] - db[j]) <= tol for j in range(3) if j != i)
        if k == 'bbox_side_kept':
            i = 'XYZ'.index(c['axis']) * 2 + (0 if c['side'] == 'min' else 1)
            return abs(a['bounds'][i] - b['bounds'][i]) <= float(c.get('tol', 0.05))
        if k == 'volume_delta':
            dv = a['vol'] - b['vol']
            return c['min'] <= dv <= c['max']
        if k == 'volume_ratio':
            return c['min'] <= a['vol'] / b['vol'] <= c['max']
        if k == 'hole_at':
            return find_hole(a, c['center'], c['axis'], c['d'], float(c.get('pos_tol', 0.3)), float(c.get('d_tol', 0.06))) is not None
        if k == 'boss_at':
            return find_hole(a, c['center'], c['axis'], c['d'], float(c.get('pos_tol', 0.3)), float(c.get('d_tol', 0.06)), key='bosses') is not None
        if k == 'hole_count_delta':
            return len(a['holes']) - len(b['holes']) == int(c['delta'])
        if k == 'holes_kept':
            return _holes_kept(b, a, c.get('except') or [], float(c.get('tol', 0.3)))
        if k == 'holes_shifted_ok':
            d = AXES[c['axis']]
            for h in b['holes']:
                if not any(find_hole(a, _add(tuple(h['center']), _mul(d, s)), h['axis'], h['d']) for s in (0.0, c['delta'], -c['delta'])):
                    return False
            return len(a['holes']) == len(b['holes'])
        if k == 'round_gain':
            r, tol = float(c['r']), float(c.get('r_tol', 0.05))
            cnt = lambda f: sum(1 for x in f['rounds'] if abs(x['d'] / 2 - r) <= tol)
            return cnt(a) - cnt(b) >= int(c.get('min', 1))
        if k == 'plane_gain':
            return a['types'].get('PLANE', 0) - b['types'].get('PLANE', 0) >= int(c.get('min', 1))
        if k == 'cone_gain':
            return a['types'].get('CONE', 0) - b['types'].get('CONE', 0) >= int(c.get('min', 1))
        if k == 'chamfer_planes':
            tilted = lambda f: sum(1 for p in f['planes'] if axis_name(tuple(p['normal'])) is None)
            return tilted(a) - tilted(b) >= int(c.get('min', 1))
        if k == 'plane_at':
            n = tuple(c['normal'])
            for p in a['planes']:
                if _dot(tuple(p['normal']), n) < 0.999:
                    continue
                if abs(_dot(_sub(tuple(p['center']), tuple(c['point'])), n)) > float(c.get('tol', 0.1)):
                    continue
                if c.get('area') and abs(p['area'] - c['area']) > float(c.get('rel_tol', 0.1)) * c['area']:
                    continue
                return True
            return False
    except (KeyError, TypeError, ValueError, ZeroDivisionError, IndexError):
        return False
    return False


def evaluate(checks: list[dict], before: dict, after: dict) -> dict[str, bool]:
    return {c['id']: bool(evaluate_check(c, before, after)) for c in checks}


# --- CAD SI import path ------------------------------------------------------------------------------------
def _wait(record, seconds=300):
    end = time.time() + seconds
    while record['status'] == 'validating' and time.time() < end:
        time.sleep(0.1)
    return record


def import_into(server, step_path: Path, name='Imported part'):
    """Upload a STEP file through CAD SI's import route logic and build the document that references it.
    Returns (record, document) where record is the import report (solids, faces, bounds, volume)."""
    data = Path(step_path).read_bytes()
    record = _wait(server.register_import(Path(step_path).name, data))
    if record['status'] != 'ready':
        raise RuntimeError(f"import failed: {record.get('error')}")
    doc = {'name': name, 'kind': 'part', 'code': record['part_code'], 'files': {}, 'links': {}}
    server.project.build(doc, server.project.read()['revision'], 'import STEP')
    return record, doc


def shape_from_code(code: str, imports_dir, imports_map: dict | None = None):
    """Run a document's code in-process (as the kernel does) and return its result as one cq.Shape."""
    import cadquery as cq
    from steve import imports
    imports.register(imports_map or {}, imports_dir)
    scope: dict = {'__name__': 'document'}
    exec(compile(code, 'document', 'exec'), scope)
    result = scope.get('result')
    if isinstance(result, cq.Assembly):
        result = result.toCompound()
    if isinstance(result, cq.Workplane):
        vals = [v for v in result.vals() if isinstance(v, cq.Shape)]
        result = vals[0] if len(vals) == 1 else cq.Compound.makeCompound(vals)
    if not isinstance(result, cq.Shape):
        raise ValueError('document has no shape result')
    solids = result.Solids()
    return solids[0] if len(solids) == 1 else result


def server_shape(server):
    """The current document of a LocalCadServer as an exact shape."""
    doc = server.project.read()['document'] or {}
    imports_dir = (server.folder / 'imports').resolve()
    imap = {k: v['sha256'] for k, v in server.state.get('imports', {}).items() if v.get('status') == 'ready'}
    return shape_from_code(doc.get('code') or '', imports_dir, imap)


def step_cases(case_dir=None) -> dict:
    """{case id: raw yaml dict} for every step-edit case file."""
    import yaml
    folder = Path(case_dir) if case_dir else Path(__file__).resolve().parent / 'cases'
    out = {}
    # Top-level YAML only: cases/archived-failed/ is not loaded.
    for path in sorted(folder.glob('step_*.yaml')):
        raw = yaml.safe_load(path.read_text(encoding='utf-8'))
        if isinstance(raw, dict) and is_step_edit(raw):
            out[raw['id']] = raw
    return out


def dumps(feats: dict) -> str:
    return json.dumps(feats, default=lambda o: list(o) if isinstance(o, tuple) else str(o))
