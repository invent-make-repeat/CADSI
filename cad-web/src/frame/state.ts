/**
 * The Frame / beam study: members taken from picked edges (straight edges as one member, curved ones such as rings as
 * chords), joints where they meet, supports and loads on joints, one section and material, solved in the browser by
 * solver.ts. Display only: nothing is written into the design or sent anywhere.
 */
import { create } from 'zustand';
import { get, toast } from '@/state/store';
import { viewer } from '@/viewport/viewer';
import { touchCommands } from '@/commandEpoch';
import { MATERIALS, SUPPORTS, sections, solveFrame, type Fix, type FrameResult, type Section, type V3 } from './solver';

export type SupportKind = 'free' | 'fixed' | 'pinned' | 'roller';
export type SectionKind = 'roundTube' | 'rod' | 'rect' | 'rectTube';
export interface FrameSection { kind: SectionKind; a: number; b: number; t: number }
export interface Segment { a: V3; b: V3; label: string }

export interface Solved {
  result: FrameResult;
  /** Solver nodes (joints first, then the points members were split at). */
  nodes: V3[];
  elements: { a: number; b: number; segment: number }[];
  joints: number;
}

interface FrameState {
  open: boolean;
  segments: Segment[];
  joints: V3[];
  supports: Record<number, SupportKind>;
  loads: Record<number, V3>;
  section: FrameSection;
  material: number;
  splitMidspans: boolean;
  solved: Solved | null;
  error: string | null;
  scale: number | null;
}

export const useFrame = create<FrameState>(() => ({
  open: false, segments: [], joints: [], supports: {}, loads: {}, section: { kind: 'roundTube', a: 25, b: 21, t: 2 }, material: 0,
  splitMidspans: false, solved: null, error: null, scale: null,
}));
useFrame.subscribe((s, p) => { if (s.open !== p.open) touchCommands(); });

export const toggleFrame = () => useFrame.setState((s) => ({ open: !s.open }));
export const closeFrame = () => useFrame.setState({ open: false });

export function sectionOf(s: FrameSection): Section {
  switch (s.kind) {
    case 'rod': return sections.rod(s.a);
    case 'rect': return sections.rect(s.a, s.b);
    case 'rectTube': return sections.rectTube(s.a, s.b, s.t);
    default: return sections.roundTube(s.a, Math.min(s.b, s.a - 0.01));
  }
}

const TOL = 0.01;
const same = (p: V3, q: V3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < TOL;

/** Joints: every segment end, merged where they meet (and midpoints when splitting at midspans). */
function jointsOf(segments: Segment[], split: boolean): V3[] {
  const out: V3[] = [];
  const add = (p: V3) => { if (!out.some((q) => same(p, q))) out.push(p); };
  for (const s of segments) { add(s.a); add(s.b); if (split) add([(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2, (s.a[2] + s.b[2]) / 2]); }
  return out;
}

/** Adds the picked edges as members: a straight edge as one, a curved edge (a ring, an arc) as up to 12 chords. */
export function addPickedEdges() {
  const model = viewer.model;
  if (!model) return;
  const picks = get().selection.filter((p) => p.kind === 'edge');
  if (!picks.length) { toast('info', 'Frame / beam', 'Pick the edges that run along the rails or rings (hold Shift for more), then add them.'); return; }
  const next = [...useFrame.getState().segments];
  for (const pick of picks) {
    if (pick.kind !== 'edge') continue;
    const pts = model.worldEdgePoints(pick).map((v) => [v.x, v.y, v.z] as V3);
    if (pts.length < 2) continue;
    const label = model.tree[pick.node]?.name ?? 'Edge';
    // Straight if every point sits on the chord.
    const a = pts[0], b = pts[pts.length - 1];
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const off = (p: V3) => {
      if (chord < 1e-9) return Infinity;
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]].map((x) => x / chord);
      const w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
      const t = w[0] * d[0] + w[1] * d[1] + w[2] * d[2];
      return Math.hypot(w[0] - t * d[0], w[1] - t * d[1], w[2] - t * d[2]);
    };
    if (pts.every((p) => off(p) < Math.max(0.01, chord * 1e-4))) { next.push({ a, b, label }); continue; }
    const closed = same(a, b);
    const count = Math.min(12, pts.length - 1);
    const at = (i: number) => pts[Math.round((i * (pts.length - 1)) / count)];
    for (let i = 0; i < count; i++) next.push({ a: at(i), b: closed && i === count - 1 ? at(0) : at(i + 1), label: `${label} (arc)` });
  }
  setSegments(next.slice(0, 120));
}

