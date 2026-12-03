"""The link graph and metadata index (.index.json), computed at build. Never stored in the Markdown.

    links:                         front matter, outgoing typed links to other nodes by id
      supersedes: [DR-170]         forward edge; the build derives superseded_by and a read-only status superseded
      relates: [DR-171]            any other lowercase kind works the same way
      about: [feature:holes]       model anchors, not nodes (pinning, 0027)
      external: [EXT-...]          external file references, not nodes (0025)
    [[ID]] in text                 a mention link (kind "mention")

A front-matter link to a node that does not exist is a hard error naming the file and line, like [[ID]] in text.
The index is built for one profile: hidden nodes (0022) are absent, and links to them are a count only (hidden_links),
never their ids.
"""
from __future__ import annotations

import json
from pathlib import Path

from .errors import DocsError
from .refs import LINK

NOT_NODES = ('about', 'external')    # link kinds whose targets are anchors or external refs, not node ids
INDEX_FORMAT = 'steve.docs.index'
INDEX_NAME = '.index.json'


def _line(node, key):
    for i, line in enumerate(node.text.splitlines()[:node.front_lines], 1):
        if line.startswith(key + ':'):
            return i
    return 1


def node_links(node):
    """[(kind, target)] for front-matter links to other nodes, in file order."""
    out = []
    for kind, targets in (node.meta.get('links') or {}).items():
        if kind in NOT_NODES:
            continue
        out += [(kind, t) for t in targets or []]
    return out


def mentions(node):
    found = []
    for block in node.blocks():
        for m in LINK.finditer(block.text):
            if m.group(1) not in found:
                found.append(m.group(1))
    return found


def link_errors(nodes: dict, externals=None) -> list:
    """Every broken or self front-matter link, and any supersedes cycle."""
    errors = []
    for node in nodes.values():
        for kind, target in node_links(node):
            if target == node.id:
                errors.append(DocsError(f'links.{kind} names this node itself', node.path, _line(node, 'links')))
            elif target not in nodes:
                errors.append(DocsError(f'broken link links.{kind}: {target!r}: no node with that id', node.path, _line(node, 'links')))
    for node in nodes.values():
        for target in (node.meta.get('links') or {}).get('external', []):
            if externals is not None and target not in externals:
                errors.append(DocsError(f'broken link links.external: {target!r}: no visible external reference with that id', node.path, _line(node, 'links')))
    succ = {n.id: [t for k, t in node_links(n) if k == 'supersedes' and t in nodes] for n in nodes.values()}
    state = {}
    def visit(i, trail):
        state[i] = 1
        for j in succ.get(i, []):
            if state.get(j) == 1:
                cycle = trail[trail.index(j):] + [j] if j in trail else [i, j]
                errors.append(DocsError('supersedes forms a cycle: ' + ' -> '.join(cycle), nodes[i].path, _line(nodes[i], 'links')))
            elif j not in state:
                visit(j, trail + [j])
        state[i] = 2
    for i in sorted(succ):
        if i not in state:
            visit(i, [i])
    return errors


def build_index(nodes: dict, report: dict, classify, externals=None) -> dict:
    """The index for the profile the nodes were loaded with. classify(node) gives the node's class."""
    shown = {i: n for i, n in nodes.items() if not n.redacted}
    edges, hidden = [], 0
    for nid in sorted(shown):
        node = shown[nid]
        pairs = node_links(node) + [('mention', t) for t in mentions(node)]
        for kind, target in pairs:
            if target in shown:
                edges.append({'from': nid, 'to': target, 'kind': kind})
            else:
                hidden += 1
    backlinks, superseded_by = {}, {}
    for e in edges:
        backlinks.setdefault(e['to'], []).append({'from': e['from'], 'kind': e['kind']})
        if e['kind'] == 'supersedes':
            superseded_by.setdefault(e['to'], []).append(e['from'])
    entries = {}
    for nid in sorted(shown):
        node = shown[nid]
        links = {k: [t for t in v if (t in externals if k == 'external' and externals is not None else k in NOT_NODES or t in shown)] for k, v in (node.meta.get('links') or {}).items()}
        entry = {'type': node.type, 'title': node.title, 'parent': node.parent, 'class': classify(node),
                 'tags': list(node.meta.get('tags') or []), 'meta': dict(node.meta.get('meta') or {}),
                 'links': links, 'status': (report['pins'].get(nid) or {}).get('status'),
                 'backlinks': backlinks.get(nid, []), 'superseded_by': superseded_by.get(nid, [])}
        if nid in superseded_by:
            entry['derived_status'] = 'superseded'
        entries[nid] = entry
    return {'format': INDEX_FORMAT, 'version': 1, 'revision': report['revision'], 'nodes': entries,
            'links': edges, 'backlinks': backlinks, 'superseded_by': superseded_by, 'hidden_links': hidden}


def dumps(index: dict) -> str:
    return json.dumps(index, indent=2, sort_keys=True, ensure_ascii=False) + '\n'


def write_index(docs_folder, index: dict) -> Path:
    path = Path(docs_folder) / INDEX_NAME
    tmp = path.with_suffix('.tmp')
    tmp.write_text(dumps(index), encoding='utf-8')
    tmp.replace(path)
    return path
