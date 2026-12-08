/**
 * What start-up may open, decided from the browser's own saved session (the tab list in localStorage).
 *
 * The tab list is the source of truth for "what was open": a session that ended with every tab closed stays empty, and a
 * closed document never comes back because something else remembered it (the latest document, or the server's one
 * shared "open document", which every window and device of a workspace writes to and which can be older than the close).
 * Pure functions, so the rules are tested without a browser (checks/session_startup_test.ts).
 */

/** The part of a tab that says whether its document can be reopened. */
export interface ResumableTab { key: string; id: string | null; buildId: string | null; stash: unknown }

export interface SavedSession<T> { tabs: T[]; activeTab: string | null }

/** The saved tab list; null when there is none (a first visit, other storage, an account that never opened anything) or it is corrupt. */
export function readSession<T>(storage: Pick<Storage, 'getItem'> | null, key: string): SavedSession<T> | null {
  try {
    const value = JSON.parse(storage?.getItem(key) || 'null') as { tabs?: unknown; activeTab?: unknown } | null;
    if (!value || !Array.isArray(value.tabs)) return null;
    return { tabs: value.tabs as T[], activeTab: typeof value.activeTab === 'string' ? value.activeTab : null };
  } catch { return null; }
}

const resumable = (tab: ResumableTab) => !!(tab.id || tab.buildId || tab.stash);

export type ResumePlan<T> =
  /** Reopen this tab. */
  | { kind: 'tab'; tab: T }
  /** A session existed and has nothing to reopen (every tab closed): start empty. */
  | { kind: 'empty' }
  /** No saved session at all: the caller may open the latest document, as a first visit does. */
  | { kind: 'latest' };

/** What start-up at the bare address reopens. Once a session has been saved, the latest document is never a fallback. */
export function planResume<T extends ResumableTab>(tabs: T[], activeTab: string | null, hadSession: boolean): ResumePlan<T> {
  const active = tabs.find((tab) => tab.key === activeTab);
  if (active && resumable(active)) return { kind: 'tab', tab: active };
  if (!hadSession) return { kind: 'latest' };
  // The active tab was lost or was only a placeholder: another tab of the same session, else nothing.
  const other = tabs.find(resumable);
  return other ? { kind: 'tab', tab: other } : { kind: 'empty' };
}

/**
 * Whether start-up may reopen the document the CAD server last held open (/v1/local/context). That memory belongs to the
 * desktop app, whose one window has no tab list of its own to go by. In the hosted app it is shared by every window and
 * device of the workspace and is only as fresh as the last window that wrote it, so it never overrides this browser's
 * session: an empty session stays empty, and tabs that were open stay what they were.
 */
export function mayRestoreServerContext(options: { hosted: boolean; hadSession: boolean; bareAddress: boolean }): boolean {
  return options.bareAddress && !options.hosted && !options.hadSession;
}

/** The address parameters that choose what opens (a document, a model, a new document, or an empty workspace). Anything else in the address (`ui=`, a shared-folder link, tracking tags) leaves the choice to the saved session. */
const CHOOSING = ['document', 'model', 'build', 'new', 'empty'];
export const addressChooses = (params: URLSearchParams) => CHOOSING.some((name) => params.has(name));
