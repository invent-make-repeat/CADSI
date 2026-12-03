"""steve-docs command line.

    python -m steve_docs status  PROJECT
    python -m steve_docs build   PROJECT OUT
    python -m steve_docs regen   PROJECT [--force] [--node ID]   (offline fake writer)
    python -m steve_docs pin     PROJECT [--node ID]
    python -m steve_docs index   PROJECT [--profile NAME]   (writes docs/.index.json; default box-only)
    python -m steve_docs export-tree PROJECT OUT [--profile NAME] [--check]   (explicit sync; never on save)
    python -m steve_docs export  PROJECT ARCHIVE.zip [--exclude-redacted] [--profile NAME]
    python -m steve_docs import-md rules|queue FILE PROJECT --parent ID [--classification LEVEL] [--apply]   (dry run unless --apply)
    python -m steve_docs family  PROJECT DATASET OUT [--base params.py] [--profile NAME]   (variant params.py overrides)
    python -m steve_docs q list|start|review|done|requeue PROJECT [Q-ID] [--note TEXT]   (q-workflow, local)
    python -m steve_docs import  ARCHIVE.zip STEVE_DATA_FOLDER [DOCS_DEST]   (scratch folders only)
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .errors import DocsError, DocsErrors


def _print_status(report):
    print(f'revision {report["revision"]}  geometry {report["geometry_hash"]}')
    for nid, pin in sorted(report['pins'].items()):
        st = report['statements'].get(nid, [])
        prose = report['prose'].get(nid, {})
        bits = [f'{pin["status"]:9}', nid]
        if st:
            bits.append('statements ' + ', '.join(f'{s.id}={s.status}' for s in st))
        stale = [k for k, v in prose.items() if v != 'current']
        if stale:
            bits.append('prose ' + ', '.join(f'{k}={prose[k]}' for k in stale))
        print('  ' + '  '.join(bits))
    if report['redacted_nodes']:
        print(f'  ({len(report["redacted_nodes"])} redacted node(s) not shown)')


def main(argv=None):
    parser = argparse.ArgumentParser(prog='steve-docs')
    sub = parser.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('status'); p.add_argument('project'); p.add_argument('--profile', default='share-coworker')
    p = sub.add_parser('build'); p.add_argument('project'); p.add_argument('out'); p.add_argument('--profile', default='share-coworker')
    p = sub.add_parser('regen'); p.add_argument('project'); p.add_argument('--force', action='store_true'); p.add_argument('--node', action='append')
    p = sub.add_parser('index'); p.add_argument('project'); p.add_argument('--profile', default='box-only')
    p = sub.add_parser('pin'); p.add_argument('project'); p.add_argument('--node', action='append')
    p = sub.add_parser('export'); p.add_argument('project'); p.add_argument('archive'); p.add_argument('--exclude-redacted', action='store_true'); p.add_argument('--profile', default='share-coworker')
    p = sub.add_parser('export-tree'); p.add_argument('project'); p.add_argument('out'); p.add_argument('--profile', default='share-coworker'); p.add_argument('--check', action='store_true')
    p = sub.add_parser('import-md'); p.add_argument('kind', choices=('rules', 'queue')); p.add_argument('file'); p.add_argument('project'); p.add_argument('--parent', required=True); p.add_argument('--classification', default='confidential'); p.add_argument('--apply', action='store_true')
    p = sub.add_parser('family'); p.add_argument('project'); p.add_argument('dataset'); p.add_argument('out'); p.add_argument('--base'); p.add_argument('--profile', default='box-only')
    p = sub.add_parser('q'); p.add_argument('action', choices=('list', 'start', 'review', 'done', 'requeue')); p.add_argument('project'); p.add_argument('id', nargs='?'); p.add_argument('--note', default='')
    p = sub.add_parser('import'); p.add_argument('archive'); p.add_argument('steve_data'); p.add_argument('docs_dest', nargs='?')
    args = parser.parse_args(argv)
    from . import build as b
    try:
        if args.cmd == 'status':
            _print_status(b.status(args.project, profile=args.profile))
        elif args.cmd == 'build':
            report = b.build(args.project, args.out, profile=args.profile)
            _print_status(report)
            print(f'wrote {len(report["pages"])} pages to {args.out}')
        elif args.cmd == 'regen':
            changed = b.regen(args.project, force=args.force, ids=args.node)
            print(json.dumps(changed, indent=2) if changed else 'all generated prose is current')
        elif args.cmd == 'index':
            idx = b.index(args.project, profile=args.profile)
            print(f'indexed {len(idx["nodes"])} nodes, {len(idx["links"])} links')
        elif args.cmd == 'pin':
            changed = b.pin(args.project, args.node)
            print('re-pinned: ' + (', '.join(changed) if changed else 'nothing'))
        elif args.cmd == 'export':
            from .archive import export_archive
            info = export_archive(args.project, args.archive, exclude_redacted=args.exclude_redacted, profile=args.profile)
            print(json.dumps(info, indent=2))
        elif args.cmd == 'export-tree':
            from .export_tree import export_tree
            result = export_tree(args.project, args.out, profile=args.profile, check=args.check)
            if args.check:
                print(json.dumps(result['check'], indent=2))
                return 0 if result['check']['same'] else 1
            m = result['manifest']
            print(f'{"wrote" if result["written"] else "unchanged:"} {len(m["nodes"])} nodes, {len(m["data"])} datasets to {args.out} '
                  f'({m["excluded"]["count"]} excluded)')
        elif args.cmd == 'import-md':
            from .importer import import_md
            print(json.dumps(import_md(args.kind, args.file, args.project, parent=args.parent,
                                       classification=args.classification, apply=args.apply), indent=2))
        elif args.cmd == 'family':
            from .family import generate
            print(json.dumps(generate(args.project, args.dataset, args.out, args.base, args.profile), indent=2))
        elif args.cmd == 'q':
            from . import qflow
            if args.action == 'list':
                print(json.dumps(qflow.listing(args.project), indent=2))
            else:
                if not args.id:
                    raise DocsError('name the Q id')
                print(json.dumps(qflow.move(args.project, args.action, args.id, args.note), indent=2))
        elif args.cmd == 'import':
            from .archive import import_archive
            from steve_desktop.cad_server import LocalCadServer
            server = LocalCadServer(Path(args.steve_data))
            try:
                info = import_archive(Path(args.archive).read_bytes(), server, args.docs_dest)
            finally:
                server.close()
            print(json.dumps(info, indent=2, default=str))
    except (DocsError, DocsErrors) as exc:
        print(f'steve-docs: {exc}', file=sys.stderr)
        return 2
    return 0
