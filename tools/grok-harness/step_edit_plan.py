"""Seeded random edit planner for imported STEP parts (offline; no model calls).

Given an exact shape, `plan_sequence()` picks 4-6 edits that are valid for that part, phrases each as a
plain-English request that names features the way a person looking at the model would (never topology ids),
applies the edit itself with CadQuery to get the correct result, and writes before/after checks
(see step_edit.CHECK_KINDS). Each step is kept only if its checks pass on the correct result and fail on
a no-op and on an obviously wrong edit.
"""
from __future__ import annotations

import math
import random

import cadquery as cq

import step_edit as se

WORDS = {1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve'}
FACE_WORD = {('Z', 1): 'top', ('Z', -1): 'bottom', ('X', 1): 'right-hand', ('X', -1): 'left-hand', ('Y', 1): 'back', ('Y', -1): 'front'}
EDIT_TYPES = ('resize_holes', 'add_hole', 'fillet_corners', 'chamfer_corners', 'fillet_face_edges', 'chamfer_hole',
              'pocket', 'boss', 'mirror', 'pattern_hole', 'stretch', 'shell')


def fmt(x):
    x = round(float(x), 2)
    if abs(x) < 0.005:
        x = 0.0
    s = f'{x:.2f}'.rstrip('0').rstrip('.')
    return s


def count_word(n):
    return WORDS.get(n, str(n))


def signed(axis, sign):
    return ('+' if sign > 0 else '-') + axis


def _vec(t):
    return cq.Vector(*t)


def solid_of(shape):
    if shape is None:
        return None
    try:
        shape = shape.clean()
    except Exception:
        pass
    sols = shape.Solids()
    if len(sols) != 1:
        return None
    s = sols[0]
    return s if s.isValid() else None


# --- face helpers ------------------------------------------------------------------------------------
def axis_planes(shape, feats):
    """Planar faces whose normal is along X, Y or Z: [(face, axis, sign, offset, area, at_extreme)]."""
    b = feats['bounds']
    out = []
    for f in shape.Faces():
        if f.geomType() != 'PLANE':
            continue
        n = f.normalAt().toTuple()
        ax = se.axis_name(n)
        if not ax:
            continue
        i = 'XYZ'.index(ax)
        sign = 1 if n[i] > 0 else -1
        off = f.Center().toTuple()[i]
        ext = abs(off - (b[2 * i + 1] if sign > 0 else b[2 * i])) < 1e-3
        out.append((f, ax, sign, off, f.Area(), ext))
    return out


def face_phrase(ax, sign, off, ext, rng):
    if ext:
        w = FACE_WORD[(ax, sign)]
        return rng.choice([f'the {w} face ({signed(ax, sign)})', f'the {w} face (the one facing {signed(ax, sign)})',
                           f'the {signed(ax, sign)} {w} face'])
    return f'the flat face facing {signed(ax, sign)} at {ax} = {fmt(off)}'


def in_face(face, p, tol=1e-4):
    from OCP.BRepClass import BRepClass_FaceClassifier
    from OCP.gp import gp_Pnt
    from OCP.TopAbs import TopAbs_IN
    c = BRepClass_FaceClassifier(face.wrapped, gp_Pnt(*p), tol)
    return c.State() == TopAbs_IN


def other_axes(ax):
    return [a for a in 'XYZ' if a != ax]


def circle_fits(face, ax, center, radius, n=20):
    u, v = other_axes(ax)
    iu, iv = 'XYZ'.index(u), 'XYZ'.index(v)
    if not in_face(face, center):
        return False
    for k in range(n):
        a = 2 * math.pi * k / n
        p = list(center)
        p[iu] += radius * math.cos(a)
        p[iv] += radius * math.sin(a)
        if not in_face(face, tuple(p)):
            return False
    return True


def rect_fits(face, ax, center, w_u, w_v, margin=1.0, n=6):
    u, v = other_axes(ax)
    iu, iv = 'XYZ'.index(u), 'XYZ'.index(v)
    hu, hv = w_u / 2 + margin, w_v / 2 + margin
    for i in range(n + 1):
        for j in range(n + 1):
            p = list(center)
            p[iu] += -hu + 2 * hu * i / n
            p[iv] += -hv + 2 * hv * j / n
            if not in_face(face, tuple(p)):
                return False
    return True


def face_grid(face, ax, step):
    bb = face.BoundingBox()
    lo = {'X': bb.xmin, 'Y': bb.ymin, 'Z': bb.zmin}
    hi = {'X': bb.xmax, 'Y': bb.ymax, 'Z': bb.zmax}
    u, v = other_axes(ax)
    i = 'XYZ'.index(ax)
    off = face.Center().toTuple()[i]
    pts = []
    uu = math.ceil(lo[u] / step) * step
    while uu <= hi[u]:
        vv = math.ceil(lo[v] / step) * step
        while vv <= hi[v]:
            p = [0.0, 0.0, 0.0]
            p[i] = off
            p['XYZ'.index(u)] = uu
            p['XYZ'.index(v)] = vv
            pts.append(tuple(p))
            vv += step
        uu += step
    return pts


def cyl(center, axis_vec, r, length):
    """Cylinder of radius r along axis_vec, centred on `center`."""
    d = se._unit(axis_vec)
    base = se._sub(center, se._mul(d, length / 2))
    return cq.Solid.makeCylinder(r, length, _vec(base), _vec(d))


def cyl_from(start, axis_vec, r, length):
    return cq.Solid.makeCylinder(r, length, _vec(start), _vec(se._unit(axis_vec)))


def hole_desc(feats, target_holes, rng):
    """Name one hole or a same-size group the way a person would."""
    holes = feats['holes']
    d = target_holes[0]['d']
    same = [h for h in holes if abs(h['d'] - d) < 0.02 and abs(se._dot(tuple(h['axis']), tuple(target_holes[0]['axis']))) > 0.999]
    sizes = sorted({round(h['d'], 2) for h in holes})
    ds = fmt(d)
    if len(target_holes) == len(same) and len(same) > 1:
        return rng.choice([f'the {count_word(len(same))} {ds} mm holes', f'all {count_word(len(same))} of the {ds} mm holes',
                           f'the {ds} mm holes (there are {count_word(len(same))})']), True
    if len(same) == 1 and len(target_holes) == 1:
        if round(d, 2) == sizes[-1] and len(sizes) > 1:
            return rng.choice([f'the large {ds} mm bore', f'the biggest hole (the {ds} mm one)', f'the {ds} mm bore']), True
        if round(d, 2) == sizes[0] and len(sizes) > 1:
            return rng.choice([f'the small {ds} mm hole', f'the smallest hole ({ds} mm)']), True
        return f'the {ds} mm hole', True
    h = target_holes[0]
    ax = se.axis_name(tuple(h['axis'])) or 'Z'
    u, v = other_axes(ax)
    cu, cv = h['center']['XYZ'.index(u)], h['center']['XYZ'.index(v)]
    return rng.choice([f'the {ds} mm hole at {u} = {fmt(cu)}, {v} = {fmt(cv)}',
                       f'the {ds} mm hole located at {u} {fmt(cu)} / {v} {fmt(cv)}']), True


def vol_band(expected, rel=0.25, floor=0.5):
    lo, hi = expected * (1 - rel), expected * (1 + rel)
    lo, hi = min(lo, hi), max(lo, hi)
    return {'min': round(lo - floor, 3), 'max': round(hi + floor, 3)}


def base_checks(prefix, keep_bbox=True, keep_holes=True, excepts=None):
    cs = [{'id': f'{prefix}_one_solid', 'kind': 'one_solid'}]
    if keep_bbox:
        cs.append({'id': f'{prefix}_bbox_same', 'kind': 'bbox_same', 'tol': 0.05})
    if keep_holes:
        cs.append({'id': f'{prefix}_holes_kept', 'kind': 'holes_kept', 'except': excepts or []})
    return cs


# --- edit generators: each returns dict(type, prompt, params, result, wrong, checks) or None ---------------
def gen_resize_holes(shape, F, rng, p):
    groups = {}
    for h in F['holes']:
        if h['d'] < 2 or h['length'] < 1:
            continue
        groups.setdefault((round(h['d'], 2), tuple(h['axis'])), []).append(h)
    if not groups:
        return None
    key = rng.choice(sorted(groups))
    hs = groups[key]
    if len(hs) > 1 and rng.random() < 0.3:
        hs = [rng.choice(hs)]
    d0 = key[0]
    nd = round(d0 + rng.choice([0.5, 1.0, 1.5, 2.0]), 1)
    if nd > d0 * 1.6:
        nd = round(d0 * 1.25, 1)

    def apply(new_d):
        s = shape
        for h in hs:
            s = s.cut(cyl(tuple(h['center']), tuple(h['axis']), new_d / 2, h['length']))
        return solid_of(s)
    res, wrong = apply(nd), apply(nd + 1.0)
    if res is None or wrong is None:
        return None
    desc, _ = hole_desc(F, hs, rng)
    verb = rng.choice(['Open up', 'Enlarge', 'Make', 'Drill out'])
    first = f'Make {desc} {fmt(nd)} mm in diameter.' if verb == 'Make' else f'{verb} {desc} to {fmt(nd)} mm diameter.'
    prompt = rng.choice([first,
                         f'{desc[0].upper() + desc[1:]} should be {fmt(nd)} mm instead of {fmt(d0)} mm. Change just that.',
                         f'Change {desc} from {fmt(d0)} to {fmt(nd)} mm diameter, same depth and position.'])
    exp = res.Volume() - shape.Volume()
    checks = base_checks(p, excepts=[{'center': h['center'], 'axis': h['axis']} for h in hs])
    for k, h in enumerate(hs):
        checks.append({'id': f'{p}_hole{k + 1}_d', 'kind': 'hole_at', 'center': h['center'], 'axis': h['axis'], 'd': nd, 'd_tol': 0.06})
    checks += [{'id': f'{p}_hole_count', 'kind': 'hole_count_delta', 'delta': 0},
               {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.3)}]
    return {'type': 'resize_holes', 'prompt': prompt, 'params': {'from_d': d0, 'to_d': nd, 'count': len(hs)},
            'result': res, 'wrong': wrong, 'checks': checks}


