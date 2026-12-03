"""Read-only docs tools for Grok and the local MCP bridge (roadmap 0023): docs_list, docs_get, docs_query, docs_status.

Each call names a document in the CADSI data folder. The model's own class must allow connector-grok (doc_class), and
the docs tree is read under the connector-grok profile (public and internal, never confidential; steve_docs.policy).
A hidden node reads exactly like a missing one. Errors never repeat the docs build's messages, because those can name
hidden nodes. There are no write tools.
"""
import re
import sys
from pathlib import Path

from steve_desktop import doc_class
from steve_desktop.paths import RESOURCE_ROOT

DOC_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$')
PROFILE = 'connector-grok'
# Profiles a tool may export under: none above internal, so nothing confidential reaches Grok or its exports (D3).
EXPORT_PROFILES = ('connector-grok', 'access-site', 'share-coworker')
ROOTS_FILE = 'docs-roots.json'     # {"name": "/abs/folder"} in the CADSI library folder: the owner's named roots, never in a project
OUT_NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')


def _connector():
    folder = RESOURCE_ROOT / 'tools' / 'steve-docs'
    if folder.is_dir() and str(folder) not in sys.path:
        sys.path.insert(0, str(folder))
    from steve_docs import connector
    return connector


def data_folder(folder, project=None) -> Path:
    server = getattr(project, 'server', None)
    base = Path(getattr(server, 'folder', None) or folder).resolve()
    if (base / 'project.steve').is_file() and base.parent.name == 'documents':
        base = base.parent.parent
    return base


def _document(base: Path, document_id: str):
    if not isinstance(document_id, str) or not DOC_ID.match(document_id) or '..' in document_id:
        return None, {'error': 'Name a document id from this CAD SI library.'}
    folder = base / 'documents' / document_id
    if not (folder / 'project.steve').is_file():
        return None, {'error': f'No document {document_id!r} in this CAD SI library.'}
    state = doc_class.read_state(folder)
    if state is None or not doc_class.allows(doc_class.document_class(state), PROFILE):
        return None, {'error': doc_class.refusal(state)}
    if not (folder / 'docs').is_dir():
        return None, {'error': 'This document has no docs.'}
    return folder, None


def _call(base, document_id, name, *args, **kwargs):
    folder, error = _document(base, document_id)
    if error:
        return error
    try:
        result = getattr(_connector(), name)(folder, *args, **kwargs)
    except ImportError:
        return {'error': 'The steve-docs tools are not part of this install.'}
    except ValueError:      # DocsError / DocsErrors: the message may name hidden nodes, so it stays local
        return {'error': 'The docs for this document do not build; open them in CAD SI to see the problems.'}
    return {'document_id': document_id, **result}


def named_root(base, name):
    """Folder for a named root from the owner's local docs-roots.json; None when it is not configured (fail closed)."""
    import json
    try:
        roots = json.loads((base / ROOTS_FILE).read_text(encoding='utf-8'))
        folder = Path(roots[name]).expanduser()
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return folder if folder.is_absolute() and folder.is_dir() else None


def _export(base, document_id, profile, out=None, root=None):
    if profile not in EXPORT_PROFILES:
        return {'error': 'Choose a profile: ' + ', '.join(EXPORT_PROFILES) + '.'}
    folder, error = _document(base, document_id)
    if error:
        return error
    if out is not None and (not isinstance(out, str) or not OUT_NAME.match(out) or '..' in out):
        return {'error': 'Name the export folder with letters, digits, dot, dash or underscore only.'}
    try:
        _connector()
        from steve_docs import export_tree as tree
        if out is None:
            manifest, _, _ = tree.plan(folder, profile)
            return {'document_id': document_id, 'manifest': manifest}
        top = named_root(base, root) if isinstance(root, str) and OUT_NAME.match(root) else None
        if top is None:
            return {'error': 'Name a configured root (docs-roots.json in the CAD SI library); no path is accepted.'}
        target = top / 'docs-tree' / document_id / out
        result = tree.export_tree(folder, target, profile)
    except ImportError:
        return {'error': 'The steve-docs tools are not part of this install.'}
    except ValueError:
        return {'error': 'The docs for this document cannot be exported; open them in CAD SI to see the problems.'}
    return {'document_id': document_id, 'written': result['written'], 'folder': f'{root}:docs-tree/{document_id}/{out}',
            'manifest': result['manifest']}


def docs_tools(folder, project=None) -> list:
    base = data_folder(folder, project)

    def docs_list(document_id: str, type: str | None = None, tag: str | None = None, meta: dict | None = None) -> dict:
        """List a document's doc nodes (id, type, title, parent, status, class, tags), optionally filtered by type, tag or meta values. Read only."""
        return _call(base, document_id, 'docs_list', type=type, tag=tag, meta=meta)

    def docs_get(document_id: str, id: str) -> dict:
        """Read one doc node: front matter, resolved Markdown, links, backlinks and pin status. Read only."""
        return _call(base, document_id, 'docs_get', id)

    def docs_query(document_id: str, where: dict | None = None, text: str | None = None) -> dict:
        """Find doc nodes by type/tag/status/class/meta.<key> equality and optional text search. document_id 'all' searches every document. Read only."""
        if document_id == 'all':
            hits = []
            for folder in sorted((base / 'documents').glob('*/docs')):
                result = _call(base, folder.parent.name, 'docs_query', where=where, text=text)
                hits += [{'document_id': folder.parent.name, **m} for m in result.get('matches', [])]
            return {'document_id': 'all', 'matches': hits}
        return _call(base, document_id, 'docs_query', where=where, text=text)

    def docs_status(document_id: str) -> dict:
        """Counts and lists of stale, contradicted and unchecked doc nodes (with why each stale one is stale). Read only."""
        return _call(base, document_id, 'docs_status')

    def docs_export_plan(document_id: str, profile: str = PROFILE) -> dict:
        """Dry run of an export tree: the manifest it would write (nodes, data, params, model, external refs, excluded counts). Writes nothing."""
        return _export(base, document_id, profile)

    def docs_export_tree(document_id: str, root: str, out: str, profile: str = PROFILE) -> dict:
        """Write the export tree for a profile (at most internal) into the CADSI library's exports/docs-tree/<document>/<out> folder and return its manifest. Never touches the docs themselves."""
        return _export(base, document_id, profile, out, root)

    return [docs_list, docs_get, docs_query, docs_status, docs_export_plan, docs_export_tree]
