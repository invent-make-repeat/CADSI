/** The class (public, internal or confidential) of the open 3D model. The server keeps it in the document's project.steve
 *  (steve_desktop/doc_class.py); a new model is pending until the person chooses here. */
import { create } from 'zustand';
import { api } from '@/lib/api';
import type { ClassInfo, ModelClass } from './documentClassText';

export type { ClassInfo, ModelClass } from './documentClassText';
export { CLASS_CHOICES, needsClass, pendingNote } from './documentClassText';
interface ClassState { documentId: string | null; info: ClassInfo | null; saving: boolean; error: string }

export const useModelClass = create<ClassState>(() => ({ documentId: null, info: null, saving: false, error: '' }));

export async function loadClass(documentId: string | null): Promise<ClassInfo | null> {
  if (!documentId) { useModelClass.setState({ documentId: null, info: null, error: '' }); return null; }
  try {
    const info = await api<ClassInfo>(`/v1/documents/${documentId}/classification`);
    useModelClass.setState({ documentId, info, error: '' });
    return info;
  } catch (error) {
    useModelClass.setState({ documentId, info: null, error: (error as Error).message });
    return null;
  }
}

export async function chooseClass(documentId: string, level: ModelClass): Promise<boolean> {
  useModelClass.setState({ saving: true, error: '' });
  try {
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
