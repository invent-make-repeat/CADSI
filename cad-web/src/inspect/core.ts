/**
 * Inspect: the numbers behind the Design ribbon's Inspect tools (Clearance, Mass, Wall thickness), computed in the
 * browser on world-space triangle soups (the displayed mesh, mm). Pure: no store, no viewer, so the unit tests run it.
 * Fast results are measured on the tessellated mesh, which approximates curved faces: every result says so (`basis`).
 */
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

export type Basis = 'mesh' | 'exact';
export type V3 = [number, number, number];

/** A closed triangle mesh as a flat list of world positions (9 numbers per triangle), mm. */
export type Soup = Float32Array;

export function soupGeometry(soup: Soup): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(soup, 3));
  const count = soup.length / 3;
  const index = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
  for (let i = 0; i < count; i++) index[i] = i;
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

export function soupBox(soup: Soup): THREE.Box3 {
  const box = new THREE.Box3();
  for (let i = 0; i < soup.length; i += 3) box.expandByPoint(new THREE.Vector3(soup[i], soup[i + 1], soup[i + 2]));
  return box;
}

/* ───────── Mass properties (divergence theorem over signed tetrahedra) ───────── */

export interface MassProps {
  /** mm³ */ volume: number;
  /** mm, world frame */ centroid: V3;
  /** About the centroid, per unit density (mm⁵): [[Ixx, Ixy, Ixz], [Ixy, Iyy, Iyz], [Ixz, Iyz, Izz]], products negated (a tensor). */
  inertia: number[][];
}

/**
 * Volume, centroid and inertia tensor of a closed, outward-wound triangle mesh (Tonon / Mirtich style, exact for the
 * polyhedron). A mesh wound inward gives a negative volume; it is flipped so the result is the same either way.
 */
export function massProperties(soup: Soup): MassProps {
  let v = 0, cx = 0, cy = 0, cz = 0;
  let xx = 0, yy = 0, zz = 0, xy = 0, yz = 0, zx = 0;
  for (let i = 0; i < soup.length; i += 9) {
    const ax = soup[i], ay = soup[i + 1], az = soup[i + 2];
    const bx = soup[i + 3], by = soup[i + 4], bz = soup[i + 5];
    const qx = soup[i + 6], qy = soup[i + 7], qz = soup[i + 8];
    const d = ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx); // 6 × signed volume
    v += d;
    cx += d * (ax + bx + qx); cy += d * (ay + by + qy); cz += d * (az + bz + qz);
    // ∫ x² over the tetrahedron (origin, a, b, c) = d/60 · (a² + b² + c² + ab + bc + ca)
    const sq = (p: number, q: number, r: number) => p * p + q * q + r * r + p * q + q * r + r * p;
    const pr = (p1: number, q1: number, r1: number, p2: number, q2: number, r2: number) => 2 * (p1 * p2 + q1 * q2 + r1 * r2) + p1 * q2 + q1 * p2 + p1 * r2 + r1 * p2 + q1 * r2 + r1 * q2;
    xx += d * sq(ax, bx, qx); yy += d * sq(ay, by, qy); zz += d * sq(az, bz, qz);
    xy += d * pr(ax, bx, qx, ay, by, qy); yz += d * pr(ay, by, qy, az, bz, qz); zx += d * pr(az, bz, qz, ax, bx, qx);
  }
  const sign = v < 0 ? -1 : 1;
  const volume = Math.abs(v) / 6;
  if (!(volume > 0)) return { volume: 0, centroid: [0, 0, 0], inertia: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] };
  const c: V3 = [cx / (4 * v), cy / (4 * v), cz / (4 * v)];
  // Second moments about the origin, then moved to the centroid (parallel axis).
  const Sxx = sign * xx / 60, Syy = sign * yy / 60, Szz = sign * zz / 60;
  const Sxy = sign * xy / 120, Syz = sign * yz / 120, Szx = sign * zx / 120;
  const mxx = Sxx - volume * c[0] * c[0], myy = Syy - volume * c[1] * c[1], mzz = Szz - volume * c[2] * c[2];
  const mxy = Sxy - volume * c[0] * c[1], myz = Syz - volume * c[1] * c[2], mzx = Szx - volume * c[2] * c[0];
  return { volume, centroid: c, inertia: [[myy + mzz, -mxy, -mzx], [-mxy, mxx + mzz, -myz], [-mzx, -myz, mxx + myy]] };
}

