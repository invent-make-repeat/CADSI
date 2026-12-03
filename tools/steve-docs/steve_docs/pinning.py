"""Revision and geometry-hash pinning with stale detection.

Each node pins the revision and the hash of the geometry its anchors cover:
    current  pin matches the revision and the hash
    moved    the revision changed but this node's geometry did not
    stale    this node's geometry changed since it was pinned; review, then `pin`
    unpinned no pin yet

What a node covers (0027):
    anchors: [...]                  as before: design | body:<id> | feature:<id>
    links: {about: [...]}           the same model anchors; they are hashed like anchors
    doc:<id>@<rev>/<anchor>         (in anchors or links.about) an anchor in another document beside this one, hashed from
                                    that document's current revision; <rev> is the revision it was linked at, so a newer
                                    revision with the same geometry reads as moved, and different geometry as stale
A stale node also lists stale_because: the anchors (or data) whose hash no longer matches the pinned revision.
"""
from __future__ import annotations

import os
import re

from .errors import DocsError
from .project import Facts, canonical_hash, foreign_project, parse_doc_ref

CURRENT, MOVED, STALE, UNPINNED = 'current', 'moved', 'stale', 'unpinned'
PIN_LINE = re.compile(r'^pin:.*$', re.M)


def about_targets(node):
    links = node.meta.get('links') or {}
    return [a for a in (links.get('about') or []) if isinstance(a, str)]


def covered(node):
    """(model anchors, doc: refs) a node covers: its anchors plus links.about, in order, without repeats."""
    seen, model, docs = set(), [], []
    for anchor in [*node.anchors, *about_targets(node)]:
        if anchor in seen:
            continue
        seen.add(anchor)
        (docs if anchor.startswith('doc:') else model).append(anchor)
    return model, docs


def _foreign(node, ref, project, cache):
    """(parsed ref, the other document's Facts at its current revision, that revision's Facts at the linked revision)."""
    parsed = parse_doc_ref(ref)
    if parsed is None:
        raise DocsError(f'{ref!r} is not a doc:<document_id>@<12 hex revision>/<design|body:<id>|feature:<id>> reference', node.path, 1)
    if project is None:
        raise DocsError(f'{ref!r} needs the project folder to find the other document', node.path, 1)
    doc_id, rev, anchor = parsed
    if doc_id not in cache:
        other = foreign_project(project, doc_id, node.path)
        try:
            cache[doc_id] = (other, Facts(other.revision()))
        except DocsError as exc:
            raise DocsError(f'{ref}: {exc}', node.path, 1) from None
    other, now = cache[doc_id]
    if rev not in other.revision_ids():
        raise DocsError(f'{ref}: revision {rev} is not in document {doc_id!r}', node.path, 1)
    if not now.anchor_exists(anchor):
        raise DocsError(f'{ref}: anchor {anchor!r} is not in revision {now.revision.id} of document {doc_id!r}', node.path, 1)
    return (doc_id, rev, anchor), other, now


def anchor_hashes(node, facts, project=None):
    """[(anchor, hash)] for everything the node covers, model anchors first. Hard error on a bad anchor or doc: ref."""
    model, docs = covered(node)
    out = []
    for anchor in model:
        if not facts.anchor_exists(anchor):
            raise DocsError(f'anchor {anchor!r} is not in revision {facts.revision.id}', node.path, 1)
        out.append((anchor, facts.scope_hash(anchor)))
    cache = {}
    for ref in docs:
        (_, _, anchor), _, now = _foreign(node, ref, project, cache)
        out.append((ref, now.scope_hash(anchor)))
    return out


def external_parts(node, externals):
    """[['external:<id>', recorded sha256]] for the references a node cites (0025); [] for a node that cites none."""
    from .external import node_external_ids
    out = []
    for ident in node_external_ids(node):
        ext = (externals or {}).get(ident)
        if ext is None:
            raise DocsError(f'links.external names {ident!r}, which is not a visible reference in docs/external', node.path, 1)
        out.append(['external:' + ident, ext.sha256])
    return out


def node_hash(node, facts, datasets, project=None, externals=None):
    parts = [[a, h] for a, h in anchor_hashes(node, facts, project)]
    parts += external_parts(node, externals)
    for ident in node.datasets:
        ds = datasets.get(ident)
        if ds is None:
            raise DocsError(f'data {ident!r} is not a dataset in docs/data', node.path, 1)
        # Redacted datasets are left out so a published hash cannot be used to guess their values.
        if not ds.redacted:
            visible = {p: ds.get(p) for p in ds.paths() if not ds.is_redacted(p)}
            parts.append(['data:' + ident, canonical_hash(visible)])
    return canonical_hash(parts)


def stale_because(node, facts, project, now_hashes):
    """Why a node is stale: each anchor whose hash differs between the pinned revision and now. For a doc: reference the
    comparison is the revision it was linked at against the other document's current revision."""
    reasons = []
    pinned = None
    try:
        pinned = Facts(project.revision(node.pin.get('revision'))) if project is not None else None
    except DocsError:
        pinned = None
    cache = {}
    for anchor, now in now_hashes:
        if anchor.startswith('doc:'):
            (doc_id, rev, name), other, _ = _foreign(node, anchor, project, cache)
            try:
                linked = Facts(other.revision(rev))
                before = linked.scope_hash(name) if linked.anchor_exists(name) else None
            except DocsError:
                before = None
            where = f'{name} in document {doc_id}'
        else:
            before = pinned.scope_hash(anchor) if pinned is not None and pinned.anchor_exists(anchor) else None
            where = anchor
        if before is None:
            reasons.append({'anchor': anchor, 'reason': f'{where}: could not compare with the pinned revision'})
        elif before != now:
            reasons.append({'anchor': anchor, 'reason': f'{where} changed since it was pinned'})
    if not reasons:
        reasons.append({'anchor': None, 'reason': 'its data changed since it was pinned'})
    return reasons


def pin_report(node, facts, datasets, project=None, externals=None, verified=None):
    """{status, hash, pinned_revision, stale_because}. stale_because is [] unless the node is stale."""
    pin = node.pin
    hashes = anchor_hashes(node, facts, project)
    now = node_hash(node, facts, datasets, project, externals)
    out = {'status': UNPINNED, 'hash': now, 'pinned_revision': pin.get('revision'), 'stale_because': []}
    if not pin.get('revision') or not pin.get('geometry_hash'):
        return out
    changed = [i for i in (p[0][9:] for p in external_parts(node, externals)) if (verified or {}).get(i, {}).get('status') == 'changed']
    if pin['geometry_hash'] != now or changed:
        out['status'] = STALE
        reasons = [r for r in stale_because(node, facts, project, hashes)] if pin['geometry_hash'] != now else []
        reasons = [r for r in reasons if r['anchor'] is not None or not changed]
        reasons += [{'anchor': 'external:' + i, 'reason': f'external file {i} no longer matches its recorded sha256'} for i in changed]
        out['stale_because'] = reasons
        return out
    out['status'] = MOVED if pin['revision'] != facts.revision.id else CURRENT
    cache = {}
    for ref in covered(node)[1]:
        (doc_id, rev, _), other, _ = _foreign(node, ref, project, cache)
        if rev != other.current_id():
            out['status'] = MOVED
    return out


def pin_status(node, facts, datasets, project=None):
    report = pin_report(node, facts, datasets, project)
    return report['status'], report['hash']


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
