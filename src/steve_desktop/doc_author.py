"""Who made a saved version: a person (their display name) or a Bot (its token's label), never an email.

The hosted Worker checks the session or the agent token and then tells the CAD server who is saving with the
x-cadsi-author header ({"kind": "person" | "bot", "name": ...}); a value a client sends itself is dropped by the
Worker first. Without the header (the desktop app, older clients) nothing is recorded and the history shows no author.
The value lives in a context variable for the length of one request, so update_document and create_document can
stamp the version they write without every route passing it along.
"""
import contextvars
import json

HEADER = 'x-cadsi-author'
KINDS = ('person', 'bot')
_CURRENT = contextvars.ContextVar('cadsi_author', default=None)


def parse(raw):
    """The author a header value names, or None when it is missing or not well formed."""
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(value, dict) or value.get('kind') not in KINDS:
        return None
    name = ' '.join(str(value.get('name') or '').split())[:120]
    name = name.split('@', 1)[0].strip()  # A display name or a label, never an address.
    if not name:
        return None
    return {'kind': value['kind'], 'name': name}


def current():
    """The author of the request being handled, or None."""
    value = _CURRENT.get()
    return dict(value) if value else None


def stamp(doc):
    """Records the current author on a version being written (or clears an author carried over from the last one)."""
    who = current()
    if who:
        doc['author'] = who
    else:
        doc.pop('author', None)
    return doc


def public(author):
    """The history's `by`: {name, via, bot}. via is "Bot" for a Bot and "web" for a person."""
    if not isinstance(author, dict) or author.get('kind') not in KINDS or not author.get('name'):
        return None
    bot = author['kind'] == 'bot'
    return {'name': author['name'], 'via': 'Bot' if bot else 'web', 'bot': bot}


class AuthorMiddleware:
    """Pure ASGI middleware: puts the request's author (from the header) in the context for that request only."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get('type') != 'http':
            return await self.app(scope, receive, send)
        raw = None
        for key, value in scope.get('headers') or []:
            if key == HEADER.encode('latin-1'):
                raw = value.decode('latin-1')
                break
        token = _CURRENT.set(parse(raw))
        try:
            return await self.app(scope, receive, send)
        finally:
            _CURRENT.reset(token)
