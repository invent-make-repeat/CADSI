"""Deploy a published share folder (publish.py output) to Cloudflare Pages with the Pages direct-upload API.

The token is read from the environment (STEVE_SHARE_CF_TOKEN) or, on macOS, from the Keychain item
"steve-share-cloudflare". It is never written anywhere: not to a file, a log or an error message.

Token scope needed, and nothing more: Account > Cloudflare Pages > Edit, limited to the one account.
The Pages project, its D1 binding and the Cloudflare Access application are set up once, outside this module;
this only uploads files and creates a deployment.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import subprocess
import sys
import re
import shutil
import tempfile
import html
import uuid
from pathlib import Path
import urllib.error
import urllib.request

HERE = Path(__file__).resolve().parent
API = 'https://api.cloudflare.com/client/v4'
ENV_TOKEN = 'STEVE_SHARE_CF_TOKEN'
KEYCHAIN_SERVICE = 'steve-share-cloudflare'
TYPES = {'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json',
         '.glb': 'model/gltf-binary', '.step': 'application/step', '.svg': 'image/svg+xml'}

SETUP_HELP = (
    'Cloudflare is not set up for sharing yet. Create a Cloudflare API token with one permission, '
    'Account > Cloudflare Pages > Edit, limited to your account. Then store it on this Mac: open Terminal and run\n'
    f'    security add-generic-password -s {KEYCHAIN_SERVICE} -a steve -w\n'
    'and paste the token when it asks (it is not echoed and is not saved in your shell history). '
    'Alternatively set the environment variable ' + ENV_TOKEN + ' before starting STEVE. Then try Publish again.'
)


class ShareError(Exception):
    """A failure with a message written for the person clicking Publish."""


def config() -> dict:
    data = json.loads((HERE / 'share.config.json').read_text(encoding='utf-8'))
    data['account_id'] = os.environ.get('STEVE_SHARE_ACCOUNT_ID') or data['account_id']
    data['project'] = os.environ.get('STEVE_SHARE_PROJECT') or data['project']
    return data


def find_token(run=subprocess.run, environ=os.environ, platform=None) -> str | None:
    """The token, or None. Looks in the environment first, then the macOS Keychain."""
    token = (environ.get(ENV_TOKEN) or '').strip()
    if token:
        return token
    if (platform or sys.platform) == 'darwin':
        try:
            found = run(['security', 'find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], capture_output=True, text=True, timeout=20)
        except (OSError, subprocess.SubprocessError):
            return None
        if found.returncode == 0 and found.stdout.strip():
            return found.stdout.strip()
    return None


def credential_present(**kw) -> bool:
    return find_token(**kw) is not None


def worker_source() -> str:
    """Advanced-mode worker: the comments function on /api/comments, everything else from the uploaded files."""
    comments = (HERE / 'functions' / 'api' / 'comments.js').read_text(encoding='utf-8')
    return comments + ("\nexport default {\n  async fetch(request, env) {\n    const { pathname } = new URL(request.url);\n"
                       "    if (pathname === '/api/comments') return onRequest({ request, env });\n    return env.ASSETS.fetch(request);\n  },\n};\n")


def worker_bundle(source: str) -> bytes:
    boundary = '----steve' + uuid.uuid4().hex
    parts = [('metadata', None, 'application/json', json.dumps({'main_module': 'worker.js'})),
             ('worker.js', 'worker.js', 'application/javascript+module', source)]
    out = b''
    for name, filename, ctype, body in parts:
        disposition = f'form-data; name="{name}"' + (f'; filename="{filename}"' if filename else '')
        out += f'--{boundary}\r\nContent-Disposition: {disposition}\r\nContent-Type: {ctype}\r\n\r\n'.encode() + body.encode() + b'\r\n'
    out += f'--{boundary}--\r\n'.encode()
    return out


def multipart(fields):
    """fields: (name, filename|None, content-type, bytes). Returns (body, content-type)."""
    boundary = '----steve' + uuid.uuid4().hex
    body = b''
    for name, filename, ctype, data in fields:
        disposition = f'form-data; name="{name}"' + (f'; filename="{filename}"' if filename else '')
        body += f'--{boundary}\r\nContent-Disposition: {disposition}\r\n'.encode()
        body += (f'Content-Type: {ctype}\r\n' if ctype else '').encode() + b'\r\n' + data + b'\r\n'
    return body + f'--{boundary}--\r\n'.encode(), f'multipart/form-data; boundary={boundary}'


def request(method, path, token, body=None, content_type='application/json', urlopen=urllib.request.urlopen):
    data = body if isinstance(body, bytes) else (None if body is None else json.dumps(body).encode())
    req = urllib.request.Request(API + path, data=data, method=method,
                                 headers={'Authorization': f'Bearer {token}', **({'Content-Type': content_type} if data is not None else {})})
    try:
        with urlopen(req, timeout=120) as response:
            payload = json.loads(response.read() or b'{}')
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise ShareError('Cloudflare did not accept the token. Check that it has Account > Cloudflare Pages > Edit for your account, '
                             'then store it again (see the setup steps).') from None
        if exc.code == 404:
            raise ShareError('The Cloudflare Pages project for shares was not found. It may have been deleted; ask for it to be set up again.') from None
        if exc.code == 429:
            raise ShareError('Cloudflare asked us to slow down. Wait a minute and try again.') from None
        raise ShareError(f'Cloudflare refused the request (HTTP {exc.code}). Try again; if it keeps happening, report it.') from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise ShareError('Could not reach Cloudflare. Check the internet connection and try again.') from None
    if not payload.get('success', True):
        raise ShareError('Cloudflare reported a problem: ' + '; '.join(e.get('message', '') for e in payload.get('errors', []))[:300])
    return payload


def slugify(name: str, document_id: str) -> str:
    """A stable path segment for one design: its name plus the start of its id, so renaming keeps the link only if the id part is kept."""
    base = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:32] or 'design'
    return f"{base}-{re.sub(r'[^a-z0-9]', '', document_id.lower())[:6]}"


def design_url(cfg, slug: str) -> str:
    return cfg['url'].rstrip('/') + f'/d/{slug}/'


def compose(sites: Path, dest: Path):
    """The whole site: every published design under /d/<slug>/ and an index listing them. Republishing one design only
    replaces its own folder in `sites`, so the others are sent again unchanged and stay up."""
    dest.mkdir(parents=True, exist_ok=True)
    items = []
    for folder in sorted(p for p in Path(sites).iterdir() if p.is_dir()) if Path(sites).is_dir() else []:
        data = json.loads((folder / 'viewer-data.json').read_text(encoding='utf-8'))
        shutil.copytree(folder, dest / 'd' / folder.name, ignore=shutil.ignore_patterns('_headers'))
        items.append((folder.name, data.get('title') or folder.name))
    rows = ''.join(f'<li><a href="d/{html.escape(s)}/">{html.escape(t)}</a></li>' for s, t in items)
    (dest / 'index.html').write_text('<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Shared designs</title>'
                                     '<body style="font:15px system-ui;margin:2em"><h1>Shared designs</h1><ul>' + rows + '</ul></body>', encoding='utf-8')
    (dest / '_headers').write_text('/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex, nofollow\n  Cache-Control: no-store\n', encoding='utf-8')


def asset_key(path: Path, b64: str) -> str:
    return hashlib.sha256((b64 + path.suffix.lstrip('.')).encode()).hexdigest()[:32]


def deploy(out_folder, token, cfg=None, call=request, slug=None, sites=None) -> dict:
    """Publish OUT/public as design `slug` (at /d/<slug>/) beside the designs already in `sites`, then create a production
    deployment of the whole site. Returns {id, url} with the design's own link."""
    cfg = cfg or config()
    slug = slug or 'design'
    sites = Path(sites) if sites else Path(tempfile.mkdtemp(prefix='steve-sites-'))
    target = sites / slug
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(Path(out_folder) / 'public', target)
    scratch = Path(tempfile.mkdtemp(prefix='steve-site-'))
    try:
        result = _upload(scratch, sites, token, cfg, call)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    return {'id': result.get('id'), 'url': design_url(cfg, slug), 'deployment_url': result.get('url')}


