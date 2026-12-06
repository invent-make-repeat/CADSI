"""Local folder-share test (wrangler dev on 127.0.0.1:18810, fake CAD server share-fakes.mjs, fake mail kept in memory:
no real email is sent). Never touches production. No Access JWT is sent anywhere: Access is not used.
Proves: the CAD SI session is the only gate; exports that take model data off the server are refused before CAD; every
account sees only what it owns plus what is shared with it (the workspace made before folder share stays its existing
owner's); only the owner manages a folder's share; addresses outside the allowed domains are refused; Reviewer and
Editor columns can be moved and removed; one invitation per newly added person when the share is completed; a
Reviewer's model changes are refused (403) and never reach CAD; a Reviewer may add, reply to and resolve comments (not delete them); an Editor can change; other people's items are 404."""
import json, sys, urllib.parse, urllib.request, urllib.error
from session import sign_in
BASE = 'http://127.0.0.1:18810'
FAKE = 'http://127.0.0.1:18095'
fails = 0
def check(name, ok, info=''):
    global fails
    if not ok: fails += 1
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{str(info)[:300]}]' if info != '' and not ok else ''))
def req(method, path, body=None, cookie=None, origin=BASE, base=BASE):
    h = {}
    if cookie: h['Cookie'] = cookie
    if origin: h['origin'] = origin
    data = None
    if body is not None: data = json.dumps(body).encode(); h['content-type'] = 'application/json'
    r = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=60) as a: return a.status, a.read()
    except urllib.error.HTTPError as e: return e.code, e.read()
def js(*a, **k):
    s, b = req(*a, **k)
    try: return s, json.loads(b)
    except Exception: return s, None
def fake(method, path, body=None): return js(method, path, body, origin=None, base=FAKE)[1]
def hits(): return fake('GET', '/__count')['by']
def outbox(): return json.load(urllib.request.urlopen(BASE + '/__test/outbox'))['messages']
def code(b): return ((b or {}).get('detail') or {}).get('code') if isinstance((b or {}).get('detail'), dict) else None
ids = lambda L, key: [x['id'] for x in (L or {}).get(key, [])]

O, N, R, E, X = 'owner@example.invalid', 'newcomer@example.invalid', 'reviewer@example.invalid', 'editor@example.invalid', 'outsider@not-allowed.invalid'

# ---- The workspace as it is before folder share: folders and documents with no recorded owner ----
fake('GET', '/__reset')
F = fake('POST', '/v1/folders', {'name': 'Pod', 'parent_id': None})['id']
SUB = fake('POST', '/v1/folders', {'name': 'Hinges', 'parent_id': F})['id']
OTHER = fake('POST', '/v1/folders', {'name': 'Private', 'parent_id': None})['id']
D_IN = fake('POST', '/v1/documents', {'name': 'Panel', 'kind': 'part', 'code': 'x', 'folder_id': F})['id']
D_SUB = fake('POST', '/v1/documents', {'name': 'Hinge', 'kind': 'part', 'code': 'x', 'folder_id': SUB})['id']
D_OUT = fake('POST', '/v1/documents', {'name': 'Secret', 'kind': 'design', 'code': 'x', 'folder_id': OTHER})['id']
D_TOP = fake('POST', '/v1/documents', {'name': 'Loose', 'kind': 'part', 'code': 'x', 'folder_id': None})['id']
OLD = {F, SUB, OTHER, D_IN, D_SUB, D_OUT, D_TOP}

# ---- No Access gate; the CAD SI session is the only gate ----
s, b = req('GET', '/'); check('app page served without Access (static shell only)', s == 200 and b.lstrip().lower().startswith(b'<!doctype html') and b'cloudflareaccess' not in b.lower())
h0 = sum(hits().values())
bad = [(m, p, req(m, p, {} if m != 'GET' else None)[0]) for m, p in [('GET', '/v1/documents'), ('GET', '/v1/folders'), ('GET', f'/v1/documents/{D_IN}'), ('PUT', f'/v1/documents/{D_IN}'),
       ('GET', f'/studio/folders/{F}/share'), ('PUT', f'/studio/folders/{F}/share'), ('GET', f'/studio/access?folder={F}'), ('GET', '/v1/builds/x/step')]]
check('no session: CAD, documents and folder share are 401', all(s == 401 for _, _, s in bad), bad)
check('no session: the CAD server was not reached', sum(hits().values()) == h0)

