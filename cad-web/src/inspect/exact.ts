/**
 * Exact for the Inspect tools: what the CAD server already computes on the B-rep, never a new service.
 * - Mass: a full build's per-body mass properties (exact volume integrals, design frame) with each body's material
 *   density, the same numbers the motion simulation export uses. Always the whole model.
 * - Clearance (designs): the server's fit check (design.fit_check) on an unsaved preview build of the current source
 *   with one extra fit check for the two instances: exact minimum distance, or exact common volume when they overlap.
 *   Nothing is saved. Parts (bodies inside one part) have no exact distance query: the tool says so.
 * Wall thickness has no exact path on the server: it stays on the mesh, labelled so.
 */
import { Api, withPrintMeshes, type Build, type BodyMesh } from '@/lib/api';
import { get } from '@/state/store';
import { stored } from '@/state/design';
import { setting } from '@/settings/store';
import { lengthText, mass as massText, num, volumeText } from '@/lib/format';
import { kinematicsOf, type FitPair } from '@/motion/kinematics';
import { viewer } from '@/viewport/viewer';
import { combineMass, principal, type V3 } from './core';
import type { InspectResult, InspectRow } from './state';
import type { Target } from './run';

const units = () => setting('display.units');
const pos = (p: number[]) => p.map((v) => num(units() === 'in' ? v / 25.4 : v, units() === 'in' ? 4 : 2)).join(', ') + ` ${units()}`;

async function settle(build: Build, signal: { cancelled: boolean }): Promise<Build> {
  let current = build;
  for (let i = 0; current.status !== 'succeeded' && current.status !== 'failed' && i < 600; i++) {
    if (signal.cancelled) { void Api.cancelBuild(current.id); throw new Error('Cancelled.'); }
    await new Promise((resolve) => setTimeout(resolve, 700));
    current = await Api.build(current.id);
  }
  if (current.status !== 'succeeded') throw new Error(current.error?.trim().split('\n').pop() || 'The build for the exact result failed.');
  return current;
}

function source() {
  const doc = get().doc;
  return { doc, ...stored(doc as never) };
}

/** Exact mass of the whole model from the server's per-body mass properties. */
export async function exactMass(signal: { cancelled: boolean }): Promise<Omit<InspectResult, 'version'>> {
  const displayed = get().displayed;
  if (!displayed) throw new Error('There’s no geometry yet.');
  let build: Build = displayed;
  if (build.mode !== 'full' || build.status !== 'succeeded') {
    const { doc, code, files, links } = source();
    build = await settle(await Api.submit({ kind: doc.kind, name: doc.name || displayed.name, code, files, links, mode: 'full' }), signal);
  }
  build = await withPrintMeshes(build);
  const bodies: BodyMesh[] = (build.metadata?.body_meshes ?? []).filter((b) => b.mass_properties && b.mass_properties.volume_mm3 > 0);
  if (!bodies.length) throw new Error('The server listed no solid bodies with mass properties.');
  const withDensity = bodies.filter((b) => (b.density_g_cm3 ?? 0) > 0);
  const missing = bodies.filter((b) => !((b.density_g_cm3 ?? 0) > 0));
  const parts = withDensity.map((b) => ({ density: b.density_g_cm3!, props: { volume: b.mass_properties!.volume_mm3, centroid: b.mass_properties!.center_of_mass_mm as V3, inertia: b.mass_properties!.inertia_mm5 } }));
  const combined = combineMass(parts);
  const volume = bodies.reduce((sum, b) => sum + b.mass_properties!.volume_mm3, 0);
  const rows: InspectRow[] = [{ label: 'Volume', value: volumeText(volume, units(), 2) }];
  if (combined) {
    const p = principal(combined.inertia).map((x) => num(x * 1e-3, 5));
    rows.unshift({ label: 'Mass', value: massText(combined.mass), emphasis: true });
    rows.push({ label: 'Centre of gravity', value: pos(combined.cog) },
      { label: 'Ixx, Iyy, Izz', value: `${[0, 1, 2].map((k) => num(combined.inertia[k][k] * 1e-3, 5)).join(', ')} kg·mm²`, title: 'About the centre of gravity, along the model axes' },
      { label: 'Principal', value: `${p.join(', ')} kg·mm²` });
  }
  if (missing.length) rows.push({ label: 'No material', value: missing.map((b) => b.name).slice(0, 6).join(', ') + (missing.length > 6 ? '…' : ''), title: 'Left out of the mass: give them a material (Modify › Material)' });
  rows.push({ label: 'Bodies', value: String(bodies.length) });
  return { mode: 'mass', title: 'Whole model', rows, basis: 'exact', basisNote: 'Exact: the CAD server’s volume integrals on the solid geometry (B-rep), whole model, with each body’s material density.',
    marks: { point: combined?.cog ?? null }, value: combined?.mass ?? null, unit: 'g', targets: ['Whole model'] };
}