def pick_face(shape, F, rng, extreme=None, min_frac=0.15):
    planes = axis_planes(shape, F)
    if extreme is not None:
        planes = [x for x in planes if x[5] == extreme]
    if not planes:
        return None
    big = max(x[4] for x in planes)
    planes = [x for x in planes if x[4] >= min_frac * big]
    return rng.choice(planes) if planes else None


def gen_add_hole(shape, F, rng, p):
    for _ in range(6):
        pf = pick_face(shape, F, rng)
        if not pf:
            return None
        face, ax, sign, off, area, ext = pf
        bb = face.BoundingBox()
        span = min(x for x in (bb.xlen, bb.ylen, bb.zlen) if x > 1e-6) if True else 0
        ds = [d for d in (3, 4, 5, 6, 8, 10, 12, 16, 20) if d <= 0.35 * span]
        if not ds:
            continue
        d = rng.choice(ds[-4:])
        step = 1.0 if span < 60 else 5.0
        pts = [q for q in face_grid(face, ax, step) if circle_fits(face, ax, q, d / 2 + 1.5)]
        if not pts:
            continue
        u, v = other_axes(ax)
        iu, iv = 'XYZ'.index(u), 'XYZ'.index(v)
        style = rng.choice(['abs', 'edge', 'hole'])
        lo = {'X': bb.xmin, 'Y': bb.ymin, 'Z': bb.zmin}
        hi = {'X': bb.xmax, 'Y': bb.ymax, 'Z': bb.zmax}
        corner = None
        if style == 'edge':
            su, sv = rng.choice([-1, 1]), rng.choice([-1, 1])
            epts = []
            for a in range(1, int(hi[u] - lo[u]) + 1, max(1, int(step))):
                for c in range(1, int(hi[v] - lo[v]) + 1, max(1, int(step))):
                    qq = [0.0, 0.0, 0.0]
                    qq['XYZ'.index(ax)] = off
                    qq[iu] = lo[u] + a if su < 0 else hi[u] - a
                    qq[iv] = lo[v] + c if sv < 0 else hi[v] - c
                    epts.append(tuple(qq))
            epts = [x for x in epts if circle_fits(face, ax, x, d / 2 + 1.5)]
            if epts:
                pts, corner = epts, (su, sv)
            else:
                style = 'abs'
        q = rng.choice(pts)
        n = se.AXES[ax]
        nv = se._mul(n, sign)
        L = 2 * max(se._dims(F['bounds'])) + 10
        tool = cyl_from(se._add(q, se._mul(nv, 0.5)), se._mul(nv, -1), d / 2, L)
        res = solid_of(shape.cut(tool))
        if res is None:
            continue
        qw = list(q)
        qw['XYZ'.index(u)] += 4.0
        wrong = solid_of(shape.cut(cyl_from(se._add(tuple(qw), se._mul(nv, 0.5)), se._mul(nv, -1), d / 2, L)))
        if wrong is None:
            continue
        fp = face_phrase(ax, sign, off, ext, rng)
        loc = None
        if style == 'hole':
            ref = [h for h in F['holes'] if se.axis_name(tuple(h['axis'])) == ax]
            if ref:
                h = min(ref, key=lambda h: (h['center'][iu] - q[iu]) ** 2 + (h['center'][iv] - q[iv]) ** 2)
                du, dv = q[iu] - h['center'][iu], q[iv] - h['center'][iv]
                if abs(du) > 0.01 or abs(dv) > 0.01:
                    desc, _ = hole_desc(F, [h], rng)
                    parts = []
                    if abs(du) > 0.01:
                        parts.append(f'{fmt(abs(du))} mm toward {signed(u, 1 if du > 0 else -1)}')
                    if abs(dv) > 0.01:
                        parts.append(f'{fmt(abs(dv))} mm toward {signed(v, 1 if dv > 0 else -1)}')
                    loc = ' and '.join(parts) + f' from the center of {desc}'
            style = 'abs' if loc is None else style
        if style == 'edge':
            def edge_part(a, val, sg):
                dist = val - lo[a] if sg < 0 else hi[a] - val
                return f'{fmt(dist)} mm in from the {signed(a, sg)} edge'
            loc = f'{edge_part(u, q[iu], corner[0])} and {edge_part(v, q[iv], corner[1])} of that face'
        if style == 'abs':
            loc = f'at {u} = {fmt(q[iu])}, {v} = {fmt(q[iv])}'
        prompt = rng.choice([f'Drill a {fmt(d)} mm hole straight through the part from {fp}, {loc}.',
                             f'Add a {fmt(d)} mm through hole on {fp}, {loc}.',
                             f'I need a {fmt(d)} mm diameter hole going all the way through, starting on {fp}, {loc}.'])
        exp = res.Volume() - shape.Volume()
        checks = base_checks(p) + [
            {'id': f'{p}_new_hole', 'kind': 'hole_at', 'center': [round(x, 4) for x in q], 'axis': list(se._canon(n)), 'd': d, 'pos_tol': 0.5, 'd_tol': 0.1},
            {'id': f'{p}_hole_count', 'kind': 'hole_count_delta', 'delta': len(se.features(res)['holes']) - len(F['holes'])},
            {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.2)}]
        return {'type': 'add_hole', 'prompt': prompt, 'params': {'d': d, 'face': signed(ax, sign), 'at': [round(x, 3) for x in q], 'style': style},
                'result': res, 'wrong': wrong, 'checks': checks}
    return None


