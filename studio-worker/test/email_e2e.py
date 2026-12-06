"""Local email-code sign-in test (wrangler dev on 127.0.0.1:18798, local R2/DO, fake Access JWKS, fake CAD that
counts hits, fake mail kept in memory: no real email can be sent). Never touches production.
Proves: Cloudflare Access is not required (a missing or bad Access JWT changes nothing); the CAD SI session (401) is the
only gate; nothing reaches CAD/health/kernel/models without it; email
request/verify behave as before; sign out ends the session; the agent API needs neither."""
import json, re, sys, urllib.parse, urllib.request, urllib.error
BASE = 'http://127.0.0.1:18798'
J = json.load(open('/tmp/cadsi-agenttest-jwts.json'))
fails = 0
def check(name, ok, info=''):
    global fails
    if not ok: fails += 1
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{str(info)[:300]}]' if info != '' and not ok else ''))
def req(method, path, body=None, jwt='a', cookie=None, bearer=None, origin=BASE, ip=None, raw=None, headers=None):
    h = {}
    if jwt: h['Cf-Access-Jwt-Assertion'] = J[jwt]
    if cookie: h['Cookie'] = cookie
    if bearer: h['Authorization'] = 'Bearer ' + bearer
    if origin: h['origin'] = origin
    if ip: h['cf-connecting-ip'] = ip
    data = raw
    if body is not None: data = json.dumps(body).encode(); h['content-type'] = 'application/json'
    h.update(headers or {})
    r = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=60) as a: return a.status, a.read(), a.headers
    except urllib.error.HTTPError as e: return e.code, e.read(), e.headers
def cad_hits(): return json.load(urllib.request.urlopen('http://127.0.0.1:18091/__count'))['hits']
def mail(to): return json.load(urllib.request.urlopen(BASE + '/__test/mail?to=' + urllib.parse.quote(to)))
def total_mail(): return mail('nobody@example.invalid')['total']
def cookie_of(h): return (h.get('Set-Cookie') or '').split(';')[0]
A, B, D = 'email-a@example.invalid', 'email-b@example.invalid', 'someone@not-allowed.invalid'

# ---- No Access gate: the sign-in screen's routes answer without any Access JWT ----
for m, p, want in [('GET', '/v1/auth/config', 200), ('POST', '/v1/auth/email/request', 200), ('POST', '/v1/auth/email/verify', 400), ('DELETE', '/v1/auth/session', 204), ('GET', '/', 200)]:
    s = req(m, p, {'email': 'nobody@not-allowed.invalid'} if m == 'POST' else None, jwt=None, ip='10.0.0.1')[0]
    check(f'{m} {p} without Access -> {want} (Access not required)', s == want, s)
check('bad Access JWT is ignored (not 403)', req('GET', '/v1/auth/config', jwt=None, headers={'Cf-Access-Jwt-Assertion': 'x.y.z'})[0] == 200)
s, b, _ = req('GET', '/v1/auth/config'); cfg = json.loads(b)
check('config (Access, no session): mode email + hosted_workspace + cad_server_wait', s == 200 and cfg['mode'] == 'email' and cfg['hosted_workspace'] is True and cfg['cad_server_wait'] is True, b)

# ---- No session: the static app and sign-in routes only; everything else 401 and CAD is never reached ----
hits0 = cad_hits()
s, b, _ = req('GET', '/'); check('static app served after Access, before the code', s == 200 and b'<div' in b, s)
paths = [('GET', '/v1/me'), ('GET', '/v1/auth/me'), ('GET', '/v1/documents'), ('GET', '/v1/files'), ('GET', '/v1/folders'), ('GET', '/v1/local/context'),
         ('POST', '/v1/documents'), ('PUT', '/v1/documents/x'), ('PATCH', '/v1/documents/x'), ('DELETE', '/v1/documents/x'), ('GET', '/v1/'), ('GET', '/openapi.json'),
         ('GET', '/health'), ('GET', '/kernel'), ('GET', '/storage'), ('GET', '/info'),
         ('GET', '/studio/ready'), ('POST', '/studio/ready'), ('GET', '/studio/library'), ('GET', '/studio/library/files/a.step'), ('POST', '/studio/library/sync'),
         ('GET', '/agent-tokens'), ('POST', '/agent-tokens'), ('GET', '/agent-tokens-copy.js'), ('GET', '/v1/auth/agent-tokens'), ('POST', '/v1/auth/agent-tokens'),
         ('GET', '/v1/oauth/request'), ('POST', '/v1/oauth/consent'), ('GET', '/v1/local/studio/x'),
         # sign-in routes hit with a method they do not answer must not fall through to CAD
         ('GET', '/v1/auth/session'), ('PUT', '/v1/auth/session'), ('GET', '/v1/auth/email/request'), ('GET', '/v1/auth/email/verify'), ('POST', '/v1/auth/config'), ('DELETE', '/v1/auth/config')]
