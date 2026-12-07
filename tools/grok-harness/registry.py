"""Durable regression registry for Grok CAD-edit cases.

Cases are one YAML file each under cases/. Results are append-only JSONL under
results/history.jsonl. This module does not call the model and does not touch
the app vault.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

DETROIT = ZoneInfo('America/Detroit')
ROOT = Path(__file__).resolve().parent
CASES_DIR = ROOT / 'cases'
FIXTURES_DIR = ROOT / 'fixtures'
RESULTS_DIR = ROOT / 'results'
HISTORY = RESULTS_DIR / 'history.jsonl'
ID_RE = re.compile(r'^[a-z][a-z0-9_]{0,79}$')
SCHEMA = 1
# Who runs a case: 'grok' cases go through suite.py and the model; 'steve-docs' cases are
# offline checks of the /docs prototype (tools/steve-docs/regress.py) and never call a model.
RUNNERS = ('grok', 'steve-docs', 'reply')

# A starting-part name in a case file maps to a fixture source file.
FIXTURES = {
    'plate_model': FIXTURES_DIR / 'plate_model.py',
    'plate_legacy': FIXTURES_DIR / 'plate_legacy.py',
    'replica_starter': FIXTURES_DIR / 'replica_starter.py',   # replica cases: a placeholder the first prompt replaces
}


class RegistryError(ValueError):
    pass


@dataclass
class Case:
    id: str
    title: str
    prompt: str
    fixture: str
    origin: str
    checks: list[dict]
    tags: list[str] = field(default_factory=list)
    flaky: str | None = None
    selection: list | None = None
    path: Path | None = None
    runner: str = 'grok'

    @property
    def fixture_code(self) -> str:
        path = FIXTURES.get(self.fixture)
        if path is None or not path.exists():
            raise RegistryError(f'Unknown fixture {self.fixture!r} in case {self.id}.')
        return path.read_text(encoding='utf-8')


def _load_yaml(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict):
        raise RegistryError(f'{path.name} is not a YAML mapping.')
    return data


def validate_case(data: dict, path: Path | None = None) -> Case:
    """Raise RegistryError if a case file is missing required fields or is malformed."""
    where = path.name if path else data.get('id', '<case>')
    for key in ('id', 'title', 'prompt', 'origin', 'checks'):
        if not data.get(key) and data.get(key) != 0:
            raise RegistryError(f'{where} is missing {key}.')
    ident = data['id']
    if not isinstance(ident, str) or not ID_RE.match(ident):
        raise RegistryError(f'{where} has an invalid id.')
    if path and path.stem != ident:
        raise RegistryError(f'{where} id {ident!r} does not match the file name.')
    runner = data.get('runner', 'grok')
    if runner not in RUNNERS:
        raise RegistryError(f'{where} runner must be one of {", ".join(RUNNERS)}.')
    fixture = data.get('fixture') or ''
    if runner == 'grok' or fixture:
        if not fixture:
            raise RegistryError(f'{where} is missing fixture.')
        if fixture not in FIXTURES:
            raise RegistryError(f'{where} uses unknown fixture {fixture!r}.')
    checks = data['checks']
    if not isinstance(checks, list) or not checks:
        raise RegistryError(f'{where} needs at least one check.')
    seen = set()
    for item in checks:
        if not isinstance(item, dict) or not item.get('id') or not item.get('kind'):
            raise RegistryError(f'{where} has a check without id and kind.')
        if item['id'] in seen:
            raise RegistryError(f'{where} repeats check id {item["id"]!r}.')
        seen.add(item['id'])
    tags = data.get('tags') or []
    if not isinstance(tags, list) or not all(isinstance(t, str) for t in tags):
        raise RegistryError(f'{where} tags must be a list of strings.')
    flaky = data.get('flaky') or None
    if flaky is not None and not isinstance(flaky, str):
        raise RegistryError(f'{where} flaky note must be text.')
    return Case(
        id=ident,
        title=str(data['title']).strip(),
        prompt=str(data['prompt']).strip(),
        fixture=fixture,
        origin=str(data['origin']).strip(),
        checks=checks,
        tags=list(tags),
        flaky=flaky.strip() if isinstance(flaky, str) and flaky.strip() else None,
        selection=data.get('selection'),
        path=path,
        runner=runner,
    )


def load_cases(directory: Path | None = None) -> dict[str, Case]:
    folder = directory or CASES_DIR
    cases: dict[str, Case] = {}
    if not folder.exists():
        return cases
    # Top-level YAML only: subfolders such as cases/archived-failed/ are not loaded.
    for path in sorted(folder.glob('*.yaml')):
        if path.name.startswith('.'):
            continue
        case = validate_case(_load_yaml(path), path)
        cases[case.id] = case
    return cases


def cases_matching(cases: dict[str, Case], *, ids: list[str] | None = None, tag: str | None = None) -> list[Case]:
    chosen = list(cases.values())
    if ids:
        missing = [i for i in ids if i not in cases]
        if missing:
            raise RegistryError('Unknown case id: ' + ', '.join(missing))
        chosen = [cases[i] for i in ids]
    if tag:
        chosen = [c for c in chosen if tag in c.tags]
        if not chosen:
            raise RegistryError(f'No case has tag {tag!r}.')
    return chosen


def detroit_now(when: datetime | None = None) -> datetime:
    stamp = when or datetime.now(DETROIT)
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=DETROIT)
    return stamp.astimezone(DETROIT)


def recorded_at(when: datetime | float | int | str | None = None) -> str:
    """An ISO-8601 timestamp in America/Detroit, including the offset."""
    if when is None:
        stamp = detroit_now()
    elif isinstance(when, (int, float)):
        stamp = datetime.fromtimestamp(when, DETROIT)
    elif isinstance(when, str):
        stamp = datetime.fromisoformat(when)
        stamp = detroit_now(stamp)
    else:
        stamp = detroit_now(when)
    return stamp.isoformat(timespec='seconds')


def result_record(
    case: str,
    *,
    passed: bool,
    checks: dict[str, bool],
    recorded_at_value: str | None = None,
    app_update: str | int | None = None,
    commit: str | None = None,
    model: str | None = None,
    provider: str | None = None,
    batch: str | None = None,
    run: int = 0,
    backfilled: bool = False,
    secs: float | None = None,
    extra: dict | None = None,
) -> dict:
    record = {
        'schema': SCHEMA,
        'recorded_at': recorded_at_value or recorded_at(),
        'batch': batch or '',
        'app_update': '' if app_update is None else str(app_update),
        'commit': commit or '',
        'model': model or '',
        'provider': provider or '',
        'case': case,
        'run': int(run),
        'passed': bool(passed),
        'checks': {key: bool(value) for key, value in checks.items()},
        'backfilled': bool(backfilled),
    }
    if secs is not None:
        record['secs'] = secs
    if extra:
        record['extra'] = extra
    return record


def append_results(records: list[dict], path: Path | None = None) -> int:
    """Append result records to the history file. Returns how many lines were written."""
    target = path or HISTORY
    target.parent.mkdir(parents=True, exist_ok=True)
    existing = set()
    if target.exists():
        for item in read_history(target):
            existing.add(_dedupe_key(item))
    written = 0
    with target.open('a', encoding='utf-8') as handle:
        for record in records:
            key = _dedupe_key(record)
            if key in existing:
                continue
            handle.write(json.dumps(record, ensure_ascii=False) + '\n')
            existing.add(key)
            written += 1
    return written


def _dedupe_key(record: dict) -> tuple:
    return (
        record.get('batch') or '',
        record.get('case') or '',
        record.get('run'),
        record.get('recorded_at') or '',
        record.get('backfilled'),
    )


def read_history(path: Path | None = None) -> list[dict]:
    target = path or HISTORY
    if not target.exists():
        return []
    rows = []
    for line in target.read_text(encoding='utf-8').splitlines():
        if not line.strip():
            continue
        rows.append(json.loads(line))
    return rows


def boolean_checks(payload) -> dict[str, bool]:
    """Pull machine-checkable booleans out of a suite.py `checks` object."""
    if not isinstance(payload, dict):
        return {}
    out = {}
    for key, value in payload.items():
        if isinstance(value, bool):
            out[key] = value
    return out
