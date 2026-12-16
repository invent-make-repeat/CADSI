// Project grants in the "Share the project" dialog (src/product/ProjectShareDialog.tsx) and their audit wording
// (src/dialogs/auditText.ts). Local only.   Run: node --import ./checks/register.mjs --test checks/project_grants_test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { auditLine } from '../src/dialogs/auditText.ts';

const dialog = readFileSync(new URL('../src/product/ProjectShareDialog.tsx', import.meta.url), 'utf8');

test('the dialog lists people with access, with a role change and a confirmed Remove', () => {
  assert.match(dialog, /People with access/);
  assert.match(dialog, /base \+ '\/people', 'GET'/);
  assert.match(dialog, /base \+ '\/people', 'PUT', \{ email: who, role: next \}/);
  assert.match(dialog, /base \+ '\/people', 'DELETE', \{ email: who \}/);
  assert.match(dialog, /setConfirmRemove\(p\.email\)/, 'Remove asks first');
  assert.match(dialog, /Remove from project/);
  assert.doesNotMatch(dialog, /cost_access|confidential: true/, 'the dialog never asks for cost access');
});

test('the Public warning and its explicit confirm are still there', () => {
  assert.match(dialog, /project-share-public-warning/);
  assert.match(dialog, /project-share-confirm-public/);
  assert.match(dialog, /publicCount > 0 && !confirmPublic/);
});

test('an included Product shows its note in the preview', () => {
  assert.match(dialog, /item\.note && <small/);
});

test('role changes and removals read clearly in the audit trail, with no amounts', () => {
  const base = { at: Date.UTC(2026, 11, 16), actor: 'owner@example.invalid', target: 'guest@example.invalid', old_class: null, new_class: null };
  const changed = auditLine({ ...base, action: 'project_share_role_changed', detail: { source: 'app', from: 'reviewer', role: 'editor', item_name: 'Pod', root: { name: 'Next Gen Pod' } } });
  assert.match(changed, /changed the project role of guest@example\.invalid/);
  assert.match(changed, /role reviewer → editor/);
  assert.match(changed, /project Next Gen Pod/);
  const removed = auditLine({ ...base, action: 'project_unshared', detail: { source: 'app', from: 'editor', item_name: 'Pod', root: { name: 'Next Gen Pod' } } });
  assert.match(removed, /removed project access for guest@example\.invalid/);
  assert.match(removed, /was editor/);
});