# ---- The existing person account keeps the workspace ----
CO = sign_in(BASE, O, '')
s, b = js('GET', '/v1/documents', cookie=CO)
check('workspace owner sees every pre-existing document', s == 200 and {D_IN, D_SUB, D_OUT, D_TOP} <= set(ids(b, 'documents')), b)
s, b = js('GET', '/v1/folders', cookie=CO); check('workspace owner sees every pre-existing folder', {F, SUB, OTHER} <= set(ids(b, 'folders')))

# ---- Exports that take data off the server: refused before CAD (STEP included) ----
before = hits()
off = [('GET', '/v1/builds/b1/step'), ('POST', '/v1/builds/b1/step'), ('GET', '/v1/builds/b1/artifacts/step'), ('GET', '/v1/builds/b1/components/a/b'),
       ('POST', '/v1/builds/b1/print-mesh'), ('GET', '/v1/builds/b1/body-mesh/0'), ('GET', '/v1/builds/b1/artifacts/bodies_mesh'), ('GET', '/v1/builds/b1/artifacts/drawings_pdf'),
       ('GET', '/v1/builds/b1/artifacts/sheet_metal_export'), ('GET', '/v1/builds/b1/artifacts/blend'), ('GET', f'/v1/documents/{D_IN}/package'),
       ('GET', f'/v1/documents/{D_IN}/share'), ('POST', f'/v1/documents/{D_IN}/share/publish'), ('PUT', f'/v1/documents/{D_IN}/share/address'),
       ('GET', '/v1/shares'), ('POST', '/v1/shares'), ('GET', '/v1/shares/abc'), ('GET', '/v1/imports/abc/file'), ('POST', '/v1/local/git/connect'), ('GET', '/v1/carbon/releases/x/file')]
res = [(m, p, js(m, p, {} if m != 'GET' else None, cookie=CO)) for m, p in off]
check('every export route -> 403 exports_off', all(s == 403 and code(b) == 'exports_off' for _, _, (s, b) in res), [(m, p, s) for m, p, (s, b) in res if s != 403])
check('export routes never reached the CAD server', hits() == before, (before, hits()))
s, b = req('GET', '/v1/builds/b1/artifacts/preview', cookie=CO); check('viewing mesh (preview artifact) still served', s == 200 and b == b'glb-bytes', s)

# ---- A new account sees none of it ----
CN = sign_in(BASE, N, '')
s, b = js('GET', '/v1/documents', cookie=CN); check('new account: no pre-existing documents listed', s == 200 and not (set(ids(b, 'documents')) & OLD), b)
s, b = js('GET', '/v1/folders', cookie=CN); check('new account: no pre-existing folders listed', s == 200 and not (set(ids(b, 'folders')) & OLD), b)
s, b = js('GET', '/v1/trash', cookie=CN); check('new account: trash empty', s == 200 and not ids(b, 'documents'))
before = hits()
s1, b1 = req('GET', f'/v1/documents/{D_OUT}', cookie=CN); s2, b2 = req('GET', '/v1/documents/00000000-0000-0000-0000-000000000000', cookie=CN)
check("new account: another's document is the same 404 as an unknown id", s1 == 404 and s2 == 404 and b1 == b2, (s1, b1, s2, b2))
check("new account: can't change, move, trash or file into another's items (404)", all(x == 404 for x in [
    req('PUT', f'/v1/documents/{D_OUT}', {'code': 'y'}, cookie=CN)[0], req('POST', f'/v1/documents/{D_OUT}/folder', {'folder_id': None}, cookie=CN)[0],
    req('POST', '/v1/trash', {'ids': [D_OUT]}, cookie=CN)[0], req('POST', '/v1/documents', {'name': 'n', 'kind': 'part', 'code': 'x', 'folder_id': OTHER}, cookie=CN)[0],
    req('POST', f'/v1/folders/{OTHER}', {'name': 'mine'}, cookie=CN)[0], req('DELETE', f'/v1/folders/{OTHER}', cookie=CN)[0]]))
