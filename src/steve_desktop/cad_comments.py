"""Comments pinned to a document's geometry: the routes behind the Comments panel and the viewport pins.

A document's comments live beside it as one plain file (documents/<id>/comments.json), so they are stored and backed up
with the document and never touch its source, revisions or builds. A thread is a top-level comment (with the picks it is
about: `anchor`) and its replies. Threads are numbered per branch, in the order they were written, like their pins.

  GET    /v1/documents/{id}/comments?branch=&status=&for_agents=   {comments: [thread, ...]}, oldest first
  POST   /v1/documents/{id}/comments        a new thread ({body, anchor?, branch?, revision?, build_id?, for_agents?}),
                                            or a reply (parent_id: a thread)
  PATCH  /v1/documents/{id}/comments/{cid}  {status: open | resolved} on a thread
  DELETE /v1/documents/{id}/comments/{cid}  a reply, or a thread with its replies

Who wrote or resolved something comes from the x-cadsi-who header the hosted Worker sets after checking the session
(the CAD server is reachable only through it); without the header (a desktop) it is the local person.
"""
import json
import math
import re
import uuid
from fastapi import HTTPException, Request
from fastapi.responses import Response

MAX_BODY = 4000
MAX_ANCHOR = 12
MAX_COMMENTS = 2000          # per document
MENTION = re.compile(r'(?<![\w@])@ai\b', re.IGNORECASE)
STATUSES = ('open', 'resolved')


def _text(value, limit, what):
    if not isinstance(value, str):
        raise ValueError(f'{what} must be text.')
    value = value.strip()
    if not value:
        raise ValueError(f'{what} can’t be empty.')
    if len(value) > limit:
        raise ValueError(f'{what} can be at most {limit} characters.')
    if '\x00' in value:
        raise ValueError(f'{what} can’t contain control characters.')
    return value


def _short(value, limit):
    return value.strip()[:limit] if isinstance(value, str) and value.strip() else None


def clean_anchor(anchor):
    """The picks a comment is about: at most 12, each with a kind, the viewer's description, and a world point for its pin."""
    if anchor is None:
        return []
    if not isinstance(anchor, list):
        raise ValueError('The anchor must be a list of picks.')
    picks = []
    for item in anchor[:MAX_ANCHOR]:
        if not isinstance(item, dict):
            raise ValueError('Each anchor pick must be an object.')
        point = item.get('point')
        if point is not None:
            ok = isinstance(point, (list, tuple)) and len(point) == 3 and all(
                isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in point)
            point = [float(v) for v in point] if ok else None
        picks.append({
            'kind': _short(item.get('kind'), 20) or 'component',
            'description': (_short(item.get('description'), 600) or ''),
            'component': _short(item.get('component'), 200),
            'part_document_id': _short(item.get('part_document_id'), 80),
            'topology_ref': _short(item.get('topology_ref'), 200),
            'point': point,
        })
    return picks


def who_from(request):
    """{name, via} from the Worker's header; the local person when there is none."""
    raw = request.headers.get('x-cadsi-who')
    try:
        who = json.loads(raw) if raw else None
    except ValueError:
        who = None
    if not isinstance(who, dict):
        return {'name': 'You', 'via': 'web'}
    name = _short(who.get('name'), 120) or 'Someone'
    via = _short(who.get('via'), 60) or 'web'
    return {'name': name, 'via': via}


