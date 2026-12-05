/**
 * Page docs (hosted CAD SI only): web pages an agent stored in the person's library with their images, models, PDFs,
 * videos, data and styles, navigable like the site they came from. They are library items of their own: a page doc
 * may be linked to Parts or Designs and nested in a folder, but needs neither. The Worker lists them
 * (GET /studio/pages) and gives a short-lived view address for one (POST /studio/pages/<id>/open); the viewer shows it
 * in a sandboxed frame (it never runs as cadsi.studio). Where the routes don't exist (the desktop app) this stays off.
 */
import { create } from 'zustand';
import { toast } from '@/state/store';
import { isHostedWorkspace } from '@/hosted';

export interface PageDoc {
  id: string; name: string; revision: number; state: 'present' | 'in_trash'; entry: string;
  folder: { id: string; path: string | null } | null;
  linked_documents: { id: string; name: string | null; kind: string | null; state: string }[];
  files: number; role: 'owner' | 'editor' | 'reviewer';
}
export interface PageDocView { id: string; name: string; url: string; role: PageDoc['role']; linked: PageDoc['linked_documents'] }

export const usePageDocs = create<{ list: PageDoc[] | null; viewer: PageDocView | null }>(() => ({ list: null, viewer: null }));

const BASE = '/studio/pages';
const post = (path: string, body: unknown = {}) => fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });

export async function refreshPageDocs(): Promise<PageDoc[] | null> {
  if (!isHostedWorkspace()) return null;
  try {
    const response = await fetch(BASE, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    const body = response.ok && (response.headers.get('content-type') ?? '').includes('application/json') ? await response.json() as { page_docs?: PageDoc[] } : null;
    usePageDocs.setState({ list: Array.isArray(body?.page_docs) ? body.page_docs : null });
  } catch { /* the last list stays */ }
  return usePageDocs.getState().list;
}

export async function openPageDoc(doc: Pick<PageDoc, 'id' | 'name' | 'role' | 'linked_documents'>): Promise<void> {
  try {
    const response = await post(`${BASE}/${encodeURIComponent(doc.id)}/open`);
    const body = await response.json() as { url?: string; detail?: { message?: string } };
    if (!response.ok || typeof body.url !== 'string' || !body.url.startsWith('/studio/page-view/')) throw new Error(body.detail?.message ?? `The library answered ${response.status}.`);
    usePageDocs.setState({ viewer: { id: doc.id, name: doc.name, url: body.url, role: doc.role, linked: doc.linked_documents ?? [] } });
  } catch (error) {
    toast('warning', 'Docs', `Couldn’t open ${doc.name}: ${(error as Error).message}`);
  }
}
export const closePageDoc = () => usePageDocs.setState({ viewer: null });

/** Owner only: Trash is a state; nothing is deleted. */
export async function setPageDocTrashed(doc: Pick<PageDoc, 'id' | 'name'>, trashed: boolean): Promise<void> {
  const response = await post(`${BASE}/${encodeURIComponent(doc.id)}/${trashed ? 'trash' : 'restore'}`).catch(() => null);
  if (!response?.ok) { toast('warning', 'Docs', trashed ? `Couldn’t move ${doc.name} to Trash.` : `Couldn’t restore ${doc.name}.`); return; }
  if (trashed) closePageDoc();
  toast('info', 'Docs', trashed ? `${doc.name} is in Trash. File → Docs in Trash restores it.` : `${doc.name} is back.`);
  await refreshPageDocs();
}
