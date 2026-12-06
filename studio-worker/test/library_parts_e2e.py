"""Local agent library -> CAD SI documents test (wrangler dev on 127.0.0.1:18799, the real CAD SI CAD
server in local Docker behind a counting proxy). Never touches production. No secrets are printed."""
import json, sys, time, urllib.request, urllib.error
from session import sign_in
BASE = 'http://127.0.0.1:18799'
J = json.load(open('/tmp/cadsi-agenttest-jwts.json'))
FX = 'fixtures/'
fails = 0
def check(name, ok, info=''):
    global fails
    if not ok: fails += 1
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{str(info)[:300]}]' if info != '' and not ok else ''))
SESS = {}
def req(method, path, body=None, jwt=None, bearer=None, origin=BASE, headers=None, raw=None, timeout=600):
    h = {}
    if jwt: h['Cf-Access-Jwt-Assertion'] = J[jwt]
    if jwt:
        if jwt not in SESS: SESS[jwt] = sign_in(BASE, ('person-%s@example.invalid' % jwt), J[jwt])
        h['Cookie'] = SESS[jwt]
    if bearer: h['Authorization'] = 'Bearer ' + bearer
    if origin: h['origin'] = origin
    data = raw
    if body is not None: data = json.dumps(body).encode(); h['content-type'] = 'application/json'
    h.update(headers or {})
    r = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp: return resp.status, resp.read()
    except urllib.error.HTTPError as e: return e.code, e.read()
def js(method, path, *a, **k):
    s, b = req(method, path, *a, **k)
    try: return s, json.loads(b)
    except Exception: return s, None
def hits(): return json.load(urllib.request.urlopen('http://127.0.0.1:18093/__count'))['hits']
def put(token, path, fixture):
    return req('PUT', '/api/v1/agent/library/files/' + path.replace(' ', '%20'), bearer=token, raw=open(FX + fixture, 'rb').read(), headers={'content-type': 'model/step'})[0]
def sync(who, take=None):
    total = {'created': [], 'updated': [], 'waiting': [], 'failed': [], 'woke_cad': False}
    for _ in range(10):
        s, b = js('POST', '/studio/library/sync', {'take': take} if take else {}, jwt=who)
        if s != 200: return s, b
        for k in ('created', 'updated', 'waiting', 'failed'): total[k] += b[k]
        total['woke_cad'] |= b['woke_cad']; total['files'] = b['files']
        if not b['remaining']: break
    return 200, total
def listing(who):
    before = hits(); s, b = js('GET', '/studio/library', jwt=who); return s, b, hits() - before
state = lambda L, p: next((f['cad'] for f in L['files'] if f['path'] == p), None)
doc = lambda who, i: js('GET', f'/v1/documents/{i}', jwt=who)

s, b = js('POST', '/v1/auth/agent-tokens', {'label': 'Parts agent A', 'expires_in_days': 1}, jwt='a'); TA = (b or {}).get('token', '')
s2, b = js('POST', '/v1/auth/agent-tokens', {'label': 'Parts agent B', 'expires_in_days': 1}, jwt='b'); TB = (b or {}).get('token', '')
check('mint agent tokens for A and B', s == 201 and s2 == 201 and TA.startswith('cadsi_ag_') and TB.startswith('cadsi_ag_'))
SINGLE, MULTI, NOTE = 'Agent parts/bracket.step', 'Assemblies/clamp.step', 'notes.txt'
check('agent A uploads one-solid and three-solid STEP + a text file', put(TA, SINGLE, 'bracket.step') == 201 and put(TA, MULTI, 'clamp.step') == 201
      and req('PUT', '/api/v1/agent/library/files/notes.txt', bearer=TA, raw=b'not cad', headers={'content-type': 'text/plain'})[0] == 201)
check('agent B uploads its own STEP', put(TB, 'Mine/bracket.step', 'bracket.step') == 201)

