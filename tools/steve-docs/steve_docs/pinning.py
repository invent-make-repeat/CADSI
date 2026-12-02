"""Revision and geometry-hash pinning with stale detection.

Each node pins the revision and the hash of the geometry its anchors cover:
    current  pin matches the revision and the hash
    moved    the revision changed but this node's geometry did not
    stale    this node's geometry changed since it was pinned; review, then `pin`
    unpinned no pin yet
"""
from __future__ import annotations

import os
import re

from .errors import DocsError
from .project import canonical_hash

CURRENT, MOVED, STALE, UNPINNED = 'current', 'moved', 'stale', 'unpinned'
PIN_LINE = re.compile(r'^pin:.*$', re.M)


def node_hash(node, facts, datasets):
    parts = []
    for anchor in node.anchors:
        if not facts.anchor_exists(anchor):
            raise DocsError(f'anchor {anchor!r} is not in revision {facts.revision.id}', node.path, 1)
        parts.append([anchor, facts.scope_hash(anchor)])
    for ident in node.datasets:
        ds = datasets.get(ident)
        if ds is None:
            raise DocsError(f'data {ident!r} is not a dataset in docs/data', node.path, 1)
        # Redacted datasets are left out so a published hash cannot be used to guess their values.
        if not ds.redacted:
            visible = {p: ds.get(p) for p in ds.paths() if not ds.is_redacted(p)}
            parts.append(['data:' + ident, canonical_hash(visible)])
    return canonical_hash(parts)


def pin_status(node, facts, datasets):
    pin = node.pin
    now = node_hash(node, facts, datasets)
    if not pin.get('revision') or not pin.get('geometry_hash'):
        return UNPINNED, now
    if pin['geometry_hash'] != now:
        return STALE, now
    if pin['revision'] != facts.revision.id:
        return MOVED, now
    return CURRENT, now


def write_pin(node, revision, digest):
    text = node.text
    end = text.index('\n---\n', 4)
    front, body = text[:end], text[end:]
    line = f'pin: {{revision: {revision}, geometry_hash: {digest}}}'
    if PIN_LINE.search(front):
        if len(PIN_LINE.findall(front)) != 1:
            raise DocsError('more than one pin: line in front matter', node.path, 1)
        front = PIN_LINE.sub(line, front)
    else:
        front = front + '\n' + line
    temp = node.path.with_name('.' + node.path.name + '.tmp')
    temp.write_text(front + body, encoding='utf-8')
    os.replace(temp, node.path)
