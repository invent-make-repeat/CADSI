/**
 * Frame / beam: a 3D frame solved by the direct stiffness method (Euler–Bernoulli beams, 6 degrees of freedom per node,
 * small displacements, linear elastic). Pure TypeScript, no DOM: runs in the browser or a Worker. Units: mm, N, MPa.
 * Unit tests check it against the textbook cases (checks/frame_solver_test.ts).
 */
export type V3 = [number, number, number];

export interface Section { area: number; iy: number; iz: number; j: number; /** Outer half-depths for bending stress, mm. */ cy: number; cz: number }
export interface Material { name: string; e: number; g: number; /** Yield strength, MPa. */ yield: number }
export interface Member { a: number; b: number; section: Section; material: Material }
/** Fixed degrees of freedom of a node: [ux, uy, uz, rx, ry, rz]. */
export type Fix = [boolean, boolean, boolean, boolean, boolean, boolean];
export interface FrameModel { nodes: V3[]; members: Member[]; fixed: Map<number, Fix>; /** [Fx, Fy, Fz, Mx, My, Mz] per node, N and N·mm. */ loads: Map<number, number[]> }

export interface MemberResult { axial: number; stress: number; moment: number }
export interface FrameResult {
  /** Per node [ux, uy, uz, rx, ry, rz]. */
  displacements: number[][];
  members: MemberResult[];
  maxDisplacement: { value: number; node: number };
  maxStress: { value: number; member: number };
  reactions: Map<number, number[]>;
  stable: boolean;
}

export const SUPPORTS: Record<'fixed' | 'pinned' | 'roller', Fix> = {
  fixed: [true, true, true, true, true, true],
  pinned: [true, true, true, false, false, false],
  roller: [false, false, true, false, false, false],   // free to slide in x and y, held in z (vertical)
};

/** Local axes of a member: x along it, y and z across (z toward global +Z unless the member is vertical). */
export function memberAxes(p: V3, q: V3): { L: number; ex: V3; ey: V3; ez: V3 } {
  const d: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const L = Math.hypot(...d);
  const ex: V3 = [d[0] / L, d[1] / L, d[2] / L];
  const ref: V3 = Math.abs(ex[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1];
  // ey = ref × ex, normalised; ez = ex × ey.
  let ey: V3 = [ref[1] * ex[2] - ref[2] * ex[1], ref[2] * ex[0] - ref[0] * ex[2], ref[0] * ex[1] - ref[1] * ex[0]];
  const n = Math.hypot(...ey); ey = [ey[0] / n, ey[1] / n, ey[2] / n];
  const ez: V3 = [ex[1] * ey[2] - ex[2] * ey[1], ex[2] * ey[0] - ex[0] * ey[2], ex[0] * ey[1] - ex[1] * ey[0]];
  return { L, ex, ey, ez };
}

/** The 12×12 local stiffness matrix of a 3D Euler–Bernoulli beam. */
export function localStiffness(L: number, s: Section, m: Material): number[][] {
  const k = Array.from({ length: 12 }, () => new Array(12).fill(0));
  const EA = m.e * s.area / L, GJ = m.g * s.j / L;
  const z12 = 12 * m.e * s.iz / L ** 3, z6 = 6 * m.e * s.iz / L ** 2, z4 = 4 * m.e * s.iz / L, z2 = 2 * m.e * s.iz / L;
  const y12 = 12 * m.e * s.iy / L ** 3, y6 = 6 * m.e * s.iy / L ** 2, y4 = 4 * m.e * s.iy / L, y2 = 2 * m.e * s.iy / L;
  const set = (i: number, j: number, v: number) => { k[i][j] = v; k[j][i] = v; };
  set(0, 0, EA); set(6, 6, EA); set(0, 6, -EA);
  set(3, 3, GJ); set(9, 9, GJ); set(3, 9, -GJ);
  // Bending in the local x–y plane (about z): v (1, 7), θz (5, 11).
  set(1, 1, z12); set(7, 7, z12); set(1, 7, -z12);
  set(1, 5, z6); set(1, 11, z6); set(7, 5, -z6); set(7, 11, -z6);
  set(5, 5, z4); set(11, 11, z4); set(5, 11, z2);
  // Bending in the local x–z plane (about y): w (2, 8), θy (4, 10).
  set(2, 2, y12); set(8, 8, y12); set(2, 8, -y12);
  set(2, 4, -y6); set(2, 10, -y6); set(8, 4, y6); set(8, 10, y6);
  set(4, 4, y4); set(10, 10, y4); set(4, 10, y2);
  return k;
}

function rotation(ax: { ex: V3; ey: V3; ez: V3 }): number[][] {
  const r = [ax.ex, ax.ey, ax.ez];
  const t = Array.from({ length: 12 }, () => new Array(12).fill(0));
  for (let b = 0; b < 4; b++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) t[b * 3 + i][b * 3 + j] = r[i][j];
  return t;
}

const mul = (a: number[][], b: number[][]) => a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));
const transpose = (a: number[][]) => a[0].map((_, j) => a.map((row) => row[j]));