bad = []
for m, p in paths:
    s, b, _ = req(m, p, {} if m in ('POST', 'PUT', 'PATCH') else None, ip='10.0.0.2')
    if s != 401 or b'fake_cad' in b: bad.append((m, p, s))
check('no session: every CAD / health / kernel / storage / studio / token path is 401', not bad, bad)
check('no session: the CAD server was not reached once', cad_hits() == hits0, (hits0, cad_hits()))
check('no session, no Access JWT: 401 on those paths (CAD SI sign-in, not an Access login)', all(req(m, p, None, jwt=None)[0] == 401 for m, p in [('GET', '/health'), ('GET', '/kernel'), ('GET', '/v1/documents'), ('POST', '/studio/ready')]))
check('garbage / forged session cookie -> 401', all(req('GET', p, cookie=c)[0] == 401 for p in ('/v1/me', '/v1/documents', '/health') for c in ('__Host-cadsi_session=cadsi_ws_' + 'A' * 43, '__Host-cadsi_session=x', '__Host-cadsi_session=cadsi_at_' + 'A' * 43)))
check('Access-only identity headers do not make a session', req('GET', '/v1/me', headers={'Cf-Access-Authenticated-User-Email': A})[0] == 401)

# ---- Email request: same answer for every address; mail only for an allowed one ----
m0 = total_mail()
s1, b1, _ = req('POST', '/v1/auth/email/request', {'email': D}, ip='10.0.1.1')
check('disallowed address: 200 generic answer, no mail', s1 == 200 and json.loads(b1)['ok'] is True and total_mail() == m0, (s1, b1))
s2, b2, _ = req('POST', '/v1/auth/email/request', {'email': A}, ip='10.0.1.2')
check('allowed address: same 200 answer body, one mail (fake)', s2 == 200 and b2 == b1 and total_mail() == m0 + 1 and mail(A)['code'] and re.fullmatch(r'\d{6}', mail(A)['code']), (s2, b2))
check('answer names CAD SI (with a space), no address echoed', b'CAD SI' in b2 and A.encode() not in b2 and D.encode() not in b1)
check('invalid address -> 400', req('POST', '/v1/auth/email/request', {'email': 'nope'}, ip='10.0.1.3')[0] == 400 and req('POST', '/v1/auth/email/request', {}, ip='10.0.1.3')[0] == 400)
check('request cross-site -> 403, no mail', req('POST', '/v1/auth/email/request', {'email': A}, origin='https://evil.example', ip='10.0.1.4')[0] == 403 and total_mail() == m0 + 1)
check('request without Origin -> 403', req('POST', '/v1/auth/email/request', {'email': A}, origin=None, ip='10.0.1.4')[0] == 403)
# per-address limit: 3 sends per 15 minutes, then the same answer but no mail
for i in range(3): req('POST', '/v1/auth/email/request', {'email': B}, ip='10.0.2.%d' % i)
mb = total_mail()
s, b, _ = req('POST', '/v1/auth/email/request', {'email': B}, ip='10.0.2.9')
check('4th request for one address: same answer, no mail (per-address limit)', s == 200 and json.loads(b)['ok'] is True and total_mail() == mb, (s, b))
# per-IP limit: 10 sends per hour per IP -> 429 for everyone alike
codes = [req('POST', '/v1/auth/email/request', {'email': 'ip-limit-%d@example.invalid' % i}, ip='10.0.3.1')[0] for i in range(11)]
check('per-IP send limit: first 10 ok, 11th -> 429', codes[:10] == [200] * 10 and codes[10] == 429, codes)
check('429 is the same for a disallowed address (says nothing about it)', req('POST', '/v1/auth/email/request', {'email': D}, ip='10.0.3.1')[0] == 429)

