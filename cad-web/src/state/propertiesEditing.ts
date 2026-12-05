/** Which Part number / Description editor is open in the Inspector (the lower fields are hidden until Edit is clicked there). One at a time;
 *  a key names the thing being edited (the document itself, or an instance of the open design), so selecting something else closes it. */
import { useSyncExternalStore } from 'react';

let editing: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export const startEditing = (key: string) => { editing = key; emit(); };
export const stopEditing = () => { if (editing !== null) { editing = null; emit(); } };
export const isEditing = (key: string) => editing === key;
export function useEditing(key: string): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => editing === key, () => false);
}
