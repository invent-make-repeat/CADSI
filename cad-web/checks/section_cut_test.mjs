import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { defaultSectionFlip, sectionAxisFromView, sectionKeepsPositive, sectionPlane } from '../src/viewport/sectionCut.ts';

const box = new THREE.Box3(new THREE.Vector3(-10, -20, -30), new THREE.Vector3(10, 20, 30));
const at = (axis, flip, offset = 0.5) => sectionPlane({ enabled: true, axis, offset, flip }, box);
const front = new THREE.Vector3(0, -1, 0);
const back = new THREE.Vector3(0, 1, 0);
const iso = new THREE.Vector3(1, -1, 0.82);
const right = new THREE.Vector3(1, 0, 0);
const left = new THREE.Vector3(-1, 0, 0);
const top = new THREE.Vector3(0, 0, 1);
const bottom = new THREE.Vector3(0, 0, -1);

test('Y Flip is swapped: flip off keeps the back (+Y), so the cap faces a Front or isometric viewer', () => {
  assert.equal(sectionKeepsPositive('y', false), true);
  assert.equal(sectionKeepsPositive('y', true), false);
  const { plane, position } = at('y', false);
  assert.equal(position, 0);
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, 10, 0)) > 0, 'back of the part is kept');
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, -10, 0)) < 0, 'front of the part is clipped');
});

test('Flip side on a Y cut keeps the front instead', () => {
  const { plane } = at('y', true);
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, -10, 0)) > 0);
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, 10, 0)) < 0);
});

test('a new Y cut still starts with Flip unchecked, from the front, back, or isometric view', () => {
  assert.equal(sectionAxisFromView(front), 'y');
  assert.equal(sectionAxisFromView(iso), 'y');
  assert.equal(defaultSectionFlip('y', front), false);
  assert.equal(defaultSectionFlip('y', iso), false);
  assert.equal(defaultSectionFlip('y', back), false);
  assert.equal(defaultSectionFlip('y'), false);
});

test('X and Z still remove the half toward the camera, and Flip is not swapped on those axes', () => {
  assert.equal(sectionKeepsPositive('x', false), false);
  assert.equal(sectionKeepsPositive('x', true), true);
  assert.equal(sectionKeepsPositive('z', false), false);
  assert.equal(sectionKeepsPositive('z', true), true);
  assert.equal(defaultSectionFlip('z', iso), false); // iso looks from +Z; keep below
  assert.equal(defaultSectionFlip('z', top), false);
  assert.equal(defaultSectionFlip('z', bottom), true);
  assert.equal(defaultSectionFlip('x', right), false);
  assert.equal(defaultSectionFlip('x', left), true);
  const z = at('z', false);
  assert.ok(z.plane.distanceToPoint(new THREE.Vector3(0, 0, -10)) > 0);
  assert.ok(z.plane.distanceToPoint(new THREE.Vector3(0, 0, 10)) < 0);
  const zFlip = at('z', true);
  assert.ok(zFlip.plane.distanceToPoint(new THREE.Vector3(0, 0, 10)) > 0);
  assert.ok(zFlip.plane.distanceToPoint(new THREE.Vector3(0, 0, -10)) < 0);
  const x = at('x', false);
  assert.ok(x.plane.distanceToPoint(new THREE.Vector3(-10, 0, 0)) > 0);
  assert.ok(x.plane.distanceToPoint(new THREE.Vector3(10, 0, 0)) < 0);
});
