/** The class (public, internal or confidential) of the open 3D model.
 *  A new model is chosen at File > New and held in the session until first save, then written to project.steve
 *  (steve_desktop/doc_class.py). Grok cannot read or change it. */
import { create } from 'zustand';
import { api, ApiError } from '@/lib/api';
import { get, patchDoc, set } from './store';
import { setting } from '@/settings/store';
import { resolveDefault, type ClassInfo, type ModelClass } from './documentClassText';

export type { ClassInfo, ModelClass } from './documentClassText';
export { CLASS_CHOICES, DEFAULT_CHOICES, classSummary, needsClass, pendingNote, resolveDefault } from './documentClassText';
/** Making a model Public while it holds confidential data (private costs, its own or a linked child's): the server lists
 *  what would be exposed and needs this one-time confirmation before it goes ahead. */
export interface PublicWarning { documentId: string; exposed: string[]; message: string; confirmToken: string }
interface ClassState { documentId: string | null; info: ClassInfo | null; saving: boolean; error: string; publicWarning: PublicWarning | null }

export const useModelClass = create<ClassState>(() => ({ documentId: null, info: null, saving: false, error: '', publicWarning: null }));

const pendingInfo = (): ClassInfo => ({ classification: 'confidential', pending: true, legacy: false });
const chosenInfo = (level: ModelClass): ClassInfo => ({ classification: level, pending: false, legacy: false });

/** Keep the unsaved choice on the live document and its tab, so a tab switch or first save still has it. */
function remember(level: ModelClass | 'pending') {
  patchDoc({ classification: level });
  const key = get().activeTab;
  if (key) set((state) => ({ tabs: state.tabs.map((tab) => (tab.key === key ? { ...tab, classification: level } : tab)) }));
}

/** The level a new document starts at: Settings > Classification (Internal unless changed). */
export const defaultClass = (): ModelClass => resolveDefault(setting('classification.default'));

/** A new unsaved model gets the default class silently: no dialog. If the server can't take it, the model stays
 *  pending (confidential) and the right panel shows it as Unclassified with a one-click way to set it. */
let applying: string | null = null;
export async function applyDefaultClass(): Promise<void> {
  const key = get().activeTab ?? '';
  const held = get().doc.classification;
  if (applying === key || (held && held !== 'pending')) return;  // Already being given one, or the person already chose.
  applying = key;
  try { await giveDefault(); } finally { applying = null; }
}
async function giveDefault(): Promise<void> {
  const level = defaultClass();
  remember(level);
  useModelClass.setState({ documentId: null, info: chosenInfo(level), error: '', saving: false });
  if (!(await setUnsavedClass(level))) { remember('pending'); useModelClass.setState({ info: pendingInfo() }); }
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

/** Make it Public after the warning: the confirmation is one-time and short-lived. */
export const confirmPublic = (warning: PublicWarning) => chooseClass(warning.documentId, 'public', warning.confirmToken);
export const keepClass = () => useModelClass.setState({ publicWarning: null });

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

export async function chooseClass(documentId: string | null, level: ModelClass, confirmToken?: string): Promise<boolean> {
  useModelClass.setState({ saving: true, error: '', publicWarning: null });
  try {
    if (!documentId) {
      const info = await setUnsavedClass(level);
      if (!info) { useModelClass.setState({ saving: false }); return false; }
      remember(level);
      useModelClass.setState({ info, saving: false });
      return true;
    }
    const info = await api<ClassInfo>(`/v1/documents/${documentId}/classification`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ...(confirmToken ? { 'x-cadsi-confirm-public': confirmToken } : {}) }, body: JSON.stringify({ classification: level }),
    });
    useModelClass.setState({ info, saving: false });
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'public_warning' && documentId) {
      const exposed = Array.isArray(error.data.exposed) ? error.data.exposed.map(String) : [];
      useModelClass.setState({ saving: false, publicWarning: { documentId, exposed, message: error.message, confirmToken: String(error.data.confirm_token ?? '') } });
      return false;
    }
    useModelClass.setState({ saving: false, error: (error as Error).message });
    return false;
  }
}
