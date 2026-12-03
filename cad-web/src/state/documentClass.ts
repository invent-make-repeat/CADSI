/** The class (public, internal or confidential) of the open 3D model.
 *  A new model is chosen at File > New and held in the session until first save, then written to project.steve
 *  (steve_desktop/doc_class.py). Grok cannot read or change it. */
import { create } from 'zustand';
import { api } from '@/lib/api';
import { get, patchDoc, set } from './store';
import type { ClassInfo, ModelClass } from './documentClassText';

export type { ClassInfo, ModelClass } from './documentClassText';
export { CLASS_CHOICES, needsClass, pendingNote } from './documentClassText';
interface ClassState { documentId: string | null; info: ClassInfo | null; saving: boolean; error: string }

export const useModelClass = create<ClassState>(() => ({ documentId: null, info: null, saving: false, error: '' }));

const pendingInfo = (): ClassInfo => ({ classification: 'confidential', pending: true, legacy: false });
const chosenInfo = (level: ModelClass): ClassInfo => ({ classification: level, pending: false, legacy: false });

/** Keep the unsaved choice on the live document and its tab, so a tab switch or first save still has it. */
function remember(level: ModelClass | 'pending') {
  patchDoc({ classification: level });
  const key = get().activeTab;
  if (key) set((state) => ({ tabs: state.tabs.map((tab) => (tab.key === key ? { ...tab, classification: level } : tab)) }));
}

export function showPendingPrompt() {
  remember('pending');
  useModelClass.setState({ documentId: null, info: pendingInfo(), error: '', saving: false });
  set({ dialog: 'classify' });
  void setUnsavedClass('pending');
}

export async function setUnsavedClass(level: ModelClass | 'pending'): Promise<ClassInfo | null> {
  try {
    const info = await api<ClassInfo>('/v1/local/classification', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ classification: level, unsaved_key: get().activeTab }),
    });
    useModelClass.setState({ documentId: null, info, error: '' });
    return info;
  } catch (error) {
    useModelClass.setState({ error: (error as Error).message });
    return null;
  }
}

export async function loadClass(documentId: string | null): Promise<ClassInfo | null> {
  if (!documentId) {
    try {
      const info = await api<ClassInfo>('/v1/local/classification');
      useModelClass.setState({ documentId: null, info, error: '' });
      return info;
    } catch (error) {
      const held = get().doc.classification;
      const info = held && held !== 'pending' ? chosenInfo(held) : pendingInfo();
      useModelClass.setState({ documentId: null, info, error: (error as Error).message });
      return info;
    }
  }
  try {
    const info = await api<ClassInfo>(`/v1/documents/${documentId}/classification`);
    useModelClass.setState({ documentId, info, error: '' });
    return info;
  } catch (error) {
    useModelClass.setState({ documentId, info: null, error: (error as Error).message });
    return null;
  }
}

export async function chooseClass(documentId: string | null, level: ModelClass): Promise<boolean> {
  useModelClass.setState({ saving: true, error: '' });
  try {
    if (!documentId) {
      const info = await setUnsavedClass(level);
      if (!info) { useModelClass.setState({ saving: false }); return false; }
      remember(level);
      useModelClass.setState({ info, saving: false });
      return true;
    }
    const info = await api<ClassInfo>(`/v1/documents/${documentId}/classification`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ classification: level }),
    });
    useModelClass.setState({ info, saving: false });
    return true;
  } catch (error) {
    useModelClass.setState({ saving: false, error: (error as Error).message });
    return false;
  }
}
