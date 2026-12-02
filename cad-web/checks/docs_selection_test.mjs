import assert from 'node:assert/strict';
import { test } from 'node:test';
import { docsNodeFor, docsNodeToShow } from '../src/state/docsMap.ts';
// The sample plate's docs nodes (tools/steve-docs/sample/plate-project).
const nodes = [
 { id: 'docs-sample-plate', type: 'design', title: 'Docs sample plate', anchors: ['design'] },
 { id: 'comp-plate', type: 'component', title: 'Plate body', anchors: ['body:plate'] },
 { id: 'feat-holes', type: 'feature', title: 'Mounting holes', anchors: ['feature:holes', 'feature:plate'] },
 { id: 'feat-round-corners', type: 'feature', title: 'Rounded corners', anchors: ['feature:round_corners'] },
 { id: 'ana-edge-distance', type: 'analysis', title: 'Edge distance', anchors: ['feature:holes'] },
 { id: 'study-hole-size', type: 'study', title: 'Hole size', anchors: ['feature:holes'] },
];
test('a hole face maps to the feature, not its analyses', () => assert.equal(docsNodeFor(nodes, { feature: 'holes', body: 'plate' }), 'feat-holes'));
test('a corner fillet maps to its feature', () => assert.equal(docsNodeFor(nodes, { feature: 'round_corners', body: 'plate' }), 'feat-round-corners'));
test('a face of the base box falls back to the body, not the holes doc', () => assert.equal(docsNodeFor(nodes, { feature: 'plate', body: 'plate' }), 'comp-plate'));
test('an unknown feature on a known body uses the body', () => assert.equal(docsNodeFor(nodes, { feature: 'chamfer_9', body: 'plate' }), 'comp-plate'));
test('a component in a design matches by title or id', () => {
 assert.equal(docsNodeFor(nodes, { component: 'Plate body' }), 'comp-plate');
 assert.equal(docsNodeFor(nodes, { component: 'plate' }), 'comp-plate');
});
test('anything else falls back to the design', () => assert.equal(docsNodeFor(nodes, { feature: 'nope', body: 'other', component: 'x' }), 'docs-sample-plate'));
test('no design node and no match means no section', () => assert.equal(docsNodeFor(nodes.slice(1), { feature: 'nope' }), null));
test('no docs nodes means no section', () => { assert.equal(docsNodeFor([], { feature: 'holes' }), null); assert.equal(docsNodeFor(undefined, {}), null); });
test('a docs tree row shows when nothing is selected, a selection wins', () => {
 assert.equal(docsNodeToShow(nodes, null, 'study-hole-size'), 'study-hole-size');
 assert.equal(docsNodeToShow(nodes, null, 'gone'), null);
 assert.equal(docsNodeToShow(nodes, { feature: 'holes' }, 'study-hole-size'), 'feat-holes');
});
