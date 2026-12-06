"""CADSI Studio container: the CAD SI CAD server (LocalCadServer) behind the Worker, plus health checks.

Port 8080 is reachable only from the Worker's Durable Object (Cloudflare Containers have no public ingress), and the
Worker forwards only Access-verified requests. enableInternet is false.

GET  /health            cheap liveness, no CAD import (wake checks)
GET  /kernel            imports CadQuery/OCP + CADSI modules, builds a test solid (from health_app)
     /__cadsi/*         storage sync with the Durable Object (never forwarded from the internet; the Worker blocks it)
     /__cadsi/docs/<id> a document's /docs tree files (docs/nodes/*.md, docs/data/*): read, or written by the Worker's
                        agent library API only after the steve-docs build accepts the whole tree (else nothing changes)
     everything else    proxied to LocalCadServer on loopback, with its per-launch session header added here

Lasting storage is R2, driven by the Durable Object: on a cold start it writes every saved file back here
(PUT /__cadsi/file), then calls /__cadsi/start, and only then does the CAD server start. After changes it reads
/__cadsi/manifest and copies changed files to R2. The disk here is wiped whenever the container sleeps.
"""
import hashlib
import os
import re
import threading
import time
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

import health_app
from steve_desktop.cad_resources import available_cpus

DATA = Path(os.environ.get('CADSI_DATA', '/data/CADSI'))
SKIP_DIRS = {'cache'}            # rebuildable: never stored
MAX_FILE = 32 * 1024 * 1024      # larger files are not stored (reported in the manifest)
BOOTED = time.time()
# What this image is (test/gen-image-version.py). The Worker compares it with the version it expects and replaces an
# older running container (after storing its files, and never during a build).
try:
    IMAGE_VERSION = (Path(__file__).resolve().parent / 'image-version.txt').read_text().strip()
except OSError:
    IMAGE_VERSION = 'unknown'
SOLVER_NODE = Path('/opt/cadsi/vendor/solver/node')

app = FastAPI(title='CADSI Studio', docs_url=None, redoc_url=None, openapi_url=None)
state = {'server': None, 'restored': 0, 'started_at': None}
lock = threading.Lock()
_hash_cache = {}                  # path -> (mtime_ns, size, sha256)
client = httpx.AsyncClient(timeout=httpx.Timeout(600, connect=5))


@app.get('/health')
def health():
    return {'ok': True, 'uptime_s': round(time.time() - BOOTED, 1), 'cad_server': state['server'] is not None,
            'image_version': IMAGE_VERSION, 'sketch_solver_node': SOLVER_NODE.is_file(),
            'cpus': available_cpus(), 'host_cpus': os.cpu_count()}


app.add_api_route('/kernel', health_app.kernel, methods=['GET'])


def _safe(rel: str) -> Path:
    if not rel or rel.startswith('/') or '\\' in rel or any(p in ('', '.', '..') for p in rel.split('/')):
        raise HTTPException(400, 'bad path')
    if rel.split('/')[0] in SKIP_DIRS:
        raise HTTPException(400, 'not stored')
    return DATA / rel


def _sha(path: Path, st) -> str:
    key = str(path)
    hit = _hash_cache.get(key)
    if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
        return hit[2]
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    _hash_cache[key] = (st.st_mtime_ns, st.st_size, h.hexdigest())
    return h.hexdigest()


@app.get('/__cadsi/status')
def status():
    server = state['server']
    busy = 0
    if server is not None:
        with server.lock:
            busy = sum(1 for b in server.state['builds'].values() if b.get('status') in ('queued', 'running'))
    return {'started': server is not None, 'restored': state['restored'], 'image_version': IMAGE_VERSION, 'builds_running': busy}


@app.put('/__cadsi/file')
async def put_file(request: Request, path: str, sha256: str):
    if state['server'] is not None:
        raise HTTPException(409, 'already started')
    target = _safe(path)
    data = await request.body()
    if hashlib.sha256(data).hexdigest() != sha256:
        raise HTTPException(422, 'checksum mismatch')
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + '.restore-tmp')
    tmp.write_bytes(data)
    os.replace(tmp, target)
    state['restored'] += 1
    return {'ok': True}


