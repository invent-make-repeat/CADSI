"""Share button: publish the open project as a read-only snapshot and deploy it to Cloudflare Pages.

Runs tools/steve-share (publish.py then deploy.py) for the document's project folder. Only the project's docs and its
current revision are read; nothing in the project is written. The last publish (time, snapshot, link) is kept in the
server's cache folder (cache/share/<document id>.json), never in the project. The Cloudflare token is looked up per
request, first from the Settings vault (credentials.dpapi), then STEVE_SHARE_CF_TOKEN, then the macOS Keychain, and is
not returned or logged here.
"""
import json
import os
import re
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from fastapi import HTTPException, Request
from steve_desktop.paths import RESOURCE_ROOT
from steve_desktop.vault import Vault

LOCK = threading.Lock()
TOKEN_FIELD = 'share_cloudflare_token'

# The only address a share can be given. This is a fixed list, never read from the Cloudflare account: the account
# has other zones and they are not offered. Recording a choice binds nothing: the apex is the CAD kernel Worker, so
# live hosting of a path here waits for the hosted app. Publishing still goes to the Pages site in share.config.json.
SHARE_DOMAINS = ('cadsi.studio',)
# Paths the Worker, Cloudflare or the download host use, so a share never claims them.
RESERVED_FIRST_SEGMENTS = frozenset({'api', 'v1', 'auth', 'oauth', 'login', 'logout', 'assets', 'cdn-cgi', 'dl', 'www', 'admin', 'static'})
PATH_LIMIT = 80


# ───────── Who can open the share: Internal needs a sign-in, Public needs none ─────────
# Share is the permission upgrade: the person picks Internal or Public. A model with no class chosen (pending, or one
# from before the gate with no key) or Confidential is never shared as it is. Before a share, and before a class change
# between Internal and Public, the live share address is checked without credentials:
#   Internal: the address must ask for a sign-in (401/403, or a redirect to a Cloudflare Access login), never content.
#   Public:   the site must open without one (200), and the design's own page may be there or not yet (404).
# Anything else (no answer, another redirect, an error) is "couldn't check" and blocks both, so a wrong answer can only
# ever refuse a share, never put an Internal model on an open page or a Public one behind a login.
SHARE_LEVELS = ('internal', 'public')
PROFILE_FOR = {'internal': ('private', 'access-site'), 'public': ('public', None)}
CHECK_TIMEOUT = 8


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def probe(url: str, timeout=CHECK_TIMEOUT) -> str:
    """'login', 'open', 'missing' or 'unknown' for one unauthenticated GET of `url`. Redirects are not followed, no
    cookie or credential is sent, and the body is not read beyond the status."""
    request = urllib.request.Request(url, method='GET', headers={'User-Agent': 'CADSI-share-check', 'Accept': 'text/html'})
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=timeout) as reply:
            return 'open' if reply.status == 200 else 'unknown'
    except urllib.error.HTTPError as exc:
        code, location = exc.code, exc.headers.get('Location', '') if exc.headers else ''
        if code in (401, 403):
            return 'login'
        if 300 <= code < 400:
            host = urllib.parse.urlsplit(location).hostname or ''
            if host.endswith('.cloudflareaccess.com') or '/cdn-cgi/access/login' in location:
                return 'login'
            return 'unknown'
        return 'missing' if code == 404 else 'unknown'
    except Exception:
        return 'unknown'


PROBE = probe   # tests replace this; nothing else does


def sign_in_status(site: str, page: str) -> str:
    """'required', 'none' or 'unknown' for the live share: the site's front page and this design's own page."""
    front, own = PROBE(site), PROBE(page)
    if front == 'login' and own == 'login':
        return 'required'
    if front == 'open' and own in ('open', 'missing'):
        return 'none'
    return 'unknown'


def level_check(level: str, status: str, site: str) -> dict:
    """Whether a share (or class change) at `level` may go to a live share whose sign-in status is `status`."""
    host = urllib.parse.urlsplit(site).hostname or site
    if status == 'unknown':
        return {'ok': False, 'reason': f'CAD SI couldn’t check whether {host} asks people to sign in, so nothing is shared or changed. Check your connection and try again.'}
    if level == 'internal':
        if status == 'required':
            return {'ok': True, 'reason': f'{host} asks people to sign in before they can see it.'}
        return {'ok': False, 'reason': f'{host} opens without signing in, so an Internal model can’t go there.'}
    if status == 'none':
        return {'ok': True, 'reason': f'{host} opens without signing in.'}
    return {'ok': False, 'reason': f'{host} asks people to sign in, so it can’t hold a Public share. Share it as Internal; a Public address with no sign-in isn’t set up yet.'}


