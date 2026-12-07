import { accountKey } from '@/state/accountStorage';

/**
 * Where the Open page was last used: the Open prefs (view, sort and direction, kept since the sort fix) plus the folder
 * a file was last opened from. Kept per browser under the signed-in account's key, like the open tabs; an older copy
 * under the shared key is still read, so a saved sort carries over.
 */
export const OPEN_PREFS = 'steve-open-browser';

export type OpenPrefs = { view?: unknown; sort?: unknown; dir?: unknown; folder?: unknown };

export function readOpenPrefs(): OpenPrefs {
  try {
    const key = accountKey(OPEN_PREFS);
    const raw = localStorage.getItem(key) ?? (key === OPEN_PREFS ? null : localStorage.getItem(OPEN_PREFS));
    const saved = JSON.parse(raw || '{}') as unknown;
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as OpenPrefs : {};
  } catch { return {}; }
}

/** Merges a change into the stored prefs, so saving the sort keeps the folder and the other way round. */
export function writeOpenPrefs(patch: OpenPrefs) {
  const next = { ...readOpenPrefs(), ...patch };
  try { localStorage.setItem(accountKey(OPEN_PREFS), JSON.stringify(next)); } catch { /* Optional. */ }
}

/** The folder a file was last opened from; null for the top level (All documents) or nothing remembered. */
export function rememberedFolder(): string | null {
  const folder = readOpenPrefs().folder;
  return typeof folder === 'string' && folder ? folder : null;
}

export function rememberFolder(folder: string | null) {
  writeOpenPrefs({ folder });
}
