"""Check, build, pin and regen a docs tree beside a CADSI project."""
from __future__ import annotations

import html
import json
import os
import re
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from .checks import compute_derived, load_checks
from .data import load_datasets
from .errors import DocsError, DocsErrors
from . import external as ext
from . import rules as rules_mod
from .nodes import load_templates, load_tree
from .index import build_index, dumps as index_dumps, link_errors, write_index
from .policy import PolicyError, SAFE_DEFAULT_PROFILE, apply_profile, banned_literals, classification_of, cost_violations, load_policy, visible
from .pinning import node_hash, pin_report, write_pin
from .project import Facts, Project
from .prose import FakeWriter, prose_status, regenerate, request_for
from .refs import RedactedRef, Resolver, fmt_number
from .render import CSS, page, summary_json
from .statements import evaluate
from .embeds import render_embed


@dataclass
class Context:
    project: Project
    facts: Facts
    datasets: dict
    templates: dict
    nodes: dict
    root: object
    resolver: Resolver
    checks: dict
    derived: dict
    errors: list = field(default_factory=list)
    path: Path | None = None
    policy: object = None
    profile: str = SAFE_DEFAULT_PROFILE
    hidden: dict = field(default_factory=dict)   # counts hidden by the classification gate; never ids
    externals: dict = field(default_factory=dict)  # every external reference, for hashing and verify (0025)
    rules: object = None                           # the rules.yaml adapter's file, only if the profile may see it (0028)
    ext_visible: set = field(default_factory=set)  # the ids the profile may see; only these are reported or exported


def load(project_folder, revision=None, profile=SAFE_DEFAULT_PROFILE) -> Context:
    """profile says who the build is for (see policy.py). The default is the strictest, a public destination."""
    project = Project(project_folder)
    docs = project.docs_folder
    if not docs.is_dir():
        raise DocsError('no docs/ folder beside project.steve', project.folder)
    facts = Facts(project.revision(revision))
    datasets = load_datasets(docs / 'data')
    templates = load_templates()
    nodes, root, errors = load_tree(docs, templates)
    policy = load_policy(docs)
    errors.extend(cost_violations(nodes, datasets, policy))
    hidden = apply_profile(nodes, datasets, policy, profile)
    externals, ext_visible = {}, set()
    try:
        everything = ext.load_externals(docs)
    except DocsError as exc:
        errors.append(exc)
        everything = {}
    for ident, item in everything.items():
        externals[ident] = item
        if visible(item, profile, policy):
            ext_visible.add(ident)
        else:
            hidden['externals'] = hidden.get('externals', 0) + 1
    if root is not None and root.redacted:
        errors.append(PolicyError(f'the design node is not visible to profile {profile!r}; classify it (or set default_classification in docs/policy.yaml)', root.path, 1))
    rulesfile = None
    try:
        rulesfile = rules_mod.load_rules(docs)
    except DocsError as exc:
        errors.append(exc)
    if rulesfile is not None and not visible(rulesfile, profile, policy):
        hidden['rules'] = len(rulesfile.rules)
        rulesfile = None
    resolver = Resolver(facts, datasets, nodes=nodes)
    checks, derived_spec = load_checks(docs / 'checks.py')
    derived = {}
    try:
        derived = compute_derived(derived_spec, resolver, docs / 'checks.py')
    except DocsError as exc:
        errors.append(exc)
    return Context(project, facts, datasets, templates, nodes, root, resolver, checks, derived, errors, None, policy, profile, hidden, externals=externals, ext_visible=ext_visible, rules=rulesfile)