def corner_edges(shape, F):
    b = F['bounds']
    out = {}
    for e in shape.Edges():
        if e.geomType() != 'LINE':
            continue
        d = se._unit(se._sub(e.endPoint().toTuple(), e.startPoint().toTuple()))
        ax = se.axis_name(d)
        if not ax:
            continue
        i = 'XYZ'.index(ax)
        if e.Length() < 0.5 * (b[2 * i + 1] - b[2 * i]):
            continue
        c = e.Center().toTuple()
        ok = True
        for a in other_axes(ax):
            j = 'XYZ'.index(a)
            if not (abs(c[j] - b[2 * j]) < 1e-3 or abs(c[j] - b[2 * j + 1]) < 1e-3):
                ok = False
        if ok:
            out.setdefault(ax, []).append(e)
    return {k: v for k, v in out.items() if len(v) >= 2}


def gen_corners(shape, F, rng, p, chamfer):
    groups = corner_edges(shape, F)
    if not groups:
        return None
    ax = rng.choice(sorted(groups))
    edges = groups[ax]
    dims = se._dims(F['bounds'])
    perp = min(dims['XYZ'.index(a)] for a in other_axes(ax))
    sizes = [r for r in (0.5, 1.0, 1.5, 2.0, 3.0, 5.0, 8.0) if r <= 0.2 * perp]
    rng.shuffle(sizes)
    for r in sizes:
        try:
            res = solid_of(shape.chamfer(r, None, edges) if chamfer else shape.fillet(r, edges))
            wrong = solid_of(shape.chamfer(2 * r, None, edges) if chamfer else shape.fillet(2 * r, edges)) if 2 * r <= 0.45 * perp else None
            if wrong is None:
                wrong = solid_of(shape.fillet(r, edges) if chamfer else shape.chamfer(r, None, edges))
        except Exception:
            continue
        if res is None or wrong is None:
            continue
        n = len(edges)
        what = rng.choice([f'the {count_word(n)} outside corner edges that run along {ax}',
                           f'the {count_word(n)} long corner edges parallel to {ax}',
                           f'the outer corners running in the {ax} direction ({count_word(n)} edges)'])
        if chamfer:
            prompt = rng.choice([f'Chamfer {what} by {fmt(r)} mm.', f'Put a {fmt(r)} mm x 45 degree chamfer on {what}.',
                                 f'Break {what} with a {fmt(r)} mm chamfer.'])
        else:
            prompt = rng.choice([f'Round {what} with a {fmt(r)} mm fillet.', f'Fillet {what}, radius {fmt(r)} mm.',
                                 f'Put a {fmt(r)} mm radius on {what}.'])
        exp = res.Volume() - shape.Volume()
        checks = base_checks(p) + [{'id': f'{p}_hole_count', 'kind': 'hole_count_delta', 'delta': 0},
                                   {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.3, floor=0.05)}]
        if chamfer:
            checks.append({'id': f'{p}_chamfer_faces', 'kind': 'chamfer_planes', 'min': n})
        else:
            checks.append({'id': f'{p}_fillets', 'kind': 'round_gain', 'r': r, 'min': n})
        return {'type': 'chamfer_corners' if chamfer else 'fillet_corners', 'prompt': prompt,
                'params': {'size': r, 'edges': n, 'axis': ax}, 'result': res, 'wrong': wrong, 'checks': checks}
    return None


