// The adaptive ribbon: tools come out of their dropdowns onto the strip as one-click buttons as the window widens
// (most-used groups first), fold back as it narrows, and nothing clips. Inspect stays a dropdown at every width.
//   node --import ./checks/register.mjs checks/ribbon_fit_test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fitRibbon, fitWithHysteresis, liftOrder, ribbonMargin, widthOf, type FitGroup, type FitResult } from '../src/ribbonMenus.ts';

const BUTTON = 58, MENU = 64, PAD = 26, FOLDED = 70;
/** A group as measured: plain buttons, dropdowns (item counts) and fixed dropdowns, in the sizes the real ribbon draws. */
function group(priority: number, plain: number, menus: number[] = [], fixed = 0, compact = false): FitGroup {
  const nested = PAD + plain * BUTTON + (menus.length + fixed) * MENU;
  const steps: number[] = [];
  const left = menus.slice();
  for (let round = 0; left.some((count) => round < count); round++)
    menus.forEach((count, menu) => { if (round < count) steps.push(BUTTON - (round === count - 1 ? MENU : 0)); void menu; });
  return { compact, priority, nested: compact ? FOLDED : nested, folded: compact ? FOLDED : FOLDED, steps: compact ? [] : steps };
}
const KEEP = 100, HIGH = 80, MID = 60, LOW = 40;
// Design › Solid, as commands.ts lays it out: Design ▾, Sketch, Create (+ Shapes 16), Modify (+ 8), Pattern (4), Construct (4), Inspect ▾ (fixed), More ▾.
const DESIGN: FitGroup[] = [group(0, 0, [], 0, true), group(KEEP, 1), group(KEEP, 2, [16]), group(HIGH, 1, [8]), group(MID, 0, [4]), group(LOW, 0, [4]), group(HIGH, 0, [], 1), group(0, 0, [], 0, true)];
const names = ['Design', 'Sketch', 'Create', 'Modify', 'Pattern', 'Construct', 'Inspect', 'More'];
const fitAt = (width: number) => fitRibbon(DESIGN, width - 24);
const lifts = (result: FitResult) => result.lifted.reduce((a, b) => a + b, 0);
const WIDTHS = [1280, 1920, 2560, 3440];

test('nothing clips or scrolls at any width: the chosen layout always fits', () => {
  for (let width = 1024; width <= 3600; width += 8) {
    const room = width - 24, result = fitRibbon(DESIGN, room);
    assert.ok(widthOf(DESIGN, result) <= room - ribbonMargin(room), `${width}px: ${widthOf(DESIGN, result)}`);
  }
});

test('wider windows put more tools directly on the strip (never fewer), at 1280, 1920, 2560 and 3440', () => {
  const counts = WIDTHS.map((width) => lifts(fitAt(width)));
  for (let i = 1; i < counts.length; i++) assert.ok(counts[i] >= counts[i - 1], counts.join(','));
  assert.ok(counts[0] < counts[1] && counts[1] < counts[3], `not adaptive: ${counts.join(',')}`);
  // 1280: groups all show (nothing folded away) with a few tools lifted; the dropdowns still hold the rest.
  const narrow = fitAt(1280);
  assert.ok(narrow.folded.every((folded) => !folded), 'no group folds at 1280');
  assert.ok(DESIGN.some((g, i) => narrow.lifted[i] < g.steps.length), 'dropdowns keep what does not fit at 1280');
  // 3440: every tool a dropdown can give up is a button; only the fixed Inspect dropdown (and the folded Design and More) remain.
  const wide = fitAt(3440);
  DESIGN.forEach((g, i) => assert.equal(wide.lifted[i], g.steps.length, names[i]));
});

test('1920 shows more than 1280 but keeps a dropdown for the rest of some groups', () => {
  const mid = fitAt(1920);
  assert.ok(lifts(mid) > lifts(fitAt(1280)));
  assert.ok(DESIGN.some((g, i) => mid.lifted[i] < g.steps.length), 'a group still has a dropdown at 1920');
});