const DESIGN_VAR = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*Design\(/m;

/** Exact clearance between two placed instances of a design, by the server's fit check on an unsaved build. */
export async function exactClearance(targets: Target[], signal: { cancelled: boolean }): Promise<Omit<InspectResult, 'version'>> {
  const model = viewer.model;
  if (!model || model.build.kind !== 'design') throw new Error('Exact clearance works between placed parts of a design. Inside one part, use the fast result.');
  const names = targets.map((t) => model.instanceOf(t.node)?.name);
  if (names.some((n) => !n)) throw new Error('Pick two placed parts of the design (components or linked parts).');
  const { doc, code, files, links } = source();
  const variable = DESIGN_VAR.exec(code)?.[1];
  if (!variable) throw new Error('The design’s main.py has no Design(...) to check.');
  const extra = `\n${variable}.clearance(default=1000000.0)\n${variable}.fit_check("cadsi_inspect", instances=${JSON.stringify(names)}, motion=False)\n`;
  const result = new RegExp(`^.*=\\s*${variable}\\.result\\(\\)`, 'm').exec(code);
  const checked = result ? code.slice(0, result.index) + extra + code.slice(result.index) : code + extra;
  const build = await settle(await Api.submit({ kind: doc.kind, name: doc.name || model.build.name, code: checked, files, links, mode: 'preview' }), signal);
  const fit = kinematicsOf(build.metadata)?.fits?.find((f) => f.name === 'cadsi_inspect');
  if (!fit) throw new Error('The server ran no fit check for these parts.');
  const same = (p: Pick<FitPair, 'a' | 'b'>) => (p.a === names[0] && p.b === names[1]) || (p.a === names[1] && p.b === names[0]);
  const pair = [...fit.issues, ...fit.intended, ...(fit.touching ?? [])].find(same) as (FitPair | undefined);
  if (!pair) throw new Error('The fit check didn’t report this pair.');
  const overlaps = (pair.overlap_mm3 ?? 0) > 0;
  const rows: InspectRow[] = [{ label: overlaps ? 'Clash' : 'Minimum gap', value: overlaps ? 'Parts overlap' : lengthText(pair.min_distance_mm, units(), 4), emphasis: true }];
  if (overlaps) rows.push({ label: 'Overlap volume', value: volumeText(pair.overlap_mm3!, units(), 3) });
  const [a, b] = pair.points ?? [];
  if (a && b && !overlaps) rows.push({ label: 'Closest points', value: `${pos(a)} → ${pos(b)}` });
  return {
    mode: 'clearance', title: `${targets[0].label} ↔ ${targets[1].label}`, rows, basis: pair.approximate || pair.unverified ? 'mesh' : 'exact',
    basisNote: pair.approximate || pair.unverified ? 'The server could only approximate this pair (its exact boolean failed).' : 'Exact: the CAD server’s fit check on the solid geometry (B-rep), on an unsaved build of the current source.',
    marks: { line: a && b && !overlaps ? { a: a as V3, b: b as V3, label: lengthText(pair.min_distance_mm, units(), 3) } : null, point: overlaps && a ? a as V3 : null },
    value: overlaps ? 0 : pair.min_distance_mm, unit: 'mm', targets: targets.map((t) => t.label),
  };
}