export function setSegments(segments: Segment[]) {
  const { splitMidspans } = useFrame.getState();
  useFrame.setState({ segments, joints: jointsOf(segments, splitMidspans), supports: {}, loads: {}, solved: null, error: null });
}

export function setSplit(split: boolean) {
  const { segments } = useFrame.getState();
  useFrame.setState({ splitMidspans: split, joints: jointsOf(segments, split), supports: {}, loads: {}, solved: null, error: null });
}

const DIVISIONS = 6;

/** Builds the solver model (each member between joints split into 6 elements for a smooth deformed shape) and solves. */
export function solve() {
  const { segments, joints, supports, loads, section, material } = useFrame.getState();
  if (!segments.length) { useFrame.setState({ error: 'Add members first: pick edges and press Add picked edges.' }); return; }
  if (!Object.values(supports).some((k) => k && k !== 'free')) { useFrame.setState({ error: 'Add at least one support (fixed, pinned or roller) on a joint.', solved: null }); return; }
  const nodes: V3[] = joints.map((j) => [...j] as V3);
  const elements: Solved['elements'] = [];
  const nodeAt = (p: V3) => { const i = nodes.findIndex((q) => same(p, q)); if (i >= 0) return i; nodes.push(p); return nodes.length - 1; };
  segments.forEach((s, si) => {
    // Break the segment at joints that lie on it (midpoints, or another member's end).
    const d: V3 = [s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]];
    const L = Math.hypot(...d);
    const stops = joints.map((j, ji) => {
      const w = [j[0] - s.a[0], j[1] - s.a[1], j[2] - s.a[2]];
      const t = (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / (L * L);
      const off = Math.hypot(w[0] - t * d[0], w[1] - t * d[1], w[2] - t * d[2]);
      return { t, ji, off };
    }).filter((x) => x.off < TOL && x.t > -1e-9 && x.t < 1 + 1e-9).sort((x, y) => x.t - y.t);
    for (let k = 0; k + 1 < stops.length; k++) {
      const p = joints[stops[k].ji], q = joints[stops[k + 1].ji];
      let prev = stops[k].ji;
      for (let i = 1; i <= DIVISIONS; i++) {
        const f = i / DIVISIONS;
        const n = i === DIVISIONS ? stops[k + 1].ji : nodeAt([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, p[2] + (q[2] - p[2]) * f]);
        if (n !== prev) elements.push({ a: prev, b: n, segment: si });
        prev = n;
      }
    }
  });
  const sec = sectionOf(section), mat = MATERIALS[material] ?? MATERIALS[0];
  const fixed = new Map<number, Fix>();
  for (const [i, k] of Object.entries(supports)) if (k && k !== 'free') fixed.set(Number(i), SUPPORTS[k]);
  const loadMap = new Map<number, number[]>();
  for (const [i, f] of Object.entries(loads)) if (f && f.some((x) => x)) loadMap.set(Number(i), [f[0], f[1], f[2], 0, 0, 0]);
  if (!loadMap.size) { useFrame.setState({ error: 'Add a load (N) on at least one joint.', solved: null }); return; }
  try {
    const result = solveFrame({ nodes, members: elements.map((e) => ({ a: e.a, b: e.b, section: sec, material: mat })), fixed, loads: loadMap });
    let span = 0;
    for (const p of nodes) for (const q of nodes) span = Math.max(span, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
    const scale = result.maxDisplacement.value > 0 ? (0.08 * span) / result.maxDisplacement.value : 1;
    useFrame.setState({ solved: { result, nodes, elements, joints: joints.length }, error: result.stable ? null : 'The frame isn’t held against these loads (it can move freely): add or change supports.', scale });
  } catch (error) { useFrame.setState({ solved: null, error: (error as Error).message }); }
}
