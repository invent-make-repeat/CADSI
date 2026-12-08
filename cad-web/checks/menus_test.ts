// The simplified menus: frequent tools at the top of each ribbon, the rest in dropdowns and More, pins and recent
// commands, the palette's Pinned / Recent groups, the phone's Recent row and the regrouped File menu.
//   node --import ./checks/register.mjs checks/menus_test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SEP, countsAsRecent, menuCommandIds, pickQuick, tidySeparators } from '../src/ribbonMenus.ts';

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
/** One ribbon's source text, from its declaration to its closing bracket. */
const ribbon = (path: string, start: string, end = '\n];') => { const text = src(path); const at = text.indexOf(start); assert.ok(at >= 0, start); return text.slice(at, text.indexOf(end, at) + end.length); };
/** The text inside the bracket that opens at `open`. */
function bracketed(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}
/** Top-level ribbon entries: string buttons and dropdowns of the non-compact groups (More counts as one button). */
function topLevel(text: string): number {
  let count = text.includes('moreGroup(') ? 1 : 0;
  for (const chunk of text.split("{ title: '").slice(1)) {
    if (/^[^\n]*compact: true/.test(chunk)) continue;
    const at = chunk.indexOf('items: [');
    if (at < 0) continue;
    const items = bracketed(chunk, at + 'items: '.length);
    const menus = items.match(/\{ menu:/g)?.length ?? 0;
    const plain = items.replace(/\{ menu:[\s\S]*?\]\s*\}/g, '');
    count += menus + (plain.match(/'[a-z][\w.-]*'/g)?.length ?? 0) + (plain.match(/\.\.\.\w+\.map/g)?.length ?? 0);
  }
  return count;
}

test('separators are tidied and never mistaken for commands', () => {
  assert.deepEqual(tidySeparators([SEP, 'a', SEP, SEP, 'b', SEP]), ['a', SEP, 'b']);
  assert.deepEqual(menuCommandIds(['a', SEP, 'b']), ['a', 'b']);
  assert.deepEqual(tidySeparators([SEP, SEP]), []);
});

test('the Pinned / Recent slot shows pins, then two recent nested tools, never a top-level button twice', () => {
  const base = { top: new Set(['model.extrude']), inRibbon: new Set(['model.extrude', 'model.loft', 'model.sweep', 'model.mirror', 'model.draft']), sketching: false, usable: () => true };
  assert.equal(pickQuick({ ...base, pinned: [], recent: [] }), null);
  const quick = pickQuick({ ...base, pinned: ['model.mirror', 'sketch.line'], recent: ['model.extrude', 'model.loft', 'model.mirror', 'model.sweep', 'model.draft'] })!;
  assert.deepEqual(quick.items, ['model.mirror', 'model.loft', 'model.sweep']);
  assert.equal(quick.title, 'Pinned · Recent');
  assert.deepEqual(pickQuick({ ...base, sketching: true, pinned: ['sketch.line', 'model.mirror'], recent: [] })!.items, ['sketch.line']);
  // A command that no longer exists (or is switched off here) never shows.
  assert.equal(pickQuick({ ...base, usable: () => false, pinned: ['gone'], recent: ['model.loft'] }), null);
});

test('navigation commands are not recorded as recent tools', () => {
  for (const id of ['app.palette', 'tab.next', 'workspace.design', 'view.fit', 'doc.save', 'sketch.finish']) assert.equal(countsAsRecent(id), false, id);
  for (const id of ['model.loft', 'inspect.clearance', 'sheet.hem', 'cam.op.bore']) assert.equal(countsAsRecent(id), true, id);
});

