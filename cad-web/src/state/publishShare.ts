/**
 * Publish the open project as a read-only snapshot on Cloudflare Pages (File > Share, or the Share button). The server
 * (steve_desktop/cad_share.py) builds the share and deploys it; this store holds what the dialog shows. The Cloudflare
 * token is never handled here: the server looks it up in the Settings vault, then the environment, then the Keychain.
 */
import { create } from 'zustand';
import { api } from '@/lib/api';

export type { PublishRecord, ShareInfo, PublishPhase, ShareLevel } from './publishShareText';
export { lastPublished, publishBlocker, needsCloudSetup, CLOUD_STORAGE_SECTION, SHARE_DOMAINS, checkSharePath, addressLink, ADDRESS_NOTE, SHARE_CHOICES, initialLevel, classChangeNote } from './publishShareText';
import type { ShareInfo, PublishPhase, ShareLevel } from './publishShareText';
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

/** Records the domain and path chosen for this share on the server. Nothing is published, bound or sent to Cloudflare. */
export async function saveShareAddress(documentId: string, domain: string, path: string): Promise<string | null> {
  try {
    const info = await api<ShareInfo>(`/v1/documents/${documentId}/share/address`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domain, path }) });
    if (usePublish.getState().documentId === documentId) usePublish.setState({ info });
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export async function publishShare(documentId: string, level: ShareLevel) {
  usePublish.setState({ phase: 'publishing', error: '' });
  try {
    const info = await api<ShareInfo>(`/v1/documents/${documentId}/share/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level }) });
    usePublish.setState({ info, phase: 'done' });
  } catch (error) {
    // The server's message is already plain language; keep the setup steps visible by refreshing the state too.
    usePublish.setState({ phase: 'error', error: (error as Error).message });
    void api<ShareInfo>(`/v1/documents/${documentId}/share`).then((info) => usePublish.setState({ info })).catch(() => undefined);
  }
}
