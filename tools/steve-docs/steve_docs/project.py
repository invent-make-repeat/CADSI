"""Read-only access to a CADSI project folder and the facts docs can reference.

Format (from steve_desktop/cad_service.py, read, never written here):
    <project>/project.steve                      {"schema": 1, "name", "revisions": [...], "cursor"}
    <project>/revisions/<12 hex>/document.json   {"name", "kind", "code", "files"}
    <project>/revisions/<12 hex>/geometry.json   CADSI kernel inspection metadata
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from .errors import DocsError

DETROIT = ZoneInfo('America/Detroit')
REVISION_RE = re.compile(r'^[0-9a-f]{12}$')
# doc:<document_id>@<revision>/<anchor>: an anchor in another document, pinned at the revision the author linked.
DOC_REF = re.compile(r'^doc:([A-Za-z0-9][A-Za-z0-9._-]{0,79})@([0-9a-f]{12})/(design|body:[A-Za-z0-9_.-]+|feature:[A-Za-z0-9_.-]+)$')

# Positional argument names for CADSI Model calls, so {{plate.length}} reads well.
ARG_NAMES = {
    'box': ['length', 'width', 'height'],
    'cylinder': ['radius', 'height'],
    'fillet': ['edges', 'radius'],
    'chamfer': ['edges', 'distance'],
    'extrude': ['sketch', 'distance'],
}


@dataclass
class Fact:
    value: object
    unit: str | None = None
    source: str = ''


@dataclass
class Revision:
    id: str
    parent: str | None
    message: str
    time: str
    document: dict
    geometry: dict
    features: list = field(default_factory=list)  # parsed source features


def _round(value, places=6):
    if isinstance(value, float):
        out = round(value, places)
        return 0.0 if out == 0 else out
    if isinstance(value, (list, tuple)):
        return [_round(v, places) for v in value]
    if isinstance(value, dict):
        return {k: _round(v, places) for k, v in value.items()}
    return value


def canonical_hash(payload) -> str:
    raw = json.dumps(_round(payload), sort_keys=True, separators=(',', ':'), ensure_ascii=False)
    return 'g' + hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


def _strip_timing(features):
    return [{k: v for k, v in f.items() if k != 'ms'} for f in features or []]


def token_re(name: str):
    return re.compile(r'(?<![\w-])' + re.escape(name) + r'[.(]')


class Project:
    """A CADSI project folder. Reads only; the docs live in <project>/docs/."""

    def __init__(self, folder):
        self.folder = Path(folder).resolve()
        self.path = self.folder / 'project.steve'
        if not self.path.is_file():
            raise DocsError('not a CAD SI project (no project.steve)', self.folder)
        self.state = json.loads(self.path.read_text(encoding='utf-8'))
        if self.state.get('schema') != 1:
            raise DocsError('unsupported project.steve schema', self.path)

    @property
    def docs_folder(self) -> Path:
        return self.folder / 'docs'

    def revision_ids(self):
        return [r['id'] for r in self.state.get('revisions', [])]

    def current_id(self):
        cursor = self.state.get('cursor', -1)
        if cursor < 0:
            raise DocsError('project has no revisions yet; build the model first', self.path)
        return self.state['revisions'][cursor]['id']

    def revision(self, identifier=None) -> Revision:
        identifier = identifier or self.current_id()
        if not REVISION_RE.match(identifier or ''):
            raise DocsError(f'invalid revision id {identifier!r}', self.path)
        entry = next((r for r in self.state['revisions'] if r['id'] == identifier), None)
        if entry is None:
            raise DocsError(f'revision {identifier} is not in project.steve', self.path)
        folder = self.folder / 'revisions' / identifier
        try:
            document = json.loads((folder / 'document.json').read_text(encoding='utf-8'))
            geometry = json.loads((folder / 'geometry.json').read_text(encoding='utf-8'))
        except FileNotFoundError as exc:
            raise DocsError(f'revision {identifier} is missing {Path(exc.filename).name}', folder) from None
        return Revision(identifier, entry.get('parent'), entry.get('message', ''), entry.get('time', ''),
                        document, geometry, parse_features(document))


def parse_doc_ref(ref: str):
    """(document_id, revision, anchor) for a well-formed doc: reference, else None."""
    m = DOC_REF.match(ref) if isinstance(ref, str) else None
    return m.groups() if m else None


def foreign_project(project: 'Project', document_id: str, path=None) -> 'Project':
    """Another document, found beside this one (CADSI keeps every document in a sibling folder named by its id).
    Read only. No library index: a missing folder is a hard error, never a silent skip."""
    folder = (project.folder.parent / document_id).resolve()
    if folder.parent != project.folder.parent or folder == project.folder:
        raise DocsError(f'doc: reference names {document_id!r}, which is not another document beside this one', path, 1)
    if not (folder / 'project.steve').is_file():
        raise DocsError(f'doc: reference names document {document_id!r}, which is not found beside this project', path, 1)
    return Project(folder)


def parse_features(document) -> list:
    """Feature calls and literal arguments, via CADSI's own source parser when available."""
    try:
        from upstream_parse import parse  # CADSI vendor module; read-only use
    except ImportError:  # pragma: no cover - the box venv has CADSI's vendor path
        return []
    try:
        return parse(document.get('code', '')).get('features', [])
    except Exception:
        return []


