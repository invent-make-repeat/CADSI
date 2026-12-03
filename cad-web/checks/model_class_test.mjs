import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLASS_CHOICES, needsClass, pendingNote } from '../src/state/documentClassText.ts';

test('a pending model and a model from before the gate both prompt; a chosen class does not', () => {
  assert.equal(needsClass({ classification: 'confidential', pending: true, legacy: false }), true);
  assert.equal(needsClass({ classification: 'confidential', pending: false, legacy: true }), true);
  assert.equal(needsClass({ classification: 'internal', pending: false, legacy: false }), false);
  assert.equal(needsClass({ classification: 'public', pending: false, legacy: false }), false);
  assert.equal(needsClass(null), false);
});

test('the prompt says the model stays closed until the choice is made', () => {
  assert.match(pendingNote({ classification: 'confidential', pending: true, legacy: false }), /confidential.*Grok cannot see it/);
  assert.match(pendingNote({ classification: 'confidential', pending: false, legacy: true }), /before classes existed.*confidential.*Grok cannot see it/);
  assert.equal(pendingNote({ classification: 'internal', pending: false, legacy: false }), '');
});

test('three choices, each with its own shape, words and a colour-blind-safe colour (no red or green)', () => {
  assert.deepEqual(CLASS_CHOICES.map((c) => c.id), ['public', 'internal', 'confidential']);
  assert.equal(new Set(CLASS_CHOICES.map((c) => c.shape)).size, 3);
  assert.equal(new Set(CLASS_CHOICES.map((c) => c.color)).size, 3);
  assert.deepEqual(CLASS_CHOICES.map((c) => c.color), ['#0072b2', '#e69f00', '#6a3d9a']);
  for (const c of CLASS_CHOICES) assert.ok(c.label && c.help);
});