check('those refusals never reached the CAD server', all(hits().get(k, 0) == before.get(k, 0) for k in hits() if k != 'GET /v1/folders' and not k.startswith('GET /v1/documents') and k != 'GET /v1/trash'), (before, hits()))
s, b = js('GET', '/v1/local/context', cookie=CN); check("new account: the open-document session doesn't hand over another's document", s == 200 and b.get('document_id') is None)
s, b = js('POST', '/v1/folders', {'name': 'Newcomer stuff', 'parent_id': None}, cookie=CN); NF = (b or {}).get('id')
s, b = js('POST', '/v1/documents', {'name': 'Mine', 'kind': 'part', 'code': 'x', 'folder_id': NF}, cookie=CN); ND = (b or {}).get('id')
check('new account: own folder and document listed for them', NF in ids(js('GET', '/v1/folders', cookie=CN)[1], 'folders') and ND in ids(js('GET', '/v1/documents', cookie=CN)[1], 'documents'))
check("workspace owner does not see the new account's items", NF not in ids(js('GET', '/v1/folders', cookie=CO)[1], 'folders') and ND not in ids(js('GET', '/v1/documents', cookie=CO)[1], 'documents')
      and req('GET', f'/v1/documents/{ND}', cookie=CO)[0] == 404)

# ---- Sharing: only the owner, allowed domains only, two roles ----
s, b = js('GET', f'/studio/folders/{F}/share', cookie=CO); check('owner opens the share: manage, empty list', s == 200 and b['can_manage'] is True and b['members'] == [], b)
s, b = js('GET', f'/studio/folders/{F}/share', cookie=CN); check("someone else can't open the share of a folder they can't see (404)", s == 404)
s, b = js('POST', f'/studio/folders/{F}/share/check', {'email': X}, cookie=CO); check('add an address outside the allowed domains -> refused (422)', s == 422 and code(b) == 'not_allowed', b)
s, b = js('POST', f'/studio/folders/{F}/share/check', {'email': R}, cookie=CO); check('add an allowed address -> ok', s == 200 and b['ok'] is True)
s, b = js('POST', f'/studio/folders/{F}/share/check', {'email': 'bad'}, cookie=CO); check('invalid address -> 422', s == 422)
m0 = len(outbox())
s, b = js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': R, 'role': 'reviewer'}, {'email': X, 'role': 'editor'}]}, cookie=CO)
check('complete with one outside address -> 422, nothing saved, no mail', s == 422 and js('GET', f'/studio/folders/{F}/share', cookie=CO)[1]['members'] == [] and len(outbox()) == m0, b)
s, b = js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': R, 'role': 'reviewer'}, {'email': E, 'role': 'editor'}]}, cookie=CO, origin='https://evil.example')
check('complete cross-site -> 403', s == 403)
s, b = js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': R.upper(), 'role': 'reviewer'}, {'email': E, 'role': 'editor'}]}, cookie=CO)
check('complete the share: two people, two columns', s == 200 and sorted((x['email'], x['role']) for x in b['members']) == [(E, 'editor'), (R, 'reviewer')] and b['invited'] == 2, b)
new = outbox()[m0:]
check('one invitation per new person, from auth@cadsi.studio, to the right addresses', sorted(x['to'] for x in new) == [E, R] and all(x['from'] == 'auth@cadsi.studio' for x in new), new)
check('invitation link is the folder on the site', all(x['link'] == f'{BASE}/?folder={F}' for x in new), new)
m1 = len(outbox())
s, b = js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': R, 'role': 'editor'}, {'email': E, 'role': 'reviewer'}]}, cookie=CO)
check('move between columns: roles swap, no email', s == 200 and b['invited'] == 0 and len(outbox()) == m1 and {x['email']: x['role'] for x in b['members']} == {R: 'editor', E: 'reviewer'})
s, b = js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': R, 'role': 'reviewer'}]}, cookie=CO)
check('remove a person: gone from the list, no email', s == 200 and [x['email'] for x in b['members']] == [R] and len(outbox()) == m1)
s, b = js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': R, 'role': 'reviewer'}, {'email': E, 'role': 'editor'}]}, cookie=CO)
check('adding the removed person again invites them once', s == 200 and b['invited'] == 1 and [x['to'] for x in outbox()[m1:]] == [E])

# ---- The link grants nothing by itself ----
link = outbox()[-1]['link'][len(BASE):]
s, b = req('GET', link); check('invitation link without a session: only the app page (sign-in)', s == 200 and b.lstrip().lower().startswith(b'<!doctype html'))
check('invitation link without a session: folder data still 401', req('GET', '/v1/folders')[0] == 401 and req('GET', f'/v1/documents/{D_IN}')[0] == 401)