s, L, n = listing('a')
check('list A: new files marked new, text file not importable, zero CAD hits', s == 200 and n == 0 and state(L, SINGLE)['state'] == 'new' and state(L, MULTI)['state'] == 'new' and state(L, NOTE)['state'] == 'not_importable', (n, L))
check('sync without same-origin Origin -> 403, zero CAD hits', (lambda h0: req('POST', '/studio/library/sync', {}, jwt='a', origin=None)[0] == 403 and hits() == h0)(hits()))
check('sync cross-site -> 403', req('POST', '/studio/library/sync', {}, jwt='a', origin='https://evil.example')[0] == 403)
check('sync without a session -> 401', req('POST', '/studio/library/sync', {})[0] == 401)
check('sync with agent token only -> 401', req('POST', '/studio/library/sync', {}, bearer=TA)[0] == 401)
check('GET sync -> 405', req('GET', '/studio/library/sync', jwt='a')[0] == 405)

h0 = hits(); s, R = sync('a')
check('sync A creates both documents (wakes CAD)', s == 200 and sorted(R['created']) == sorted([SINGLE, MULTI]) and R['woke_cad'] and not R['failed'] and hits() > h0, R)
h0 = hits(); s, R2 = sync('a')
check('sync again with nothing new: no CAD server request at all', s == 200 and not R2['woke_cad'] and not R2['created'] and hits() == h0, (R2, hits() - h0))
s, L, n = listing('a')
part_id, design_id, folder_id = state(L, SINGLE)['document_id'], state(L, MULTI)['document_id'], L['cad_folder']
check('list A after sync: both current, zero CAD hits', n == 0 and state(L, SINGLE)['state'] == 'current' and state(L, MULTI)['state'] == 'current' and state(L, SINGLE)['kind'] == 'part' and state(L, MULTI)['kind'] == 'design', (n, L))

s, F = js('GET', '/v1/folders', jwt='a'); fa = [f for f in F['folders'] if f['id'] == folder_id]
check('A sees the "Agent library" folder, flagged library: true', s == 200 and fa and fa[0]['name'] == 'Agent library' and fa[0]['library'] is True, F)
s, D = js('GET', '/v1/files', jwt='a'); mine = {d['id']: d for d in D['files']}
check('A File → Open lists the part and the design in that folder', part_id in mine and design_id in mine and mine[part_id]['folder_id'] == folder_id and mine[design_id]['folder_id'] == folder_id and mine[part_id]['folder_path'] == 'Agent library', D)
s, P = doc('a', part_id)
check('one-solid STEP became a part (revision 1, import_step of the file)', s == 200 and P['kind'] == 'part' and P['revision'] == 1 and P['name'] == 'bracket' and 'model.import_step("imported"' in P['code'] and 'name="bracket"' in P['code'], P)
s, DZ = doc('a', design_id)
comps = sorted(k for k in DZ['files'] if k.startswith('components/'))
check('three-solid STEP became a design with three components', s == 200 and DZ['kind'] == 'design' and DZ['name'] == 'clamp' and len(comps) == 3 and DZ['code'].count('design.add(') == 3, (comps, DZ.get('code')))
check('design components are the file\'s solids by name', comps == ['components/base_plate.py', 'components/knob.py', 'components/post.py'], comps)

def build(who, d):
    s, B = js('POST', '/v1/builds', {k: d[k] for k in ('name', 'kind', 'code', 'files', 'links')}, jwt=who)
    for _ in range(300):
        if s >= 400 or B.get('status') in ('succeeded', 'failed', 'cancelled'): break
        time.sleep(1); s, B = js('GET', f"/v1/builds/{B['id']}", jwt=who)
    return B
B1 = build('a', P); check('the part builds', B1.get('status') == 'succeeded', B1.get('error'))
B2 = build('a', DZ); check('the design builds', B2.get('status') == 'succeeded', B2.get('error'))
inst = (((B2.get('metadata') or {}).get('modeling') or {}).get('design') or {}).get('instances') or []
check('the design build has three component instances', len(inst) == 3, [i.get('name') for i in inst])

