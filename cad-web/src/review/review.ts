/**
 * Review | Edit, and the exports that are turned off.
 *
 * Folder share on cadsi.studio gives each person a role for the open document: owner, Editor or Reviewer (the Worker
 * answers GET /studio/access). Owner and Editor switch between Review and Edit with the top-bar toggle; a Reviewer is
 * always in Review. In Review every control that changes the model is removed (not merely disabled); viewing stays.
 * The right dock stays available: Inspector, source, history and the Bot guide open read-only (no Edit, Save,
 * run, restore or other model-write actions). canEdit() is false for everyone in Review, including an owner or Editor
 * who switched to it; every model-write entry point must check it. Comments are the exception: a Reviewer, and anyone
 * in Review mode, may add, reply, resolve, and edit or delete their own comments until someone else has replied
 * (reviewBlocksRequest lets those through; the server refuses anything else).

 *
 * Exports that take model data off the server are turned off for now. STEP keeps its menu items and buttons, disabled
 * (it may come back); every other export is hidden.
 */
import { create } from 'zustand';

/** Bound by watchReview to the app toast; left unset in unit tests. */
let notice: (title: string, detail: string) => void = () => {};
export const bindReviewNotice = (fn: (title: string, detail: string) => void) => { notice = fn; };

export type ShareRole = 'owner' | 'editor' | 'reviewer';
export type ReviewMode = 'review' | 'edit';
interface ReviewState { role: ShareRole; mode: ReviewMode; documentId: string | null; folder: string | null }

export const useReview = create<ReviewState>(() => ({ role: 'owner', mode: 'edit', documentId: null, folder: null }));

/** True while the model can't be changed from this app: Review mode, or a Reviewer. */
export const inReview = (state: ReviewState = useReview.getState()) => state.mode === 'review' || state.role === 'reviewer';
export const useInReview = () => useReview((state) => inReview(state));

/** False in Review for everyone (a Reviewer, and an owner or Editor who switched to Review). The one guard for write entry points. */
export const canEdit = (state: ReviewState = useReview.getState()) => !inReview(state);
export const useCanEdit = () => useReview((state) => canEdit(state));
export const REVIEW_EDIT_TITLE = 'Review mode';
export const REVIEW_EDIT_DETAIL = 'Switch to Edit to change the model.';
/** Opening a design's component file is in-context editing (the Editing pill and isolated component). */
export const isInContextEditPath = (path: string) => path.startsWith('components/');

/** Toasts and returns true when Review must block a change; callers should return immediately. */
export function refuseIfReviewing(detail = REVIEW_EDIT_DETAIL): boolean {
  if (canEdit()) return false;
  notice(REVIEW_EDIT_TITLE, detail);
  return true;
}

/** Owner and Editor may switch; a Reviewer stays in Review. */
export function setReviewMode(mode: ReviewMode) {
  if (mode === 'edit' && useReview.getState().role === 'reviewer') return;
  useReview.setState({ mode });
}

/** Asks the hosted Worker for this person's role for a document (or none open: owner of their own new work). */
export async function loadRole(documentId: string | null, hosted: boolean) {
  if (!hosted || !documentId) {
    useReview.setState((state) => ({ documentId, role: 'owner', mode: state.role === 'reviewer' ? 'edit' : state.mode }));
    return;
  }
  useReview.setState({ documentId });
  try {
    const response = await fetch(`/studio/access?document=${encodeURIComponent(documentId)}`, { cache: 'no-store' });
    if (!response.ok) return;
    const body = await response.json() as { role?: ShareRole };
    if (useReview.getState().documentId !== documentId) return;
    const role: ShareRole = body.role === 'reviewer' || body.role === 'editor' ? body.role : 'owner';
    useReview.setState((state) => ({ role, mode: role === 'reviewer' ? 'review' : state.role === 'reviewer' ? 'edit' : state.mode }));
  } catch { /* keep the current role; the server still decides */ }
}

/* ───────── What Review mode keeps ───────── */

const KEEP_PREFIXES = ['view.', 'tab.', 'workspace.', 'visibility.', 'sim.results.'];
const KEEP = new Set([
  'inspect.measure', 'inspect.section', 'inspect.zoomSelection', 'assemble.explode', 'assemble.openPart', 'design.animate',
  'motion.play', 'motion.pause', 'motion.check', 'drawing.fit', 'drawing.tab', 'export.drawing',
  'doc.open', 'doc.close', 'app.palette', 'app.settings', 'app.help', 'app.shortcuts', 'app.theme', 'app.fullscreen', 'app.browser',
]);

