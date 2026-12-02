"""Add a new registry case in one step: writes cases/<id>.yaml from the arguments.

    python new_case.py --id edit_slot --title "Add a slot" \\
        --prompt "Cut a 20 mm slot through the plate, centered." \\
        --fixture plate_legacy --origin "Darrin manual, 2026-12-02" --tag edit

Then edit the generated checks if you want tighter geometry assertions, and rerun
the tests or the live runner.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import yaml

from registry import CASES_DIR, FIXTURES, ID_RE, validate_case

TEMPLATE_CHECKS = [
    {'id': 'one_solid', 'kind': 'solids', 'equal': 1, 'min_volume': 1},
]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--id', required=True)
    parser.add_argument('--title', required=True)
    parser.add_argument('--prompt', required=True)
    parser.add_argument('--fixture', required=True, choices=sorted(FIXTURES))
    parser.add_argument('--origin', required=True, help='For example "suite" or "Darrin manual, 2026-12-02"')
    parser.add_argument('--tag', action='append', default=[], help='Repeatable. Tags like edit, vocab, fastener.')
    parser.add_argument('--flaky', default=None, help='Optional note if the case is known to be unstable')
    parser.add_argument('--dir', default=str(CASES_DIR), help='Cases directory (tests can point this elsewhere)')
    args = parser.parse_args(argv)
    if not ID_RE.match(args.id):
        print('id must be lowercase letters, digits and underscores, starting with a letter', file=sys.stderr); return 1
    folder = Path(args.dir)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f'{args.id}.yaml'
    if path.exists():
        print(f'already exists: {path}', file=sys.stderr); return 1
    data = {
        'id': args.id,
        'title': args.title,
        'prompt': args.prompt,
        'fixture': args.fixture,
        'origin': args.origin,
        'tags': args.tag or ['manual'],
        'checks': list(TEMPLATE_CHECKS),
    }
    if args.flaky:
        data['flaky'] = args.flaky
    validate_case(data, path)
    path.write_text(yaml.safe_dump(data, sort_keys=False, allow_unicode=True), encoding='utf-8')
    print(f'wrote {path}')
    print('Add or tighten the checks in that file, then: python summarize.py')
    return 0


if __name__ == '__main__':
    sys.exit(main())
