/** Words and rules for the model-class prompt; no imports, so they can be tested alone. */
export type ModelClass = 'public' | 'internal' | 'confidential';
export interface ClassInfo { classification: ModelClass; pending: boolean; legacy: boolean }

/** Colour-blind-safe: blue, orange and purple, each with its own shape and words (never colour alone, never red against green). */
export const CLASS_CHOICES: { id: ModelClass; label: string; shape: string; color: string; help: string }[] = [
  { id: 'public', label: 'Public', shape: '○', color: '#0072b2', help: 'Anyone may see it. Grok can read and edit it, and it can go in a public share.' },
  { id: 'internal', label: 'Internal', shape: '◐', color: '#e69f00', help: 'Grok can read and edit it, and it can go in a private share. It cannot go in a public share.' },
  { id: 'confidential', label: 'Confidential', shape: '●', color: '#6a3d9a', help: 'Grok cannot see it, and it cannot go in any share or export.' },
];

/** The prompt opens for a model still waiting for its class: a new pending model, or one from before the gate (no key). */
export function needsClass(info: ClassInfo | null): boolean {
  return !!info && (info.pending || info.legacy);
}

/** What the dialog says while the choice is open: the model stays closed until it is made. */
export function pendingNote(info: ClassInfo | null): string {
  if (!needsClass(info)) return '';
  const prefix = info?.legacy
    ? 'This model was made before classes existed, so it has no class chosen yet. '
    : '';
  return prefix + 'Until you choose, this model is treated as confidential: Grok cannot see it and it stays out of every share and export.';
}
