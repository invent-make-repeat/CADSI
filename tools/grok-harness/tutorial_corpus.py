"""Tutorial-transcript cases: follow a CAD video's spoken instructions, then score the built part.

The transcripts are third-party text, so they are NOT stored in this repository. A case file
(`cases/tut_*.yaml`, tag `tutorial`) names its transcript by video id and relative path, and the
text is loaded at run time from the corpus folder:

    CADSI_TUTORIAL_CORPUS=/path/to/cadsi-tutorial-corpus   (default: /workspace/cadsi-tutorial-corpus)

The corpus holds `clean/<video>.txt` (instruction text: filler and channel chatter removed, nothing
added) and `refs/<case>.py` (a CadQuery reference model built from that text, defining `result`).
When the corpus is missing, tutorial cases are skipped rather than failed.

Checks are generic geometry checks derived from the reference model, so they work on any part:

    solids     equal: 1                       one solid body
    volume     value, rel_tol (0.03)          volume in mm^3
    bbox       dims (sorted), tol             overall size, orientation-free, mm
    area       value, rel_tol (0.05)          total surface area in mm^2
    face_types present: [CYLINDER, ...]       surface kinds the part must have
    faces      min, max                       total face count range
"""
from __future__ import annotations

import math
import os
from pathlib import Path

DEFAULT_CORPUS = Path('/workspace/cadsi-tutorial-corpus')
PROMPT_HEAD = ('Replace the current model with the final part from this CAD tutorial. Follow only the '
               'transcript text below (it is an automatic caption of a video, so it may mention on-screen '
               'clicks you cannot see). Model in millimeters; if the transcript uses inches, convert them '
               '(1 in = 25.4 mm). Build one solid part.\n\nTranscript:\n')


class CorpusMissing(RuntimeError):
    pass


def corpus_root() -> Path:
    return Path(os.environ.get('CADSI_TUTORIAL_CORPUS') or DEFAULT_CORPUS)


def is_tutorial(case) -> bool:
    data = case if isinstance(case, dict) else getattr(case, 'raw', None) or {}
    tags = data.get('tags') if isinstance(data, dict) else None
    tags = tags or getattr(case, 'tags', []) or []
    return 'tutorial' in tags


def transcript_text(transcript: dict) -> str:
    path = corpus_root() / str(transcript.get('path') or '')
    if not transcript.get('path') or not path.exists():
        raise CorpusMissing(f'transcript not found: {path}')
    return path.read_text(encoding='utf-8').strip()


def full_prompt(transcript: dict) -> str:
    return PROMPT_HEAD + transcript_text(transcript)


def reference_shape(reference: str):
    """Run a corpus reference script (CadQuery) and return its `result` as a cq.Shape."""
    import cadquery as cq
    path = corpus_root() / reference
    if not path.exists():
        raise CorpusMissing(f'reference not found: {path}')
    scope: dict = {'cq': cq, 'math': math, '__name__': 'reference'}
    exec(compile(path.read_text(encoding='utf-8'), str(path), 'exec'), scope)
    result = scope.get('result')
    if isinstance(result, cq.Workplane):
        result = result.val() if len(result.vals()) == 1 else cq.Compound.makeCompound(result.vals())
    if result is None:
        raise ValueError(f'{reference} defines no result')
    return result


def summarize_shape(shape) -> dict:
    """The same summary keys suite.summarize() gives for a live build."""
    bb = shape.BoundingBox()
    types: dict[str, int] = {}
    faces = shape.Faces()
    for f in faces:
        t = f.geomType()
        types[t] = types.get(t, 0) + 1
    return {'vol': shape.Volume(), 'solids': len(shape.Solids()), 'bounds': [bb.xmin, bb.xmax, bb.ymin, bb.ymax, bb.zmin, bb.zmax],
            'types': types, 'nfaces': len(faces), 'area': shape.Area()}


def _dims(bounds):
    return sorted([bounds[1] - bounds[0], bounds[3] - bounds[2], bounds[5] - bounds[4]]) if bounds else [0.0, 0.0, 0.0]


def evaluate(checks: list[dict], g: dict) -> dict[str, bool]:
    out: dict[str, bool] = {}
    for c in checks:
        kind = c.get('kind')
        ok = False
        try:
            if kind == 'solids':
                ok = g['solids'] == int(c.get('equal', 1)) and g['vol'] >= float(c.get('min_volume', 1))
            elif kind == 'volume':
                ok = abs(g['vol'] - c['value']) <= float(c.get('rel_tol', 0.03)) * c['value']
            elif kind == 'bbox':
                want = sorted(c['dims'])
                have = _dims(g['bounds'])
                tol = float(c.get('tol', 0.5))
                rel = float(c.get('rel_tol', 0.01))
                ok = all(abs(h - w) <= max(tol, rel * w) for h, w in zip(have, want))
            elif kind == 'area':
                ok = g.get('area') is not None and abs(g['area'] - c['value']) <= float(c.get('rel_tol', 0.05)) * c['value']
            elif kind == 'face_types':
                ok = all(g['types'].get(t, 0) >= 1 for t in c.get('present', []))
            elif kind == 'faces':
                ok = int(c.get('min', 0)) <= g['nfaces'] <= int(c.get('max', 10 ** 6))
            else:
                ok = False
        except (KeyError, TypeError, ValueError):
            ok = False
        out[c['id']] = bool(ok)
    return out


def checks_from_reference(g: dict, *, vol_tol=0.03, area_tol=0.05, face_slack=0.35) -> list[dict]:
    """Default checks for a reference summary (used when writing a case)."""
    dims = [round(x, 3) for x in _dims(g['bounds'])]
    present = sorted(t for t in g['types'] if t in ('CYLINDER', 'CONE', 'SPHERE', 'TORUS'))
    n = g['nfaces']
    checks = [
        {'id': 'one_solid', 'kind': 'solids', 'equal': 1, 'min_volume': 1},
        {'id': 'volume', 'kind': 'volume', 'value': round(g['vol'], 1), 'rel_tol': vol_tol},
        {'id': 'size', 'kind': 'bbox', 'dims': dims, 'tol': 0.5, 'rel_tol': 0.01},
        {'id': 'area', 'kind': 'area', 'value': round(g['area'], 1), 'rel_tol': area_tol},
    ]
    if present:
        checks.append({'id': 'surface_kinds', 'kind': 'face_types', 'present': present})
    checks.append({'id': 'face_count', 'kind': 'faces', 'min': max(1, math.floor(n * (1 - face_slack))), 'max': math.ceil(n * (1 + face_slack)) + 2})
    return checks
