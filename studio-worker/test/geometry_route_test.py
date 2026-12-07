"""CAD server side of the geometry summary and API reference (container/server_app.py). Local only, a fake LocalCadServer
state on a temp folder; no container, no network. Run: python3 test/geometry_route_test.py (from studio-worker)."""
import json, sys, tempfile, threading
from pathlib import Path
here = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(here / 'container'), str(here / 'container/app/src'), str(here / 'container/app/vendor')]
import server_app
from fastapi.testclient import TestClient

tmp = Path(tempfile.mkdtemp())
DOC = '00000000-0000-4000-8000-000000000007'
rev = 'abcdef012345'
folder = tmp / 'builds' / 'b1' / 'revisions' / rev
folder.mkdir(parents=True)
(folder / 'geometry.json').write_text(json.dumps({'valid': True, 'volume': 1234.56789, 'area': 10.0, 'solids': 1, 'center': [0, 0, 0],
    'bounds': [-5, 5, -5, 5, -1, 1], 'size': [10, 10, 2], 'features': [{'id': 'plate', 'kind': 'box', 'secret': 'x', 'status': 'ok'}, {'id': 'h1', 'kind': 'hole', 'status': 'error', 'error': "Unknown face reference 'plate.nope'."}],
    'faces': [{'id': 'face:0', 'type': 'PLANE', 'area': 1.0, 'center': [0, 0, 1], 'normal': [0, 0, 1], 'vertices': [1, 2], 'triangles': [3]},
              {'id': 'face:1', 'type': 'CYLINDER', 'area': 2.0, 'center': [1, 1, 0]}],
    'edges': [{'id': 'edge:0', 'type': 'CIRCLE', 'length': 6.28, 'center': [1, 1, 1], 'radius': 1.0, 'points': [[0, 0, 0]]}]}))


class Fake:
    lock = threading.RLock()
    def __init__(self):
        self.folder = tmp
        self.state = {'documents': {DOC: {'id': DOC, 'revision': 2, 'preview_build_id': 'b1'}},
                      'history': {DOC: [{'id': DOC, 'revision': 1, 'preview_build_id': None}]},
                      'builds': {'b1': {'status': 'succeeded', 'kind': 'part', '_revision': rev}}}


server_app.state['server'] = Fake()
c = TestClient(server_app.app)
r = c.get(f'/__cadsi/geometry/{DOC}').json()
assert r['built'] and r['solids'] == 1 and r['volume'] == 1234.5679 and r['face_types'] == {'PLANE': 1, 'CYLINDER': 1}, r
assert r['edge_types'] == {'CIRCLE': 1} and r['faces'][0].get('normal') == [0, 0, 1]
assert 'vertices' not in json.dumps(r) and 'triangles' not in json.dumps(r) and 'points' not in json.dumps(r), 'no mesh data'
assert r['features'][0] == {'id': 'plate', 'kind': 'box', 'status': 'ok'} and 'secret' not in json.dumps(r)
assert r['feature_problems'] == [{'id': 'h1', 'kind': 'hole', 'status': 'error', 'error': "Unknown face reference 'plate.nope'."}], r
assert 'faces' not in c.get(f'/__cadsi/geometry/{DOC}?detail=0').json()
assert c.get(f'/__cadsi/geometry/{DOC}?revision=1').json()['built'] is False
assert c.get(f'/__cadsi/geometry/{DOC}?revision=9').status_code == 404
assert c.get('/__cadsi/geometry/not-a-uuid').status_code == 404
ref = c.get('/__cadsi/api-reference?class_name=Model&method=hole').json()
assert ref.get('class') == 'Model' and ref['methods'] and ref['methods'][0]['name'] == 'hole', ref
assert 'error' in c.get('/__cadsi/api-reference?class_name=Nope').json()

# Warnings on an ok feature are advice, not a failed feature; a suppressed feature is deliberate.
geo = json.loads((folder / 'geometry.json').read_text())
geo['features'] = [
    {'id': 'plate', 'kind': 'box', 'status': 'ok'},
    {'id': 'cut1', 'kind': 'extrude', 'status': 'ok', 'warning': "This cut removed nothing from 'plate'."},
    {'id': 'old', 'kind': 'fillet', 'status': 'suppressed'},
]
if 'feature_problems' in geo:
    del geo['feature_problems']
(folder / 'geometry.json').write_text(json.dumps(geo))
r = c.get(f'/__cadsi/geometry/{DOC}').json()
assert 'feature_problems' not in r, r
assert r['feature_warnings'] == [{'id': 'cut1', 'warning': "This cut removed nothing from 'plate'."}], r
assert {'id': 'old', 'kind': 'fillet', 'status': 'suppressed'} in r['features']

# When geometry.json already carries feature_problems, that list is used as-is.
geo['feature_problems'] = [{'id': 'h1', 'kind': 'hole', 'status': 'error', 'error': 'already listed'}]
(folder / 'geometry.json').write_text(json.dumps(geo))
r = c.get(f'/__cadsi/geometry/{DOC}').json()
assert r['feature_problems'] == [{'id': 'h1', 'kind': 'hole', 'status': 'error', 'error': 'already listed'}], r

print('geometry route: 5 passed')
