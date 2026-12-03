"""CADSI params.py: top-level numeric scalars, `name = value  # unit description`. Read with ast, never executed."""
from __future__ import annotations

import ast
import re

COMMENT = re.compile(r'#\s*(?P<unit>\S+)?\s*(?P<text>.*)$')


def _number(node):
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        return node.value
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        inner = _number(node.operand)
        if inner is not None:
            return -inner if isinstance(node.op, ast.USub) else inner
    return None


def parse_params(text: str) -> dict:
    """{name: {value, unit, description, line}} for every top-level `name = <number>`; anything else is not a parameter."""
    try:
        tree = ast.parse(text or '')
    except SyntaxError:
        return {}
    lines = (text or '').splitlines()
    out = {}
    for stmt in tree.body:
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            value = _number(stmt.value)
            if value is None:
                continue
            line = lines[stmt.lineno - 1]
            m = COMMENT.search(line[stmt.end_col_offset:]) if '#' in line[stmt.end_col_offset:] else None
            out[stmt.targets[0].id] = {'value': value, 'unit': (m.group('unit') if m else None),
                                       'description': (m.group('text').strip() if m else ''), 'line': stmt.lineno}
    return out


def document_params(document: dict) -> tuple[str | None, dict]:
    """(params.py source, parsed) for a CADSI document; (None, {}) when it has no params.py."""
    files = document.get('files') or {}
    text = files.get('params.py')
    if isinstance(text, dict):
        text = text.get('content') or text.get('code')
    return (text, parse_params(text)) if isinstance(text, str) else (None, {})
