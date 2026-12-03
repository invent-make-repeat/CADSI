"""Classification gate: one function, visible(), decides what a given audience may see.

    docs/policy.yaml (optional; without it the built-in defaults below apply)
        version: 1
        default_classification: confidential     # an unclassified node or dataset gets this
        profiles: {name: {max: internal}}        # a project may only LOWER a built-in profile's max
        field_rules: [{dataset: dr-*, path: purchasing, class: confidential}]
        cost_key_patterns: [cost, price]         # regexes matched against whole key words; [] turns the check off
        banned_literals_file: ~/ngp-secure/banned.txt    # local, outside the repo; scanned for, never copied

Levels run public < internal < confidential. The 3D model has its own document-level class (require_model). An item is visible in a profile only when its rank is at or below the
profile's max. Anything missing, misspelled or unknown ranks as confidential, so the gate fails closed. A project
that has never been classified therefore shows nothing to Grok, a share or an export until it is classified.
Cost data is refused outright (not hidden): CADSI never stores it. Hidden items are marked redacted in memory,
which reuses the existing redaction machinery (no page, no ref, no link, output scan).
"""
from __future__ import annotations

import fnmatch
import re
from dataclasses import dataclass
from pathlib import Path

import yaml

from .errors import DocsError

from steve_desktop import doc_class
from steve_desktop.doc_class import LEVELS, rank   # one definition of the levels, shared with the model gate

DEFAULT_CLASS = 'confidential'
# Ceilings: a project's policy.yaml can lower these but never raise them.
BUILTIN_PROFILES = dict(doc_class.PROFILE_MAX)   # connector-grok/access-site: internal; share-coworker: public; box-only: all
SAFE_DEFAULT_PROFILE = 'share-coworker'   # used when a caller names none: the strictest
PRIVATE_PROFILES = ('access-site', 'box-only')
# Starting list; the pod's own list replaces it through cost_key_patterns.
BASELINE_COST_KEYS = ('cost', 'costs', 'costing', 'price', 'prices', 'pricing', 'quote', 'quotes', 'margin',
                      'markup', 'purchasing')


class PolicyError(DocsError):
    pass


@dataclass
class Policy:
    default: str
    profiles: dict
    field_rules: list
    cost_patterns: list
    banned_file: str | None
    path: Path | None = None

    def profile_max(self, profile: str) -> str:
        if profile not in self.profiles:
            raise PolicyError(f'unknown export profile {profile!r}', self.path)
        return self.profiles[profile]


def load_policy(docs_folder) -> Policy:
    path = Path(docs_folder) / 'policy.yaml'
    profiles = dict(BUILTIN_PROFILES)
    default, rules, banned, patterns = DEFAULT_CLASS, [], None, list(BASELINE_COST_KEYS)
    if path.is_file():
        try:
            raw = yaml.safe_load(path.read_text(encoding='utf-8')) or {}
        except yaml.YAMLError:
            raise PolicyError('policy.yaml is not valid YAML', path) from None
        if not isinstance(raw, dict):
            raise PolicyError('policy.yaml must be a mapping', path)
        default = raw.get('default_classification', DEFAULT_CLASS)
        if default not in LEVELS:
            raise PolicyError(f'default_classification must be one of {", ".join(LEVELS)}', path)
        for name, spec in (raw.get('profiles') or {}).items():
            top = spec.get('max') if isinstance(spec, dict) else None
            if top not in LEVELS:
                raise PolicyError(f'profile {name!r} needs max: one of {", ".join(LEVELS)}', path)
            if name in BUILTIN_PROFILES and rank(top) > rank(BUILTIN_PROFILES[name]):
                raise PolicyError(f'profile {name!r} cannot allow more than {BUILTIN_PROFILES[name]}', path)
            profiles[name] = top
        for rule in raw.get('field_rules') or []:
            if not (isinstance(rule, dict) and rule.get('dataset') and rule.get('path') and rule.get('class') in LEVELS):
                raise PolicyError('each field_rules entry needs dataset, path and class', path)
            rules.append(rule)
        if 'cost_key_patterns' in raw:
            patterns = raw['cost_key_patterns']
            if not isinstance(patterns, list):
                raise PolicyError('cost_key_patterns must be a list', path)
        banned = raw.get('banned_literals_file')
    for p in patterns:
        try:
            re.compile(p)
        except (re.error, TypeError):
            raise PolicyError('cost_key_patterns holds an invalid pattern', path) from None
    return Policy(default, profiles, rules, [str(p) for p in patterns], banned, path if path.is_file() else None)


def classification_of(item, policy: Policy) -> str:
    """The item's class; the default when it has none; confidential when what it says is not a known level."""
    value = item.meta.get('classification') if hasattr(item, 'meta') else getattr(item, 'classification', None)
    if value is None:
        value = policy.default
    return value if value in LEVELS else DEFAULT_CLASS