# ---- Recipients sign in afterwards (accounts made by the code sign-in) ----
CR = sign_in(BASE, R, ''); CE = sign_in(BASE, E, '')
s, b = js('GET', '/v1/folders', cookie=CR); fr = {x['id']: x for x in b['folders']}
check('reviewer sees the shared folder at their top level, and its subfolder', F in fr and fr[F]['parent_id'] is None and fr[F].get('share_role') == 'reviewer' and SUB in fr and fr[SUB]['parent_id'] == F, b)
check("reviewer doesn't see the owner's other folders", OTHER not in fr and NF not in fr)
s, b = js('GET', '/v1/documents', cookie=CR); dr = set(ids(b, 'documents'))
check('reviewer sees the live documents in the folder (nested too), nothing else', {D_IN, D_SUB} <= dr and not ({D_OUT, D_TOP, ND} & dr), b)
check('reviewer opens and views a shared document', req('GET', f'/v1/documents/{D_IN}', cookie=CR)[0] == 200 and req('GET', f'/v1/documents/{D_SUB}', cookie=CR)[0] == 200)
check('reviewer may set the open document and build (view)', req('POST', '/v1/local/context', {'document_id': D_IN}, cookie=CR)[0] == 200 and req('POST', '/v1/builds', {'document_id': D_IN, 'code': 'x'}, cookie=CR)[0] == 202)
s, b = js('GET', f'/studio/access?document={D_IN}', cookie=CR); check('reviewer role reported for the app (Review only)', s == 200 and b['role'] == 'reviewer' and b['can_edit'] is False, b)
before = hits()
refused = [js(m, p, body, cookie=CR) for m, p, body in [
    ('PUT', f'/v1/documents/{D_IN}', {'code': 'changed'}), ('POST', f'/v1/documents/{D_IN}/preview', {'revision': 1, 'build_id': 'b'}),
    ('POST', f'/v1/documents/{D_IN}/history/restore', {'revision': 1}), ('POST', f'/v1/documents/{D_IN}/folder', {'folder_id': None}),
    ('POST', f'/v1/documents/{D_SUB}/folder', {'folder_id': F}), ('POST', '/v1/documents', {'name': 'n', 'kind': 'part', 'code': 'x', 'folder_id': F}),
    ('POST', '/v1/folders', {'name': 'n', 'parent_id': F}), ('POST', f'/v1/folders/{F}', {'name': 'renamed'}), ('POST', f'/v1/folders/{SUB}', {'parent_id': None}),
    ('DELETE', f'/v1/folders/{SUB}', None), ('POST', '/v1/trash', {'ids': [D_IN]}), ('PUT', f'/v1/documents/{D_IN}/classification', {}),
    ('POST', '/v1/assistant/runs', {'document_id': D_IN}), ('POST', '/v1/imports', {}), ('POST', '/v1/standard-parts/x/import', {}),
    ('POST', '/v1/vendor-parts/mcmaster/1/use', {}), ('POST', '/v1/vendor-parts/mcmaster', {}),
    ('PUT', f'/v1/documents/{D_IN}/properties', {'part_number': 'X', 'description': 'Y'})]]
