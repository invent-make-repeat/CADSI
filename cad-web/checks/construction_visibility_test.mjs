// Construction objects (planes, axes, points) are hidden by default, new and existing,
// the way a used sketch is. The selected one shows; an explicit eye or Show all keeps them
// visible. Visibility is session-only (cleared with sketches when the tab changes), not saved
// in the document. Sketching on a construction plane does not require it to be visible.
//
//   node --import ./checks/register.mjs --test checks/construction_visibility_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
// Same rule as constructionShown in src/state/visibility.ts: explicit choice, else the selected one.
const constructionShown = (id, visibility = {}, active = null) => visibility[id] ?? active === id;

test('new and existing construction starts hidden, unless selected or explicitly shown', () => {
  assert.equal(constructionShown('plane_1'), false);
  assert.equal(constructionShown('axis_1'), false);
  assert.equal(constructionShown('point_1'), false);
  // an existing design with no saved visibility (none is persisted) opens hidden
  assert.equal(constructionShown('plane_1', {}), false);
  assert.equal(constructionShown('plane_1', {}, 'plane_1'), true);
  assert.equal(constructionShown('plane_1', {}, 'plane_2'), false);
  assert.equal(constructionShown('plane_1', { plane_1: true }), true);
  assert.equal(constructionShown('plane_1', { plane_1: true }, 'plane_2'), true);
  // an explicit hide wins over being selected, as it does for a sketch
  assert.equal(constructionShown('plane_1', { plane_1: false }, 'plane_1'), false);
});

test('the viewport, browser and menus use the default, and the session clears with sketches', () => {
  const visibility = read('../src/state/visibility.ts');
  assert.match(visibility, /state\.constructionVisibility\[id\] \?\? state\.activeFeature === id/);

  const layer = read('../src/workspaces/design/ConstructionLayer.tsx');
  assert.match(layer, /constructionShown\(plane\.name\)/);
  assert.match(layer, /constructionShown\(plane\.id\)/);
  assert.doesNotMatch(layer, /hiddenPlanes/);
  // a live draft from the plane tool still draws even when existing planes are hidden
  assert.match(layer, /draft && !\('error' in draft\) && <PlaneGlyph/);

  const tree = read('../src/workspaces/design/ModelStructure.tsx');
  assert.match(tree, /constructionShown\(row\.id, state\)/);
  assert.match(tree, /constructionShown\(plane\.name, state\)/);
  assert.match(tree, /state\.constructionVisibility\[row\.id\] === false/);

  const menu = read('../src/workspaces/design/ItemMenu.tsx');
  assert.match(menu, /constructionShown\(id, state\)/);
  assert.match(menu, /setPlanesShown\(ids, true\)/);
  assert.match(menu, /setPlanesShown\(ids, false\)/);
  assert.doesNotMatch(menu, /hiddenPlanes/);

  const store = read('../src/state/store.ts');
  assert.match(store, /constructionVisibility: Record<string, boolean>/);
  assert.match(store, /constructionVisibility: \{\}/);
  assert.doesNotMatch(store, /hiddenPlanes/);

  const sync = read('../src/modeling/sync.ts');
  assert.match(sync, /activeTab, \(\) => set\(\{ hiddenBodies: \[\], sketchVisibility: \{\}, constructionVisibility: \{\}, groupRestore: \{\} \}\)/);
});

test('a hidden construction plane can still be used as a sketch plane', () => {
  const menu = read('../src/workspaces/design/ItemMenu.tsx');
  // "New sketch on this plane" starts a sketch from the plane's target, not from whether it is shown
  assert.match(menu, /label: 'New sketch on this plane'[\s\S]*?run: \(\) => \{ if \(sketchOn\) void startSketch\(sketchOn\); \}/);
  assert.match(menu, /label: 'New sketch on this plane'[\s\S]*?void startSketch\(\{ on, plane: planeBasis/);
  const actions = read('../src/sketch/actions.ts');
  assert.doesNotMatch(actions, /constructionShown|hiddenPlanes|constructionVisibility/);
});
