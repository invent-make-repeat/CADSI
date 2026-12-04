/**
 * Hosted CAD SI only: after Cloudflare Access has let the person in, wait until the CAD server is
 * ready before the app opens the workspace. The Worker advertises this with cad_server_wait on
 * /v1/auth/config. GET /studio/ready never starts the container; POST starts it if needed.
 * A server that doesn't implement the wait (404, or no flag) is treated as already ready.
 */
export type CadReadyState = 'asleep' | 'starting' | 'restoring' | 'ready' | 'failed';

export interface CadReadyStatus {
  state: CadReadyState;
  message: string;
  elapsed_ms: number;
  cold_start: boolean;
}

export const STUDIO_READY_PATH = '/studio/ready';
export const CAD_WAIT_TIMEOUT_MS = 4 * 60 * 1000;
export const CAD_WAIT_POLL_MS = 500;

const FALLBACK: Record<CadReadyState, string> = {
  asleep: 'The CAD server is not running yet.',
  starting: 'Starting the CAD server…',
  restoring: 'Loading saved models…',
  ready: 'The CAD server is ready.',
  failed: 'The CAD server could not start. Try again in a minute.',
};

let waitEnabled = false;
export const setCadServerWait = (enabled: boolean) => { waitEnabled = enabled; };
export const cadServerWaitEnabled = () => waitEnabled;

export function formatWaitElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return total === 1 ? '1 second' : `${total} seconds`;
  const min = minutes === 1 ? '1 minute' : `${minutes} minutes`;
  if (seconds === 0) return min;
  return `${min} ${seconds === 1 ? '1 second' : `${seconds} seconds`}`;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface CadWaitOptions {
  fetch?: FetchFn;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeoutMs?: number;
  pollMs?: number;
  signal?: AbortSignal;
}

const sleepFn = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); return; }
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); }, { once: true });
});

function asStatus(data: unknown, fallback: CadReadyState): CadReadyStatus {
  const body = (data && typeof data === 'object') ? data as Record<string, unknown> : {};
  const state = (['asleep', 'starting', 'restoring', 'ready', 'failed'] as const).includes(body.state as CadReadyState)
    ? body.state as CadReadyState
    : fallback;
  return {
    state,
    message: typeof body.message === 'string' && body.message.trim() ? body.message : FALLBACK[state],
    elapsed_ms: typeof body.elapsed_ms === 'number' && Number.isFinite(body.elapsed_ms) ? Math.max(0, body.elapsed_ms) : 0,
    cold_start: body.cold_start === true,
  };
}

async function readStatus(response: Response, fallback: CadReadyState): Promise<CadReadyStatus> {
  try { return asStatus(await response.json(), fallback); } catch { return asStatus(null, fallback); }
}

/**
 * One request. `start` POSTs (may start the container). Otherwise GET (never starts it).
 * 404 means this server has no wait and the app may continue.
 */
export async function requestCadReady(start: boolean, fetchFn: FetchFn = fetch, signal?: AbortSignal): Promise<CadReadyStatus | 'unsupported'> {
  const response = await fetchFn(STUDIO_READY_PATH, { method: start ? 'POST' : 'GET', signal, headers: start ? { 'content-type': 'application/json' } : undefined });
  if (response.status === 404) return 'unsupported';
  if (!response.ok) {
    const status = await readStatus(response, 'failed');
    if (response.status >= 500) return { ...status, state: status.state === 'failed' ? 'failed' : 'starting', message: status.message || FALLBACK.starting };
    return { ...status, state: 'failed', message: status.message || 'Could not check the CAD server. Try again.' };
  }
  return readStatus(response, start ? 'starting' : 'asleep');
}

export interface CadWaitResult {
  status: CadReadyStatus;
  /** Requests in order, so tests can check POST happens once and later polls are GET. */
  methods: string[];
}

/** POST once to start the CAD server if needed, then poll GET until it is ready, failed, or the wait times out. */
export async function waitForCadServer(options: CadWaitOptions = {}): Promise<CadWaitResult> {
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepFn;
  const timeoutMs = options.timeoutMs ?? CAD_WAIT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? CAD_WAIT_POLL_MS;
  const methods: string[] = [];
  const startedAt = now();

  const once = async (start: boolean): Promise<CadReadyStatus> => {
    methods.push(start ? 'POST' : 'GET');
    const result = await requestCadReady(start, fetchFn, options.signal);
    if (result === 'unsupported') return { state: 'ready', message: FALLBACK.ready, elapsed_ms: Math.max(0, now() - startedAt), cold_start: false };
    return { ...result, elapsed_ms: Math.max(result.elapsed_ms, now() - startedAt) };
  };

  let status = await once(true);
  while (status.state !== 'ready' && status.state !== 'failed') {
    if (now() - startedAt >= timeoutMs) {
      return { status: { ...status, state: 'failed', message: 'The CAD server is taking too long. You can try again.' }, methods };
    }
    await sleep(pollMs, options.signal);
    if (now() - startedAt >= timeoutMs) {
      return { status: { ...status, state: 'failed', message: 'The CAD server is taking too long. You can try again.' }, methods };
    }
    status = await once(false);
  }
  return { status, methods };
}