def gen_fillet_face_edges(shape, F, rng, p):
    pf = pick_face(shape, F, rng, extreme=True, min_frac=0.3)
    if not pf:
        return None
    face, ax, sign, off, area, ext = pf
    edges = face.outerWire().Edges()
    lines = [e for e in edges if e.geomType() == 'LINE']
    if len(edges) > 16 or len(lines) < 3:
        return None
    bb = face.BoundingBox()
    span = min(x for x in (bb.xlen, bb.ylen, bb.zlen) if x > 1e-6)
    thick = se._dims(F['bounds'])['XYZ'.index(ax)]
    sizes = [r for r in (0.5, 1.0, 1.5, 2.0) if r <= 0.15 * min(span, thick)]
    rng.shuffle(sizes)
    for r in sizes:
        try:
            res = solid_of(shape.fillet(r, edges))
            wrong = None
            if 2 * r <= 0.3 * min(span, thick):
                try:
                    wrong = solid_of(shape.fillet(2 * r, edges))
                except Exception:
                    wrong = None
            if wrong is None:
                wrong = solid_of(shape.fillet(r, lines[:max(1, len(lines) // 2)]))
        except Exception:
            continue
        if res is None or wrong is None:
            continue
        fp = face_phrase(ax, sign, off, ext, rng)
        prompt = rng.choice([f'Round over all the outside edges of {fp} with a {fmt(r)} mm fillet.',
                             f'Fillet the outer edge loop around {fp}, {fmt(r)} mm radius.',
                             f'Soften the perimeter of {fp}: {fmt(r)} mm fillet on every outer edge.'])
        exp = res.Volume() - shape.Volume()
        checks = base_checks(p) + [{'id': f'{p}_fillets', 'kind': 'round_gain', 'r': r, 'min': len(lines)},
                                   {'id': f'{p}_hole_count', 'kind': 'hole_count_delta', 'delta': 0},
                                   {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.3, floor=0.05)}]
        return {'type': 'fillet_face_edges', 'prompt': prompt, 'params': {'r': r, 'face': signed(ax, sign), 'edges': len(edges)},
                'result': res, 'wrong': wrong, 'checks': checks}
    return None


def hole_end_edges(shape, h):
    """Circular edges at either end of a hole that border a planar face."""
    out = []
    r = h['d'] / 2
    ax = tuple(h['axis'])
    for f in shape.Faces():
        if f.geomType() != 'PLANE' or abs(abs(se._dot(f.normalAt().toTuple(), ax)) - 1) > 1e-6:
            continue
        for e in f.Edges():
            if e.geomType() == 'CIRCLE' and abs(e.radius() - r) < 1e-3 and se.line_distance(e.Center().toTuple(), tuple(h['center']), ax) < 1e-3:
                out.append((e, f))
    return out


def gen_chamfer_hole(shape, F, rng, p):
    cands = [h for h in F['holes'] if h['d'] >= 3]
    rng.shuffle(cands)
    for h in cands[:6]:
        ends = hole_end_edges(shape, h)
        if not ends:
            continue
        e, f = rng.choice(ends)
        n = f.normalAt().toTuple()
        ax = se.axis_name(n)
        if not ax:
            continue
        sign = 1 if n['XYZ'.index(ax)] > 0 else -1
        b = F['bounds']
        i = 'XYZ'.index(ax)
        off = f.Center().toTuple()[i]
        ext = abs(off - (b[2 * i + 1] if sign > 0 else b[2 * i])) < 1e-3
        for c in rng.sample([0.5, 1.0], 2):
            if c > 0.25 * h['d']:
                continue
            try:
                res = solid_of(shape.chamfer(c, None, [e]))
                wrong = solid_of(shape.chamfer(2 * c, None, [e]))
            except Exception:
                continue
            if res is None or wrong is None:
                continue
            desc, _ = hole_desc(F, [h], rng)
            fp = face_phrase(ax, sign, off, ext, rng)
            prompt = rng.choice([f'Add a {fmt(c)} mm chamfer to the edge of {desc} where it meets {fp}.',
                                 f'Countersink-style {fmt(c)} mm chamfer on {desc}, only on the {signed(ax, sign)} end.',
                                 f'Chamfer the rim of {desc} on {fp} by {fmt(c)} mm.'])
            exp = res.Volume() - shape.Volume()
            checks = base_checks(p) + [{'id': f'{p}_cone', 'kind': 'cone_gain', 'min': 1},
                                       {'id': f'{p}_hole_same', 'kind': 'hole_at', 'center': h['center'], 'axis': h['axis'], 'd': h['d']},
                                       {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.35, floor=0.02)}]
            return {'type': 'chamfer_hole', 'prompt': prompt, 'params': {'c': c, 'hole_d': h['d'], 'end': signed(ax, sign)},
                    'result': res, 'wrong': wrong, 'checks': checks}
    return None


def gen_pocket(shape, F, rng, p):
    for _ in range(6):
        pf = pick_face(shape, F, rng, min_frac=0.25)
        if not pf:
            return None
        face, ax, sign, off, area, ext = pf
        u, v = other_axes(ax)
        bb = face.BoundingBox()
        lens = {'X': bb.xlen, 'Y': bb.ylen, 'Z': bb.zlen}
        step = 1.0 if min(lens[u], lens[v]) < 60 else 5.0
        wu = max(step, round(lens[u] * rng.uniform(0.2, 0.45) / step) * step)
        wv = max(step, round(lens[v] * rng.uniform(0.2, 0.45) / step) * step)
        pts = [q for q in face_grid(face, ax, step) if rect_fits(face, ax, q, wu, wv, margin=1.0)]
        if not pts:
            continue
        q = rng.choice(pts)
        thick = se._dims(F['bounds'])['XYZ'.index(ax)]
        depth = max(0.5, round(min(thick * rng.uniform(0.15, 0.35), 0.4 * min(wu, wv)) * 2) / 2)
        nv = se._mul(se.AXES[ax], sign)

        def tool(dep):
            dims = {ax: dep + 0.5, u: wu, v: wv}
            c = se._sub(q, se._mul(nv, (dep - 0.5) / 2))
            return cq.Solid.makeBox(dims['X'], dims['Y'], dims['Z'], _vec((c[0] - dims['X'] / 2, c[1] - dims['Y'] / 2, c[2] - dims['Z'] / 2)))
        res, wrong = solid_of(shape.cut(tool(depth))), solid_of(shape.cut(tool(depth * 2)))
        if res is None or wrong is None:
            continue
        removed = shape.Volume() - res.Volume()
        if abs(removed - wu * wv * depth) > 0.01 * wu * wv * depth:
            continue  # not fully in material
        fp = face_phrase(ax, sign, off, ext, rng)
        iu, iv = 'XYZ'.index(u), 'XYZ'.index(v)
        prompt = rng.choice([f'Cut a {fmt(wu)} x {fmt(wv)} mm rectangular pocket ({fmt(wu)} along {u}, {fmt(wv)} along {v}), {fmt(depth)} mm deep, into {fp}, centered at {u} = {fmt(q[iu])}, {v} = {fmt(q[iv])}.',
                             f'Pocket {fp}: a rectangle {fmt(wu)} mm in {u} by {fmt(wv)} mm in {v}, {fmt(depth)} mm deep, centered on {u} {fmt(q[iu])}, {v} {fmt(q[iv])}. Square corners are fine.',
                             f'Recess a {fmt(depth)} mm deep rectangular pocket into {fp}. Make it {fmt(wu)} mm along {u} and {fmt(wv)} mm along {v}, with its center at {u} = {fmt(q[iu])}, {v} = {fmt(q[iv])}.'])
        floor_pt = se._sub(q, se._mul(nv, depth))
        checks = base_checks(p) + [
            {'id': f'{p}_floor', 'kind': 'plane_at', 'normal': list(nv), 'point': [round(x, 4) for x in floor_pt], 'area': wu * wv, 'rel_tol': 0.1, 'tol': 0.1},
            {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(-wu * wv * depth, 0.08)},
            {'id': f'{p}_hole_count', 'kind': 'hole_count_delta', 'delta': 0}]
        return {'type': 'pocket', 'prompt': prompt, 'params': {'w': wu, 'h': wv, 'depth': depth, 'face': signed(ax, sign), 'at': [round(x, 3) for x in q]},
                'result': res, 'wrong': wrong, 'checks': checks}
    return None


def gen_boss(shape, F, rng, p):
    for _ in range(6):
        pf = pick_face(shape, F, rng, extreme=True, min_frac=0.2)
        if not pf:
            return None
        face, ax, sign, off, area, ext = pf
        bb = face.BoundingBox()
        span = min(x for x in (bb.xlen, bb.ylen, bb.zlen) if x > 1e-6)
        ds = [d for d in (4, 5, 6, 8, 10, 12, 16, 20, 25, 30, 40, 50) if d <= 0.45 * span]
        if not ds:
            continue
        d = rng.choice(ds[-3:])
        step = 1.0 if span < 60 else 5.0
        pts = [q for q in face_grid(face, ax, step) if circle_fits(face, ax, q, d / 2 + 0.5)]
        if not pts:
            continue
        q = rng.choice(pts)
        h = max(1.0, round(min(d, max(se._dims(F['bounds']))) * rng.uniform(0.3, 0.8)))
        nv = se._mul(se.AXES[ax], sign)
        res = solid_of(shape.fuse(cyl_from(se._sub(q, se._mul(nv, 0.01)), nv, d / 2, h + 0.01)))
        wrong = solid_of(shape.fuse(cyl_from(se._sub(q, se._mul(nv, 0.01)), nv, d / 2, 2 * h + 0.01)))
        if res is None or wrong is None:
            continue
        u, v = other_axes(ax)
        iu, iv = 'XYZ'.index(u), 'XYZ'.index(v)
        fp = face_phrase(ax, sign, off, ext, rng)
        prompt = rng.choice([f'Add a round boss {fmt(d)} mm in diameter and {fmt(h)} mm tall on {fp}, centered at {u} = {fmt(q[iu])}, {v} = {fmt(q[iv])}.',
                             f'Extrude a {fmt(d)} mm diameter cylinder {fmt(h)} mm out from {fp} at {u} {fmt(q[iu])}, {v} {fmt(q[iv])}, joined to the part.',
                             f'Put a solid {fmt(d)} mm post, {fmt(h)} mm high, sticking out of {fp}. Center it at {u} = {fmt(q[iu])}, {v} = {fmt(q[iv])}.'])
        i = 'XYZ'.index(ax)
        checks = base_checks(p, keep_bbox=False) + [
            {'id': f'{p}_boss', 'kind': 'boss_at', 'center': [round(x, 4) for x in se._add(q, se._mul(nv, h / 2))], 'axis': list(se._canon(se.AXES[ax])), 'd': d, 'pos_tol': 0.5, 'd_tol': 0.1},
            {'id': f'{p}_height', 'kind': 'bbox_delta', 'axis': ax, 'delta': h, 'tol': 0.1},
            {'id': f'{p}_base_kept', 'kind': 'bbox_side_kept', 'axis': ax, 'side': 'min' if sign > 0 else 'max'},
            {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(math.pi * d * d / 4 * h, 0.06)}]
        return {'type': 'boss', 'prompt': prompt, 'params': {'d': d, 'h': h, 'face': signed(ax, sign), 'at': [round(x, 3) for x in q]},
                'result': res, 'wrong': wrong, 'checks': checks}
    return None


def gen_mirror(shape, F, rng, p):
    planes = [x for x in axis_planes(shape, F) if x[5]]
    rng.shuffle(planes)
    b = F['bounds']
    dims = se._dims(b)
    for face, ax, sign, off, area, ext in planes:
        i = 'XYZ'.index(ax)
        cross = 1.0
        for a in other_axes(ax):
            cross *= dims['XYZ'.index(a)]
        if area < 0.15 * cross:
            continue
        nv = se._mul(se.AXES[ax], sign)
        def mirrored(side_off, side_n):
            m = shape.mirror(_vec(side_n), _vec(tuple(side_off if k == i else 0.0 for k in range(3))))
            return solid_of(shape.fuse(m))
        res = mirrored(off, nv)
        other = b[2 * i] if sign > 0 else b[2 * i + 1]
        wrong = mirrored(other, se._mul(nv, -1))
        if res is None or wrong is None or abs(res.Volume() / shape.Volume() - 2) > 0.01:
            continue
        fp = face_phrase(ax, sign, off, ext, rng)
        prompt = rng.choice([f'Mirror the whole part across {fp} and join the copy, so it becomes a symmetric part twice as long in {ax}.',
                             f'Make a mirrored copy of the part about the plane of {fp}, merged with the original.',
                             f'Mirror everything over {fp} (keep the original) to double the part along {ax}.'])
        nh = len(se.features(res)['holes'])
        checks = [{'id': f'{p}_one_solid', 'kind': 'one_solid'},
                  {'id': f'{p}_volume', 'kind': 'volume_ratio', 'min': 1.97, 'max': 2.03},
                  {'id': f'{p}_length', 'kind': 'bbox_delta', 'axis': ax, 'delta': round(dims[i], 4), 'tol': 0.1},
                  {'id': f'{p}_original_side', 'kind': 'bbox_side_kept', 'axis': ax, 'side': 'min' if sign > 0 else 'max'},
                  {'id': f'{p}_holes_kept', 'kind': 'holes_kept', 'except': []},
                  {'id': f'{p}_hole_count', 'kind': 'hole_count_delta', 'delta': nh - len(F['holes'])}]
        return {'type': 'mirror', 'prompt': prompt, 'params': {'face': signed(ax, sign)}, 'result': res, 'wrong': wrong, 'checks': checks}
    return None


def gen_pattern_hole(shape, F, rng, p):
    cands = [h for h in F['holes'] if h['d'] >= 2 and se.axis_name(tuple(h['axis']))]
    rng.shuffle(cands)
    for h in cands[:8]:
        ax = se.axis_name(tuple(h['axis']))
        r = h['d'] / 2
        vol_one = math.pi * r * r * h['length']
        dirs = [(a, s) for a in other_axes(ax) for s in (1, -1)]
        rng.shuffle(dirs)
        for a, s in dirs:
            sp = math.ceil(h['d'] + rng.choice([2, 3, 4, 6]))
            centers = [se._add(tuple(h['center']), se._mul(se.AXES[a], s * sp * k)) for k in (1, 2)]
            sh, ok = shape, True
            for c in centers:
                nxt = solid_of(sh.cut(cyl(c, tuple(h['axis']), r, h['length'])))
                if nxt is None or abs((sh.Volume() - nxt.Volume()) - vol_one) > 0.02 * vol_one:
                    ok = False
                    break
                sh = nxt
            if not ok:
                continue
            wrong = shape
            for c in [se._add(tuple(h['center']), se._mul(se.AXES[a], s * (sp + 3) * k)) for k in (1, 2)]:
                wrong = solid_of(wrong.cut(cyl(c, tuple(h['axis']), r, h['length']))) if wrong else None
            if wrong is None:
                continue
            desc, _ = hole_desc(F, [h], rng)
            prompt = rng.choice([f'Pattern {desc} two more times toward {signed(a, s)}, {fmt(sp)} mm apart, same size and depth.',
                                 f'Add two copies of {desc} in a row going {signed(a, s)}, spaced {fmt(sp)} mm center to center.',
                                 f'Make a linear pattern of {desc}: 3 holes total, the new ones {fmt(sp)} mm and {fmt(2 * sp)} mm away along {signed(a, s)}.'])
            exp = sh.Volume() - shape.Volume()
            checks = base_checks(p) + [{'id': f'{p}_copy{k + 1}', 'kind': 'hole_at', 'center': [round(x, 4) for x in c], 'axis': h['axis'], 'd': h['d'], 'pos_tol': 0.4}
                                       for k, c in enumerate(centers)]
            checks += [{'id': f'{p}_hole_count', 'kind': 'hole_count_delta', 'delta': 2},
                       {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.2)}]
            return {'type': 'pattern_hole', 'prompt': prompt, 'params': {'d': h['d'], 'dir': signed(a, s), 'spacing': sp},
                    'result': sh, 'wrong': wrong, 'checks': checks}
    return None


def prismatic_zone(shape, F, ax, x0, x1):
    i = 'XYZ'.index(ax)
    d = se.AXES[ax]
    for f in shape.Faces():
        bb = f.BoundingBox()
        lo, hi = [(bb.xmin, bb.xmax), (bb.ymin, bb.ymax), (bb.zmin, bb.zmax)][i]
        if hi < x0 - 1e-6 or lo > x1 + 1e-6:
            continue
        if lo > x0 - 1e-6 and hi < x1 + 1e-6:
            return False  # a face lives entirely inside the zone
        t = f.geomType()
        if t == 'PLANE':
            if abs(se._dot(f.normalAt().toTuple(), d)) > 1e-6:
                return False
        elif t == 'CYLINDER':
            from OCP.BRepAdaptor import BRepAdaptor_Surface
            a = BRepAdaptor_Surface(f.wrapped).Cylinder().Axis().Direction()
            if abs(abs(a.X() * d[0] + a.Y() * d[1] + a.Z() * d[2]) - 1) > 1e-6:
                return False
        else:
            return False
    return True


def gen_stretch(shape, F, rng, p):
    b = F['bounds']
    dims = se._dims(b)
    axes = sorted('XYZ', key=lambda a: -dims['XYZ'.index(a)])
    for ax in axes[:2]:
        i = 'XYZ'.index(ax)
        L = dims[i]
        delta = max(1.0, round(L * rng.uniform(0.1, 0.25)))
        if L > 100:
            delta = round(delta / 5) * 5
        zone = max(0.5, min(2.0, L * 0.02))
        xs = [b[2 * i] + L * f for f in [k / 40 for k in range(6, 35)]]
        rng.shuffle(xs)
        for x0 in xs:
            x0 = round(x0, 1)
            if not prismatic_zone(shape, F, ax, x0 - zone, x0 + zone):
                continue
            big = 4 * max(dims) + 10

            def box_between(a0, a1):
                lo = [-big, -big, -big]
                hi = [big, big, big]
                lo[i], hi[i] = a0, a1
                return cq.Solid.makeBox(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], _vec(tuple(lo)))

            def stretched(dl):
                a = shape.intersect(box_between(-big, x0))
                bpart = shape.intersect(box_between(x0, big)).translate(_vec(se._mul(se.AXES[ax], dl)))
                slab = shape.intersect(box_between(x0 - zone, x0 + zone))
                # the cross-section at x0, extruded over the gap
                mid = slab.translate(_vec(se._mul(se.AXES[ax], -(x0 - zone)))).intersect(box_between(0, 2 * zone))
                pieces = []
                k = 0.0
                while k < dl - 1e-9:
                    seg = min(2 * zone, dl - k)
                    piece = mid.intersect(box_between(0, seg)).translate(_vec(se._mul(se.AXES[ax], x0 + k)))
                    pieces.append(piece)
                    k += seg
                out = a.fuse(bpart, *pieces)
                return solid_of(out)
            try:
                res, wrong = stretched(delta), stretched(2 * delta)
            except Exception:
                continue
            if res is None or wrong is None:
                continue
            new_len = L + delta
            prompt = rng.choice([f'Make the part {fmt(delta)} mm longer along {ax} (overall {fmt(L)} -> {fmt(new_len)} mm) by stretching the plain straight section around {ax} = {fmt(x0)}. Keep every hole and feature the same size.',
                                 f'Lengthen it in {ax} by {fmt(delta)} mm: extend the uniform section near {ax} = {fmt(x0)} so the total {ax} length is {fmt(new_len)} mm, without resizing any holes.',
                                 f'Stretch the part to {fmt(new_len)} mm overall in {ax} (now {fmt(L)} mm), adding the length in the constant section at about {ax} = {fmt(x0)}.'])
            exp = res.Volume() - shape.Volume()
            checks = [{'id': f'{p}_one_solid', 'kind': 'one_solid'},
                      {'id': f'{p}_length', 'kind': 'bbox_delta', 'axis': ax, 'delta': delta, 'tol': 0.1},
                      {'id': f'{p}_holes_moved_ok', 'kind': 'holes_shifted_ok', 'axis': ax, 'delta': delta},
                      {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.15)}]
            return {'type': 'stretch', 'prompt': prompt, 'params': {'axis': ax, 'delta': delta, 'at': x0}, 'result': res, 'wrong': wrong, 'checks': checks}
    return None


