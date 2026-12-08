/**
 * Pure helpers for the ribbon's dropdowns and its Pinned / Recent slot (shell/Ribbon.tsx, phone/commandModel.ts,
 * state/commandUse.ts). No imports, so the workspaces' command files and the checks can use them.
 */

/** A separator inside a ribbon dropdown's items (commands.ts RibbonMenuItem): between frequent and rarer commands. */
export const SEP = '-';

/** A dropdown's command ids, without its separators. */
export const menuCommandIds = (items: string[]) => items.filter((id) => id !== SEP);

/** Separators only between commands: none leading, trailing or doubled (after hidden or removed commands drop out). */
export function tidySeparators(items: string[]): string[] {
  const out: string[] = [];
  for (const id of items) if (id !== SEP || (out.length && out[out.length - 1] !== SEP)) out.push(id);
  while (out[out.length - 1] === SEP) out.pop();
  return out;
}

/** Commands that are navigation rather than tools: never listed as recent. */
const NOT_RECENT = /^(app\.|tab\.|workspace\.|view\.|visibility\.toggle$|inspect\.zoomSelection$|doc\.save$|doc\.open$|sketch\.(select|finish|cancel|undo|redo)$|motion\.pause$)/;
export const countsAsRecent = (id: string) => !NOT_RECENT.test(id);

/** How many recently used commands the ribbon slot shows. */
export const RIBBON_RECENT = 2;

/**
 * The Pinned / Recent slot for one ribbon: the pinned commands that may show here and aren't already a top-level
 * button, then up to two recent ones from this ribbon's dropdowns or More. null when there is nothing to show.
 */
export function pickQuick(input: { pinned: string[]; recent: string[]; top: Set<string>; inRibbon: Set<string>; sketching: boolean;
  usable: (id: string) => boolean }): { title: string; items: string[] } | null {
  const pinned = input.pinned.filter((id) => input.usable(id) && id.startsWith('sketch.') === input.sketching && !input.top.has(id));
  const recent = input.recent.filter((id) => input.usable(id) && input.inRibbon.has(id) && !input.top.has(id) && !pinned.includes(id)).slice(0, RIBBON_RECENT);
  if (!pinned.length && !recent.length) return null;
  return { title: pinned.length && recent.length ? 'Pinned · Recent' : pinned.length ? 'Pinned' : 'Recent', items: [...pinned, ...recent] };
}
