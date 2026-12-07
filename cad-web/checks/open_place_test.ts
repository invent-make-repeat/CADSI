/**
 * The Open page comes back to the folder a file was last opened from, and keeps the sort last chosen. Both are kept per
 * browser under the signed-in account's key (like the open tabs), in the existing Open prefs. A folder that is gone or
 * in Trash falls back to All documents; a shared folder's link still decides.
 *
 *   node --import ./checks/register.mjs checks/open_place_test.ts
 */
import { readFileSync } from 'node:fs';

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
};

const { readOpenPrefs, writeOpenPrefs, rememberedFolder, rememberFolder, OPEN_PREFS } = await import('../src/dialogs/openPlace.ts');
const { useAccount } = await import('../src/auth/auth.ts');

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

// No account: the plain key, the one the sort fix already wrote.
mem.set(OPEN_PREFS, JSON.stringify({ view: 'list', sort: 'name', dir: 'asc' }));
check('an older saved sort is read as before', readOpenPrefs().sort === 'name' && readOpenPrefs().dir === 'asc');
check('nothing remembered yet: top level', rememberedFolder() === null);

rememberFolder('folder-a');
check('the folder a file was opened from is remembered', rememberedFolder() === 'folder-a');
check('remembering the folder keeps the saved sort', readOpenPrefs().sort === 'name' && readOpenPrefs().view === 'list');

writeOpenPrefs({ sort: 'modified', dir: 'desc' });
check('changing the sort keeps the remembered folder', rememberedFolder() === 'folder-a' && readOpenPrefs().sort === 'modified');

rememberFolder(null);
check('a file opened from the top level is remembered as the top level', rememberedFolder() === null);

// Signed in: kept under the account's key, like the open tabs.
useAccount.setState({ account: { workspace: 'ws-1' } as never });
mem.clear();
mem.set(OPEN_PREFS, JSON.stringify({ sort: 'kind', dir: 'asc' }));
check('signed in: an older shared sort still carries over', readOpenPrefs().sort === 'kind');
rememberFolder('folder-b');
check('signed in: saved under the account key', mem.has(`${OPEN_PREFS}:ws-1`) && rememberedFolder() === 'folder-b');
useAccount.setState({ account: { workspace: 'ws-2' } as never });
check('another account on this browser does not see it', rememberedFolder() === null);
useAccount.setState({ account: null });

mem.set(OPEN_PREFS, '{broken');
check('corrupt storage reads as empty', rememberedFolder() === null && Object.keys(readOpenPrefs()).length === 0);

// Wiring in the Open dialog.
const dialog = readFileSync(new URL('../src/dialogs/OpenDialog.tsx', import.meta.url), 'utf8');
check('Open starts in the remembered folder unless a link names one',
  dialog.includes("useState<string | null>(() => (linking ? get().linkFolder : useReview.getState().folder ?? rememberedFolder()))"));
check('a remembered folder that is gone or in Trash falls back to All documents',
  dialog.includes("if (foldersIn && here && !folders.some((folder) => folder.id === here)) setHere(null);"));
const opens = dialog.match(/rememberOpened\(/g)?.length ?? 0;
check('every way of opening a file remembers its folder (new tab, this tab, several, design link)', opens === 4, { opens });
check('sort and view prefs go through the shared account-keyed store', dialog.includes('writeOpenPrefs({ view, sort, dir })') && !dialog.includes("localStorage.setItem(PREFS"));

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