def _in_child(fn, secs=20.0):
    """Run a kernel operation that can hang (shell) in a forked child with a time limit; returns a Shape or None."""
    import io
    import multiprocessing as mp
    ctx = mp.get_context('fork')
    parent, child = ctx.Pipe(duplex=False)

    def work():
        try:
            out = fn()
            buf = io.BytesIO()
            out.exportBrep(buf)
            child.send(buf.getvalue())
        except Exception:
            child.send(b'')
    proc = ctx.Process(target=work, daemon=True)
    proc.start()
    data = parent.recv() if parent.poll(secs) else b''
    proc.join(0.5)
    if proc.is_alive():
        proc.kill()
    if not data:
        return None
    return cq.Shape.importBrep(io.BytesIO(data))


def gen_shell(shape, F, rng, p):
    planes = sorted([x for x in axis_planes(shape, F) if x[5]], key=lambda x: -x[4])[:3]
    if not planes or len(shape.Faces()) > 80:
        return None
    rng.shuffle(planes)
    dims = se._dims(F['bounds'])
    ts = [t for t in (1.0, 1.5, 2.0) if t <= 0.15 * min(dims)]
    if not ts:
        return None
    t = rng.choice(ts)
    for face, ax, sign, off, area, ext in planes:
        res = solid_of(_in_child(lambda: cq.Workplane().add(shape).newObject([face]).shell(-t).val(), 15))
        if res is None or res.Volume() > 0.85 * shape.Volume():
            continue
        wrong = solid_of(_in_child(lambda: cq.Workplane().add(shape).newObject([face]).shell(-2 * t).val(), 15))
        if wrong is None:
            wrong = solid_of(_in_child(lambda: cq.Workplane().add(shape).newObject([face]).shell(-0.5 * t).val(), 15))
        if wrong is None:
            continue
        fp = face_phrase(ax, sign, off, ext, rng)
        prompt = rng.choice([f'Shell the part with {fmt(t)} mm walls, leaving {fp} open.',
                             f'Hollow it out: {fmt(t)} mm wall thickness everywhere, remove {fp}.',
                             f'Turn this into a {fmt(t)} mm thick shell open on {fp}.'])
        exp = res.Volume() - shape.Volume()
        checks = [{'id': f'{p}_one_solid', 'kind': 'one_solid'}, {'id': f'{p}_bbox_same', 'kind': 'bbox_same', 'tol': 0.05},
                  {'id': f'{p}_volume', 'kind': 'volume_delta', **vol_band(exp, 0.1)}]
        return {'type': 'shell', 'prompt': prompt, 'params': {'t': t, 'open': signed(ax, sign)}, 'result': res, 'wrong': wrong, 'checks': checks}
    return None