# ---- Verify ----
code_a = mail(A)['code']
wrong = '000000' if code_a != '000000' else '000001'
s, b, h = req('POST', '/v1/auth/email/verify', {'email': A, 'code': wrong}, ip='10.0.4.1')
s2, b2, _ = req('POST', '/v1/auth/email/verify', {'email': D, 'code': '123456'}, ip='10.0.4.1')
check('wrong code -> 400 invalid_code, no cookie; unknown/disallowed address answers identically', s == 400 and s2 == 400 and b == b2 and not h.get('Set-Cookie'), (s, b))
check('verify cross-site -> 403', req('POST', '/v1/auth/email/verify', {'email': A, 'code': code_a}, origin='https://evil.example', ip='10.0.4.1')[0] == 403)
check('verify non-numeric code -> 400', req('POST', '/v1/auth/email/verify', {'email': A, 'code': 'abcdef'}, ip='10.0.4.1')[0] == 400)
s, b, h = req('POST', '/v1/auth/email/verify', {'email': A, 'code': code_a}, ip='10.0.4.1')
setc = h.get('Set-Cookie') or ''; CA = cookie_of(h); me = json.loads(b)
check('right code -> 200 + session cookie (__Host-, HttpOnly, Secure, SameSite=Lax, Path=/)', s == 200 and CA.startswith('__Host-cadsi_session=cadsi_ws_') and all(x in setc for x in ('HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/')) and 'Domain' not in setc, setc[:60])
check('verify body is the person (email mode), no token in body', me['mode'] == 'email' and me['email'] == A and me['person'].startswith('acct_') and 'cadsi_ws_' not in b.decode(), b)
check('same code cannot be used twice', req('POST', '/v1/auth/email/verify', {'email': A, 'code': code_a}, ip='10.0.4.1')[0] == 400)
# five wrong tries lock a code
req('POST', '/v1/auth/email/request', {'email': A}, ip='10.0.5.1'); new_a = mail(A)['code']
for i in range(5): req('POST', '/v1/auth/email/verify', {'email': A, 'code': '000000' if new_a != '000000' else '000001'}, ip='10.0.5.2')
check('five wrong tries lock the code (the right one then fails)', req('POST', '/v1/auth/email/verify', {'email': A, 'code': new_a}, ip='10.0.5.2')[0] == 400)
req('POST', '/v1/auth/email/request', {'email': B}, ip='10.0.6.1')   # B is rate limited now; use a fresh address for the second person
E2 = 'email-c@example.invalid'; req('POST', '/v1/auth/email/request', {'email': E2}, ip='10.0.6.2')
s, b, h = req('POST', '/v1/auth/email/verify', {'email': E2, 'code': mail(E2)['code']}, ip='10.0.6.3'); CC = cookie_of(h)
check('a second person signs in with their own code', s == 200 and CC and CC != CA)
# per-IP verify limit: 30 per hour
res = [req('POST', '/v1/auth/email/verify', {'email': A, 'code': '000000'}, ip='10.0.7.1')[0] for i in range(31)]
check('per-IP verify limit: 30 tries then 429', res[:30] == [400] * 30 and res[30] == 429, (res[0], res[29], res[30]))