def default_path(slug: str) -> str:
    """Where a design would sit by default: the same /d/<slug> its link has inside the share site."""
    return f'd/{slug}'


def normalize_address(domain, path) -> dict:
    """{'domain', 'path'} for a share address, or ValueError in words for the person. Only SHARE_DOMAINS are accepted;
    the path is lower-case letters, digits and hyphens in up to four segments, with no dots, queries or '..'."""
    chosen = str(domain or '').strip().lower().rstrip('.')
    if chosen not in SHARE_DOMAINS:
        raise ValueError('Only cadsi.studio can be chosen for a share.')
    text = str(path or '').strip().strip('/').lower()
    if not text:
        raise ValueError('Enter a path for the share, for example d/my-design.')
    if len(text) > PATH_LIMIT:
        raise ValueError(f'Keep the path under {PATH_LIMIT} characters.')
    parts = text.split('/')
    if len(parts) > 4 or any(not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', part) for part in parts):
        raise ValueError('Use lower-case letters, numbers and hyphens, with / between up to four parts. No dots, spaces or empty parts.')
    if parts[0] in RESERVED_FIRST_SEGMENTS:
        raise ValueError(f'“{parts[0]}” is kept for CAD SI itself. Start the path with something else.')
    return {'domain': chosen, 'path': '/'.join(parts)}


def address_url(address: dict) -> str:
    return f"https://{address['domain']}/{address['path']}/"


def share_vault(server):
    """The app's encrypted credentials vault, next to the CAD folder (credentials.dpapi)."""
    if getattr(server, 'share_vault', None) is None:
        server.share_vault = Vault(server.folder.parent / 'credentials.dpapi')
    return server.share_vault


def stored_token(vault) -> str | None:
    """The Cloudflare Pages token saved in Settings, or None. Never logs the value."""
    try:
        value = vault.load().get(TOKEN_FIELD)
    except (OSError, ValueError, RuntimeError):
        return None
    token = value.strip() if isinstance(value, str) else ''
    if token:
        from steve_desktop.xai import remember_secret
        remember_secret(token)
        return token
    return None


def save_stored_token(vault, token: str) -> None:
    token = (token or '').strip()
    if not token:
        raise HTTPException(422, 'Paste a Cloudflare API token first.')
    data = vault.load()
    data[TOKEN_FIELD] = token
    vault.save(data)
    from steve_desktop.xai import remember_secret
    remember_secret(token)


def clear_stored_token(vault) -> None:
    data = vault.load()
    if TOKEN_FIELD in data:
        data.pop(TOKEN_FIELD, None)
        vault.save(data)


def cloudflare_status(vault, deploy=None, **find_kw) -> dict:
    """Whether a token is saved and whether Share can use one, without returning the secret."""
    saved = stored_token(vault)
    environ = find_kw.get('environ', os.environ)
    if deploy is not None:
        token = deploy.find_token(stored=saved, **find_kw)
    else:
        token = saved or (environ.get('STEVE_SHARE_CF_TOKEN') or '').strip() or None
    if saved:
        source = 'settings'
    elif (environ.get('STEVE_SHARE_CF_TOKEN') or '').strip():
        source = 'environment'
    elif token:
        source = 'keychain'
    else:
        source = None
    return {'saved': bool(saved), 'ready': token is not None, 'source': source}


def tools():
    """(publish, deploy) modules from tools/steve-share, or None where the tools folder is not shipped."""
    folder = RESOURCE_ROOT / 'tools' / 'steve-share'
    if not folder.is_dir():
        return None
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))
    try:
        import publish, deploy
        return publish, deploy
    except ImportError:
        return None


def plain(exc):
    """A docs or rebuild error as one short sentence per problem: file names, never folder paths."""
    from pathlib import Path
    items = getattr(exc, 'errors', None) or [exc]
    lines = []
    for item in items:
        message = getattr(item, 'message', None) or str(item)
        path = getattr(item, 'path', None)
        lines.append(f'{Path(str(path)).name}: {message}' if path else message)
    return 'Could not build the share. ' + ' '.join(lines)[:600]


