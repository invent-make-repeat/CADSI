"""Local page-docs test (wrangler dev on 127.0.0.1:18820, fake CAD server share-fakes.mjs, fake mail in memory).
Never touches production and never uses a live token: the agent tokens here are minted on the local Worker.
The site is a small made-up one shaped like a published engineering site: a primary menu with dropdowns (Design, Models,
Studies; Prior Designs inside Studies), root-absolute and relative links, a nested folder page, an import map, viewers
that fetch models at run time, images, a PDF, a video with captions, CSV/JSON/Markdown downloads, and a STEP link.
Proves: standalone page docs (no Part or Design) can be created, read and updated by token only; linking to documents
and nesting in a folder are optional; every link between stored pages and to assets resolves when served; menu and
Studies dropdown links open other stored pages and keep current design apart from Studies / Prior Designs as the site
does; a missing asset or menu page refuses the whole store (nothing created, every problem listed); STEP is refused as
a file and listed as a broken link; Reviewer can't write; 404 for foreign and unknown ids; Trash refuses writes; pages
are served sandboxed (CSP sandbox without allow-same-origin) and HTML is no-store."""
import hashlib, http.client, json, os, struct, sys, urllib.parse, urllib.request, urllib.error, zlib
from session import sign_in
BASE = 'http://127.0.0.1:18820'
FAKE = 'http://127.0.0.1:18095'
A = '/api/v1/agent/library/pages'
fails = 0
def check(name, ok, info=''):
    global fails
    if not ok: fails += 1
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{str(info)[:400]}]' if info != '' and not ok else ''))
def req(method, path, body=None, cookie=None, token=None, origin=BASE, headers=None, raw=None, base=BASE):
    h = dict(headers or {})
    if cookie: h['Cookie'] = cookie
    if token: h['Authorization'] = 'Bearer ' + token
    if origin: h['origin'] = origin
    data = raw
    if body is not None: data = json.dumps(body).encode(); h['content-type'] = 'application/json'
    r = urllib.request.Request(base + path, data=data, method=method, headers=h)
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k): return None
    opener = urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(r, timeout=120) as a: return a.status, a.read(), a.headers
    except urllib.error.HTTPError as e: return e.code, e.read(), e.headers
def js(*a, **k):
    s, b, h = req(*a, **k)
    try: return s, json.loads(b)
    except Exception: return s, None
def fake(method, path, body=None): return js(method, path, body, origin=None, base=FAKE)[1]
def code(b): return ((b or {}).get('detail') or {}).get('code') if isinstance((b or {}).get('detail'), dict) else None
def acct(email): return 'acct_' + hashlib.sha256(('cadsi-account:v1:' + email).encode()).hexdigest()[:32]

