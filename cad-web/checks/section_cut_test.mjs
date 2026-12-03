import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { defaultSectionFlip, sectionAxisFromView, sectionPlane } from '../src/viewport/sectionCut.ts';

const box = new THREE.Box3(new THREE.Vector3(-10, -20, -30), new THREE.Vector3(10, 20, 30));
const at = (axis, flip, offset = 0.5) => sectionPlane({ enabled: true, axis, offset, flip }, box);
const front = new THREE.Vector3(0, -1, 0);
const back = new THREE.Vector3(0, 1, 0);
const iso = new THREE.Vector3(1, -1, 0.82);
const right = new THREE.Vector3(1, 0, 0);
const left = new THREE.Vector3(-1, 0, 0);
const top = new THREE.Vector3(0, 0, 1);
const bottom = new THREE.Vector3(0, 0, -1);

test('Front is -Y, and a Y cut with flip off keeps that side', () => {
  const { plane, position } = at('y', false);
  assert.equal(position, 0);
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, -10, 0)) > 0, 'front of the part is kept');
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, 10, 0)) < 0, 'back of the part is clipped');
});

test('Flip side on a Y cut keeps the back instead', () => {
  const { plane } = at('y', true);
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, 10, 0)) > 0);
  assert.ok(plane.distanceToPoint(new THREE.Vector3(0, -10, 0)) < 0);
});

test('a new Y cut keeps the front from the front, back, or isometric view', () => {
  assert.equal(sectionAxisFromView(front), 'y');
  assert.equal(sectionAxisFromView(iso), 'y');
  assert.equal(defaultSectionFlip('y', front), false);
  assert.equal(defaultSectionFlip('y', iso), false);
  assert.equal(defaultSectionFlip('y', back), false);
  assert.equal(defaultSectionFlip('y'), false);
});

test('X and Z still remove the half toward the camera', () => {
  assert.equal(defaultSectionFlip('z', iso), false); // iso looks from +Z; keep below
  assert.equal(defaultSectionFlip('z', top), false);
  assert.equal(defaultSectionFlip('z', bottom), true);
  assert.equal(defaultSectionFlip('x', right), false);
  assert.equal(defaultSectionFlip('x', left), true);
  const z = at('z', false);
  assert.ok(z.plane.distanceToPoint(new THREE.Vector3(0, 0, -10)) > 0);
  assert.ok(z.plane.distanceToPoint(new THREE.Vector3(0, 0, 10)) < 0);
});
