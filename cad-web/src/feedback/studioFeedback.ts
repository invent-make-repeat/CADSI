/**
 * Hosted CAD SI feedback: sends a report, reads the list, and (for the workspace owner) approves or declines. Worker routes:
 * /studio/feedback (Worker + AuthStore only; never the CAD server). Approving only records the decision; the owner's agent
 * reads approved reports later. Not used in the desktop app, which has its own Feedback menu (feedback/feedback.ts).
 */
import { create } from 'zustand';
import { get, set, toast } from '@/state/store';
import {
  buildContext, buildIdFromSrc, draftProblem, pageName, type FeedbackContext, type FeedbackDraft, type FeedbackItem, type FeedbackStatus, type FeedbackType,
} from './studioFeedbackCore';

export type FeedbackTab = 'send' | 'reports';
interface State {
  tab: FeedbackTab;
  /** The workspace owner: sees every report and decides. Null until the first answer. */
  owner: boolean | null;
  reports: FeedbackItem[] | null;
  loading: boolean;
  error: string;
  typeFilter: FeedbackType | 'all';
  statusFilter: FeedbackStatus | 'all';
  /** Owner: reports still waiting for a decision (the toolbar icon's count). */
  waiting: number;
  /** A report id whose Approve or Decline is in flight. */
  deciding: string | null;
  /** The report being written (kept if the panel is closed and opened again). */
  draft: FeedbackDraft;
  withContext: boolean;
  sending: boolean;
  sendError: string;
}
const EMPTY_DRAFT: FeedbackDraft = { type: '', title: '', description: '' };
export const useStudioFeedback = create<State>(() => ({
  tab: 'send', owner: null, reports: null, loading: false, error: '', typeFilter: 'all', statusFilter: 'all', waiting: 0, deciding: null,
  draft: EMPTY_DRAFT, withContext: true, sending: false, sendError: '',
}));

const BASE = '/studio/feedback';
const jsonInit = { credentials: 'same-origin' as const, headers: { accept: 'application/json' } };

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...jsonInit, ...init, headers: { ...jsonInit.headers, ...(init.headers ?? {}) } });
  let body: { detail?: { message?: string } | string } | null = null;
  try { body = await response.json(); } catch { /* not JSON */ }
  if (!response.ok) {
    const detail = body?.detail;
    throw new Error(typeof detail === 'string' ? detail : detail?.message || `The request failed (${response.status}).`);
  }
  return body as T;
}

export function openStudioFeedback(tab: FeedbackTab = 'send') {
  useStudioFeedback.setState({ tab });
  set({ dialog: 'studioFeedback' });
}

/** Reads the list with the current filters (the Worker filters; a regular person's list is only their own). */
export async function refreshFeedback() {
  const { typeFilter, statusFilter } = useStudioFeedback.getState();
  const query = new URLSearchParams();
  if (typeFilter !== 'all') query.set('type', typeFilter);
  if (statusFilter !== 'all') query.set('status', statusFilter);
  useStudioFeedback.setState({ loading: true, error: '' });
  try {
    const answer = await request<{ owner: boolean; reports: FeedbackItem[] }>(query.size ? `${BASE}?${query}` : BASE);
    useStudioFeedback.setState({ owner: answer.owner, reports: answer.reports, loading: false });
    if (answer.owner && statusFilter === 'all' && typeFilter === 'all') useStudioFeedback.setState({ waiting: answer.reports.filter((item) => item.status === 'new').length });
  } catch (error) {
    useStudioFeedback.setState({ loading: false, error: error instanceof Error ? error.message : 'The reports couldn’t be read.' });
  }
}

/** The toolbar icon's count of reports waiting for the owner (nothing for anyone else). */
export async function refreshWaiting() {
  try {
    const answer = await request<{ owner: boolean; reports: FeedbackItem[] }>(`${BASE}?status=new`);
    useStudioFeedback.setState({ owner: answer.owner, waiting: answer.owner ? answer.reports.length : 0 });
  } catch { /* The icon just shows no count. */ }
}

/** The optional context, from what the app already knows about where the person is. No model data. */
export function currentContext(): FeedbackContext {
  const state = get();
  const script = typeof document === 'undefined' ? null : document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/main-"]')?.getAttribute('src');
  return buildContext({
    page: pageName(state.workspace, !!state.doc.open),
    documentId: state.doc.saved?.id ?? null,
    appVersion: buildIdFromSrc(script),
    browser: typeof navigator === 'undefined' ? null : navigator.userAgent,
  });
}

export async function sendFeedback(draft: FeedbackDraft & { type: FeedbackType }, includeContext: boolean): Promise<FeedbackItem> {
  const body = { type: draft.type, title: draft.title.trim(), description: draft.description.trim(), ...(includeContext ? { context: currentContext() } : {}) };
  const { report } = await request<{ report: FeedbackItem }>(BASE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return report;
}

/** Owner only. Records the decision and nothing else: no work starts, and nothing is sent anywhere. */
export async function decideFeedback(id: string, action: 'approve' | 'decline') {
  useStudioFeedback.setState({ deciding: id, error: '' });
  try {
    await request(`${BASE}/${id}/${action}`, { method: 'POST' });
    await refreshFeedback();
    if (useStudioFeedback.getState().typeFilter !== 'all' || useStudioFeedback.getState().statusFilter !== 'all') await refreshWaiting();
  } catch (error) {
    useStudioFeedback.setState({ error: error instanceof Error ? error.message : 'That didn’t work.' });
  } finally {
    useStudioFeedback.setState({ deciding: null });
  }
}

/** Sends the report being written: the one path for the panel's Send button and Enter. Says what is missing instead of doing nothing. */
export async function submitDraft(): Promise<boolean> {
  const { draft, withContext, sending } = useStudioFeedback.getState();
  if (sending) return false;
  const problem = draftProblem(draft);
  if (problem || !draft.type) { useStudioFeedback.setState({ sendError: problem ?? 'Choose Bug or Enhancement.' }); return false; }
  useStudioFeedback.setState({ sending: true, sendError: '' });
  try {
    await sendFeedback({ ...draft, type: draft.type }, withContext);
    toast('success', draft.type === 'bug' ? 'Bug report sent' : 'Enhancement sent', 'It’s in your reports, marked New until it’s reviewed.');
    useStudioFeedback.setState({ draft: EMPTY_DRAFT, tab: 'reports', typeFilter: 'all', statusFilter: 'all' });
    await refreshFeedback();
    return true;
  } catch (error) {
    useStudioFeedback.setState({ sendError: error instanceof Error ? error.message : 'The feedback couldn’t be sent.' });
    return false;
  } finally {
    useStudioFeedback.setState({ sending: false });
  }
}
