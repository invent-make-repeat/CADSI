"""Local agent-token + Access-then-email-code sign-in test (wrangler dev on 127.0.0.1:18798, local R2/DO, fake Access + fake CAD).
Never touches production. Prints PASS/FAIL per check and exits non-zero on any failure."""
import hashlib, json, re, sys, urllib.parse, urllib.request, urllib.error, http.client
from session import sign_in
BASE = 'http://127.0.0.1:18798'
J = json.load(open('/tmp/cadsi-agenttest-jwts.json'))
fails = 0
def check(name, ok, info=''):
    global fails
    if not ok: fails += 1
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{info}]' if info and not ok else ''))
SESS = {}   # person -> CAD SI session cookie (made by the real email-code routes with the fake mail)
def req(method, path, body=None, jwt=None, bearer=None, origin=BASE, headers=None, raw=None, nosession=False):
    h = {}
    if jwt: h['Cf-Access-Jwt-Assertion'] = J[jwt]
    if jwt in SESS and not nosession: h['Cookie'] = SESS[jwt]
    if bearer: h['Authorization'] = 'Bearer ' + bearer
    if origin: h['origin'] = origin
    data = raw
    if body is not None: data = json.dumps(body).encode(); h['content-type'] = 'application/json'
    h.update(headers or {})
    r = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp: return resp.status, resp.read(), dict(resp.headers)
    except urllib.error.HTTPError as e: return e.code, e.read(), dict(e.headers)
def rawpath(method, path, bearer):
    # Sends the path exactly as written (no client-side normalization).
    c = http.client.HTTPConnection('127.0.0.1', 18798, timeout=30)
    c.putrequest(method, path, skip_accept_encoding=True); c.putheader('Authorization', 'Bearer ' + bearer); c.putheader('Content-Length', '0'); c.endheaders()
    r = c.getresponse(); return r.status, r.read()
def cad_hits(): return json.load(urllib.request.urlopen('http://127.0.0.1:18091/__count'))['hits']
code = lambda b: json.loads(b)['detail']['code']

# --- Access, then CAD SI email-code session ---
s, b, _ = req('GET', '/v1/auth/config', jwt='a'); cfg = json.loads(b)
check('config mode is email, hosted workspace + wait', s == 200 and cfg['mode'] == 'email' and cfg['hosted_workspace'] is True and cfg['cad_server_wait'] is True, b)
check('/v1/me with Access but no session -> 401', req('GET', '/v1/me', jwt='a')[0] == 401)
SESS['a'] = sign_in(BASE, 'person-a@example.invalid', J['a']); SESS['b'] = sign_in(BASE, 'person-b@example.invalid', J['b'])
s, b, _ = req('GET', '/v1/me', jwt='a'); me_a = json.loads(b); check('/v1/me from the session', s == 200 and me_a['email'] == 'person-a@example.invalid' and me_a['person'].startswith('acct_') and me_a['mode'] == 'email', b)
s, b, _ = req('GET', '/v1/auth/me', jwt='b'); me_b = json.loads(b); check('/v1/auth/me person B differs', s == 200 and me_b['person'] != me_a['person'], b)
s, b, _ = req('GET', '/v1/me', jwt='a', headers={'Cf-Access-Authenticated-User-Email': 'person-b@example.invalid'}); check('email header ignored, session wins', json.loads(b)['email'] == 'person-a@example.invalid', b)
check('/v1/me session without Access JWT -> 200 (Access not required)', req('GET', '/v1/me', headers={'Cookie': SESS['a']})[0] == 200)
check('/v1/me with Access of B and session of A is still A (session names the account)', json.loads(req('GET', '/v1/me', jwt='b', headers={'Cookie': SESS['a']})[1])['email'] == 'person-a@example.invalid')
check('/v1/me with JWT without email and no session -> 401', req('GET', '/v1/me', jwt='noemail')[0] == 401)
check('/v1/me without Access or session -> 401', req('GET', '/v1/me')[0] == 401)