GENERATORS = {
    'resize_holes': gen_resize_holes,
    'add_hole': gen_add_hole,
    'fillet_corners': lambda s, F, r, p: gen_corners(s, F, r, p, chamfer=False),
    'chamfer_corners': lambda s, F, r, p: gen_corners(s, F, r, p, chamfer=True),
    'fillet_face_edges': gen_fillet_face_edges,
    'chamfer_hole': gen_chamfer_hole,
    'pocket': gen_pocket,
    'boss': gen_boss,
    'mirror': gen_mirror,
    'pattern_hole': gen_pattern_hole,
    'stretch': gen_stretch,
    'shell': gen_shell,
}


def validate_step(before_f, edit) -> dict:
    after_f = se.features(edit['result'])
    wrong_f = se.features(edit['wrong'])
    correct = se.evaluate(edit['checks'], before_f, after_f)
    noop = se.evaluate(edit['checks'], before_f, before_f)
    wrong = se.evaluate(edit['checks'], before_f, wrong_f)
    return {'correct_pass': all(correct.values()), 'noop_fails': not all(noop.values()), 'wrong_fails': not all(wrong.values()),
            'failed_on_correct': [k for k, v in correct.items() if not v],
            'caught_noop_by': [k for k, v in noop.items() if not v], 'caught_wrong_by': [k for k, v in wrong.items() if not v],
            'after': after_f}


