"""Demo: make a new STEVE revision of the sample and show what goes stale.

    python demo_new_revision.py WORK_DIR [--diameter 8] [--out sample-output/rev2]

Copies sample/plate-project to WORK_DIR, builds a new revision with STEVE's own
CadProject (holes 6 -> 8 mm), then prints docs status and renders the site. The
committed sample is not changed.
"""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import make_sample  # noqa: E402
from steve_docs import build as docs  # noqa: E402
from steve_docs.cli import _print_status  # noqa: E402


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('work')
    parser.add_argument('--diameter', type=float, default=8)
    parser.add_argument('--out', default=None)
    args = parser.parse_args(argv)
    work = Path(args.work)
    if work.exists():
        shutil.rmtree(work)
    shutil.copytree(HERE / 'sample' / 'plate-project', work, ignore=shutil.ignore_patterns('.cache'))
    print('before:')
    _print_status(docs.status(work))
    revision = make_sample.build(work, args.diameter, f'Holes to {args.diameter:g} mm')
    print(f'\nbuilt revision {revision} with STEVE CadProject\nafter:')
    report = docs.build(work, args.out) if args.out else docs.status(work)
    _print_status(report)
    return 0


if __name__ == '__main__':
    sys.exit(main())
