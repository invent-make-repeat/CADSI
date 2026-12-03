"""External file references (0025): docs/external/<id>.yaml, named roots only, never uploaded.

    id: EXT-fea-s5rh-r12
    kind: fea-result            # fea-result|lighting-result|render|step|glb|pdf|data|other
    root: nas-pod               # a NAME; the owner maps it to a folder in a local file outside every project
    path: fea/S5RH/run12/result.h5      # relative to the root, no .., never absolute
    sha256: <64 hex>            # a file; for a folder, the sha256 of its sorted "relative path, sha256" listing
    size: 1873412096            # bytes (a folder: the sum)
    media_type: application/x-hdf5
    classification: internal    # unclassified = the policy default, so it fails closed like everything else
    recorded_at: 2026-12-02T20:00:00-05:00
    note: short text

Roots map (never in a project or the repo): $STEVE_DOCS_ROOTS_FILE, else ~/.config/steve-docs/roots.json,
    {"nas-pod": "/some/base/folder"}      # the same /{Project Name}/... layout below each base on every machine (D5)
verify() re-hashes the file when its root is mapped and reachable and says ok, changed, missing or unreachable (root not
mapped here). A node that cites a changed file through links.external goes stale (pinning.py). Exports carry the
reference only (id, kind, sha256, size); the root and path stay in the owner's tree, and nothing here copies a file.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path

import yaml

from .errors import DocsError

EXT_ID = re.compile(r'^EXT-[A-Za-z0-9][A-Za-z0-9._-]{0,74}$')
ROOT_NAME = re.compile(r'^[a-z][a-z0-9_-]{0,31}$')
HEX64 = re.compile(r'^[0-9a-f]{64}$')
KINDS = ('fea-result', 'lighting-result', 'render', 'step', 'glb', 'pdf', 'data', 'other')
FIELDS = ('id', 'kind', 'root', 'path', 'sha256', 'size', 'media_type', 'classification', 'recorded_at', 'note')
OK, CHANGED, MISSING, UNREACHABLE = 'ok', 'changed', 'missing', 'unreachable'
MAX_HASH_BYTES = 2 * 1024 ** 3     # past this a folder or file is compared by size only, and the report says so


@dataclass
class External:
    id: str
    path_in_docs: Path
    kind: str
    root: str
    path: str
    sha256: str
    size: int
    media_type: str
    classification: str | None
    recorded_at: str
    note: str

    @property
    def meta(self):                 # policy.classification_of reads item.meta or item.classification
        return {'classification': self.classification} if self.classification is not None else {}

    redacted = False


def _bad_path(value: str) -> bool:
    return (not value or value.startswith(('/', '\\', '~')) or re.match(r'^[A-Za-z]:', value) is not None
            or '..' in Path(value.replace('\\', '/')).parts or '://' in value)


def load_externals(docs_folder) -> dict:
    folder = Path(docs_folder) / 'external'
    out = {}
    if not folder.is_dir():
        return out
    for path in sorted(folder.glob('*.yaml')):
        try:
            raw = yaml.safe_load(path.read_text(encoding='utf-8')) or {}
        except yaml.YAMLError:
            raise DocsError('external reference is not valid YAML', path, 1) from None
        if not isinstance(raw, dict):
            raise DocsError('external reference must be a mapping', path, 1)
        unknown = sorted(set(raw) - set(FIELDS))
        if unknown:
            raise DocsError(f'external reference has unknown field(s): {", ".join(map(str, unknown))} '
                            '(an absolute path or uri is never stored here; use root and path)', path, 1)
        ident = raw.get('id')
        if not isinstance(ident, str) or not EXT_ID.match(ident) or ident != path.stem:
            raise DocsError('external id must be EXT-... and match the file name', path, 1)
        if raw.get('kind') not in KINDS:
            raise DocsError(f'kind must be one of {", ".join(KINDS)}', path, 1)
        root, rel = raw.get('root'), raw.get('path')
        if not isinstance(root, str) or not ROOT_NAME.match(root):
            raise DocsError('root must be a root name such as nas-pod, not a path', path, 1)
        if not isinstance(rel, str) or _bad_path(rel):
            raise DocsError('path must be relative to the named root (no leading /, drive, ~, .. or scheme)', path, 1)
        if not isinstance(raw.get('sha256'), str) or not HEX64.match(raw['sha256']):
            raise DocsError('sha256 must be 64 lowercase hex digits', path, 1)
        size = raw.get('size')
        if type(size) is not int or size < 0:
            raise DocsError('size must be a whole number of bytes', path, 1)
        cls = raw.get('classification')
        if cls is not None and not isinstance(cls, str):
            raise DocsError('classification must be a string', path, 1)
        out[ident] = External(ident, path, raw['kind'], root, rel, raw['sha256'], size, str(raw.get('media_type') or ''),
                              cls, str(raw.get('recorded_at') or ''), str(raw.get('note') or ''))
    return out


def roots_map() -> dict:
    path = Path(os.environ.get('STEVE_DOCS_ROOTS_FILE') or '~/.config/steve-docs/roots.json').expanduser()
    try:
        raw = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return {k: Path(v).expanduser() for k, v in raw.items()
            if isinstance(k, str) and ROOT_NAME.match(k) and isinstance(v, str) and Path(v).expanduser().is_absolute()}


def _file_sha(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as fh:
        for block in iter(lambda: fh.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def measure(target: Path):
    """(sha256, size) of a file, or of a folder's sorted listing. No symlinks are followed."""
    if target.is_file():
        return _file_sha(target), target.stat().st_size
    lines, total = [], 0
    for item in sorted(p for p in target.rglob('*') if p.is_file() and not p.is_symlink()):
        rel = item.relative_to(target).as_posix()
        lines.append(f'{rel}\t{_file_sha(item)}\n')
        total += item.stat().st_size
    return hashlib.sha256(''.join(lines).encode('utf-8')).hexdigest(), total


