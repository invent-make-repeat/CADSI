"""Build the CAD SI manual from local guide pages and a STEVE Studio documentation checkout.

The modeling, assembly and drawing topics come from an upstream STEVE Studio docs
checkout when you pass --source. This fork's hosted product is CAD SI, not upstream STEVE.

Usage:
  python tools/build_help.py --source /path/to/studio-checkout [--revision <expected commit>]
  python tools/build_help.py --refresh   # rewrite local pages and product-name fixes in the existing manual; no checkout

Build-time dependencies: markdown-it-py and PyYAML. The app reads only JSON/images.
"""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlsplit

import yaml
from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'cad-web/public/help'
GROUPS = {'local': 'Getting started', 'design': 'Parts & modeling', 'assemblies': 'Assemblies & motion', 'drawing': 'Engineering drawings'}
ALIASES = {'/docs/': '/docs/local/start/', '/docs/start/': '/docs/local/start/',
           '/docs/start/first-part/': '/docs/local/first-part/', '/docs/collaborate/': '/docs/local/history/',
           '/docs/concepts/revisions-and-branches/': '/docs/local/history/', '/docs/steve/': '/docs/local/assistant/',
           '/docs/agents/': '/docs/local/assistant/', '/docs/reference/settings/': '/docs/local/settings/',
           '/docs/reference/keyboard-shortcuts/': '/docs/local/shortcuts/', '/docs/reference/commands/': '/docs/local/shortcuts/',
           '/docs/integrations/mcp-servers/': '/docs/local/settings/#tools--mcp',
           '/docs/library/': '/docs/local/agent-library/', '/docs/agent-library/': '/docs/local/agent-library/',
           '/docs/agent-tokens/': '/docs/local/agent-tokens/'}

