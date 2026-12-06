#!/usr/bin/env python
"""Publish a CADSI project as a read-only share: a static folder for Cloudflare Pages.

    python publish.py PROJECT_FOLDER OUT_FOLDER [--name TITLE] [--snapshot ID]

Output (OUT is replaced):
    OUT/public/index.html, viewer.js, viewer.css   three.js viewer (orbit, pick, measure, sections, parts)
    OUT/public/model.glb, model.step               the current revision's mesh and STEP export
    OUT/public/viewer-data.json                    face/edge facts and the docs node summaries
    OUT/public/docs/*.html                         the steve-docs site (redacted nodes never included)

Reuses steve_docs.build for the pages and the kernel's own STEP export. Nothing here writes to CADSI's data folder.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
REPO = HERE.parents[1]
for extra in (REPO / 'tools' / 'steve-docs', REPO / 'src', REPO / 'vendor'):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

from steve_docs import build as docs  # noqa: E402
from steve_docs import policy  # noqa: E402
from steve_docs.errors import DocsError  # noqa: E402

LEAK_STRINGS_ENV = 'STEVE_SHARE_FORBIDDEN'  # optional extra comma-separated strings that must not appear in the output


def step_export(revision_folder: Path, destination: Path):
    """STEP of the revision, through the kernel's own exporter. Generated on demand
    and not written back into the project (share must not change CAD SI's data folder)."""
    from steve_desktop import cad_kernel
    cad_kernel.export(revision_folder, destination, 'STEP', cache=False)


def face_nodes(topology_faces, nodes):
    """Doc node id per face: a node anchored to the feature that made the face (feature type first), else the body's component."""
    def pick(anchor):
        found = [n for n, s in nodes.items() if anchor in s.get('anchors', [])]
        found.sort(key=lambda n: (nodes[n]['type'] != 'feature', nodes[n]['type'] != 'component', n))
        return found[0] if found else None
    out = []
    for face in topology_faces:
        ref = face.get('ref') or ''
        feature = ref.split('.', 1)[0]
        node = pick(f'feature:{feature}')
        if node is None or nodes[node]['type'] not in ('feature', 'component'):
            body = (face.get('bodies') or [None])[0]
            node = pick(f'body:{body}') or node
        out.append(node)
    return out


PROFILE_LABELS = {'share-coworker': 'Public', 'access-site': 'Internal', 'box-only': 'Owner only', 'connector-grok': 'Internal'}


BACK_LINK = '<a class="back" href="../index.html" title="Back to the 3D model">&larr; Back to model</a>'
BACK_CSS = ('\n/* published only: the way back to the 3D model, like the app\'s docs view */\n'
            'header.top a.back{color:var(--soft);text-decoration:none;padding:3px 8px;border-radius:6px;font-size:11.5px}'
            'header.top a.back:hover{background:var(--hover);color:var(--ink)}html.embed header.top a.back{display:none}\n')


def add_back_to_model(docs_dir):
    """The app's docs view has Back to model; a published docs page is its own page, so give each one a link to the viewer.
    Added here, not in the docs build, so the app's own docs and Open in browser pages (which have no viewer page) are unchanged."""
    docs_dir = Path(docs_dir)
    for page in docs_dir.glob('*.html'):
        text = page.read_text(encoding='utf-8')
        if 'class="back"' not in text and '<header class="top">' in text:
            page.write_text(text.replace('<header class="top">', '<header class="top">' + BACK_LINK, 1), encoding='utf-8')
    style = docs_dir / 'style.css'
    if style.is_file() and 'a.back' not in style.read_text(encoding='utf-8'):
        with style.open('a', encoding='utf-8') as fh:
            fh.write(BACK_CSS)


def viewer_data(topology, nodes, snapshot, title, revision, geometry_hash, profile=None):
    mesh = topology['meshes']['0']
    faces = [{'ref': f.get('ref'), 'type': f['type'], 'area': f['area'], 'radius': f.get('radius'), 'center': f.get('center'),
              'normal': f.get('normal'), 'axis': f.get('axis'), 'bodies': f.get('bodies') or []} for f in mesh['faces']]
    for face, node in zip(faces, face_nodes(mesh['faces'], nodes)):
        face['node'] = node
    edges = [{'type': e['type'], 'length': e['length'], 'points': e['points'], 'faces': e.get('faces', []),
              'radius': e.get('radius'), 'center': e.get('center')} for e in mesh['edges']]
    shown = {n: {k: s.get(k) for k in ('title', 'type', 'parent', 'fields', 'sentence', 'note', 'status', 'anchors')}
             for n, s in nodes.items()}
    return {'snapshot': snapshot, 'title': title, 'revision': revision, 'profile': profile, 'profile_label': PROFILE_LABELS.get(profile, ''), 'geometry_hash': geometry_hash, 'units': topology.get('units', 'mm'),
            'faces': faces, 'edges': edges, 'nodes': shown}


NEEDED = ('preview.glb', 'topology.json')  # viewer files; STEP is made on demand
REBUILD_FAILED = 'The 3D model could not be prepared for sharing. Open the design in CAD SI, let it finish building, then try again.'


def kernel_runner(args):
    from steve_desktop.cad_worker import WORKER
    WORKER.execute(args)


def ensure_outputs(rev_folder: Path, scratch: Path, run=None) -> Path:
    """The folder holding the revision's kernel outputs. A project that came from an archive or was never built here has
    only document.json and geometry.json: then CADSI's own kernel builds the same document into `scratch`, never into
    the project. model.brep and assembly.step are optional; step_export makes them on demand without writing back."""
    if all((rev_folder / name).is_file() for name in NEEDED):
        return rev_folder
    build = scratch / 'rebuild'
    build.mkdir(parents=True)
    try:
        shutil.copyfile(rev_folder / 'document.json', build / 'document.json')
        (run or kernel_runner)(['build', build, build / '.cache'])
    except Exception:
        raise DocsError(REBUILD_FAILED, None) from None
    if not all((build / name).is_file() for name in NEEDED):
        raise DocsError(REBUILD_FAILED, None)
    return build


def publish(project, out, *, name=None, snapshot=None, slug=None, run=None, destination='public', profile=None, actor='user') -> dict:
    """destination is public (default, fail closed: only public-class nodes) or private (needs a private profile).
    Grok may never publish to a public destination (steve_docs.policy.resolve_destination)."""
    profile = policy.resolve_destination(actor, destination, profile)
    project = Path(project).resolve()
    out = Path(out).resolve()
    policy.require_model(project, profile)     # the model's own class, before any 3D output exists
    ctx = docs.load(project, profile=profile)
    revision = ctx.facts.revision.id
    rev_folder = project / 'revisions' / revision
    stamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M')
    snapshot = snapshot or (f'{slug}-{revision}-{stamp}' if slug else f'{revision}-{stamp}')
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', snapshot):
        raise DocsError('snapshot id must be 1-64 letters, digits, dot, dash or underscore', project)
    title = name or project.name
    scratch = Path(tempfile.mkdtemp(prefix='steve-rebuild-'))
    staging = Path(tempfile.mkdtemp(prefix='steve-share-', dir=out.parent if out.parent.is_dir() else None))
    try:
        public = staging / 'public'
        public.mkdir()
        report = docs.build(project, public / 'docs', profile=profile)
        add_back_to_model(public / 'docs')
        summary = json.loads((public / 'docs' / 'summary.json').read_text(encoding='utf-8'))['nodes']
        pages = set(report['pages'])
        nodes = {n: s for n, s in summary.items() if n in pages}   # a node without a built page is redacted
        for n in nodes.values():
            n.setdefault('note', '')
        from embed_mount import mount as mount_embeds
        embeds = mount_embeds(project, public, ctx)
        # D6: publishing also syncs the docs tree to the destination, under the same profile and the same gate
        # (steve_docs.export_tree uses load/visible); it rides in public/ so there is no second upload path.
        from steve_docs.export_tree import export_tree
        export_tree(project, public / 'tree', profile)
        source = ensure_outputs(rev_folder, scratch, run)
        topology = json.loads((source / 'topology.json').read_text(encoding='utf-8'))
        data = viewer_data(topology, nodes, snapshot, title, revision, report['geometry_hash'], profile)
        shutil.copyfile(source / 'preview.glb', public / 'model.glb')
        step_export(source, public / 'model.step')
        for f in ('index.html', 'viewer.js', 'viewer.css'):
            shutil.copyfile(HERE / 'viewer' / f, public / f)
        shutil.copytree(HERE / 'viewer' / 'fonts', public / 'fonts')   # Inter (SIL OFL), so the viewer reads as the app does
        index = (public / 'index.html').read_text(encoding='utf-8').replace('__TITLE__', title.replace('<', '&lt;'))
        (public / 'index.html').write_text(index, encoding='utf-8')
        (public / 'viewer-data.json').write_text(json.dumps(data, separators=(',', ':')), encoding='utf-8')
        (public / '_headers').write_text('/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex, nofollow\n'
                                         '  Cache-Control: no-store\n', encoding='utf-8')
        (staging / 'snapshot.json').write_text(json.dumps({'snapshot': snapshot, 'revision': revision, 'published': stamp, 'title': title, 'slug': slug}, indent=2) + '\n')
        leaks = scan(staging, ctx)
        if leaks:
            raise DocsError('gate: forbidden content in share output: ' + ', '.join(leaks), project)
        for item in [staging, *staging.rglob('*')]:
            item.chmod(0o755 if item.is_dir() else 0o644)
        if out.exists():
            shutil.rmtree(out)
        staging.replace(out)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
        shutil.rmtree(scratch, ignore_errors=True)
    return {'snapshot': snapshot, 'revision': revision, 'tree': True, 'embeds': embeds['views'], 'out': str(out), 'nodes': sorted(nodes), 'faces': len(data['faces'])}


def scan(folder: Path, ctx) -> list:
    """Text files must not contain redacted node ids/titles or any extra forbidden strings."""
    import os
    forbidden = [n.id for n in ctx.nodes.values() if n.redacted] + [n.title for n in ctx.nodes.values() if n.redacted]
    forbidden += [s for s in os.environ.get(LEAK_STRINGS_ENV, '').split(',') if s]
    banned = policy.banned_literals(ctx.policy)    # scanned for, never printed
    found = []
    for path in folder.rglob('*'):
        if path.is_file() and path.suffix in ('.html', '.json', '.js', '.css', '.sql', '.toml', '.step'):
            text = path.read_text(encoding='utf-8', errors='ignore')
            found += [f'{path.name}:{s!r}' for s in forbidden if s and s in text]
            found += [f'{path.name}: banned literal' for s in banned if s in text]
    return found


def main(argv=None):
    parser = argparse.ArgumentParser(prog='steve-share-publish')
    parser.add_argument('project')
    parser.add_argument('out')
    parser.add_argument('--name')
    parser.add_argument('--snapshot')
    parser.add_argument('--destination', choices=('public', 'private'), default='public')
    parser.add_argument('--profile')
    args = parser.parse_args(argv)
    try:
        info = publish(args.project, args.out, name=args.name, snapshot=args.snapshot, destination=args.destination, profile=args.profile)
    except DocsError as exc:
        print(f'steve-share: {exc}', file=sys.stderr)
        return 2
    print(json.dumps(info, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