class Facts:
    """Everything a {{ref}} can name for one revision, plus scoped geometry hashes."""

    def __init__(self, revision: Revision):
        self.revision = revision
        self.values: dict[str, Fact] = {}
        self.feature_ids = [f['id'] for f in revision.geometry.get('features', [])]
        self.body_ids = sorted((revision.geometry.get('upstream') or {}).get('bodies', {}))
        self._build()

    def add(self, key, value, unit=None, source=''):
        self.values[key] = Fact(value, unit, source)

    def _build(self):
        g = self.revision.geometry
        rev = self.revision
        self.add('rev.id', rev.id, source='project.steve')
        self.add('rev.message', rev.message, source='project.steve')
        self.add('rev.time', detroit(rev.time), source='project.steve')
        self.add('rev.geometry_hash', self.scope_hash('design'), source='geometry.json')
        self.add('design.name', rev.document.get('name', ''), source='document.json')
        self.add('geom.volume', g.get('volume'), 'mm³', 'geometry.json')
        self.add('geom.area', g.get('area'), 'mm²', 'geometry.json')
        self.add('geom.solids', g.get('solids'), None, 'geometry.json')
        for axis, value in zip('xyz', g.get('size') or []):
            self.add(f'geom.size.{axis}', value, 'mm', 'geometry.json')
        for feature in rev.features:
            fid = feature.get('id')
            if not fid:
                continue
            names = ARG_NAMES.get(feature.get('kind'), [])
            for index, arg in enumerate(feature.get('args', [])):
                name = names[index] if index < len(names) else f'arg{index}'
                self.add(f'{fid}.{name}', arg.get('value'), _unit(name), 'document.json source')
            for name, arg in (feature.get('kwargs') or {}).items():
                self.add(f'{fid}.{name}', arg.get('value'), _unit(name), 'document.json source')
                if name == 'points' and isinstance(arg.get('value'), list):
                    self.add(f'{fid}.count', len(arg['value']), None, 'document.json source')
            self.add(f'{fid}.kind', feature.get('kind'), None, 'document.json source')
        for feature in g.get('features', []):
            fid = feature['id']
            self.add(f'{fid}.status', feature.get('status'), None, 'geometry.json')
            self._measure(fid)

    def _measure(self, fid):
        g = self.revision.geometry
        wall = re.compile(r'(?<![\w-])' + re.escape(fid) + r'\.wall\((\d+)\)')
        radii, walls = set(), set()
        for edge in g.get('edges', []):
            ref = edge.get('reference') or ''
            m = wall.search(ref)
            if m and edge.get('type') == 'CIRCLE':
                radii.add(round(edge['radius'], 6))
                walls.add(m.group(1))
        if walls:
            self.add(f'{fid}.measured.count', len(walls), None, 'geometry.json edges')
            if len(radii) == 1:
                self.add(f'{fid}.measured.diameter', 2 * radii.pop(), 'mm', 'geometry.json edges')
        face = re.compile(r'^' + re.escape(fid) + r'\.face\(')
        cyl = [f for f in g.get('faces', []) if face.match(f.get('reference') or '')]
        if cyl:
            self.add(f'{fid}.measured.faces', len(cyl), None, 'geometry.json faces')
            radii = {round(e['radius'], 6) for e in g.get('edges', [])
                     if e.get('type') == 'CIRCLE' and (fid + '.face(') in (e.get('reference') or '')}
            if len(radii) == 1:
                self.add(f'{fid}.measured.radius', radii.pop(), 'mm', 'geometry.json edges')

    def scope_hash(self, anchor: str) -> str:
        """Hash of the geometry an anchor covers. Timing fields are ignored."""
        g = self.revision.geometry
        if anchor in ('design', 'body:*') or (anchor.startswith('body:') and len(self.body_ids) <= 1):
            payload = {k: g.get(k) for k in ('volume', 'area', 'solids', 'bounds', 'size', 'faces', 'edges')}
            payload['features'] = _strip_timing(g.get('features'))
            return canonical_hash(payload)
        kind, _, name = anchor.partition(':')
        if kind == 'body':
            body = (g.get('upstream') or {}).get('bodies', {}).get(name)
            feats = [f for f in _strip_timing(g.get('features')) if f.get('body') == name]
            return canonical_hash({'body': body, 'features': feats})
        if kind != 'feature':
            raise DocsError(f'unknown anchor kind in {anchor!r}; use design, body:<id> or feature:<id>')
        match = token_re(name)
        faces = [f for f in g.get('faces', []) if match.search(f.get('reference') or '')]
        edges = [e for e in g.get('edges', []) if match.search(e.get('reference') or '')]
        record = [f for f in _strip_timing(g.get('features')) if f.get('id') == name]
        source = [copy.deepcopy(f) for f in self.revision.features if f.get('id') == name]
        for item in source:
            for key in ('span', 'call_span', 'line'):
                item.pop(key, None)
            for arg in item.get('args', []):
                arg.pop('span', None)
            for arg in (item.get('kwargs') or {}).values():
                arg.pop('span', None)
        return canonical_hash({'faces': faces, 'edges': edges, 'feature': record, 'source': source})

    def anchor_exists(self, anchor: str) -> bool:
        if anchor == 'design':
            return True
        kind, _, name = anchor.partition(':')
        if kind == 'feature':
            return name in self.feature_ids
        if kind == 'body':
            return name in self.body_ids
        return False


def _unit(name):
    return 'mm' if name in ('length', 'width', 'height', 'radius', 'diameter', 'distance', 'depth', 'thickness') else None


def detroit(stamp: str) -> str:
    if not stamp:
        return ''
    try:
        when = datetime.fromisoformat(stamp)
    except ValueError:
        return stamp
    if when.tzinfo is None:
        return stamp
    return when.astimezone(DETROIT).strftime('%Y-%m-%d %H:%M %Z')
