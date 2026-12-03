"""Bulk Markdown importer (0026): DESIGN_RULES.md -> DR-xxx records, q_queue.md -> Q- records.

    python -m steve_docs import-md rules DESIGN_RULES.md PROJECT --parent ID [--classification LEVEL] [--apply]
    python -m steve_docs import-md queue q_queue.md      PROJECT --parent ID [--classification LEVEL] [--apply]

Without --apply nothing is written: the dry-run report lists what would be created. Rules for both:
  * ids are kept as written (DR-190, Q-RING-DR038); nothing is renumbered and no dated id is ever invented
  * a heading or list item with no id (the "DN" notes) is NOT imported; the report lists it by line, as unnumbered
  * a repeated id is merged into the first record (its text is appended), never a second record
  * "SUPERSEDED by DR-208" in a heading becomes links.supersedes on DR-208 when that record is imported, else it is listed
  * mentions of an imported id in the text become [[ID]] links; the round-trip check turns them back and compares
  * markdown headings inside a body are rewritten to bold lines (records have their own ## sections)
  * classification defaults to confidential (fail closed); the importer never copies a source into the repo
Existing nodes are never overwritten. Importing real pod files into the CADSI data folder is the owner's step, not a test's.
"""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from .errors import DocsError
from .nodes import SLUG, load_node

DR_HEAD = re.compile(r'^(#{2,4})\s+(DR-\d+[A-Za-z]?)\b\s*(?:[—–-]+\s*)?(?P<rest>.*)$')
ANY_HEAD = re.compile(r'^(#{2,4})\s+(?P<rest>\S.*)$')
Q_ITEM = re.compile(r'^\s*[-*]\s+\**(?P<id>Q-[A-Z0-9][A-Z0-9-]{0,70})\**\s*(?P<rest>[(:—–].*|$)')
SUPERSEDED = re.compile(r'SUPERSEDED by (DR-\d+[A-Za-z]?)')
DATE = re.compile(r'\b(20\d\d-\d\d-\d\d)\b')
LEVELS = ('public', 'internal', 'confidential')


def _clean_title(rest: str) -> str:
    rest = re.sub(r'\*\*\[AUDIT[^\]]*\][^*]*\*\*', '', rest)
    rest = re.sub(r'\s*·.*$', '', rest)
    rest = re.sub(r'\s*\([^)]*\d{1,2}:\d\d[^)]*\)', '', rest)
    rest = re.sub(r'\s*(—|–)\s*(SUPERSEDED|WITHDRAWN|ARCHIVED).*$', '', rest)
    return re.sub(r'[*_`]', '', rest).strip(' —–-:') or 'Untitled'


def _body(lines):
    out = [re.sub(r'^#{1,6}\s+(.*)$', r'**\1**', l) for l in lines]
    return '\n'.join(out).strip('\n')


def parse_rules(text: str):
    """(records, unnumbered): records is {id: dict}, in file order."""
    lines = text.splitlines()
    heads = [(i, m) for i, l in enumerate(lines) if (m := ANY_HEAD.match(l))]
    records, unnumbered = {}, []
    for n, (i, m) in enumerate(heads):
        end = heads[n + 1][0] if n + 1 < len(heads) else len(lines)
        block = lines[i + 1:end]
        d = DR_HEAD.match(lines[i])
        if not d:
            if m.group('rest').startswith(('DN', 'DN-')):
                unnumbered.append({'line': i + 1, 'heading': m.group('rest')[:120]})
            continue
        ident = d.group(2)
        rest = d.group('rest')
        sup = SUPERSEDED.search(lines[i])
        if ident in records:
            records[ident]['extra'].append((_clean_title(rest), _body(block)))
            continue
        status = 'superseded' if sup else ('archived' if 'ARCHIVED' in lines[i] else 'active')
        records[ident] = {'id': ident, 'title': _clean_title(rest), 'line': i + 1, 'body': _body(block), 'extra': [],
                          'date': (DATE.search(rest) or [None, None])[1] if DATE.search(rest) else None,
                          'status': status, 'superseded_by': sup.group(1) if sup else None}
    return records, unnumbered


def parse_queue(text: str):
    records, unnumbered, current = {}, [], None
    for i, line in enumerate(text.splitlines(), 1):
        m = Q_ITEM.match(line)
        if m:
            ident = m.group('id')
            body = line.strip().lstrip('-* ').strip()
            if ident in records:
                records[ident]['extra'].append(('update', body))
            else:
                records[ident] = {'id': ident, 'title': ident, 'line': i, 'body': body, 'extra': [], 'date': None,
                                  'status': 'queued', 'superseded_by': None}
            current = ident
        elif current and line.startswith((' ', '\t')) and line.strip():
            records[current]['extra'].append(('', line.strip()))
        elif line.startswith('## ') or (line.strip() and not line.startswith((' ', '-', '*'))):
            current = None
            if line.startswith('q ') and len(unnumbered) < 5000:
                unnumbered.append({'line': i, 'heading': line[:120]})
    return records, unnumbered


