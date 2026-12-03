"""Share button: publish the open project as a read-only snapshot and deploy it to Cloudflare Pages.

Runs tools/steve-share (publish.py then deploy.py) for the document's project folder. Only the project's docs and its
current revision are read; nothing in the project is written. The last publish (time, snapshot, link) is kept in the
server's cache folder (cache/share/<document id>.json), never in the project. The Cloudflare token is looked up per
request from the environment or the macOS Keychain and is not stored, returned or logged here.
"""
import json
import sys
import tempfile
import threading
from datetime import datetime, timezone
from fastapi import HTTPException
from steve_desktop.paths import RESOURCE_ROOT

LOCK = threading.Lock()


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

    def state(document_id):
        project = server.project_for(document_id).folder
        found = tools()
        has_docs = (project / 'docs').is_dir()
        info = {'name': title(document_id), 'docs': has_docs, 'available': found is not None, 'last': last(document_id), 'credential': False, 'setup': None}
        if found:
            _, deploy = found
            info['credential'] = deploy.credential_present()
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

    @app.post('/v1/documents/{document_id}/share/publish')
    def share_publish(document_id: str):
        project = server.project_for(document_id).folder
        found = tools()
        if found is None:
            raise HTTPException(501, 'The sharing tools are not part of this install.')
        publish, deploy = found
        if not (project / 'docs').is_dir():
            raise HTTPException(422, 'This project has no docs folder yet, so there is nothing to share. Add docs first.')
        token = deploy.find_token()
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
        path = record_path(document_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(record, indent=2), encoding='utf-8')
        return {**state(document_id), 'last': record}