LOCAL = {
    'start': ('CAD SI', 'Build, inspect, edit and export parts and designs.', '''
## Start with a part
Use **File → New part**, then sketch and add features, or open a part that is already in your library.
The model, its feature history and its Python source describe the same design.
Start with [your first part](/docs/local/first-part/) or browse the [modeling tools](/docs/design/features/).

## Work with an assembly
A **design** combines components, shared parameters and links to other saved documents.
Use the [assembly tools](/docs/assemblies/) to place components, add joints and inspect fit.
Linked documents use a specific saved revision, so changing a part doesn't silently change every assembly.

## Open a document or link a library part
**File → Open** is where you open a document to edit it.
**File → Libraries** lists library folders — ordinary folders you marked **Use as library**, including **Agent library** — and is how you link a part or design into the open design, at a chosen revision.
Files an agent uploads appear in **Agent library** after you use File, Open, or Libraries. See [Agent library](/docs/local/agent-library/).

## Inspect before exporting
Select faces and edges in the view. Use **Measure**, **Section analysis**, the Inspector and the feature history
to check the result. Create [engineering drawings](/docs/drawing/) when you need dimensions and manufacturing notes.
Export STEP for CAD exchange, STL or 3MF for printing, and PDF, SVG or DXF for drawings.

## Keep your work
**Ctrl+S** saves a document revision. **Save with message…** adds a note to the revision.
[Version history](/docs/local/history/) lets you inspect and restore earlier work.

## Sign in on cadsi.studio
The hosted app at cadsi.studio uses Cloudflare Access for sign-in. Email and a one-time code are not used.
After you sign in, you can [create agent tokens](/docs/local/agent-tokens/) in Settings, the account menu, or at /agent-tokens, and use your [Agent library](/docs/local/agent-library/).
'''),
    'first-part': ('Your first part', 'A plate with a hole, made with the human tools.', '''
## Create the plate
1. Choose **File → New part** and give the part a useful name.
2. Click **Sketch** and choose the **XY** plane.
3. Draw a closed rectangle. Use dimensions to set its width and depth.
4. Finish the sketch. Select it and click **Extrude**.
5. Set the distance to **6 mm**, then click **OK**.

## Add a hole
1. Select the plate's top face and click **Hole**.
2. Set the hole diameter and its position on the face.
3. Leave **Depth** empty for a through hole, or enter a depth for a blind hole, then click **OK**.
See [Hole](/docs/design/features/#hole) for the available fields.

## Inspect and change it
Use **Fit all** to frame the model. Select the plate or a face to inspect its dimensions and properties.
Select the feature in the history and choose **Edit** to change its inputs; **Cancel** discards an uncommitted preview.
Read [selection](/docs/design/selecting/) and [feature history](/docs/design/history/) for the detailed controls.

## Save and export
Press **Ctrl+S**. To describe a milestone, use **File → Save with message…**.
Choose **Export STEP** and select a destination.
Use **Download source** as well if you need to keep editing the feature-based model elsewhere.
'''),
    'agent-library': ('Agent library', 'STEP files an agent uploads become parts and designs you can open, edit and link.', '''
## How files arrive
An agent with a token for your account uploads files to your agent library. Only `.step` or `.stp` files become CAD documents. Other files stay in the library and are not converted.
External work always comes into CAD SI as STEP, so the app generates the part or design code from the solids. A STEP file is solids, not a feature tree from the other system.

## Parts and designs
A file with one solid becomes a **part**. A file with several solids becomes a **design** (an assembly) with one component per solid.

These documents appear in the **Agent library** folder — itself a library folder — the next time you use **File**, **Open**, or **Libraries**. You can open them and edit them. **File → Open** is the edit path. **File → Libraries** is how you link a library document into a design.

## Revisions and linked designs
A design can link a specific revision of a library part or design. That link stays on the pinned revision if the library document is updated later.

If an agent later replaces a file and you have not edited the document, CAD SI saves the replacement as a new revision. If you have made a real edit, the replacement waits until you choose **File → Take agent update**. Your edit stays in **Versions**.

## Tokens
Agents use a token you create. See [Agent tokens](/docs/local/agent-tokens/).
'''),
    'agent-tokens': ('Agent tokens', 'Create a token so an agent can upload to your library only.', '''
## Create, list and revoke
On cadsi.studio, while you are signed in with Cloudflare Access, open **Settings → Agent tokens**, choose **Agent tokens…** in the account menu, or go to **/agent-tokens**. There you can create, list and revoke tokens for your account. The token value is shown once, when you create it. Store it for the agent; CAD SI will not show it again.

## How an agent uses a token
The agent calls **/api/v1/agent** with an `Authorization: Bearer` token. That token can only list, read, upload and delete files in your agent library. It cannot reach another account's library, and it does not sign the agent into the CAD app.

If you create several tokens, they all share the same library. Revoking a token cuts off that access.

Uploaded `.step` and `.stp` files become documents in **Agent library** after you use File, Open, or Libraries. See [Agent library](/docs/local/agent-library/).
'''),
    'history': ('Save & version history', 'Inspect an earlier model or restore it without deleting later revisions.', '''
## Save a revision
**Ctrl+S** saves the name, source files and links. **Save with message…** also records a short description.
Geometry is attached only when it was built successfully from that revision's source. Saving unbuilt edits
does not attach an older model as if it were the new one.

## View an earlier revision
Open **Versions** with **Ctrl+Shift+H**. Select a revision, then choose **Source** to read its code or **View**
to show its saved model. The viewport banner identifies the revision being previewed. The Inspector reports
that model's dimensions, material and mass. **Back to current** returns to your current model.
**View** is unavailable when a revision has no matching saved geometry.

## Restore
Save or discard current edits before restoring. Select an earlier revision and choose **Restore** or **Make current**.
CAD SI saves it as a new revision. Later revisions remain in history, so you can restore them again.

## Agent updates
When an agent replaces a file in your [Agent library](/docs/local/agent-library/) and you have not edited that document, the replacement is saved as a new revision. If you have edited it, the replacement waits until you choose **File → Take agent update**. Your edit stays in **Versions**. A design that linked a specific revision stays on that pinned revision.

## Local scope
The history of a document is currently linear. Branching and merging are not implemented locally.
Document revision history is separate from the feature timeline and the source editor's undo history.
'''),
    'assistant': ('Work with CAD SI', 'Use the assistant alongside the CAD viewport.', '''
## Ask for a CAD change
Describe the geometry, units, constraints and intended result. Keep the relevant document open.
CAD SI can use the CAD tools to read, build, inspect, edit and export it. Ask for explicit inspection
of dimensions or clearances when they matter, and review the resulting model.
**Ctrl+Enter** sends a message; **Enter** inserts a new line. Use **Stop** to cancel a running response.

Agents can also add models as STEP files. Those arrive in your [Agent library](/docs/local/agent-library/), and CAD SI generates the part or design code.

## Show CAD SI an image
Paste with **Ctrl+V** in the message field, drop an image, or use **Attach images**.
Use **Attach the current view** to capture the CAD viewport. You can attach up to four images,
with or without a written message. Click a sent image to open it full size.

## Diagnose a failed request
When Settings includes a CAD SI diagnostics panel, it shows the failure's reference ID, original error details and
stack locations. **Copy diagnostics** copies the records for review. Failures from builds without logging cannot be recovered.

## Instructions, skills and memory
**Settings → Instructions** controls the system prompt, when that panel is available. **Skills** configures trusted instruction libraries.
**Memory** lets you review and edit notes available to CAD SI.
These guide future requests; they do not change an existing CAD document by themselves.

## Tools and services
Enable file/script tools and configure MCP servers in **Settings → Tools & MCP**, when that panel is available.
A remote service may ask you to authenticate with that service. Connecting a remote MCP server is optional and separate from signing in to cadsi.studio.
'''),
    'settings': ('Settings', 'Configure the workspace and, when available, the assistant.', '''
## Navigation and display
Open Settings with **Ctrl+,** or the gear in the top bar. **Navigation** controls view interaction.
**Display** controls the appearance of the workspace. **Code editor** controls editor behavior.

## Sign-in on cadsi.studio
The hosted app uses Cloudflare Access for sign-in. Email and a one-time code are not used.
Agent tokens are created, listed and revoked in **Settings → Agent tokens**, from the account menu, or at **/agent-tokens**. See [Agent tokens](/docs/local/agent-tokens/).

## Performance
**Performance** sets the shared CPU budget for CAD work, when that panel is available. The default is **80%**.
Warm workers reduce startup latency; each job runs in its own process and retires afterward.
Independent jobs and supported native geometry operations can run in parallel. A single build may still have
serial phases, so the CPU budget is a ceiling rather than a promised utilization level. Use **Stop build** to cancel.

## Tools & MCP
Configure local stdio or remote HTTP MCP servers in **Tools & MCP**, when that panel is available. Use the server's sign-in control when
authentication is required. A remote server's account is separate from your cadsi.studio sign-in.
Enable only the services and local capabilities you intend CAD SI to use.

## Instructions, skills and memory
Use **Instructions** for the system prompt and script settings, **Skills** for instruction libraries,
and **Memory** for CAD SI's notes, when those panels are available.
'''),
    'shortcuts': ('Commands & shortcuts', 'Find a tool by name and keep your hands on the keyboard.', '''
## Find any command
Press **Ctrl+K** to open the command palette. Search by a tool's name, such as **Fillet**, **Section analysis**,
**Save with message**, **Libraries**, or **Export drawing**. Unavailable commands explain what they need.
Press **?** to see the current keyboard shortcut reference inside the workspace.

| Action | Shortcut |
|---|---|
| Save | Ctrl+S |
| Open documents | Ctrl+O |
| Version history | Ctrl+Shift+H |
| Settings | Ctrl+, |
| Help | F1 |
| Assistant | Ctrl+I |
| Send a chat message | Ctrl+Enter |
| Extrude | E |
| Fillet | Shift+F |
| New sketch | Shift+S |

**File → Libraries** lists library folders and is the path for linking a library part or design into the open design. **File → Open** (**Ctrl+O**) is the path for opening a document to edit it. **File → Take agent update** appears when an agent file is waiting because you edited that document.

Single-letter modeling shortcuts do not run while typing in a text field. Sketching has its own tool shortcuts.
'''),
}