# --- Mint / list / revoke (Access person) ---
check('mint with Access but no session -> 401', req('POST', '/v1/auth/agent-tokens', {'label': 'x'}, jwt='a', nosession=True)[0] == 401)
check('mint without a session -> 401', req('POST', '/v1/auth/agent-tokens', {'label': 'x'})[0] == 401)
check('mint with no-email JWT -> 401', req('POST', '/v1/auth/agent-tokens', {'label': 'x'}, jwt='noemail')[0] == 401)
check('mint cross-site -> 403', req('POST', '/v1/auth/agent-tokens', {'label': 'x'}, jwt='a', origin='https://evil.example')[0] == 403)
check('mint bad label -> 400', req('POST', '/v1/auth/agent-tokens', {'label': ''}, jwt='a')[0] == 400)
check('mint bad expiry -> 400', req('POST', '/v1/auth/agent-tokens', {'label': 'x', 'expires_in_days': 9999}, jwt='a')[0] == 400)
s, b, _ = req('POST', '/v1/auth/agent-tokens', {'label': 'Test agent A', 'expires_in_days': 30}, jwt='a'); ma = json.loads(b)
TA = ma.get('token', '')
check('mint A -> 201, cadsi_ag_ token, scope libraries:write, app_ client', s == 201 and TA.startswith('cadsi_ag_') and len(TA) == 52 and ma['scope'] == 'libraries:write' and len(ma['client_id']) == 20 and ma['client_id'].startswith('app_'), b[:200])
s, b, _ = req('POST', '/v1/auth/agent-tokens', {'label': 'Test agent B'}, jwt='b'); TB = json.loads(b)['token']
s, b, _ = req('GET', '/v1/auth/agent-tokens', jwt='a'); lst = json.loads(b)['tokens']
check('list A: only A tokens, no secret', s == 200 and len(lst) == 1 and lst[0]['id'] == ma['id'] and 'token' not in lst[0] and TA not in b.decode(), b)
check('B cannot revoke A token (404)', req('DELETE', '/v1/auth/agent-tokens/' + ma['id'], jwt='b')[0] == 404)
check('agent token cannot mint (no session) -> 401', req('POST', '/v1/auth/agent-tokens', {'label': 'x'}, bearer=TA)[0] == 401)

hits0 = cad_hits()
# --- Agent API auth ---
check('agent: no bearer -> 401', req('GET', '/api/v1/agent/library')[0] == 401)
check('agent: no bearer even with Access JWT -> 401', req('GET', '/api/v1/agent/library', jwt='a')[0] == 401)
check('agent: garbage bearer -> 401', req('GET', '/api/v1/agent/library', bearer='cadsi_ag_' + 'A' * 43)[0] == 401)
check('agent: wrong prefix -> 401', req('GET', '/api/v1/agent/library', bearer='cadsi_at_' + TA[9:])[0] == 401)
check('agent: unknown subpath no bearer -> 401', req('GET', '/api/v1/agent/anything')[0] == 401)
check('agent: POST no bearer -> 401', req('POST', '/api/v1/agent/library/files/x.step', raw=b'x')[0] == 401)
s, b, _ = req('GET', '/api/v1/agent/token', bearer=TA); ti = json.loads(b)
check('agent: token info -> own account', s == 200 and ti['account'] == me_a['person'] and ti['scope'] == 'libraries:write', b)

# --- Library CRUD ---
data = b'ISO-10303-21; fake step for test\n' * 10
sha = hashlib.sha256(data).hexdigest()
s, b, _ = req('PUT', '/api/v1/agent/library/files/Fasteners/M3%20bolt.step', bearer=TA, raw=data, headers={'content-type': 'model/step', 'x-cadsi-sha256': sha})
check('PUT file -> 201 with sha256', s == 201 and json.loads(b)['sha256'] == sha, b)
s, b, h = req('GET', '/api/v1/agent/library/files/Fasteners/M3%20bolt.step', bearer=TA)
check('GET file round-trips', s == 200 and b == data and h.get('x-cadsi-sha256') == sha and h.get('Content-Disposition', h.get('content-disposition')) == 'attachment', (s, len(b)))
s, b, _ = req('GET', '/api/v1/agent/library', bearer=TA); L = json.loads(b)
check('list A shows file', s == 200 and [f['path'] for f in L['files']] == ['Fasteners/M3 bolt.step'] and L['total_files'] == 1, b)
check('list with prefix', [f['path'] for f in json.loads(req('GET', '/api/v1/agent/library?prefix=Fasteners/', bearer=TA)[1])['files']] == ['Fasteners/M3 bolt.step'])
check('checksum mismatch -> 400', req('PUT', '/api/v1/agent/library/files/a.step', bearer=TA, raw=b'abc', headers={'x-cadsi-sha256': '0' * 64})[0] == 400)
s, b, _ = req('GET', '/api/v1/agent/library', bearer=TB); check('B library is empty (isolation)', json.loads(b)['files'] == [], b)
check('B cannot GET A file path (own namespace -> 404)', req('GET', '/api/v1/agent/library/files/Fasteners/M3%20bolt.step', bearer=TB)[0] == 404)
check('B DELETE A path -> 404, A file intact', req('DELETE', '/api/v1/agent/library/files/Fasteners/M3%20bolt.step', bearer=TB)[0] == 404 and req('GET', '/api/v1/agent/library/files/Fasteners/M3%20bolt.step', bearer=TA)[0] == 200)

