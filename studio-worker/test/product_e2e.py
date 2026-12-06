"""Local Product test (wrangler dev on 127.0.0.1:18820, fake CAD server share-fakes.mjs, fake mail in memory).
Never touches production and never uses a live token: the agent token here is minted on the local Worker.
Proves: a Product is created like a document, only in the top folder of a library and only one there (create, move,
restore); folder changes that would leave a Product where it can't be are refused before CAD sees them (library flag
off, delete, moving into another library, marking a folder above it a library); opening and listing never reach the
CAD server; the docs open through a sandboxed view address; revisions; Trash; Reviewer read-only (403 on changes);
someone with no access gets 404; exports are off. Leaves /tmp/cadsi-producttest.json for product_browser.mjs."""
import hashlib, json, sys, urllib.request, urllib.error
from session import sign_in
BASE = 'http://127.0.0.1:18820'
FAKE = 'http://127.0.0.1:18095'
P = '/studio/products'
fails = 0
def check(name, ok, info=''):
    global fails
    if not ok: fails += 1
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{str(info)[:400]}]' if info != '' and not ok else ''))
def req(method, path, body=None, cookie=None, token=None, origin=BASE, base=BASE):
    h = {}
    if cookie: h['Cookie'] = cookie
    if token: h['Authorization'] = 'Bearer ' + token
    if origin: h['origin'] = origin
    data = None
    if body is not None: data = json.dumps(body).encode(); h['content-type'] = 'application/json'
    r = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=120) as a: return a.status, a.read(), a.headers
    except urllib.error.HTTPError as e: return e.code, e.read(), e.headers
def js(*a, **k):
    s, b, h = req(*a, **k)
    try: return s, json.loads(b)
    except Exception: return s, None
def fake(method, path, body=None): return js(method, path, body, origin=None, base=FAKE)[1]
def code(b): return ((b or {}).get('detail') or {}).get('code') if isinstance((b or {}).get('detail'), dict) else None
def hits(): return fake('GET', '/__count')['hits']

fake('GET', '/__reset')
folder = lambda name, parent=None: fake('POST', '/v1/folders', {'name': name, 'parent_id': parent})['id']
LIB, LIB2, PLAIN = folder('Agent library'), folder('Second library'), folder('Plain folder')
LIBSUB, LIBSUBLIB = folder('Parts', LIB), folder('Nested library', LIB)
for f in (LIB, LIB2, LIBSUBLIB): fake('POST', f'/v1/folders/{f}', {'library': True})
doc = lambda name, kind, f: fake('POST', '/v1/documents', {'name': name, 'kind': kind, 'folder_id': f})['id']
DESIGN = doc('Rail Assembly', 'design', LIB)
PART = doc('Rail bracket', 'part', LIBSUB)
LOOSE = doc('Loose part', 'part', PLAIN)
GONE = doc('Old design', 'design', LIB); fake('POST', '/v1/trash', {'ids': [GONE]})

O, R, E, N = 'owner@example.invalid', 'reviewer@example.invalid', 'editor@example.invalid', 'newcomer@example.invalid'
CO = sign_in(BASE, O, '')
TO = js('POST', '/v1/auth/agent-tokens', {'label': 'product test'}, cookie=CO)[1]['token']
s, b = js('PUT', f'/studio/folders/{LIB}/share', {'members': [{'email': R, 'role': 'reviewer'}, {'email': E, 'role': 'editor'}]}, cookie=CO); assert s == 200, (s, b)
CR, CE, CN = sign_in(BASE, R, ''), sign_in(BASE, E, ''), sign_in(BASE, N, '')
SITE = {'index.html': '<!doctype html><html><head><title>Site home</title></head><body><nav><a href="/about.html">About</a></nav><h1 id="home">Pod site</h1></body></html>',
        'about.html': '<!doctype html><html><head><title>About</title></head><body><nav><a href="/index.html">Home</a></nav><h1 id="about">About the pod</h1></body></html>'}
s, b = js('POST', '/api/v1/agent/library/pages', {'name': 'Site Home', 'files': SITE, 'folder_id': LIB}, token=TO); assert s == 201, (s, b)
DOCS = b['page_doc']['id']

