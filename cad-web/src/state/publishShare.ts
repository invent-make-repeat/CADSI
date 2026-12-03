/**
 * Publish the open project as a read-only snapshot on Cloudflare Pages (File > Share, or the Share button). The server
 * (steve_desktop/cad_share.py) builds the share and deploys it; this store holds what the dialog shows. The Cloudflare
 * token is never handled here: the server looks it up in the Settings vault, then the environment, then the Keychain.
 */
import { create } from 'zustand';
import { api } from '@/lib/api';

export type { PublishRecord, ShareInfo, PublishPhase } from './publishShareText';
export { lastPublished, publishBlocker, needsCloudSetup, CLOUD_STORAGE_SECTION } from './publishShareText';
import type { ShareInfo, PublishPhase } from './publishShareText';
interface PublishState { documentId: string | null; info: ShareInfo | null; phase: PublishPhase; error: string; loading: boolean }

export const usePublish = create<PublishState>(() => ({ documentId: null, info: null, phase: 'idle', error: '', loading: false }));

export async function loadShare(documentId: string | null) {
  if (!documentId) { usePublish.setState({ documentId: null, info: null, phase: 'idle', error: '' }); return; }
  usePublish.setState({ documentId, loading: true, phase: 'idle', error: '' });
  try {
    const info = await api<ShareInfo>(`/v1/documents/${documentId}/share`);
    if (usePublish.getState().documentId === documentId) usePublish.setState({ info, loading: false });
  } catch (error) {
    usePublish.setState({ loading: false, phase: 'error', error: (error as Error).message });
  }
}

export async function publishShare(documentId: string) {
  usePublish.setState({ phase: 'publishing', error: '' });
  try {
    const info = await api<ShareInfo>(`/v1/documents/${documentId}/share/publish`, { method: 'POST' });
    usePublish.setState({ info, phase: 'done' });
  } catch (error) {
    // The server's message is already plain language; keep the setup steps visible by refreshing the state too.
    usePublish.setState({ phase: 'error', error: (error as Error).message });
    void api<ShareInfo>(`/v1/documents/${documentId}/share`).then((info) => usePublish.setState({ info })).catch(() => undefined);
  }
}