# --- Path traversal / escape attempts (sent raw, no client normalization) ---
bad = ['/api/v1/agent/library/files/..%2f..%2fcadsi%2fdata%2fcatalog.json', '/api/v1/agent/library/files/%2e%2e/x', '/api/v1/agent/library/files/a/%2E%2E/b',
       '/api/v1/agent/library/files//etc/passwd', '/api/v1/agent/library/files/a%5cb', '/api/v1/agent/library/files/a\\b', '/api/v1/agent/library/files/a/./b',
       '/api/v1/agent/library/files/a//b', '/api/v1/agent/library/files/a%00b', '/api/v1/agent/library/files/' + 'x' * 600, '/api/v1/agent/library/files/C:/x',
       '/api/v1/agent/library/files/../../../cadsi/data/catalog.json', '/api/v1/agent/library/files/a%2fb']
got = [rawpath('GET', p, TA) for p in bad]
res = [r[0] for r in got]
# Paths the URL parser itself collapses out of the agent prefix leave the agent API: with no session they get only the
# static web app page (or 401 / 404), never a library file or CAD data. Everything else is 400.
check('traversal/absolute/encoded paths never return library or CAD data', all(r[0] in (400, 401, 403, 404) or (r[0] == 200 and r[1].lstrip().lower().startswith(b'<!doctype html')) for r in got) and cad_hits() == hits0, list(zip(bad, res)))
check('list prefix traversal -> 400', req('GET', '/api/v1/agent/library?prefix=../', bearer=TA)[0] == 400)
check('list prefix of other account id -> nothing', json.loads(req('GET', '/api/v1/agent/library?prefix=' + me_a['person'] + '/', bearer=TB)[1])['files'] == [])

# --- Size limits ---
c = http.client.HTTPConnection('127.0.0.1', 18798, timeout=30)
big = b'\0' * (33 * 1024 * 1024)
c.putrequest('PUT', '/api/v1/agent/library/files/big.bin'); c.putheader('Authorization', 'Bearer ' + TA); c.putheader('Content-Length', str(len(big))); c.endheaders(); c.send(big)
r = c.getresponse(); check('oversize upload (33 MiB) -> 413', r.status == 413, r.status); c.close()
check('oversize upload not stored', req('GET', '/api/v1/agent/library/files/big.bin', bearer=TA)[0] == 404)
c = http.client.HTTPConnection('127.0.0.1', 18798, timeout=30)
c.putrequest('PUT', '/api/v1/agent/library/files/chunked.bin'); c.putheader('Authorization', 'Bearer ' + TA); c.putheader('Transfer-Encoding', 'chunked'); c.endheaders(); c.send(b'3\r\nabc\r\n0\r\n\r\n')
r = c.getresponse(); check('no Content-Length -> 411', r.status == 411, r.status); c.close()

# --- Never wakes the CAD server ---
check('agent API made zero CAD container requests', cad_hits() == hits0, (hits0, cad_hits()))
check('agent token on CAD /v1 path without a session -> 401 (no CAD)', req('GET', '/v1/documents', bearer=TA)[0] == 401 and cad_hits() == hits0)
check('desktop /api/v1/workspaces rejects agent token (401)', req('GET', '/api/v1/workspaces', jwt='a', bearer=TA)[0] == 401)
check('/storage needs the session', req('GET', '/storage')[0] == 401)

