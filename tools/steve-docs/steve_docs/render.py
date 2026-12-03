"""Build-time HTML. Nothing resolves in the browser; pages ship resolved text.

Status markers are shape + label + colour from a colourblind-safe set
(blue, orange, yellow, purple). Red and green are never used.
"""
from __future__ import annotations

import html
import json

import markdown

from .embeds import render_embed

# status -> (shape, colour class, label)
MARKS = {
    'current': ('circle', 'blue', 'Current'),
    'moved': ('diamond', 'yellow', 'Revision moved, geometry same'),
    'stale': ('triangle', 'orange', 'Stale: geometry changed'),
    'unpinned': ('square', 'purple', 'Unpinned'),
    'holds': ('circle', 'blue', 'Holds'),
    'contradicted': ('octagon', 'orange', 'Contradicted'),
    'unchecked': ('square', 'purple', 'Unchecked'),
    'prose-current': ('circle', 'blue', 'Prose current'),
    'prose-out-of-date': ('triangle', 'orange', 'Prose out of date'),
    'prose-missing': ('square', 'purple', 'Prose not drafted'),
}
SHAPES = {
    'circle': '<circle cx="8" cy="8" r="6"/>',
    'triangle': '<path d="M8 1.5 L15 14.5 H1 Z"/>',
    'diamond': '<path d="M8 1 L15 8 L8 15 L1 8 Z"/>',
    # An octagon with an exclamation mark: "wrong", not just "out of date" (the triangle).
    'octagon': '<path d="M4.8 .8 H11.2 L15.2 4.8 V11.2 L11.2 15.2 H4.8 L.8 11.2 V4.8 Z"/>'
               '<path d="M8 4.2 V8.6 M8 10.9 V11.6" fill="none" stroke-width="1.9" stroke-linecap="round"/>',
    'square': '<rect x="2" y="2" width="12" height="12"/>',
}
TYPE_LABEL = {'design': 'Design', 'component': 'Part', 'feature': 'Feature', 'analysis': 'Analysis', 'study': 'Study', 'record': 'Record'}
COLOURS = {'blue': '#0072B2', 'orange': '#E69F00', 'yellow': '#F0E442', 'purple': '#7B5EA7'}

CSS = """
:root{--blue:#0072B2;--orange:#E69F00;--yellow:#F0E442;--purple:#7B5EA7;--ink:#1d2330;--muted:#5b6473;--line:#d9dee7;--bg:#f7f8fb}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
header.top{display:flex;gap:16px;align-items:center;padding:10px 20px;background:#fff;border-bottom:1px solid var(--line)}
header.top .brand{font-weight:700}header.top .rev{color:var(--muted);font-size:13px}
.layout{display:grid;grid-template-columns:240px minmax(0,1fr) 300px;gap:0;min-height:calc(100vh - 48px)}
nav.tree{background:#fff;border-right:1px solid var(--line);padding:14px 10px;font-size:14px}
nav.tree ul{list-style:none;margin:0;padding-left:14px}nav.tree>ul{padding-left:0}
nav.tree a{color:var(--ink);text-decoration:none;display:inline-flex;gap:6px;align-items:center;padding:2px 4px;border-radius:4px}
nav.tree a.here{background:#e8f1f8;font-weight:600}nav.tree .type{color:var(--muted);font-size:11px;text-transform:uppercase}
main{padding:20px 28px;max-width:860px}main h1{margin:0 0 4px}main .kind{color:var(--muted);font-size:13px;text-transform:uppercase;letter-spacing:.04em}
section.sec{margin:22px 0}section.sec h2{font-size:18px;border-bottom:1px solid var(--line);padding-bottom:4px}
.generated{position:relative}.generated .who{font-size:12px;color:var(--muted)}
.human{border-left:4px solid var(--purple);background:#fff;padding:8px 12px;margin:10px 0;border-radius:0 6px 6px 0}
.human .meta{font-size:12px;color:var(--muted);display:flex;gap:10px;align-items:center;flex-wrap:wrap}
aside.summary{background:#fff;border-left:1px solid var(--line);padding:16px}aside.summary h3{margin:0 0 8px;font-size:14px;text-transform:uppercase;color:var(--muted)}
aside.summary dl{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;margin:0 0 12px}aside.summary dt{color:var(--muted)}aside.summary dd{margin:0;font-weight:600}
.mark{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;white-space:nowrap}.mark svg{width:14px;height:14px;stroke:#1d2330;stroke-width:1.2}
.mark.blue svg{fill:var(--blue)}.mark.orange svg{fill:var(--orange)}.mark.yellow svg{fill:var(--yellow)}.mark.purple svg{fill:var(--purple)}
figure.embed{margin:12px 0;background:#fff;border:1px solid var(--line);border-radius:6px;padding:10px}figure.embed figcaption{font-weight:600;margin-bottom:6px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border-bottom:1px solid var(--line);padding:4px 6px;text-align:left}th{background:#f0f2f6}
svg.topview{width:100%;max-height:220px;background:#fbfcfe}svg.topview .outline{fill:#e8f1f8;stroke:var(--blue);stroke-width:.6}svg.topview .edge{fill:#fff;stroke:var(--ink);stroke-width:.5}
.fallback-note{font-size:12px;color:var(--muted)}.legend{font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:8px 14px;margin-top:14px}
footer{font-size:12px;color:var(--muted);padding:14px 28px;border-top:1px solid var(--line);background:#fff}
html.embed .layout{grid-template-columns:240px minmax(0,1fr)}
html.embed aside.summary{display:none}
html.embed main{max-width:none}
"""


