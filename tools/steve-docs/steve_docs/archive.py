"""Export and import: CADSI's own project archive, plus a docs/ folder with its own manifest.

The CAD part is written by CADSI's unmodified steve_desktop.cad_archive.create_archive
(format steve.project, manifest steve-project.json). The docs tree is appended as
docs/... entries with docs/docs-manifest.json. CADSI's read_archive only reads the
files its manifest lists, so it ignores docs/; a docs-aware import restores both.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

from .errors import DocsError
from .policy import require_model as policy_require_model
from .policy import PolicyError, SAFE_DEFAULT_PROFILE, apply_profile, banned_literals, cost_violations, load_policy, visible
from .project import Facts, Project

DOCS_FORMAT = 'steve.docs'
DOCS_VERSION = 1
DOCS_PREFIX = 'docs/'
DOCS_MANIFEST = 'docs/docs-manifest.json'
sha = lambda data: hashlib.sha256(data).hexdigest()


def _scrub(ds):
    """A copy of a dataset with its redacted fields removed (for --exclude-redacted)."""
    import copy
    import yaml
    raw = yaml.safe_load(ds.path.read_text(encoding='utf-8')) if ds.path.suffix != '.json' else json.loads(ds.path.read_text(encoding='utf-8'))
    values = copy.deepcopy(raw['values'])
    for dotted in ds.redacted_fields:
        node, parts = values, dotted.split('.')
        for part in parts[:-1]:
            node = node[int(part)] if isinstance(node, list) else node[part]
        if isinstance(node, list):
            node.pop(int(parts[-1]))
        else:
            node.pop(parts[-1], None)
    raw['values'] = values
    raw.pop('redacted_fields', None)
    raw['units'] = {k: v for k, v in (raw.get('units') or {}).items()
                    if not any(k == f or k.startswith(f + '.') for f in ds.redacted_fields)}
    header = '# Exported without its redacted fields.\n'
    if ds.path.suffix == '.json':
        return (json.dumps(raw, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
    return (header + yaml.safe_dump(raw, sort_keys=False, allow_unicode=True)).encode('utf-8')


def _docs_files(docs: Path, exclude_redacted: bool, profile: str = SAFE_DEFAULT_PROFILE):
    """Docs files an export under `profile` may carry. Hidden nodes and datasets are dropped; cost keys and banned
    literals stop the export. Nodes that fail to parse are left out (fail closed)."""
    from .data import load_datasets
    from .nodes import load_node
    files, skipped, scrubbed = {}, [], []
    drop, replace = set(), {}
    policy = load_policy(docs)
    policy.profile_max(profile)
    nodes, datasets = {}, load_datasets(docs / 'data')
    for path in sorted((docs / 'nodes').glob('*.md')):
        try:
            nodes[path.stem] = load_node(path)
        except DocsError:
            if profile != 'box-only':      # the owner's own backup keeps what it cannot read
                drop.add('nodes/' + path.name)
    errors = cost_violations(nodes, datasets, policy)
    if errors:
        raise errors[0]
    for node in nodes.values():
        if not visible(node, profile, policy) or (exclude_redacted and node.redacted):
            drop.add('nodes/' + node.path.name)
    for ident, ds in datasets.items():
        if not visible(ds, profile, policy) or (exclude_redacted and ds.redacted):
            drop.add('data/' + ds.path.name)
        elif exclude_redacted and ds.redacted_fields:
            replace['data/' + ds.path.name] = _scrub(ds)
    try:
        from .external import load_externals
        for ident, item in load_externals(docs).items():
            if not visible(item, profile, policy):
                drop.add('external/' + item.path_in_docs.name)
    except DocsError:
        if profile != 'box-only':
            drop.update('external/' + p.name for p in (docs / 'external').glob('*.yaml'))
    kept = {i: d for i, d in datasets.items() if 'data/' + d.path.name not in drop}
    before = {i: len(d.redacted_fields) for i, d in kept.items()}
    apply_profile({}, kept, policy, profile)
    for ident, ds in kept.items():
        if len(ds.redacted_fields) > before[ident]:    # a policy field rule hides fields under this profile
            replace['data/' + ds.path.name] = _scrub(ds)
    for path in sorted(docs.rglob('*')):
        if not path.is_file() or path.is_symlink():
            continue
        rel = path.relative_to(docs).as_posix()
        if any(part.startswith('.') or part == '__pycache__' for part in PurePosixPath(rel).parts):
            continue
        if rel in drop:
            skipped.append(rel)
            continue
        if rel in replace:
            scrubbed.append(rel)
            files[rel] = replace[rel]
            continue
        files[rel] = path.read_bytes()
    banned = [s.encode('utf-8') for s in banned_literals(policy)]
    for rel, data in files.items():
        if any(s in data for s in banned):
            raise PolicyError(f'gate: banned content found in {rel}')
    return files, skipped, scrubbed


def export_archive(project_folder, out_path, *, exclude_redacted=False, server=None, profile=SAFE_DEFAULT_PROFILE) -> dict:
    """Write a CADSI project archive with docs/ appended. Returns a short summary."""
    from steve_desktop.cad_archive import MANIFEST, create_archive, safe_path
    project = Project(project_folder)
    policy_require_model(project.folder, profile)
    revision = project.revision()
    document = {**revision.document, 'links': revision.document.get('links', {})}
    owned = server is None
    temp = None
    if owned:
        from steve_desktop.cad_server import LocalCadServer
        temp = tempfile.TemporaryDirectory(prefix='steve-docs-export-')
        server = LocalCadServer(Path(temp.name) / 'steve')
    try:
        raw = create_archive(server, document)
    finally:
        if owned:
            server.close()
            temp.cleanup()
    files, skipped, scrubbed = _docs_files(project.docs_folder, exclude_redacted, profile)
    facts = Facts(revision)
    manifest = {
        'format': DOCS_FORMAT, 'version': DOCS_VERSION,
        'project': {'name': project.state.get('name'), 'revision': revision.id,
                    'geometry_hash': facts.values['rev.geometry_hash'].value},
        'excluded_redacted': bool(exclude_redacted), 'excluded': skipped if profile == 'box-only' else [],
        'excluded_count': len(skipped), 'profile': profile, 'scrubbed': scrubbed,
        'files': [{'path': DOCS_PREFIX + rel, 'sha256': sha(data), 'size': len(data)} for rel, data in sorted(files.items())],
    }
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw)) as src, zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as dst:
        names = src.namelist()
        clash = [n for n in names if n.startswith(DOCS_PREFIX)]
        if clash:
            raise DocsError(f'the CAD SI archive already has {clash[0]}; a source file under docs/ would collide')
        for name in names:
            dst.writestr(src.getinfo(name), src.read(name))
        for rel, data in sorted(files.items()):
            dst.writestr(safe_path(DOCS_PREFIX + rel), data)
        dst.writestr(DOCS_MANIFEST, json.dumps(manifest, indent=2, ensure_ascii=False, sort_keys=True))
    data = out.getvalue()
    out_path = Path(out_path)
    tmp = out_path.with_name('.' + out_path.name + '.tmp')
    tmp.write_bytes(data)
    os.replace(tmp, out_path)
    return {'archive': str(out_path), 'bytes': len(data), 'steve_manifest': MANIFEST,
            'docs_files': len(files), 'excluded': skipped, 'scrubbed': scrubbed, 'revision': revision.id}


def read_docs(raw: bytes) -> tuple[dict, dict]:
    """Verify and return (manifest, {relative path: bytes}) for the docs/ part of an archive."""
    from steve_desktop.cad_archive import safe_path
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names = set(z.namelist())
        if DOCS_MANIFEST not in names:
            return None, {}
        manifest = json.loads(z.read(DOCS_MANIFEST))
        if manifest.get('format') != DOCS_FORMAT or manifest.get('version') != DOCS_VERSION:
            raise DocsError('unsupported docs manifest format or version')
        listed = set()
        files = {}
        for entry in manifest.get('files', []):
            path = safe_path(entry['path'])
            if not path.startswith(DOCS_PREFIX) or path == DOCS_MANIFEST:
                raise DocsError(f'docs manifest lists a path outside docs/: {path}')
            data = z.read(path)
            if sha(data) != entry['sha256'] or len(data) != entry['size']:
                raise DocsError(f'docs checksum failed: {path}')
            listed.add(path)
            files[path[len(DOCS_PREFIX):]] = data
        extra = sorted(n for n in names if n.startswith(DOCS_PREFIX) and n != DOCS_MANIFEST and n not in listed)
        if extra:
            raise DocsError(f'docs/ has files the docs manifest does not list: {", ".join(extra[:5])}')
    return manifest, files


def import_archive(raw: bytes, server, docs_dest=None) -> dict:
    """Docs-aware import: CADSI's unmodified restore_archive for CAD, then the docs tree.

    By default the docs land beside the restored document's own project folder,
    <steve data>/documents/<document id>/docs, which is where project.steve lives
    once CADSI builds it.
    """
    from steve_desktop.cad_archive import restore_archive
    manifest, files = read_docs(raw)  # verify docs before touching CADSI's catalog
    result = restore_archive(server, raw)
    root_id = (result.get('root') or {}).get('id')
    if docs_dest is None:
        if not root_id:
            raise DocsError('CAD SI did not report the restored document id; pass a docs destination')
        docs_dest = Path(server.folder) / 'documents' / root_id / 'docs'
    dest = Path(docs_dest)
    written = []
    if manifest is not None:
        dest.mkdir(parents=True, exist_ok=True)
        root = dest.resolve()
        for rel, data in sorted(files.items()):
            target = (dest / rel).resolve()
            if not target.is_relative_to(root):
                raise DocsError(f'docs path leaves the destination: {rel}')
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_name('.' + target.name + '.tmp')
            tmp.write_bytes(data)
            os.replace(tmp, target)
            written.append(rel)
    return {'steve': {k: result[k] for k in ('message', 'assets', 'materials') if k in result},
            'root': result.get('root'), 'docs_manifest': manifest, 'docs_written': written, 'docs_folder': str(dest)}
