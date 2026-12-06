"""Comments pinned to a document's geometry: the routes behind the Comments panel and the viewport pins.

A document's comments live beside it as one plain file (documents/<id>/comments.json), so they are stored and backed up
with the document and never touch its source, revisions or builds. A thread is a top-level comment (with the picks it is
about: `anchor`) and its replies. Threads are numbered per branch, in the order they were written, like their pins.

  GET    /v1/documents/{id}/comments?branch=&status=&for_agents=   {comments: [thread, ...]}, oldest first
  POST   /v1/documents/{id}/comments        a new thread ({body, anchor?, branch?, revision?, build_id?, for_agents?}),
                                            or a reply (parent_id: a thread)
  PATCH  /v1/documents/{id}/comments/{cid}  {status: open | resolved} on a thread, or {body} to edit a comment
  DELETE /v1/documents/{id}/comments/{cid}  a reply, or a thread with its replies

Who wrote or resolved something comes from the x-cadsi-who header the hosted Worker sets after checking the session
(the CAD server is reachable only through it); without the header (a desktop) it is the local person. The header may
include email (normalized); it is stored for ownership and never returned to clients. A person may edit their own
comment (email match) until someone else has replied in that thread; after that, edit is refused. The same lock applies
to deleting your own comment when the Worker sends x-cadsi-comment-scope: own (a Reviewer, or Review mode). In Edit, an
owner or Editor may still delete any person's comment, including one that has replies.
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


def normalize_email(value):
    """Lowercase, trimmed email, or None if it isn't one."""
    if not isinstance(value, str):
        return None
    email = value.strip().lower()
    if not email or len(email) > 254 or '@' not in email or '\x00' in email:
        return None
    return email


def who_from(request):
    """{name, via, email?} from the Worker's header; the local person when there is none. Email is omitted if absent."""
    raw = request.headers.get('x-cadsi-who')
    try:
        who = json.loads(raw) if raw else None
    except ValueError:
        who = None
    if not isinstance(who, dict):
        return {'name': 'You', 'via': 'web'}
    name = _short(who.get('name'), 120) or 'Someone'
    via = _short(who.get('via'), 60) or 'web'
    out = {'name': name, 'via': via}
    email = normalize_email(who.get('email'))
    if email:
        out['email'] = email
    return out


def public_who(who):
    """Attribution as clients see it: name and via, never email."""
    if not isinstance(who, dict):
        return who
    return {key: who[key] for key in ('name', 'via') if key in who}


def email_of(who):
    return normalize_email((who or {}).get('email')) if isinstance(who, dict) else None


def is_mine(item, viewer):
    """True when the signed-in person wrote this comment (normalized email). On a desktop there is no email: the local person owns comments that also have none."""
    mine, theirs = email_of(viewer), email_of(item.get('who'))
    if mine and theirs:
        return mine == theirs
    if not mine and not theirs:
        return True
    return False


def someone_else_replied(items, item):
    """True when a thread root has a reply written by someone other than its author. A reply itself has no nested replies."""
    if item.get('parent_id'):
        return False
    author = email_of(item.get('who'))
    for reply in items:
        if reply.get('parent_id') != item['id']:
            continue
        other = email_of(reply.get('who'))
        if author and other:
            if other != author:
                return True
        elif not author and not other:
            continue
        else:
            return True
    return False


