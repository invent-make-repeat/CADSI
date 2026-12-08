/**
 * Runs the Inspect tools on what is selected (in the viewport or the tree): the targets' displayed meshes in world mm,
 * then inspect/core.ts. Fast and in the browser; Exact asks the CAD server (inspect/exact.ts).
 */
import * as THREE from 'three';
import { get, type Pick } from '@/state/store';
import { viewer } from '@/viewport/viewer';
import type { FaceInfo, ModelRuntime } from '@/viewport/model';
import { setting } from '@/settings/store';
import { lengthText, mass as massText, num, volumeText } from '@/lib/format';
import { currentAssignments, assignmentOf, density, materialRecord } from '@/lib/materials';
import { bodyOfFace } from '@/modeling/bodies';
import { clearance, combineMass, massProperties, principal, wallThickness, type MassPart, type Soup, type V3 } from './core';
import { corners, minWall, regions, sectionProps, tongue, torsion } from '@/profile/section';
import { stackupResult, useStackup } from './stackupState';
import { faceSource, sketchSource, toWorld, type ProfileSource } from '@/profile/source';
import { useInspect, INSPECT_TITLES, type InspectMode, type InspectResult, type InspectRow } from './state';

export const MESH_NOTE = 'Fast: measured on the displayed mesh, which approximates curved faces. Close, not exact.';

const units = () => setting('display.units');
const len = (value: number) => lengthText(value, units(), 3);
const pos = (p: V3) => p.map((v) => num(units() === 'in' ? v / 25.4 : v, units() === 'in' ? 4 : 2)).join(', ') + ` ${units()}`;

export interface Target { node: string; label: string; meshes: THREE.Mesh[] }

/** The meshes (shown faces) under a tree node. */
function meshesOf(model: ModelRuntime, node: string): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  model.objects.get(node)?.traverse((object) => {
    if (object instanceof THREE.Mesh && object.userData.face && !object.userData.lazyFace && model.isShown(object)) out.push(object);
  });
  return out;
}

/** What each pick stands for: a component as itself; a face, edge or vertex as the body (tree node) it is on. Duplicates once. */
export function targetsOf(model: ModelRuntime, picks: Pick[]): Target[] {
  const seen = new Set<string>();
  const out: Target[] = [];
  for (const pick of picks) {
    if (seen.has(pick.node)) continue;
    seen.add(pick.node);
    const meshes = meshesOf(model, pick.node);
    if (meshes.length) out.push({ node: pick.node, label: model.tree[pick.node]?.name ?? 'Body', meshes });
  }
  return out;
}

/** Every shown top-level item (the whole model). */
export function wholeModel(model: ModelRuntime): Target[] {
  const root = model.tree[model.rootId];
  const ids = root?.children.length ? root.children : [model.rootId];
  return ids.map((id) => ({ node: id, label: model.tree[id]?.name ?? 'Model', meshes: meshesOf(model, id) })).filter((t) => t.meshes.length);
}

/** World-space triangles of some meshes, 9 numbers each. */
export function soupOf(meshes: THREE.Mesh[]): Soup {
  let count = 0;
  for (const mesh of meshes) count += (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count);
  const out = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  let at = 0;
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    const n = index ? index.count : position.count;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      out[at++] = v.x; out[at++] = v.y; out[at++] = v.z;
    }
  }
  return out.subarray(0, at - (at % 9));
}

/** g/cm³ of the body a face mesh is on: the build's own mass ÷ volume, else its material, else the code's assignment. */
export function densityOfMesh(model: ModelRuntime, mesh: THREE.Mesh): number | null {
  const info = bodyOfFace(model, mesh.userData.face as FaceInfo);
  const body = info.body ? info.summary?.bodies[info.body] : undefined;
  if (body?.mass && body.volume) return (body.mass / body.volume) * 1000;
  const fromBody = density(materialRecord(body?.material ?? null));
  if (fromBody) return fromBody;
  if (model.build.kind === 'part') {
    const assigned = assignmentOf(currentAssignments(get().modeling, info.summary), info.body);
    return density(materialRecord(assigned?.material ?? null));
  }
  return null;
}