def mark(status, label=None):
    shape, colour, text = MARKS[status]
    label = label or text
    return (f'<span class="mark {colour}" data-status="{status}"><svg viewBox="0 0 16 16" aria-hidden="true">'
            f'{SHAPES[shape]}</svg>{html.escape(label)}</span>')


def legend():
    keys = ['current', 'moved', 'stale', 'unpinned', 'holds', 'contradicted', 'unchecked']
    return '<div class="legend">' + ''.join(mark(k) for k in keys) + '</div>'


def md(text):
    # Escape raw HTML first; writer output and statements are text, not markup.
    return markdown.markdown(html.escape(text, quote=False), extensions=['tables'])


def nav(nodes, root, here):
    def item(slug):
        n = nodes[slug]
        kids = [c for c in sorted(n.children, key=lambda c: (nodes[c].type, nodes[c].title)) if not nodes[c].redacted]
        cls = ' class="here"' if slug == here else ''
        inner = ''.join(item(c) for c in kids)
        return (f'<li><a href="{slug}.html"{cls}><span class="type">{TYPE_LABEL[n.type]}</span>{html.escape(n.title)}</a>'
                + (f'<ul>{inner}</ul>' if inner else '') + '</li>')
    return f'<nav class="tree" data-gate="nav"><ul>{item(root.id)}</ul></nav>'


def page(ctx, node, report):
    r = ctx.resolver
    link = lambda n: f'<a href="{n.id}.html">{html.escape(n.title)}</a>'
    body = []
    statements = {s.id: s for s in report['statements'].get(node.id, [])}
    prose = report['prose'].get(node.id, {})
    for section in node.sections:
        parts = []
        for block in section.blocks:
            if block.kind == 'generated':
                text = r.resolve(block.text, node.path, block.line + 1, link=lambda n: f'[{n.title}]({n.id}.html)')
                state = prose.get(section.name, 'current')
                parts.append(f'<div class="generated" data-section="{html.escape(section.name)}">{md(text)}'
                             f'<div class="who">Drafted by {html.escape(block.attrs.get("writer", "?"))} from a saved directive. '
                             f'{mark("prose-" + state)}</div></div>')
            elif block.kind == 'human':
                s = statements[block.attrs['id']]
                check = f'check <code>{html.escape(s.check)}</code>' if s.check else 'no check'
                parts.append(f'<div class="human" data-statement="{html.escape(s.id)}">{md(block.text)}'
                             f'<div class="meta"><span>Human statement {html.escape(s.id)} by {html.escape(s.author)}; protected, never edited.</span>'
                             f'{mark(s.status)}<span>{check}</span></div></div>')
            elif block.kind == 'prose':
                text = r.resolve(block.text, node.path, block.line, link=lambda n: f'[{n.title}]({n.id}.html)')
                parts.append(f'<div class="prose">{md(text)}</div>')
            elif block.kind == 'embed':
                if block.attrs.get('redacted') is True:
                    continue
                ctx.path = node.path
                parts.append(render_embed(ctx, block))
        if parts:
            body.append(f'<section class="sec" id="{html.escape(section.name.lower())}"><h2>{html.escape(section.name)}</h2>{"".join(parts)}</section>')
    summary = report['summaries'][node.id]
    fields = ''.join(f'<dt>{html.escape(f["label"])}</dt><dd>{html.escape(f["value"])}</dd>' for f in summary['fields'])
    pin = report['pins'][node.id]
    aside = (f'<aside class="summary" data-layer="summary"><h3>Summary</h3>'
             f'<p>{mark(pin["status"])}</p><p>{html.escape(summary["sentence"])}</p><dl>{fields}</dl>'
             f'<h3>Pin</h3><dl><dt>Pinned</dt><dd>{html.escape(pin["pinned_revision"] or "none")}</dd>'
             f'<dt>Current</dt><dd>{html.escape(ctx.facts.revision.id)}</dd><dt>Hash</dt><dd>{html.escape(pin["hash"])}</dd></dl>'
             f'{legend()}</aside>')
    rev = ctx.facts.revision
    title = html.escape(node.title)
    design = html.escape(rev.document.get('name', 'Design'))
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · {design}</title><link rel="stylesheet" href="style.css"></head>
<body><header class="top"><span class="brand">{design}</span><span class="rev">Revision {html.escape(rev.id)} · {html.escape(rev.message)} · {html.escape(ctx.facts.values['rev.time'].value)}</span></header>
<div class="layout">{nav(ctx.nodes, ctx.root, node.id)}
<main data-layer="detail"><div class="kind">{html.escape(node.type)} · {html.escape(node.id)}</div><h1>{title}</h1>{''.join(body)}</main>
{aside}</div>
<footer>Built from STEVE revision {html.escape(rev.id)}, geometry hash {html.escape(ctx.facts.values['rev.geometry_hash'].value)}. Numbers are resolved from the model and docs data at build time.</footer>
</body></html>
"""


def summary_json(report):
    return json.dumps({'revision': report['revision'], 'geometry_hash': report['geometry_hash'],
                       'nodes': report['summaries']}, indent=2, ensure_ascii=False, sort_keys=True) + '\n'
