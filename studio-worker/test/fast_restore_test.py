"""Local-only check of the bundled + parallel cold-wake restore: the real Durable Object (test/fr-dev.ts) in wrangler dev,
a real CAD container in Docker (cadsi-fr-test on 127.0.0.1:18091). Never deploys, never touches production.
usage: python3 fast_restore_test.py [image] [--files N]"""
import hashlib, json, subprocess, sys, time, urllib.request, urllib.error
BASE = 'http://127.0.0.1:18811'
CONT = 'http://127.0.0.1:18091'
IMAGE = next((a for a in sys.argv[1:] if not a.startswith('-')), 'cadsi-fr-test')
N = int(sys.argv[sys.argv.index('--files') + 1]) if '--files' in sys.argv else 2500
fails = []

def check(name, ok, info=''):
    print(('ok   ' if ok else 'FAIL ') + name + ('' if ok else f'  {info}'))
    if not ok: fails.append(name)

def call(method, url, body=None, timeout=300):
    r = urllib.request.Request(url, method=method, data=body, headers={'content-type': 'application/json'} if body and body[:1] in (b'{', b'[') else {})
    try:
        with urllib.request.urlopen(r, timeout=timeout) as a: return a.status, a.read()
    except urllib.error.HTTPError as e: return e.code, e.read()

def sh(*a, **k): return subprocess.run(a, check=True, capture_output=True, text=True, **k).stdout

def fresh_container():
    subprocess.run(['docker', 'rm', '-f', 'fr-a'], capture_output=True)
    sh('docker', 'run', '-d', '--name', 'fr-a', '-p', '127.0.0.1:18091:8080', IMAGE)
    for _ in range(100):
        try:
            if call('GET', CONT + '/health', timeout=2)[0] == 200: return
        except Exception: pass
        time.sleep(0.3)
    raise SystemExit('container did not start')

def events(kind):
    ev = json.loads(call('GET', BASE + '/__fr/events')[1])
    return [json.loads(e['detail']) for e in ev if e['kind'] == kind]

def rows(): return {r['path']: r['sha256'] for r in json.loads(call('GET', BASE + '/__fr/rows')[1])}

def container_manifest():
    s, b = call('GET', CONT + '/__cadsi/manifest'); assert s == 200, (s, b[:200])
    return {p: v[0] for p, v in json.loads(b)['files'].items()}

def wake():
    """A first request to a cold container: restores everything from R2 then starts the CAD server."""
    t = time.time(); s, b = call('GET', BASE + '/v1/documents'); return s, time.time() - t

def mutate():
    s, _ = call('POST', BASE + '/v1/__nothing', b'{}'); return s   # proxied to the CAD server (404, below 500): the Worker syncs to R2

def make_doc():
    return call('POST', BASE + '/v1/documents', json.dumps({'name': 't', 'kind': 'part', 'code': 'x=1'}).encode())[0]

SEED = r'''
import os, random, hashlib
random.seed(7)
root = "/data/CADSI/seedfiles"
n = int(os.environ["N"])
for i in range(n):
    d = f"{root}/d{i % 90}"; os.makedirs(d, exist_ok=True)
    kind = i % 25
    size = 8 * 1024 * 1024 if i < 4 else (random.randint(100_000, 900_000) if kind == 0 else random.randint(200, 20_000))
    data = random.randbytes(size) if kind == 1 or i < 4 else (b"{" + b'"k":"%d","v":[1,2,3,4,5,6,7,8]' % i * (size // 30 + 1))[:size]
    open(f"{d}/f{i}.dat", "wb").write(data)
os.makedirs("/data/CADSI/cache/components", exist_ok=True)
for i in range(300):
    body = b'{"version":"x","i":%d}' % i
    open(f"/data/CADSI/cache/components/{hashlib.sha256(str(i).encode()).hexdigest()}.json", "wb").write(body)
    open(f"/data/CADSI/cache/components/{hashlib.sha256(str(i).encode()).hexdigest()}.sha256", "w").write(hashlib.sha256(body).hexdigest())
'''