# --- Isolation ---
s, F = js('GET', '/v1/folders', jwt='b'); check('B does not see A\'s library folder', s == 200 and folder_id not in [f['id'] for f in F['folders']], F)
s, D = js('GET', '/v1/files', jwt='b'); check('B File → Open does not list A\'s parts', s == 200 and not {part_id, design_id} & {d['id'] for d in D['files']}, D)
s, D = js('GET', '/v1/documents', jwt='b'); check('B document list does not include A\'s parts', s == 200 and not {part_id, design_id} & {d['id'] for d in D['documents']})
check('B cannot open A\'s part by id (404)', doc('b', part_id)[0] == 404)
check('B cannot open A\'s part history by id (404)', req('GET', f'/v1/documents/{part_id}/history', jwt='b')[0] == 404)
check('B cannot save over A\'s part (404)', req('PUT', f'/v1/documents/{part_id}', {**P, 'revision': 1}, jwt='b')[0] == 404)
check('B cannot trash A\'s part (404)', req('POST', '/v1/trash', {'ids': [part_id]}, jwt='b')[0] == 404)
check('B cannot change A\'s library folder (404)', req('POST', f'/v1/folders/{folder_id}', {'library': False}, jwt='b')[0] == 404)
check('JWT without email sees no agent-library parts', not {part_id, design_id} & {d['id'] for d in js('GET', '/v1/files', jwt='noemail')[1]['files']})
s, LB, n = listing('b'); check('B library list shows only B\'s file', s == 200 and [f['path'] for f in LB['files']] == ['Mine/bracket.step'] and n == 0, LB)
s, RB = sync('b'); b_part = state({'files': RB['files']}, 'Mine/bracket.step')['document_id']
check('B sync makes B\'s own part', s == 200 and RB['created'] == ['Mine/bracket.step'], RB)
check('A does not see B\'s part or folder', b_part not in {d['id'] for d in js('GET', '/v1/files', jwt='a')[1]['files']} and doc('a', b_part)[0] == 404)
check('B sees its own part', doc('b', b_part)[0] == 200)
ctx = {'document': {k: P[k] for k in ('name', 'kind', 'code', 'files', 'links')}, 'document_id': part_id, 'build_id': None, 'selection': [], 'ack': None, 'unsaved_key': None}
check('A\'s app reports the library part as its open document', req('POST', '/v1/local/context', ctx, jwt='a')[0] == 200 and js('GET', '/v1/local/context', jwt='a')[1].get('document_id') == part_id)
s, C = js('GET', '/v1/local/context', jwt='b'); check('B\'s app is not handed A\'s open library part on start', s == 200 and C.get('document') is None and C.get('document_id') is None, C)

# --- Links pin a revision; agent replace = new revision when untouched ---
fixture = {'name': 'Fixture', 'kind': 'design', 'code': 'from steve import Design\nfrom links import bracket\n\ndesign = Design()\n\ndesign.add(bracket)\nresult = design.result()\n',
           'files': {'params.py': '\n'}, 'links': {'bracket': {'document_id': part_id, 'revision': 1}}}
s, FXD = js('POST', '/v1/documents', fixture, jwt='a'); check('A makes a design linking the library part at revision 1', s == 201, FXD)
check('agent A replaces the part\'s file', put(TA, SINGLE, 'bracket-v2.step') == 201)
s, L, n = listing('a'); check('list shows it changed, zero CAD hits', state(L, SINGLE)['state'] == 'changed' and n == 0, (n, state(L, SINGLE)))
s, R = sync('a'); s2, P2 = doc('a', part_id)
check('untouched part gets a new revision (2) from the new file', R['updated'] == [SINGLE] and P2['revision'] == 2 and P2['code'] != P['code'] and 'Agent library update' in (P2.get('message') or ''), (R, P2.get('revision')))
s, H = js('GET', f'/v1/documents/{part_id}/history', jwt='a'); check('history keeps revision 1', [r['revision'] for r in H['revisions']] == [2, 1], H)
s, FX2 = doc('a', FXD['id'])
check('linked design still pins revision 1, shows 2 as latest', FX2['links']['bracket']['revision'] == 1 and FX2['link_status']['bracket']['latest'] == 2 and FX2['revision'] == 1, FX2.get('link_status'))
s, old = js('GET', f'/v1/documents/{part_id}/history/1', jwt='a'); check('revision 1 source is unchanged', old['document']['code'] == P['code'])

