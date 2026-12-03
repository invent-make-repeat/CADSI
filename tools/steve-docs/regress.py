"""Run the /docs registry cases and write result records as JSONL.

    python regress.py --cases docs_build,docs_redaction --times 1 --out out.jsonl \\
        --batch docs-r1 --commit HEAD

This is the offline runner behind `tools/grok-harness/run.py --tag docs`. It never
calls a model. It copies the sample project to a temp folder, so the committed
sample is not changed. Export cases need CADSI's runtime on PYTHONPATH (the box
venv at /workspace/steve-docs/venv has it).
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
HARNESS = REPO / 'tools' / 'grok-harness'
for extra in (HERE, HERE / 'tests', HARNESS, REPO / 'src', REPO / 'vendor'):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

from helpers import REDACTED_STRINGS, TempProject, edit, fake_revision, hole_diameter, node_path  # noqa: E402
from registry import result_record  # noqa: E402
from steve_docs import build as docs  # noqa: E402
from steve_docs.errors import DocsError, DocsErrors  # noqa: E402

CASES = ('docs_build', 'docs_redaction', 'docs_export_roundtrip', 'docs_stale_revision')


def _pages(out: Path):
    return {p.name: p.read_text(encoding='utf-8') for p in out.iterdir() if p.is_file()}


def case_docs_build():
    checks = {'pages': False, 'nav': False, 'refs_resolved': False, 'repeatable': False}
    with TempProject() as t:
        report = docs.build(t.project, t.out)
        first = _pages(t.out)
        docs.build(t.project, t.out)
        second = _pages(t.out)
        expected = ['ana-edge-distance', 'comp-plate', 'docs-sample-plate',
                    'feat-holes', 'feat-round-corners', 'study-hole-size']
        checks['pages'] = sorted(report['pages']) == expected and 'internal-cost-basis' not in report['pages']
        checks['nav'] = all('data-gate="nav"' in first[f'{s}.html'] for s in report['pages'])
        html = '\n'.join(first[f'{s}.html'] for s in report['pages'])
        checks['refs_resolved'] = '{{' not in html and '6 mm' in first['feat-holes.html']
        checks['repeatable'] = first == second
    return all(checks.values()), checks


def case_docs_redaction():
    checks = {'no_cost_leak': False, 'no_redacted_node': False, 'ref_refused': False}
    with TempProject() as t:
        report = docs.build(t.project, t.out)
        files = _pages(t.out)
        leaked = [n for text in files.values() for n in REDACTED_STRINGS if n in text]
        checks['no_cost_leak'] = not leaked
        checks['no_redacted_node'] = 'internal-cost-basis' not in report['pages'] and 'internal-cost-basis.html' not in files
    with TempProject() as t:
        edit(node_path(t.project, 'feat-holes'), '{{holes.measured.count}}', '{{data.internal-cost.cost_method}}')
        try:
            docs.build(t.project, t.out)
            refused = False
        except DocsErrors as exc:
            refused = 'redacted' in str(exc).lower() and not t.out.exists()
            for needle in REDACTED_STRINGS[:3]:
                if needle in str(exc):
                    refused = False
        checks['ref_refused'] = refused
    return all(checks.values()), checks


def case_docs_export_roundtrip():
    checks = {'steve_accepts': False, 'manifest_unchanged': False, 'docs_lossless': False}
    from steve_desktop.cad_archive import MANIFEST, create_archive, read_archive, restore_archive
    from steve_desktop.cad_server import LocalCadServer
    from steve_docs.archive import export_archive, import_archive
    with TempProject() as t:
        archive = t.project.parent / 'plate.zip'
        export_archive(t.project, archive, profile='box-only')
        raw = archive.read_bytes()
        cad_docs, assets = read_archive(raw)
        checks['steve_accepts'] = len(cad_docs) == 1 and cad_docs[0]['kind'] == 'part' and assets == []
        servers = []
        try:
            plain_server = LocalCadServer(t.project.parent / 'plain')
            servers.append(plain_server)
            import json
            state = json.loads((t.project / 'project.steve').read_text())
            rev = state['revisions'][state['cursor']]['id']
            document = json.loads((t.project / 'revisions' / rev / 'document.json').read_text())
            plain = create_archive(plain_server, {**document, 'links': {}})
            import zipfile, io
            with zipfile.ZipFile(io.BytesIO(plain)) as a, zipfile.ZipFile(io.BytesIO(raw)) as b:
                same_manifest = a.read(MANIFEST) == b.read(MANIFEST)
                cad_names = set(a.namelist())
                same_files = cad_names == {n for n in b.namelist() if not n.startswith('docs/')}
                same_bytes = all(a.read(n) == b.read(n) for n in cad_names)
            checks['manifest_unchanged'] = same_manifest and same_files and same_bytes
            restored = LocalCadServer(t.project.parent / 'restored')
            servers.append(restored)
            restore_archive(restored, raw)  # CADSI import, docs ignored
            aware = LocalCadServer(t.project.parent / 'aware')
            servers.append(aware)
            info = import_archive(raw, aware)
            dest = Path(info['docs_folder'])
            def tree(folder):
                return {p.relative_to(folder).as_posix(): p.read_bytes()
                        for p in sorted(Path(folder).rglob('*'))
                        if p.is_file() and '__pycache__' not in p.parts}
            rebuilt = t.project.parent / 'rebuilt'
            rebuilt.mkdir()
            for name in ('project.steve', 'revisions'):
                src = t.project / name
                if src.is_dir():
                    shutil.copytree(src, rebuilt / name, ignore=shutil.ignore_patterns('.cache', '__pycache__'))
                else:
                    (rebuilt / name).write_bytes(src.read_bytes())
            shutil.copytree(dest, rebuilt / 'docs')
            docs.build(t.project, t.project.parent / 'site-a')
            docs.build(rebuilt, t.project.parent / 'site-b')
            checks['docs_lossless'] = tree(t.project / 'docs') == tree(dest) and tree(t.project.parent / 'site-a') == tree(t.project.parent / 'site-b')
        finally:
            for s in servers:
                s.close()
    return all(checks.values()), checks


def case_docs_stale_revision():
    checks = {'holes_stale': False, 'corners_moved': False, 'statement_flagged': False}
    with TempProject() as t:
        fake_revision(t.project, hole_diameter(8))
        report = docs.status(t.project)
        pins = {k: v['status'] for k, v in report['pins'].items()}
        stale = ('feat-holes', 'ana-edge-distance', 'study-hole-size', 'comp-plate', 'docs-sample-plate')
        checks['holes_stale'] = all(pins[n] == 'stale' for n in stale)
        checks['corners_moved'] = pins['feat-round-corners'] == 'moved'
        statements = {s.id: s.status for s in report['statements']['feat-holes']}
        checks['statement_flagged'] = statements.get('HS-holes-1') == 'contradicted' and statements.get('HS-holes-2') == 'holds'
    return all(checks.values()), checks


RUNNERS = {
    'docs_build': case_docs_build,
    'docs_redaction': case_docs_redaction,
    'docs_export_roundtrip': case_docs_export_roundtrip,
    'docs_stale_revision': case_docs_stale_revision,
}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--cases', default=','.join(CASES), help='Comma-separated case ids')
    parser.add_argument('--times', type=int, default=1)
    parser.add_argument('--out', required=True)
    parser.add_argument('--batch', default='')
    parser.add_argument('--commit', default='')
    parser.add_argument('--app-update', default='')
    args = parser.parse_args(argv)
    ids = [part.strip() for part in args.cases.split(',') if part.strip()]
    unknown = [i for i in ids if i not in RUNNERS]
    if unknown:
        sys.exit('unknown docs case: ' + ', '.join(unknown))
    if args.times < 1:
        sys.exit('--times must be at least 1')
    records = []
    for ident in ids:
        for run in range(args.times):
            start = time.perf_counter()
            try:
                passed, checks = RUNNERS[ident]()
            except Exception as exc:
                passed, checks = False, {c: False for c in _check_ids(ident)}
                print(f'{ident} run {run} raised {type(exc).__name__}: {exc}', file=sys.stderr)
            secs = time.perf_counter() - start
            records.append(result_record(
                ident, passed=passed, checks=checks, batch=args.batch, commit=args.commit or None,
                app_update=args.app_update or None, model='', provider='offline', run=run, secs=round(secs, 3),
            ))
            status = 'pass' if passed else 'FAIL'
            print(f'{ident} run {run} {status} {secs:.2f}s ' + ' '.join(f'{k}={"1" if v else "0"}' for k, v in checks.items()))
    Path(args.out).write_text(''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in records), encoding='utf-8')
    return 0 if all(r['passed'] for r in records) else 1


def _check_ids(ident):
    mapping = {
        'docs_build': ('pages', 'nav', 'refs_resolved', 'repeatable'),
        'docs_redaction': ('no_cost_leak', 'no_redacted_node', 'ref_refused'),
        'docs_export_roundtrip': ('steve_accepts', 'manifest_unchanged', 'docs_lossless'),
        'docs_stale_revision': ('holes_stale', 'corners_moved', 'statement_flagged'),
    }
    return mapping[ident]


if __name__ == '__main__':
    sys.exit(main())
