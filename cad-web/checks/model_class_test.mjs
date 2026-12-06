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

// ---- Silent default class + right-panel Classification (state/documentClassText.ts, panels/ClassSection.tsx) ----
import fs from 'node:fs';
import { DEFAULT_CHOICES, DEFAULT_LEVEL, classSummary, resolveDefault } from '../src/state/documentClassText.ts';
const src = (p) => fs.readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

test('the default class is Internal; only Internal and Confidential can be a default (never Public); anything else falls back to Internal', () => {
  assert.equal(DEFAULT_LEVEL, 'internal');
  assert.deepEqual(DEFAULT_CHOICES, ['internal', 'confidential']);
  assert.equal(resolveDefault(undefined), 'internal');
  assert.equal(resolveDefault('internal'), 'internal');
  assert.equal(resolveDefault('confidential'), 'confidential');
  assert.equal(resolveDefault('public'), 'internal');
  assert.equal(resolveDefault('pending'), 'internal');
  assert.equal(resolveDefault(42), 'internal');
});

test('the settings carry the default (Internal) and a Classification section lists it', () => {
  assert.match(src('settings/store.ts'), /'classification\.default': 'internal',/);
  assert.match(src('settings/registry.ts'), /id: 'classification'/);
  assert.match(src('settings/registry.ts'), /'display', 'editor', 'classification'/);
  assert.match(src('settings/sections/ClassificationSection.tsx'), /classification\.default/);
});

test('the right panel summary: each level with its own shape and words; a model with no class shows Unclassified, treated as confidential', () => {
  const chosen = (c) => classSummary({ classification: c, pending: false, legacy: false });
  assert.deepEqual(['public', 'internal', 'confidential'].map((c) => chosen(c).label), ['Public', 'Internal', 'Confidential']);
  assert.deepEqual(['public', 'internal', 'confidential'].map((c) => chosen(c).level), ['public', 'internal', 'confidential']);
  assert.equal(new Set(['public', 'internal', 'confidential'].map((c) => chosen(c).shape)).size, 3);
  const pending = classSummary({ classification: 'confidential', pending: true, legacy: false });
  assert.equal(pending.label, 'Unclassified');
  assert.equal(pending.level, null);
  assert.match(pending.note, /treated as confidential/);
  assert.equal(classSummary({ classification: 'confidential', pending: false, legacy: true }).label, 'Unclassified');
  assert.equal(classSummary(null), null);
});

test('no prompt: a new model and a saved model without a class never open the class dialog on their own', () => {
  assert.doesNotMatch(src('state/actions.ts'), /showPendingPrompt/);
  assert.match(src('state/actions.ts'), /applyDefaultClass/);
  assert.doesNotMatch(src('dialogs/Dialogs.tsx'), /dialog: 'classify'/);
  assert.match(src('dialogs/Dialogs.tsx'), /applyDefaultClass/);
  assert.doesNotMatch(src('state/documentClass.ts'), /dialog: 'classify'/);
  // The dialog stays reachable from File > Model class…, and the Public warning (confidential data) is the same component both places.
  assert.match(src('shell/TopBar.tsx'), /dialog: 'classify'/);
  assert.match(src('dialogs/ClassifyDialog.tsx'), /PublicWarningBox/);
  assert.match(src('panels/ClassSection.tsx'), /PublicWarningBox/);
});

test('the Properties panel shows Classification for the open model, and read only (disabled) in Review mode, for a team viewer and on a past version; a linked instance shows it read only', () => {
  assert.match(src('panels/Properties.tsx'), /<ClassSection \/>/);
  assert.match(src('panels/Properties.tsx'), /<LinkedClassLine documentId=/);
  const panel = src('panels/ClassSection.tsx');
  assert.match(panel, /useInReview\(\)/);
  assert.match(panel, /readOnlyReason/);
  assert.match(panel, /pastVersion/);
  assert.match(panel, /disabled=\{disabled\}/);
  // Choosing Public asks first, in the panel, before the server's own exposure warning.
  assert.match(panel, /class-public-ask/);
  // Colour-blind-safe: only the three palette colours (plus the orange warning), no red or green.
  const code = panel.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /\b(red|green|crimson|lime)\b/i);
  assert.deepEqual([...new Set(code.match(/#[0-9a-f]{6}/gi))], ['#e69f00']);
});