# --- His edit is never overwritten ---
edited = {**P2, 'code': P2['code'] + '# my edit\n', 'revision': 2, 'message': 'my edit'}
s, P3 = js('PUT', f'/v1/documents/{part_id}', edited, jwt='a'); check('A edits and saves the part (revision 3)', s == 200 and P3['revision'] == 3, P3)
check('agent A replaces the file again', put(TA, SINGLE, 'bracket.step') == 201)
s, R = sync('a'); s2, P4 = doc('a', part_id)
check('edited part left alone: update waits, revision still 3 with the edit', R['waiting'] == [SINGLE] and not R['updated'] and P4['revision'] == 3 and '# my edit' in P4['code'], (R, P4.get('revision')))
s, L, n = listing('a'); check('list shows update_waiting, zero CAD hits', state(L, SINGLE)['state'] == 'update_waiting' and n == 0, state(L, SINGLE))
h0 = hits(); s, R = sync('a'); check('sync again: waiting update is not retried, no CAD request', not R['woke_cad'] and hits() == h0, R)
s, R = sync('a', take=[SINGLE]); s2, P5 = doc('a', part_id)
check('taking the update makes revision 4; the edit stays in history', R['updated'] == [SINGLE] and P5['revision'] == 4 and '# my edit' not in P5['code'] and 'taken over your edits' in (P5.get('message') or '')
      and '# my edit' in js('GET', f'/v1/documents/{part_id}/history/3', jwt='a')[1]['document']['code'], (R, P5.get('revision')))
check('linked design still pins revision 1', doc('a', FXD['id'])[1]['links']['bracket']['revision'] == 1)

# --- One solid became several: new design, old part kept ---
check('agent A replaces the one-solid file with a three-solid one', put(TA, SINGLE, 'clamp.step') == 201)
s, R = sync('a'); s, L, n = listing('a'); new_id = state(L, SINGLE)['document_id']
s2, OLD = doc('a', part_id)
check('kind change makes a new design; old part untouched (revision 4)', R['created'] == [SINGLE] and new_id != part_id and state(L, SINGLE)['kind'] == 'design' and OLD['revision'] == 4 and not OLD.get('deleted_at'), (R, state(L, SINGLE)))
check('B still cannot open the old part (404)', doc('b', part_id)[0] == 404)
check('text file never became a document', state(L, NOTE)['state'] == 'not_importable' and state(L, NOTE)['document_id'] is None)
check('agent API never answers CAD state to the agent (unchanged shape)', 'cad' not in json.loads(req('GET', '/api/v1/agent/library', bearer=TA, headers={'user-agent': 'Mozilla/5.0'})[1])['files'][0])