const tensorRows = (inertia: number[][], unit: string, scale: number): InspectRow[] => {
  const p = principal(inertia).map((value) => value * scale);
  return [
    { label: 'Ixx, Iyy, Izz', value: `${[inertia[0][0], inertia[1][1], inertia[2][2]].map((x) => num(x * scale, 4)).join(', ')} ${unit}`, title: 'About the centre of gravity, along the model axes' },
    { label: 'Ixy, Iyz, Izx', value: `${[inertia[0][1], inertia[1][2], inertia[2][0]].map((x) => num(x * scale, 4)).join(', ')} ${unit}`, title: 'Products of inertia (tensor convention: negated)' },
    { label: 'Principal', value: `${p.map((x) => num(x, 4)).join(', ')} ${unit}`, title: 'Principal moments about the centre of gravity' },
  ];
};

/** Mass, centre of gravity and inertia of the targets (or the whole model), fast on the mesh, with each body's material. */
export function massResult(model: ModelRuntime, targets: Target[], version: number): InspectResult {
  const parts: MassPart[] = [];
  let missing = 0, volume = 0;
  const geometric: Soup[] = [];
  for (const target of targets) {
    // One soup per body density, so bodies of different materials keep their own density.
    const groups = new Map<number | null, THREE.Mesh[]>();
    for (const mesh of target.meshes) { const rho = densityOfMesh(model, mesh); groups.set(rho, [...(groups.get(rho) ?? []), mesh]); }
    for (const [rho, meshes] of groups) {
      const soup = soupOf(meshes);
      geometric.push(soup);
      const props = massProperties(soup);
      volume += props.volume;
      if (rho) parts.push({ props, density: rho }); else missing += props.volume;
    }
  }
  const combined = combineMass(parts);
  const rows: InspectRow[] = [{ label: 'Volume', value: volumeText(volume, units(), 1) }];
  let point: V3 | null = null;
  if (combined) {
    rows.unshift({ label: 'Mass', value: massText(combined.mass), emphasis: true });
    rows.push({ label: 'Centre of gravity', value: pos(combined.cog) });
    rows.push(...tensorRows(combined.inertia, 'kg·mm²', 1e-3));
    point = combined.cog;
  } else {
    const props = massProperties(geometric.length === 1 ? geometric[0] : joinAll(geometric));
    rows.push({ label: 'Centroid', value: pos(props.centroid), title: 'Of the volume (no material, so no mass)' });
    point = props.centroid;
  }
  if (combined && targets.length > 1) {
    // Assembly breakdown: each item's mass and share, heaviest first (up to 8).
    const each = targets.map((target) => {
      let m = 0;
      const groups = new Map<number | null, THREE.Mesh[]>();
      for (const mesh of target.meshes) { const rho = densityOfMesh(model, mesh); groups.set(rho, [...(groups.get(rho) ?? []), mesh]); }
      for (const [rho, meshes] of groups) if (rho) m += massProperties(soupOf(meshes)).volume * rho / 1000;
      return { label: target.label, m };
    }).sort((a, b) => b.m - a.m);
    for (const item of each.slice(0, 8)) rows.push({ label: `· ${item.label}`, value: `${massText(item.m)} (${Math.round((item.m / combined.mass) * 100)}%)`, title: 'Share of the total mass' });
    if (each.length > 8) rows.push({ label: '· others', value: `${each.length - 8} more` });
  }
  if (missing > 0) rows.push({ label: 'No material', value: volumeText(missing, units(), 1), title: 'Bodies without a material (Modify › Material) are left out of the mass' });
  return { mode: 'mass', title: targets.length === 1 ? targets[0].label : `${targets.length} items`, rows, basis: 'mesh', basisNote: MESH_NOTE,
    marks: { point }, value: combined ? combined.mass : null, unit: 'g', version, targets: targets.map((t) => t.label) };
}

const joinAll = (soups: Soup[]) => {
  const out = new Float32Array(soups.reduce((n, s) => n + s.length, 0));
  let at = 0;
  for (const s of soups) { out.set(s, at); at += s.length; }
  return out;
};

