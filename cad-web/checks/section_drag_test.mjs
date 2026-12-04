// Dragging the section plane or arrow: the app's maths (src/viewport/sectionCut.ts) and the published viewer's copy
// (tools/steve-share/viewer/src/sectionDrag.js) must agree, and a drag must land where the slider would put the cut.
//
//   node --import ./checks/register.mjs --test checks/section_drag_test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { distanceToSegment2d, rayAxisParameter, sectionArrowTip, sectionKeepsPositive } from '../src/viewport/sectionCut.ts';
import * as shared from '../../tools/steve-share/viewer/src/sectionDrag.js';

const v = (x, y, z) => new THREE.Vector3(x, y, z);
const AXES = { x: v(1, 0, 0), y: v(0, 1, 0), z: v(0, 0, 1) };
const ray = (origin, to) => new THREE.Ray(origin.clone(), to.clone().sub(origin).normalize());
const plain = (r) => ({ origin: r.origin.toArray(), direction: r.direction.toArray() });
const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-9, `${label}: ${a} ≠ ${b}`);

test('the pointer ray maps to a position along the axis, the same in the app and the published viewer', () => {
  const cases = [
    [ray(v(60, -80, 50), v(0, 12, 5)), v(0, 0, 0), AXES.y],
    [ray(v(-40, 30, 90), v(10, -5, 20)), v(3, 4, 5), AXES.z],
    [ray(v(10, 70, 10), v(-20, 0, 0)), v(0, 0, 0), AXES.x],
  ];
  for (const [r, origin, axis] of cases) {
    const app = rayAxisParameter(r, origin, axis), published = shared.rayAxisParameter(plain(r), origin.toArray(), axis.toArray());
    assert.notEqual(app, null);
    close(app, published, 'parameter');
  }
});

test('a ray looking straight along the axis has no position, so both fall back to mouse travel', () => {
  const r = ray(v(0, 0, 100), v(0, 0, 0));
  assert.equal(rayAxisParameter(r, v(0, 0, 0), AXES.z), null);
  assert.equal(shared.rayAxisParameter(plain(r), [0, 0, 0], [0, 0, 1]), null);
});

test('dragging the cut by the distance the pointer moves along the axis moves it by that distance', () => {
  const origin = v(0, 0, 0), axis = AXES.z;
  const t0 = rayAxisParameter(ray(v(50, 0, 20), v(0, 0, 8)), origin, axis);
  const t = rayAxisParameter(ray(v(50, 0, 20), v(0, 0, 18)), origin, axis);
  assert.ok(t > t0);
  close(shared.draggedPosition(5, t0, t, -30, 30), 5 + (t - t0), 'moved');
});

test('a drag never leaves the model, like the slider', () => {
  assert.equal(shared.draggedPosition(25, 0, 100, -30, 30), 30);
  assert.equal(shared.draggedPosition(-25, 0, -100, -30, 30), -30);
});

test('the arrow points into the removed half: Y unchecked keeps +Y so it points to -Y; X and Z unchecked point to +', () => {
  const center = v(0, 0, 0), handle = 10;
  const tip = (axis, flip) => sectionArrowTip(center, AXES[axis], axis, flip, handle);
  close(tip('y', false).y, -12, 'y unchecked');
  close(tip('y', true).y, 12, 'y checked');
  close(tip('x', false).x, 12, 'x unchecked');
  close(tip('z', false).z, 12, 'z unchecked');
  close(tip('z', true).z, -12, 'z checked');
  // the published viewer's tip, with toward as it computes it (keepsPositive: i === 1 ? !flip : flip)
  for (const [axis, i] of [['x', 0], ['y', 1], ['z', 2]]) {
    for (const flip of [false, true]) {
      const toward = (i === 1 ? !flip : flip) ? -1 : 1;
      assert.equal(sectionKeepsPositive(axis, flip) ? -1 : 1, toward);
      assert.deepEqual(shared.arrowTip([0, 0, 0], AXES[axis].toArray(), toward, handle), tip(axis, flip).toArray());
    }
  }
});

test('a press near the arrow line grabs it, a press well away does not', () => {
  const a = [100, 100], b = [100, 160];
  assert.ok(distanceToSegment2d([105, 130], a, b) <= 10);
  assert.ok(distanceToSegment2d([100, 175], a, b) > 10);
  assert.equal(distanceToSegment2d([105, 130], a, b), shared.distanceToSegment2d([105, 130], a, b));
  assert.equal(distanceToSegment2d([100, 175], a, b), shared.distanceToSegment2d([100, 175], a, b));
});
