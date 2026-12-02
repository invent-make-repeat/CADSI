"""Print pass rates per case over time and flag regressions against the previous batch.

    python summarize.py
    python summarize.py --history results/history.jsonl --case edit_cbore_screws
"""
from __future__ import annotations

import argparse
import collections
import sys
from pathlib import Path

from registry import HISTORY, load_cases, read_history


def batches(rows: list[dict]) -> list[str]:
    """Batch names in first-seen order (history is append-only, so that is chronological)."""
    order = []
    for row in rows:
        name = row.get('batch') or ''
        if name not in order:
            order.append(name)
    return order


def rates(rows: list[dict]) -> dict[str, dict[str, tuple[int, int]]]:
    """case -> batch -> (passes, attempts)."""
    table = collections.defaultdict(dict)
    grouped = collections.defaultdict(list)
    for row in rows:
        grouped[(row.get('case'), row.get('batch') or '')].append(row)
    for (case, batch), items in grouped.items():
        table[case][batch] = (sum(1 for r in items if r.get('passed')), len(items))
    return table


def check_rates(rows: list[dict], case: str) -> dict[str, dict[str, tuple[int, int]]]:
    """check id -> batch -> (passes, attempts) for one case."""
    table = collections.defaultdict(dict)
    by_batch = collections.defaultdict(list)
    for row in rows:
        if row.get('case') != case:
            continue
        by_batch[row.get('batch') or ''].append(row)
    for batch, items in by_batch.items():
        keys = []
        for row in items:
            for key in (row.get('checks') or {}):
                if key not in keys:
                    keys.append(key)
        for key in keys:
            scored = [row for row in items if key in (row.get('checks') or {})]
            table[key][batch] = (sum(1 for row in scored if row['checks'][key]), len(scored))
    return table


def regressions(table, order: list[str]) -> list[str]:
    """A case whose pass rate fell from the previous batch that also ran it."""
    notes = []
    for case, by_batch in sorted(table.items()):
        prior = None
        for batch in order:
            if batch not in by_batch:
                continue
            passed, total = by_batch[batch]
            rate = passed / total if total else 0
            if prior is not None:
                prev_batch, prev_rate, prev_pair = prior
                if rate < prev_rate - 1e-9:
                    notes.append(
                        f'{case}: {prev_pair[0]}/{prev_pair[1]} in {prev_batch} -> {passed}/{total} in {batch}'
                    )
            prior = (batch, rate, (passed, total))
    return notes


def fmt(pair: tuple[int, int] | None) -> str:
    if not pair:
        return '—'
    return f'{pair[0]}/{pair[1]}'


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--history', default=str(HISTORY))
    parser.add_argument('--case', default=None, help='Show per-check rates for one case')
    args = parser.parse_args(argv)
    rows = read_history(Path(args.history))
    if not rows:
        print('No history yet.')
        return 0
    order = batches(rows)
    table = rates(rows)
    known = load_cases()
    print('Batches in order:', ', '.join(order) or '(none)')
    print()
    # header
    col = 28
    header = f'{"case":{col}}' + ''.join(f'  {name:>16}' for name in order)
    print(header)
    print('-' * len(header))
    for case in sorted(table):
        line = f'{case:{col}}'
        for name in order:
            line += f'  {fmt(table[case].get(name)):>16}'
        flaky = known[case].flaky if case in known and known[case].flaky else ''
        if flaky:
            line += '  flaky'
        print(line)
    total_attempts = len(rows)
    total_pass = sum(1 for r in rows if r.get('passed'))
    print()
    print(f'All recorded attempts: {total_pass}/{total_attempts}')
    notes = regressions(table, order)
    print()
    if notes:
        print(f'Regressions against the previous batch ({len(notes)}):')
        for note in notes:
            print('  ', note)
    else:
        print('No regressions against the previous batch.')
    if args.case:
        print()
        print(f'Per-check rates for {args.case}:')
        checks = check_rates(rows, args.case)
        case_batches = [name for name in order if any(name in checks[key] for key in checks)]
        if not checks:
            print('  (no check-level data)')
        else:
            header = f'{"check":{col}}' + ''.join(f'  {name:>16}' for name in case_batches)
            print(header)
            print('-' * len(header))
            for key in checks:
                line = f'{key:{col}}'
                for name in case_batches:
                    line += f'  {fmt(checks[key].get(name)):>16}'
                print(line)
    return 0


if __name__ == '__main__':
    sys.exit(main())