AGENT_LIBRARY_IN_ADD_COMPONENTS = '''

## Agent library
On cadsi.studio, files an agent uploads appear in the **Agent library** folder, which is itself a library folder. Only `.step` or `.stp` files become documents: one solid becomes a part, and several solids become a design with one component per solid. External work always comes in as STEP, so CAD SI generates the part or design code from the solids. **File → Open** is how you open those documents to edit them. **File → Libraries** is how you link one into a design, at a specific revision. See [Agent library](/docs/local/agent-library/).
'''

AGENT_LIBRARY_HTML = (
    '<h3 id="agent-library">Agent library</h3>\n'
    '<p>On cadsi.studio, files an agent uploads appear in the <strong>Agent library</strong> folder, which is itself a library folder. '
    'Only <code>.step</code> or <code>.stp</code> files become documents: one solid becomes a part, and several solids become a design '
    'with one component per solid. External work always comes in as STEP, so CAD SI generates the part or design code from the solids. '
    '<strong>File → Open</strong> is how you open those documents to edit them. <strong>File → Libraries</strong> is how you link one into a design, '
    'at a specific revision. See <a href="/docs/local/agent-library/">Agent library</a>.</p>\n'
)


def slug(text):
    return re.sub(r'[^\w\- ]', '', text.lower()).replace(' ', '-')


