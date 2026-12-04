/**
 * Local unit tests for hosted CAD SI's Open and account behavior: the hosted flag (src/hosted.ts), the Studio client staying
 * off when hosted, and the agent-library request loop (src/state/agentSync.ts). No network, no Worker.
 */
import { isHostedWorkspace, setHostedWorkspace } from '../src/hosted.ts';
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

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
