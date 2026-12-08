/**
 * Near-miss at the current pose: every pair of placed parts closer than a minimum clearance, measured in the browser on
 * the displayed meshes where the mechanism is now (no server, no rebuild). Display only: nothing is saved in the design.
 */
import { create } from 'zustand';
import { get } from '@/state/store';
import { viewer } from '@/viewport/viewer';
import { pairsWithin } from './nearMissCore';
import { soupOf, wholeModel, type Target } from '@/inspect/run';

export interface NearMiss { a: Target; b: Target; distance: number; overlaps: boolean }
interface NearMissState { limit: number; checking: boolean; found: NearMiss[] | null; checked: number; at: number | null; note: string | null }

const stored = () => { try { const v = Number(localStorage.getItem('cadsi-near-miss-limit')); return Number.isFinite(v) && v > 0 ? v : 1; } catch { return 1; } };
export const useNearMiss = create<NearMissState>(() => ({ limit: stored(), checking: false, found: null, checked: 0, at: null, note: null }));
export function setNearMissLimit(limit: number) {
  if (!(limit >= 0)) return;
  useNearMiss.setState({ limit, found: null });
  try { localStorage.setItem('cadsi-near-miss-limit', String(limit)); } catch { /* keep in memory */ }
}

/** Pairs of the given parts closer than `limit` (overlaps first, then by gap). Bounding boxes skip far pairs. */
export function nearMisses(targets: Target[], limit: number): { found: NearMiss[]; checked: number } {
  const { found, checked } = pairsWithin(targets.map((t) => soupOf(t.meshes)), limit);
  return { found: found.map((hit) => ({ a: targets[hit.i], b: targets[hit.j], distance: hit.distance, overlaps: hit.overlaps })), checked };
}

export function checkNearMisses() {
  const model = viewer.model;
  if (!model) return;
  const targets = wholeModel(model);
  if (targets.length < 2) { useNearMiss.setState({ found: [], checked: 0, note: 'Needs two or more placed parts.' }); return; }
  if (targets.length > 60) { useNearMiss.setState({ found: null, note: 'More than 60 parts: isolate the ones to check first.' }); return; }
  useNearMiss.setState({ checking: true, note: null });
  // Let the panel show "Checking…" before the work.
  setTimeout(() => {
    try {
      const { found, checked } = nearMisses(targets, useNearMiss.getState().limit);
      useNearMiss.setState({ found, checked, checking: false, at: get().modelVersion });
    } catch (error) { useNearMiss.setState({ checking: false, note: (error as Error).message }); }
  }, 0);
}
