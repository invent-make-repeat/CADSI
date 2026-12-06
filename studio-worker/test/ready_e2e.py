"""Local /studio/ready wait test (wrangler dev on 127.0.0.1:18808, in-memory CAD start). Never deploys."""
import json, time, urllib.request, urllib.error
from session import sign_in

BASE = 'http://127.0.0.1:18808'
J = json.load(open('/tmp/cadsi-readytest-jwts.json'))
failed = 0

SESS = {}
def req(method, path, jwt=None, origin=BASE, headers=None, nosession=False):
    h = {'Accept': 'application/json'}
    if jwt: h['Cf-Access-Jwt-Assertion'] = J[jwt]
    if jwt in SESS and not nosession: h['Cookie'] = SESS[jwt]
    if origin: h['Origin'] = origin
    if headers: h.update(headers)
    r = urllib.request.Request(BASE + path, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=15) as a:
            body = a.read().decode()
            return a.status, json.loads(body) if body else None
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try: data = json.loads(raw) if raw else None
        except json.JSONDecodeError: data = raw
        return e.code, data

def check(name, ok, detail=None):
    global failed
    if ok:
        print('ok  ' + name)
    else:
        failed += 1
        print('FAIL  ' + name + ('' if detail is None else '  ' + repr(detail)))

s, b = req('GET', '/studio/ready')
check('GET without a session -> 401', s == 401, (s, b))

# The code screen (no session) must never start or even report on CAD; the Cloudflare Access header means nothing here.
s, b = req('GET', '/studio/ready', jwt='a')
check('GET with a stray Access header but no session -> 401', s == 401, (s, b))
s, b = req('POST', '/studio/ready', jwt='a')
check('POST with a stray Access header but no session -> 401 (does not start CAD)', s == 401, (s, b))
SESS['a'] = sign_in(BASE, 'person-a@example.invalid', J['a'])
s, b = req('GET', '/studio/ready', jwt='a')
check('after the code, the wait has not started CAD (starts 0)', s == 200 and b.get('starts') == 0, (s, b))

s, b = req('POST', '/studio/ready', jwt='a', origin=None)
check('POST without Origin -> 403', s == 403, (s, b))

s, b = req('POST', '/studio/ready', jwt='a', origin='https://evil.example')
check('POST cross-site -> 403', s == 403, (s, b))

s, b = req('GET', '/studio/ready', jwt='a')
check('GET while asleep reports asleep and starts 0', s == 200 and b.get('state') == 'asleep' and b.get('starts') == 0 and 'not running' in (b.get('message') or ''), (s, b))
s, b = req('GET', '/studio/ready', jwt='a')
check('a second GET still does not start CAD', s == 200 and b.get('state') == 'asleep' and b.get('starts') == 0, (s, b))

s, cfg = req('GET', '/v1/auth/config', jwt='a')
check('auth config advertises the wait', s == 200 and cfg.get('cad_server_wait') is True and cfg.get('hosted_workspace') is True, (s, cfg))

s, b = req('POST', '/studio/ready', jwt='a')
check('POST starts and returns immediately in starting', s == 200 and b.get('state') == 'starting' and b.get('starts') == 1 and b.get('cold_start') is True, (s, b))
started = time.time()

# Poll GET only: must not increment starts, and should pass through starting -> (failed, because fail-once).
states, last, saw_starting = [], None, b.get('state') == 'starting'
for _ in range(40):
    time.sleep(0.2)
    s, last = req('GET', '/studio/ready', jwt='a')
    states.append(last.get('state') if last else None)
    if last and last.get('starts') not in (1, None):
        break
    if last and last.get('state') in ('failed', 'ready'):
        break
check('GET polls do not start a second time', last is not None and last.get('starts') == 1, last)
check('first wake fails once, without becoming ready', last is not None and last.get('state') == 'failed' and 'could not start' in (last.get('message') or '').lower(), (last, states))
check('failure is visible within the simulated start', time.time() - started < 8, time.time() - started)

s, b = req('GET', '/studio/ready', jwt='a')
check('GET after failure stays failed and does not retry-start', s == 200 and b.get('state') == 'failed' and b.get('starts') == 1, (s, b))

s, b = req('POST', '/studio/ready', jwt='a')
check('POST after failure retries (starts 2)', s == 200 and b.get('starts') == 2 and b.get('state') in ('starting', 'restoring', 'ready'), (s, b))

states, last = [b.get('state')], b
saw_restoring = b.get('state') == 'restoring'
for _ in range(40):
    if last and last.get('state') == 'ready':
        break
    time.sleep(0.2)
    s, last = req('GET', '/studio/ready', jwt='a')
    states.append(last.get('state') if last else None)
    if last and last.get('state') == 'restoring':
        saw_restoring = True
check('retry reaches ready', last is not None and last.get('state') == 'ready' and last.get('starts') == 2, (last, states))
check('retry shows a restoring phase or was already past it', saw_restoring or 'restoring' in states or last.get('state') == 'ready', states)
check('ready message is labeled', 'ready' in (last.get('message') or '').lower(), last)

s, b = req('GET', '/studio/ready', jwt='a')
check('GET after ready does not start again', s == 200 and b.get('state') == 'ready' and b.get('starts') == 2, (s, b))
s, b = req('POST', '/studio/ready', jwt='a')
check('POST after ready does not start again', s == 200 and b.get('state') == 'ready' and b.get('starts') == 2, (s, b))

s, b = req('GET', '/studio/ready')
check('still 401 without a session after start', s == 401, (s, b))
s, b = req('POST', '/studio/ready', jwt='a', nosession=True)
check('still needs the session after start', s == 401, (s, b))

if failed:
    print(f'\n{failed} failed')
    raise SystemExit(1)
print('\nall passed')
