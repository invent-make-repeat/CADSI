/**
 * Where a Profile section's loops come from: the open sketch (its closed, non-construction curves, in sketch coordinates),
 * or a picked planar face (its boundary, from the displayed face mesh, in a frame on the face's plane).
 */
import * as THREE from 'three';
import { useSketch } from '@/sketch/session';
import { loops as sketchLoops } from '@/sketch/geometry';
import type { EntityPick } from '@/state/store';
import type { ModelRuntime } from '@/viewport/model';
import { soupOf } from '@/inspect/run';
import type { XY } from './section';

export interface ProfileSource {
  label: string;
  loops: XY[][];
  /** Sketch or face plane: 2D (u, v) to world. */
  origin: THREE.Vector3; x: THREE.Vector3; y: THREE.Vector3;
  /** Polyline approximation of curves (arcs, circles, splines, tessellated faces) rather than straight lines only. */
  curved: boolean;
  from: 'sketch' | 'face';
}

export const toWorld = (s: { origin: THREE.Vector3; x: THREE.Vector3; y: THREE.Vector3 }, [u, v]: XY): [number, number, number] => {
  const p = s.origin.clone().addScaledVector(s.x, u).addScaledVector(s.y, v);
  return [p.x, p.y, p.z];
};

export function sketchSource(): ProfileSource | null {
  const s = useSketch.getState();
  if (!s.active) return null;
  const entities = s.expansion.entities.filter((e) => !e.construction && e.type !== 'projection');
  const found = sketchLoops(entities);
  return { label: s.name || 'Sketch', loops: found, origin: s.plane.origin.clone(), x: s.plane.x.clone(), y: s.plane.y.clone(),
    curved: entities.some((e) => e.type !== 'line' && e.type !== 'point'), from: 'sketch' };
}

/** A planar face's outline: triangles projected on its plane, edges used by one triangle chained into loops. */
export function faceSource(model: ModelRuntime, pick: EntityPick): ProfileSource | string {
  const mesh = model.faceMesh(pick.node, pick.mesh, pick.index);
  if (!mesh) return 'That face isn’t loaded.';
  const soup = soupOf([mesh]);
  if (soup.length < 9) return 'That face has no triangles.';
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), sum = new THREE.Vector3();
  const normals: THREE.Vector3[] = [];
  for (let i = 0; i < soup.length; i += 9) {
    a.fromArray(soup, i); b.fromArray(soup, i + 3); c.fromArray(soup, i + 6);
    n.subVectors(b, a).cross(c.clone().sub(a));
    if (n.lengthSq() > 1e-18) { sum.add(n); normals.push(n.clone().normalize()); }
  }
  const normal = sum.normalize();
  if (!normals.length || normals.some((m) => m.dot(normal) < Math.cos(THREE.MathUtils.degToRad(0.5)))) return 'Pick a flat face, like the end of an extrusion.';
  const origin = new THREE.Vector3().fromArray(soup, 0);
  const x = Math.abs(normal.z) < 0.9 ? new THREE.Vector3(0, 0, 1).cross(normal).normalize() : new THREE.Vector3(1, 0, 0).cross(normal).normalize();
  const y = normal.clone().cross(x).normalize();
  const box = new THREE.Box3().setFromArray(soup);
  const eps = Math.max(box.getSize(new THREE.Vector3()).length() * 1e-7, 1e-9);
  const keyOf = (p: THREE.Vector3) => `${Math.round(p.x / eps)},${Math.round(p.y / eps)},${Math.round(p.z / eps)}`;
  const id = new Map<string, number>(), pts: XY[] = [];
  const vertex = (p: THREE.Vector3) => {
    const k = keyOf(p);
    let i = id.get(k);
    if (i === undefined) { i = pts.length; id.set(k, i); const d = p.clone().sub(origin); pts.push([d.dot(x), d.dot(y)]); }
    return i;
  };
  // Directed edges; an edge whose reverse also appears is inside the face.
  const edges = new Map<string, [number, number]>();
  for (let i = 0; i < soup.length; i += 9) {
    const v = [vertex(a.fromArray(soup, i)), vertex(b.fromArray(soup, i + 3)), vertex(c.fromArray(soup, i + 6))];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    for (let k = 0; k < 3; k++) {
      const p = v[k], q = v[(k + 1) % 3];
      const back = `${q}>${p}`;
      if (edges.has(back)) edges.delete(back); else edges.set(`${p}>${q}`, [p, q]);
    }
  }
  const next = new Map<number, number[]>();
  for (const [p, q] of edges.values()) next.set(p, [...(next.get(p) ?? []), q]);
  const loops: XY[][] = [];
  const used = new Set<string>();
  for (const [p0, q0] of edges.values()) {
    if (used.has(`${p0}>${q0}`)) continue;
    const loop: XY[] = [pts[p0]];
    let p = p0, q = q0;
    for (let guard = 0; guard < edges.size + 1; guard++) {
      used.add(`${p}>${q}`);
      if (q === p0) break;
      loop.push(pts[q]);
      const options = (next.get(q) ?? []).filter((r) => !used.has(`${q}>${r}`));
      if (!options.length) break;
      p = q; q = options[0];
    }
    if (loop.length >= 3) loops.push(loop);
  }
  if (!loops.length) return 'That face’s outline couldn’t be traced.';
  const label = model.tree[pick.node]?.name ?? 'Face';
  return { label: `${label} · face`, loops, origin, x, y, curved: true, from: 'face' };
}
