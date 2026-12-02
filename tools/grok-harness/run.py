"""Rerun registry cases N times and append the results to history.jsonl.

    python run.py --all --times 3 --provider xai --app-update 18 --commit HEAD
    python run.py --tag edit --times 5
    python run.py --id edit_cbore_screws,edit_csk_legacy --times 10 --batch cbore-recheck

This is a thin wrapper around suite.py, which scores built geometry on a throwaway
copy of the CAD folder. It needs a Mac with Sign in with xAI already done, and
STEVE should be quit first so two processes do not refresh the token together.
It never prints the token. It does not run here on the box (no vault, no CAD app).
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

from import_results import normalize
from registry import HISTORY, ROOT, append_results, cases_matching, load_cases, recorded_at

SUITE = ROOT / 'suite.py'


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--all', action='store_true', help='Run every case in the registry')
    parser.add_argument('--tag', default=None, help='Run only cases with this tag')
    parser.add_argument('--id', dest='ids', default=None, help='Comma-separated case ids')
    parser.add_argument('--times', type=int, default=1, help='How many times to run each case')
    parser.add_argument('--provider', default='xai', choices=('xai', 'openai'))
    parser.add_argument('--model', default='grok-4.20-0309-non-reasoning', help='Model prefix for suite.py')
    parser.add_argument('--app-update', dest='app_update', default=None)
    parser.add_argument('--commit', default=None)
    parser.add_argument('--batch', default=None, help='Name stored on each result line')
    parser.add_argument('--history', default=str(HISTORY))
    parser.add_argument('--dry-run', action='store_true', help='Print the suite.py command and stop')
    args = parser.parse_args(argv)
    if args.times < 1:
        sys.exit('--times must be at least 1')
    ids = [part.strip() for part in (args.ids or '').split(',') if part.strip()]
    if not (args.all or args.tag or ids):
        sys.exit('Choose --all, --tag, or --id')
    cases = cases_matching(load_cases(), ids=ids or None, tag=args.tag)
    which = ','.join(c.id for c in cases)
    batch = args.batch or recorded_at().replace(':', '').replace('-', '')[:15]
    with tempfile.NamedTemporaryFile(prefix='grok-harness-', suffix='.jsonl', delete=False) as tmp:
        raw_path = Path(tmp.name)
    command = [sys.executable, str(SUITE), args.provider, which, str(args.times), str(raw_path), args.model]
    print('batch', batch)
    print('cases', which)
    print('command', ' '.join(command))
    if args.dry_run:
        raw_path.unlink(missing_ok=True)
        return 0
    try:
        subprocess.run(command, check=True, cwd=str(ROOT))
    except FileNotFoundError:
        sys.exit('suite.py could not be started')
    except subprocess.CalledProcessError as exc:
        sys.exit(f'suite.py exited {exc.returncode}')
    raw_lines = [line for line in raw_path.read_text(encoding='utf-8').splitlines() if line.strip()]
    import json
    records = []
    known = {c.id for c in cases}
    for line in raw_lines:
        rec = normalize(json.loads(line), batch=batch, app_update=args.app_update, commit=args.commit, backfilled=False, known=known)
        records.append(rec)
    written = append_results(records, Path(args.history))
    raw_path.unlink(missing_ok=True)
    print(f'appended {written} results to {args.history}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
