// Section caps take each part's display colour. The cut outline is a high-contrast neutral at the
// plane's intersection with the solid, so adjacent or similar-hue caps stay distinct.
//
//   node --import ./checks/register.mjs --test checks/section_cap_test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { sectionCapColors, sectionCapGroupId, sectionPlaneIntersectsBox, sectionPlaneIntersections } from '../src/viewport/sectionCut.ts';

const hex = (color) => `#${color.getHexString(THREE.SRGBColorSpace)}`;
const hsl = (color) => color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
const close = (a, b, label, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${label}: ${a} ≠ ${b}`);

test('a cap fill keeps the part hue and is darker than the part, in both themes', () => {
  const teal = '#6fb8a8', tan = '#d2b47e';
  for (const theme of ['dark', 'light']) {
    for (const display of [teal, tan]) {
      const { fill, hatch, outline } = sectionCapColors(display, theme);
      const source = hsl(new THREE.Color(display));
      close(hsl(fill).h, source.h, `${theme} ${display} fill hue`, 1e-6);
      close(hsl(hatch).h, source.h, `${theme} ${display} hatch hue`, 1e-6);
      assert.ok(hsl(outline).s < 0.02, `${theme} ${display} outline should be a neutral grey`);
      assert.ok(hsl(fill).l < source.l - 0.02, `${theme} ${display} fill should be darker than the part`);
      assert.ok(hsl(hatch).l < hsl(fill).l - 0.05, `${theme} ${display} hatch should be darker than the fill`);
      assert.ok(Math.abs(hsl(outline).l - hsl(fill).l) >= 0.2, `${theme} ${display} outline should contrast with the fill`);
    }
  }
});

test('red and green parts share a neutral outline; their fills stay distinct', () => {
  for (const theme of ['dark', 'light']) {
    const red = sectionCapColors('#e05050', theme);
    const green = sectionCapColors('#50b050', theme);
    assert.notEqual(hex(red.fill), hex(green.fill), `${theme} red and green fills should differ`);
    assert.ok(hsl(red.outline).s < 0.02 && hsl(green.outline).s < 0.02, `${theme} outlines should be neutral`);
    assert.equal(hex(red.outline), hex(green.outline), `${theme} red and green should share the same outline`);
    assert.ok(Math.abs(hsl(red.outline).l - hsl(red.fill).l) >= 0.2, `${theme} red outline contrast`);
    assert.ok(Math.abs(hsl(green.outline).l - hsl(green.fill).l) >= 0.2, `${theme} green outline contrast`);
  }
});

test('a very dark part in a dark theme gets a light neutral outline', () => {
  const { fill, outline } = sectionCapColors('#1a222c', 'dark');
  assert.ok(hsl(fill).l < 0.3, 'fill should be dark');
  assert.ok(hsl(outline).s < 0.02, 'outline should be neutral');
  assert.ok(hsl(outline).l > 0.7, 'outline should flip to light grey so it stays visible');
  assert.ok(Math.abs(hsl(outline).l - hsl(fill).l) >= 0.2, 'outline should contrast with the fill');
});

test('two parts with different colours get different cap fills; the same colour is stable', () => {
  const a = sectionCapColors('#6fb8a8', 'dark');
  const b = sectionCapColors('#a596d0', 'dark');
  const again = sectionCapColors('#6fb8a8', 'dark');
  assert.notEqual(hex(a.fill), hex(b.fill));
  assert.equal(hex(a.fill), hex(again.fill));
  assert.equal(hex(a.hatch), hex(again.hatch));
});

test('a THREE.Color display value matches the same hex, with no red/green hue shift', () => {
  const fromHex = sectionCapColors('#c3cbd1', 'dark');
  const fromColor = sectionCapColors(new THREE.Color('#c3cbd1'), 'dark');
  assert.equal(hex(fromHex.fill), hex(fromColor.fill));
  const sourceHue = hsl(new THREE.Color('#c3cbd1')).h;
  close(hsl(fromHex.fill).h, sourceHue, 'hue preserved from a neutral part colour', 1e-6);
});

test('design instances group apart from each other; a part body stays one solid, including face-look slices', () => {
  const face = { node: 'n4', meshIndex: 0, faceIndex: 3 };
  assert.equal(sectionCapGroupId(face, 'n1'), 'instance:n1');
  assert.equal(sectionCapGroupId({ ...face, faceIndex: 8 }, 'n1'), 'instance:n1');
  assert.notEqual(sectionCapGroupId(face, 'n1'), sectionCapGroupId(face, 'n2'));
  // Two look-slices of the same body share body ids, so they stencil as one closed solid.
  const body = ['body-a'];
  assert.equal(sectionCapGroupId({ node: 'n0', meshIndex: 0, faceIndex: 0 }, null, body, true), sectionCapGroupId({ node: 'n0', meshIndex: 0, faceIndex: 4 }, null, body, true));
  assert.notEqual(sectionCapGroupId({ node: 'n0', meshIndex: 0, faceIndex: 0 }, null, ['body-a'], true), sectionCapGroupId({ node: 'n0', meshIndex: 0, faceIndex: 4 }, null, ['body-b'], true));
});

test('a mid-plane cut of a unit cube is a square outline at z = 0', () => {
  const geometry = new THREE.BoxGeometry(2, 2, 2);
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const points = sectionPlaneIntersections(geometry, new THREE.Matrix4(), plane);
  assert.ok(points.length >= 24, `expected several segments, got ${points.length / 6}`);
  const corners = new Set();
  for (let i = 0; i < points.length; i += 3) {
    close(points[i + 2], 0, `z of point ${i / 3}`, 1e-6);
    assert.ok(Math.abs(Math.abs(points[i]) - 1) < 1e-6 || Math.abs(Math.abs(points[i + 1]) - 1) < 1e-6, `point ${i / 3} should sit on the square`);
    if (Math.abs(Math.abs(points[i]) - 1) < 1e-6 && Math.abs(Math.abs(points[i + 1]) - 1) < 1e-6) {
      corners.add(`${Math.sign(points[i])}:${Math.sign(points[i + 1])}`);
    }
  }
  assert.equal(corners.size, 4, 'all four corners of the square should appear');
});

test('a plane that misses a box reports no intersection, and one through it does', () => {
  const box = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
  assert.equal(sectionPlaneIntersectsBox(new THREE.Plane(new THREE.Vector3(0, 0, 1), -5), box), false);
  assert.equal(sectionPlaneIntersectsBox(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), box), true);
  assert.equal(sectionPlaneIntersectsBox(new THREE.Plane(new THREE.Vector3(0, 0, 1), -1), box), true);
});

test('a translated mesh is cut in world space', () => {
  const geometry = new THREE.BoxGeometry(2, 2, 2);
  const world = new THREE.Matrix4().makeTranslation(0, 0, 4);
  const miss = sectionPlaneIntersections(geometry, world, new THREE.Plane(new THREE.Vector3(0, 0, 1), 0));
  assert.equal(miss.length, 0);
  const hit = sectionPlaneIntersections(geometry, world, new THREE.Plane(new THREE.Vector3(0, 0, 1), -4));
  assert.ok(hit.length >= 24);
  for (let i = 2; i < hit.length; i += 3) close(hit[i], 4, `world z of point ${(i - 2) / 3}`, 1e-6);
});