# --- Absorbed-document routes: token only, list/get answer from records and never reach CAD ---
s, b, _ = req('GET', '/api/v1/agent/library/documents', bearer=TA); check('document list -> 200, empty for a library with nothing absorbed', s == 200 and json.loads(b)['documents'] == [] and json.loads(b)['woke_cad'] is False, b)
check('document list without a token -> 401', req('GET', '/api/v1/agent/library/documents')[0] == 401)
check('document list needs no Access and no session, same as files', req('GET', '/api/v1/agent/library/documents', bearer=TB)[0] == 200)
check('document by unknown id -> 404', req('GET', '/api/v1/agent/library/documents/00000000-0000-4000-8000-000000000001', bearer=TA)[0] == 404)
check('rename/move/delete of an unknown id -> 404', all(req(m, '/api/v1/agent/library/documents/00000000-0000-4000-8000-000000000001' + sfx, bearer=TA, body={'name': 'x', 'folder_id': None} if m == 'POST' else None)[0] == 404 for m, sfx in [('POST', '/rename'), ('POST', '/move'), ('DELETE', '')]))
s, b, _ = req('PUT', '/api/v1/agent/library/files/Receipts/part.step', bearer=TA, raw=b'SOLIDS=1', headers={'content-type': 'application/step'})
rj = json.loads(b); check('PUT 201 keeps its fields and adds an absorb receipt (pending, no document invented)', s == 201 and rj['path'] == 'Receipts/part.step' and rj['absorb']['status'] == 'pending' and rj['absorb']['document'] is None and rj['absorb']['woke_cad'] is False, b)
s, b, _ = req('PUT', '/api/v1/agent/library/files/Receipts/notes.txt', bearer=TA, raw=b'hi', headers={'content-type': 'text/plain'})
check('PUT of a non-STEP file says it is not absorbed and why', s == 201 and json.loads(b)['absorb']['status'] == 'not_absorbed' and json.loads(b)['absorb']['reason'], b)
s, b, _ = req('GET', '/api/v1/agent/library/documents?path=Receipts/part.step', bearer=TA); check('documents?path= repeats the receipt', s == 200 and json.loads(b)['file']['absorb']['status'] == 'pending', b)
check('links/resolve and document source need a token', req('POST', '/api/v1/agent/library/links/resolve', body={'names': ['x']})[0] == 401 and req('GET', '/api/v1/agent/library/documents/00000000-0000-4000-8000-000000000001/source')[0] == 401)
check('source / revisions of an unknown id -> 404 without CAD', req('GET', '/api/v1/agent/library/documents/00000000-0000-4000-8000-000000000001/source', bearer=TA)[0] == 404 and req('POST', '/api/v1/agent/library/documents/00000000-0000-4000-8000-000000000001/revisions', bearer=TA, body={'source': {'code': 'x'}})[0] == 404)
# STE-47: source uploads wait for an explicit absorb; refusals before CAD never wake it
s, b, _ = req('PUT', '/api/v1/agent/library/files/Src/Bracket/main.py', bearer=TA, raw=b'from steve import Model\nmodel = Model()\nresult = model.result()\n', headers={'content-type': 'text/x-python'})
check('PUT of Design/Part source -> 201 with awaiting_absorb receipt and how to absorb it', s == 201 and json.loads(b)['absorb']['status'] == 'awaiting_absorb' and json.loads(b)['absorb']['absorb_with']['body'] == {'folder': 'Src/Bracket'}, b)
check('POST documents / absorb need a token', req('POST', '/api/v1/agent/library/documents', body={'name': 'x'})[0] == 401 and req('POST', '/api/v1/agent/library/absorb', body={'folder': 'Src/Bracket'})[0] == 401)
s, b, _ = req('POST', '/api/v1/agent/library/documents', bearer=TA, body={'name': 'Bad', 'source': {'code': 'import os\nresult = 1\n', 'files': {'Notes.txt': 'x', 'model.py': 'y'}}})
check('POST documents with files the engine does not read -> 422 with every problem, before CAD (STE-53: imports are the engine\'s call)', s == 422 and json.loads(b)['detail']['code'] == 'source_rejected' and sorted(p['file'] for p in json.loads(b)['detail']['problems']) == ['Notes.txt', 'model.py'], b)
check('absorb of a missing folder -> 404; bad body -> 400', req('POST', '/api/v1/agent/library/absorb', bearer=TA, body={'folder': 'Src/None'})[0] == 404 and req('POST', '/api/v1/agent/library/absorb', bearer=TA, body={})[0] == 400)
check('document routes made zero CAD container requests', cad_hits() == hits0, (hits0, cad_hits()))