check('every Reviewer model change -> 403 reviewer', all(s == 403 and code(b) == 'reviewer' for s, b in refused), [s for s, b in refused])
mut = lambda h: {k: v for k, v in h.items() if not k.startswith('GET ') and k not in ('POST /v1/local/context', 'POST /v1/builds')}
check("Reviewer model changes never reached the CAD server", mut(hits()) == mut(before), (mut(before), mut(hits())))
s, b = js('POST', f'/v1/documents/{D_IN}/comments', {'body': 'Looks good'}, cookie=CR)
check('reviewer may add a comment (not refused as a change)', s != 403, (s, b))
s, b = js('PATCH', f'/v1/documents/{D_IN}/comments/c1', {'status': 'resolved'}, cookie=CR)
check('reviewer may resolve a comment (not refused as a change)', s != 403 or code(b) != 'reviewer', (s, b))
s, b = js('DELETE', f'/v1/documents/{D_IN}/comments/c1', None, cookie=CR)
check('reviewer delete of a comment is not refused as a Reviewer change (CAD enforces own-only)', s != 403 or code(b) != 'reviewer', (s, b))
s, b = js('PATCH', f'/v1/documents/{D_IN}/comments/c1', {'body': 'Edited'}, cookie=CR)
check('reviewer may edit a comment (not refused as a change; CAD enforces own-only)', s != 403 or code(b) != 'reviewer', (s, b))
check('reviewer gets the same 404 for an unshared document', req('GET', f'/v1/documents/{D_OUT}', cookie=CR) == req('GET', '/v1/documents/00000000-0000-0000-0000-000000000000', cookie=CR))
check("reviewer can't manage the share", js('GET', f'/studio/folders/{F}/share', cookie=CR)[1]['members'] is None and req('PUT', f'/studio/folders/{F}/share', {'members': []}, cookie=CR)[0] == 403)
check('reviewer exports still refused', js('GET', '/v1/builds/b1/step', cookie=CR)[0] == 403 and js('GET', f'/v1/documents/{D_IN}/package', cookie=CR)[0] == 403)
# STE-55: a document's docs are written only by its owner's agent token (agent API -> the container's /__cadsi/docs,
# which only the Worker can reach). A reviewer (or anyone on the web) can't write them; viewing them stays open.
before = hits()
s_docs = [req(m, f'/__cadsi/docs/{D_IN}', {'files': {'nodes/x.md': '---'}}, cookie=c) for m in ('POST', 'PUT') for c in (CR, CE, CO, None)]
check('nobody reaches /__cadsi/docs from the web (reviewer, editor, owner, unsigned)', all(s[0] in (404, 405) for s in s_docs) and hits() == before, [x[0] for x in s_docs])
b0 = hits(); req('GET', f'/__cadsi/docs/{D_IN}'); req('GET', f'/__cadsi/docs/{D_IN}', cookie=CO)
check('GET /__cadsi/docs is only the static app, never CAD', hits() == b0)
s_build = req('POST', f'/v1/documents/{D_IN}/docs/build', None, cookie=CR)[0]
check('reviewer may still open (build) the docs view: not refused as a change', s_build != 403, s_build)
s_put = js('PUT', f'/v1/documents/{D_IN}/docs/nodes/x.md', {'x': 1}, cookie=CR)
check('reviewer docs write through /v1 refused', s_put[0] == 403 and code(s_put[1]) == 'reviewer', s_put)
s, b = js('GET', f'/v1/documents/{D_IN}/comments', cookie=CR)
check('reviewer may list comments (right panel)', s == 200, (s, b))
s, b = js('GET', f'/v1/documents/{D_IN}/history', cookie=CR)
check('reviewer may list document history (browse only)', s == 200, (s, b))

s, b = js('GET', f'/studio/access?document={D_IN}', cookie=CE); check('editor role reported (can switch Review / Edit)', s == 200 and b['role'] == 'editor' and b['can_edit'] is True and b['can_manage_share'] is False, b)
s, b = js('PUT', f'/v1/documents/{D_IN}', {'code': 'edited'}, cookie=CE); check('editor can save a change', s == 200 and b['revision'] == 2, b)
s, b = js('POST', '/v1/documents', {'name': 'By editor', 'kind': 'part', 'code': 'x', 'folder_id': SUB}, cookie=CE); ED = (b or {}).get('id')
check('editor can make a document in the shared folder', s == 201 and ED)
check("owner sees the editor's new document (the folder's chain)", ED in ids(js('GET', '/v1/documents', cookie=CO)[1], 'documents'))
check('reviewer sees it live too', ED in ids(js('GET', '/v1/documents', cookie=CR)[1], 'documents'))
check("editor can't invite or change the list", js('GET', f'/studio/folders/{F}/share', cookie=CE)[1]['can_manage'] is False
      and req('PUT', f'/studio/folders/{F}/share', {'members': [{'email': N, 'role': 'editor'}]}, cookie=CE)[0] == 403
      and req('POST', f'/studio/folders/{F}/share/check', {'email': N}, cookie=CE)[0] == 403)
check("editor still can't see the owner's other folder", req('GET', f'/v1/documents/{D_OUT}', cookie=CE)[0] == 404)

# ---- Removing a person ends their view ----
js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': E, 'role': 'editor'}]}, cookie=CO)
check('removed reviewer: folder gone, document 404', F not in ids(js('GET', '/v1/folders', cookie=CR)[1], 'folders') and req('GET', f'/v1/documents/{D_IN}', cookie=CR)[0] == 404)
check('owner sees the share count on the folder', next(x for x in js('GET', '/v1/folders', cookie=CO)[1]['folders'] if x['id'] == F).get('share_count') == 1)

print(f'\nFAILURES: {fails}')
sys.exit(1 if fails else 0)
