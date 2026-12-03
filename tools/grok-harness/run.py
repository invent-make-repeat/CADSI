"""Rerun registry cases N times and append the results to history.jsonl.

    python run.py --all --times 3 --provider xai --app-update 18 --commit HEAD
    python run.py --tag edit --times 5
    python run.py --id edit_cbore_screws,edit_csk_legacy --times 10 --batch cbore-recheck

This is a thin wrapper around suite.py, which scores built geometry on a throwaway
copy of the CAD folder. It needs a Mac with Sign in with xAI already done, and
STEVE should be quit first so two processes do not refresh the token together.
It never prints the token. It does not run here on the box (no vault, no CAD app).

Cases with `runner: steve-docs` are offline checks of the /docs prototype. They run
through tools/steve-docs/regress.py (on the box too) and never call a model:

    python run.py --tag docs --docs-python /workspace/steve-docs/venv/bin/python
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

from import_results import normalize
from registry import HISTORY, result_record, ROOT, append_results, cases_matching, load_cases, recorded_at

SUITE = ROOT / 'suite.py'
DOCS_REGRESS = ROOT.parent / 'steve-docs' / 'regress.py'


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
    parser.add_argument('--docs-python', default=sys.executable,
                        help='Python with the steve-docs deps, for runner: steve-docs cases')
    args = parser.parse_args(argv)
    if args.times < 1:
        sys.exit('--times must be at least 1')
    ids = [part.strip() for part in (args.ids or '').split(',') if part.strip()]
    if not (args.all or args.tag or ids):
        sys.exit('Choose --all, --tag, or --id')
    cases = cases_matching(load_cases(), ids=ids or None, tag=args.tag)
    batch = args.batch or recorded_at().replace(':', '').replace('-', '')[:15]
    grok = [c for c in cases if c.runner == 'grok']
    offline = [c for c in cases if c.runner == 'steve-docs']
    replies = [c for c in cases if c.runner == 'reply']
    print('batch', batch)
    records = []
    if offline:
        records += run_docs(offline, args, batch)
    if replies:
        records += run_reply(replies, args, batch)
    if grok:
        records += run_grok(grok, args, batch)
    if args.dry_run:
        return 0
    written = append_results(records, Path(args.history))
    print(f'appended {written} results to {args.history}')
    return 0


def run_docs(cases, args, batch):
    import json
    with tempfile.NamedTemporaryFile(prefix='steve-docs-', suffix='.jsonl', delete=False) as tmp:
        raw_path = Path(tmp.name)
    command = [args.docs_python, str(DOCS_REGRESS), '--cases', ','.join(c.id for c in cases),
               '--times', str(args.times), '--out', str(raw_path), '--batch', batch,
               '--commit', args.commit or '', '--app-update', args.app_update or '']
    print('docs cases', ','.join(c.id for c in cases))
    print('docs command', ' '.join(command))
    if args.dry_run:
        raw_path.unlink(missing_ok=True)
        return []
    try:
        subprocess.run(command, check=True, cwd=str(DOCS_REGRESS.parent))
    except subprocess.CalledProcessError as exc:
        sys.exit(f'steve-docs regress.py exited {exc.returncode}')
    rows = [json.loads(l) for l in raw_path.read_text(encoding='utf-8').splitlines() if l.strip()]
    raw_path.unlink(missing_ok=True)
    return rows


def run_reply(cases, args, batch):
    """Offline: reply_check.py self-test (prompt rules plus known good and bad replies). No model call."""
    print('reply cases', ','.join(c.id for c in cases))
    if args.dry_run:
        return []
    passed = subprocess.run([sys.executable, str(ROOT / 'reply_check.py')], cwd=str(ROOT)).returncode == 0
    return [result_record(c.id, passed=passed, checks={k['id']: passed for k in c.checks}, app_update=args.app_update,
                          commit=args.commit, provider='offline', batch=batch, run=n)
            for c in cases for n in range(args.times)]


def run_grok(cases, args, batch):
    which = ','.join(c.id for c in cases)
    with tempfile.NamedTemporaryFile(prefix='grok-harness-', suffix='.jsonl', delete=False) as tmp:
        raw_path = Path(tmp.name)
    command = [sys.executable, str(SUITE), args.provider, which, str(args.times), str(raw_path), args.model]
    print('cases', which)
    print('command', ' '.join(command))
    if args.dry_run:
        raw_path.unlink(missing_ok=True)
        return []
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
        records.append(normalize(json.loads(line), batch=batch, app_update=args.app_update, commit=args.commit,
                                 backfilled=False, known=known))
    raw_path.unlink(missing_ok=True)
    return records


if __name__ == '__main__':
    sys.exit(main())