/** Bodies with densities (g/cm³) combined: total mass (g), centre of gravity (mm) and inertia about it (g·mm²). */
export interface MassPart { props: MassProps; density: number }
export function combineMass(parts: MassPart[]): { mass: number; cog: V3; inertia: number[][] } | null {
  const scaled = parts.filter((part) => part.props.volume > 0).map((part) => ({ ...part, m: part.props.volume * part.density / 1000 }));
  const mass = scaled.reduce((sum, part) => sum + part.m, 0);
  if (!(mass > 0)) return null;
  const cog: V3 = [0, 1, 2].map((k) => scaled.reduce((sum, part) => sum + part.m * part.props.centroid[k], 0) / mass) as V3;
  const inertia = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const part of scaled) {
    const rho = part.density / 1000; // g/mm³
    const d = [0, 1, 2].map((k) => part.props.centroid[k] - cog[k]);
    const d2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) inertia[i][j] += part.props.inertia[i][j] * rho + part.m * ((i === j ? d2 : 0) - d[i] * d[j]);
  }
  return { mass, cog, inertia };
}

/** Principal moments (ascending) of a symmetric 3×3 tensor (Jacobi rotations). */
export function principal(t: number[][]): V3 {
  const a = t.map((row) => [...row]);
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-24 * (1 + Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2])) ** 2) break;
    for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const tt = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(tt * tt + 1), s = tt * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
    }
  }
  return [a[0][0], a[1][1], a[2][2]].sort((x, y) => x - y) as V3;
}

/* ───────── Clearance ───────── */

export interface Clearance {
  /** Smallest gap between the two meshes (0 when they touch or overlap), mm. */
  distance: number;
  a: V3; b: V3;
  intersects: boolean;
  /** Overlap volume estimated by sampling (mm³), with the sample points found inside both; null when they don't overlap. */
  overlap: { volume: number; samples: number; points: V3[]; cell: number } | null;
}

const inside = (bvh: MeshBVH, point: THREE.Vector3, ray: THREE.Ray) => {
  // Parity along a slightly skewed direction (avoids grazing edges and faces parallel to an axis).
  ray.origin.copy(point);
  ray.direction.set(0.5773, 0.5774, 0.5772).normalize();
  return bvh.raycast(ray, THREE.DoubleSide).length % 2 === 1;
};

export function clearance(a: Soup, b: Soup, samples = 24): Clearance {
  const ga = soupGeometry(a), gb = soupGeometry(b);
  const bvhA = new MeshBVH(ga), bvhB = new MeshBVH(gb);
  const identity = new THREE.Matrix4();
  const t1 = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }, t2 = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
  // Touching coplanar faces make the library log a warning per triangle pair: quiet here, the answer is unaffected.
  const warn = console.warn;
  let intersects = false;
  try { console.warn = () => {}; intersects = bvhA.intersectsGeometry(gb, identity); } finally { console.warn = warn; }
  const hit = bvhA.closestPointToGeometry(gb, identity, t1, t2);
  const distance = intersects ? 0 : hit ? t1.distance : Infinity;
  let overlap: Clearance['overlap'] = null;
  if (intersects) {
    const box = soupBox(a).intersect(soupBox(b));
    if (!box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3());
      const cell = Math.max(size.x, size.y, size.z) / samples;
      const nx = Math.max(1, Math.ceil(size.x / cell)), ny = Math.max(1, Math.ceil(size.y / cell)), nz = Math.max(1, Math.ceil(size.z / cell));
      const ray = new THREE.Ray(), p = new THREE.Vector3();
      const points: V3[] = [];
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
        p.set(box.min.x + (i + 0.5) * size.x / nx, box.min.y + (j + 0.5) * size.y / ny, box.min.z + (k + 0.5) * size.z / nz);
        if (inside(bvhA, p, ray) && inside(bvhB, p, ray)) points.push([p.x, p.y, p.z]);
      }
      const cellVolume = (size.x / nx) * (size.y / ny) * (size.z / nz);
      overlap = { volume: points.length * cellVolume, samples: nx * ny * nz, points, cell: Math.cbrt(cellVolume) };
    }
  }
  ga.dispose(); gb.dispose();
  return { distance, a: [t1.point.x, t1.point.y, t1.point.z], b: [t2.point.x, t2.point.y, t2.point.z], intersects, overlap };
}