def live_share(document_id_slug: str, record: dict | None) -> tuple[str, str] | None:
    """(site, page) for where this design's share is or would be published: the Pages site in share.config.json, never
    the recorded cadsi.studio address (that is not live). None when the sharing tools are not installed."""
    found = tools()
    if found is None:
        return None
    cfg = found[1].config()
    page = (record or {}).get('url') or found[1].design_url(cfg, document_id_slug)
    return cfg['url'], page


def class_change_problem(server, document_id: str, before: dict, level: str) -> str | None:
    """Why a class change between Internal and Public can't happen now, or None. Internal → Public needs a share address
    with no sign-in; Public → Internal needs the address it is (or would be) published at to ask for one. Other changes
    are not checked here."""
    old = before.get('classification')
    if before.get('pending') or before.get('legacy') or {old, level} != {'internal', 'public'}:
        return None
    try:
        slug = tools()[1].slugify((server.state['documents'].get(document_id) or {}).get('name') or 'Design', document_id)
        record = json.loads((server.folder / 'cache' / 'share' / f'{document_id}.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        record = None
    except (TypeError, IndexError):
        return 'The sharing tools are not part of this install, so CAD SI can’t check the share address. The class is unchanged.'
    where = live_share(slug, record)
    if where is None:
        return 'The sharing tools are not part of this install, so CAD SI can’t check the share address. The class is unchanged.'
    check = level_check(level, sign_in_status(*where), where[0])
    if check['ok']:
        return None
    word = 'Public' if level == 'public' else 'Internal'
    return f'The class stays {old.capitalize()}: {check["reason"]} It can’t become {word} until that changes.'


def install(server):
    app = server.app

    def record_path(document_id):
        return server.folder / 'cache' / 'share' / f'{document_id}.json'

    def last(document_id):
        try:
            return json.loads(record_path(document_id).read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return None

    def title(document_id):
        return (server.state['documents'].get(document_id) or {}).get('name') or 'Design'

    def slug_of(document_id):
        found = tools()
        return found[1].slugify(title(document_id), document_id)

    def address_path(document_id):
        return server.folder / 'cache' / 'share' / f'{document_id}.address.json'

    def address_of(document_id):
        """The chosen address (saved, or the default), with where it would be and that nothing serves it there yet."""
        try:
            saved = normalize_address(**json.loads(address_path(document_id).read_text(encoding='utf-8')))
            chosen = True
        except (OSError, ValueError, TypeError):
            saved, chosen = None, False
        if saved is None:
            saved = {'domain': SHARE_DOMAINS[0], 'path': default_path(slug_of(document_id)) if tools() else default_path('design')}
        # live is always False: choosing an address binds nothing (the Worker owns the apex).
        return {**saved, 'url': address_url(saved), 'chosen': chosen, 'live': False}

    def state(document_id):
        project = server.project_for(document_id).folder
        found = tools()
        has_docs = (project / 'docs').is_dir()
        info = {'name': title(document_id), 'docs': has_docs, 'available': found is not None, 'last': last(document_id), 'credential': False, 'setup': None,
                'classification': server.project_for(document_id).classification(), 'destination': None, 'levels': None,
                'domains': list(SHARE_DOMAINS), 'address': address_of(document_id)}
        if found:
            _, deploy = found
            info['credential'] = deploy.credential_present(stored=stored_token(share_vault(server)))
            info['setup'] = None if info['credential'] else deploy.SETUP_HELP
            info['link'] = deploy.design_url(deploy.config(), slug_of(document_id))
            site, page = live_share(slug_of(document_id), info['last'])
            status = sign_in_status(site, page)
            info['destination'] = {'site': site, 'url': page, 'sign_in': status}
            info['levels'] = {level: level_check(level, status, site) for level in SHARE_LEVELS}
            try:
                state_file = json.loads((project / 'project.steve').read_text(encoding='utf-8'))
                info['revision'] = state_file['revisions'][state_file['cursor']]['id']
            except (OSError, ValueError, KeyError, IndexError):
                info['revision'] = None
        return info

    @app.get('/v1/documents/{document_id}/share')
    def share_state(document_id: str):
        return state(document_id)

    @app.put('/v1/documents/{document_id}/share/address')
    async def share_address(document_id: str, request: Request):
        """Record the domain and path chosen for this share. Nothing is bound, deployed or sent to Cloudflare."""
        server.project_for(document_id)
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(422, 'Choose a domain and enter a path.')
        try:
            chosen = normalize_address(body.get('domain'), body.get('path'))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        path = address_path(document_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(chosen, indent=2), encoding='utf-8')
        return state(document_id)

    @app.post('/v1/documents/{document_id}/share/publish')
    async def share_publish(document_id: str, request: Request):
        try:
            body = await request.json()
        except ValueError:
            body = None
        level = body.get('level') if isinstance(body, dict) else None
        return run_publish(document_id, level)

    def run_publish(document_id, level):
        project = server.project_for(document_id).folder
        found = tools()
        if found is None:
            raise HTTPException(501, 'The sharing tools are not part of this install.')
        publish, deploy = found
        if not (project / 'docs').is_dir():
            raise HTTPException(422, 'This project has no docs folder yet, so there is nothing to share. Add docs first.')
        token = deploy.find_token(stored=stored_token(share_vault(server)))
        if not token:
            raise HTTPException(412, deploy.SETUP_HELP)
        if level not in SHARE_LEVELS:
            raise HTTPException(422, 'Choose Internal or Public for this share. A Confidential model, or one with no class chosen, isn’t shared.')
        # The live address, checked now without credentials. Internal only behind a sign-in, Public only with none.
        site, page = live_share(slug_of(document_id), last(document_id))
        check = level_check(level, sign_in_status(site, page), site)
        if not check['ok']:
            raise HTTPException(409, check['reason'] + ' Nothing was published.')
        before = server.project_for(document_id).classification()
        if before.get('classification') != level or before.get('pending') or before.get('legacy'):
            # The person's choice in Share is the class change (the upgrade); the Internal↔Public check above already ran.
            with server.lock:
                try:
                    server.project_for(document_id).set_classification(level)
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from None
        destination, profile = PROFILE_FOR[level]
        if not LOCK.acquire(blocking=False):
            raise HTTPException(409, 'A publish is already running. Wait for it to finish.')
        try:
            with tempfile.TemporaryDirectory(prefix='steve-share-') as scratch:
                out = f'{scratch}/share'
                try:
                    info = publish.publish(project, out, name=title(document_id), slug=slug_of(document_id), destination=destination, profile=profile)
                except ValueError as exc:   # DocsError / DocsErrors: written for people already
                    raise HTTPException(422, plain(exc)) from None
                except Exception:
                    raise HTTPException(500, 'Could not build the share. The model or docs may be missing a built revision; open the project, let it build, and try again.') from None
                try:
                    result = deploy.deploy(out, token, slug=slug_of(document_id), sites=server.folder / 'cache' / 'share' / 'sites')
                except deploy.ShareError as exc:
                    raise HTTPException(502, str(exc)) from None
                except Exception:
                    raise HTTPException(502, 'Publishing failed while sending files to Cloudflare. Try again.') from None
        finally:
            LOCK.release()
        record = {'published_at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'snapshot': info['snapshot'],
                  'revision': info['revision'], 'url': result['url'], 'deployment': result.get('id'), 'level': level}
        # Remembered with the publish for later; the link above is still the Pages one.
        chosen = address_of(document_id)
        if chosen['chosen']:
            record['address'] = {'domain': chosen['domain'], 'path': chosen['path'], 'live': False}
        path = record_path(document_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(record, indent=2), encoding='utf-8')
        return {**state(document_id), 'last': record}

    def cloud_payload():
        found = tools()
        deploy = found[1] if found else None
        return {'cloudflare': cloudflare_status(share_vault(server), deploy)}

    @app.get('/v1/settings/cloud-storage')
    def cloud_storage():
        return cloud_payload()

    @app.put('/v1/settings/cloud-storage')
    async def save_cloud_storage(request: Request):
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(422, 'Paste a Cloudflare API token first.')
        save_stored_token(share_vault(server), body.get('token') or '')
        return cloud_payload()

    @app.delete('/v1/settings/cloud-storage')
    def clear_cloud_storage():
        clear_stored_token(share_vault(server))
        return cloud_payload()
