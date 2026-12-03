"""Optional Python checks for human statements, and derived facts, from docs/checks.py.

    def holes_clear_m5(f):            # f('holes.measured.diameter') -> value
        return 5.5 <= f('holes.measured.diameter') <= 6.6
    CHECKS = {'holes_clear_m5': holes_clear_m5}
    FACTS = {'calc.min_edge_distance': (lambda f: ..., 'mm')}

docs/checks.py is your own code and runs with your permissions at build time.
Checks may read redacted values (they only return true or false). Derived facts
may not, because their values are rendered.
"""
from __future__ import annotations

import importlib.util
import itertools
import sys

from .errors import DocsError
from .project import Fact

_counter = itertools.count()
LEVELS = ('error', 'warning', 'info')


def severity_level(severity) -> str:
    """The closed level a pod severity maps to: error and warning stay; info and anything else (new_design, adapter) is info.
    The original value is kept in the diagnostic; an unknown severity is never an error."""
    return severity if severity in ('error', 'warning') else 'info'


def load_checks(path):
    if not path.is_file():
        return {}, {}
    spec = importlib.util.spec_from_file_location(f'steve_docs_checks_{next(_counter)}', path)
    module = importlib.util.module_from_spec(spec)
    previous = sys.dont_write_bytecode
    sys.dont_write_bytecode = True  # keep docs/ free of __pycache__
    try:
        spec.loader.exec_module(module)
    except Exception as exc:
        raise DocsError(f'docs/checks.py failed to load: {type(exc).__name__}: {exc}', path) from None
    finally:
        sys.dont_write_bytecode = previous
    rule_checks = getattr(module, 'RULE_CHECKS', {}) or {}
    if not isinstance(rule_checks, dict) or not all(callable(v) for v in rule_checks.values()):
        raise DocsError('RULE_CHECKS must map check names to functions', path)
    checks = getattr(module, 'CHECKS', {}) or {}
    facts = getattr(module, 'FACTS', {}) or {}
    if not isinstance(checks, dict) or not all(callable(v) for v in checks.values()):
        raise DocsError('CHECKS must map names to functions', path)
    checks = dict(checks)
    if not isinstance(facts, dict):
        raise DocsError('FACTS must map calc.<name> to (function, unit)', path)
    checks['__rule_checks__'] = rule_checks   # carried beside CHECKS; statements never name it
    return checks, facts


def compute_derived(facts_spec, resolver, path):
    """Evaluate FACTS in order; each sees base facts and the derived facts before it."""
    out = {}
    def getter(key):
        if key in out:
            return out[key].value
        return resolver.lookup(key, path=path).value
    for key, spec in facts_spec.items():
        if not key.startswith('calc.'):
            raise DocsError(f'derived fact {key!r} must be named calc.<name>', path)
        fn, unit = spec if isinstance(spec, tuple) else (spec, None)
        try:
            value = fn(getter)
        except DocsError:
            raise
        except Exception as exc:
            raise DocsError(f'derived fact {key} failed: {type(exc).__name__}: {exc}', path) from None
        out[key] = Fact(value, unit, 'docs/checks.py')
        resolver.derived[key] = out[key]
    return out
