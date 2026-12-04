/**
 * Local unit tests for the hosted CAD SI app-start wait (src/auth/serverReady.ts). No network, no Worker.
 */
import {
  cadServerWaitEnabled,
  formatWaitElapsed,
  requestCadReady,
  setCadServerWait,
  waitForCadServer,
  type CadReadyStatus,
} from '../src/auth/serverReady.ts';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const status = (state: CadReadyStatus['state'], extra: Partial<CadReadyStatus> = {}): CadReadyStatus => ({
  state,
  message: `msg-${state}`,
  elapsed_ms: 0,
  cold_start: false,
  ...extra,
});

function jsonResponse(body: unknown, httpStatus = 200): Response {
  return new Response(JSON.stringify(body), { status: httpStatus, headers: { 'content-type': 'application/json' } });
}

check('flag starts off', cadServerWaitEnabled() === false);
setCadServerWait(true);
check('flag can turn on', cadServerWaitEnabled() === true);
setCadServerWait(false);
check('flag can turn off', cadServerWaitEnabled() === false);

check('elapsed 0 seconds', formatWaitElapsed(0) === '0 seconds');
check('elapsed 1 second', formatWaitElapsed(999) === '0 seconds' && formatWaitElapsed(1000) === '1 second');
check('elapsed 24 seconds', formatWaitElapsed(24000) === '24 seconds');
check('elapsed 2 minutes', formatWaitElapsed(120000) === '2 minutes');
check('elapsed 2 minutes 5 seconds', formatWaitElapsed(125000) === '2 minutes 5 seconds');

{
  const result = await requestCadReady(false, async () => jsonResponse({}, 404));
  check('GET 404 is unsupported', result === 'unsupported', result);
}
{
  const result = await requestCadReady(true, async () => jsonResponse({}, 404));
  check('POST 404 is unsupported', result === 'unsupported', result);
}

{
  const methods: string[] = [];
  const result = await requestCadReady(false, async (_url, init) => {
    methods.push(init?.method ?? 'GET');
    return jsonResponse(status('asleep'));
  });
  check('GET returns asleep and does not POST', result !== 'unsupported' && result.state === 'asleep' && methods.join() === 'GET', { result, methods });
}

{
  let clock = 0;
  const calls: string[] = [];
  const answers = [status('starting', { cold_start: true }), status('restoring'), status('ready')];
  const result = await waitForCadServer({
    now: () => clock,
    sleep: async () => { clock += 500; },
    pollMs: 500,
    timeoutMs: 10_000,
    fetch: async (_url, init) => {
      calls.push(init?.method ?? 'GET');
      return jsonResponse(answers.shift() ?? status('ready'));
    },
  });
  check('POST once then GET until ready', result.status.state === 'ready' && result.methods.join() === 'POST,GET,GET' && calls.join() === 'POST,GET,GET', result);
  check('cold_start preserved from first answer until overwritten', result.status.cold_start === false);
}

{
  const result = await waitForCadServer({
    now: () => 0,
    sleep: async () => undefined,
    fetch: async () => jsonResponse({}, 404),
  });
  check('unsupported server is treated as ready with a POST only', result.status.state === 'ready' && result.methods.join() === 'POST', result);
}

{
  const result = await waitForCadServer({
    now: () => 0,
    fetch: async () => jsonResponse(status('failed', { message: 'The CAD server could not start. Try again in a minute.' })),
  });
  check('failed POST stops without polling GET', result.status.state === 'failed' && result.methods.join() === 'POST' && result.status.message.includes('could not start'), result);
}

{
  let clock = 0;
  const result = await waitForCadServer({
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    pollMs: 1000,
    timeoutMs: 2500,
    fetch: async (_url, init) => jsonResponse(status(init?.method === 'POST' ? 'starting' : 'starting')),
  });
  check('timeout becomes a labeled failure', result.status.state === 'failed' && result.status.message.includes('taking too long') && result.methods[0] === 'POST' && result.methods.slice(1).every((m) => m === 'GET'), result);
}

{
  const result = await waitForCadServer({
    now: () => 0,
    fetch: async () => jsonResponse({ detail: 'no' }, 403),
  });
  check('403 is a failure, not a wake retry loop', result.status.state === 'failed' && result.methods.join() === 'POST', result);
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