def install(server):
    from steve_desktop.cad_server import now
    app = server.app

    def path(identifier):
        return server.project_for(identifier).folder / 'comments.json'

    def load(identifier):
        file = path(identifier)
        try:
            items = json.loads(file.read_text(encoding='utf-8')).get('comments', [])
        except (OSError, ValueError, AttributeError):
            items = []
        return items if isinstance(items, list) else []

    def save(identifier, items):
        from steve_desktop.cad_service import atomic_json
        file = path(identifier)
        file.parent.mkdir(parents=True, exist_ok=True)
        atomic_json(file, {'version': 1, 'comments': items})

    def public(item):
        out = {key: value for key, value in item.items() if not key.startswith('_')}
        out.setdefault('for_agents', False)
        out.setdefault('resolution', None)
        return out

    def threads(items, branch):
        roots = [i for i in items if not i.get('parent_id') and i.get('branch', 'main') == branch]
        out = []
        for number, root in enumerate(sorted(roots, key=lambda i: (i.get('number') or 0, i['created_at'])), start=1):
            replies = sorted((i for i in items if i.get('parent_id') == root['id']), key=lambda i: i['created_at'])
            out.append({**public(root), 'number': root.get('number') or number, 'replies': [public(r) for r in replies]})
        return out

    def find(items, cid):
        found = next((i for i in items if i['id'] == cid), None)
        if found is None:
            raise HTTPException(404, 'Comment not found')
        return found

    @app.get('/v1/documents/{identifier}/comments')
    def list_comments(identifier: str, branch: str = 'main', status: str = 'all', for_agents: bool = False):
        if status not in ('all', *STATUSES):
            raise HTTPException(422, 'status must be open, resolved or all.')
        with server.lock:
            server.project_for(identifier)
            found = threads(load(identifier), branch)
        if status != 'all':
            found = [t for t in found if t['status'] == status]
        if for_agents:
            found = [t for t in found if t.get('for_agents')]
        return {'comments': found}

    @app.post('/v1/documents/{identifier}/comments', status_code=201)
    def add_comment(identifier: str, body: dict, request: Request):
        who = who_from(request)
        text = _text(body.get('body'), MAX_BODY, 'The comment')
        agent = who['via'] != 'web'
        stamp = now()
        with server.lock:
            server.project_for(identifier)
            items = load(identifier)
            if len(items) >= MAX_COMMENTS:
                raise HTTPException(422, f'A document can hold at most {MAX_COMMENTS} comments.')
            parent_id = body.get('parent_id')
            record = {
                'id': uuid.uuid4().hex, 'parent_id': None, 'body': text, 'author': 'agent' if agent else 'person',
                'status': 'open', 'resolved_by': None, 'resolution': None, 'who': who, 'created_at': stamp,
                'for_agents': bool(MENTION.search(text)),
            }
            if parent_id:
                parent = find(items, str(parent_id))
                if parent.get('parent_id'):
                    parent = find(items, parent['parent_id'])      # a reply to a reply goes to its thread
                record.update(parent_id=parent['id'], branch=parent.get('branch', 'main'), revision=None, anchor=[],
                              for_agents=bool(parent.get('for_agents') or record['for_agents']))
            else:
                branch = _short(body.get('branch'), 120) or 'main'
                revision = body.get('revision')
                number = 1 + max((i.get('number') or 0 for i in items if not i.get('parent_id') and i.get('branch', 'main') == branch), default=0)
                record.update(
                    branch=branch, number=number, anchor=clean_anchor(body.get('anchor')),
                    revision=revision if isinstance(revision, int) and not isinstance(revision, bool) and revision > 0 else None,
                    build_id=_short(body.get('build_id'), 80), for_agents=bool(body.get('for_agents') is True or record['for_agents']))
            items.append(record)
            save(identifier, items)
            return public(record)

    @app.patch('/v1/documents/{identifier}/comments/{cid}')
    def set_status(identifier: str, cid: str, body: dict, request: Request):
        status = body.get('status')
        if status not in STATUSES:
            raise HTTPException(422, 'status must be open or resolved.')
        who = who_from(request)
        with server.lock:
            server.project_for(identifier)
            document = server.state['documents'][identifier]
            items = load(identifier)
            thread = find(items, cid)
            if thread.get('parent_id'):
                raise HTTPException(422, 'Resolve the thread, not a reply.')
            if status == 'resolved':
                branch = thread.get('branch', 'main')
                resolution = {'by': who, 'revision': document.get('revision')}
                if branch != 'main':
                    resolution['branch'] = branch
                thread.update(status='resolved', resolved_by='agent' if who['via'] != 'web' else 'person', resolution=resolution)
            else:
                thread.update(status='open', resolved_by=None, resolution=None)
            save(identifier, items)
            replies = sorted((i for i in items if i.get('parent_id') == cid), key=lambda i: i['created_at'])
            return {**public(thread), 'number': thread.get('number'), 'replies': [public(r) for r in replies]}

    @app.delete('/v1/documents/{identifier}/comments/{cid}')
    def delete_comment(identifier: str, cid: str):
        with server.lock:
            server.project_for(identifier)
            items = load(identifier)
            find(items, cid)
            save(identifier, [i for i in items if i['id'] != cid and i.get('parent_id') != cid])
        return Response(status_code=204)
