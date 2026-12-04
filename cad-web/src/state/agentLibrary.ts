/**
 * The agent library: STEP files an agent put in the signed-in person's CAD SI library with an agent token. Hosted
 * CAD SI only. They become ordinary documents in the person's "Agent library" folder (a library folder, so File →
 * Libraries lists it and links its parts and designs at a pinned revision, and File → Open opens them for editing):
 * one solid becomes a part, several become a design with a component per solid.
 *
 * The hosted Worker does the conversion through the CAD server's own Import and documents (POST /studio/library/sync),
 * only for files that are new or changed, and asked only from here: when File, File → Open or Libraries… is used.
 * Listing (/studio/library) never reaches the CAD server. If the person edited a document since, an agent's new
 * file waits until they take it (File → Take agent update). The agent token is never used here.
 * Where the route doesn't exist (the desktop app) all of this stays off.
 */
import { create } from 'zustand';
import { toast } from '@/state/store';
import { runSyncRounds, type SyncAnswer } from './agentSync';

export type AgentCadState = 'not_importable' | 'new' | 'changed' | 'current' | 'update_waiting' | 'failed';
export interface AgentLibraryFile {
  path: string; size: number;
  cad: { state: AgentCadState; document_id: string | null; kind: string | null; revision: number | null; error?: string } | null;
}

/** files null: not available here (or not read yet). */
export const useAgentLibrary = create<{ files: AgentLibraryFile[] | null; syncing: boolean }>(() => ({ files: null, syncing: false }));

const BASE = '/studio/library';
const json = { credentials: 'same-origin' as const, headers: { accept: 'application/json' } };
export const agentFileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const needsWork = (file: AgentLibraryFile) => file.cad?.state === 'new' || file.cad?.state === 'changed';

export async function refreshAgentLibrary(): Promise<AgentLibraryFile[] | null> {
  try {
    const response = await fetch(`${BASE}?limit=1000`, json);
    const body = response.ok && (response.headers.get('content-type') ?? '').includes('application/json') ? await response.json() as { files?: AgentLibraryFile[] } : null;
    useAgentLibrary.setState({ files: Array.isArray(body?.files) ? body.files : null });
  } catch { /* The last list stays; the next open reads it again. */ }
  return useAgentLibrary.getState().files;
}


/**
 * Turns new or changed agent-library files into documents (and, with `take`, applies waiting updates over the person's
 * edits as a new revision). Does nothing, and wakes nothing, when there is nothing to do. True when documents changed.
 */
let running: Promise<boolean> | null = null;
export function syncAgentLibrary(take: string[] = []): Promise<boolean> {
  // One at a time: a second caller (File → Open while File's own sync runs) waits for the same result.
  const next: Promise<boolean> = running && !take.length ? running : (running ?? Promise.resolve(false)).catch(() => false).then(() => syncOnce(take));
  if (next !== running) { running = next; void next.finally(() => { if (running === next) running = null; }); }
  return next;
}

async function syncOnce(take: string[]): Promise<boolean> {
  const files = await refreshAgentLibrary();
  if (!files || (!take.length && !files.some(needsWork))) return false;
  useAgentLibrary.setState({ syncing: true });
  const done = { created: [] as string[], updated: [] as string[], waiting: [] as string[], failed: [] as { path: string; error: string }[] };
  try {
    const run = await runSyncRounds({
      take,
      send: async (body) => {
        const response = await fetch(`${BASE}/sync`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`The library answered ${response.status}.`);
        return await response.json() as SyncAnswer;
      },
      onAnswer: (answer) => { if (Array.isArray(answer.files)) useAgentLibrary.setState({ files: answer.files as AgentLibraryFile[] }); },
    });
    done.created.push(...run.created); done.updated.push(...run.updated); done.waiting.push(...run.waiting); done.failed.push(...run.failed);
    if (run.stillBusy) toast('info', 'Agent library', 'Another request is still adding the agent’s files. Open File → Open again in a minute.');
  } catch (error) {
    toast('danger', 'Agent library', `Couldn’t add the agent’s files: ${(error as Error).message}`);
  } finally {
    useAgentLibrary.setState({ syncing: false });
  }
  const names = (paths: string[]) => paths.map(agentFileName).join(', ');
  if (done.created.length || done.updated.length) {
    toast('success', 'Agent library', [done.created.length ? `Added ${names(done.created)}.` : '', done.updated.length ? `New revision of ${names(done.updated)}.` : '',
      'Find them in File → Open → Agent library.'].filter(Boolean).join(' '));
  }
  if (done.waiting.length) toast('info', 'Agent library update waiting', `You edited ${names(done.waiting)}, so it was left as you saved it. File → Take agent update applies the agent’s file as a new revision.`);
  if (done.failed.length) toast('warning', 'Agent library', `Couldn’t turn ${names(done.failed.map((f) => f.path))} into a document: ${done.failed[0].error}`);
  return done.created.length + done.updated.length > 0;
}
