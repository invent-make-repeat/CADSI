"""Protected human statements: rendered verbatim, never edited, checked when a check is named."""
from __future__ import annotations

from dataclasses import dataclass

from .errors import DocsError

HOLDS, CONTRADICTED, UNCHECKED = 'holds', 'contradicted', 'unchecked'


@dataclass
class StatementResult:
    id: str
    node: str
    author: str
    status: str
    check: str | None
    text: str
    line: int


def evaluate(node, checks, resolver):
    results = []
    def getter(key):
        return resolver.lookup(key, allow_redacted=True, path=node.path).value
    for block in node.blocks('human'):
        name = block.attrs.get('check') or None
        status = UNCHECKED
        if name:
            fn = checks.get(name)
            if fn is None:
                raise DocsError(f'human statement {block.attrs.get("id")} names check {name!r}, '
                                f'which docs/checks.py does not define (known: {", ".join(sorted(checks)) or "none"})',
                                node.path, block.line)
            try:
                value = fn(getter)
            except DocsError as exc:
                raise DocsError(f'check {name} for {block.attrs.get("id")}: {exc.message}', node.path, block.line) from None
            except Exception as exc:
                raise DocsError(f'check {name} for {block.attrs.get("id")} raised {type(exc).__name__}: {exc}',
                                node.path, block.line) from None
            if not isinstance(value, bool):
                raise DocsError(f'check {name} must return True or False, not {type(value).__name__}', node.path, block.line)
            status = HOLDS if value else CONTRADICTED
        results.append(StatementResult(block.attrs.get('id', ''), node.id, block.attrs.get('author', ''),
                                       status, name, block.text, block.line))
    return results
