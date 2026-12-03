"""q-workflow (0031): states for Q- records, hold while a run is going, and a run log kept as records.

    python -m steve_docs q list  PROJECT
    python -m steve_docs q start|review|done|requeue PROJECT Q-ID [--note TEXT]

A Q record's state is its meta.status: queued, run, for-review, done. Allowed moves:
    queued -> run                 (start; refused while ANY Q record is already in run: the hold)
    run -> for-review             (review)
    for-review -> done | queued   (done, or requeue after a rejected review)
    run -> queued                 (requeue: a run that was stopped)
Nothing else moves, so a finished item is never silently reopened. The hold is derived from the records (no extra state):
while one is in run, `start` is refused and `list` says which. Adding new queued items is never held.
Each start writes a run-log record RUN-<q id>-<n> (type record, meta.kind run-log, meta.q_id, meta.run n), numbered per item
and never dated in its id; later moves on the same run add a line to its body. The log inherits the Q record's class, so it is
never more visible than the item it describes. These are explicit owner commands on a local project; the Grok tools stay read-only.
"""
from __future__ import annotations

import os
import re
from datetime import datetime
from pathlib import Path

import yaml

from .errors import DocsError
from .nodes import load_node, split_front_matter

STATES = ('queued', 'run', 'for-review', 'done')
MOVES = {'start': ('queued', 'run'), 'review': ('run', 'for-review'), 'done': ('for-review', 'done'),
         'requeue': (('run', 'for-review'), 'queued')}
Q_ID = re.compile(r'^Q-[A-Za-z0-9][A-Za-z0-9-]{0,70}$')


def _now():
    from .project import DETROIT
    return datetime.now(DETROIT).replace(microsecond=0).isoformat()


def _write(node, meta: dict, body: str):
    front = yaml.safe_dump(meta, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000)
    tmp = node.path.with_name('.' + node.path.name + '.tmp')
    tmp.write_text('---\n' + front + '---\n' + body, encoding='utf-8')
    os.replace(tmp, node.path)


def _state(node):
    return (node.meta.get('meta') or {}).get('status')


def queue(project) -> dict:
    """{id: node} for every Q- record in the project."""
    folder = Path(project) / 'docs' / 'nodes'
    return {p.stem: load_node(p) for p in sorted(folder.glob('Q-*.md'))}


def listing(project) -> dict:
    items = queue(project)
    running = sorted(i for i, n in items.items() if _state(n) == 'run')
    return {'items': {i: _state(n) or 'unset' for i, n in items.items()}, 'hold': bool(running), 'running': running}


class _Lock:
    def __init__(self, project):
        self.path = Path(project) / 'docs' / '.q.lock'

    def __enter__(self):
        try:
            self.fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            raise DocsError('another q change is in progress (docs/.q.lock exists); wait for it, or remove the file if nothing is running', self.path) from None
        return self

    def __exit__(self, *exc):
        os.close(self.fd)
        self.path.unlink(missing_ok=True)


def move(project, action: str, ident: str, note: str = '', now=None) -> dict:
    if action not in MOVES:
        raise DocsError(f'unknown q action {action!r} (use {", ".join(MOVES)})')
    if not Q_ID.match(ident):
        raise DocsError(f'{ident!r} is not a Q- id')
    stamp = now or _now()
    with _Lock(project):
        items = queue(project)
        node = items.get(ident)
        if node is None:
            raise DocsError(f'no Q record {ident}', Path(project) / 'docs' / 'nodes')
        before, after = MOVES[action]
        have = _state(node)
        if have not in (before if isinstance(before, tuple) else (before,)):
            raise DocsError(f'{ident} is {have or "without a state"}; {action} needs it to be '
                            f'{" or ".join(before if isinstance(before, tuple) else (before,))}', node.path, 1)
        if action == 'start':
            busy = [i for i, n in items.items() if _state(n) == 'run']
            if busy:
                raise DocsError(f'on hold: {busy[0]} is running; finish or requeue it before starting {ident}', node.path, 1)
        text = node.path.read_text(encoding='utf-8')
        meta, _, body = split_front_matter(text, node.path)
        inner = dict(meta.get('meta') or {})
        inner['status'] = after
        meta['meta'] = inner
        log = _log(project, node, action, note, stamp)
        _write(node, meta, body)
    return {'id': ident, 'status': after, 'run_log': log}


def _log(project, qnode, action, note, stamp):
    nodes = Path(project) / 'docs' / 'nodes'
    prefix = f'RUN-{qnode.id}-'
    runs = sorted((p for p in nodes.glob(prefix + '*.md') if re.fullmatch(re.escape(prefix) + r'\d+', p.stem)),
                  key=lambda p: int(p.stem[len(prefix):]))
    line = f'- {stamp} {action}' + (f': {note}' if note else '')
    if action == 'start':
        n = int(runs[-1].stem[len(prefix):]) + 1 if runs else 1
        ident = f'{prefix}{n}'
        if len(ident) > 80:
            raise DocsError(f'{ident} is too long for an id; shorten the Q id', qnode.path, 1)
        front = {'id': ident, 'type': 'record', 'title': f'Run {n} of {qnode.id}', 'parent': qnode.parent,
                 'classification': qnode.meta.get('classification'),
                 'meta': {'kind': 'run-log', 'q_id': qnode.id, 'run': n},
                 'links': {'relates': [qnode.id]}}
        if front['classification'] is None:
            del front['classification']         # unclassified stays unclassified: the policy default applies
        path = nodes / f'{ident}.md'
        path.write_text('---\n' + yaml.safe_dump(front, sort_keys=False, default_flow_style=None, width=1000) + '---\n## Decision\n' + line + '\n',
                        encoding='utf-8')
        return ident
    if not runs:
        raise DocsError(f'{qnode.id} has no run log to add to', qnode.path, 1)
    path = runs[-1]
    with path.open('a', encoding='utf-8') as fh:
        fh.write(line + '\n')
    return path.stem