def comment_scope(request):
    """own: only the author, and only until someone else has replied. any (default, desktop or Edit): delete any comment."""
    raw = (request.headers.get('x-cadsi-comment-scope') or '').strip().lower()
    return 'own' if raw == 'own' else 'any'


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

    def public(item, viewer=None, items=None, scope='any'):
        out = {key: value for key, value in item.items() if not key.startswith('_')}
        if 'who' in out:
            out['who'] = public_who(out['who'])
        resolution = out.get('resolution')
        if isinstance(resolution, dict) and 'by' in resolution:
            out['resolution'] = {**resolution, 'by': public_who(resolution['by'])}
        out.setdefault('for_agents', False)
        out.setdefault('resolution', None)
        if viewer is not None:
            items = items if items is not None else []
            locked = someone_else_replied(items, item)
            mine = is_mine(item, viewer)
            out['mine'] = mine
            out['can_edit'] = mine and not locked
            out['can_delete'] = (mine and not locked) if scope == 'own' else True
        return out

    def threads(items, branch, viewer=None, scope='any'):
        roots = [i for i in items if not i.get('parent_id') and i.get('branch', 'main') == branch]
        out = []
        for number, root in enumerate(sorted(roots, key=lambda i: (i.get('number') or 0, i['created_at'])), start=1):
            replies = sorted((i for i in items if i.get('parent_id') == root['id']), key=lambda i: i['created_at'])
            out.append({**public(root, viewer, items, scope), 'number': root.get('number') or number,
                        'replies': [public(r, viewer, items, scope) for r in replies]})
        return out

    def find(items, cid):
        found = next((i for i in items if i['id'] == cid), None)
        if found is None:
            raise HTTPException(404, 'Comment not found')
        return found

    @app.get('/v1/documents/{identifier}/comments')
    def list_comments(identifier: str, request: Request, branch: str = 'main', status: str = 'all', for_agents: bool = False):
        if status not in ('all', *STATUSES):
            raise HTTPException(422, 'status must be open, resolved or all.')
        who = who_from(request)
        scope = comment_scope(request)
        with server.lock:
            server.project_for(identifier)
            items = load(identifier)
            found = threads(items, branch, who, scope)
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
            return public(record, who, items, comment_scope(request))

    @app.patch('/v1/documents/{identifier}/comments/{cid}')
    def patch_comment(identifier: str, cid: str, body: dict, request: Request):
        who = who_from(request)
        scope = comment_scope(request)
        editing = 'body' in body and body.get('body') is not None
        status = body.get('status')
        if editing and status is not None:
            raise HTTPException(422, 'Send body to edit, or status to resolve, not both.')
        if editing:
            text = _text(body.get('body'), MAX_BODY, 'The comment')
            with server.lock:
                server.project_for(identifier)
                items = load(identifier)
                item = find(items, cid)
                if not is_mine(item, who):
                    raise HTTPException(403, 'You can only edit your own comments. Nothing was changed.')
                if someone_else_replied(items, item):
                    raise HTTPException(403, 'This comment can’t be edited because someone has replied. Nothing was changed.')
                item['body'] = text
                if MENTION.search(text):
                    item['for_agents'] = True
                item['edited_at'] = now()
                save(identifier, items)
                if item.get('parent_id'):
                    return public(item, who, items, scope)
                replies = sorted((i for i in items if i.get('parent_id') == cid), key=lambda i: i['created_at'])
                return {**public(item, who, items, scope), 'number': item.get('number'), 'replies': [public(r, who, items, scope) for r in replies]}
        if status not in STATUSES:
            raise HTTPException(422, 'status must be open or resolved.')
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
            return {**public(thread, who, items, scope), 'number': thread.get('number'), 'replies': [public(r, who, items, scope) for r in replies]}

    @app.delete('/v1/documents/{identifier}/comments/{cid}')
    def delete_comment(identifier: str, cid: str, request: Request):
        who = who_from(request)
        scope = comment_scope(request)
        with server.lock:
            server.project_for(identifier)
            items = load(identifier)
            item = find(items, cid)
            if scope == 'own':
                if not is_mine(item, who):
                    raise HTTPException(403, 'You can only delete your own comments. Nothing was changed.')
                if someone_else_replied(items, item):
                    raise HTTPException(403, 'This comment can’t be deleted because someone has replied. Nothing was changed.')
            save(identifier, [i for i in items if i['id'] != cid and i.get('parent_id') != cid])
        return Response(status_code=204)