# --- Opens as saved; a save that leaves the source alone is not an edit ---
SAVED = 'Plain/saved.step'
check('agent A uploads a one-solid file for the save-unchanged case', put(TA, SAVED, 'bracket.step') == 201)
s, R = sync('a'); sid = next(f for f in R['files'] if f['path'] == SAVED)['cad']['document_id']
s, S1 = doc('a', sid)
check('fresh library part has a stored preview build (opens as saved, not Edited)', R['created'] == [SAVED] and S1['preview_build_id'] and js('GET', f"/v1/builds/{S1['preview_build_id']}", jwt='a')[1]['status'] == 'succeeded', S1.get('preview_build_id'))
s, D1 = doc('a', design_id)
check('fresh library design has a stored preview build too', D1['preview_build_id'] and js('GET', f"/v1/builds/{D1['preview_build_id']}", jwt='a')[1]['status'] == 'succeeded', D1.get('preview_build_id'))
s, hist = js('GET', f'/v1/documents/{sid}/history', jwt='a')
check('the preview is attached by the matching build (history lists it)', hist['revisions'][0]['preview_build_id'] == S1['preview_build_id'], hist)
s, listed = js('GET', '/v1/files', jwt='a'); card = next(d for d in listed['files'] if d['id'] == sid)
check('Open card carries the preview build id (geometry, not "No geometry yet")', card['preview_build_id'] == S1['preview_build_id'])
h0 = hits(); listing('a'); js('GET', '/studio/library', jwt='a')
check('listing after sync still zero CAD requests from the library list', hits() == h0)
s, S2 = js('PUT', f'/v1/documents/{sid}', {**S1, 'revision': 1, 'message': 'saved unchanged'}, jwt='a')
check('A saves the part with the source unchanged (revision 2)', s == 200 and S2['revision'] == 2 and S2['code'] == S1['code'], S2.get('revision'))
check('agent A replaces the file', put(TA, SAVED, 'bracket-v2.step') == 201)
s, R = sync('a'); s2, S3 = doc('a', sid)
check('unchanged save does not make the update wait: new revision 3, not waiting', R['updated'] == [SAVED] and not R['waiting'] and S3['revision'] == 3 and S3['code'] != S1['code'] and S3['preview_build_id'], (R, S3.get('revision')))
check('revision 2 (his unchanged save) is still in history', [r['revision'] for r in js('GET', f'/v1/documents/{sid}/history', jwt='a')[1]['revisions']] == [3, 2, 1])
s, S4 = js('PUT', f'/v1/documents/{sid}', {**S3, 'code': S3['code'] + '# changed by hand\n', 'revision': 3}, jwt='a')
check('A really edits the source (revision 4)', s == 200 and S4['revision'] == 4)
check('agent A replaces again', put(TA, SAVED, 'bracket.step') == 201)
s, R = sync('a'); s2, S5 = doc('a', sid)
check('a real source edit makes the update wait; his edit stays', R['waiting'] == [SAVED] and not R['updated'] and S5['revision'] == 4 and '# changed by hand' in S5['code'], R)
s, R = sync('a', take=[SAVED]); s2, S6 = doc('a', sid)
check('Take agent update: new revision 5, his edit kept in history', R['updated'] == [SAVED] and S6['revision'] == 5 and '# changed by hand' not in S6['code'] and '# changed by hand' in js('GET', f'/v1/documents/{sid}/history/4', jwt='a')[1]['document']['code'])

# ---- Hosted Open: the workspace is the files (no desktop Studio), and names like the real agent files convert ----
s, cfg = js('GET', '/v1/auth/config', jwt='a')
check('auth config says hosted_workspace (the app drops the On this machine / CAD SI Studio switch)', s == 200 and cfg.get('hosted_workspace') is True, (s, cfg))
h0 = hits()
check('desktop Studio routes answer 404 and never reach CAD', js('GET', '/v1/local/studio', jwt='a')[0] == 404 and js('POST', '/v1/local/studio/connect', {}, jwt='a')[0] == 404 and hits() == h0)
CAPS, RING = 'NGP Acc Rail revJ End Caps.step', 'NGP Study Ring RG-01 r3-BO 300 mm (acc-rail revJ).step'
check('agent A uploads names with spaces, dashes and parentheses', put(TA, CAPS, 'clamp.step') == 201 and put(TA, RING, 'bracket.step') == 201)
s, R = sync('a'); s2, L = listing('a')[:2]
check('both convert: several solids -> design, one solid -> part', sorted(R['created']) == sorted([CAPS, RING]) and not R['failed'] and state(L, CAPS)['kind'] == 'design' and state(L, RING)['kind'] == 'part', (R, state(L, CAPS), state(L, RING)))
s, fo = js('GET', '/v1/folders', jwt='a'); folder = next((f for f in fo['folders'] if f['name'] == 'Agent library'), None)
s, fl = js('GET', '/v1/files', jwt='a')
inside = {d['name'] for d in fl['files'] if folder and d.get('folder_id') == folder['id']}
check('A sees the Agent library folder (library: true) and both documents in Open', folder is not None and folder.get('library') is True and {'NGP Acc Rail revJ End Caps', 'NGP Study Ring RG-01 r3-BO 300 mm (acc-rail revJ)'} <= inside, (folder, inside))
s, fo2 = js('GET', '/v1/folders', jwt='b'); s, fl2 = js('GET', '/v1/files', jwt='b')
check('B still does not see A\'s Agent library folder or documents', all(f['id'] != (folder or {}).get('id') for f in fo2['folders']) and not any(d.get('folder_id') == (folder or {}).get('id') for d in fl2['files']))
print('FAILURES:', fails); sys.exit(1 if fails else 0)
