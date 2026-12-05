"""Saved directives plus regenerated prose.

The owner steers by editing a directive in front matter, never the words. `regen`
asks a ProseWriter for each generated section whose inputs changed, and rewrites
only the text between the generated markers. Human statements, embeds and front
matter are checked byte-for-byte after every write.

Grok sits behind the ProseWriter interface. This prototype ships a deterministic
FakeWriter and a GrokWriter stub that needs an injected transport; nothing here
calls xAI.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from typing import Callable, Protocol

from .errors import DocsError
from .nodes import GEN_CLOSE, load_node
from .refs import LINK, REF, fmt_number

ID_TOKENS = re.compile(r'\b(?:DR|Q|REQ|HS|V)-?[A-Za-z0-9.-]*\d[A-Za-z0-9.-]*')


@dataclass(frozen=True)
class DraftRequest:
    node_id: str
    node_type: str
    title: str
    section: str
    section_help: str
    directive: str
    facts: tuple            # ((ref key, display value), ...) the prose may cite with {{key}}
    statements: tuple = ()  # protected human statements on the node, verbatim (context only)
    links: tuple = ()       # node slugs the prose may link with [[slug]]

    def inputs_hash(self) -> str:
        raw = json.dumps([self.node_type, self.title, self.section, self.directive, list(self.facts),
                          list(self.statements), list(self.links)], ensure_ascii=False, sort_keys=True)
        return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


class ProseWriter(Protocol):
    name: str

    def draft(self, request: DraftRequest) -> str: ...


class FakeWriter:
    """Deterministic writer for tests and offline builds. Same request, same text."""

    name = 'fake-1'

    def draft(self, request: DraftRequest) -> str:
        noun = {'design': 'design', 'component': 'component', 'feature': 'feature',
                'analysis': 'analysis', 'study': 'study', 'record': 'record'}[request.node_type]
        title = request.title if request.title.lower().endswith(noun) else f'{request.title} {noun}'
        first = f'This {request.section.lower()} section describes the {title}.'
        # Prefer measured and numeric facts; skip bookkeeping such as kind and status.
        ranked = sorted((k for k, v in request.facts if not k.endswith(('.kind', '.status'))),
                        key=lambda k: (0 if '.measured.' in k or k.startswith('calc.') else 1 if any(c.isdigit() for c in dict(request.facts)[k]) else 2, k))
        keys = ranked[:4]
        cited = ', '.join(f'{_label(k)} {{{{{k}}}}}' for k in keys)
        second = f' Key values: {cited}.' if cited else ''
        tail = ''
        if request.links:
            tail = ' Related: ' + ', '.join(f'[[{s}]]' for s in request.links[:3]) + '.'
        digest = hashlib.sha256(request.directive.encode('utf-8')).hexdigest()[:6]
        return f'{first}{second}{tail}\n\n_Drafted by the offline fake writer from directive {_word(digest)}._'


def _label(key):
    parts = key.split('.')
    word = ' '.join(parts[-2:]) if len(parts[-1]) <= 2 and len(parts) > 1 else parts[-1]
    return word.replace('_', ' ')


def _word(digest):
    # A directive fingerprint with no digits, so the numeral rule still holds.
    return ''.join('abcdefghijklmnop'[int(c, 16)] for c in digest)


class GrokNotConfigured(RuntimeError):
    pass


SYSTEM_RULES = """You write engineering documentation for one node of a CAD SI CAD design.
Rules: follow the directive. Cite every number with a {{ref}} from the facts list; never type a digit.
Link other nodes only as [[slug]] from the links list. Do not restate, edit or contradict the human
statements; they are shown for context only. No HTML, no headings, plain Markdown paragraphs."""


@dataclass
class GrokWriter:
    """Builds the Grok request. `transport(messages) -> str` must be injected; none ships here."""

    transport: Callable[[list], str] | None = None
    model: str = 'grok'
    name: str = 'grok'

    def messages(self, request: DraftRequest) -> list:
        facts = '\n'.join(f'- {{{{{k}}}}} = {v}' for k, v in request.facts)
        statements = '\n'.join(f'- {s}' for s in request.statements) or '- none'
        user = (f'Node: {request.title} ({request.node_type}, id {request.node_id})\nSection: {request.section}\n'
                f'Section purpose: {request.section_help or "-"}\nDirective: {request.directive}\n'
                f'Facts you may cite:\n{facts or "- none"}\nLinks you may use: {", ".join(request.links) or "none"}\n'
                f'Human statements (context only, never edit):\n{statements}')
        return [{'role': 'system', 'content': SYSTEM_RULES}, {'role': 'user', 'content': user}]

    def draft(self, request: DraftRequest) -> str:
        if self.transport is None:
            raise GrokNotConfigured('Grok drafting is stubbed in this prototype. Pass a transport, or use --writer fake.')
        return self.transport(self.messages(request))


def validate_prose(text: str, request: DraftRequest, path=None, line=None):
    """Reject writer output that breaks the docs rules, before it is saved."""
    if not text.strip():
        raise DocsError(f'writer returned no text for {request.section}', path, line)
    for bad in ('<!--', '-->', ':::', '```', '<'):
        if bad in text:
            raise DocsError(f'writer output for {request.section} contains {bad!r}; markers and HTML are not allowed', path, line)
    if any(l.startswith('#') for l in text.splitlines()):
        raise DocsError(f'writer output for {request.section} contains a heading', path, line)
    allowed = {k for k, _ in request.facts}
    for key in (m.group(1) for m in REF.finditer(text)):
        if key not in allowed:
            raise DocsError(f'writer cited {{{{{key}}}}}, which is not in the facts it was given', path, line)
    for slug in LINK.findall(text):
        if slug not in request.links:
            raise DocsError(f'writer linked [[{slug}]], which it was not offered', path, line)
    stripped = LINK.sub('', REF.sub('', text))
    stripped = ID_TOKENS.sub('', stripped)
    if re.search(r'\d', stripped):
        raise DocsError(f'writer output for {request.section} types a number; numbers must be {{{{refs}}}}', path, line)


def node_template_sections(node, section_spec):
    from .nodes import load_templates
    return _TEMPLATE_CACHE.setdefault('t', load_templates())[node.type].sections


_TEMPLATE_CACHE = {}


def request_for(node, section_spec, resolver, nodes, statements=True):
    keys = []
    for anchor in node.anchors:
        if anchor.startswith('doc:'):
            continue   # another document's anchor: nothing to cite from this revision
        if anchor == 'design':
            keys += [k for k in resolver.facts.values if k.startswith('geom.')]
            for fid in resolver.facts.feature_ids:
                keys += [k for k in resolver.facts.values if k.startswith(fid + '.') and '.measured.' not in k
                         and not k.endswith(('.kind', '.status', '.on', '.edges', '.points'))]
        else:
            kind, _, name = anchor.partition(':')
            prefix = name + '.'
            keys += [k for k in resolver.facts.values if k.startswith(prefix) and not k.endswith(('.on', '.edges', '.points'))]
    for ident in node.datasets:
        ds = resolver.datasets.get(ident)
        if ds is None:
            continue
        keys += [f'data.{ds.id}.{p}' for p in ds.paths() if not ds.is_redacted(p)]
    if node.type == 'analysis':
        keys += list(resolver.derived)
    seen, facts = set(), []
    for key in keys:
        if key in seen:
            continue
        seen.add(key)
        try:
            fact = resolver.lookup(key)
        except DocsError:
            continue
        if isinstance(fact.value, (dict, list)) and key.startswith('data.'):
            continue
        facts.append((key, fmt_number(fact.value) + (' ' + fact.unit if fact.unit else '')))
    template_generated = [s['name'] for s in node_template_sections(node, section_spec) if s['generated'] and s['name'] in node.directives]
    first = bool(template_generated) and template_generated[0] == section_spec['name']
    links = tuple(sorted(c for c in node.children if not nodes[c].redacted)) if first else ()
    texts = tuple(b.text for b in node.blocks('human')) if statements else ()
    return DraftRequest(node.id, node.type, node.title, section_spec['name'], section_spec.get('help', ''),
                        str(node.directives.get(section_spec['name'], '')), tuple(facts), texts, links)


def _atomic_write(path, text):
    temp = path.with_name('.' + path.name + '.tmp')
    temp.write_text(text, encoding='utf-8')
    os.replace(temp, path)


def regenerate(node, templates, resolver, nodes, writer, *, force=False, only=None):
    """Rewrite stale generated sections of one node. Returns the section names it rewrote."""
    template = templates[node.type]
    text = node.text
    changed = []
    for spec in template.sections:
        name = spec['name']
        if not spec['generated'] or name not in node.directives or (only and name not in only):
            continue
        request = request_for(node, spec, resolver, nodes)
        inputs = request.inputs_hash()
        section = next((s for s in node.sections if s.name == name), None)
        block = next((b for b in (section.blocks if section else []) if b.kind == 'generated'), None)
        if block and block.attrs.get('inputs') == inputs and not force:
            continue
        prose = writer.draft(request).strip()
        validate_prose(prose, request, node.path, block.line if block else None)
        resolver.resolve(prose, node.path)  # refs must resolve now, not just at render
        new_block = (f'<!-- steve-docs:generated section="{name}" inputs="{inputs}" writer="{writer.name}" -->\n'
                     f'{prose}\n{GEN_CLOSE}')
        if block:
            if text.count(block.raw) != 1:
                raise DocsError(f'cannot locate the generated block for {name} uniquely', node.path, block.line)
            text = text.replace(block.raw, new_block)
        elif section:
            heading = f'## {section.name}\n'
            at = text.index(heading, text.index('\n---\n', 4)) + len(heading)
            text = text[:at] + new_block + '\n' + text[at:]
        else:
            later = [s['name'] for s in template.sections[template.sections.index(spec) + 1:]]
            nxt = next((s for s in node.sections if s.name in later), None)
            insert = f'## {name}\n{new_block}\n\n'
            if nxt:
                at = text.index(f'## {nxt.name}\n', text.index('\n---\n', 4))
                text = text[:at] + insert + text[at:]
            else:
                text = text.rstrip('\n') + '\n\n' + insert.rstrip('\n') + '\n'
        changed.append(name)
    if not changed:
        return []
    before = node
    _atomic_write(node.path, text)
    after = load_node(node.path)
    # Protection: everything outside generated blocks must be byte-identical.
    if before.text[:before.text.index('\n---\n', 4)] != after.text[:after.text.index('\n---\n', 4)]:
        _atomic_write(node.path, before.text)
        raise DocsError('regen changed front matter; reverted', node.path)
    for kind in ('human', 'embed', 'prose'):
        if [b.raw for b in before.blocks(kind)] != [b.raw for b in after.blocks(kind)]:
            _atomic_write(node.path, before.text)
            raise DocsError(f'regen changed a {kind} block; reverted', node.path)
    return changed


def prose_status(node, templates, resolver, nodes):
    """{section: 'current' | 'out-of-date' | 'missing'} for generated sections with a directive."""
    template = templates[node.type]
    out = {}
    for spec in template.sections:
        if not spec['generated'] or spec['name'] not in node.directives:
            continue
        section = next((s for s in node.sections if s.name == spec['name']), None)
        block = next((b for b in (section.blocks if section else []) if b.kind == 'generated'), None)
        if block is None:
            out[spec['name']] = 'missing'
        else:
            want = request_for(node, spec, resolver, nodes).inputs_hash()
            out[spec['name']] = 'current' if block.attrs.get('inputs') == want else 'out-of-date'
    return out
