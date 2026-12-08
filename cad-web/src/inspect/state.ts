/**
 * The Design ribbon's Inspect tools (Clearance, Mass, Wall thickness): which one is open, what it measured and on what
 * basis. Display only: nothing here is written into the design. The numbers come from inspect/core.ts (fast, on the
 * displayed mesh) or from the CAD server's own exact results (inspect/exact.ts) when the person asks for Exact.
 */
import { create } from 'zustand';
import { touchCommands } from '@/commandEpoch';
import type { Basis, V3 } from './core';

export type InspectMode = 'clearance' | 'mass' | 'wall' | 'profile' | 'stackup';

export const INSPECT_TITLES: Record<InspectMode, string> = { clearance: 'Clearance', mass: 'Mass properties', wall: 'Wall thickness', profile: 'Profile section', stackup: 'Stack-up' };

export interface InspectRow { label: string; value: string; emphasis?: boolean; title?: string }
/** What the viewport marks: a dimension line, a point (centre of gravity), and sampled clash points (with their cell size). */
export interface InspectMarks {
  line?: { a: V3; b: V3; label: string } | null; point?: V3 | null; clash?: { points: V3[]; cell: number } | null;
  /** Weak spots, orange: a line (a tongue's mouth) or a point (a sharp inside corner), each labelled. */
  weak?: { a: V3; b?: V3; label: string }[];
  /** A closed outline drawn on the sketch or face (the profile measured). */
  outline?: V3[][];
}

export interface InspectResult {
  mode: InspectMode;
  title: string;
  rows: InspectRow[];
  basis: Basis;
  /** Plain words: what the basis means for these numbers. */
  basisNote: string;
  marks: InspectMarks;
  /** The headline number in mm / g, for a check later (inspect/checks). */
  value: number | null;
  unit: string;
  /** Model version it was measured on: a newer model makes it stale. */
  version: number;
  /** What it measured (tree labels). */
  targets: string[];
}

interface InspectState {
  mode: InspectMode | null;
  busy: boolean;
  error: string | null;
  result: InspectResult | null;
}

export const useInspect = create<InspectState>(() => ({ mode: null, busy: false, error: null, result: null }));
useInspect.subscribe((state, previous) => { if (state.mode !== previous.mode) touchCommands(); });

export function toggleInspect(mode: InspectMode) {
  useInspect.setState((state) => ({ mode: state.mode === mode ? null : mode, result: null, error: null, busy: false }));
}
export const closeInspect = () => useInspect.setState({ mode: null, result: null, error: null, busy: false });