# ---- Session only, same-origin ----
check('no session -> 401', req('GET', P, origin=None)[0] == 401)
check('agent token is not a session -> 401', req('GET', P, token=TO, origin=None)[0] == 401)
check('cross-site create refused (403)', js('POST', P, {'name': 'X', 'folder_id': LIB, 'design_ids': [DESIGN]}, cookie=CO, origin='https://evil.example')[0] == 403)

# ---- Where a Product may be: only a library's top folder, one per library ----
s, b = js('POST', P, {'name': 'Pod', 'folder_id': PLAIN, 'design_ids': [DESIGN]}, cookie=CO); check('plain folder refused (422 not_a_library)', s == 422 and code(b) == 'not_a_library', b)
s, b = js('POST', P, {'name': 'Pod', 'folder_id': LIBSUB, 'design_ids': [DESIGN]}, cookie=CO); check('subfolder of a library refused (422 not_a_library)', s == 422 and code(b) == 'not_a_library', b)
s, b = js('POST', P, {'name': 'Pod', 'folder_id': LIBSUBLIB, 'design_ids': [DESIGN]}, cookie=CO); check('a library inside a library refused (422 inside_a_library)', s == 422 and code(b) == 'inside_a_library', b)
s, b = js('POST', P, {'name': 'Pod', 'design_ids': [DESIGN]}, cookie=CO); check('no folder refused (400)', s == 400, b)
s, b = js('POST', P, {'name': 'Pod', 'folder_id': LIB, 'design_ids': [GONE]}, cookie=CO); check('a Design in Trash refused (422)', s == 422 and code(b) == 'unknown_document', b)
s, b = js('POST', P, {'name': 'Pod', 'folder_id': LIB, 'design_ids': [DESIGN], 'docs_ids': ['pgd_' + 'x' * 24]}, cookie=CO); check('unknown docs refused (422)', s == 422 and code(b) == 'unknown_docs', b)
check('nothing was created by the refusals', js('GET', P, cookie=CO)[1]['products'] == [])
s, b = js('POST', P, {'name': 'Pod', 'folder_id': LIB, 'design_ids': [DESIGN], 'docs_ids': [DOCS]}, cookie=CO)
check('create a Product in the library top folder (201, revision 1, kind product)', s == 201 and b['product']['kind'] == 'product' and b['product']['revision'] == 1 and b['product']['designs'] == [{'id': DESIGN, 'name': 'Rail Assembly', 'kind': 'design'}] and b['product']['docs'][0]['name'] == 'Site Home', b)
PID = b['product']['id']
s, b = js('POST', P, {'name': 'Pod 2', 'folder_id': LIB, 'design_ids': [DESIGN]}, cookie=CO); check('a second Product in the same library refused (409 library_has_product)', s == 409 and code(b) == 'library_has_product', b)
s, b = js('POST', P, {'name': 'Pod 2', 'folder_id': LIB, 'design_ids': [DESIGN]}, cookie=CE); check('an Editor of the library also gets 409 (one per library, any account)', s == 409 and code(b) == 'library_has_product', b)
s, b = js('POST', P, {'name': 'Pod', 'folder_id': LIB2, 'design_ids': [LOOSE]}, cookie=CO); check('same name twice refused (409 name_taken)', s == 409 and code(b) == 'name_taken', b)
s, b = js('POST', P, {'name': 'Second', 'folder_id': LIB2, 'design_ids': [LOOSE]}, cookie=CO); check('another library can have its own Product', s == 201, b)
P2 = b['product']['id']
s, b = js('POST', P, {'name': 'Mine', 'folder_id': LIB, 'design_ids': [DESIGN]}, cookie=CR); check('Reviewer of the library cannot create (403)', s == 403 and code(b) == 'reviewer', b)
s, b = js('POST', P, {'name': 'Mine', 'folder_id': LIB, 'design_ids': []}, cookie=CN); check('no access: same 404 as no folder', s == 404 and code(b) == 'no_such_folder', b)