def adapt_imported_body(area, stem, body):
    """Adapt hosted-only Studio docs to this app, and use CAD SI as the product name in prose."""
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    body = re.sub(r'A \[share link\].*?its explodes too\.', '', body, flags=re.S)
    body = re.sub(r'\n- \[Circuit boards in designs\].*?(?=\n\n|\n- )', '', body, flags=re.S)
    body = re.sub(r'\n- \[Blender scenes\].*?(?=\n\n|\n- )', '', body, flags=re.S)
    body = body.replace(' **Share link…** at the bottom of the menu is described in [Collaborate](/docs/collaborate/).', '')
    body = body.replace('A library in a team workspace is there for everyone in the team. ', '')
    body = body.replace('Your browser downloads', 'Choose a local destination for').replace('your browser downloads', 'choose a local destination for')
    body = body.replace('remembered in this browser', 'remembered in this workspace').replace('stays chosen in this browser', 'stays chosen in this workspace')
    body = body.replace('drop it on STEVE.', 'drop it on CAD SI.')
    body = body.replace('you or STEVE write them', 'you or CAD SI write them')
    if stem == 'add-components' and '## Agent library' not in body:
        needle = "so they look there before making a new part."
        if needle in body:
            body = body.replace(needle, needle + AGENT_LIBRARY_IN_ADD_COMPONENTS, 1)
    if area == 'drawing' and stem == 'export':
        body = body.replace('2. The sheets open in a new tab, one page per sheet at its own paper size.\n3. Print at 100 %.',
            '2. The sheets open in a full-window preview inside CAD SI. Use the sheet arrows, zoom and **Fit sheet**.\n3. Choose **Save PDF**, then print that PDF at 100% in your PDF application. Close the preview to return to the model.')
        body = re.sub(r'\s*\(A model generated before PDFs existed.*?makes the PDF\.\)', '', body, flags=re.S)
        body = body.replace(' (or a circuit)', '').replace('Each document builds within your usual build limits, only when you click.', 'Documents build locally when you request the package.')
        body = re.sub(r'\nAn AI agent gets the same PDF.*?starting over\.\n', '\n', body, flags=re.S)
    return body