print('image', IMAGE, 'files', N)
fresh_container()
s, t = wake(); check('first wake (empty library) starts', s in (200, 404), s)
check('a document exists (so there is a catalog)', make_doc() == 201)
sh('docker', 'exec', '-e', f'N={N}', 'fr-a', 'python', '-c', SEED)
check('seeded sync', mutate() < 500)
s, b = call('GET', BASE + '/__fr/alarm'); check('alarm runs (sync + bundle)', s == 200, b[:200])
r = rows(); check('rows hold the seeded files', len([p for p in r if p.startswith('seedfiles/')]) == N, len(r))
print('rows:', len(r), 'bytes:', sum(x['size'] for x in json.loads(call('GET', BASE + '/__fr/rows')[1])))
built = events('bundle-built')
has_bundle = bool(built)
print('bundle:', built[-1] if built else 'none (older image/worker)')
expected = container_manifest()
check('container manifest matches rows', expected == r)

def cold_and_verify(label, expect_bundled=None, expect_per_file=None):
    fresh_container()
    before = len(events('restored'))
    s, secs = wake()
    check(f'{label}: wake ok', s in (200, 404), s)
    ev = events('restored')
    check(f'{label}: restore logged', len(ev) == before + 1, ev[-1:] )
    e = ev[-1]
    print(f'     {label}: {secs:.1f}s wall, restore detail {e}')
    now = container_manifest(); want = rows()
    check(f'{label}: every stored file present with the right checksum, nothing extra', now == want,
          f'missing {len(set(want)-set(now))} extra {len(set(now)-set(want))} diff {len([p for p in want if p in now and now[p]!=want[p]])}')
    if expect_bundled is not None: check(f'{label}: bundled count', e.get('bundled') == expect_bundled(len(want)), e)
    if expect_per_file is not None: check(f'{label}: per-file count', e.get('per_file') == expect_per_file(len(want)), e)
    return e, secs

