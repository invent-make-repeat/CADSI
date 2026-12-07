// Closing the last document tab must stick: the next startup at the bare site address (no ?document=, no ?empty=1)
// leaves the workspace empty instead of reopening the most recently updated document.
// The tab store and the viewer need a browser, so the wiring is read from the source.
//
//   node --test checks/closed_tabs_startup_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('a saved session with no tabs is remembered as closed', () => {
  const tabs = read('../src/state/tabs.ts');
  assert.match(tabs, /closedAll = !!saved && Array\.isArray\(saved\.tabs\) && !saved\.tabs\.length;/);
});

test('startup resume starts empty when every tab was closed', () => {
  const tabs = read('../src/state/tabs.ts');
  const resume = tabs.slice(tabs.indexOf('export async function resumeActiveTab'));
  const body = resume.slice(0, resume.indexOf('\n}'));
  assert.match(body, /if \(closedAll && !tabs\(\)\.length\) \{ clearWorkspace\(\); return true; \}/);
  // The empty-session check comes before the "nothing to resume" answer, so boot doesn't fall back to the latest document.
  assert.ok(body.indexOf('closedAll') < body.indexOf('return false'));
});

test('boot asks the resume step before opening the latest document', () => {
  const actions = read('../src/state/actions.ts');
  const boot = actions.slice(actions.indexOf('export async function boot('));
  const resume = boot.indexOf('resume && await resume()');
  const latest = boot.indexOf('await openDocument(latestDocument.id)');
  assert.ok(resume > 0 && latest > resume);
});

test('closing the last tab empties the saved tab list', () => {
  const tabs = read('../src/state/tabs.ts');
  assert.match(tabs, /useApp\.subscribe\(\(state\) => \[state\.tabs, state\.activeTab\] as const, persistTabs/);
  const drop = tabs.slice(tabs.indexOf('async function dropTab'));
  assert.match(drop.slice(0, drop.indexOf('\n}')), /if \(next\) \{ set\(\{ activeTab: next\.key \}\); return load\(next\); \}\s*clearWorkspace\(\);/);
});