def link_ids(text: str, ids) -> str:
    """Wrap mentions of imported ids as [[ID]], leaving existing links alone."""
    if not ids:
        return text
    pat = re.compile(r'(?<![\w\[-])(' + '|'.join(re.escape(i) for i in sorted(ids, key=len, reverse=True)) + r')(?![\w\]-])')
    return pat.sub(r'[[\1]]', text)


def unlink(text: str) -> str:
    return re.sub(r'\[\[([A-Za-z][A-Za-z0-9._-]{1,79})\]\]', r'\1', text)


def render(rec: dict, ids, parent: str, classification: str, kind: str, supersedes: list) -> str:
    body = rec['body'] + ''.join(f'\n\n**{t or "Note"}**\n{b}' if t != '' else f'\n{b}' for t, b in rec['extra'])
    front = {'id': rec['id'], 'type': 'record', 'title': rec['title'], 'parent': parent, 'classification': classification}
    meta = {'status': rec['status'], 'source': kind}
    if rec['date']:
        meta['date'] = rec['date']
    if rec['superseded_by']:
        meta['superseded_by_text'] = rec['superseded_by']
    front['meta'] = meta
    if supersedes:
        front['links'] = {'supersedes': sorted(supersedes)}
    text = link_ids(body, ids - {rec['id']})
    return '---\n' + yaml.safe_dump(front, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000) + '---\n## Decision\n' + text + '\n'


def import_md(kind: str, source, project, *, parent: str, classification: str = 'confidential', apply: bool = False) -> dict:
    if kind not in ('rules', 'queue'):
        raise DocsError('kind must be rules or queue')
    if classification not in LEVELS:
        raise DocsError(f'classification must be one of {", ".join(LEVELS)}')
    docs = Path(project) / 'docs'
    if not (docs / 'nodes').is_dir():
        raise DocsError('no docs/nodes folder in that project', Path(project))
    if not (docs / 'nodes' / f'{parent}.md').is_file():
        raise DocsError(f'parent {parent!r} is not a node in that project', docs / 'nodes')
    text = Path(source).read_text(encoding='utf-8')
    records, unnumbered = (parse_rules if kind == 'rules' else parse_queue)(text)
    bad = [i for i in records if not SLUG.match(i)]
    ids = set(records) - set(bad)
    supers, dangling = {}, []
    for rec in records.values():
        t = rec['superseded_by']
        if t in ids:
            supers.setdefault(t, []).append(rec['id'])
        elif t:
            dangling.append({'id': rec['id'], 'superseded_by': t})
    existing = {p.stem for p in (docs / 'nodes').glob('*.md') if re.match(r'^(DR|Q)-', p.stem)}
    linkable = ids | existing      # mentions of ids already in the project link too
    files, problems, exists = {}, [], []
    for ident in sorted(ids):
        rec = records[ident]
        out = render(rec, linkable, parent, classification, kind, supers.get(ident, []))
        # Round trip: the link rewrite undoes cleanly, and the file parses as a record.
        expected = rec['body'] + ''.join(f'\n\n**{t or "Note"}**\n{b}' if t != '' else f'\n{b}' for t, b in rec['extra'])
        back = unlink(out.split('## Decision\n', 1)[1]).rstrip('\n')
        if back != unlink(expected).strip('\n') and back != expected.strip('\n'):
            problems.append({'id': ident, 'problem': 'text differs after the round trip'})
        files[ident] = out
        target = docs / 'nodes' / f'{ident}.md'
        if target.exists():
            exists.append(ident)
    report = {'kind': kind, 'records': sorted(ids), 'would_skip_existing': exists, 'unnumbered': unnumbered,
              'bad_ids': sorted(bad), 'dangling_supersedes': dangling, 'round_trip_problems': problems,
              'written': []}
    if not apply:
        return report
    if problems or bad:
        raise DocsError('round-trip check failed or ids are not valid; nothing was written (see the dry-run report)', docs)
    for ident, out in files.items():
        target = docs / 'nodes' / f'{ident}.md'
        if target.exists():
            continue
        tmp = target.with_name('.' + target.name + '.tmp')
        tmp.write_text(out, encoding='utf-8')
        tmp.replace(target)
        load_node(target)         # must parse as a record; a failure leaves the file for the owner to see, nothing else changes
        report['written'].append(ident)
    return report