/** A command Review mode removes: everything except viewing, navigating and the (disabled) STEP exports. */
export const removedInReview = (id: string) => !KEEP.has(id) && !STEP_EXPORTS.has(id) && !KEEP_PREFIXES.some((prefix) => id.startsWith(prefix));

/** Context-menu rows (tree and viewport) kept in Review mode, by what they say: only rows that look or select. */
const REVIEW_MENU = /^(comment on |select|deselect|hide|show(?! in source)|isolate|zoom|fit|look at|measure|section|see[- ]through|make (all )?(opaque|see-through)|all opaque|opaque|open part|reveal|expand|collapse|open linked|go to|copy reference)/i;
export const keptInReviewMenu = (label: string) => REVIEW_MENU.test(label.trim());

/* ───────── Exports turned off ───────── */

/** STEP exports: shown, disabled. */
export const STEP_EXPORTS = new Set(['export.step', 'export.component', 'export.productDrawings', 'circuit.export.step']);
/** Every other export that takes model data, its source or a derived file off the server: hidden. */
export const EXPORTS_OFF = new Set([
  'export.3mf', 'export.stl', 'export.printSet', 'export.drawingPdf', 'export.drawings', 'export.image', 'export.source', 'export.project',
  'export.blend', 'blender.render', 'blender.open', 'circuit.export.fabrication', 'sheet.dxf', 'cam.post',
  'motion.exportGlb', 'motion.exportVideo', 'motion.exportSimulation', 'scene.render', 'doc.share', 'doc.carbon', 'doc.rmfg',
]);
export const EXPORT_OFF_REASON = 'Exporting from CAD SI is turned off for now. View the model here.';

/** A control that is not drawn at all now (a turned-off export, or a change in Review mode). */
export const commandRemoved = (id: string, review = inReview()) => EXPORTS_OFF.has(id) || (review && removedInReview(id));

/* ───────── The app's own net ───────── */

const VIEW_POSTS = [/^\/v1\/local\/context$/, /^\/v1\/builds(\/[^/]+\/cancel)?$/, /^\/v1\/documents\/[^/]+\/docs\/(build|open)$/, /^\/studio\//, /^\/v1\/auth\//, /^\/v1\/settings/];
const MODEL_CHANGES = /^\/v1\/(documents|folders|files|trash|imports|standard-parts|vendor-parts|decal-images|assistant|mcp-bridge)(\/|$)|^\/studio\/library\/sync$/;

/** In Review mode, a request that would change the model is refused before it is sent. */
export function reviewBlocksRequest(url: string, method = 'GET'): boolean {
  if (!inReview() || method === 'GET' || method === 'HEAD') return false;
  let path = url;
  try { path = new URL(url, 'http://x').pathname; } catch { /* keep as is */ }
  if (path === '/studio/library/sync') return true;
  // Private costs: every cost, grant, currency and Confidential Owner write is refused in Review, owners included.
  if (/^\/studio\/costs\//.test(path)) return true;
  if (VIEW_POSTS.some((re) => re.test(path))) return false;
  // Add, reply, resolve, edit and delete: the server allows only the author's own comment, and only until someone else has replied (except delete in Edit for an owner or Editor).
  if (/^\/v1\/documents\/[^/]+\/comments(\/[^/]+)?$/.test(path)) return false;
  return MODEL_CHANGES.test(path);
}

/* ───────── ?folder= (an invitation link) ───────── */

/** The folder an invitation link names, kept until the Open dialog shows it (after sign-in). */
export function takeFolderParam(): string | null {
  if (typeof location === 'undefined') return null;
  const params = new URLSearchParams(location.search);
  let folder = params.get('folder');
  // Kept for this tab, so a reload on the sign-in screen still opens it afterwards.
  if (!folder) { try { folder = sessionStorage.getItem('cadsi-open-folder'); } catch { folder = null; } }
  if (!folder || !/^[A-Za-z0-9_-]{1,80}$/.test(folder)) return null;
  try { sessionStorage.setItem('cadsi-open-folder', folder); } catch { /* private mode */ }
  params.delete('folder');
  const rest = params.toString();
  history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  useReview.setState({ folder });
  return folder;
}

/** The Open dialog showed the folder: forget it. */
export function folderShown() {
  useReview.setState({ folder: null });
  try { sessionStorage.removeItem('cadsi-open-folder'); } catch { /* private mode */ }
}