# ---- With Access + session ----
s, b, _ = req('GET', '/v1/me', cookie=CA); meA = json.loads(b)
check('/v1/me from the session', s == 200 and meA['email'] == A and meA['person'] == me['person'] and meA['mode'] == 'email', b)
check('/v1/me session without Access JWT -> 200 (the session is the gate)', req('GET', '/v1/me', jwt=None, cookie=CA)[0] == 200)
s, b, _ = req('GET', '/v1/me', cookie=CC); check('the other session is the other person', json.loads(b)['person'] != meA['person'])
before = cad_hits(); s, b, _ = req('GET', '/v1/documents', cookie=CA)
check('CAD /v1 with Access + session reaches CAD (fake counted)', s == 200 and cad_hits() > before, (s, b[:100]))
before = cad_hits(); s, b, _ = req('GET', '/health', cookie=CA); check('/health with Access + session', s == 200 and cad_hits() > before, s)
check('/studio/ready GET with Access + session (no CAD request, fake harness)', req('GET', '/studio/ready', cookie=CA)[0] in (200, 500, 503))
check('/studio/library with Access + session', req('GET', '/studio/library', cookie=CA)[0] == 200)
check('agent-tokens page with Access + session', req('GET', '/agent-tokens', cookie=CA)[0] == 200)
check('mutating CAD call cross-site with session -> 403', req('POST', '/v1/documents', {}, cookie=CA, origin='https://evil.example')[0] == 403)

# ---- Agent API: token only, no Access, no session ----
s, b, _ = req('POST', '/v1/auth/agent-tokens', {'label': 'Email test agent', 'expires_in_days': 1}, cookie=CA); T = json.loads(b).get('token', '')
check('mint an agent token with Access + session', s == 201 and T.startswith('cadsi_ag_'), s)
h0 = cad_hits()
s, b, _ = req('GET', '/api/v1/agent/library', jwt=None, bearer=T)
check('agent API with token only (no Access, no session) -> 200', s == 200, (s, b[:100]))
s, b, _ = req('PUT', '/api/v1/agent/library/files/Email%20test/p.step', jwt=None, bearer=T, raw=b'ISO-10303-21;\nEND-ISO-10303-21;\n', headers={'content-type': 'model/step'})
check('agent API PUT with token only -> 201', s == 201, (s, b[:100]))
check('agent API without a token -> 401 (never Access, never session)', req('GET', '/api/v1/agent/library', jwt=None)[0] == 401 and req('GET', '/api/v1/agent/library', jwt='a', cookie=CA)[0] == 401)
s, b, _ = req('GET', '/studio/library', cookie=CA)
check('own-library listing uses the session person', s == 200 and 'Email test/p.step' in [f['path'] for f in json.loads(b)['files']], b[:200])
s, b, _ = req('GET', '/studio/library', cookie=CC); check("other person's library does not list it", s == 200 and 'Email test/p.step' not in b.decode())
check('agent token does not open CAD or the library page (needs the session)', req('GET', '/v1/documents', jwt=None, bearer=T)[0] == 401 and req('GET', '/v1/documents', bearer=T)[0] == 401 and req('GET', '/studio/library', bearer=T)[0] == 401)
check('agent API, own-library listing and token checks made zero CAD requests', cad_hits() == h0, (h0, cad_hits()))

# ---- Sign out ----
check('sign out cross-site -> 403 (session stays)', req('DELETE', '/v1/auth/session', cookie=CA, origin='https://evil.example')[0] == 403 and req('GET', '/v1/me', cookie=CA)[0] == 200)
s, b, h = req('DELETE', '/v1/auth/session', cookie=CA)
check('DELETE /v1/auth/session -> 204 and clears the cookie', s == 204 and 'Max-Age=0' in (h.get('Set-Cookie') or ''), (s, h.get('Set-Cookie')))
check('after sign out the same cookie is dead: /v1/me 401, CAD 401', req('GET', '/v1/me', cookie=CA)[0] == 401 and req('GET', '/v1/documents', cookie=CA)[0] == 401 and req('GET', '/health', cookie=CA)[0] == 401)
check('sign out of A did not end the other session', req('GET', '/v1/me', cookie=CC)[0] == 200)
check('sign out works with Access only (no session needed)', req('DELETE', '/v1/auth/session')[0] == 204)

# ---- Logs never carry an email, a code or a token ----
log = ''
for f in ('/tmp/cadsi-agenttest-dev.log',):
    try: log += open(f, errors='replace').read()
    except OSError: pass
secrets = [A, B, E2, D, code_a, new_a, CA.split('=', 1)[1], CC.split('=', 1)[1], T]
check('dev log has no email, code or token', log != '' and not any(x in log for x in secrets), [x[:6] for x in secrets if x in log])
print('FAILURES:', fails); sys.exit(1 if fails else 0)