def replace_product_name_outside_code(html):
    """Replace leftover STEVE/Steve product names in prose, not in code samples or steve module names."""
    parts = re.split(r'(<pre[\s\S]*?</pre>|<code[\s\S]*?</code>)', html)
    out = []
    for part in parts:
        if part.startswith('<pre') or part.startswith('<code'):
            out.append(part)
        else:
            out.append(re.sub(r'\bSTEVE\b', 'CAD SI', re.sub(r'\bSteve\b', 'CAD SI', part)))
    return ''.join(out)


def patch_imported_page(page):
    html = replace_product_name_outside_code(page['html'])
    search = re.sub(r'\bSTEVE\b', 'CAD SI', re.sub(r'\bSteve\b', 'CAD SI', page['search']))
    if page['path'] == '/docs/assemblies/add-components/' and 'id="agent-library"' not in html:
        needle = 'so they look there before making a new part.</p>'
        if needle in html:
            html = html.replace(needle, needle + '\n' + AGENT_LIBRARY_HTML, 1)
            headings = page['headings']
            insert_at = next((i for i, h in enumerate(headings) if h['id'] == 'set-a-linked-documents-parameters'), len(headings))
            headings = headings[:insert_at] + [{'id': 'agent-library', 'title': 'Agent library', 'level': 3}] + headings[insert_at:]
            page['headings'] = headings
            search = search.replace(
                'so they look there before making a new part.',
                'so they look there before making a new part. Agent library ' + re.sub(r'<[^>]+>', '', AGENT_LIBRARY_HTML),
                1,
            )
    page['html'] = html
    page['search'] = search
    return page


def compile_pages(pages, site=None, source_root=None):
    known = {page['path'] for page in pages}
    md = MarkdownIt('commonmark', {'html': False}).enable('table')
    media = {}
    unresolved = set()
    for page in pages:
        tokens = md.parse(page.pop('body'))
        headings, used = [], {}
        for i, token in enumerate(tokens):
            if token.type == 'heading_open':
                title = tokens[i + 1].content.replace('`', '').replace('**', '')
                base = slug(title); n = used.get(base, 0); used[base] = n + 1
                identifier = base + (f'-{n}' if n else '')
                token.attrSet('id', identifier)
                headings.append({'id': identifier, 'title': title, 'level': int(token.tag[1:])})
            if not token.children:
                continue
            for child in token.children:
                if child.type == 'image':
                    original = child.attrGet('src')
                    if not page['file'] or urlsplit(original).scheme:
                        raise ValueError(f'Only bundled images are allowed: {original}')
                    asset = (page['file'].parent / unquote(original)).resolve()
                    if not asset.is_relative_to(site.resolve()) or not asset.is_file():
                        raise ValueError(f'Missing/outside documentation asset: {asset}')
                    digest = hashlib.sha256(asset.read_bytes()).hexdigest()
                    filename = digest[:20] + asset.suffix.lower()
                    shutil.copy2(asset, OUT / 'media' / filename)
                    child.attrSet('src', '/help/media/' + filename)
                    child.attrSet('loading', 'lazy')
                    media[filename] = {'source': str(asset.relative_to(site.resolve())), 'sha256': digest}
                if child.type == 'link_open':
                    href = child.attrGet('href') or ''
                    target = urlsplit(href)
                    path = target.path or page['path']
                    alias = ALIASES.get(path, path)
                    if path.startswith('/docs/') or href.startswith('#'):
                        normalized = alias + (('#' + target.fragment) if target.fragment and '#' not in alias else '')
                        if urlsplit(normalized).path in known:
                            child.attrSet('href', normalized)
                            continue
                    unresolved.add(href)
                    child.tag = 'span'; child.attrs = {'class': 'reference', 'title': href}
            spans = []
            for child in token.children:
                if child.type == 'link_open': spans.append(child.tag == 'span')
                elif child.type == 'link_close' and spans:
                    if spans.pop(): child.tag = 'span'
        page['html'] = md.renderer.render(tokens, md.options, {})
        page['search'] = ' '.join(t.content for t in tokens if t.type in ('inline', 'fence'))
        page['headings'] = headings
        file = page.pop('file')
        page['source'] = str(file.relative_to(source_root)).replace('\\', '/') if file else 'CAD SI local guide'
        page['source_sha256'] = hashlib.sha256(file.read_bytes()).hexdigest() if file else None
    return pages, media, unresolved


