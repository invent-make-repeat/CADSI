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
    'superseded': ('bar', 'purple', 'Superseded'),
    'holds': ('circle', 'blue', 'Holds'),
    'contradicted': ('octagon', 'orange', 'Contradicted'),
    'unchecked': ('square', 'purple', 'Unchecked'),
    'rule-fails': ('octagon', 'orange', 'Rule fails'),
    'rule-warns': ('hexagon', 'yellow', 'Rule warning'),
    'rule-not-run': ('square', 'purple', 'Rule not run'),
    'rule-passes': ('circle', 'blue', 'Rules pass'),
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
    'hexagon': '<path d="M4.5 1.5 H11.5 L15 8 L11.5 14.5 H4.5 L1 8 Z"/>',
    'square': '<rect x="2" y="2" width="12" height="12"/>',
    # A flat bar: "replaced", read with its label (Superseded by ...).
    'bar': '<rect x="1" y="5.5" width="14" height="5" rx="1"/>',
}
TYPE_LABEL = {'design': 'Design', 'component': 'Part', 'feature': 'Feature', 'analysis': 'Analysis', 'study': 'Study', 'record': 'Record'}
COLOURS = {'blue': '#0072B2', 'orange': '#E69F00', 'yellow': '#F0E442', 'purple': '#7B5EA7'}

CSS = """
@font-face{font-family:'Inter Variable';font-weight:100 900;font-display:swap;src:url(../fonts/inter-latin.woff2) format('woff2')}
:root{--blue:#0072B2;--orange:#E69F00;--yellow:#F0E442;--purple:#7B5EA7;--ink:#eef1f2;--muted:#7d878d;--soft:#b4bcc0;--line:rgb(255 255 255/.085);--bg:#0c0e10;--panel:#121518;--raised:#171b1f;--hover:#1d2226;--sel:rgb(83 182 255/.16)}
*{box-sizing:border-box}body{margin:0;font:12.5px/1.5 'Inter Variable','Inter',ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--bg);-webkit-font-smoothing:antialiased}
a{color:inherit}
header.top{display:flex;gap:12px;align-items:center;height:40px;padding:0 12px;background:var(--panel);border-bottom:1px solid var(--line)}
header.top .brand{font-weight:700;font-size:12.5px;letter-spacing:.02em}header.top .rev{color:var(--muted);font-size:11.5px}
header.top .ro{margin-left:auto;padding:1px 8px;border:1px solid var(--purple);border-radius:999px;font-size:10.5px;color:#d9c6f5}
html.embed header.top .ro{display:none}
.layout{display:grid;grid-template-columns:264px minmax(0,1fr) 360px;gap:0;min-height:calc(100vh - 40px)}
nav.tree{background:var(--panel);border-right:1px solid var(--line);padding:8px 6px;font-size:12.5px}
nav.tree ul{list-style:none;margin:0;padding-left:14px}nav.tree>ul{padding-left:0}
nav.tree a{color:var(--ink);text-decoration:none;display:flex;gap:6px;align-items:center;min-height:27px;padding:0 6px;border-radius:6px}
nav.tree a:hover{background:var(--hover)}
nav.tree a.here{background:var(--sel);font-weight:600;box-shadow:inset 2px 0 0 #53b6ff}nav.tree .type{color:var(--muted);font-size:9.5px;font-weight:600;letter-spacing:.09em;text-transform:uppercase}
main{padding:20px 28px;max-width:860px}main h1{margin:0 0 4px;font-size:22px;letter-spacing:-.01em}main .kind{color:var(--muted);font-size:9.5px;font-weight:600;text-transform:uppercase;letter-spacing:.09em}
section.sec{margin:22px 0}section.sec h2{font-size:14px;border-bottom:1px solid var(--line);padding-bottom:4px}
.generated{position:relative}.generated .who{font-size:11px;color:var(--muted)}
.human{border-left:4px solid var(--purple);background:var(--raised);padding:8px 12px;margin:10px 0;border-radius:0 6px 6px 0}
.human .meta{font-size:11px;color:var(--muted);display:flex;gap:10px;align-items:center;flex-wrap:wrap}
aside.summary{background:var(--panel);border-left:1px solid var(--line);padding:16px}aside.summary h3{margin:0 0 8px;font-size:9.5px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
aside.summary ul.because{margin:0 0 12px;padding-left:18px;color:var(--soft)}aside.summary dl{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;margin:0 0 12px}aside.summary dt{color:var(--muted)}aside.summary dd{margin:0;font-weight:600}
.mark{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;white-space:nowrap}.mark svg{width:14px;height:14px;stroke:#0c0e10;stroke-width:1.2}
.mark.blue svg{fill:var(--blue)}.mark.orange svg{fill:var(--orange)}.mark.yellow svg{fill:var(--yellow)}.mark.purple svg{fill:var(--purple)}
figure.embed{margin:12px 0;background:var(--raised);border:1px solid var(--line);border-radius:6px;padding:10px}figure.embed figcaption{font-weight:600;margin-bottom:6px}
table{border-collapse:collapse;width:100%;font-size:12px}th,td{border-bottom:1px solid var(--line);padding:4px 6px;text-align:left}th{background:var(--hover)}
svg.topview{width:100%;max-height:220px;background:#0f1214}svg.topview .outline{fill:rgb(0 114 178/.18);stroke:var(--blue);stroke-width:.6}svg.topview .edge{fill:#0f1214;stroke:var(--soft);stroke-width:.5}
.fallback-note{font-size:11px;color:var(--muted)}.legend{font-size:11px;color:var(--muted);display:flex;flex-wrap:wrap;gap:8px 14px;margin-top:14px}
footer{font-size:11px;color:var(--muted);padding:14px 28px;border-top:1px solid var(--line);background:var(--panel)}
html.embed .layout{grid-template-columns:264px minmax(0,1fr)}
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


def because(pin):
    """Why a stale node is stale (0027): the anchors whose geometry changed, as text with the stale marker's shape."""
    items = pin.get('stale_because') or []
    if not items:
        return ''
    return ('<h3>Stale because</h3><ul class="because">' + ''.join(f'<li>{html.escape(i["reason"])}</li>' for i in items) + '</ul>')


