// Switching documents (a tab, Open…) closes the old one in the store at once and the next arrives after the server answers.
// In that gap the Inspector, Source and Browser stay blank instead of flashing "No design open" and settling back.
// The panels are React components, so the wiring is read from the source; the rule itself is run.
//
//   node --import ./checks/register.mjs --test checks/opening_blank_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openingDocument } from '../src/state/opening.ts';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const state = (open, busy, phase) => ({ doc: { open }, busy, phase });

test('blank only while a document is being opened', () => {
  assert.equal(openingDocument(state(false, true, 'opening')), true);
  // a document is showing: nothing to hold back
  assert.equal(openingDocument(state(true, true, 'opening')), false);
  // nothing open and nothing opening: the real empty message shows
  assert.equal(openingDocument(state(false, false, 'idle')), false);
  // an open that failed ends busy: the message returns (no stuck blank panel)
  assert.equal(openingDocument(state(false, false, 'failed')), false);
  // other jobs are not an open
  assert.equal(openingDocument(state(false, true, 'saving')), false);
});

test('the three panels use it, and still show their message otherwise', () => {
  const properties = read('../src/panels/Properties.tsx');
  assert.match(properties, /const opening = useApp\(openingDocument\);/);
  assert.match(properties, /if \(opening\) return <div className=\{styles\.empty\} aria-busy \/>;[\s\S]*No design open/);
  const source = read('../src/panels/SourcePanel.tsx');
  assert.match(source, /if \(!doc\.open && opening\) return <div className=\{styles\.empty\} aria-busy \/>;\s*\n\s*if \(!doc\.open\) return[^\n]*Open or create a design to edit its source\./);
  assert.match(read('../src/shell/Browser.tsx'), /\{!open && !opening && <p className=\{styles\.empty\}>/);
});

test('nothing else changed about opening: the old document is still cleared first', () => {
  const actions = read('../src/state/actions.ts');
  assert.match(actions, /export async function openDocument[\s\S]*?clearWorkspace\(\);[\s\S]*?busy\(true, branch === 'main' \? 'Opening design'/);
});
