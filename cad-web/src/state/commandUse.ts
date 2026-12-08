/**
 * Which commands this account used lately and which it pinned to the ribbon (shell/Ribbon.tsx's first group, the
 * command palette's Recent group, the phone's Recent row). Kept in this browser under the signed-in account
 * (accountKey), like the settings cache: another account on the same browser never sees them.
 */
import { create } from 'zustand';
import { accountKey } from '@/state/accountStorage';
import { countsAsRecent } from '@/ribbonMenus';

const KEY = 'cadsi-command-use';
/** How many recent commands are remembered; the ribbon shows a few of them. */
export const RECENT_LIMIT = 12;
/** How many commands can be pinned. */
export const PIN_LIMIT = 8;


export interface CommandUse { recent: string[]; pinned: string[] }

const clean = (ids: unknown, limit: number): string[] =>
  Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length < 120))].slice(0, limit) : [];

function read(): CommandUse {
  try {
    const raw = JSON.parse(localStorage.getItem(accountKey(KEY)) ?? '{}') as Partial<CommandUse>;
    return { recent: clean(raw.recent, RECENT_LIMIT), pinned: clean(raw.pinned, PIN_LIMIT) };
  } catch { return { recent: [], pinned: [] }; }
}

export const useCommandUse = create<CommandUse & { account: string }>(() => ({ ...read(), account: accountKey(KEY) }));

function save(next: CommandUse) {
  useCommandUse.setState({ ...next, account: accountKey(KEY) });
  try { localStorage.setItem(accountKey(KEY), JSON.stringify(next)); } catch { /* Optional. */ }
}

/** The current account's lists (re-read when another account signs in on this browser). */
export function commandUse(): CommandUse {
  const state = useCommandUse.getState();
  if (state.account !== accountKey(KEY)) { const fresh = read(); useCommandUse.setState({ ...fresh, account: accountKey(KEY) }); return fresh; }
  return state;
}

/** Records that a command ran (newest first). */
export function recordUse(id: string) {
  if (!countsAsRecent(id)) return;
  const { recent, pinned } = commandUse();
  if (recent[0] === id) return;
  save({ pinned, recent: [id, ...recent.filter((other) => other !== id)].slice(0, RECENT_LIMIT) });
}

export const isPinned = (id: string) => commandUse().pinned.includes(id);

/** Pins or unpins a command; false when the pin list is full. */
export function togglePin(id: string): boolean {
  const { recent, pinned } = commandUse();
  if (pinned.includes(id)) { save({ recent, pinned: pinned.filter((other) => other !== id) }); return true; }
  if (pinned.length >= PIN_LIMIT) return false;
  save({ recent, pinned: [...pinned, id] });
  return true;
}

export const forgetCommandUse = () => save({ recent: [], pinned: [] });