def local_pages():
    pages = []
    for order, (key, (title, description, body)) in enumerate(LOCAL.items()):
        pages.append(dict(path=f'/docs/local/{key}/', title=title, description=description, group=GROUPS['local'], order=order, body=body, file=None))
    return pages


def write_manual(pages, media, unresolved, sources_media=None):
    pages.sort(key=lambda p: (list(GROUPS.values()).index(p['group']) if p['group'] in GROUPS.values() else 99, p.get('order', 50), p['title']))
    result = {'version': 1, 'aliases': ALIASES, 'groups': list(GROUPS.values()), 'pages': pages}
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'content.json').write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
    media_out = sources_media if sources_media is not None else media
    (OUT / 'SOURCES.json').write_text(json.dumps({'pages': {p['path']: {'source': p['source'], 'sha256': p['source_sha256']} for p in pages}, 'media': media_out, 'plain_text_references': sorted(unresolved)}, indent=2), encoding='utf-8')
    print(f'Built {len(pages)} help pages and {len(media_out)} images; {len(unresolved)} unbundled references rendered as text.')


def refresh_existing():
    content_path = OUT / 'content.json'
    sources_path = OUT / 'SOURCES.json'
    result = json.loads(content_path.read_text(encoding='utf-8'))
    sources = json.loads(sources_path.read_text(encoding='utf-8'))
    compiled, _, local_unresolved = compile_pages(local_pages())
    imported = []
    unresolved = set(sources.get('plain_text_references', [])) | set(local_unresolved)
    for page in result['pages']:
        if page['path'].startswith('/docs/local/'):
            continue
        area = page['path'].split('/')[2] if page['path'].startswith('/docs/') else ''
        if area in GROUPS:
            page['group'] = GROUPS[area]
        imported.append(patch_imported_page(page))
    write_manual(compiled + imported, {}, unresolved, sources_media=sources.get('media', {}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, help='STEVE Studio documentation checkout')
    parser.add_argument('--revision', help='fail unless the checkout is at this commit')
    parser.add_argument('--refresh', action='store_true', help='update local pages and product-name fixes in the existing manual')
    args = parser.parse_args()
    if args.refresh:
        if args.source:
            raise ValueError('Use either --refresh or --source, not both.')
        refresh_existing()
        return
    if not args.source:
        raise SystemExit('Specify --source or --refresh.')
    if args.revision:
        revision = subprocess.run(['git', '-C', str(args.source), 'rev-parse', 'HEAD'], check=True, capture_output=True, text=True).stdout.strip()
        if revision != args.revision:
            raise ValueError(f'Expected Studio revision {args.revision}; this checkout is {revision}.')
    docs = args.source / 'docs/site/src/content/docs'
    site = args.source / 'docs/site/src'
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'media').mkdir(exist_ok=True)
    pages = local_pages()
    for area in ('design', 'assemblies', 'drawing'):
        for file in sorted((docs / area).glob('*.md')):
            if file.stem in ('blender-scenes', 'circuit-boards'):
                continue
            raw = file.read_text(encoding='utf-8')
            _, front, body = raw.split('---', 2)
            meta = yaml.safe_load(front)
            body = adapt_imported_body(area, file.stem, body)
            path = f'/docs/{area}/' + ('' if file.stem == 'index' else file.stem + '/')
            pages.append(dict(path=path, title=meta['title'], description=meta.get('description', ''), group=GROUPS[area], order=meta.get('sidebar', {}).get('order', 50), body=body, file=file))
    compiled, media, unresolved = compile_pages(pages, site=site, source_root=args.source)
    write_manual(compiled, media, unresolved)


if __name__ == '__main__':
    main()
