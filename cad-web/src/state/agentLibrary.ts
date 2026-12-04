/**
 * The agent library: files an agent put in the signed-in person's CAD SI library with an agent token
 * (PUT /api/v1/agent/library/files/<path>). Hosted CAD SI only. File → Libraries lists them under Agent library;
 * choosing a STEP or Fusion file opens the usual Import dialog with it.
 *
 * Read through the hosted app's own signed-in route (/studio/library), never with an agent token, and never from the
 * CAD server, so listing doesn't start it. Where that route doesn't exist (the desktop app) the section stays hidden.
 */
import { create } from 'zustand';
import { toast } from '@/state/store';
import { isImportName, startImport } from '@/state/imports';

export interface AgentLibraryFile { path: string; size: number; updated_at: string | number }

/** null: not available here (or not read yet); otherwise the first page of files and the library's total. */
export const useAgentLibrary = create<{ files: AgentLibraryFile[] | null; total: number }>(() => ({ files: null, total: 0 }));

export const AGENT_LIBRARY_EMPTY = 'Files an agent uploads to your library show here.';
const BASE = '/studio/library';
const SHOWN = 50;

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
export const agentFileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const agentFileImportable = (path: string) => isImportName(path);

export async function refreshAgentLibrary(): Promise<void> {
  try {
    const response = await fetch(`${BASE}?limit=${SHOWN}`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!response.ok || !(response.headers.get('content-type') ?? '').includes('application/json')) { useAgentLibrary.setState({ files: null, total: 0 }); return; }
    const body = await response.json() as { files?: AgentLibraryFile[]; total_files?: number };
    if (!Array.isArray(body.files)) { useAgentLibrary.setState({ files: null, total: 0 }); return; }
    useAgentLibrary.setState({ files: body.files, total: typeof body.total_files === 'number' ? body.total_files : body.files.length });
  } catch { /* The last list stays; the next open reads it again. */ }
}

/** Downloads the file from the library and hands it to the Import dialog (which checks it on the CAD server). */
export async function importAgentFile(path: string) {
  if (!agentFileImportable(path)) return;
  try {
    const response = await fetch(`${BASE}/files/${encodePath(path)}`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(response.status === 404 ? 'It isn’t in your library any more.' : `The library answered ${response.status}.`);
    const blob = await response.blob();
    startImport(new File([blob], agentFileName(path), { type: 'application/octet-stream' }));
  } catch (error) {
    toast('danger', `Couldn’t open ${agentFileName(path)}`, (error as Error).message);
  }
}
