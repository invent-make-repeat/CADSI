/**
 * The request loop behind File → Open / Libraries for the agent library (hosted CAD SI): asks the Worker to turn new
 * or changed agent STEP files into documents, a few per request, until none remain. If another request holds the
 * Worker's sync lock (a second tab, or an earlier request the browser dropped), it asks again a few seconds later
 * instead of giving up silently, and says so when it finally stops. No network of its own: `send` is the fetch.
 */
export interface SyncAnswer { created: string[]; updated: string[]; waiting: string[]; failed: { path: string; error: string }[]; remaining: number; busy?: boolean; files: unknown[] }

export interface SyncRun {
  created: string[]; updated: string[]; waiting: string[]; failed: { path: string; error: string }[];
  /** The last answer's file list, when there was one. */
  files: unknown[] | null;
  /** Stopped while another sync still held the lock, with files left to do. */
  stillBusy: boolean;
}

export interface SyncOptions {
  send: (body: { take?: string[] }) => Promise<SyncAnswer>;
  take?: string[];
  maxRounds?: number;
  busyRetryMs?: number;
  busyGiveUpMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onAnswer?: (answer: SyncAnswer) => void;
}

export async function runSyncRounds(options: SyncOptions): Promise<SyncRun> {
  const { send, take = [], maxRounds = 50, busyRetryMs = 3000, busyGiveUpMs = 3 * 60 * 1000 } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const run: SyncRun = { created: [], updated: [], waiting: [], failed: [], files: null, stillBusy: false };
  let busySince: number | null = null;
  let sentTake = false;
  for (let round = 0; round < maxRounds; round++) {
    // The "take" list goes with the first request that gets through (a busy answer did nothing).
    const answer = await send(!sentTake && take.length ? { take } : {});
    options.onAnswer?.(answer);
    run.files = answer.files;
    if (answer.busy) {
      busySince ??= now();
      if (now() - busySince >= busyGiveUpMs) { run.stillBusy = true; break; }
      await sleep(busyRetryMs);
      continue;
    }
    busySince = null;
    sentTake = true;
    run.created.push(...answer.created); run.updated.push(...answer.updated); run.waiting.push(...answer.waiting); run.failed.push(...answer.failed);
    if (!answer.remaining) break;
  }
  return run;
}