def resolve(ext: External, roots: dict):
    base = roots.get(ext.root)
    if base is None:
        return None
    target = (base / ext.path)
    try:
        real = target.resolve()
        if base.resolve() not in real.parents and real != base.resolve():
            return Ellipsis          # escapes the root (a symlink): refused, reported as unreachable
    except OSError:
        return None
    return target


def verify(ext: External, roots: dict | None = None) -> dict:
    """{id, status, detail}. Never raises for a missing file; never prints a path."""
    roots = roots_map() if roots is None else roots
    target = resolve(ext, roots)
    if target is None or target is Ellipsis:
        return {'id': ext.id, 'status': UNREACHABLE, 'detail': 'root is not mapped on this machine' if target is None else 'path leaves its root'}
    if not target.exists():
        return {'id': ext.id, 'status': MISSING, 'detail': 'file not found under its root'}
    try:
        sha, size = measure(target)
    except OSError:
        return {'id': ext.id, 'status': UNREACHABLE, 'detail': 'could not be read'}
    if size != ext.size or sha != ext.sha256:
        return {'id': ext.id, 'status': CHANGED, 'detail': 'file differs from the recorded sha256 or size'}
    return {'id': ext.id, 'status': OK, 'detail': 'matches the recorded sha256'}


def node_external_ids(node) -> list:
    return [t for t in (node.meta.get('links') or {}).get('external', []) if isinstance(t, str)]


def reference(ext: External) -> dict:
    """What an export carries: the reference only, never the root or path."""
    return {'id': ext.id, 'kind': ext.kind, 'sha256': ext.sha256, 'size': ext.size, 'path_allowed': False}


def reference_yaml(ext: External) -> bytes:
    body = {'id': ext.id, 'kind': ext.kind, 'sha256': ext.sha256, 'size': ext.size, 'media_type': ext.media_type,
            'classification': ext.classification}
    return ('# Reference only: the file itself is never exported.\n' + yaml.safe_dump(body, sort_keys=False)).encode('utf-8')
