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

/* ───────── Fitting the ribbon to its width ───────── */

/**
 * One ribbon group as measured (px): `nested` is how it draws with every dropdown closed, `folded` its one-button
 * form, `steps` the extra width of lifting the group's next tool out of its dropdown onto the strip as its own
 * one-click button (negative once a dropdown empties and disappears). A compact group is always folded.
 */
export interface FitGroup { compact: boolean; priority: number; nested: number; folded: number; steps: number[] }
/** Per group: whether it is folded into its one button, and how many of its tools are lifted onto the strip. */
export interface FitResult { folded: boolean[]; lifted: number[] }

/** A little slack so nothing touches the ribbon's edge or clips when a font loads. */
export const ribbonMargin = (room: number) => Math.max(12, Math.round(room * 0.01));

export function widthOf(groups: FitGroup[], result: FitResult): number {
  return groups.reduce((sum, group, index) => {
    if (group.compact || result.folded[index]) return sum + group.folded;
    return sum + group.nested + group.steps.slice(0, result.lifted[index] ?? 0).reduce((a, b) => a + b, 0);
  }, 0);
}

/**
 * Greedy fit by priority. 1) Fold whole groups, lowest priority first (equal: rightmost first), until the rest fit,
 * then unfold any that fit again. 2) With room left, lift tools out of the dropdowns onto the strip, one tool per
 * group per pass in priority order (equal: leftmost first), so the most-used groups gain buttons first and no group
 * hogs the room. The dropdown keeps whatever doesn't fit.
 */
export function fitRibbon(groups: FitGroup[], room: number, margin = ribbonMargin(room)): FitResult {
  const space = room - margin;
  const result: FitResult = { folded: groups.map(() => false), lifted: groups.map(() => 0) };
  const foldable = groups.map((group, index) => ({ group, index })).filter(({ group }) => !group.compact && group.folded < group.nested - 1)
    .sort((a, b) => a.group.priority - b.group.priority || b.index - a.index).map(({ index }) => index);
  for (const index of foldable) {
    if (widthOf(groups, result) <= space) break;
    result.folded[index] = true;
  }
  for (const index of [...foldable].reverse()) {
    if (!result.folded[index]) continue;
    result.folded[index] = false;
    if (widthOf(groups, result) > space) result.folded[index] = true;
  }
  const order = groups.map((group, index) => ({ group, index })).filter(({ group, index }) => !group.compact && !result.folded[index])
    .sort((a, b) => b.group.priority - a.group.priority || a.index - b.index).map(({ index }) => index);
  let total = widthOf(groups, result);
  for (let progress = true; progress;) {
    progress = false;
    for (const index of order) {
      const delta = groups[index].steps[result.lifted[index]];
      if (delta === undefined || total + delta > space) continue;
      result.lifted[index]++;
      total += delta;
      progress = true;
    }
  }
  return result;
}

/**
 * fitRibbon that keeps the previous answer while it still fits, unless a clearly wider ribbon (by `hysteresis` px
 * past what the change needs) would give a bigger one: no flicker when a window edge sits on a threshold.
 */
export function fitWithHysteresis(groups: FitGroup[], room: number, previous: FitResult | null, hysteresis = 32): FitResult {
  const fresh = fitRibbon(groups, room);
  if (!previous || previous.folded.length !== groups.length || previous.lifted.length !== groups.length) return fresh;
  if (widthOf(groups, previous) > room - ribbonMargin(room)) return fresh;
  const roomier = fitRibbon(groups, room - hysteresis);
  return widthOf(groups, roomier) > widthOf(groups, previous) ? fresh : previous;
}

/** A group's tools in the order they leave their dropdowns: one from each dropdown in turn (round robin). */
export function liftOrder(menus: { menu: string; ids: string[] }[]): { menu: string; id: string }[] {
  const out: { menu: string; id: string }[] = [];
  for (let round = 0; menus.some((menu) => round < menu.ids.length); round++)
    for (const menu of menus) if (round < menu.ids.length) out.push({ menu: menu.menu, id: menu.ids[round] });
  return out;
}
