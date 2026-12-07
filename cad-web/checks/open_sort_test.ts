/**
 * Open page sorting: arrange() reorders by each column in both directions, and OpenDialog
 * wires the sort dropdown, the list headers and a reverse control to the same state.
 *
 *   node --import ./checks/register.mjs checks/open_sort_test.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arrange, defaultSortDir, kindLabel, type SortDir, type SortKey } from '../src/lib/librarySort.ts';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const names = <T extends { name: string }>(rows: T[]) => rows.map((row) => row.name);

const file = (
  over: Partial<{ name: string; kind: string; updated_at: string; created_at: string; revision: number; branch_count: number }>,
) => ({
  name: 'Item',
  kind: 'part',
  updated_at: '2026-01-01T00:00:00Z',
  created_at: '2025-01-01T00:00:00Z',
  revision: 1,
  branch_count: 0,
  ...over,
});

const docs = [
  file({ name: 'Bracket', kind: 'part', updated_at: '2026-03-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z', revision: 3, branch_count: 1 }),
  file({ name: 'alpha', kind: 'design', updated_at: '2026-02-01T00:00:00Z', created_at: '2025-06-01T00:00:00Z', revision: 10, branch_count: 0 }),
  file({ name: 'Widget 2', kind: 'part', updated_at: '2026-04-01T00:00:00Z', created_at: '2026-02-01T00:00:00Z', revision: 1, branch_count: 4 }),
  file({ name: 'Widget 10', kind: 'circuit', updated_at: '2026-01-15T00:00:00Z', created_at: '2026-01-15T00:00:00Z', revision: 2, branch_count: 2 }),
];

check('default direction is newest-first for dates and counts, A to Z for name and kind',
  defaultSortDir('modified') === 'desc' && defaultSortDir('created') === 'desc'
  && defaultSortDir('versions') === 'desc' && defaultSortDir('branches') === 'desc'
  && defaultSortDir('name') === 'asc' && defaultSortDir('kind') === 'asc');

check('modified desc (default) is newest first',
  names(arrange(docs, '', 'all', 'modified')).join() === 'Widget 2,Bracket,alpha,Widget 10');
check('modified asc is oldest first',
  names(arrange(docs, '', 'all', 'modified', 'asc')).join() === 'Widget 10,alpha,Bracket,Widget 2');

check('name asc uses numeric-aware A to Z',
  names(arrange(docs, '', 'all', 'name')).join() === 'alpha,Bracket,Widget 2,Widget 10');
check('name desc is Z to A',
  names(arrange(docs, '', 'all', 'name', 'desc')).join() === 'Widget 10,Widget 2,Bracket,alpha');

check('kind asc is by kind label, then name',
  names(arrange(docs, '', 'all', 'kind')).join() === 'Widget 10,alpha,Bracket,Widget 2'
  && kindLabel('circuit') === 'Circuit');
check('kind desc reverses that order',
  names(arrange(docs, '', 'all', 'kind', 'desc')).join() === 'Widget 2,Bracket,alpha,Widget 10');

check('versions desc is highest revision first',
  names(arrange(docs, '', 'all', 'versions')).join() === 'alpha,Bracket,Widget 10,Widget 2');
check('versions asc is lowest first',
  names(arrange(docs, '', 'all', 'versions', 'asc')).join() === 'Widget 2,Widget 10,Bracket,alpha');

check('branches desc is most branches first',
  names(arrange(docs, '', 'all', 'branches')).join() === 'Widget 2,Widget 10,Bracket,alpha');
check('branches asc is fewest first',
  names(arrange(docs, '', 'all', 'branches', 'asc')).join() === 'alpha,Bracket,Widget 10,Widget 2');

check('created desc is newest created first',
  names(arrange(docs, '', 'all', 'created')).join() === 'Widget 2,Widget 10,Bracket,alpha');
check('created asc is oldest created first',
  names(arrange(docs, '', 'all', 'created', 'asc')).join() === 'alpha,Bracket,Widget 10,Widget 2');

check('a kind filter still applies while sorting',
  names(arrange(docs, '', 'part', 'name')).join() === 'Bracket,Widget 2');
check('every query word must appear in the name',
  names(arrange(docs, 'widget', 'all', 'name')).join() === 'Widget 2,Widget 10');
check('missing branch_count is treated as zero',
  names(arrange([file({ name: 'None' }), file({ name: 'Some', branch_count: 2 })], '', 'all', 'branches')).join() === 'Some,None');

// Clicking a header again toggles direction; a new column starts at its default.
function afterClick(prev: { sort: SortKey; dir: SortDir }, key: SortKey) {
  return { sort: key, dir: (prev.sort === key ? (prev.dir === 'asc' ? 'desc' : 'asc') : defaultSortDir(key)) as SortDir };
}
{
  let state: { sort: SortKey; dir: SortDir } = { sort: 'modified', dir: 'desc' };
  state = afterClick(state, 'name');
  check('a Name header click starts A to Z', state.sort === 'name' && state.dir === 'asc');
  state = afterClick(state, 'name');
  check('a second Name click reverses to Z to A', state.sort === 'name' && state.dir === 'desc');
  state = afterClick(state, 'versions');
  check('a Versions click starts high to low', state.sort === 'versions' && state.dir === 'desc');
  state = afterClick(state, 'versions');
  check('a second Versions click reverses to low to high', state.sort === 'versions' && state.dir === 'asc');
  const namesNow = names(arrange(docs, '', 'all', state.sort, state.dir));
  check('the list follows that reversed versions order', namesNow.join() === 'Widget 2,Widget 10,Bracket,alpha');
}

const here = dirname(fileURLToPath(import.meta.url));
const dialog = readFileSync(join(here, '..', 'src', 'dialogs', 'OpenDialog.tsx'), 'utf8');
const css = readFileSync(join(here, '..', 'src', 'dialogs', 'OpenDialog.module.css'), 'utf8');

for (const key of ['name', 'kind', 'versions', 'branches', 'modified'] as const) {
  check(`list header for ${key} is a button bound to that column`,
    new RegExp(`key: '${key}'`).test(dialog) && /sortByColumn\(col\.key\)/.test(dialog) && /data-sort-key=\{col\.key\}/.test(dialog));
}
check('Kind, Versions and Branches are sort options in the dropdown',
  /value: 'kind', label: 'Kind'/.test(dialog) && /value: 'versions'/.test(dialog) && /value: 'branches'/.test(dialog) && /value: 'created'/.test(dialog));
check('dropdown and headers share sort and dir, and a new dropdown choice uses the default direction',
  /setPrefs\(\(prev\) => \(\{ \.\.\.prev, sort: value, dir: value === prev\.sort \? prev\.dir : defaultSortDir\(value\) \}\)\)/.test(dialog));
check('clicking the same header toggles ascending and descending',
  /prev\.sort === key \? \(prev\.dir === 'asc' \? 'desc' : 'asc'\) : defaultSortDir\(key\)/.test(dialog));
check('a toolbar reverse control works in grid and list view',
  /data-testid="open-sort-dir"/.test(dialog) && /prev\.dir === 'asc' \? 'desc' : 'asc'/.test(dialog));
check('the active header exposes aria-sort for the current direction',
  /aria-sort=\{ariaSort\}/.test(dialog) && /dir === 'asc' \? 'ascending' : 'descending'/.test(dialog));
check('header clicks are not swallowed by the file list handlers',
  /onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}/.test(dialog) && /event\.stopPropagation\(\); sortByColumn/.test(dialog));
check('arrange is called with the current direction',
  /arrange\([^)]*sort, dir\)/.test(dialog));
check('the chosen sort and direction are persisted',
  /JSON\.stringify\(\{ view, sort, dir \}\)/.test(dialog));
check('header direction arrows follow aria-sort, not a first-button CSS hack',
  /aria-sort='ascending'/.test(css) && /aria-sort='descending'/.test(css) && !/first-of-type::after/.test(css));
check('active sort styling uses the accent color, not red versus green',
  /\.listHead button\[data-active\] \{ color: var\(--ws\); \}/.test(css) && /\.sortDir \{[\s\S]*color: var\(--ws\);/.test(css)
  && !/data-active.*(?:red|green)|(?:red|green).*data-active/.test(css));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