def linked(summary, nodes):
    """Superseded-by and backlinks (0021), computed at build; hidden nodes are already absent."""
    out = ''
    by = [i for i in summary.get('superseded_by') or [] if i in nodes]
    if by:
        names = ', '.join(f'<a href="{i}.html">{html.escape(nodes[i].title)}</a>' for i in by)
        out += f'<p>{mark("superseded")} by {names}</p>'
    back = [b for b in summary.get('backlinks') or [] if b['from'] in nodes]
    if back:
        out += ('<h3>Linked from</h3><ul class="because">' + ''.join(
            f'<li><a href="{b["from"]}.html">{html.escape(nodes[b["from"]].title)}</a> '
            f'<span class="kind">{html.escape(b["kind"])}</span></li>' for b in back) + '</ul>')
    return out


def rules_block(node_id, report):
    """Rule status for a node (0028): one marker, then each rule that did not pass, as text."""
    status = report.get('rule_status', {}).get(node_id)
    if not status:
        return ''
    return f'<h3>Rules</h3><p>{mark("rule-" + status)}</p>'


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
             f'{because(pin)}{linked(summary, ctx.nodes)}{rules_block(node.id, report)}<h3>Pin</h3><dl><dt>Pinned</dt><dd>{html.escape(pin["pinned_revision"] or "none")}</dd>'
             f'<dt>Current</dt><dd>{html.escape(ctx.facts.revision.id)}</dd><dt>Hash</dt><dd>{html.escape(pin["hash"])}</dd></dl>'
             f'{legend()}</aside>')
    rev = ctx.facts.revision
    title = html.escape(node.title)
    design = html.escape(rev.document.get('name', 'Design'))
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · {design}</title><link rel="stylesheet" href="style.css"></head>
<body><header class="top"><span class="brand">{design}</span><span class="rev">Revision {html.escape(rev.id)} · {html.escape(rev.message)} · {html.escape(ctx.facts.values['rev.time'].value)}</span><span class="ro" title="This page cannot change the design">&#9673; Review only</span></header>
<div class="layout">{nav(ctx.nodes, ctx.root, node.id)}
<main data-layer="detail"><div class="kind">{html.escape(node.type)} · {html.escape(node.id)}</div><h1>{title}</h1>{''.join(body)}</main>
{aside}</div>
<footer>Built from CAD SI revision {html.escape(rev.id)}, geometry hash {html.escape(ctx.facts.values['rev.geometry_hash'].value)}. Numbers are resolved from the model and docs data at build time.</footer>
</body></html>
"""


def summary_json(report):
    return json.dumps({'revision': report['revision'], 'geometry_hash': report['geometry_hash'],
                       'nodes': report['summaries']}, indent=2, ensure_ascii=False, sort_keys=True) + '\n'