@app.post('/__cadsi/start')
async def start(request: Request):
    body = await request.json()
    with lock:
        if state['server'] is not None:
            return {'started': True, 'already': True}
        if body.get('expected') != state['restored']:
            raise HTTPException(409, f"restored {state['restored']} of {body.get('expected')} files; not starting")
        DATA.mkdir(parents=True, exist_ok=True)
        from steve_desktop.cad_server import LocalCadServer
        server = LocalCadServer(DATA)
        for _ in range(100):
            if server.server.started:
                break
            time.sleep(0.1)
        if not server.server.started:
            raise HTTPException(503, 'CAD server did not start')
        state['server'] = server
        state['started_at'] = time.time()
    return {'started': True}


@app.get('/__cadsi/manifest')
def manifest():
    if state['server'] is None:
        raise HTTPException(409, 'not started')
    files, skipped = {}, []
    for root, dirs, names in os.walk(DATA):
        rel_root = Path(root).relative_to(DATA)
        if rel_root == Path('.'):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in names:
            if name.endswith(('.tmp', '.restore-tmp')):
                continue
            path = Path(root) / name
            try:
                st = path.stat()
            except OSError:
                continue
            rel = path.relative_to(DATA).as_posix()
            if st.st_size > MAX_FILE:
                skipped.append({'path': rel, 'size': st.st_size})
                continue
            try:
                files[rel] = [_sha(path, st), st.st_size]
            except OSError:
                continue
    return {'files': files, 'skipped': skipped}


@app.get('/__cadsi/file')
def get_file(path: str):
    target = _safe(path)
    if not target.is_file():
        raise HTTPException(404, 'missing')
    return Response(target.read_bytes(), media_type='application/octet-stream')



# ---- a document's /docs tree (tools/steve-docs), written for the agent library API ----------------------------------
# The same files the in-app Docs view reads (steve_desktop/cad_docs.py): <project>/docs/nodes/<id>.md and
# <project>/docs/data/<id>.yaml|.yml|.json. Nothing else is written here (no docs/checks.py: that is Python).
DOC_FILE = re.compile(r'^(nodes/[A-Za-z][A-Za-z0-9._-]{1,79}\.md|data/[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(yaml|yml|json))$')
DOC_ID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
MAX_DOC_FILE = 512 * 1024
MAX_DOC_FILES = 500


def _docs_project(document_id: str) -> Path:
    server = state['server']
    if server is None:
        raise HTTPException(503, 'not started')
    if not DOC_ID.match(document_id):
        raise HTTPException(404, 'Document not found')
    entry = server.state['documents'].get(document_id)
    if not entry or entry.get('deleted_at') or entry.get('kind') not in ('part', 'design'):
        raise HTTPException(404, 'Document not found')
    return server.project_for(document_id).folder


