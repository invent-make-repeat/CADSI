// Closing documents sticks across a reload: nothing opens that the person did not ask for.
// The rules live in src/state/session.ts (pure); the wiring that uses them is read from the source.
//   node --import ./checks/register.mjs --test checks/session_startup_test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { addressChooses, mayRestoreServerContext, planResume, readSession } from '../src/state/session.ts';

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

interface Tab { key: string; id: string | null; buildId: string | null; stash: unknown }
const doc = (id: string): Tab => ({ key: `doc:${id}@main`, id, buildId: null, stash: null });
const blank = (key: string): Tab => ({ key, id: null, buildId: null, stash: null });

/** A browser's localStorage and the tab list as tabs.ts saves it (persistTabs) and reads it (restoreTabs). */
function browser() {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
  return {
    storage,
    save: (key: string, tabs: Tab[], activeTab: string | null) => storage.setItem(key, JSON.stringify({ tabs, activeTab })),
    /** What a fresh page load at the bare address does. */
    reload(key: string) {
      const saved = readSession<Tab>(storage, key);
      return { hadSession: !!saved, plan: planResume(saved?.tabs ?? [], saved?.activeTab ?? null, !!saved) };
    },
  };
}

const KEY = 'steve-tabs:account-a';

test('closing every tab, then reloading, opens nothing', () => {
  const b = browser();
  b.save(KEY, [doc('plate')], 'doc:plate@main');
  assert.equal(b.reload(KEY).plan.kind, 'tab');
  b.save(KEY, [], null);   // the last tab closed (dropTab → persistTabs)
  const again = b.reload(KEY);
  assert.deepEqual(again.plan, { kind: 'empty' });
  assert.equal(again.hadSession, true);
});

test('closing one document does not bring it back; the other tab reopens', () => {
  const b = browser();
  b.save(KEY, [doc('plate'), doc('bracket')], 'doc:plate@main');
  b.save(KEY, [doc('bracket')], 'doc:bracket@main');   // plate closed, bracket took over
  const plan = b.reload(KEY).plan;
  assert.equal(plan.kind, 'tab');
  assert.equal((plan as { tab: Tab }).tab.id, 'bracket');
});

test('a session whose active tab cannot reopen starts empty, never on the latest document', () => {
  const b = browser();
  b.save(KEY, [blank('new:1')], 'new:1');
  assert.deepEqual(b.reload(KEY).plan, { kind: 'empty' });
  // Another tab of the session is used when the active one was lost.
  b.save(KEY, [doc('bracket')], null);
  const plan = b.reload(KEY).plan;
  assert.equal(plan.kind, 'tab');
});

test('only a browser with no saved session at all may fall back to the latest document', () => {
  const b = browser();
  assert.deepEqual(b.reload(KEY).plan, { kind: 'latest' });
  assert.equal(b.reload(KEY).hadSession, false);
  b.save('steve-tabs:account-b', [], null);
  assert.deepEqual(b.reload(KEY).plan, { kind: 'latest' });   // another account's session is not this one's
  assert.deepEqual(b.reload('steve-tabs:account-b').plan, { kind: 'empty' });
});

test('closing is kept per account: each signed-in account has its own list', () => {
  const b = browser();
  b.save('steve-tabs:owner-new', [], null);
  b.save('steve-tabs:owner-old', [doc('plate')], 'doc:plate@main');
  assert.equal(b.reload('steve-tabs:owner-new').plan.kind, 'empty');
  assert.equal(b.reload('steve-tabs:owner-old').plan.kind, 'tab');
});

test('corrupt or missing storage is no session', () => {
  const bad = { getItem: () => '{nope' };
  assert.equal(readSession(bad, KEY), null);
  assert.equal(readSession({ getItem: () => JSON.stringify({ tabs: 'x' }) }, KEY), null);
  assert.equal(readSession(null, KEY), null);
  assert.deepEqual(readSession({ getItem: () => JSON.stringify({ tabs: [], activeTab: null }) }, KEY), { tabs: [], activeTab: null });
});

test('the server\'s remembered document never overrides the browser\'s session', () => {
  // Hosted: shared by every window and device, so never.
  assert.equal(mayRestoreServerContext({ hosted: true, hadSession: false, bareAddress: true }), false);
  assert.equal(mayRestoreServerContext({ hosted: true, hadSession: true, bareAddress: true }), false);
  // Desktop: only on a first start with no tab list, at the bare address.
  assert.equal(mayRestoreServerContext({ hosted: false, hadSession: true, bareAddress: true }), false);
  assert.equal(mayRestoreServerContext({ hosted: false, hadSession: false, bareAddress: false }), false);
  assert.equal(mayRestoreServerContext({ hosted: false, hadSession: false, bareAddress: true }), true);
});

test('only a document, model, new or empty parameter chooses what opens', () => {
  const p = (query: string) => new URLSearchParams(query);
  assert.equal(addressChooses(p('')), false);
  assert.equal(addressChooses(p('ui=phone')), false);
  assert.equal(addressChooses(p('folder=abc&utm_source=x')), false);
  for (const query of ['document=1', 'model=1', 'build=1', 'new=1', 'empty=1']) assert.equal(addressChooses(p(query)), true, query);
});

test('wiring: boot resumes the session before it opens the latest document; closing the last tab saves an empty list', () => {
  const actions = src('state/actions.ts');
  const boot = actions.slice(actions.indexOf('export async function boot('));
  const resume = boot.indexOf('!addressChooses(params) && resume && await resume()');
  const latest = boot.indexOf('await openDocument(latestDocument.id)');
  assert.ok(resume > 0 && latest > resume);

  const tabs = src('state/tabs.ts');
  assert.match(tabs, /useApp\.subscribe\(\(state\) => \[state\.tabs, state\.activeTab\] as const, persistTabs/);
  const drop = tabs.slice(tabs.indexOf('async function dropTab'));
  assert.match(drop.slice(0, drop.indexOf('\n}')), /if \(next\) \{ set\(\{ activeTab: next\.key \}\); return load\(next\); \}\s*clearWorkspace\(\);/);
  // The tab list is written at once, not on a timer a reload can lose.
  const persist = tabs.slice(tabs.indexOf('export function persistTabs'));
  assert.ok(!/setTimeout|debounce/.test(persist.slice(0, persist.indexOf('\n}'))));
  assert.match(tabs, /hadSession = !!saved/);
});

test('wiring: the CAD server\'s remembered document is gated by the session rules, and a hosted pending result never opens a closed workspace', () => {
  const local = src('localDesktop.ts');
  assert.match(local, /context\.document && mayRestoreServerContext\(\{ hosted: isHostedWorkspace\(\), hadSession: hasSavedSession\(\), bareAddress: restoreInitial \}\)/);
  assert.match(local, /isHostedWorkspace\(\) && !get\(\)\.doc\.open/);
});
