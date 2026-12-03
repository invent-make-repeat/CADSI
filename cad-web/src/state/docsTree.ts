/**
 * The project's /docs tree (tools/steve-docs), as the left browser shows it, and the in-app docs view it opens. A
 * project with no docs/ folder answers `present: false` and the browser draws nothing. The Inspector's Docs section reads this same store: `useDocs` holds the node list with each node's summary layer (`sentence`, `fields`),
 * `selected` (the node whose page is showing, or was last clicked) and `viewing` (the open docs view, if any).
 */
import { create } from 'zustand';
import { toast } from './store';

export type DocsStatus = 'current' | 'moved' | 'stale' | 'contradicted' | 'unchecked';

export interface DocsNode {
  id: string;
  title: string;
  type: 'design' | 'component' | 'feature' | 'analysis' | 'study' | 'record';
  parent: string | null;
  status: DocsStatus;
  statements: { id: string; status: string }[];
  prose: Record<string, string>;
  /** Pin state against the current revision: current, moved, stale or unpinned. */
  pin?: string;
  pinned_revision?: string | null;
  /** Why a stale node is stale: the anchors whose geometry changed (0027). */
  stale_because?: { anchor: string | null; reason: string }[];
  /** What the node documents: `design`, `body:<id>` or `feature:<id>`. */
  anchors?: string[];
  sentence: string;
  /** The node's Notes section (a recommendation or caution), if it has one. */
  note?: string;
  fields: { label: string; ref: string; value: string }[];
  /** Nodes that link here (0021), computed at build; never stored in the Markdown. */
  backlinks?: { from: string; kind: string }[];
  /** Nodes whose links.supersedes names this one; non-empty means the derived status superseded. */
  superseded_by?: string[];
}

export interface DocsTree {
  present: boolean;
  /** False when docs exist but the steve-docs tools are not part of this install. */
  available?: boolean;
  error?: string;
  revision?: string;
  nodes?: DocsNode[];
  redacted?: number;
  pages?: number;
}

/** The docs view in the main area: the page it opened on, and a counter that reloads it after a rebuild. */
export interface DocsViewing { documentId: string; page: string | null; nonce: number }

interface DocsState { documentId: string | null; tree: DocsTree | null; selected: string | null; busy: boolean; viewing: DocsViewing | null }

export const useDocs = create<DocsState>(() => ({ documentId: null, tree: null, selected: null, busy: false, viewing: null }));

export const siteUrl = (view: DocsViewing) => `/v1/documents/${view.documentId}/docs/site/${view.page ? `${view.page}.html` : 'index.html'}?v=${view.nonce}`;
export const closeDocsView = () => useDocs.setState({ viewing: null });

let latest = 0;
const base = (documentId: string) => `/v1/documents/${documentId}/docs`;

async function failure(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { detail?: string } | null;
  return body?.detail || `Docs request failed (${response.status}).`;
}

/** Reads the tree for a saved document; one small request, and `present: false` for a project without docs. */
export async function loadDocs(documentId: string | null) {
  const ticket = ++latest;
  if (!documentId) { useDocs.setState({ documentId: null, tree: null, selected: null, viewing: null }); return; }
  try {
    const response = await fetch(base(documentId));
    if (!response.ok || ticket !== latest) return;
    const tree = await response.json() as DocsTree;
    const same = useDocs.getState().documentId === documentId;
    useDocs.setState((state) => ({ documentId, tree, selected: same ? state.selected : null, viewing: same ? state.viewing : null }));
  } catch { if (ticket === latest) useDocs.setState({ tree: null }); }
}

export const selectDocsNode = (selected: string | null) => useDocs.setState({ selected });

/** Builds the standalone site again from the project's current revision, then refreshes the tree. */
export async function rebuildDocs(documentId: string) {
  if (useDocs.getState().busy) return;
  useDocs.setState({ busy: true });
  try {
    const response = await fetch(`${base(documentId)}/build`, { method: 'POST' });
    if (!response.ok) { toast('danger', 'Couldn’t build the docs', await failure(response)); return; }
    const tree = await response.json() as DocsTree;
    useDocs.setState((state) => ({ documentId, tree, viewing: state.viewing ? { ...state.viewing, page: state.selected, nonce: state.viewing.nonce + 1 } : null }));
    toast('success', 'Docs rebuilt', `${tree.pages ?? 0} page${tree.pages === 1 ? '' : 's'} from revision ${tree.revision ?? ''}.`);
  } catch (error) { toast('danger', 'Couldn’t build the docs', (error as Error).message); }
  finally { useDocs.setState({ busy: false }); }
}

/** Rebuilds, then shows a node's page (the design's front page without a node) in the docs view in the main area. */
export async function openDocsPage(documentId: string, node?: string) {
  selectDocsNode(node ?? null);
  try {
    const response = await fetch(`${base(documentId)}/build`, { method: 'POST' });
    if (!response.ok) { toast('danger', 'Couldn’t open the docs page', await failure(response)); return; }
    const tree = await response.json() as DocsTree;
    useDocs.setState((state) => ({ documentId, tree, viewing: { documentId, page: node ?? null, nonce: (state.viewing?.nonce ?? 0) + 1 } }));
  } catch (error) { toast('danger', 'Couldn’t open the docs page', (error as Error).message); }
}

/** The secondary way out: the same page in the OS default browser (the desktop opens the file the server built). */
export async function openDocsInBrowser(documentId: string, node: string | null) {
  try {
    const response = await fetch(`${base(documentId)}/open`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ node }) });
    if (!response.ok) toast('danger', 'Couldn’t open the docs page', await failure(response));
  } catch (error) { toast('danger', 'Couldn’t open the docs page', (error as Error).message); }
}