def analyse(ctx: Context) -> dict:
    """Validate everything and compute statuses. Raises DocsErrors listing every problem."""
    errors = list(ctx.errors)
    report = {'revision': ctx.facts.revision.id, 'geometry_hash': ctx.facts.values['rev.geometry_hash'].value,
              'pins': {}, 'statements': {}, 'prose': {}, 'summaries': {}, 'redacted_nodes': []}
    if ctx.root is None:
        raise DocsErrors(errors)
    errors.extend(link_errors(ctx.nodes, ctx.externals))
    report['diagnostics'] = rules_mod.run_rules(ctx.rules, ctx.checks.get('__rule_checks__', {}), lambda k: ctx.resolver.lookup(k, allow_redacted=True).value) if ctx.rules else []
    report['rule_status'] = {}
    verified = {i: ext.verify(e) for i, e in ctx.externals.items()}
    report['external'] = sorted((v for v in verified.values() if v['id'] in ctx.ext_visible), key=lambda v: v['id'])
    report['external_refs'] = [ext.reference(ctx.externals[i]) for i in sorted(ctx.ext_visible)]
    for node in ctx.nodes.values():
        public = not node.redacted
        if node.redacted:
            report['redacted_nodes'].append(node.id)
        try:
            report['pins'][node.id] = pin_report(node, ctx.facts, ctx.datasets, ctx.project, ctx.externals, verified)
        except DocsError as exc:
            errors.append(exc)
        try:
            report['statements'][node.id] = evaluate(node, ctx.checks, ctx.resolver)
        except DocsError as exc:
            errors.append(exc)
        for block in node.blocks('generated') + node.blocks('prose'):
            try:
                ctx.resolver.resolve(block.text, node.path, block.line + 1, allow_redacted=not public)
            except DocsError as exc:
                errors.append(exc)
        for block in node.blocks('embed'):
            if public and block.attrs.get('redacted') is True:
                continue
            ctx.path = node.path
            try:
                if public:
                    render_embed(ctx, block)
            except DocsError as exc:
                errors.append(exc)
        try:
            report['prose'][node.id] = prose_status(node, ctx.templates, ctx.resolver, ctx.nodes)
        except DocsError as exc:
            errors.append(exc)
        fields = []
        for item in node.meta.get('summary') or []:
            if not isinstance(item, dict) or 'label' not in item or 'ref' not in item:
                errors.append(DocsError('summary fields need label and ref', node.path, 1))
                continue
            try:
                fields.append({'label': str(item['label']), 'ref': item['ref'],
                               'value': ctx.resolver.render_value(item['ref'], item.get('format'), node.path, 1,
                                                                  allow_redacted=not public)})
            except DocsError as exc:
                errors.append(exc)
        rs = rules_mod.node_status(report['diagnostics'], (node.meta.get('meta') or {}).get('rule_ids'))
        if rs and not node.redacted:
            report['rule_status'][node.id] = rs
        report['summaries'][node.id] = {'title': node.title, 'type': node.type, 'parent': node.parent,
                                        'fields': fields, 'anchors': node.anchors, 'sentence': '', 'status': report['pins'].get(node.id, {}).get('status')}
        lead = (node.blocks('generated') or node.blocks('prose'))
        if lead:
            try:
                text = ctx.resolver.resolve(lead[0].text, node.path, lead[0].line + 1, allow_redacted=not public)
                plain = re.sub(r'\[\[([A-Za-z][A-Za-z0-9._-]{1,79})\]\]', '', text)
                report['summaries'][node.id]['sentence'] = re.split(r'(?<=\.)\s', plain.strip(), maxsplit=1)[0]
            except DocsError:
                pass  # already reported above
        notes = next((b for sec in node.sections if sec.name == 'Notes' for b in sec.blocks if b.kind == 'generated'), None)
        if notes:
            try:
                note = ctx.resolver.resolve(notes.text, node.path, notes.line + 1, allow_redacted=not public)
                report['summaries'][node.id]['note'] = re.sub(r'\[\[([A-Za-z][A-Za-z0-9._-]{1,79})\]\]', '', note).strip()
            except DocsError:
                pass  # already reported above
        if public:
            # Public nodes may not link to or sit under redacted nodes.
            parent = ctx.nodes.get(node.parent) if node.parent else None
            if parent is not None and parent.redacted:
                errors.append(DocsError(f'public node sits under redacted node {parent.id}', node.path, 1))
    if errors:
        raise DocsErrors(errors)
    for nid in report['redacted_nodes']:
        for key in ('pins', 'statements', 'prose', 'summaries'):
            report[key].pop(nid, None)
    report['index'] = build_index(ctx.nodes, report, lambda n: classification_of(n, ctx.policy), ctx.ext_visible)
    for nid, entry in report['index']['nodes'].items():
        report['summaries'][nid]['backlinks'] = entry['backlinks']
        report['summaries'][nid]['superseded_by'] = entry['superseded_by']
    return report


def redaction_needles(ctx: Context):
    """Strings that must not appear anywhere in the published output."""
    needles = set()
    for ds in ctx.datasets.values():
        for value in ds.redacted_values():
            if isinstance(value, str) and len(value.strip()) >= 4:
                needles.add(value.strip())
            elif isinstance(value, (int, float)):
                for text in {str(value), fmt_number(value)}:
                    if len(text.replace('.', '').replace('-', '')) >= 3:
                        needles.add(text)
    for node in ctx.nodes.values():
        if node.redacted:
            needles.add(node.title)
            needles.add(node.id)
            for block in node.blocks():
                for line in block.text.splitlines():
                    if len(line.strip()) >= 12:
                        needles.add(line.strip())
    return sorted(needles)