# ---- Opening and listing never reach the CAD server ----
before = hits()
s, b = js('GET', P, cookie=CO); listed = b['products']
s2, o = js('POST', f'{P}/{PID}/open', cookie=CO)
s3, g = js('GET', f'{P}/{PID}', cookie=CO)
check('list, open and read reach the CAD server 0 times', hits() == before, (before, hits()))
check('list shows both Products with their folder', s == 200 and sorted(x['name'] for x in listed) == ['Pod', 'Second'] and {x['id']: x['folder_id'] for x in listed}[PID] == LIB, listed)
check('open returns the Product and a view address for its docs', s2 == 200 and o['product']['id'] == PID and o['docs']['url'].startswith('/studio/page-view/') and o['docs']['name'] == 'Site Home', o)
s, page, h = req('GET', o['docs']['url'], origin=None)
check('the docs are served sandboxed (CSP sandbox allow-scripts)', s == 200 and b'Pod site' in page and 'sandbox allow-scripts' in (h.get('content-security-policy') or ''), (s, h.get('content-security-policy')))
s, page, h = req('GET', o['docs']['root'] + 'about.html', origin=None); check("the site's own links resolve inside the docs", s == 200 and b'About the pod' in page, s)
check('read shows revision history', s3 == 200 and [r['revision'] for r in g['product']['revisions']] == [1], g)

# ---- Revisions, move ----
s, b = js('POST', f'{P}/{PID}/revisions', {'name': 'Next Gen Pod', 'expected_revision': 1}, cookie=CO); check('rename is a new revision (2)', s == 200 and b['product']['revision'] == 2 and b['product']['name'] == 'Next Gen Pod', b)
s, b = js('POST', f'{P}/{PID}/revisions', {'name': 'X', 'expected_revision': 1}, cookie=CO); check('stale expected_revision -> 409 changed', s == 409 and code(b) == 'changed', b)
s, b = js('POST', f'{P}/{PID}/revisions', {'design_ids': [DESIGN, PART]}, cookie=CO); check('holds a Design and a Part (revision 3)', s == 200 and b['product']['revision'] == 3 and len(b['product']['designs']) == 2, b)
s, b = js('POST', f'{P}/{PID}/move', {'folder_id': LIB2}, cookie=CO); check('move into a library that has a Product refused (409)', s == 409 and code(b) == 'library_has_product', b)
s, b = js('POST', f'{P}/{PID}/move', {'folder_id': LIBSUB}, cookie=CO); check('move into a subfolder of a library refused (422)', s == 422 and code(b) == 'not_a_library', b)
s, b = js('POST', f'{P}/{PID}/move', {'folder_id': PLAIN}, cookie=CO); check('move into a plain folder refused (422)', s == 422 and code(b) == 'not_a_library', b)
check('still in its library after refused moves', js('GET', f'{P}/{PID}', cookie=CO)[1]['product']['folder_id'] == LIB)

# ---- Folder changes that would break the rule are refused before CAD sees them ----
before = hits()
s, b = js('POST', f'/v1/folders/{LIB}', {'library': False}, cookie=CO); check('turning the library flag off refused (409 product_rule)', s == 409 and code(b) == 'product_rule', b)
s, b = js('DELETE', f'/v1/folders/{LIB}?contents=up', cookie=CO); check('deleting the folder that holds the Product refused (409)', s == 409 and code(b) == 'product_rule', b)
s, b = js('POST', f'/v1/folders/{LIB}', {'parent_id': LIB2}, cookie=CO); check('moving the library into another library refused (409)', s == 409 and code(b) == 'product_rule', b)
f = {x['id']: x for x in fake('GET', '/v1/folders')['folders']}
check('the library is unchanged', f[LIB]['library'] is True and f[LIB]['parent_id'] is None, f[LIB])
s, b = js('POST', f'/v1/folders/{LIB2}', {'parent_id': PLAIN}, cookie=CO); check('moving a library into a plain folder is fine', s == 200, b)
s, b = js('POST', f'/v1/folders/{PLAIN}', {'library': True}, cookie=CO); check('marking a folder above a Product library as a library refused (409)', s == 409 and code(b) == 'product_rule', b)
s, b = js('POST', f'/v1/folders/{LIB}', {'name': 'Agent library (renamed)'}, cookie=CO); check('renaming the library is fine', s == 200, b)
s, b = js('POST', f'/v1/folders/{LIB}', {'library': False}, cookie=CR); check('Reviewer turning it off: 403 reviewer (share rules first)', s == 403, b)

