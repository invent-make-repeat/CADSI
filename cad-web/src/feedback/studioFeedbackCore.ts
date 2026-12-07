/**
 * Hosted CAD SI feedback (bug reports and enhancement suggestions): the plain parts, with no browser or store imports so
 * they can be tested directly (checks/studio_feedback_test.ts). The panel is dialogs in feedback/StudioFeedbackDialog.tsx,
 * the requests in feedback/studioFeedback.ts, and the Worker routes in studio-worker/src/feedback.ts.
 *
 * A report is a type (Bug or Enhancement), a title and a description. The page, document id, app build and browser can be
 * added automatically; nothing else is ever sent: never a design, its geometry, a file, a screenshot or an export.
 */
export type FeedbackType = 'bug' | 'enhancement';
export type FeedbackStatus = 'new' | 'approved' | 'declined';
export interface FeedbackContext { page?: string; document_id?: string; app_version?: string; browser?: string }
export interface FeedbackItem {
  id: string; type: FeedbackType; title: string; description: string; context: FeedbackContext; status: FeedbackStatus;
  created_at: string; approved_at: string | null; declined_at: string | null; taken_at: string | null;
  /** Only the owner's list says who wrote a report. */
  reporter?: string;
}
export interface FeedbackDraft { type: FeedbackType | ''; title: string; description: string }

export const TITLE_MAX = 120;
export const DESCRIPTION_MAX = 4000;
export const TYPE_LABEL: Record<FeedbackType, string> = { bug: 'Bug', enhancement: 'Enhancement' };
export const STATUS_LABEL: Record<FeedbackStatus, string> = { new: 'New', approved: 'Approved', declined: 'Declined' };
export const TYPES: FeedbackType[] = ['bug', 'enhancement'];
export const STATUSES: FeedbackStatus[] = ['new', 'approved', 'declined'];

/** Why a draft can't be sent yet (null when it can). */
export function draftProblem(draft: FeedbackDraft): string | null {
  if (!draft.type) return 'Choose Bug or Enhancement.';
  if (!draft.title.trim()) return 'Add a short title.';
  if (!draft.description.trim()) return 'Add a description.';
  if (draft.title.trim().length > TITLE_MAX) return `The title can be at most ${TITLE_MAX} characters.`;
  if (draft.description.trim().length > DESCRIPTION_MAX) return `The description can be at most ${DESCRIPTION_MAX} characters.`;
  return null;
}

const WORKSPACE_NAMES: Record<string, string> = { design: 'Design', simulate: 'Simulate', manufacture: 'Manufacture', electronics: 'Electronics' };
/** The page the person is on, in words: the workspace, and the document's name is left out on purpose (names can say a lot). */
export const pageName = (workspace: string | null | undefined, hasDocument: boolean): string =>
  `${WORKSPACE_NAMES[workspace ?? ''] ?? 'App'} workspace${hasDocument ? ', a document open' : ''}`;

/** The build id from the app's main script address ("/assets/main-AbC123.js" gives "build AbC123"). */
export function buildIdFromSrc(src: string | null | undefined): string | null {
  const match = /\/assets\/main-([A-Za-z0-9_-]+)\.js(?:$|\?)/.exec(src ?? '');
  return match ? `build ${match[1]}` : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The four optional strings, each only when there is a value. Anything that isn't a plain id is left out. */
export function buildContext(input: { page?: string | null; documentId?: string | null; appVersion?: string | null; browser?: string | null }): FeedbackContext {
  const out: FeedbackContext = {};
  if (input.page) out.page = input.page.slice(0, 160);
  if (input.documentId && UUID.test(input.documentId)) out.document_id = input.documentId.toLowerCase();
  if (input.appVersion) out.app_version = input.appVersion.slice(0, 60);
  if (input.browser) out.browser = input.browser.slice(0, 240);
  return out;
}

const CONTEXT_LABELS: [keyof FeedbackContext, string][] = [['page', 'Page'], ['document_id', 'Document id'], ['app_version', 'App version'], ['browser', 'Browser']];
/** What a report carries besides its text, as label and value, in a fixed order. */
export const contextLines = (context: FeedbackContext | null | undefined): [string, string][] =>
  CONTEXT_LABELS.filter(([key]) => !!context?.[key]).map(([key, label]) => [label, context![key]!]);

/** The line under a report: what became of it. */
export function statusNote(item: Pick<FeedbackItem, 'status' | 'taken_at'>): string {
  if (item.status === 'declined') return 'Declined';
  if (item.status === 'approved') return item.taken_at ? 'Approved · picked up for work' : 'Approved · waiting in the queue';
  return 'New · waiting for a decision';
}

/** Which actions the owner has on a report: Approve unless it is approved, Decline unless declined or already picked up. */
export const ownerActions = (item: Pick<FeedbackItem, 'status' | 'taken_at'>): { approve: boolean; decline: boolean } =>
  ({ approve: item.status !== 'approved', decline: item.status !== 'declined' && !item.taken_at });

export const shortDate = (iso: string | null | undefined): string => {
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(time) ? '' : new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