test('every tool set keeps about 6–10 top-level buttons', () => {
  const sets: [string, string, string, string?][] = [
    ['Design', 'commands.ts', 'export const RIBBONS', '\n};'], ['Sketch', 'sketch/commands.ts', 'export const SKETCH_RIBBON'],
    ['Sheet metal', 'workspaces/sheetmetal/commands.ts', 'export const sheetMetalRibbon'], ['Motion', 'motion/commands.ts', 'export const motionRibbon'],
    ['Drawing', 'drawing/commands.ts', 'export const drawingRibbon'], ['Simulate', 'workspaces/simulate/commands.ts', 'export const simulateRibbon'],
    ['Manufacture', 'workspaces/manufacture/commands.ts', 'export const manufactureRibbon'],
  ];
  for (const [name, path, start, end] of sets) {
    const count = topLevel(ribbon(path, start, end));
    assert.ok(count >= 5 && count <= 12, `${name}: ${count} top-level buttons`);
  }
});

test('Design: Inspect is one dropdown, Measure and Section cut first, then the analysis tools', () => {
  const design = ribbon('commands.ts', 'export const RIBBONS', '\n};');
  assert.match(design, /\{ menu: 'inspect', label: 'Inspect'.*items: \['inspect\.measure', 'inspect\.section', SEP,\s*'inspect\.clearance', 'inspect\.profile', 'inspect\.mass', 'inspect\.stackup', SEP, 'inspect\.wall'\]/s);
  assert.match(design, /moreGroup\(\[/);
  for (const id of ['model.revolve', 'model.chamfer', 'model.linear_pattern', 'model.mirror', 'insert.standardPart', 'construct.midplane', 'visibility.isolate', 'assemble.explode', 'model.material'])
    assert.ok(design.includes(`'${id}'`), `${id} is still on the Design ribbon (nested)`);
  assert.match(src('commands.ts'), /label: 'Profile section'|'Profile section'/);
});

test('keyboard shortcuts are unchanged', () => {
  const commands = src('commands.ts');
  for (const [id, keys] of Object.entries({
    'inspect.measure': "['m']", 'inspect.section': "['x']", 'visibility.hide': "['h']", 'visibility.isolate': "['i']", 'visibility.showAll': "['shift+h']",
    'model.sketch': "['shift+s']", 'design.joint': "['j']", 'app.palette': "['mod+k']", 'doc.save': "['mod+s']", 'view.fit': "['f']", 'create.update': "['mod+enter']",
  })) assert.match(commands, new RegExp(`id: '${id.replace('.', '\\.')}'[^\\n]*keys: ${keys.replace(/[[\]+]/g, '\\$&')}`), id);
  assert.match(src('settings/keyboard.ts'), /'inspect\.measure': \['i'\]/);
});

test('dropdown rows and ribbon buttons can be pinned; the palette and phone list pinned and recent first', () => {
  const ribbonTsx = src('shell/Ribbon.tsx');
  assert.match(ribbonTsx, /onContextMenu=\{\(event\) => \{ event\.preventDefault\(\); pinFromRibbon\(cmd\.id\); \}\}/);
  assert.match(ribbonTsx, /pinFromRibbon\(id\)/);
  assert.match(ribbonTsx, /title === 'More'/);   // the slot sits just before More, so other buttons don't shift
  const palette = src('dialogs/CommandPalette.tsx');
  assert.ok(palette.indexOf('heading="Pinned"') < palette.indexOf('heading="Recent"') && palette.indexOf('heading="Recent"') < palette.indexOf('categories.map'));
  assert.match(src('phone/CommandSheets.tsx'), /id="phone-recent"/);
  assert.match(src('phone/commandModel.ts'), /menuCommandIds\(item\.items\)/);
  // Kept per account in this browser.
  assert.match(src('state/commandUse.ts'), /accountKey\(KEY\)/);
});

test('File menu: frequent rows on top, the rest one level down', () => {
  const top = src('shell/TopBar.tsx');
  for (const label of ['New', 'Import', 'Parts & libraries', 'Export', 'Access & review']) assert.ok(top.includes(`/>} label="${label}"`), label);
  assert.match(top, /dialog: 'classify'/);
  assert.match(top, /runCommand\('doc\.open'\)/);
});

test('no new exports: the ribbon only rearranges existing ones', () => {
  const electronics = ribbon('workspaces/electronics/commands.ts', 'export const electronicsRibbon');
  assert.doesNotMatch(electronics, /circuit\.export\./);
});
