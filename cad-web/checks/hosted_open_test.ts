/**
 * Local unit tests for hosted CAD SI's Open and account behavior: the hosted flag (src/hosted.ts), the Studio client staying
 * off when hosted, the agent-library request loop (src/state/agentSync.ts), and the top-left CAD SI lockup linking to "/"
 * only when hosted (src/shell/brandHome.ts, BrandLockup). No network, no Worker.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHostedWorkspace, setHostedWorkspace } from '../src/hosted.ts';
import { brandHomeHref } from '../src/shell/brandHome.ts';
import { runSyncRounds, type SyncAnswer } from '../src/state/agentSync.ts';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

check('not hosted by default (the desktop app keeps its source switch)', isHostedWorkspace() === false);
setHostedWorkspace(true);
check('hosted once the Worker says so', isHostedWorkspace() === true);
setHostedWorkspace(false);
check('and off again', isHostedWorkspace() === false);

const answer = (over: Partial<SyncAnswer> = {}): SyncAnswer => ({ created: [], updated: [], waiting: [], failed: [], remaining: 0, files: [], ...over });

{
  const calls: unknown[] = [];
  const queue = [answer({ created: ['a.step', 'b.step', 'c.step'], remaining: 1 }), answer({ created: ['d.step'] })];
  const run = await runSyncRounds({ send: async (body) => { calls.push(body); return queue.shift()!; } });
  check('keeps asking until nothing remains and gathers every file', run.created.join() === 'a.step,b.step,c.step,d.step' && calls.length === 2 && !run.stillBusy, { run, calls });
}
{
  let clock = 0; const slept: number[] = []; const calls: unknown[] = [];
  const queue = [answer({ busy: true, remaining: 4 }), answer({ busy: true, remaining: 4 }), answer({ updated: ['x.step'] })];
  const run = await runSyncRounds({ take: ['x.step'], now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; }, send: async (body) => { calls.push(body); return queue.shift()!; } });
  check('a busy answer is retried after a pause, not given up on', run.updated.join() === 'x.step' && slept.length === 2 && !run.stillBusy, { run, slept });
  check('the take list is sent again until a request gets through', JSON.stringify(calls) === JSON.stringify([{ take: ['x.step'] }, { take: ['x.step'] }, { take: ['x.step'] }]), calls);
}
{
  let clock = 0; let n = 0;
  const run = await runSyncRounds({ busyGiveUpMs: 10_000, busyRetryMs: 3000, now: () => clock, sleep: async (ms) => { clock += ms; }, send: async () => { n++; return answer({ busy: true, remaining: 2 }); } });
  check('still busy after the give-up time: stops and says so', run.stillBusy === true && run.created.length === 0 && n >= 2 && n <= 6, { n, run });
}
{
  const run = await runSyncRounds({ send: async () => answer({ failed: [{ path: 'bad.step', error: 'No solids in this file.' }] }) });
  check('a file that failed is reported with its reason', run.failed.length === 1 && run.failed[0]!.error === 'No solids in this file.', run);
}
{
  let threw = false;
  try { await runSyncRounds({ send: async () => { throw new Error('The library answered 500.'); } }); } catch { threw = true; }
  check('a failed request surfaces to the caller (it shows a message)', threw);
}

// ---- Top-left CAD SI lockup (site root when hosted; not a link in the desktop app) ----
check('hosted lockup links to the site base URL', brandHomeHref(true) === '/');
check('desktop lockup is not a link to /', brandHomeHref(false) === null);

const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(here, '..', 'src', rel), 'utf8');
const brand = src('shell/BrandLockup.tsx');
const top = src('shell/TopBar.tsx');
const phoneBar = src('phone/PhoneTopBar.tsx');
const share = src('share/ShareShell.tsx');

check('BrandLockup uses the hosted href helper', /brandHomeHref\(isHostedWorkspace\(\)\)/.test(brand));
check('hosted lockup is an <a> to href with aria-label CAD SI home', /if \(href\) return <a className=\{className\} href=\{href\} aria-label="CAD SI home">/.test(brand));
check('desktop lockup is a non-link div', /return <div className=\{className\}>\{inner\}<\/div>/.test(brand));
check('compact phone lockup is omitted in the desktop app', /if \(compact && !href\) return null/.test(brand));
check('lockup wordmark is CAD SI with a space', /id="wordmark">CAD SI</.test(brand) && !/>CADSI</.test(brand));
check('BrandLockup does not swallow the click', !/preventDefault/.test(brand));
check('TopBar renders BrandLockup and no longer swallows the home click', /<BrandLockup \/>/.test(top) && !/styles\.brand/.test(top) && !/Wordmark/.test(top) && !/href="\/"/.test(top));
check('phone top bar shows the compact hosted lockup, not in place of the document title', /<BrandLockup compact \/>/.test(phoneBar) && /id="phone-title"/.test(phoneBar));
check('share desktop lockup already links to /', /className=\{top\.brand\} href="\/"/.test(share) && /className=\{top\.wordmark\}>CAD SI</.test(share));
check('share phone lockup already links to /', /className=\{phone\.iconButton\} href="\/"/.test(share));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
