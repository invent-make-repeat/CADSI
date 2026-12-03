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
                'domains': list(SHARE_DOMAINS), 'address': address_of(document_id)}
        if found:
            _, deploy = found
            info['credential'] = deploy.credential_present(stored=stored_token(share_vault(server)))
            info['setup'] = None if info['credential'] else deploy.SETUP_HELP
            info['link'] = deploy.design_url(deploy.config(), slug_of(document_id))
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
    def share_publish(document_id: str):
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
        if not LOCK.acquire(blocking=False):
            raise HTTPException(409, 'A publish is already running. Wait for it to finish.')
        try:
            with tempfile.TemporaryDirectory(prefix='steve-share-') as scratch:
                out = f'{scratch}/share'
                try:
                    info = publish.publish(project, out, name=title(document_id), slug=slug_of(document_id))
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
                  'revision': info['revision'], 'url': result['url'], 'deployment': result.get('id')}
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