def _upload(scratch, sites, token, cfg, call) -> dict:
    compose(sites, scratch)
    public = scratch
    account, project = cfg['account_id'], cfg['project']
    files = []
    for path in sorted(public.rglob('*')):
        if path.is_file() and path.name not in ('_headers', '_redirects', '_routes.json'):
            b64 = base64.b64encode(path.read_bytes()).decode()
            files.append({'path': '/' + path.relative_to(public).as_posix(), 'key': asset_key(path, b64), 'b64': b64,
                          'type': TYPES.get(path.suffix, 'application/octet-stream')})
    base = f'/accounts/{account}/pages/projects/{project}'
    jwt = call('GET', base + '/upload-token', token)['result']['jwt']
    hashes = [f['key'] for f in files]
    missing = set(call('POST', '/pages/assets/check-missing', jwt, {'hashes': hashes})['result'])
    todo = [f for f in files if f['key'] in missing]
    for start in range(0, len(todo), 20):
        call('POST', '/pages/assets/upload', jwt, [{'key': f['key'], 'value': f['b64'], 'metadata': {'contentType': f['type']}, 'base64': True}
                                                   for f in todo[start:start + 20]])
    call('POST', '/pages/assets/upsert-hashes', jwt, {'hashes': hashes})
    headers = public / '_headers'
    fields = [('manifest', None, None, json.dumps({f['path']: f['key'] for f in files}).encode()),
              ('branch', None, None, b'main'),
              ('_worker.bundle', '_worker.bundle', 'application/octet-stream', worker_bundle(worker_source())),
              ('_routes.json', '_routes.json', 'application/json', json.dumps({'version': 1, 'include': ['/api/*'], 'exclude': []}).encode())]
    if headers.is_file():
        fields.append(('_headers', '_headers', 'text/plain', headers.read_bytes()))
    body, ctype = multipart(fields)
    result = call('POST', base + '/deployments', token, body, ctype)['result']
    return result
