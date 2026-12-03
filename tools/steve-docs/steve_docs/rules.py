"""Rule/validator adapter (0028): docs/rules.yaml -> a diagnostics list and per-node rule statuses.

    docs/rules.yaml           the pod's own format, read as data and never rewritten
        classification: internal          # optional; unclassified = the policy default, so it fails closed
        rules:
          - {id: EW-014, status: active, severity: error, statement: ..., check: {fn: wall_height_ok, allowed: [..]}}
    docs/checks.py
        RULE_CHECKS = {'wall_height_ok': lambda f, rule: f('holes.measured.count') == 4}    # True/False, or (bool, message)

Only `status: active` rules run. A rule whose check.fn has no function in RULE_CHECKS is "not-run" (listed, never a pass),
and a check that raises is "error" (listed, never a pass). Diagnostics are derived at build, not stored in the tree.
A node links to rules with meta.rule_ids: [EW-014, ...]; its rule status is the worst of those: fails, warns, passes, not-run.
Severity: error and warning keep their meaning; info is advisory; any other value the file uses (new_design, adapter) stays as
written and is treated as info, never as an error (checks.severity_level). The classification gate decides first: a rules file
the profile may not see produces nothing.
"""
from __future__ import annotations

from pathlib import Path

import yaml

from .checks import severity_level
from .errors import DocsError

ORDER = ('fails', 'warns', 'not-run', 'passes')


class RulesFile:
    meta_ = None

    def __init__(self, path, rules, classification):
        self.path, self.rules, self.classification = path, rules, classification
        self.redacted = False

    @property
    def meta(self):
        return {'classification': self.classification} if self.classification is not None else {}


def load_rules(docs_folder):
    path = Path(docs_folder) / 'rules.yaml'
    if not path.is_file():
        return None
    try:
        raw = yaml.safe_load(path.read_text(encoding='utf-8')) or {}
    except yaml.YAMLError:
        raise DocsError('rules.yaml is not valid YAML', path, 1) from None
    rules = raw.get('rules') if isinstance(raw, dict) else None
    if not isinstance(rules, list):
        raise DocsError('rules.yaml needs a rules: list', path, 1)
    seen = set()
    for r in rules:
        if not isinstance(r, dict) or not isinstance(r.get('id'), str) or not r['id']:
            raise DocsError('every rule needs a string id', path, 1)
        if r['id'] in seen:
            raise DocsError(f'rule id {r["id"]} appears twice', path, 1)
        seen.add(r['id'])
    return RulesFile(path, rules, raw.get('classification'))


def run_rules(rulesfile, checks_module_rules: dict, getter) -> list:
    """Diagnostics, in file order, for the active rules."""
    out = []
    for rule in rulesfile.rules:
        if rule.get('status') != 'active':
            continue
        sev = str(rule.get('severity') or 'info')
        fn_name = (rule.get('check') or {}).get('fn')
        d = {'rule': rule['id'], 'severity': sev, 'level': severity_level(sev), 'status': 'not-run',
             'message': str(rule.get('statement') or '')[:300], 'check': fn_name}
        fn = checks_module_rules.get(fn_name)
        if fn is not None:
            try:
                result = fn(getter, rule)
                ok, note = result if isinstance(result, tuple) else (result, '')
                if not isinstance(ok, bool):
                    raise TypeError('a rule check must return True or False')
                d['status'] = 'pass' if ok else 'fail'
                if note and not ok:
                    d['message'] = str(note)[:300]
            except Exception as exc:        # a broken check is reported, never a pass
                d['status'] = 'error'
                d['message'] = f'check {fn_name} raised {type(exc).__name__}'
        out.append(d)
    return out


def node_status(diagnostics: list, rule_ids) -> str | None:
    """Worst status over a node's rules; None when it names no rules."""
    ids = [r for r in rule_ids or [] if isinstance(r, str)]
    if not ids:
        return None
    mine = [d for d in diagnostics if d['rule'] in ids]
    if any(d['status'] in ('fail', 'error') and d['level'] == 'error' for d in mine):
        return 'fails'
    if any(d['status'] in ('fail', 'error') and d['level'] == 'warning' for d in mine):
        return 'warns'
    if any(d['status'] == 'not-run' for d in mine) or len(mine) < len(ids):
        return 'not-run'
    return 'passes'
