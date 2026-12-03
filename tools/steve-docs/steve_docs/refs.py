"""Live {{ref}} resolution. A broken ref is a hard error that names the file, line and ref.

    {{holes.diameter}}            source parameter, from document.json via STEVE's parser
    {{holes.measured.diameter}}   measured from geometry.json
    {{geom.size.x}}               geometry.json
    {{rev.id}}                    project.steve
    {{data.plate-specs.screw}}    a dataset value (docs/data/plate-specs.yaml)
    {{calc.min_edge_distance}}    a derived fact from docs/checks.py FACTS
    {{holes.diameter|raw}}        value without unit; also |round1 |round2
    [[feat-holes]]                a link to another node, by id (DR-190 and other mixed-case ids too)
"""
from __future__ import annotations

import difflib
import re

from .errors import DocsError
from .nodes import ID_PATTERN
from .project import Fact

REF = re.compile(r'\{\{\s*([^{}|]+?)\s*(?:\|\s*([a-z0-9]+)\s*)?\}\}')
LINK = re.compile(r'\[\[(' + ID_PATTERN + r')\]\]')
FORMATS = ('raw', 'round0', 'round1', 'round2', 'round3')


class RedactedRef(DocsError):
    pass


def fmt_number(value, places=None):
    if isinstance(value, bool):
        return 'yes' if value else 'no'
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if places is not None:
            return f'{value:.{places}f}'
        if abs(value - round(value)) < 1e-9:
            return str(int(round(value)))
        return f'{value:.3f}'.rstrip('0').rstrip('.')
    if isinstance(value, (list, tuple)):
        if value and all(isinstance(v, (list, tuple)) for v in value):
            return ', '.join('(' + fmt_number(v) + ')' for v in value)
        return ', '.join(fmt_number(v) for v in value)
    return str(value)


class Resolver:
    def __init__(self, facts, datasets, derived=None, nodes=None):
        self.facts = facts
        self.datasets = datasets
        self.derived = derived or {}
        self.nodes = nodes or {}
        self.used = set()

    def keys(self):
        keys = list(self.facts.values) + list(self.derived)
        for ds in self.datasets.values():
            keys += [f'data.{ds.id}.{p}' for p in ds.paths()]
        return keys

    def lookup(self, key, *, allow_redacted=False, path=None, line=None) -> Fact:
        if key.startswith('data.'):
            parts = key.split('.', 2)
            if len(parts) < 3 or parts[1] not in self.datasets:
                raise self._unknown(key, path, line)
            ds = self.datasets[parts[1]]
            try:
                value = ds.get(parts[2])
            except KeyError:
                raise self._unknown(key, path, line) from None
            if ds.is_redacted(parts[2]) and not allow_redacted:
                raise RedactedRef(f'{{{{{key}}}}} is redacted (dataset {ds.id}); redacted values are never rendered. '
                                  'Move the sentence into a redacted node or reference a non-redacted value.', path, line)
            if isinstance(value, (dict, list)):
                raise DocsError(f'{{{{{key}}}}} names a group, not a value; add a field name', path, line)
            return Fact(value, ds.units.get(parts[2]), f'docs/data/{ds.path.name}')
        if key in self.facts.values:
            return self.facts.values[key]
        if key in self.derived:
            return self.derived[key]
        raise self._unknown(key, path, line)

    def _unknown(self, key, path, line):
        keys = self.keys()
        close = difflib.get_close_matches(key, keys, n=3, cutoff=0.6)
        hint = f' Did you mean {", ".join(close)}?' if close else ''
        head = key.split('.')[0]
        family = sorted(k for k in keys if k.split('.')[0] == head)[:8]
        if family and not close:
            hint += f' Known {head}.* refs: {", ".join(family)}.'
        return DocsError(f'broken reference {{{{{key}}}}}: not in revision {self.facts.revision.id} or the docs data.{hint}', path, line)

    def render_value(self, key, form, path=None, line=None, *, allow_redacted=False) -> str:
        if form and form not in FORMATS:
            raise DocsError(f'unknown ref format |{form} (use {", ".join(FORMATS)})', path, line)
        fact = self.lookup(key, path=path, line=line, allow_redacted=allow_redacted)
        self.used.add(key)
        places = int(form[5:]) if form and form.startswith('round') else None
        text = fmt_number(fact.value, places)
        if fact.unit and form != 'raw':
            text += ' ' + fact.unit if not fact.unit.startswith('°') else fact.unit
        return text

    def resolve(self, text, path=None, line=None, *, allow_redacted=False, link=None) -> str:
        """Replace every {{ref}} and [[slug]]; collect all failures before raising the first."""
        def sub(m):
            ln = None if line is None else line + text[:m.start()].count('\n')
            return self.render_value(m.group(1), m.group(2), path, ln, allow_redacted=allow_redacted)
        out = REF.sub(sub, text)
        def sublink(m):
            slug = m.group(1)
            ln = None if line is None else line + text[:m.start()].count('\n')
            node = self.nodes.get(slug)
            if node is None:
                raise DocsError(f'broken link [[{slug}]]: no node with that id', path, ln)
            if node.redacted and not allow_redacted:
                raise RedactedRef(f'link [[{slug}]] points at a redacted node', path, ln)
            return link(node) if link else node.title
        out = LINK.sub(sublink, out)
        if '{{' in out or '}}' in out:
            raise DocsError('malformed {{ref}} (unbalanced braces)', path, line)
        return out

    def refs_in(self, text):
        return [m.group(1) for m in REF.finditer(text)]