# --- Delete + revoke ---
check('DELETE file -> 204', req('DELETE', '/api/v1/agent/library/files/Fasteners/M3%20bolt.step', bearer=TA)[0] == 204)
check('GET after delete -> 404', req('GET', '/api/v1/agent/library/files/Fasteners/M3%20bolt.step', bearer=TA)[0] == 404)
check('revoke A -> 204', req('DELETE', '/v1/auth/agent-tokens/' + ma['id'], jwt='a')[0] == 204)
s, b, _ = req('GET', '/api/v1/agent/library', bearer=TA); check('revoked token -> 401 invalid_token', s == 401 and code(b) == 'invalid_token', b)
lst = json.loads(req('GET', '/v1/auth/agent-tokens', jwt='a')[1])['tokens']; check('list shows revoked', lst[0]['revoked_at'] and not lst[0]['active'], lst)
check('B token still works', req('GET', '/api/v1/agent/library', bearer=TB)[0] == 200)
check('still zero CAD hits from agent paths', cad_hits() == hits0)

# --- CAD needs the session (fake container counts hits); Access is not used ---
check('CAD /v1 without Access or session -> 401', req('GET', '/v1/documents')[0] == 401)
before = cad_hits(); s, b, _ = req('GET', '/v1/documents', jwt='a', nosession=True); check('CAD /v1 with Access JWT only -> 401, CAD not reached', s == 401 and cad_hits() == before, (s, b[:120]))
s, b, _ = req('GET', '/v1/documents', jwt='a'); check('CAD /v1 with Access JWT and session reaches CAD', s == 200 and cad_hits() > before, (s, b[:120]))
check('mint page needs the session', req('GET', '/agent-tokens', jwt='a')[0] == 200 and req('GET', '/agent-tokens')[0] == 401)
s, b, _ = req('GET', '/agent-tokens', jwt='a'); page = b.decode()
check('page lists JSON-minted token without script', 'Test agent A' in page and '<script' not in page and 'id="copy-token"' not in page and TA not in page, s)
check('copy script without a session -> 401', req('GET', '/agent-tokens-copy.js')[0] == 401)
s, b, h = req('GET', '/agent-tokens-copy.js', jwt='a'); js = b.decode(); ctype = (h.get('content-type') or h.get('Content-Type') or '')
check('copy script served behind Access, no secret', s == 200 and 'javascript' in ctype and 'agent-token-secret' in js and 'copy-token' in js and 'cadsi_ag_' not in js, s)
form = urllib.parse.urlencode({'action': 'create', 'label': 'Form agent A', 'days': '30'}).encode()
fh = {'content-type': 'application/x-www-form-urlencoded'}
s, b, _ = req('POST', '/agent-tokens', jwt='a', origin='https://evil.example', raw=form, headers=fh)
check('page form cross-site -> 403', s == 403, s)
s, b, _ = req('POST', '/agent-tokens', jwt='a', origin='null', raw=form, headers={**fh, 'sec-fetch-site': 'cross-site'})
check('page form Origin null + cross-site -> 403', s == 403, s)
s, b, _ = req('POST', '/agent-tokens', jwt='a', origin='null', raw=urllib.parse.urlencode({'action': 'create', 'label': 'Opaque origin agent', 'days': '30'}).encode(), headers={**fh, 'sec-fetch-site': 'same-origin'})
page = b.decode()
m = re.search(r'cadsi_ag_[A-Za-z0-9_-]+', page)
TO = m.group(0) if m else ''
check('page form Origin null + same-origin creates and lists', s == 200 and 'Opaque origin agent' in page and TO.startswith('cadsi_ag_') and page.count(TO) == 1, s)
oid = [t['id'] for t in json.loads(req('GET', '/v1/auth/agent-tokens', jwt='a')[1])['tokens'] if t['label'] == 'Opaque origin agent'][0]
s, b, _ = req('POST', '/agent-tokens', jwt='a', origin='null', raw=urllib.parse.urlencode({'action': 'revoke', 'id': oid}).encode(), headers={**fh, 'sec-fetch-site': 'same-origin'})
check('page form Origin null revoke works', s == 200 and 'Revoked.' in b.decode() and req('GET', '/api/v1/agent/library', bearer=TO)[0] == 401, s)
s, b, _ = req('POST', '/agent-tokens', jwt='a', raw=form, headers=fh)
page = b.decode()
m = re.search(r'cadsi_ag_[A-Za-z0-9_-]+', page)
TF = m.group(0) if m else ''
check('page form create -> 200, secret once, row listed', s == 200 and TF.startswith('cadsi_ag_') and len(TF) == 52 and 'Form agent A' in page and page.count(TF) == 1, s)
check('create page has copy icon and external script only', 'id="copy-token"' in page and 'id="agent-token-secret"' in page and 'href="#agent-token-secret"' in page and 'src="/agent-tokens-copy.js"' in page and 'agent-tokens-copy.js?' not in page and 'Label, e.g. Agent01' in page, s)
s, b, _ = req('GET', '/agent-tokens', jwt='b'); check('page B does not list A form token', 'Form agent A' not in b.decode() and TF not in b.decode(), b[:200])
s, b, _ = req('GET', '/agent-tokens', jwt='a'); page = b.decode()
check('reload lists form token, secret gone', s == 200 and 'Form agent A' in page and TF not in page and '<script' not in page and 'id="copy-token"' not in page, s)
fid = [t['id'] for t in json.loads(req('GET', '/v1/auth/agent-tokens', jwt='a')[1])['tokens'] if t['label'] == 'Form agent A'][0]
s, b, _ = req('POST', '/agent-tokens', jwt='a', raw=urllib.parse.urlencode({'action': 'revoke', 'id': fid}).encode(), headers=fh)
page = b.decode()
check('page form revoke lists it as revoked', s == 200 and 'Revoked.' in page and 'Form agent A' in page, page[:240])
check('revoked form token -> 401 on agent API', req('GET', '/api/v1/agent/library', bearer=TF)[0] == 401)
check('B upload kept for R2 key inspection', req('PUT', '/api/v1/agent/library/files/Keep/part.step', bearer=TB, raw=b'keep')[0] == 201)
# --- File → Libraries: the Access person's own agent library (/studio/library), read by the web app ---
s, b, _ = req('POST', '/v1/auth/agent-tokens', {'label': 'Libraries agent A', 'expires_in_days': 1}, jwt='a'); TL = json.loads(b).get('token', '')
check('mint A token for Libraries test', s == 201 and TL.startswith('cadsi_ag_'), s)
lh0 = cad_hits()
step = b'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n'
s, _, _ = req('PUT', '/api/v1/agent/library/files/Agent%20parts/bracket.step', bearer=TL, raw=step, headers={'content-type': 'model/step'})
check('agent PUT Agent parts/bracket.step -> 201', s == 201, s)
s, b, h = req('GET', '/studio/library', jwt='a'); h = {k.lower(): v for k, v in h.items()}; LA = json.loads(b) if s == 200 else {}
check('Libraries list (Access A) shows the agent upload', s == 200 and 'Agent parts/bracket.step' in [f['path'] for f in LA.get('files', [])], (s, b[:200]))
check('Libraries list is JSON, no-store, same-origin resource', 'application/json' in h.get('content-type', '') and h.get('cache-control') == 'no-store' and h.get('cross-origin-resource-policy') == 'same-origin', h)
s, b, _ = req('GET', '/studio/library', jwt='b'); LB = json.loads(b) if s == 200 else {}
check('Libraries list (Access B) does not show A upload', s == 200 and 'Agent parts/bracket.step' not in [f['path'] for f in LB.get('files', [])] and 'Agent parts' not in b.decode(), (s, b[:200]))
check('Libraries list (Access B) shows B own upload', s == 200 and 'Keep/part.step' in [f['path'] for f in LB.get('files', [])], b[:200])
check('Libraries list (Access A) does not show B upload', 'Keep/part.step' not in [f['path'] for f in LA.get('files', [])])
check('Libraries list with prefix', [f['path'] for f in json.loads(req('GET', '/studio/library?prefix=Agent%20parts/', jwt='a')[1])['files']] == ['Agent parts/bracket.step'])
s, b, h = req('GET', '/studio/library/files/Agent%20parts/bracket.step', jwt='a'); h = {k.lower(): v for k, v in h.items()}
check('Libraries file GET (A): download turned off (exports_off 403, no bytes)', s == 403 and step not in b and b'exports_off' in b, s)
hh = {k.lower(): v for k, v in req('HEAD', '/studio/library/files/Agent%20parts/bracket.step', jwt='a')[2].items()}
check('Libraries file HEAD (Access A) -> 200 with sha256', hh.get('x-cadsi-sha256') == hashlib.sha256(step).hexdigest())
check('Libraries file GET (Access B) of A path -> 404', req('GET', '/studio/library/files/Agent%20parts/bracket.step', jwt='b')[0] == 404)
check('Libraries without a session -> 401', req('GET', '/studio/library')[0] == 401)
check('Libraries with agent token only (no session) -> 401', req('GET', '/studio/library', bearer=TL)[0] == 401)
check('Libraries with Access but no session -> 401', req('GET', '/studio/library', jwt='a', nosession=True)[0] == 401)
check('Libraries with JWT without email -> 401', req('GET', '/studio/library', jwt='noemail')[0] == 401)
check('Libraries cross-site fetch -> 403', req('GET', '/studio/library', jwt='a', headers={'sec-fetch-site': 'cross-site'})[0] == 403)
check('Libraries file cross-site fetch -> 403', req('GET', '/studio/library/files/Agent%20parts/bracket.step', jwt='a', headers={'sec-fetch-site': 'cross-site'})[0] == 403)
check('Libraries is read-only: PUT -> 405', req('PUT', '/studio/library/files/x.step', jwt='a', raw=b'x')[0] == 405)
check('Libraries is read-only: DELETE -> 405, file kept', req('DELETE', '/studio/library/files/Agent%20parts/bracket.step', jwt='a')[0] == 405 and req('HEAD', '/studio/library/files/Agent%20parts/bracket.step', jwt='a')[0] == 200)
def rawaccess(path):
    c = http.client.HTTPConnection('127.0.0.1', 18798, timeout=30)
    c.putrequest('GET', path, skip_accept_encoding=True); c.putheader('Cf-Access-Jwt-Assertion', J['a']); c.putheader('Cookie', SESS['a']); c.endheaders()
    r = c.getresponse(); return r.status, r.read()
