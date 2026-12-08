/**
 * The stack-up table being edited: rows kept per saved document in this browser as a draft. Pinning it as a check keeps
 * its rows with the check (in the Worker on cadsi.studio), so the check re-runs and agents can read the chain.
 */
import { create } from 'zustand';
import { get } from '@/state/store';
import { setting } from '@/settings/store';
import { lengthText } from '@/lib/format';
import { cleanRows, contributions, stackup, type StackRow } from './stackup';
import type { InspectResult } from './state';

export const useStackup = create<{ rows: StackRow[]; documentId: string | null }>(() => ({ rows: [], documentId: null }));
const key = (id: string | null) => `cadsi-stackup:${id ?? 'unsaved'}`;

export function loadStackup() {
  const id = get().doc.saved?.id ?? null;
  if (useStackup.getState().documentId === id && useStackup.getState().rows.length) return;
  let rows: StackRow[] = [];
  try { rows = cleanRows(JSON.parse(localStorage.getItem(key(id)) ?? '[]')); } catch { rows = []; }
  useStackup.setState({ rows, documentId: id });
}

export function setRows(rows: StackRow[]) {
  const clean = rows.slice(0, 30);
  useStackup.setState({ rows: clean });
  try { localStorage.setItem(key(useStackup.getState().documentId), JSON.stringify(clean)); } catch { /* storage full: the table still works */ }
}

export function stackupResult(rows: StackRow[], version: number): InspectResult | string {
  if (!rows.length) return 'Add the dimensions of the chain: + for those that open the gap, − for those that close it.';
  const units = setting('display.units');
  const len = (v: number) => lengthText(v, units, 4);
  const r = stackup(rows);
  const share = contributions(rows);
  const top = share.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s)[0];
  return {
    mode: 'stackup', title: `${rows.length} dimension${rows.length === 1 ? '' : 's'}`, basis: 'exact',
    basisNote: 'Arithmetic on the dimensions as typed (not measured from the model). RSS takes each tolerance as ±3σ and the parts as independent.',
    rows: [
      { label: 'Nominal', value: len(r.nominal), emphasis: true },
      { label: 'Worst case', value: `${len(r.worst.min)} to ${len(r.worst.max)}`, emphasis: true, title: 'Every dimension at the end of its band that pushes the result the same way' },
      { label: 'RSS (±3σ)', value: `${len(r.rss.mean)} ± ${len(r.rss.band)}`, title: 'Band centre, ± root sum of squares of the half-bands' },
      { label: 'RSS range', value: `${len(r.rss.min)} to ${len(r.rss.max)}` },
      ...(top && top.s > 0 ? [{ label: 'Largest share', value: `${rows[top.i].name || `Row ${top.i + 1}`} (${Math.round(top.s * 100)}%)`, title: 'Its tolerance width over the total: tighten this one first' }] : []),
    ],
    marks: {}, value: r.worst.min, unit: 'mm', version, targets: rows.map((row) => row.name).filter(Boolean).slice(0, 8),
  };
}