test('the most-used groups gain buttons first: a lower priority never has more lifted than a higher one that could', () => {
  for (const width of [1100, 1280, 1500, 1920, 2200, 2560, 3000, 3440]) {
    const result = fitAt(width);
    DESIGN.forEach((high, hi) => DESIGN.forEach((low, lo) => {
      if (high.priority > low.priority && !high.compact && !low.compact) assert.ok(result.lifted[hi] >= Math.min(result.lifted[lo], high.steps.length), `${width}px ${names[hi]} vs ${names[lo]}`);
    }));
  }
});

test('narrowing folds the lowest-priority groups first, and lifts nothing once groups fold', () => {
  const firstFold = (index: number) => { for (let room = 2400; room >= 200; room -= 4) if (fitRibbon(DESIGN, room).folded[index]) return room; return 0; };
  // The widest window at which each group has to fold: Construct (LOW) before Pattern (MID) before Modify (HIGH) before Sketch (KEEP).
  assert.ok(firstFold(5) >= firstFold(4) && firstFold(4) >= firstFold(3) && firstFold(3) >= firstFold(1), [5, 4, 3, 1].map(firstFold).join(','));
  assert.ok(firstFold(5) > 0, 'Construct folds when narrow');
  const tight = fitRibbon(DESIGN, firstFold(5) - 4);
  assert.equal(lifts(tight), 0, 'nothing is lifted while a group is folded');
});

test('Inspect is a dropdown at every width: it has no steps, and the source marks it fixed', () => {
  for (const width of WIDTHS) assert.equal(fitAt(width).lifted[6], 0);
  const commands = readFileSync(new URL('../src/commands.ts', import.meta.url), 'utf8');
  assert.match(commands, /\{ menu: 'inspect', label: 'Inspect'[^\n]*fixed: true/);
  const sheet = readFileSync(new URL('../src/workspaces/sheetmetal/commands.ts', import.meta.url), 'utf8');
  assert.match(sheet, /\{ menu: 'inspect', fixed: true/);
});

test('boundary conditions, new-study and export dropdowns stay dropdowns', () => {
  const simulate = readFileSync(new URL('../src/workspaces/simulate/commands.ts', import.meta.url), 'utf8');
  assert.match(simulate, /menu: 'boundaries', fixed: true/);
  assert.match(simulate, /menu: 'study', fixed: true/);
  assert.match(readFileSync(new URL('../src/workspaces/electronics/palette/commands.ts', import.meta.url), 'utf8'), /fixed: true as const/);
});

test('resizing near a threshold does not flicker (hysteresis), but a clearly wider window expands', () => {
  const room = 1500;
  const settled = fitRibbon(DESIGN, room);
  const same = fitWithHysteresis(DESIGN, room + 20, settled);
  assert.deepEqual(same, settled);
  const wider = fitWithHysteresis(DESIGN, room + 400, settled);
  assert.ok(lifts(wider) > lifts(settled));
  // A narrower window that the old layout still fits keeps it; one it doesn't fit recomputes.
  const squeezed = fitWithHysteresis(DESIGN, room - 400, settled);
  assert.ok(widthOf(DESIGN, squeezed) <= room - 400 - ribbonMargin(room - 400));
});

test('dropdown tools leave in turn (round robin), so no one dropdown hogs the strip', () => {
  assert.deepEqual(liftOrder([{ menu: 'a', ids: ['a1', 'a2', 'a3'] }, { menu: 'b', ids: ['b1'] }]).map((step) => step.id), ['a1', 'b1', 'a2', 'a3']);
});

test('keyboard shortcuts and groups are untouched by the fit', () => {
  const ribbon = readFileSync(new URL('../src/shell/Ribbon.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(ribbon, /keys:/);
  assert.match(ribbon, /ResizeObserver/);
  assert.match(ribbon, /fitWithHysteresis/);
});
