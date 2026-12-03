"""Datasets: numbers and case data live in YAML or JSON, referenced by ID.

    docs/data/<id>.yaml | <id>.json
        id: plate-specs              # must match the file name
        redacted: false              # true: nothing from this dataset may be rendered
        redacted_fields: [a.b]       # or only these dotted paths
        units: {thickness: mm}       # optional, per dotted path
        values: {...}                # the data

Redaction is enforced in three places: the resolver refuses redacted refs, embeds
refuse redacted datasets, and the build scans every output file for redacted values.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from .errors import DocsError

DATASET_ID = re.compile(r'^[a-z][a-z0-9-]{0,63}$')


@dataclass
class Dataset:
    id: str
    path: Path
    values: dict
    redacted: bool = False
    redacted_fields: list = field(default_factory=list)
    units: dict = field(default_factory=dict)
    classification: str | None = None   # public | internal | confidential; unset = the policy default

    def get(self, dotted: str):
        node = self.values
        for part in dotted.split('.'):
            if isinstance(node, dict) and part in node:
                node = node[part]
            elif isinstance(node, list) and part.isdigit() and int(part) < len(node):
                node = node[int(part)]
            else:
                raise KeyError(dotted)
        return node

    def is_redacted(self, dotted: str) -> bool:
        if self.redacted:
            return True
        return any(dotted == f or dotted.startswith(f + '.') or f.startswith(dotted + '.') for f in self.redacted_fields)

    def redacted_values(self):
        """Leaf values that must never appear in rendered output."""
        out = []
        if self.redacted:
            _leaves(self.values, out)
        else:
            for dotted in self.redacted_fields:
                try:
                    _leaves(self.get(dotted), out)
                except KeyError:
                    pass
        return out

    def paths(self):
        out = []
        _paths(self.values, '', out)
        return out


def _leaves(node, out):
    if isinstance(node, dict):
        for v in node.values():
            _leaves(v, out)
    elif isinstance(node, list):
        for v in node:
            _leaves(v, out)
    elif node is not None and not isinstance(node, bool):
        out.append(node)


def _paths(node, prefix, out):
    if isinstance(node, dict):
        for k, v in node.items():
            _paths(v, f'{prefix}.{k}' if prefix else str(k), out)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            _paths(v, f'{prefix}.{i}' if prefix else str(i), out)
    else:
        out.append(prefix)


def load_datasets(folder: Path) -> dict[str, Dataset]:
    sets: dict[str, Dataset] = {}
    if not folder.is_dir():
        return sets
    for path in sorted(folder.iterdir()):
        if path.suffix not in ('.yaml', '.yml', '.json') or path.name.startswith('.'):
            continue
        try:
            raw = json.loads(path.read_text(encoding='utf-8')) if path.suffix == '.json' else yaml.safe_load(path.read_text(encoding='utf-8'))
        except (yaml.YAMLError, json.JSONDecodeError) as exc:
            raise DocsError(f'cannot parse dataset: {exc}', path) from None
        if not isinstance(raw, dict):
            raise DocsError('dataset must be a mapping with id and values', path)
        ident = raw.get('id')
        if not isinstance(ident, str) or not DATASET_ID.match(ident):
            raise DocsError('dataset id must be lowercase letters, digits and hyphens', path)
        if ident != path.stem:
            raise DocsError(f'dataset id {ident!r} does not match the file name', path)
        if ident in sets:
            raise DocsError(f'duplicate dataset id {ident!r}', path)
        if not isinstance(raw.get('values'), (dict, list)):
            raise DocsError('dataset needs a values mapping or list', path)
        redacted = raw.get('redacted', False)
        fields = raw.get('redacted_fields') or []
        if not isinstance(redacted, bool) or not isinstance(fields, list):
            raise DocsError('redacted must be true/false and redacted_fields a list', path)
        values = raw['values'] if isinstance(raw['values'], dict) else {str(i): v for i, v in enumerate(raw['values'])}
        ds = Dataset(ident, path, values, redacted, [str(f) for f in fields], raw.get('units') or {}, raw.get('classification'))
        for f in ds.redacted_fields:
            try:
                ds.get(f)
            except KeyError:
                raise DocsError(f'redacted_fields names {f!r}, which is not in values', path) from None
        sets[ident] = ds
    return sets