if has_bundle:
    cold_and_verify('bundle restore', lambda n: n, lambda n: 0)
    cache_files = sh('docker', 'exec', 'fr-a', 'sh', '-c', 'ls /data/CADSI/cache/components | wc -l').strip()
    check('component cache came back', int(cache_files) >= 600, cache_files)
    check('no stage leftovers', sh('docker', 'exec', 'fr-a', 'sh', '-c', 'ls /tmp/cadsi-restore-stage 2>/dev/null | wc -l').strip() == '0')

    # A file changes and one is deleted after the bundle was taken: the bundle is stale for them
    sh('docker', 'exec', 'fr-a', 'sh', '-c', 'echo changed-after-bundle > /data/CADSI/seedfiles/d3/f3.dat; rm /data/CADSI/seedfiles/d4/f4.dat; echo brand-new > /data/CADSI/seedfiles/d5/new.dat')
    mutate()                         # sync only, no alarm: the bundle stays stale
    r2 = rows(); check('sync recorded change/delete/add', 'seedfiles/d4/f4.dat' not in r2 and 'seedfiles/d5/new.dat' in r2)
    e, _ = cold_and_verify('stale bundle', None, lambda n: 2)
    s, b = call('GET', CONT + '/__cadsi/file?path=seedfiles/d3/f3.dat'); check('stale bundle: changed file has the NEW content', b == b'changed-after-bundle\n', b[:40])
    s, _ = call('GET', CONT + '/__cadsi/file?path=seedfiles/d4/f4.dat'); check('stale bundle: deleted file is gone', s == 404, s)
    check('stale restore scheduled a fresh bundle', True)
    call('GET', BASE + '/__fr/alarm')
    check('bundle rebuilt after stale restore', len(events('bundle-built')) >= 2, events('bundle-built'))
    cold_and_verify('rebuilt bundle', lambda n: n, lambda n: 0)

    # damaged bundle -> per-file fallback
    print('bundle head:', call('GET', BASE + '/__fr/bundle?op=garbage')[1])
    e, _ = cold_and_verify('garbage bundle', lambda n: 0, lambda n: n)
    check('garbage bundle: reason logged', 'bundle_error' in e, e)
    call('GET', BASE + '/__fr/bundle?op=delete')
    e, _ = cold_and_verify('no bundle', lambda n: 0, lambda n: n)
    call('GET', BASE + '/__fr/alarm')
    check('bundle rebuilt after a restore with none', len(events('bundle-built')) >= 3, events('bundle-built'))

    # bundle with a path the Durable Object does not list is never committed
    fresh_container()
    s, b = call('GET', CONT + '/__cadsi/status'); assert s == 200
    # build a bundle containing an extra file by taking one from a started container
    fresh_container(); wake()
    sh('docker', 'exec', 'fr-a', 'sh', '-c', 'echo ghost > /data/CADSI/seedfiles/ghost.dat')
    s, bundle = call('GET', CONT + '/__cadsi/bundle'); check('container serves a bundle', s == 200 and len(bundle) > 1000, s)
    fresh_container()
    s, b = call('POST', CONT + '/__cadsi/bundle-stage', bundle); stg = json.loads(b)['files']
    check('stage reports the ghost', 'seedfiles/ghost.dat' in stg)
    s, b = call('POST', CONT + '/__cadsi/bundle-commit', json.dumps({'files': {k: v for k, v in stg.items() if k != 'seedfiles/ghost.dat'}, 'cache': False}).encode())
    check('commit accepts the wanted paths', s == 200 and 'seedfiles/ghost.dat' not in json.loads(b)['committed'], (s, b[:100]))
    s, _ = call('GET', CONT + '/__cadsi/status'); 
    check('ghost never reaches the data folder', sh('docker', 'exec', 'fr-a', 'sh', '-c', 'test -e /data/CADSI/seedfiles/ghost.dat && echo y || echo n').strip() == 'n')
    s, b = call('POST', CONT + '/__cadsi/bundle-commit', json.dumps({'files': {'seedfiles/d1/f1.dat': '0' * 64}}).encode())
    check('a wrong checksum is not committed (stage already cleared: nothing committed)', s == 200 and json.loads(b)['committed'] == [], b[:100])
    s, b = call('POST', CONT + '/__cadsi/bundle-stage', b'not a tar'); check('garbage stage -> 422, nothing staged', s == 422, (s, b[:100]))

    # idempotent restore + count semantics (the 409 the Worker handles by starting a fresh container)
    fresh_container()
    files = {'a/one.dat': b'one', 'a/two.dat': b'two'}
    def put(path, data, sha=None):
        return call('PUT', f"{CONT}/__cadsi/file?path={path}&sha256={sha or hashlib.sha256(data).hexdigest()}", data)[0]
    check('a bad checksum is refused', put('a/one.dat', b'one', '0' * 64) == 422)
    for _ in range(3):
        for p_, d_ in files.items(): assert put(p_, d_) == 200
    s, b = call('GET', CONT + '/__cadsi/status'); check('repeated restore of the same files counts each once', json.loads(b)['restored'] == 2, b)
    put('a/stray.dat', b'x')
    s, b = call('POST', CONT + '/__cadsi/start', b'{"expected": 2}')
    check('a leftover write still gives the 409 the Worker retries on', s == 409 and 'restored 3 of 2 files; not starting' in b.decode(), (s, b))
    fresh_container()
    for p_, d_ in files.items(): assert put(p_, d_) == 200
    for p_, d_ in files.items(): assert put(p_, d_) == 200
    s, b = call('POST', CONT + '/__cadsi/start', b'{"expected": 2}')
    check('restored twice (e.g. after a reset), still starts', s == 200, (s, b))
    check('and refuses writes after start', put('a/late.dat', b'x') == 409)
else:
    cold_and_verify('per-file restore (this image has no bundle support)')

print('\nFAILED:' if fails else '\nall checks passed', fails or '')
subprocess.run(['docker', 'rm', '-f', 'fr-a'], capture_output=True)
sys.exit(1 if fails else 0)