# B's file, reached from A's library by traversal, must never come back. The runtime may resolve dot segments itself
# (then it is a path inside A's library and not found); otherwise the Worker refuses it.
trav = ['/studio/library/files/../x', '/studio/library/files/a/../../' + 'x', '/studio/library/files/a/%2e%2e/b', '/studio/library/files/a%2Fb', '/studio/library/files/a%5Cb', '/studio/library/files/%2e%2e/%2e%2e/' + 'x']
res = [rawaccess(p) for p in trav]
# A path that resolves above /studio/library/ leaves this route entirely (the web app's index page answers).
ok = lambda r: (r[0] in (400, 404) and b'"detail"' in r[1]) or (r[0] == 200 and r[1].lstrip().lower().startswith(b'<!doctype html'))
check('Libraries path traversal with Access never serves a library file', all(ok(r) and r[1] not in (b'keep', step) for r in res), [r[0] for r in res])
check('Libraries prefix traversal -> 400', req('GET', '/studio/library?prefix=../', jwt='a')[0] == 400)
check('File → Libraries list/download made zero CAD container requests', cad_hits() == lh0, (lh0, cad_hits()))
s, b, h = req('GET', '/', jwt='a'); check('web app still served', s == 200 and b'<div' in b, s)
js = [m for m in re.findall(rb'/assets/[A-Za-z0-9_.-]+\.js', b)]
check('served web app reads /studio/library', any(b'/studio/library' in req('GET', m.decode(), jwt='a')[1] for m in js), js[:3])
print('FAILURES:', fails); sys.exit(1 if fails else 0)