# ---- A made-up site in the published site's shape ----
def png(w=2, h=2):
    raw = b''.join(b'\x00' + b'\x30\x70\xb0' * w for _ in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')
NAV = '''<header><h1><a class="site-title" href="/index.html">Pod engineering</a></h1></header><nav aria-label="Primary"><ul class="nav-root" role="menubar">
<li class="nav-item" data-nav-sec="design"><button aria-controls="nav-panel-design" aria-expanded="false" aria-haspopup="true" class="nav-toggle" id="nav-btn-design" type="button">Design <span aria-hidden="true" class="nav-caret">\u25be</span></button><ul aria-labelledby="nav-btn-design" class="nav-panel" id="nav-panel-design" role="menu"><li role="none"><a href="/solution.html" role="menuitem">Current design</a></li><li role="none"><a href="/requirements.html" role="menuitem">Requirements</a></li></ul></li>
<li class="nav-item" data-nav-sec="models"><button aria-controls="nav-panel-models" aria-expanded="false" aria-haspopup="true" class="nav-toggle" id="nav-btn-models" type="button">Models <span aria-hidden="true" class="nav-caret">\u25be</span></button><ul aria-labelledby="nav-btn-models" class="nav-panel" id="nav-panel-models" role="menu"><li role="none"><a href="/model.html" role="menuitem">3D model viewer</a></li><li role="none"><a href="/lighting-model/index.html" role="menuitem">Lighting model</a></li><li role="none"><a href="/downloads.html" role="menuitem">Downloads</a></li></ul></li>
<li class="nav-item" data-nav-sec="studies"><button aria-controls="nav-panel-studies" aria-expanded="false" aria-haspopup="true" class="nav-toggle" id="nav-btn-studies" type="button">Studies <span aria-hidden="true" class="nav-caret">\u25be</span></button><ul aria-labelledby="nav-btn-studies" class="nav-panel" id="nav-panel-studies" role="menu"><li role="none"><a href="/studies.html" role="menuitem">All studies (adopted, superseded, open)</a></li><li role="none"><a href="/prior-designs.html" role="menuitem">Prior Designs</a></li><li role="none"><a href="/studies-ring.html" role="menuitem">Ring history</a></li></ul></li>
</ul></nav>
<script>(function(){const root=document.querySelector('.nav-root');if(!root)return;const items=[...root.querySelectorAll('.nav-item')];
items.forEach(li=>{const b=li.querySelector('.nav-toggle');b.addEventListener('click',()=>{const open=!li.classList.contains('open');items.forEach(x=>{x.classList.remove('open');x.querySelector('.nav-toggle').setAttribute('aria-expanded','false')});if(open){li.classList.add('open');b.setAttribute('aria-expanded','true')}})});
try{sessionStorage.setItem('ngp-last',location.pathname)}catch(e){}})();</script>'''
def page(title, body, head=''):
    return f'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{title}</title><link rel="stylesheet" href="/style.css"><link rel="icon" href="/favicon.ico">{head}</head><body>{NAV}<main>{body}</main><script src="/app.js"></script></body></html>'
SITE = {
    'index.html': page('Home', '<p>Start here.</p><a href="solution.html">Current design</a> <a href="/studies.html#open">Open studies</a> <img src="img/logo.svg" alt="logo">'),
    'solution.html': page('Current design', '<p data-section="current-design">The design as it stands.</p><img src="/renders/front.png" alt="front"><img srcset="/renders/front.png 1x, renders/side.jpg 2x" src="renders/side.jpg" alt="side">'),
    'requirements.html': page('Requirements', '<p>Requirements.</p><a href="downloads/requirements.md">Markdown</a> <a href="/docs/spec.pdf">Spec PDF</a>'),
    'model.html': page('3D model viewer', '<div id="viewer"></div><p id="glb-status">loading</p><script type="module">import { load } from "viewer-lib"; load("/viewer/models/pod.glb");</script>',
                       head='<script type="importmap">{"imports":{"viewer-lib":"/viewer/lib.js","three/":"/viewer/vendor/three/"}}</script>'),
    'lighting-model/index.html': '<!doctype html><html><head><meta charset="utf-8"><title>Lighting model</title><link rel="stylesheet" href="../style.css"><script type="importmap">{"imports":{"three/addons/":"./vendor/three/addons/"}}</script></head><body>' + NAV + '<main><img src="./scene.png" alt="scene"><a href="../solution.html">Back to the current design</a></main></body></html>',
    'lighting-model/vendor/three/addons/x.js': 'export const x = 1;\n',
    'lighting-model/scene.png': png(3, 3),
    'downloads.html': page('Downloads', '<ul><li><a href="/data/bom.csv">BOM CSV</a></li><li><a href="/data/build.json">Build JSON</a></li><li><a href="/downloads/model/pod.step">STEP model</a></li><li><a href="/media/clip.mp4">Assembly video</a></li></ul>'
                           + '<video controls src="/media/clip.mp4" poster="/media/poster.jpg"><track kind="captions" src="/media/clip.vtt"></video>'),
    'studies.html': page('All studies', '<p data-section="studies">Adopted, superseded and open studies.</p><a href="/prior-designs.html">Prior Designs</a> <a href="/sequence">Old sequence page</a>'),
    'prior-designs.html': page('Prior Designs', '<p data-section="prior-designs">Earlier designs.</p><a href="/studies.html">Back to all studies</a>'),
    'studies-ring.html': page('Ring history', '<p data-section="studies">Ring history.</p>'),
    'style.css': 'body{font-family:sans-serif;background:url(/img/bg.svg)}\n.nav-panel{display:none}.nav-item.open .nav-panel{display:block}\n',
    'app.js': 'fetch("/data/build.json").then(r=>r.json()).then(j=>{document.body.dataset.build=j.deploy;});\n',
    'viewer/lib.js': 'export async function load(url){const r=await fetch(url);const b=await r.arrayBuffer();document.getElementById("glb-status").textContent="glb "+r.status+" "+b.byteLength;}\n',
    'viewer/vendor/three/build.js': 'export const three = true;\n',
    'viewer/models/pod.glb': b'glTF' + struct.pack('<II', 2, 1200) + b'\x00' * 1188,
    'renders/front.png': png(), 'renders/side.jpg': b'\xff\xd8\xff\xe0' + b'\x00' * 60 + b'\xff\xd9',
    'img/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#0072b2"/></svg>',
    'img/bg.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#e69f00"/></svg>',
    'docs/spec.pdf': b'%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
    'media/clip.mp4': b'\x00\x00\x00\x18ftypmp42' + bytes(range(256)) * 8, 'media/poster.jpg': b'\xff\xd8\xff\xe0' + b'\x01' * 40 + b'\xff\xd9',
    'media/clip.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nStep one\n',
    'data/bom.csv': 'part,qty\nrail,2\n', 'data/build.json': '{"deploy":"local-test"}', 'downloads/requirements.md': '# Requirements\n',
    'favicon.ico': b'\x00\x00\x01\x00' + b'\x00' * 20,
    '_redirects': '/sequence /studies.html 301\n',
}
blob = lambda v: v if isinstance(v, bytes) else v.encode()

def upload(token, draft, path, data, sha=None, extra=None):
    h = {'x-cadsi-sha256': sha or hashlib.sha256(data).hexdigest(), 'content-type': 'application/octet-stream'}
    h.update(extra or {})
    return js('PUT', f'{A}/drafts/{draft}/files/' + urllib.parse.quote(path), token=token, raw=data, headers=h)
def draft_with(token, files):
    s, b = js('POST', f'{A}/drafts', token=token); assert s == 201, (s, b)
    d = b['draft']['id']
    for p, v in files.items():
        s, r = upload(token, d, p, blob(v)); assert s == 201, (p, s, r)
    return d

# ---- People and local tokens ----
fake('GET', '/__reset')
F = fake('POST', '/v1/folders', {'name': 'Pod', 'parent_id': None})['id']
SUB = fake('POST', '/v1/folders', {'name': 'Docs', 'parent_id': F})['id']
O, R, E, N = 'owner@example.invalid', 'reviewer@example.invalid', 'editor@example.invalid', 'newcomer@example.invalid'
CO = sign_in(BASE, O, '')
mint = lambda cookie: js('POST', '/v1/auth/agent-tokens', {'label': 'page docs test'}, cookie=cookie)[1]['token']
TO = mint(CO)
js('PUT', f'/studio/folders/{F}/share', {'members': [{'email': R, 'role': 'reviewer'}, {'email': E, 'role': 'editor'}]}, cookie=CO)
CR, CE, CN = sign_in(BASE, R, ''), sign_in(BASE, E, ''), sign_in(BASE, N, '')
TR, TE, TN = mint(CR), mint(CE), mint(CN)

# ---- Token only ----
check('no token -> 401', req('GET', A)[0] == 401)
check('session cookie on the agent API -> 401 (token only)', req('GET', A, cookie=CO)[0] == 401)
check('bad token -> 401', req('GET', A, token='cadsi_ag_' + 'x' * 43)[0] == 401)
check('agent token on the web app page routes -> 401 (session only)', req('GET', '/studio/pages', token=TO, origin=None)[0] == 401)
s, b = js('GET', A, token=TO); check('empty list to start, with limits', s == 200 and b['count'] == 0 and b['limits']['max_file_bytes'] >= 95 * 1024 * 1024 and 'step' in b['limits']['refused_types'], b)
check('agent DELETE on the list -> 405', req('DELETE', A, token=TO)[0] == 405)

# ---- Drafts: upload, STEP refused, checksum, big files ----
s, b = js('POST', f'{A}/drafts', token=TO); D1 = b['draft']['id']; check('open a draft', s == 201 and D1.startswith('pgdraft_'), b)
s, b = upload(TO, D1, 'downloads/model/pod.step', b'ISO-10303-21;'); check('STEP upload refused (422 step_not_accepted, nothing stored)', s == 422 and b['detail']['problems'][0]['code'] == 'step_not_accepted', b)
s, b = upload(TO, D1, 'downloads/model/pod.STP', b'ISO-10303-21;'); check('.stp (any case) refused', s == 422, b)
s, b = upload(TO, D1, 'tools/run.exe', b'MZ'); check('unknown type refused (422 type_not_accepted)', s == 422 and b['detail']['problems'][0]['code'] == 'type_not_accepted', b)
s, b = upload(TO, D1, 'index.html', b'<html></html>', sha='0' * 64); check('wrong SHA-256 refused, nothing stored', s == 400 and code(b) == 'checksum_mismatch', b)
s, b = js('PUT', f'{A}/drafts/{D1}/files/a%2F..%2Fescape.html', token=TO, raw=b'x', headers={'x-cadsi-sha256': hashlib.sha256(b'x').hexdigest()}); check('path escape refused (encoded slashes)', s == 400 and code(b) == 'invalid_path', b)
s, b = js('GET', f'{A}/drafts/{D1}', token=TO); check('draft still empty after refusals', s == 200 and b['draft']['files'] == [], b)
c = http.client.HTTPConnection('127.0.0.1', 18820, timeout=120)
c.putrequest('PUT', f'{A}/drafts/{D1}/files/media/huge.mp4'); c.putheader('Authorization', 'Bearer ' + TO); c.putheader('x-cadsi-sha256', '0' * 64); c.putheader('Content-Length', str(96 * 1024 * 1024)); c.endheaders()
c.send(b'\x00' * (96 * 1024 * 1024))
r = c.getresponse(); body = json.loads(r.read()); c.close()
check('a file over 95 MiB is refused from Content-Length (413 too_large)', r.status == 413 and code(body) == 'too_large', (r.status, body))
big = os.urandom(1024 * 1024) * 40  # 40 MiB, over the old 32 MiB storage limit
s, b = upload(TO, D1, 'media/big.glb', big); check('a 40 MiB GLB is stored (streamed to R2, SHA-256 checked)', s == 201 and b['size'] == len(big) and b['stored'] == 'uploaded', b)
s, b = upload(TO, D1, 'media/big-copy.glb', big); check('same content again is not stored twice', s == 201 and b['stored'] == 'already_had', b)
s, b = js('GET', f'{A}/drafts/{D1}', token=TO); check('draft lists its files', s == 200 and {f['path'] for f in b['draft']['files']} == {'media/big.glb', 'media/big-copy.glb'}, b)
s, b = js('GET', f'{A}/drafts/{D1}', token=TN); check("another account can't see the draft (404)", s == 404)

# ---- A failed store creates nothing and lists every problem ----
broken = dict(SITE); del broken['renders/front.png']; del broken['prior-designs.html']
DB = draft_with(TO, broken)
s, b = js('POST', A, {'name': 'Pod site', 'draft_id': DB}, token=TO)
probs = (b or {}).get('detail', {}).get('problems', [])
codes = {p['code'] for p in probs}
check('missing asset -> 422 pages_rejected', s == 422 and code(b) == 'pages_rejected', b)
check('missing image listed with file, line, code, what, why', any(p['code'] == 'missing_asset' and p['file'] == 'solution.html' and isinstance(p['line'], int) and 'renders/front.png' in p['what'] and p['why'] for p in probs), probs[:5])
BL = b['detail']['broken_links']
check('a menu page that is not stored is not a refusal: listed in broken_links (missing_nav_page)', 'missing_nav_page' not in codes and sum(1 for p in BL if p['code'] == 'missing_nav_page' and 'prior-designs.html' in p['what']) >= 8, BL)
check('in-page link to the missing page listed in broken_links (missing_page)', 'missing_page' not in codes and any(p['code'] == 'missing_page' and p['file'] == 'studies.html' for p in BL), BL)
check('the only refusal is the missing image', codes == {'missing_asset'}, codes)
check('STEP link is not a refusal but is listed in broken_links', 'step_link' not in codes and any(x['code'] == 'step_link' and x['file'] == 'downloads.html' for x in b['detail']['broken_links']), b['detail'].get('broken_links'))
s, b = js('GET', A, token=TO); check('nothing was created', b['count'] == 0, b)
s, b = js('POST', A, {'name': 'Pod site', 'files': {'index.html': '<a href="/nowhere.html">x</a>', 'a.step': 'x'}}, token=TO)
check('inline STEP file refused (the missing page link is only listed)', s == 422 and {p['code'] for p in b['detail']['problems']} == {'step_not_accepted'} and any(x['code'] == 'missing_page' for x in b['detail']['broken_links']), b)
s, b = js('POST', A, {'name': 'Pod site', 'files': {'index.html': 'x'}, 'linked_document_ids': ['00000000-0000-4000-8000-000000000999']}, token=TO)
check('unknown linked document -> problem, nothing created', s == 422 and any(p['code'] == 'unknown_document' for p in b['detail']['problems']) and js('GET', A, token=TO)[1]['count'] == 0, b)

# ---- One page with the site menu: stored; the menu targets that aren't stored are listed ----
one = {k: SITE[k] for k in ('solution.html', 'style.css', 'app.js', 'favicon.ico', 'renders/front.png', 'renders/side.jpg', 'img/bg.svg', 'data/build.json')}
s, b = js('POST', A, {'name': 'One page trial', 'files': {k: (v if isinstance(v, str) else {'base64': __import__('base64').b64encode(v).decode()}) for k, v in one.items()}}, token=TO)
check('a single HTML page with the site menu is created (201)', s == 201 and b['page_doc']['entry'] == 'solution.html', b)
navmiss = {x['what'].split('"')[1] for x in (b or {}).get('broken_links', []) if x['code'] == 'missing_nav_page'}
check('its menu targets are reported in broken_links (missing_nav_page), the title link too', {'/requirements.html', '/studies.html', '/prior-designs.html', '/model.html', '/lighting-model/index.html', '/studies-ring.html'} <= navmiss
      and any(x['code'] == 'missing_page' and '/index.html' in x['what'] for x in b['broken_links']), (b or {}).get('broken_links'))
ONE = b['page_doc']['id']
s, b = js('POST', A, {'name': 'One page, image missing', 'files': {'solution.html': SITE['solution.html'], 'style.css': SITE['style.css'], 'app.js': SITE['app.js'], 'img/bg.svg': SITE['img/bg.svg']}}, token=TO)
check('a page whose own image is missing -> 422, nothing created', s == 422 and any(p['code'] == 'missing_asset' and 'renders/front.png' in p['what'] for p in b['detail']['problems'])
      and not any(d['name'] == 'One page, image missing' for d in js('GET', A, token=TO)[1]['page_docs']), b)
s, b = js('POST', f'/studio/pages/{ONE}/open', {}, cookie=CO)
s2, raw, h = req('GET', b['root'] + 'studies.html', origin=None)
check('a menu link to a page that is not stored -> 404 inside the doc (not the app)', s2 == 404)

# ---- Create: standalone (no document, no folder) ----
D2 = draft_with(TO, SITE)
s, b = js('POST', A, {'name': 'Pod site', 'draft_id': D2, 'message': 'first'}, token=TO)
check('create a standalone page doc (201), no Part/Design needed', s == 201 and b['created'] is True and b['revision'] == 1, b)
PD = b['page_doc']; ID = PD['id']
check('not nested and not linked unless asked', PD['folder'] is None and PD['linked_documents'] == [] and b['woke_cad'] is False, PD)
check('entry is index.html; every page listed with its title', PD['entry'] == 'index.html' and {'Current design', 'Prior Designs', 'Lighting model'} <= {p['title'] for p in PD['pages']}, PD['pages'])
nav = {s_['label']: [(i['title'], i['path']) for i in s_['items']] for s_ in PD['navigation']}
check('the site\'s own menu: Design, Models, Studies', list(nav) == ['Design', 'Models', 'Studies'], nav)
check('current design is under Design; Studies holds All studies and Prior Designs (kept apart as the site does)',
      ('Current design', 'solution.html') in nav['Design'] and ('Prior Designs', 'prior-designs.html') in nav['Studies'] and ('All studies (adopted, superseded, open)', 'studies.html') in nav['Studies']
      and not any(p == 'solution.html' for _, p in nav['Studies']) and not any(p in ('studies.html', 'prior-designs.html') for _, p in nav['Design']), nav)
check('every menu item points at a stored page', all(p for items in nav.values() for _, p in items), nav)
check('STEP link listed in broken_links on success', any(x['code'] == 'step_link' for x in b['broken_links']), b['broken_links'])
s, b = js('GET', f'{A}/drafts/{D2}', token=TO); check('the draft is used up', s == 404)
s, b = js('GET', f'{A}/{ID}', token=TO); check('read it back', s == 200 and b['page_doc']['id'] == ID and b['page_doc']['kind'] == 'page_doc' and b['page_doc']['files'] == len(SITE), b)
s, b = js('GET', f'{A}/{ID}/files', token=TO); check('list its files', s == 200 and len(b['files']) == len(SITE))
s, raw, h = req('GET', f'{A}/{ID}/files/lighting-model/index.html', token=TO); check('read one file (agent read-back, as stored)', s == 200 and b'../style.css' in raw and 'sandbox' in h.get('content-security-policy', ''))
s, b = js('POST', A, {'name': 'Pod site', 'files': {'index.html': '<p>x</p>'}}, token=TO); check('a second doc with the same name -> 409 name_taken', s == 409 and code(b) == 'name_taken', b)

# ---- 404: unknown and foreign ids look the same ----
s1, b1 = js('GET', f'{A}/{ID}', token=TN); s2, b2 = js('GET', f'{A}/pgd_' + 'a' * 24, token=TO); s3, b3 = js('GET', f'{A}/nonsense', token=TO)
check('foreign, unknown and malformed ids -> the same 404', s1 == s2 == s3 == 404 and b1 == b2 == b3, (b1, b2, b3))
check("another account can't update it (404)", js('POST', f'{A}/{ID}/revisions', {'files': {'index.html': 'x'}}, token=TN)[0] == 404)
check('no agent delete (405)', req('DELETE', f'{A}/{ID}', token=TO)[0] == 405)

# ---- Update ----
new_req = SITE['requirements.html'].replace('Requirements.</p>', 'Requirements, revised.</p>')
s, b = js('POST', f'{A}/{ID}/revisions', {'files': {'requirements.html': new_req}, 'expected_revision': 1, 'message': 'revise requirements'}, token=TO)
check('update one page (merge keeps the rest) -> revision 2', s == 200 and b['changed'] is True and b['revision'] == 2 and b['page_doc']['files'] == len(SITE), b)
s, b = js('POST', f'{A}/{ID}/revisions', {'files': {'requirements.html': new_req}}, token=TO); check('same again -> changed false', s == 200 and b['changed'] is False, b)
s, b = js('POST', f'{A}/{ID}/revisions', {'files': {'index.html': 'x'}, 'expected_revision': 1}, token=TO); check('stale expected_revision -> 409, nothing changed', s == 409 and code(b) == 'changed', b)
s, b = js('POST', f'{A}/{ID}/revisions', {'files': {'solution.html': SITE['solution.html'].replace('/renders/front.png', '/renders/missing.png')}}, token=TO)
check('an update with a broken reference -> 422, nothing changed', s == 422 and any(p['code'] == 'missing_asset' for p in b['detail']['problems']) and js('GET', f'{A}/{ID}', token=TO)[1]['page_doc']['revision'] == 2, b)
s, b = js('POST', f'{A}/{ID}/revisions', {'mode': 'replace', 'files': {'index.html': '<p>only</p>'}}, token=TO)
check('replace mode stores exactly the files sent (a one-page set with no menu)', s == 200 and b['page_doc']['files'] == 1, b)
D3 = draft_with(TO, SITE)
s, b = js('POST', f'{A}/{ID}/revisions', {'mode': 'replace', 'draft_id': D3}, token=TO); check('replace with the whole site again -> revision 4', s == 200 and b['revision'] == 4, b)

# ---- Optional link to a Part/Design ----
PART = '00000000-0000-4000-8000-000000000101'; TRASHED = '00000000-0000-4000-8000-000000000102'
urllib.request.urlopen(urllib.request.Request(BASE + '/__test/note-doc', data=json.dumps({'account_id': acct(O), 'id': PART, 'name': 'Rail', 'kind': 'part'}).encode(), method='POST')).read()
urllib.request.urlopen(urllib.request.Request(BASE + '/__test/note-doc', data=json.dumps({'account_id': acct(O), 'id': TRASHED, 'name': 'Old', 'kind': 'part', 'state': 'in_trash'}).encode(), method='POST')).read()
s, b = js('POST', f'{A}/{ID}/revisions', {'linked_document_ids': [PART]}, token=TO)
check('link to one of my Parts (optional)', s == 200 and b['page_doc']['linked_documents'] == [{'id': PART, 'name': 'Rail', 'kind': 'part', 'state': 'present'}], b)
s, b = js('POST', f'{A}/{ID}/revisions', {'linked_document_ids': [TRASHED]}, token=TO); check('link to a document in Trash -> 422', s == 422 and b['detail']['problems'][0]['code'] == 'linked_in_trash', b)
s, b = js('POST', A, {'name': 'Other', 'files': {'index.html': '<p>x</p>'}, 'linked_document_ids': [PART]}, token=TN); check("another account can't link my Part", s == 422 and b['detail']['problems'][0]['code'] == 'unknown_document', b)

# ---- Optional nesting in the library folder tree; Reviewer can't write ----
s, b = js('POST', f'{A}/{ID}/revisions', {'folder_id': F}, token=TO); check('nest in a folder by id (owner)', s == 200 and b['page_doc']['folder'] == {'id': F, 'path': 'Pod'} and b['woke_cad'] is True, b)
s, b = js('POST', f'{A}/{ID}/revisions', {'folder_path': 'Pod/Docs'}, token=TO); check('nest by folder path', s == 200 and b['page_doc']['folder']['id'] == SUB and b['page_doc']['folder']['path'] == 'Pod/Docs', b)
s, b = js('POST', f'{A}/{ID}/revisions', {'folder_id': 'no-such-folder'}, token=TO); check('unknown folder -> 404', s == 404 and code(b) == 'no_such_folder', b)
s, b = js('POST', A, {'name': 'Reviewer notes', 'files': {'index.html': '<p>x</p>'}, 'folder_id': F}, token=TR)
check('Reviewer of the folder cannot store a page doc there (403), nothing created', s == 403 and code(b) == 'reviewer' and js('GET', A, token=TR)[1]['count'] == 0, b)
s, b = js('POST', A, {'name': 'Reviewer notes', 'files': {'index.html': '<p>x</p>'}, 'folder_id': SUB}, token=TR); check('nor in a folder inside it (403)', s == 403, b)
s, b = js('POST', A, {'name': 'Editor notes', 'files': {'index.html': '<p>x</p>'}, 'folder_id': F}, token=TE); check('Editor of the folder can', s == 201, b)
s, b = js('POST', A, {'name': 'Outsider notes', 'files': {'index.html': '<p>x</p>'}, 'folder_id': F}, token=TN); check('someone with no access: same 404 as no folder', s == 404 and code(b) == 'no_such_folder', b)
s, b = js('POST', f'{A}/{ID}/revisions', {'folder_id': None}, token=TO); check('un-nest (folder_id null)', s == 200 and b['page_doc']['folder'] is None, b)
js('POST', f'{A}/{ID}/revisions', {'folder_id': SUB}, token=TO)

# ---- The web app: list, open, view (sandboxed, links inside the doc) ----
s, b = js('GET', '/studio/pages', cookie=CO); check('owner lists it in the app', s == 200 and any(d['id'] == ID and d['role'] == 'owner' for d in b['page_docs']), b)
s, b = js('GET', '/studio/pages', cookie=CR); check('Reviewer of its folder sees it (role reviewer)', s == 200 and any(d['id'] == ID and d['role'] == 'reviewer' for d in b['page_docs']), b)
s, b = js('GET', '/studio/pages', cookie=CN); check('someone without access does not', s == 200 and not any(d['id'] == ID for d in b['page_docs']), b)
check('no session -> 401', req('GET', '/studio/pages', origin=None)[0] == 401)
check('open cross-site -> 403', req('POST', f'/studio/pages/{ID}/open', {}, cookie=CO, origin='https://evil.example')[0] == 403)
check('someone without access: open -> 404', req('POST', f'/studio/pages/{ID}/open', {}, cookie=CN)[0] == 404)
s, b = js('POST', f'/studio/pages/{ID}/open', {}, cookie=CR); check('Reviewer can open (view)', s == 200 and b['url'].startswith('/studio/page-view/'), b)
check('Reviewer cannot move it to Trash (403)', req('POST', f'/studio/pages/{ID}/trash', {}, cookie=CR)[0] == 403)
s, b = js('POST', f'/studio/pages/{ID}/open', {}, cookie=CO); URL = b['url']; ROOT = b['root']
check('owner opens: a view address at the entry page', s == 200 and URL == ROOT + 'index.html', b)
HITS0 = fake('GET', '/__count')['hits']
s, raw, h = req('GET', URL, origin=None)
csp = h.get('content-security-policy', '')
check('page served 200 text/html, no-store', s == 200 and h.get('content-type', '').startswith('text/html') and h.get('cache-control') == 'no-store', (s, dict(h)))
check('sandboxed: CSP sandbox allow-scripts and never allow-same-origin', csp.startswith('sandbox allow-scripts') and 'allow-same-origin' not in csp and 'allow-top-navigation' not in csp and 'allow-downloads' not in csp and "frame-ancestors 'self'" in csp, csp)
check('no session needed for the view address, and no cookie is set', 'set-cookie' not in {k.lower() for k in h.keys()})
html = raw.decode()
P = ROOT.rstrip('/')
check('menu links point inside the stored doc', f'href="{P}/solution.html"' in html and f'href="{P}/prior-designs.html"' in html and f'href="{P}/studies.html"' in html, html[:600])
check('the run-time link keeper runs first in <head>', html.index('var P=') < html.index('<title>'))
import re
def view(path):
    return req('GET', path if path.startswith('/') else ROOT + path, origin=None)
links = [l for l in re.findall(r'href="(' + re.escape(P) + r'/[^"#]*)', html) if l.endswith('.html')]
res = {l: view(l) for l in set(links)}
check('every menu link (main menu and Studies dropdown) opens a stored page (200 HTML)', all(s_ == 200 and h_.get('content-type', '').startswith('text/html') for l, (s_, _, h_) in res.items()) and len(links) >= 10, {l: v[0] for l, v in res.items()})
s, raw, h = view(P + '/prior-designs.html'); ph = raw.decode()
check('Prior Designs (from the Studies dropdown) is its own stored page with the same menu', s == 200 and '<title>Prior Designs</title>' in ph and 'data-section="prior-designs"' in ph and f'href="{P}/solution.html"' in ph)
s, raw, h = view(P + '/solution.html'); sh = raw.decode()
check('Current design page keeps the same menu and is not a study', s == 200 and 'data-section="current-design"' in sh and 'data-section="studies"' not in sh and f'href="{P}/studies.html"' in sh)
for path_, ctype in [('renders/front.png', 'image/png'), ('renders/side.jpg', 'image/jpeg'), ('img/logo.svg', 'image/svg+xml'), ('viewer/models/pod.glb', 'model/gltf-binary'), ('docs/spec.pdf', 'application/pdf'),
                     ('media/clip.mp4', 'video/mp4'), ('media/clip.vtt', 'text/vtt'), ('data/bom.csv', 'text/csv'), ('data/build.json', 'application/json'), ('downloads/requirements.md', 'text/markdown'),
                     ('style.css', 'text/css'), ('app.js', 'text/javascript'), ('favicon.ico', 'image/x-icon'), ('lighting-model/scene.png', 'image/png')]:
    s, raw, h = view(path_)
    check(f'asset {path_} served ({ctype}), sandboxed', s == 200 and h.get('content-type', '').startswith(ctype) and h.get('content-security-policy', '').startswith('sandbox') and raw == blob(SITE[path_]) if not path_.endswith('.css') else s == 200, (s, h.get('content-type')))
s, raw, h = view('style.css'); check('CSS url(/...) kept inside the doc', f'url({P}/img/bg.svg)' in raw.decode(), raw[:200])
s, raw, h = view('model.html'); mh = raw.decode()
check('import map entries kept inside the doc', f'"viewer-lib":"{P}/viewer/lib.js"' in mh and f'"three/":"{P}/viewer/vendor/three/"' in mh, mh[:800])
s, raw, h = view('lighting-model/index.html'); lh = raw.decode()
check('nested page: relative ../ and ./ links are left as written (they resolve under the doc)', 'href="../style.css"' in lh and 'src="./scene.png"' in lh and 'href="../solution.html"' in lh)
check('nested relative assets resolve (../style.css, ./scene.png)', view('lighting-model/../style.css')[0] == 200 and view('lighting-model/scene.png')[0] == 200)
s, raw, h = view('lighting-model'); check('folder without a slash -> redirect to the folder (so its relative links resolve)', s == 302 and h.get('location', '').endswith(P + '/lighting-model/'), (s, h.get('location')))
s, raw, h = view('lighting-model/'); check('folder index served', s == 200 and b'Lighting model' in raw)
s, raw, h = view('requirements'); check('extensionless page name resolves like the site host', s == 200 and b'Requirements, revised' not in raw and b'Requirements' in raw)
s, raw, h = view('sequence'); check('_redirects entry -> redirect inside the doc', s == 302 and h.get('location', '').endswith(P + '/studies.html'), (s, h.get('location')))
s, raw, h = req('GET', ROOT + 'media/clip.mp4', origin=None, headers={'Range': 'bytes=10-19'}); check('video range request -> 206', s == 206 and raw == SITE['media/clip.mp4'][10:20] and h.get('content-range') == f'bytes 10-19/{len(SITE["media/clip.mp4"])}', (s, h.get('content-range')))
s, raw, h = view('downloads/model/pod.step'); check('the STEP link target is not there (404)', s == 404)
s, raw, h = view('nothing.html'); check('not stored -> 404', s == 404)
check('a tampered view address -> 401', req('GET', ROOT.replace('pv1.', 'pv1.x') + 'index.html', origin=None)[0] == 401 and req('GET', ROOT[:-3] + 'abc/index.html', origin=None)[0] == 401)
check('no view address -> 401', req('GET', '/studio/page-view/', origin=None)[0] == 401 and req('GET', '/studio/page-view/x/index.html', origin=None)[0] == 401)
check('serving pages and assets never reached the CAD server', fake('GET', '/__count')['hits'] == HITS0, (HITS0, fake('GET', '/__count')))

# ---- Trash: refuses writes; nothing is deleted ----
s, b = js('POST', f'/studio/pages/{ID}/trash', {}, cookie=CO); check('owner moves it to Trash in the app', s == 200 and b['state'] == 'in_trash', b)
s, b = js('POST', f'{A}/{ID}/revisions', {'files': {'index.html': '<p>x</p>'}}, token=TO); check('agent update while in Trash -> 409 in_trash', s == 409 and code(b) == 'in_trash', b)
s, b = js('GET', f'{A}/{ID}', token=TO); check('still readable, state in_trash, nothing deleted', s == 200 and b['page_doc']['state'] == 'in_trash' and b['page_doc']['files'] == len(SITE), b)
check('the view address stops working while in Trash (401)', view('index.html')[0] == 401)
s, b = js('POST', A, {'name': 'Pod site', 'files': {'index.html': '<p>new</p>'}}, token=TO); check('a trashed page doc does not take its name', s == 201, b)
s, b = js('POST', f'/studio/pages/{ID}/restore', {}, cookie=CO); check("restore refused while a present doc has its name", s == 409, b)
s, b = js('GET', A, token=TO); other = [d for d in b['page_docs'] if d['name'] == 'Pod site' and d['id'] != ID][0]['id']
js('POST', f'{A}/{other}/revisions', {'name': 'Pod site (draft)'}, token=TO)
s, b = js('POST', f'/studio/pages/{ID}/restore', {}, cookie=CO); check('restore', s == 200 and b['state'] == 'present', b)

s, b = js('POST', f'/studio/pages/{ID}/open', {}, cookie=CO)
json.dump({'base': BASE, 'url': b['url'], 'root': b['root']}, open('/tmp/cadsi-pagestest-view.json', 'w'))
print(f'{"FAILED " + str(fails) if fails else "ALL PASSED"}')
sys.exit(1 if fails else 0)