# ---- Trash and restore ----
s, b = js('POST', f'{P}/{P2}/trash', cookie=CO); check('owner moves a Product to Trash', s == 200 and b['state'] == 'in_trash', b)
s, b = js('POST', f'/v1/folders/{LIB2}', {'library': False}, cookie=CO); check('with its Product in Trash, the library flag can go off', s == 200, b)
s, b = js('POST', f'{P}/{P2}/restore', cookie=CO); check('restore where it is no longer a library refused (409 product_rule)', s == 409 and code(b) == 'product_rule', b)
js('POST', f'/v1/folders/{LIB2}', {'library': True}, cookie=CO)
s, b = js('POST', f'{P}/{P2}/restore', cookie=CO); check('restore once it is a library again', s == 200 and b['state'] == 'present', b)
js('POST', f'{P}/{P2}/trash', cookie=CO)
s, b = js('POST', f'{P}/{P2}/move', {'folder_id': LIB}, cookie=CO); check('a Product in Trash cannot be moved (409 in_trash)', s == 409 and code(b) == 'in_trash', b)
s, b = js('POST', P, {'name': 'Replacement', 'folder_id': LIB2, 'design_ids': [LOOSE]}, cookie=CO); check('a Product in Trash does not take the library', s == 201, b)
s, b = js('POST', f'{P}/{P2}/restore', cookie=CO); check('restoring it then refused (409 library_has_product)', s == 409 and code(b) == 'library_has_product', b)

# ---- Reviewer: view only. No access: 404. Exports off. ----
s, b = js('GET', P, cookie=CR); mine = [x for x in b['products'] if x['id'] == PID]
check('Reviewer sees the Product in the shared library as reviewer', s == 200 and mine and mine[0]['role'] == 'reviewer' and all(x['id'] == PID for x in b['products']), b)
s, b = js('POST', f'{P}/{PID}/open', cookie=CR); check('Reviewer can open it (docs view address)', s == 200 and b['docs']['url'].startswith('/studio/page-view/'), b)
for path, body in ((f'{P}/{PID}/revisions', {'name': 'R'}), (f'{P}/{PID}/move', {'folder_id': LIB2}), (f'{P}/{PID}/trash', {})):
    s, b = js('POST', path, body, cookie=CR); check(f'Reviewer {path.rsplit("/", 1)[1]} -> 403', s == 403 and code(b) == 'reviewer', b)
s, b = js('POST', f'{P}/{PID}/revisions', {'name': 'Next Gen Pod', 'docs_ids': [DOCS]}, cookie=CE); check('Editor may change it', s == 200, b)
s, b = js('POST', f'{P}/{PID}/trash', cookie=CE); check('only the owner moves it to Trash (403 for an Editor)', s == 403, b)
check('no access: GET 404', js('GET', f'{P}/{PID}', cookie=CN)[0] == 404)
check('no access: open 404', js('POST', f'{P}/{PID}/open', cookie=CN)[0] == 404)
check('no access: not in the list', js('GET', P, cookie=CN)[1]['products'] == [])
check('unknown id: 404', js('GET', f'{P}/prd_' + 'a' * 24, cookie=CO)[0] == 404)
for x in ('export', 'package', 'share', 'download', 'step'):
    s, b = js('POST', f'{P}/{PID}/{x}', cookie=CO); check(f'{x} -> 403 exports_off', s == 403 and code(b) == 'exports_off', b)
check('page docs routes still answer', js('GET', '/studio/pages', cookie=CO)[0] == 200)

json.dump({'base': BASE, 'cookie': CO, 'product': PID, 'design': DESIGN, 'part': PART, 'loose': LOOSE, 'lib': LIB}, open('/tmp/cadsi-producttest.json', 'w'))
print(f'FAILED {fails}' if fails else 'ALL PASSED')
sys.exit(1 if fails else 0)
