"""Typed embed blocks. Each type validates its spec and always renders a static fallback.

A live viewer (for example the illumination three.js bundle) can later mount into
the <div data-steve-embed> by reading its data attributes; the fallback is what
the build guarantees. Blocks carry IDs only; the data stays in docs/data.
"""
from __future__ import annotations

import html
import re

from .errors import DocsError
from .refs import RedactedRef, fmt_number


def _table(head, rows):
    out = ['<table><thead><tr>' + ''.join(f'<th>{html.escape(h)}</th>' for h in head) + '</tr></thead><tbody>']
    for row in rows:
        out.append('<tr>' + ''.join(f'<td>{html.escape(str(c))}</td>' for c in row) + '</tr>')
    out.append('</tbody></table>')
    return ''.join(out)


def _dataset(ctx, spec, block, key='dataset'):
    ident = spec.get(key)
    ds = ctx.datasets.get(ident)
    if ds is None:
        raise DocsError(f'embed {spec.get("type")} names dataset {ident!r}, which does not exist', ctx.path, block.line)
    if ds.redacted:
        raise RedactedRef(f'embed {spec.get("type")} names redacted dataset {ident}; it cannot be rendered', ctx.path, block.line)
    return ds


def feature_table(ctx, spec, block):
    ids = spec.get('features')
    if not isinstance(ids, list) or not ids:
        raise DocsError('feature-table needs features: [ids]', ctx.path, block.line)
    rows = []
    for fid in ids:
        if fid not in ctx.facts.feature_ids:
            raise DocsError(f'feature-table names feature {fid!r}, which is not in revision {ctx.facts.revision.id}',
                            ctx.path, block.line)
        prefix = fid + '.'
        for key in sorted(k for k in ctx.facts.values if k.startswith(prefix)):
            fact = ctx.facts.values[key]
            if key.endswith(('.kind', '.edges', '.on')):
                continue
            rows.append((fid, key[len(prefix):], fmt_number(fact.value) + (' ' + fact.unit if fact.unit else ''), fact.source))
    return {'ids': ','.join(ids)}, _table(['Feature', 'Fact', 'Value', 'From'], rows)


def data_table(ctx, spec, block):
    ds = _dataset(ctx, spec, block)
    rows_path = spec.get('rows')
    if rows_path:
        try:
            rows = ds.get(rows_path)
        except KeyError:
            raise DocsError(f'data-table rows {rows_path!r} is not in dataset {ds.id}', ctx.path, block.line) from None
        if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
            raise DocsError('data-table rows must name a list of mappings', ctx.path, block.line)
        columns = spec.get('columns') or sorted({k for r in rows for k in r})
        for i, _ in enumerate(rows):
            for c in columns:
                if ds.is_redacted(f'{rows_path}.{i}.{c}'):
                    raise RedactedRef(f'data-table column {c} in {ds.id} is redacted', ctx.path, block.line)
        body = [[fmt_number(r.get(c, '')) for c in columns] for r in rows]
        return {'dataset': ds.id}, _table([str(c) for c in columns], body)
    fields = spec.get('fields') or ds.paths()
    rows = []
    for f in fields:
        if ds.is_redacted(f):
            if spec.get('fields'):
                raise RedactedRef(f'data-table field {f} in {ds.id} is redacted', ctx.path, block.line)
            continue  # listing every field quietly skips redacted ones
        try:
            value = ds.get(f)
        except KeyError:
            raise DocsError(f'data-table field {f!r} is not in dataset {ds.id}', ctx.path, block.line) from None
        unit = ds.units.get(f)
        rows.append((f, fmt_number(value) + (' ' + unit if unit else '')))
    return {'dataset': ds.id}, _table(['Field', 'Value'], rows)


def model_view(ctx, spec, block):
    g = ctx.facts.revision.geometry
    b = g.get('bounds') or [0, 0, 0, 0, 0, 0]
    x0, x1, y0, y1, z0, z1 = b
    w, h = x1 - x0, y1 - y0
    pad = max(w, h) * 0.06 or 1
    top = [e for e in g.get('edges', []) if e.get('type') == 'CIRCLE' and abs(e['center'][2] - z1) < 1e-6]
    circles = ''.join(
        f'<circle cx="{e["center"][0]:.3f}" cy="{-e["center"][1]:.3f}" r="{e["radius"]:.3f}" class="edge"/>'
        for e in top)
    svg = (f'<svg class="topview" viewBox="{x0 - pad:.3f} {-y1 - pad:.3f} {w + 2 * pad:.3f} {h + 2 * pad:.3f}" '
           f'role="img" aria-label="Top view outline with circular edges">'
           f'<rect x="{x0:.3f}" y="{-y1:.3f}" width="{w:.3f}" height="{h:.3f}" class="outline"/>{circles}</svg>')
    size = g.get('size') or [w, h, z1 - z0]
    table = _table(['Size X', 'Size Y', 'Size Z', 'Volume'],
                   [(fmt_number(size[0]) + ' mm', fmt_number(size[1]) + ' mm', fmt_number(size[2]) + ' mm',
                     fmt_number(round(g.get('volume', 0), 1)) + ' mm³')])
    note = '<p class="fallback-note">Static fallback: top-view outline (bounding box and circular edges on the top face) and sizes.</p>'
    return {'revision': ctx.facts.revision.id, 'view': str(spec.get('view', 'iso'))}, svg + table + note


def illumination_view(ctx, spec, block):
    ds = _dataset(ctx, spec, block)
    case = spec.get('case')
    cases = ds.values.get('cases') if isinstance(ds.values.get('cases'), dict) else None
    if not case or cases is None or case not in cases:
        raise DocsError(f'illumination-view case {case!r} is not in {ds.id}.cases', ctx.path, block.line)
    rows = []
    for key, value in sorted(cases[case].items()):
        if ds.is_redacted(f'cases.{case}.{key}'):
            raise RedactedRef(f'illumination-view field {key} is redacted', ctx.path, block.line)
        rows.append((key, fmt_number(value)))
    data = {'dataset': ds.id, 'case': case}
    view = spec.get('view')
    if view is not None:
        # 0030: the live viewer is named by reference only (docs/embeds/<view>/); the share site mounts it, nothing else does.
        if not isinstance(view, str) or not re.fullmatch(r'[a-z][a-z0-9-]{0,40}', view):
            raise DocsError(f'illumination-view view {view!r} must be a lowercase name such as illumination-v1', ctx.path, block.line)
        data['view'] = view
    return data, _table(['Result', 'Value'], rows)


TYPES = {
    'feature-table': feature_table,
    'data-table': data_table,
    'model-view': model_view,
    'illumination-view': illumination_view,
}


def render_embed(ctx, block):
    spec = block.attrs
    kind = spec.get('type')
    if kind not in TYPES:
        raise DocsError(f'unknown embed type {kind!r} (known: {", ".join(sorted(TYPES))})', ctx.path, block.line)
    data, fallback = TYPES[kind](ctx, spec, block)
    attrs = ' '.join(f'data-{html.escape(k)}="{html.escape(str(v))}"' for k, v in sorted(data.items()))
    caption = spec.get('caption')
    cap = f'<figcaption>{html.escape(str(caption))}</figcaption>' if caption else ''
    return (f'<figure class="embed" data-steve-embed="{html.escape(kind)}" {attrs}>{cap}'
            f'<div class="fallback">{fallback}</div></figure>')
