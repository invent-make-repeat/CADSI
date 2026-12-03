"""export-tree (0024): a stable folder tree plus manifest for one profile, and --check against the last one.

    OUT/manifest.json          format steve.docs.tree v1 (spec section 7)
    OUT/nodes/<id>.md          visible nodes; front-matter links and data that name hidden items are dropped
    OUT/data/<id>.yaml|json    visible datasets; fields hidden by the profile are removed
    OUT/.index.json            the 0021 index for this profile
    OUT/params.json            the model's params.py numbers, when the model's class allows the profile
    OUT/model/model.glb|step   copies of the revision's own outputs, same rule (no kernel run here)

Deterministic (sorted, file names are ids), idempotent and atomic (staging folder, then rename). D6: nothing writes this
on save; it is an explicit action (this command, the docs_export_tree tool, or a share publish). Excluded items are
counts only. docs/checks.py and docs/policy.yaml are not copied: they are code and local settings, and carry no class.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path

import yaml

from .archive import _scrub
from .build import analyse, load, redaction_needles, scan_for_redacted
from .errors import DocsError
from .index import dumps as index_dumps
from .nodes import split_front_matter
from .params import document_params
from .policy import PolicyError, SAFE_DEFAULT_PROFILE, banned_literals, classification_of, require_model
from steve_desktop.doc_class import rank

FORMAT = 'steve.docs.tree'
MANIFEST = 'manifest.json'
VOLATILE = ('generated_at',)
sha = lambda data: hashlib.sha256(data).hexdigest()


def fork_head():
    try:
        out = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=Path(__file__).resolve().parent, capture_output=True,
                             text=True, timeout=5)
        return out.stdout.strip() or None if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def now_detroit():
    from .project import DETROIT
    return datetime.now(DETROIT).replace(microsecond=0).isoformat()


def node_source(node, keep_nodes, keep_data) -> bytes:
    """The node file as written, unless its front matter names hidden nodes or datasets; then only those are dropped."""
    raw = node.path.read_bytes()
    meta, _, body = split_front_matter(node.path.read_text(encoding='utf-8'), node.path)
    from .index import NOT_NODES
    links = meta.get('links') or {}
    pruned = {k: [t for t in v if k in NOT_NODES or t in keep_nodes] for k, v in links.items()}
    data = [d for d in meta.get('data') or [] if d in keep_data]
    if pruned == links and data == list(meta.get('data') or []):
        return raw
    if links:
        meta['links'] = pruned
    if 'data' in meta:
        meta['data'] = data
    front = yaml.safe_dump(meta, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000)
    return ('---\n' + front + '---\n' + body).encode('utf-8')


def plan(project_folder, profile=SAFE_DEFAULT_PROFILE, generated_at=None):
    """(manifest, files) without writing anything. files maps tree paths to bytes."""
    ctx = load(project_folder, profile=profile)
    report = analyse(ctx)
    top = rank(ctx.policy.profile_max(profile))
    files, excluded = {}, {'class': 0, 'redacted': 0}
    def why(item):
        return 'class' if rank(classification_of(item, ctx.policy)) > top else 'redacted'
    keep_nodes = {i for i, n in ctx.nodes.items() if not n.redacted}
    keep_data = {i for i, d in ctx.datasets.items() if not d.redacted}
    nodes = []
    for nid in sorted(ctx.nodes):
        node = ctx.nodes[nid]
        if node.redacted:
            excluded[why(node)] += 1
            continue
        rel = f'nodes/{nid}.md'
        files[rel] = node_source(node, keep_nodes, keep_data)
        entry = report['index']['nodes'][nid]
        pin = report['pins'][nid]
        nodes.append({'id': nid, 'type': node.type, 'path': rel, 'sha256': sha(files[rel]), 'class': entry['class'],
                      'parent': node.parent, 'pin': {'revision': pin['pinned_revision'], 'status': pin['status']},
                      'meta': entry['meta'], 'links': entry['links'], 'backlinks': entry['backlinks']})
    data = []
    for did in sorted(ctx.datasets):
        ds = ctx.datasets[did]
        if ds.redacted:
            excluded[why(ds)] += 1
            continue
        rel = f'data/{ds.path.name}'
        files[rel] = _scrub(ds) if ds.redacted_fields else ds.path.read_bytes()
        data.append({'id': did, 'path': rel, 'sha256': sha(files[rel])})
    from .external import reference_yaml
    for eid in sorted(ctx.ext_visible):
        files[f'external/{eid}.yaml'] = reference_yaml(ctx.externals[eid])   # a reference only: no root, no path, no file
    excluded['class'] += len(ctx.externals) - len(ctx.ext_visible)
    files['.index.json'] = index_dumps(report['index']).encode('utf-8')
    params, model = None, []
    try:
        require_model(ctx.project.folder, profile)
        allowed = True
    except PolicyError:
        allowed = False
        excluded['class'] += 1
    if allowed:
        _, values = document_params(ctx.facts.revision.document)
        files['params.json'] = (json.dumps({k: {x: v[x] for x in ('value', 'unit', 'description')} for k, v in sorted(values.items())},
                                           indent=2, sort_keys=True) + '\n').encode('utf-8')
        params = {'path': 'params.json', 'sha256': sha(files['params.json'])}
        rev = ctx.project.folder / 'revisions' / ctx.facts.revision.id
        for kind, name in (('glb', 'preview.glb'), ('step', 'model.step')):
            if (rev / name).is_file():
                rel = f'model/model.{kind}'
                files[rel] = (rev / name).read_bytes()
                model.append({'kind': kind, 'path': rel, 'sha256': sha(files[rel])})
    manifest = {
        'format': FORMAT, 'version': 1, 'generated_at': generated_at or now_detroit(), 'profile': profile,
        'source': {'document_id': ctx.project.folder.name, 'revision': ctx.facts.revision.id, 'steve_fork_head': fork_head()},
        'nodes': nodes, 'data': data, 'params': params, 'bom': None, 'model': model,
        'external': report.get('external_refs', []),
        'excluded': {'count': sum(excluded.values()), 'by_reason': {k: v for k, v in excluded.items() if v}},
        'errors': [],
    }
    needles = redaction_needles(ctx) + banned_literals(ctx.policy)
    return manifest, files, needles


def _leaks(files, needles):
    with tempfile.TemporaryDirectory(prefix='steve-tree-scan-') as tmp:
        for rel, data in files.items():
            if rel.startswith('model/'):
                continue
            path = Path(tmp) / rel.replace('/', '__')
            path.write_bytes(data)
        return scan_for_redacted(Path(tmp), needles)


def diff(old: dict | None, new: dict) -> dict:
    """What changed since the last manifest, by id or path. Times and the fork head are ignored."""
    if not old:
        return {'same': False, 'first_export': True, 'added': sorted(n['id'] for n in new['nodes']), 'removed': [], 'changed': []}
    def keyed(m):
        out = {f'node:{n["id"]}': (n['sha256'], n['pin']['status']) for n in m.get('nodes', [])}
        out.update({f'data:{d["id"]}': d['sha256'] for d in m.get('data', [])})
        out.update({f'model:{x["kind"]}': x['sha256'] for x in m.get('model', [])})
        out.update({f'external:{x["id"]}': x.get('sha256') for x in m.get('external', [])})
        if m.get('params'):
            out['params'] = m['params']['sha256']
        out['source.revision'] = (m.get('source') or {}).get('revision')
        out['excluded'] = json.dumps(m.get('excluded'), sort_keys=True)
        return out
    a, b = keyed(old), keyed(new)
    added = sorted(k for k in b if k not in a)
    removed = sorted(k for k in a if k not in b)
    changed = sorted(k for k in a if k in b and a[k] != b[k])
    return {'same': not (added or removed or changed), 'added': added, 'removed': removed, 'changed': changed}


def read_manifest(out) -> dict | None:
    path = Path(out) / MANIFEST
    if not path.is_file():
        return None
    try:
        old = json.loads(path.read_text(encoding='utf-8'))
    except ValueError:
        raise DocsError('the existing manifest.json is not valid JSON', path) from None
    if old.get('format') != FORMAT:
        raise DocsError('the existing manifest.json is not a steve.docs.tree manifest', path)
    return old


def export_tree(project_folder, out, profile=SAFE_DEFAULT_PROFILE, *, check=False) -> dict:
    out = Path(out)
    manifest, files, needles = plan(project_folder, profile)
    if check:
        return {'check': diff(read_manifest(out) if out.exists() else None, manifest), 'manifest': manifest}
    if out.exists() and read_manifest(out) is None:
        raise DocsError('refusing to replace a folder that is not an earlier export tree (no manifest.json)', out)
    leaks = _leaks(files, needles)
    if leaks:
        raise DocsError(f'gate: hidden content found in {len(leaks)} export file(s); nothing was written', out)
    previous = read_manifest(out) if out.exists() else None
    if previous is not None and diff(previous, manifest)['same']:
        return {'written': False, 'unchanged': True, 'manifest': previous}
    out.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix='.steve-tree-', dir=out.parent))
    try:
        for rel, data in sorted(files.items()):
            path = staging / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        (staging / MANIFEST).write_text(json.dumps(manifest, indent=2, sort_keys=True, ensure_ascii=False) + '\n', encoding='utf-8')
        if out.exists():
            old = out.with_name(out.name + '.old-tree')
            if old.exists():
                shutil.rmtree(old)
            os.replace(out, old)
            os.replace(staging, out)
            shutil.rmtree(old)
        else:
            os.replace(staging, out)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return {'written': True, 'manifest': manifest}