/** Solves K u = f on the free degrees of freedom (Cholesky; the matrix is symmetric positive definite when stable). */
export function solveFrame(model: FrameModel): FrameResult {
  const n = model.nodes.length, dof = n * 6;
  if (n > 400) throw new Error('A frame can have at most 400 nodes.');
  const K = Array.from({ length: dof }, () => new Float64Array(dof));
  const elements = model.members.map((m) => {
    const ax = memberAxes(model.nodes[m.a], model.nodes[m.b]);
    if (!(ax.L > 1e-9)) throw new Error('A member has zero length.');
    const kl = localStiffness(ax.L, m.section, m.material);
    const T = rotation(ax);
    const kg = mul(transpose(T), mul(kl, T));
    const map = [...Array(6).keys()].map((i) => m.a * 6 + i).concat([...Array(6).keys()].map((i) => m.b * 6 + i));
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) K[map[i]][map[j]] += kg[i][j];
    return { m, ax, kl, T, map };
  });
  const f = new Float64Array(dof);
  for (const [node, load] of model.loads) for (let i = 0; i < 6; i++) f[node * 6 + i] += load[i] ?? 0;
  const fixedDof = new Set<number>();
  for (const [node, fix] of model.fixed) fix.forEach((on, i) => { if (on) fixedDof.add(node * 6 + i); });
  const free = [...Array(dof).keys()].filter((i) => !fixedDof.has(i));
  const nf = free.length;
  // A mechanism (a spin nothing resists, like a pinned beam about its own axis) shows as a zero pivot: that DOF is held
  // at zero. If a load acts along it the frame isn't held, and the residual check below reports it unstable.
  const A = free.map((i) => Float64Array.from(free, (j) => K[i][j]));
  const b = Float64Array.from(free, (i) => f[i]);
  const held: number[] = [];
  for (let j = 0; j < nf; j++) {
    let d = A[j][j];
    for (let k = 0; k < j; k++) d -= A[j][k] * A[j][k];
    if (!(d > 1e-10 * K[free[j]][free[j]])) {
      held.push(j);
      for (let k = 0; k < j; k++) A[j][k] = 0;
      A[j][j] = 1;
      for (let i = j + 1; i < nf; i++) A[i][j] = 0;
      continue;
    }
    const r = Math.sqrt(d); A[j][j] = r;
    for (let i = j + 1; i < nf; i++) { let s = A[i][j]; for (let k = 0; k < j; k++) s -= A[i][k] * A[j][k]; A[i][j] = s / r; }
  }
  for (const j of held) b[j] = 0;
  if (held.length === nf) throw new Error('The frame is not held: add supports so it can’t move freely.');
  const y = new Float64Array(nf);
  for (let i = 0; i < nf; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= A[i][k] * y[k]; y[i] = s / A[i][i]; }
  const x = new Float64Array(nf);
  for (let i = nf - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < nf; k++) s -= A[k][i] * x[k]; x[i] = s / A[i][i]; }
  const u = new Float64Array(dof);
  free.forEach((g, i) => { u[g] = x[i]; });
  const displacements = [...Array(n).keys()].map((i) => Array.from(u.subarray(i * 6, i * 6 + 6)));
  // Reactions at supports: K u − f.
  const reactions = new Map<number, number[]>();
  for (const node of model.fixed.keys()) {
    const r: number[] = [];
    for (let i = 0; i < 6; i++) { const g = node * 6 + i; let s = -f[g]; for (let j = 0; j < dof; j++) s += K[g][j] * u[j]; r.push(s); }
    reactions.set(node, r);
  }
  // Member end forces in local axes: k_local · T · u.
  const members = elements.map(({ m, kl, T, map }) => {
    const ue = map.map((g) => u[g]);
    const ul = T.map((row) => row.reduce((s, v, k) => s + v * ue[k], 0));
    const fl = kl.map((row) => row.reduce((s, v, k) => s + v * ul[k], 0));
    const axial = -fl[0];   // tension positive
    let stress = 0, moment = 0;
    for (const end of [0, 6]) {
      const my = Math.abs(fl[end + 4]), mz = Math.abs(fl[end + 5]);
      moment = Math.max(moment, Math.hypot(my, mz));
      stress = Math.max(stress, Math.abs(axial) / m.section.area + my * m.section.cz / m.section.iy + mz * m.section.cy / m.section.iz);
    }
    return { axial, stress, moment };
  });
  let maxD = { value: 0, node: 0 };
  displacements.forEach((d, i) => { const v = Math.hypot(d[0], d[1], d[2]); if (v > maxD.value) maxD = { value: v, node: i }; });
  let maxS = { value: 0, member: 0 };
  members.forEach((r, i) => { if (r.stress > maxS.value) maxS = { value: r.stress, member: i }; });
  // Residual on the free DOFs: a load the frame can't carry (along a mechanism) leaves K u ≠ f.
  let res = 0, fnorm = 0;
  for (const g of free) { let s = -f[g]; for (let j = 0; j < dof; j++) s += K[g][j] * u[j]; res += s * s; fnorm += f[g] * f[g]; }
  const carried = res <= 1e-12 * Math.max(fnorm, 1e-30) || fnorm === 0;
  let span = 0;
  for (const p of model.nodes) for (const q of model.nodes) span = Math.max(span, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
  return { displacements, members, maxDisplacement: maxD, maxStress: maxS, reactions, stable: carried && maxD.value < span * 1e3 };
}

