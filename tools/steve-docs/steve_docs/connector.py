"""Read-only connector reads (0023): docs_list, docs_get, docs_query, docs_status.

Every read loads the tree under the connector-grok profile (public and internal; D3), so visible() has already decided
what exists: a hidden node is absent, the same as one that does not exist, and links to hidden nodes are dropped. There
are no write tools here. Callers pass a project folder; steve_desktop/docs_tools.py maps a document id to one.
"""
from __future__ import annotations

from .build import analyse, load
from .policy import classification_of

PROFILE = 'connector-grok'
SEVERITY = ('contradicted', 'stale', 'unchecked', 'moved', 'current')
PROSE = {'out-of-date': 'stale', 'missing': 'unchecked'}


def read(project_folder):
    ctx = load(project_folder, profile=PROFILE)
    return ctx, analyse(ctx)


def status_of(report, nid):
    pin = report['pins'][nid]['status']
    found = {'unchecked' if pin == 'unpinned' else pin}
    found.update(s.status for s in report['statements'].get(nid, []) if s.status != 'holds')
    found.update(PROSE[v] for v in report['prose'].get(nid, {}).values() if v in PROSE)
    found.update({'fails': 'contradicted', 'warns': 'unchecked'}[r] for r in [report.get('rule_status', {}).get(nid)] if r in ('fails', 'warns'))
    return next(s for s in SEVERITY if s in found)


def _summary(ctx, report, nid):
    entry = report['index']['nodes'][nid]
    out = {'id': nid, 'type': entry['type'], 'title': entry['title'], 'parent': entry['parent'],
           'status': status_of(report, nid), 'class': entry['class'], 'tags': entry['tags']}
    if entry.get('derived_status'):
        out['derived_status'] = entry['derived_status']
    return out


def _matches(entry, summary, where):
    hits = []
    for key, want in (where or {}).items():
        if key.startswith('meta.'):
            have = entry['meta'].get(key[5:])
        elif key == 'tag':
            have = entry['tags']
        elif key in ('type', 'status', 'class', 'parent', 'derived_status'):
            have = summary.get(key)
        else:
            return None
        ok = want in have if isinstance(have, list) else have == want
        if not ok:
            return None
        hits.append(key)
    return hits


def docs_list(project_folder, type=None, tag=None, meta=None) -> dict:
    ctx, report = read(project_folder)
    where = {k: v for k, v in (('type', type), ('tag', tag)) if v is not None}
    where.update({f'meta.{k}': v for k, v in (meta or {}).items()})
    nodes = []
    for nid in sorted(report['index']['nodes']):
        summary = _summary(ctx, report, nid)
        if _matches(report['index']['nodes'][nid], summary, where) is not None:
            nodes.append(summary)
    return {'revision': report['revision'], 'nodes': nodes}


def _markdown(ctx, node):
    """The node's body with every {{ref}} and [[link]] resolved, as Markdown, section by section."""
    link = lambda n: f'[{n.title}]({n.id})'
    parts = []
    for section in node.sections:
        texts = []
        for block in section.blocks:
            if block.kind in ('generated', 'prose', 'human'):
                texts.append(ctx.resolver.resolve(block.text, node.path, block.line, link=link).strip())
            elif block.kind == 'embed' and block.attrs.get('redacted') is not True:
                texts.append(f'(embed: {block.attrs.get("type", "block")})')
        parts.append(f'## {section.name}\n\n' + '\n\n'.join(t for t in texts if t))
    return '\n\n'.join(parts) + '\n'


def docs_get(project_folder, id: str) -> dict:
    ctx, report = read(project_folder)
    entry = report['index']['nodes'].get(id)
    if entry is None:
        return {'error': f'No docs node {id!r} in this document.'}
    node = ctx.nodes[id]
    front = {k: v for k, v in node.meta.items() if k not in ('redacted', 'links', 'data')}
    front['data'] = [d for d in node.datasets if d in ctx.datasets and not ctx.datasets[d].redacted]
    front['classification'] = classification_of(node, ctx.policy)
    return {**_summary(ctx, report, id), 'front_matter': front, 'markdown': _markdown(ctx, node),
            'links': entry['links'], 'backlinks': entry['backlinks'], 'superseded_by': entry['superseded_by'],
            'pin': report['pins'][id], 'statements': [{'id': s.id, 'status': s.status, 'check': s.check}
                                                       for s in report['statements'].get(id, [])]}


def docs_query(project_folder, where=None, text=None) -> dict:
    ctx, report = read(project_folder)
    needle = (text or '').strip().lower()
    out = []
    for nid in sorted(report['index']['nodes']):
        entry = report['index']['nodes'][nid]
        summary = _summary(ctx, report, nid)
        hits = _matches(entry, summary, where)
        if hits is None:
            continue
        if needle:
            if needle in entry['title'].lower():
                hits.append('title')
            elif needle in _markdown(ctx, ctx.nodes[nid]).lower():
                hits.append('text')
            else:
                continue
        out.append({'id': nid, 'title': entry['title'], 'matched': hits})
    return {'revision': report['revision'], 'matches': out}


def docs_status(project_folder) -> dict:
    ctx, report = read(project_folder)
    counts, lists = {}, {'stale': [], 'contradicted': [], 'unchecked': []}
    for nid in sorted(report['index']['nodes']):
        st = status_of(report, nid)
        counts[st] = counts.get(st, 0) + 1
        if st in lists:
            item = {'id': nid}
            if st == 'stale':
                item['because'] = report['pins'][nid].get('stale_because', [])
            lists[st].append(item)
    queue = {}
    for nid, entry in report['index']['nodes'].items():
        if nid.startswith('Q-') and entry['meta'].get('status'):
            queue.setdefault(entry['meta']['status'], []).append(nid)
    diag = report.get('diagnostics', [])
    return {'revision': report['revision'], 'counts': counts, **lists, 'queue': {'by_state': queue, 'hold': bool(queue.get('run'))}, 'external': report.get('external', []),
            'rules': {'run': len(diag), 'failing': [d for d in diag if d['status'] in ('fail', 'error')],
                      'not_run': [d['rule'] for d in diag if d['status'] == 'not-run']}}