export function clearanceResult(targets: Target[], version: number): InspectResult {
  const [a, b] = targets;
  const result = clearance(soupOf(a.meshes), soupOf(b.meshes));
  const rows: InspectRow[] = [
    { label: result.intersects ? 'Clash' : 'Minimum gap', value: result.intersects ? 'Parts overlap' : len(result.distance), emphasis: true },
  ];
  if (result.overlap) rows.push({ label: 'Overlap volume', value: `≈ ${volumeText(result.overlap.volume, units(), 1)}`, title: `Estimated from ${result.overlap.samples.toLocaleString('en-US')} sample points in the overlapping box` });
  if (!result.intersects) rows.push({ label: 'Closest points', value: `${pos(result.a)} → ${pos(result.b)}` });
  return {
    mode: 'clearance', title: `${a.label} ↔ ${b.label}`, rows, basis: 'mesh',
    basisNote: MESH_NOTE + (result.overlap ? ' Overlap volume is sampled on a grid.' : ''),
    marks: { line: result.intersects ? null : { a: result.a, b: result.b, label: len(result.distance) }, clash: result.overlap ? { points: result.overlap.points.slice(0, 4000), cell: result.overlap.cell } : null },
    value: result.distance, unit: 'mm', version, targets: [a.label, b.label],
  };
}

export function wallResult(targets: Target[], version: number): InspectResult | string {
  const soup = soupOf(targets.flatMap((t) => t.meshes));
  const wall = wallThickness(soup);
  if (!wall) return 'No opposite wall was found. Wall thickness needs a closed solid.';
  return {
    mode: 'wall', title: targets.length === 1 ? targets[0].label : `${targets.length} items`, basis: 'mesh', basisNote: `${MESH_NOTE} Rays from ${wall.sampled.toLocaleString('en-US')} faces inward to the opposite wall.`,
    rows: [{ label: 'Thinnest wall', value: len(wall.min), emphasis: true }, { label: 'At', value: pos(wall.from) }],
    marks: { line: { a: wall.from, b: wall.to, label: len(wall.min) } }, value: wall.min, unit: 'mm', version, targets: targets.map((t) => t.label),
  };
}

const area = (value: number) => units() === 'in' ? `${num(value / 645.16, 5)} in²` : `${num(value, 4)} mm²`;
const moment = (value: number) => units() === 'in' ? `${num(value / 416231.43, 5)} in⁴` : `${num(value, 5)} mm⁴`;
const uv = (p: [number, number]) => p.map((v) => num(units() === 'in' ? v / 25.4 : v, units() === 'in' ? 4 : 3)).join(', ') + ` ${units()}`;