/* ───────── Sections and materials ───────── */

export const sections = {
  roundTube: (od: number, id: number): Section => { const i = Math.PI * (od ** 4 - id ** 4) / 64; return { area: Math.PI * (od ** 2 - id ** 2) / 4, iy: i, iz: i, j: 2 * i, cy: od / 2, cz: od / 2 }; },
  rod: (d: number): Section => sections.roundTube(d, 0),
  /** Rectangle b (local y) × h (local z); J by the Saint-Venant series approximation (Roark). */
  rect: (b: number, h: number): Section => {
    const a = Math.max(b, h) / 2, c = Math.min(b, h) / 2;
    const j = a * c ** 3 * (16 / 3 - 3.36 * (c / a) * (1 - c ** 4 / (12 * a ** 4)));
    return { area: b * h, iy: b * h ** 3 / 12, iz: h * b ** 3 / 12, j, cy: b / 2, cz: h / 2 };
  },
  /** Rectangular tube outside b × h, wall t; J by Bredt (thin wall). */
  rectTube: (b: number, h: number, t: number): Section => {
    const bi = b - 2 * t, hi = h - 2 * t;
    const j = 2 * t * t * (b - t) ** 2 * (h - t) ** 2 / (b * t + h * t - 2 * t * t);
    return { area: b * h - bi * hi, iy: (b * h ** 3 - bi * hi ** 3) / 12, iz: (h * b ** 3 - hi * bi ** 3) / 12, j, cy: b / 2, cz: h / 2 };
  },
};

export const MATERIALS: Material[] = [
  { name: 'Steel', e: 200000, g: 77000, yield: 250 },
  { name: 'Stainless 304', e: 193000, g: 77000, yield: 215 },
  { name: 'Aluminium 6061-T6', e: 68900, g: 26000, yield: 276 },
  { name: 'Aluminium 6063-T5 (extrusion)', e: 68900, g: 25800, yield: 145 },
  { name: 'PLA (printed)', e: 3500, g: 1290, yield: 50 },
  { name: 'PETG (printed)', e: 2100, g: 780, yield: 45 },
  { name: 'Wood (pine, along grain)', e: 9000, g: 600, yield: 40 },
];
