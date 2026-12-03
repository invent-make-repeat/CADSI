"""The /docs tree in the left browser: lists a project's doc nodes and serves the built pages to the in-app docs view.

A project's docs live beside it as plain files (documents/<id>/docs/), built by tools/steve-docs. This module only
reads them through that package, writes the static site into the server's cache folder and serves it from there. A project without a
docs/ folder answers {present: false} after one directory check, and nothing here changes how CADSI works.
"""
import sys
import threading
from fastapi import HTTPException
from fastapi.responses import FileResponse
from steve_desktop.paths import RESOURCE_ROOT

# Worst first: what a node shows when several things are true of it.
SEVERITY = ('contradicted', 'stale', 'unchecked', 'moved', 'current')
TYPE_ORDER = {'design': 0, 'component': 1, 'feature': 2, 'analysis': 3, 'study': 4, 'record': 5}
PROSE = {'out-of-date': 'stale', 'missing': 'unchecked'}
BUILD = threading.Lock()
# What a built site holds. No scripts: the pages are static HTML and CSS, and the CSP below keeps it that way.
SITE_TYPES = {'.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml'}
SITE_HEADERS = {
    'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
}


def library():
    """steve_docs.build, or None where the tools folder is not shipped (the section then explains itself)."""
    folder = RESOURCE_ROOT / 'tools' / 'steve-docs'
    if folder.is_dir() and str(folder) not in sys.path:
        sys.path.insert(0, str(folder))
    try:
        from steve_docs import build
        return build
    except ImportError:
        return None


def node_status(pin, statements, prose, rule=None):
    found = {'unchecked' if pin == 'unpinned' else pin}
    found.update({'fails': 'contradicted', 'warns': 'unchecked'}[r] for r in [rule] if r in ('fails', 'warns'))
    found.update(s['status'] for s in statements if s['status'] != 'holds')
    found.update(PROSE[v] for v in prose.values() if v in PROSE)
    return next(s for s in SEVERITY if s in found)


def describe(report):
    """Flat node list (the tree is parent links) with one status each and the summary layer for a side panel."""
    nodes = []
    for nid, summary in report['summaries'].items():
        pin = report['pins'][nid]['status']
        statements = [{'id': s.id, 'status': s.status} for s in report['statements'].get(nid, [])]
        prose = report['prose'].get(nid, {})
        nodes.append({
            'id': nid, 'title': summary['title'], 'type': summary['type'], 'parent': summary['parent'],
            'status': node_status(pin, statements, prose, report.get('rule_status', {}).get(nid)), 'pin': pin,
            'rules': report.get('rule_status', {}).get(nid),
            'pinned_revision': report['pins'][nid].get('pinned_revision'), 'stale_because': report['pins'][nid].get('stale_because', []), 'anchors': summary.get('anchors', []), 'statements': statements, 'prose': prose,
            'sentence': summary['sentence'], 'note': summary.get('note', ''), 'fields': summary['fields'],
            'backlinks': summary.get('backlinks', []), 'superseded_by': summary.get('superseded_by', []),
        })
    nodes.sort(key=lambda n: (TYPE_ORDER.get(n['type'], 9), n['title'].lower()))
    return nodes


# The in-app Docs view is the owner's own screen on the owner's machine. It is not Grok, a share or an export;
# nothing it builds leaves the cache folder. Those paths use their own, stricter profiles (steve_docs.policy).
IN_APP = 'box-only'


def install(server):
    app = server.app

    def folders(document_id):
        project = server.project_for(document_id).folder
        return project, server.folder / 'cache' / 'docs' / document_id

    def listing(document_id, built=None):
        project, _ = folders(document_id)
        if not (project / 'docs').is_dir():
            return {'present': False}
        lib = built or library()
        if lib is None:
            return {'present': True, 'available': False, 'error': 'The steve-docs tools are not part of this install.'}
        try:
            report = lib.status(project, profile=IN_APP)
        except ValueError as exc:  # DocsError / DocsErrors: a broken doc reads like a compiler error.
            return {'present': True, 'available': True, 'error': str(exc), 'nodes': []}
        return {'present': True, 'available': True, 'revision': report['revision'], 'nodes': describe(report),
                'redacted': len(report['redacted_nodes'])}

    def build_site(document_id):
        project, out = folders(document_id)
        lib = library()
        if not (project / 'docs').is_dir():
            raise HTTPException(404, 'This project has no docs folder.')
        if lib is None:
            raise HTTPException(501, 'The steve-docs tools are not part of this install.')
        out.parent.mkdir(parents=True, exist_ok=True)
        with BUILD:
            try:
                report = lib.build(project, out, profile=IN_APP)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
        return out, report

    @app.get('/v1/documents/{document_id}/docs')
    def docs_tree(document_id: str):
        return listing(document_id)

    @app.post('/v1/documents/{document_id}/docs/build')
    def docs_build(document_id: str):
        _, report = build_site(document_id)
        return {**listing(document_id), 'pages': len(report['pages'])}

    @app.post('/v1/documents/{document_id}/docs/open')
    def docs_open(document_id: str, body: dict):
        """The secondary way out: rebuilds the site, then asks the desktop to open the node's page in the OS browser."""
        out, report = build_site(document_id)
        node = body.get('node') or None
        if node is not None and node not in report['pages']:
            raise HTTPException(404, 'No such docs page.')
        page = out / (f'{node}.html' if node else 'index.html')
        server.desktop_actions.put(('open-file', str(page)))
        return {'opened': page.name, 'pages': len(report['pages'])}

    @app.get('/v1/documents/{document_id}/docs/site/{path:path}')
    def docs_site(document_id: str, path: str):
        """A page of the built site, for the in-app docs view. Only files of this document's own cache/docs folder."""
        _, out = folders(document_id)
        page = (out / (path or 'index.html')).resolve()
        if out.resolve() not in page.parents or page.suffix not in SITE_TYPES or not page.is_file():
            raise HTTPException(404, 'No such docs page.')
        return FileResponse(page, media_type=SITE_TYPES[page.suffix], headers=SITE_HEADERS)