/* ───────── Wall thickness ───────── */

export interface WallResult {
  /** Thinnest wall found, mm (a ray from a face inward along its normal to the next face). */
  min: number; from: V3; to: V3;
  /** Faces sampled, and how many found an opposite wall. */
  sampled: number; hits: number;
}

/**
 * Thinnest wall by ray casting: from each sampled triangle's centre, inward along its normal (outward-wound mesh), to the
 * first face hit. Rays that hit a face at a grazing angle (> 75° from the normal) are skipped: they measure along a wall,
 * not across it.
 */
export function wallThickness(soup: Soup, limit = 40000): WallResult | null {
  const geometry = soupGeometry(soup);
  const bvh = new MeshBVH(geometry);
  const triangles = soup.length / 9;
  // A closed mesh wound inward: flip the ray direction.
  const flip = massProperties(soup).volume > 0 && signedVolume(soup) < 0 ? -1 : 1;
  const step = Math.max(1, Math.floor(triangles / limit));
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), centre = new THREE.Vector3();
  const ray = new THREE.Ray();
  const scale = soupBox(soup).getSize(new THREE.Vector3()).length() || 1;
  const eps = scale * 1e-6;
  let best: WallResult | null = null;
  let sampled = 0, hits = 0;
  for (let t = 0; t < triangles; t += step) {
    const i = t * 9;
    a.set(soup[i], soup[i + 1], soup[i + 2]); b.set(soup[i + 3], soup[i + 4], soup[i + 5]); c.set(soup[i + 6], soup[i + 7], soup[i + 8]);
    n.subVectors(b, a).cross(c.clone().sub(a));
    if (n.lengthSq() < 1e-20) continue;
    n.normalize().multiplyScalar(-flip);
    sampled++;
    centre.copy(a).add(b).add(c).divideScalar(3);
    ray.origin.copy(centre).addScaledVector(n, eps);
    ray.direction.copy(n);
    const hit = bvh.raycastFirst(ray, THREE.DoubleSide);
    if (!hit || !hit.face) continue;
    if (Math.abs(hit.face.normal.dot(n)) < Math.cos(THREE.MathUtils.degToRad(75))) continue;
    hits++;
    const d = hit.distance + eps;
    if (!best || d < best.min) best = { min: d, from: [centre.x, centre.y, centre.z], to: [hit.point.x, hit.point.y, hit.point.z], sampled: 0, hits: 0 };
  }
  geometry.dispose();
  return best ? { ...best, sampled, hits } : null;
}

function signedVolume(soup: Soup) {
  let v = 0;
  for (let i = 0; i < soup.length; i += 9) {
    v += soup[i] * (soup[i + 4] * soup[i + 8] - soup[i + 5] * soup[i + 7]) - soup[i + 1] * (soup[i + 3] * soup[i + 8] - soup[i + 5] * soup[i + 6]) + soup[i + 2] * (soup[i + 3] * soup[i + 7] - soup[i + 4] * soup[i + 6]);
  }
  return v / 6;
}

/* ───────── Test shapes ───────── */

/** An axis-aligned box as an outward-wound soup (tests, and a fallback). */
export function boxSoup(min: V3, max: V3): Soup {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const p = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const out: number[] = [];
  for (const [a, b, c, d] of quads) out.push(...p[a], ...p[b], ...p[c], ...p[a], ...p[c], ...p[d]);
  return new Float32Array(out);
}

/** Concatenates soups (several bodies as one, e.g. a hollow box from an outer and an inward-wound inner box). */
export const joinSoups = (...soups: Soup[]): Soup => {
  const out = new Float32Array(soups.reduce((n, s) => n + s.length, 0));
  let at = 0;
  for (const s of soups) { out.set(s, at); at += s.length; }
  return out;
};

/** A soup with its triangles' winding reversed (an inner wall). */
export function reversed(soup: Soup): Soup {
  const out = new Float32Array(soup);
  for (let i = 0; i < out.length; i += 9) for (let k = 0; k < 3; k++) { const t = out[i + 3 + k]; out[i + 3 + k] = out[i + 6 + k]; out[i + 6 + k] = t; }
  return out;
}