/** Profile section of the open sketch's closed profile, or of a picked flat face. */
export function profileResult(source: ProfileSource, version: number): InspectResult | string {
  const rs = regions(source.loops);
  if (!rs.length) return source.from === 'sketch' ? 'The sketch has no closed profile yet.' : 'That face has no closed outline.';
  const props = sectionProps(rs);
  const twist = torsion(rs);
  const wall = minWall(rs);
  const corner = corners(rs);
  const worst = tongue(rs);
  const w = (p: [number, number]) => toWorld(source, p);
  const radius = (spot: { value: number } | null, sharp: number) => !spot ? '—' : spot.value === 0 ? `Sharp (${sharp} corner${sharp === 1 ? '' : 's'})` : len(spot.value);
  const rows: InspectRow[] = [
    { label: 'Area', value: area(props.area), emphasis: true },
    { label: 'Centroid', value: uv(props.centroid), title: source.from === 'sketch' ? 'In sketch coordinates' : 'In a frame on the face (origin at a corner of its mesh)' },
    { label: 'Ixx, Iyy', value: `${moment(props.ixx)}, ${moment(props.iyy)}`, title: 'Second moments of area about the centroid, along the sketch axes' },
    { label: 'Ixy', value: moment(props.ixy) },
    { label: 'Principal I₁, I₂', value: `${moment(props.i1)}, ${moment(props.i2)} at ${num(props.angle, 3)}°`, title: 'Largest and smallest, and the angle of I₁ from the x axis' },
    { label: 'J (torsion)', value: `≈ ${moment(twist.j)}`, title: `Numerical: ${twist.method}. Saint-Venant torsion; about 1% on smooth shapes.` },
    { label: 'Thinnest wall', value: wall ? len(wall.value) : '—', emphasis: !!wall },
    { label: 'Inside corner radius', value: radius(corner.inside, corner.sharpInside), title: 'Smallest concave corner (where a die tongue or a tool wears)' },
    { label: 'Outside corner radius', value: radius(corner.outside, corner.sharpOutside) },
    { label: 'Tongue ratio', value: worst ? `${num(worst.ratio, 3)} (${area(worst.area)} ÷ ${len(worst.mouth)}²)` : 'No open cavity', title: 'Worst opening in the outline: its area ÷ its mouth width squared (mouth: the straight line across it). Extruders treat about 3 and up as hard.' },
  ];
  const weak: NonNullable<InspectResult['marks']['weak']> = [];
  if (worst) weak.push({ a: w(worst.a), b: w(worst.b), label: `tongue ${num(worst.ratio, 2)}` });
  if (corner.inside && corner.inside.value === 0) weak.push({ a: w(corner.inside.at), label: 'sharp inside corner' });
  else if (corner.inside) weak.push({ a: w(corner.inside.at), label: `R ${len(corner.inside.value)}` });
  return {
    mode: 'profile', title: source.label, rows, basis: source.curved ? 'mesh' : 'exact',
    basisNote: source.curved ? 'Curves are measured as the fine polylines drawn for them (sketch arcs in 64 segments per turn, faces as tessellated), so area and moments are very close, not exact. J is numerical either way.'
      : 'Area, centroid and moments are exact for these straight-line profiles. J is numerical (stress function on a grid).',
    marks: { point: w(props.centroid), line: wall?.to ? { a: w(wall.at), b: w(wall.to), label: `wall ${len(wall.value)}` } : null, weak,
      outline: rs.flatMap((r) => [r.outer, ...r.holes]).map((loop) => loop.map(w)) },
    value: wall?.value ?? null, unit: 'mm', version, targets: [source.label],
  };
}

/** What the open tool needs picked, or null when it can run. */
export function needs(mode: InspectMode, count: number): string | null {
  if (mode === 'clearance') return count === 2 ? null : count < 2 ? `Pick two bodies or components (${count} of 2).` : 'Pick exactly two bodies or components.';
  return null;
}

/** Measures the open tool on the selection (Mass and Wall thickness: the whole model when nothing is selected). */
export function runInspect(): void {
  const { mode } = useInspect.getState();
  const model = viewer.model;
  if (mode === 'profile') { runProfile(); return; }
  if (mode === 'stackup') { const r = stackupResult(useStackup.getState().rows, get().modelVersion); useInspect.setState(typeof r === 'string' ? { result: null, error: r } : { result: r, error: null }); return; }
  if (!mode || !model) return;
  const state = get();
  const picked = targetsOf(model, state.selection);
  const targets = picked.length || mode === 'clearance' ? picked : wholeModel(model);
  const missing = needs(mode, targets.length);
  if (missing) { useInspect.setState({ result: null, error: missing }); return; }
  try {
    const result = mode === 'mass' ? massResult(model, targets, state.modelVersion) : mode === 'clearance' ? clearanceResult(targets, state.modelVersion) : wallResult(targets, state.modelVersion);
    if (typeof result === 'string') useInspect.setState({ result: null, error: result });
    else useInspect.setState({ result, error: null });
  } catch (error) {
    useInspect.setState({ result: null, error: `${INSPECT_TITLES[mode]} couldn’t be measured: ${(error as Error).message}` });
  }
}

function runProfile() {
  const model = viewer.model;
  const state = get();
  let source: ProfileSource | string | null = sketchSource();
  if (!source) {
    const face = state.selection.find((pick) => pick.kind === 'face');
    source = face && face.kind === 'face' && model ? faceSource(model, face) : 'Open a sketch with a closed profile, or pick a flat face (the end of an extrusion).';
  }
  try {
    const result = typeof source === 'string' ? source : profileResult(source, state.modelVersion);
    if (typeof result === 'string') useInspect.setState({ result: null, error: result });
    else useInspect.setState({ result, error: null });
  } catch (error) {
    useInspect.setState({ result: null, error: `The profile couldn’t be measured: ${(error as Error).message}` });
  }
}