def plan_sequence(shape, seed: int, n_min=4, n_max=6, exclude=(), log=None):
    """Return (steps, final_shape, rejected). Each step: type, prompt, params, checks, validation."""
    rng = random.Random(seed)
    n = rng.randint(n_min, n_max)
    used: dict[str, int] = {}
    steps, rejected = [], []
    cur = shape
    F = se.features(cur)
    tried_fail: set = set()
    while len(steps) < n:
        types = [t for t in EDIT_TYPES if t not in exclude and t not in tried_fail]
        if not types:
            break
        # prefer types not used yet in this sequence; mirror/shell/stretch at most once
        types = [t for t in types if not (t in ('mirror', 'shell', 'stretch') and used.get(t))]
        if not types:
            break
        rng.shuffle(types)
        types.sort(key=lambda t: used.get(t, 0))
        t = types[0]
        p = f's{len(steps) + 1}'
        try:
            edit = GENERATORS[t](cur, F, rng, p)
        except Exception as exc:  # a CAD kernel failure for this part: try another type
            edit = None
            rejected.append({'type': t, 'reason': 'error: ' + repr(exc)[:120]})
        if edit is None:
            tried_fail.add(t)
            rejected.append({'type': t, 'reason': 'not applicable'})
            continue
        v = validate_step(F, edit)
        if not (v['correct_pass'] and v['noop_fails'] and v['wrong_fails']):
            rejected.append({'type': t, 'reason': 'validation', **{k: v[k] for k in ('correct_pass', 'noop_fails', 'wrong_fails', 'failed_on_correct')}})
            used[t] = used.get(t, 0) + 1  # don't loop on it forever
            if used[t] > 2:
                tried_fail.add(t)
            continue
        steps.append({'type': t, 'prompt': edit['prompt'], 'params': edit['params'], 'checks': edit['checks'],
                      'validation': {k: v[k] for k in ('correct_pass', 'noop_fails', 'wrong_fails', 'caught_noop_by', 'caught_wrong_by')},
                      'expected': {'vol': round(v['after']['vol'], 3), 'bounds': [round(x, 4) for x in v['after']['bounds']],
                                   'holes': len(v['after']['holes'])}})
        if log:
            log(f'  step {len(steps)} {t}: {edit["prompt"]}')
        used[t] = used.get(t, 0) + 1
        tried_fail.clear()
        cur = edit['result']
        F = v['after']
    return steps, cur, rejected
