"""Local-only check of the STE-53..56 CAD container (docker run of the new image on 127.0.0.1:18080). No production."""
import json, sys, time, urllib.request
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:18080'

def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            raw = r.read(); return r.status, (json.loads(raw) if raw[:1] in b'{[' else raw.decode())
    except urllib.error.HTTPError as e:
        raw = e.read(); 
        try: return e.code, json.loads(raw)
        except Exception: return e.code, raw.decode()

def build(code, kind='part', files=None):
    s, b = call('POST', '/v1/builds', {'name': 'check', 'kind': kind, 'code': code, 'files': files or {}, 'links': {}})
    assert s in (200, 201, 202), (s, b)
    for _ in range(600):
        if b['status'] not in ('queued', 'running'): return b
        time.sleep(0.5); b = call('GET', f"/v1/builds/{b['id']}")[1]
    raise SystemExit('build timed out')

import pathlib
EXPECTED = (pathlib.Path(__file__).resolve().parent.parent / 'container' / 'image-version.txt').read_text().strip()
s, h = call('GET', '/health')
assert s == 200 and h.get('image_version') == EXPECTED and h.get('sketch_solver_node') is True, h
s, st = call('GET', '/__cadsi/status')
assert 'builds_running' in st and st.get('image_version') == EXPECTED, st
print('ok - /health reports image', EXPECTED, 'with the solver Node present')

POLY = '''from steve import Model
model = Model()
with model.sketch("profile", on="XY") as s:
    s.polyline("outline", [(0, 0), (40, 0), (40, 20), (0, 20)])
    s.fix("outline.side0.start", at=(0, 0))
    s.horizontal("outline.side0")
    s.length("outline.side0", 50)
model.extrude("body", "profile", distance=5)
result = model.result()
'''
b = build(POLY); assert b['status'] == 'succeeded', b.get('error'); print('ok - constrained s.polyline sketch builds (hosted solver)')
assert 'sketch solver Node runtime is missing' not in json.dumps(b)

BAD = '''from steve import Model
model = Model()
with model.sketch("profile", on="XY") as s:
    s.polyline("outline", [(0, 0), (40, 0), (40, 20), (0, 20)])
    s.length("outline.side0", 50)
    s.length("outline.side0", 60)
model.extrude("body", "profile", distance=5)
result = model.result()
'''
b = build(BAD); assert b['status'] == 'failed', b; print('ok - conflicting sketch fails:', b['error'].strip().splitlines()[-1][:160])
open('/tmp/cadsi-test-sketch-fail-error.txt', 'w').write(b['error'] if isinstance(b['error'], str) else json.dumps(b['error']))

NGP = '''import math
import cadquery as cq
from cadquery.selectors import Selector
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.gp import gp_Pnt
from OCP.TopAbs import TopAbs_IN

class AlongY(Selector):
    def __init__(self, tol=1e-3):
        self.tol = tol
    def filter(self, objs):
        out = []
        for e in objs:
            a, b = e.startPoint(), e.endPoint()
            if abs(a.x - b.x) < self.tol and abs(a.z - b.z) < self.tol:
                out.append(e)
        return out

w = cq.Workplane("XY").box(20, 40, 10)
w = w.edges(AlongY()).fillet(1.0 + 0 * math.pi)
c = BRepClass3d_SolidClassifier(w.val().wrapped, gp_Pnt(0, 0, 0), 1e-6)
assert c.State() == TopAbs_IN
result = w
'''
b = build(NGP); assert b['status'] == 'succeeded', b.get('error'); print('ok - NGP-style script (math, selectors, class, OCP) builds')

BROKEN = 'import cadquery as cq\nx = 1\nresult = cq.Workplane("XY").box(1, 1, 1).nonexistent_call()\n'
b = build(BROKEN); assert b['status'] == 'failed'
open('/tmp/cadsi-test-attr-fail-error.txt', 'w').write(b['error'] if isinstance(b['error'], str) else json.dumps(b['error']))
SYN = 'import cadquery as cq\nresult = cq.Workplane("XY").box(1, 1, 1\n'
b = build(SYN); assert b['status'] == 'failed'
open('/tmp/cadsi-test-syntax-fail-error.txt', 'w').write(b['error'] if isinstance(b['error'], str) else json.dumps(b['error']))
DES_FILES = {'components/lid.py': 'from steve import Component, Model\nm = Model()\nm.box("b", 10, 10, 2)\nlid = Component("lid", m)\nboom = undefined_name\n'}
b = build('from steve import Design\nfrom components.lid import lid\ndesign = Design()\ndesign.add(lid)\nresult = design.result()\n', 'design', DES_FILES); assert b['status'] == 'failed'
open('/tmp/cadsi-test-file-fail-error.txt', 'w').write(b['error'] if isinstance(b['error'], str) else json.dumps(b['error']))
print('ok - failures captured')

# docs: needs a saved document
pb = build(POLY)
s, d = call('POST', '/v1/documents', {'name': 'Docs plate', 'kind': 'part', 'code': POLY, 'files': {}, 'links': {}, 'preview_build_id': pb['id']})
assert s in (200, 201), (s, d); did = d['id']
DESIGN = '''---
id: overview
type: design
title: Docs plate
summary:
  - {label: Revision, ref: rev.id}
directives:
  Overview: Say what this plate is.
---
## Overview
<!-- steve-docs:generated section="Overview" inputs="0000000000000000" writer="agent" -->
A plate.
<!-- /steve-docs:generated -->
'''
REC = '---\nid: rail-notes\ntype: record\ntitle: Rail notes\nparent: overview\n---\n## Decision\nUse a **6 mm** rail.\n'
s, r = call('POST', f'/__cadsi/docs/{did}', {'files': {'nodes/rail-notes.md': REC}})
assert s == 422 and not r['stored'] and r['problems'], (s, r); print('ok - lone record refused:', [p['why'] for p in r['problems']])
assert call('GET', f'/__cadsi/docs/{did}')[1]['files'] == []
s, r = call('POST', f'/__cadsi/docs/{did}', {'files': {'nodes/overview.md': DESIGN, 'nodes/rail-notes.md': REC}})
assert s == 200 and r['stored'] and r['pages'] == ['overview', 'rail-notes'], (s, r); print('ok - docs stored')
s, r = call('POST', f'/__cadsi/docs/{did}', {'files': {'nodes/rail-notes.md': '# no front matter\n'}})
assert s == 422 and r['problems'][0]['file'] == 'nodes/rail-notes.md' and r['problems'][0]['line'] == 1, r
assert call('GET', f'/__cadsi/docs/{did}?path=nodes/rail-notes.md')[1] == REC; print('ok - bad update rolled back')
s, r = call('POST', f'/__cadsi/docs/{did}', {'files': {'checks.py': 'x=1'}}); assert s == 400, (s, r)
s, r = call('GET', f'/v1/documents/{did}/docs'); assert s == 200 and r['present'] and r['available'] and len(r['nodes']) == 2, r
s, r = call('POST', f'/v1/documents/{did}/docs/build'); assert s == 200 and r['pages'] == 2, r
s, page = call('GET', f'/v1/documents/{did}/docs/site/rail-notes.html'); assert s == 200 and '6 mm' in page
print('ok - app Docs view lists, builds and opens them')
s, r = call('GET', '/__cadsi/docs/00000000-0000-4000-8000-000000000000'); assert s == 404
print('all container checks passed')