def scan_for_redacted(folder: Path, needles):
    leaks = []
    for path in sorted(folder.rglob('*')):
        if not path.is_file():
            continue
        text = path.read_text(encoding='utf-8', errors='replace')
        plain = html.unescape(text)
        for needle in needles:
            pattern = re.escape(needle)
            if re.fullmatch(r'-?[\d.]+', needle):
                pattern = r'(?<![\d.])' + pattern + r'(?![\d])'
            if re.search(pattern, text) or re.search(pattern, plain):
                leaks.append((path.name, needle))
    return leaks


def build(project_folder, out_folder, revision=None, profile=SAFE_DEFAULT_PROFILE) -> dict:
    ctx = load(project_folder, revision, profile)
    report = analyse(ctx)
    out_folder = Path(out_folder)
    staging = Path(tempfile.mkdtemp(prefix='.steve-docs-', dir=out_folder.parent if out_folder.parent.exists() else None))
    try:
        (staging / 'style.css').write_text(CSS.lstrip(), encoding='utf-8')
        pages = []
        for node in sorted(ctx.nodes.values(), key=lambda n: n.id):
            if node.redacted:
                continue
            text = page(ctx, node, report)
            (staging / f'{node.id}.html').write_text(text, encoding='utf-8')
            pages.append(node.id)
        index = f'<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url={ctx.root.id}.html"><a href="{ctx.root.id}.html">Open the design</a>\n'
        (staging / 'index.html').write_text(index, encoding='utf-8')
        (staging / 'summary.json').write_text(summary_json(report), encoding='utf-8')
        (staging / '.index.json').write_text(index_dumps(report['index']), encoding='utf-8')
        (staging / 'build.json').write_text(json.dumps(public_report(report, pages), indent=2, sort_keys=True) + '\n', encoding='utf-8')
        # Gates: navigation on every page, zero redacted values anywhere.
        for slug in pages:
            if 'data-gate="nav"' not in (staging / f'{slug}.html').read_text(encoding='utf-8'):
                raise DocsError(f'gate: page {slug}.html has no navigation')
        leaks = scan_for_redacted(staging, redaction_needles(ctx) + banned_literals(ctx.policy))
        if leaks:
            raise DocsError('gate: redacted content found in output: ' + ', '.join(f'{f} contains a redacted value' for f, _ in leaks))
        if out_folder.exists():
            shutil.rmtree(out_folder)
        os.replace(staging, out_folder)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    report['pages'] = pages
    return report


def public_report(report, pages):
    return {
        'revision': report['revision'], 'geometry_hash': report['geometry_hash'], 'pages': pages,
        'pins': report['pins'],
        'statements': {n: [{'id': s.id, 'status': s.status, 'check': s.check, 'author': s.author} for s in items]
                       for n, items in report['statements'].items()},
        'prose': report['prose'],
        'redacted_nodes': len(report['redacted_nodes']),
    }


def status(project_folder, revision=None, profile=SAFE_DEFAULT_PROFILE) -> dict:
    ctx = load(project_folder, revision, profile)
    return analyse(ctx)


def index(project_folder, profile='box-only') -> dict:
    """Write docs/.index.json for the owner's own folder (generated; never hand-edited, never in an archive)."""
    ctx = load(project_folder, profile=profile)
    report = analyse(ctx)
    write_index(ctx.project.docs_folder, report['index'])
    return report['index']


def pin(project_folder, ids=None) -> list:
    """Re-pin nodes (all, or the given ids) to the current revision after review. Local maintenance on the owner's box."""
    ctx = load(project_folder, profile='box-only')
    if ctx.errors:
        raise DocsErrors(ctx.errors)
    changed = []
    for node in ctx.nodes.values():
        if ids and node.id not in ids:
            continue
        digest = node_hash(node, ctx.facts, ctx.datasets, ctx.project, ctx.externals)
        if node.pin.get('revision') == ctx.facts.revision.id and node.pin.get('geometry_hash') == digest:
            continue
        write_pin(node, ctx.facts.revision.id, digest)
        from .nodes import load_node
        again = load_node(node.path)
        if again.pin != {'revision': ctx.facts.revision.id, 'geometry_hash': digest}:
            raise DocsError('pin did not round-trip; keep pin on one line: pin: {revision: ..., geometry_hash: ...}', node.path, 1)
        changed.append(node.id)
    return changed


def regen(project_folder, writer=None, *, force=False, ids=None, only=None) -> dict:
    """The writer may be Grok, so only what the Grok connector may read goes to it."""
    ctx = load(project_folder, profile='connector-grok')
    if ctx.errors:
        raise DocsErrors(ctx.errors)
    writer = writer or FakeWriter()
    out = {}
    for node in sorted(ctx.nodes.values(), key=lambda n: n.id):
        if (ids and node.id not in ids) or node.redacted:
            continue
        changed = regenerate(node, ctx.templates, ctx.resolver, ctx.nodes, writer, force=force, only=only)
        if changed:
            out[node.id] = changed
    return out
