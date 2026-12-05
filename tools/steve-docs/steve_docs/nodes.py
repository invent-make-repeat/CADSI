"""Doc nodes: one Markdown file per node, YAML front matter, fixed per-type templates.

    docs/nodes/<slug>.md
    ---
    id: feat-holes                # stable id; also the page slug and the file name (DR-190.md)
    type: feature                 # design | component | feature | analysis | study | record
    title: Mounting holes
    parent: comp-plate            # every node but the single design root has one
    anchors: [feature:holes]      # design | body:<id> | feature:<id>
    data: [plate-specs]           # datasets this node's hash also covers
    redacted: false               # true: never rendered or linked
    pin: {revision: <12 hex>, geometry_hash: g...}
    summary:                      # side-panel fields (summary layer)
      - {label: Diameter, ref: holes.diameter}
    directives:                   # saved instructions; Grok writes, the owner steers
      Purpose: Two sentences on why ...
    ---
    ## Purpose
    <!-- steve-docs:generated section="Purpose" inputs="..." writer="..." -->
    prose with {{refs}}
    <!-- /steve-docs:generated -->

    ## Requirements
    ::: human id="HS-1" author="CAD SI" check="holes_clear_m5"
    A statement Grok may flag but never edit.
    :::

    ```steve-embed
    type: feature-table
    features: [holes]
    ```

Body text outside these three block kinds is an error on every type but record:
every word is either generated from a directive or explicitly marked as human-authored.
Record bodies (D4) may also contain plain prose. human and generated blocks stay allowed.
IDs follow D1: a letter, then 1–79 letters, digits, dots, underscores or hyphens, case-sensitive.
The file name stem must equal the id. classification, meta, tags and links are optional front matter.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from .errors import DocsError

# D1: mixed case, dots and underscores; existing lowercase ids stay valid.
ID_PATTERN = r'[A-Za-z][A-Za-z0-9._-]{1,79}'
SLUG = re.compile(r'^' + ID_PATTERN + r'$')
NODE_TYPES = ('design', 'component', 'feature', 'analysis', 'study', 'record')
META_KEY = re.compile(r'^[a-z][a-z0-9_]{0,40}$')
TAG = re.compile(r'^[a-z][a-z0-9_-]{0,31}$')
TEMPLATES = Path(__file__).resolve().parent / 'templates'
GEN_OPEN = re.compile(r'^<!-- steve-docs:generated (?P<attrs>.*?)\s*-->\s*$')
GEN_CLOSE = '<!-- /steve-docs:generated -->'
HUMAN_OPEN = re.compile(r'^::: human(?P<attrs>( +[a-z_]+="[^"]*")*)\s*$')
HUMAN_CLOSE = ':::'
EMBED_OPEN = '```steve-embed'
FENCE = '```'
ATTR = re.compile(r'([a-z_]+)="([^"]*)"')
STATEMENT_ID = re.compile(r'^HS-[A-Za-z0-9-]{1,40}$')


@dataclass
class Block:
    kind: str                 # generated | human | embed
    section: str
    line: int                 # 1-based line of the opening marker in the file
    attrs: dict
    text: str                 # inner text, exactly as written
    raw: str                  # full block including markers, exactly as written


@dataclass
class Section:
    name: str
    line: int
    blocks: list = field(default_factory=list)


@dataclass
class Template:
    type: str
    parents: list
    sections: list            # [{name, allow, required, generated}]
    summary_required: list
    summary_max: int
    anchors_required: bool

    def section(self, name):
        return next((s for s in self.sections if s['name'] == name), None)


@dataclass
class Node:
    id: str
    type: str
    title: str
    path: Path
    meta: dict
    front_lines: int
    text: str
    sections: list
    parent: str | None = None
    children: list = field(default_factory=list)

    @property
    def anchors(self):
        return list(self.meta.get('anchors') or (['design'] if self.type == 'design' else []))

    @property
    def redacted(self):
        return bool(self.meta.get('redacted', False))

    @property
    def datasets(self):
        return list(self.meta.get('data') or [])

    @property
    def directives(self):
        return dict(self.meta.get('directives') or {})

    @property
    def pin(self):
        return dict(self.meta.get('pin') or {})

    def blocks(self, kind=None):
        return [b for s in self.sections for b in s.blocks if kind is None or b.kind == kind]


def load_templates(folder: Path | None = None) -> dict[str, Template]:
    out = {}
    for path in sorted((folder or TEMPLATES).glob('*.yaml')):
        raw = yaml.safe_load(path.read_text(encoding='utf-8'))
        sections = []
        for s in raw['sections']:
            allow = s.get('allow', ['generated', 'human', 'embed'])
            sections.append({'name': s['name'], 'allow': allow, 'required': bool(s.get('required')),
                             'generated': 'generated' in allow, 'help': s.get('help', '')})
        out[raw['type']] = Template(raw['type'], raw.get('parents') or [], sections,
                                    raw.get('summary', {}).get('required') or [],
                                    int(raw.get('summary', {}).get('max_fields', 6)),
                                    bool(raw.get('anchors_required', False)))
    missing = set(NODE_TYPES) - set(out)
    if missing:
        raise DocsError('missing templates for ' + ', '.join(sorted(missing)), folder or TEMPLATES)
    return out


def split_front_matter(text: str, path: Path):
    if not text.startswith('---\n'):
        raise DocsError('node file must start with --- front matter', path, 1)
    end = text.find('\n---\n', 4)
    if end < 0:
        raise DocsError('front matter is not closed with ---', path, 1)
    try:
        meta = yaml.safe_load(text[4:end]) or {}
    except yaml.YAMLError as exc:
        raise DocsError(f'front matter is not valid YAML: {exc}', path, 1) from None
    if not isinstance(meta, dict):
        raise DocsError('front matter must be a mapping', path, 1)
    front_lines = text[:end + 5].count('\n')
    return meta, front_lines, text[end + 5:]


def parse_body(body: str, path: Path, offset: int, allow_prose: bool = False) -> list:
    lines = body.split('\n')
    sections: list[Section] = []
    i = 0
    def where(n):
        return offset + n + 1
    def current():
        if not sections:
            raise DocsError('content before the first ## section heading', path, where(i))
        return sections[-1]
    def is_opener(line):
        return (line.startswith('## ') or line.startswith('# ') or GEN_OPEN.match(line)
                or HUMAN_OPEN.match(line) or line.rstrip() == EMBED_OPEN)
    def flush_prose(start, end):
        while start < end and not lines[start].strip():
            start += 1
        while end > start and not lines[end - 1].strip():
            end -= 1
        if start >= end:
            return
        text = '\n'.join(lines[start:end])
        current().blocks.append(Block('prose', current().name, where(start), {}, text, text))
    while i < len(lines):
        line = lines[i]
        if line.startswith('## '):
            sections.append(Section(line[3:].strip(), where(i)))
            i += 1
            continue
        if line.startswith('# '):
            raise DocsError('use ## for sections; the page title comes from front matter', path, where(i))
        m = GEN_OPEN.match(line)
        if m:
            start = i
            i += 1
            while i < len(lines) and lines[i].strip() != GEN_CLOSE:
                if GEN_OPEN.match(lines[i]) or HUMAN_OPEN.match(lines[i]):
                    raise DocsError('generated block is not closed before the next block', path, where(start))
                i += 1
            if i >= len(lines):
                raise DocsError('generated block is not closed with ' + GEN_CLOSE, path, where(start))
            attrs = dict(ATTR.findall(m.group('attrs')))
            current().blocks.append(Block('generated', current().name, where(start), attrs,
                                          '\n'.join(lines[start + 1:i]), '\n'.join(lines[start:i + 1])))
            i += 1
            continue
        m = HUMAN_OPEN.match(line)
        if m:
            start = i
            i += 1
            while i < len(lines) and lines[i].rstrip() != HUMAN_CLOSE:
                i += 1
            if i >= len(lines):
                raise DocsError('human statement is not closed with :::', path, where(start))
            attrs = dict(ATTR.findall(m.group('attrs')))
            current().blocks.append(Block('human', current().name, where(start), attrs,
                                          '\n'.join(lines[start + 1:i]), '\n'.join(lines[start:i + 1])))
            i += 1
            continue
        if line.rstrip() == EMBED_OPEN:
            start = i
            i += 1
            while i < len(lines) and lines[i].rstrip() != FENCE:
                i += 1
            if i >= len(lines):
                raise DocsError('steve-embed block is not closed with ```', path, where(start))
            inner = '\n'.join(lines[start + 1:i])
            try:
                spec = yaml.safe_load(inner) or {}
            except yaml.YAMLError as exc:
                raise DocsError(f'embed block is not valid YAML: {exc}', path, where(start)) from None
            if not isinstance(spec, dict):
                raise DocsError('embed block must be a YAML mapping', path, where(start))
            current().blocks.append(Block('embed', current().name, where(start), spec, inner,
                                          '\n'.join(lines[start:i + 1])))
            i += 1
            continue
        if line.strip():
            if not allow_prose:
                raise DocsError('text outside a generated, human or steve-embed block; '
                                'change the directive, or mark it ::: human', path, where(i))
            start = i
            i += 1
            while i < len(lines) and not is_opener(lines[i]):
                i += 1
            flush_prose(start, i)
            continue
        i += 1
    return sections



def _is_scalar(value):
    return type(value) in (str, int, float, bool)


def validate_new_fields(meta: dict, path: Path):
    """classification, meta, tags and links: optional, additive, reject bad values."""
    # A known level is stored as written. A missing or misspelled value is left as-is;
    # policy.classification_of ranks it confidential so the gate fails closed (0022).
    if meta.get('classification') is not None and not isinstance(meta['classification'], str):
        raise DocsError('classification must be a string', path, 1)
    extra = meta.get('meta')
    if extra is not None:
        if not isinstance(extra, dict):
            raise DocsError('meta must be a mapping', path, 1)
        for key, value in extra.items():
            if not isinstance(key, str) or not META_KEY.match(key):
                raise DocsError(f'meta key {key!r} must be a lowercase identifier of at most 41 characters', path, 1)
            ok = _is_scalar(value) or (isinstance(value, list) and all(_is_scalar(v) for v in value))
            if not ok:
                raise DocsError(f'meta {key!r} must be a scalar or a list of scalars', path, 1)
    tags = meta.get('tags')
    if tags is not None:
        if not isinstance(tags, list) or not all(isinstance(t, str) and TAG.match(t) for t in tags):
            raise DocsError('tags must be a list of short lowercase labels', path, 1)
    links = meta.get('links')
    if links is not None:
        if not isinstance(links, dict):
            raise DocsError('links must be a mapping of kinds to lists of ids', path, 1)
        for kind, targets in links.items():
            if not isinstance(kind, str) or not META_KEY.match(kind):
                raise DocsError(f'links key {kind!r} must be a lowercase identifier', path, 1)
            if not isinstance(targets, list) or not all(isinstance(i, str) and i for i in targets):
                raise DocsError(f'links.{kind} must be a list of ids', path, 1)


def load_node(path: Path) -> Node:
    text = path.read_text(encoding='utf-8')
    meta, front_lines, body = split_front_matter(text, path)
    for key in ('id', 'type', 'title'):
        if not meta.get(key):
            raise DocsError(f'front matter is missing {key}', path, 1)
    ident = meta['id']
    if not isinstance(ident, str) or not SLUG.match(ident):
        raise DocsError(f'id {ident!r} is not a stable id (a letter, then 1–79 letters, digits, dots, underscores or hyphens)', path, 1)
    if ident != path.stem:
        raise DocsError(f'id {ident!r} must match the file name {path.name}', path, 1)
    if meta['type'] not in NODE_TYPES:
        raise DocsError(f'type {meta["type"]!r} is not one of {", ".join(NODE_TYPES)}', path, 1)
    validate_new_fields(meta, path)
    for key in ('anchors', 'data', 'summary'):
        if meta.get(key) is not None and not isinstance(meta[key], list):
            raise DocsError(f'{key} must be a list', path, 1)
    if meta.get('directives') is not None and not isinstance(meta['directives'], dict):
        raise DocsError('directives must map a section name to an instruction', path, 1)
    if meta.get('redacted') is not None and not isinstance(meta['redacted'], bool):
        raise DocsError('redacted must be true or false', path, 1)
    sections = parse_body(body, path, front_lines, allow_prose=(meta['type'] == 'record'))
    return Node(ident, meta['type'], str(meta['title']), path, meta, front_lines, text, sections, meta.get('parent'))


def load_tree(folder: Path, templates: dict[str, Template]):
    """Load every node and check structure against the templates. Returns (nodes, root, errors)."""
    errors = []
    nodes: dict[str, Node] = {}
    for path in sorted((folder / 'nodes').glob('*.md')):
        try:
            node = load_node(path)
        except DocsError as exc:
            errors.append(exc)
            continue
        nodes[node.id] = node
    roots = [n for n in nodes.values() if n.type == 'design']
    if len(roots) != 1:
        errors.append(DocsError(f'need exactly one design node, found {len(roots)}', folder / 'nodes'))
    for node in nodes.values():
        t = templates[node.type]
        if node.type == 'design':
            if node.parent:
                errors.append(DocsError('the design node has no parent', node.path, 1))
        elif not node.parent:
            errors.append(DocsError('front matter is missing parent', node.path, 1))
        elif node.parent not in nodes:
            errors.append(DocsError(f'parent {node.parent!r} does not exist', node.path, 1))
        elif nodes[node.parent].type not in t.parents:
            errors.append(DocsError(f'a {node.type} node cannot sit under a {nodes[node.parent].type} node '
                                    f'(allowed: {", ".join(t.parents)})', node.path, 1))
        else:
            nodes[node.parent].children.append(node.id)
        if t.anchors_required and not node.anchors:
            errors.append(DocsError(f'a {node.type} node needs at least one anchor', node.path, 1))
        seen = set()
        for s in node.sections:
            spec = t.section(s.name)
            if spec is None:
                errors.append(DocsError(f'section {s.name!r} is not in the {node.type} template '
                                        f'({", ".join(x["name"] for x in t.sections)})', node.path, s.line))
                continue
            if s.name in seen:
                errors.append(DocsError(f'section {s.name!r} appears twice', node.path, s.line))
            seen.add(s.name)
            for b in s.blocks:
                if b.kind not in spec['allow']:
                    errors.append(DocsError(f'{b.kind} blocks are not allowed in {s.name} '
                                            f'(allowed: {", ".join(spec["allow"])})', node.path, b.line))
        for spec in t.sections:
            if spec['required'] and spec['name'] not in seen:
                errors.append(DocsError(f'required section {spec["name"]!r} is missing', node.path, 1))
        for name in node.directives:
            spec = t.section(name)
            if spec is None or not spec['generated']:
                errors.append(DocsError(f'directive for {name!r}, which is not a generated section', node.path, 1))
        for s in node.sections:
            gen = [b for b in s.blocks if b.kind == 'generated']
            if len(gen) > 1:
                errors.append(DocsError(f'section {s.name!r} has more than one generated block', node.path, s.line))
            if gen and s.name not in node.directives:
                errors.append(DocsError(f'generated text in {s.name!r} has no saved directive', node.path, gen[0].line))
        summary = node.meta.get('summary') or []
        if len(summary) > t.summary_max:
            errors.append(DocsError(f'summary has {len(summary)} fields; the {node.type} template allows {t.summary_max}', node.path, 1))
        labels = [str(f.get('label')) for f in summary if isinstance(f, dict)]
        for need in t.summary_required:
            if need not in labels:
                errors.append(DocsError(f'summary is missing the {need!r} field the template requires', node.path, 1))
        for b in node.blocks('human'):
            sid = b.attrs.get('id', '')
            if not STATEMENT_ID.match(sid):
                errors.append(DocsError('human statement needs id="HS-..."', node.path, b.line))
            if not b.attrs.get('author'):
                errors.append(DocsError('human statement needs author="..."', node.path, b.line))
    ids = [b.attrs.get('id') for n in nodes.values() for b in n.blocks('human')]
    for dup in sorted({i for i in ids if ids.count(i) > 1 and i}):
        errors.append(DocsError(f'human statement id {dup} is used more than once', folder / 'nodes'))
    return nodes, (roots[0] if len(roots) == 1 else None), errors
