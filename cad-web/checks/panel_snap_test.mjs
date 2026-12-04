// Snap close on a side panel's resize handle (src/shell/panelSnap.ts): dragging below the minimum
// closes the panel and keeps the last open width; a width in range is clamped, never closed.
//
//   node --import ./checks/register.mjs --test checks/panel_snap_test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dragPanelWidth, snapSidePanel } from '../src/shell/panelSnap.ts';

test('dragging below the minimum snaps the panel closed and keeps the last open width', () => {
  assert.deepEqual(snapSidePanel(120, 200, 460, 264), { width: 264, open: false });
  assert.deepEqual(snapSidePanel(0, 300, 760, 384), { width: 384, open: false });
  assert.deepEqual(snapSidePanel(199, 200, 460, 220), { width: 220, open: false });
});

test('a width in range stays open, clamped to min and max', () => {
  assert.deepEqual(snapSidePanel(200, 200, 460, 264), { width: 200, open: true });
  assert.deepEqual(snapSidePanel(320, 200, 460, 264), { width: 320, open: true });
  assert.deepEqual(snapSidePanel(900, 300, 760, 384), { width: 760, open: true });
});

test('a close that started below min still restores a usable width', () => {
  assert.deepEqual(snapSidePanel(10, 200, 460, 180), { width: 200, open: false });
});

test('during a drag the panel can shrink toward closed, but not grow past max', () => {
  assert.equal(dragPanelWidth(80, 460), 80);
  assert.equal(dragPanelWidth(0, 460), 0);
  assert.equal(dragPanelWidth(-4, 460), 0);
  assert.equal(dragPanelWidth(900, 460), 460);
});
