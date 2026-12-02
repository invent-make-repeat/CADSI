"""Import raw suite.py JSONL (or a folder of it) into the append-only history.

The live harness writes one JSON object per attempt, with keys like test, run,
provider, model, ts, passed, and optionally checks. This script normalizes those
lines so later BOT-23-style runs can be folded in the same way:

    python import_results.py path/to/out.jsonl --batch vocab-r4 --app-update 6 --backfilled
    python import_results.py path/to/results-dir --batch cbore-after --app-update 18

It never stores source code, model claims, or tokens. Duplicate (batch, case, run,
timestamp) lines are skipped.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from registry import (
    HISTORY,
    append_results,
    boolean_checks,
    load_cases,
    recorded_at,
    result_record,
)

TOKENISH = ('access_token', 'refresh_token', 'xai-', 'Bearer ')


def iter_jsonl(path: Path):
    if path.is_dir():
        files = sorted(p for p in path.glob('*.jsonl') if not p.name.startswith('.') and p.name != 'all.jsonl')
        # Prefer the shorter names when a *-complete.jsonl duplicate is present.
        names = {p.name for p in files}
        chosen = []
        for p in files:
            if p.name.endswith('-complete.jsonl') and p.name.replace('-complete.jsonl', '.jsonl') in names:
                continue
            chosen.append(p)
        for item in chosen:
            yield from iter_jsonl(item)
        return
    for line in path.read_text(encoding='utf-8').splitlines():
        if line.strip():
            yield json.loads(line), path


def clean_text(value) -> str:
    text = '' if value is None else str(value)
    for secret in TOKENISH:
        if secret in text:
            text = '[redacted]'
            break
    return text


def normalize(raw: dict, *, batch: str, app_update: str | None, commit: str | None, backfilled: bool, known: set[str]) -> dict:
    case = raw.get('test') or raw.get('case') or raw.get('id')
    if not case:
        raise ValueError('a raw record is missing test/case')
    if known and case not in known:
        # Still import it so a newly added suite test is not dropped; flag it.
        extra_unknown = True
    else:
        extra_unknown = False
    checks = boolean_checks(raw.get('checks'))
    if not checks and 'passed' in raw:
        checks = {'overall': bool(raw['passed'])}
    stamp = raw.get('ts') or raw.get('recorded_at')
    record = result_record(
        case,
        passed=bool(raw.get('passed')),
        checks=checks,
        recorded_at_value=recorded_at(stamp) if stamp is not None else recorded_at(),
        app_update=app_update if app_update is not None else raw.get('app_update'),
        commit=commit or raw.get('commit'),
        model=clean_text(raw.get('model')),
        provider=clean_text(raw.get('provider')),
        batch=batch,
        run=int(raw.get('run') or 0),
        backfilled=backfilled,
        secs=raw.get('secs'),
        extra={k: raw[k] for k in ('group', 'error', 'harness_error', 'style', 'reqs') if raw.get(k) not in (None, '')},
    )
    if extra_unknown:
        record.setdefault('extra', {})['unknown_case'] = True
    # Never copy source or claims into the durable history.
    return record


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', help='A suite.py JSONL file, or a folder of them')
    parser.add_argument('--batch', required=True, help='Name of this run, for example vocab-r4 or cbore-after')
    parser.add_argument('--app-update', dest='app_update', default=None, help='App update number at the time of the run')
    parser.add_argument('--commit', default=None, help='Git commit of the fork at the time of the run')
    parser.add_argument('--backfilled', action='store_true', help='Mark these records as backfilled from earlier output')
    parser.add_argument('--history', default=str(HISTORY), help='History file to append to')
    args = parser.parse_args(argv)
    source = Path(args.source)
    if not source.exists():
        sys.exit(f'not found: {source}')
    known = set(load_cases())
    records = []
    for raw, origin in iter_jsonl(source):
        rec = normalize(raw, batch=args.batch, app_update=args.app_update, commit=args.commit, backfilled=args.backfilled, known=known)
        rec.setdefault('extra', {})['source_file'] = origin.name
        records.append(rec)
    written = append_results(records, Path(args.history))
    print(f'imported {written} of {len(records)} records into {args.history} (batch {args.batch})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