def visible(item, profile: str, policy: Policy) -> bool:
    """The single gate. A legacy redacted flag counts as confidential."""
    level = classification_of(item, policy)
    if getattr(item, 'redacted', False):
        level = 'confidential'
    return rank(level) <= rank(policy.profile_max(profile))


def apply_profile(nodes: dict, datasets: dict, policy: Policy, profile: str) -> dict:
    """Mark everything the profile may not see as redacted. Returns counts only (never ids)."""
    policy.profile_max(profile)
    hidden = {'nodes': 0, 'datasets': 0, 'fields': 0}
    for node in nodes.values():
        if not visible(node, profile, policy):
            node.meta['redacted'] = True
            hidden['nodes'] += 1
    for ds in datasets.values():
        if not visible(ds, profile, policy):
            ds.redacted = True
            hidden['datasets'] += 1
            continue
        for rule in policy.field_rules:
            if fnmatch.fnmatch(ds.id, rule['dataset']) and rank(rule['class']) > rank(policy.profile_max(profile)):
                try:
                    ds.get(rule['path'])
                except KeyError:
                    continue
                if rule['path'] not in ds.redacted_fields:
                    ds.redacted_fields.append(rule['path'])
                    hidden['fields'] += 1
    return hidden


def _keys(value, prefix=''):
    if isinstance(value, dict):
        for k, v in value.items():
            yield f'{prefix}{k}', str(k)
            yield from _keys(v, f'{prefix}{k}.')
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from _keys(v, f'{prefix}{i}.')


def cost_violations(nodes: dict, datasets: dict, policy: Policy) -> list:
    """Errors for any dataset key, node meta key or tag that looks like cost data. Names the key, never a value."""
    patterns = [re.compile(r'(?<![A-Za-z0-9])(?:' + p + r')(?![A-Za-z0-9])', re.I) for p in policy.cost_patterns]
    errors = []
    def scan(pairs, path, where):
        for dotted, key in pairs:
            if any(p.search(key.replace('_', ' ').replace('-', ' ')) for p in patterns):
                errors.append(PolicyError(f'cost data is not allowed in CAD SI: {where} key {dotted!r} matches the cost key list', path))
    for ds in datasets.values():
        scan(_keys(ds.values), ds.path, f'dataset {ds.id}')
    for node in nodes.values():
        scan(_keys({k: v for k, v in node.meta.items() if k in ('meta', 'summary')}), node.path, f'node {node.id}')
        scan(((f'tags.{i}', str(t)) for i, t in enumerate(node.meta.get('tags') or [])), node.path, f'node {node.id}')
    return errors


def banned_literals(policy: Policy) -> list:
    """Strings from banned_literals_file, for output scans only. A configured but unreadable file fails the build."""
    if not policy.banned_file:
        return []
    path = Path(policy.banned_file).expanduser()
    try:
        lines = path.read_text(encoding='utf-8').splitlines()
    except OSError:
        raise PolicyError('banned_literals_file is set but cannot be read', policy.path) from None
    return [s for s in (line.strip() for line in lines) if s and not s.startswith('#')]


def resolve_destination(actor: str, destination: str, profile: str | None = None) -> str:
    """Pick the profile for a publish. A public destination is always the public profile; a private one needs a
    named private profile; Grok never publishes to a public destination."""
    if destination not in ('public', 'private'):
        raise PolicyError('destination must be public or private')
    if destination == 'public':
        if actor == 'grok':
            raise PolicyError('Grok may not publish to a public destination')
        return 'share-coworker'
    if profile not in PRIVATE_PROFILES:
        raise PolicyError('a private destination needs a profile: ' + ' or '.join(PRIVATE_PROFILES))
    return 'connector-grok' if actor == 'grok' else profile


def grok_nodes(ctx_nodes: dict, policy: Policy) -> dict:
    """Nodes the Grok connector may read. A hidden node is simply absent, the same as one that does not exist."""
    return {i: n for i, n in ctx_nodes.items() if visible(n, 'connector-grok', policy)}


def require_model(project_folder, profile: str):
    """The model (3D document) itself must be allowed in this profile before any of its 3D output (STEP, GLB, the CAD part
    of an archive) is written. Same levels and fail-closed rules as docs: see steve_desktop/doc_class.py."""
    state = doc_class.read_state(project_folder)
    level = doc_class.document_class(state)
    if rank(level) > rank(BUILTIN_PROFILES[profile] if profile in BUILTIN_PROFILES else 'public'):
        if doc_class.is_pending(state):
            raise PolicyError('This model has not been given a class yet. Choose public, internal or confidential for it in CAD SI, then try again.')
        raise PolicyError(f'This model is {level}, which the {profile} profile does not allow, so none of its 3D output was written.')