def _docs_files(project: Path) -> list:
    out = []
    docs = project / 'docs'
    for folder in ('nodes', 'data'):
        for path in sorted((docs / folder).glob('*')) if (docs / folder).is_dir() else []:
            rel = f'{folder}/{path.name}'
            if path.is_file() and DOC_FILE.match(rel):
                data = path.read_bytes()
                out.append({'path': rel, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
    return out


def _docs_problems(exc, docs: Path) -> list:
    problems = []
    for e in getattr(exc, 'errors', None) or [exc]:
        path, line, message = getattr(e, 'path', None), getattr(e, 'line', None), getattr(e, 'message', None) or str(e)
        rel = ''
        if path:
            try:
                rel = Path(path).resolve().relative_to(docs.resolve()).as_posix()
            except (ValueError, OSError):
                rel = Path(str(path)).name
        code = ''
        if rel and line and (docs / rel).is_file():
            lines = (docs / rel).read_text(encoding='utf-8', errors='replace').split('\n')
            code = lines[line - 1].strip()[:200] if 0 < line <= len(lines) else ''
        problems.append({'file': rel or 'docs', 'line': line or 0, 'code': code, 'what': 'docs error', 'why': str(message)[:500]})
    return problems


@app.get('/__cadsi/docs/{document_id}')
def docs_read(document_id: str, path: str | None = None):
    project = _docs_project(document_id)
    if path is not None:
        if not DOC_FILE.match(path) or not (project / 'docs' / path).is_file():
            raise HTTPException(404, 'No such docs file.')
        return Response((project / 'docs' / path).read_bytes(), media_type='text/plain; charset=utf-8')
    return {'document_id': document_id, 'files': _docs_files(project)}


@app.post('/__cadsi/docs/{document_id}')
async def docs_write(document_id: str, request: Request):
    """{files: {rel: text}}: written together, then the whole tree must pass the steve-docs build (the same build the
    in-app Docs view runs); otherwise every file is put back as it was and the reply lists every problem."""
    import shutil
    import tempfile
    from steve_desktop.cad_docs import BUILD, IN_APP, library
    project = _docs_project(document_id)
    body = await request.json()
    files = body.get('files') if isinstance(body, dict) else None
    if not isinstance(files, dict) or not files:
        raise HTTPException(400, 'Send files: {path: text}.')
    for rel, text in files.items():
        if not isinstance(rel, str) or not DOC_FILE.match(rel):
            raise HTTPException(400, f'Not a docs file path: {str(rel)[:100]}')
        if not isinstance(text, str) or len(text.encode('utf-8')) > MAX_DOC_FILE:
            raise HTTPException(400, f'{rel}: text of at most 512 KB.')
    lib = library()
    if lib is None:
        raise HTTPException(501, 'The steve-docs tools are not part of this install.')
    docs = project / 'docs'
    with BUILD:
        existing = {f['path'] for f in _docs_files(project)}
        if len(existing | set(files)) > MAX_DOC_FILES:
            raise HTTPException(400, f'A document keeps at most {MAX_DOC_FILES} docs files.')
        before = {rel: (docs / rel).read_bytes() if (docs / rel).is_file() else None for rel in files}
        made_docs = not docs.exists()
        changed = [rel for rel, text in files.items() if before[rel] != text.encode('utf-8')]
        for rel in changed:
            target = docs / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_name(target.name + '.tmp')
            tmp.write_text(files[rel], encoding='utf-8')
            os.replace(tmp, target)
        out = Path(tempfile.mkdtemp(prefix='docs-check-'))
        try:
            from steve_desktop.cad_docs import docs_project
            report = lib.build(docs_project(state['server'], document_id), out, profile=IN_APP)
        except ValueError as exc:
            problems = _docs_problems(exc, docs)
            for rel in changed:
                if before[rel] is None:
                    (docs / rel).unlink(missing_ok=True)
                else:
                    (docs / rel).write_bytes(before[rel])
            if made_docs:
                shutil.rmtree(docs, ignore_errors=True)
            else:
                for folder in ('nodes', 'data'):
                    if (docs / folder).is_dir() and not any((docs / folder).iterdir()):
                        (docs / folder).rmdir()
            return JSONResponse({'stored': False, 'problems': problems}, status_code=422)
        finally:
            shutil.rmtree(out, ignore_errors=True)
    return {'stored': True, 'changed': sorted(changed), 'unchanged': sorted(set(files) - set(changed)),
            'pages': sorted(report['pages']), 'files': _docs_files(project)}


HOP = {'host', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'upgrade', 'proxy-authorization',
       'origin', 'referer', 'cookie', 'content-length', 'accept-encoding'}


@app.api_route('/{rest:path}', methods=['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
async def proxy(rest: str, request: Request):
    if rest.startswith('__cadsi'):
        raise HTTPException(404, 'not found')
    server = state['server']
    if server is None:
        return JSONResponse({'detail': 'The CAD server is starting. Try again in a moment.'}, status_code=503)
    headers = {k: v for k, v in request.headers.items() if k.lower() not in HOP and not k.lower().startswith('cf-')}
    headers['x-steve-session'] = server.token
    url = server.url + '/' + rest + (('?' + request.url.query) if request.url.query else '')
    upstream = await client.send(client.build_request(request.method, url, headers=headers, content=await request.body()), stream=True)
    out = {k: v for k, v in upstream.headers.items() if k.lower() not in ('content-length', 'transfer-encoding', 'connection', 'content-encoding')}

    async def body():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()
    return StreamingResponse(body(), status_code=upstream.status_code, headers=out)
