/**
 * Profile section: the numbers an extrusion profile is judged by, from its closed loops (sketch units, mm). Pure TypeScript,
 * so the unit tests check it against hand formulas (checks/profile_section_test.ts).
 * - Area, centroid, Ixx, Iyy, Ixy (about the centroid) and principal moments: exact for the polygon (Green's theorem).
 * - J (torsion constant): numerical, Saint-Venant torsion by the Prandtl stress function on a grid, holes as cells of unknown
 *   constant stress function (their circulation condition), so closed hollow sections come out right too.
 * - Minimum wall: rays from the boundary inward along its normal to the opposite boundary (the same idea as Wall thickness).
 * - Corner radii: from three consecutive boundary points; a turn of more than 30° at one point is a sharp corner (radius 0).
 *   Outside corners turn the way the boundary runs (material inside the turn); inside corners turn against it.
 * - Tongue ratio: each opening in the outer boundary (a pocket between the boundary and its convex hull): pocket area ÷
 *   mouth width², the mouth taken as the straight hull edge across it. Extruders treat high ratios (≈ 3 and up) as hard.
 */
export type XY = [number, number];

export interface Region { outer: XY[]; holes: XY[][] }

export const signedArea = (loop: XY[]) => {
  let s = 0;
  for (let i = 0; i < loop.length; i++) { const p = loop[i], q = loop[(i + 1) % loop.length]; s += p[0] * q[1] - q[0] * p[1]; }
  return s / 2;
};

function inside(p: XY, loop: XY[]) {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i], [xj, yj] = loop[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Drops a closing point that repeats the first, and points closer than eps to the previous one. */
export function tidy(loop: XY[], eps = 1e-9): XY[] {
  const out: XY[] = [];
  for (const p of loop) { const q = out[out.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > eps) out.push(p); }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= eps) out.pop();
  return out;
}

/** Loops nested even-odd into regions: outer boundaries counter-clockwise, holes clockwise (material on the left). */
export function regions(loops: XY[][]): Region[] {
  const found = loops.map((l) => tidy(l)).filter((l) => l.length >= 3 && Math.abs(signedArea(l)) > 1e-12).sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  const depth = found.map((loop, i) => found.slice(0, i).filter((outer) => inside(loop[0], outer)).length);
  const out: { region: Region; loop: XY[] }[] = [];
  found.forEach((loop, i) => {
    const ccw = signedArea(loop) > 0 ? loop : [...loop].reverse();
    if (depth[i] % 2 === 0) out.push({ region: { outer: ccw, holes: [] }, loop });
    else [...out].reverse().find((r) => inside(loop[0], r.loop))?.region.holes.push([...ccw].reverse());
  });
  return out.map((r) => r.region);
}

export interface SectionProps {
  area: number; centroid: XY;
  /** About the centroid, sketch axes (mm⁴). */
  ixx: number; iyy: number; ixy: number;
  /** Principal moments (mm⁴), largest first, and the angle of the first from the sketch x axis (degrees). */
  i1: number; i2: number; angle: number;
}

/** Exact polygon section properties (holes subtract by their clockwise winding). */
export function sectionProps(rs: Region[]): SectionProps {
  let a = 0, cx = 0, cy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const r of rs) for (const loop of [r.outer, ...r.holes]) {
    for (let i = 0; i < loop.length; i++) {
      const [x0, y0] = loop[i], [x1, y1] = loop[(i + 1) % loop.length];
      const c = x0 * y1 - x1 * y0;
      a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
      sxx += (y0 * y0 + y0 * y1 + y1 * y1) * c;      // ∫ y² dA × 12
      syy += (x0 * x0 + x0 * x1 + x1 * x1) * c;      // ∫ x² dA × 12
      sxy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c; // ∫ xy dA × 24
    }
  }
  a /= 2;
  if (!(Math.abs(a) > 0)) return { area: 0, centroid: [0, 0], ixx: 0, iyy: 0, ixy: 0, i1: 0, i2: 0, angle: 0 };
  const c: XY = [cx / (6 * a), cy / (6 * a)];
  const ixx = sxx / 12 - a * c[1] * c[1], iyy = syy / 12 - a * c[0] * c[0], ixy = sxy / 24 - a * c[0] * c[1];
  const mid = (ixx + iyy) / 2, rad = Math.hypot((ixx - iyy) / 2, ixy);
  const angle = 0.5 * Math.atan2(-2 * ixy, ixx - iyy) * 180 / Math.PI;
  return { area: a, centroid: c, ixx, iyy, ixy, i1: mid + rad, i2: mid - rad, angle };
}

/* ───────── Torsion constant (Prandtl stress function, finite differences) ───────── */

export interface Torsion { j: number; cells: number; method: string }

/**
 * J = 2∫φ dA with ∇²φ = −2 in the material, φ = 0 outside, and φ = cₖ (unknown) over hole k with ∮∂φ/∂n = −2·Aₖ — the
 * same Poisson equation with each hole merged into one node. Solved by conjugate gradients on a cell grid `n` cells across
 * the longer side. Error is a little over 1% at the default grid for smooth shapes; thin walls need more cells across.
 */
export function torsion(rs: Region[], n = 240): Torsion {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rs) for (const [x, y] of r.outer) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const h = Math.max(maxX - minX, maxY - minY) / n;
  if (!(h > 0)) return { j: 0, cells: 0, method: 'none' };
  const nx = Math.ceil((maxX - minX) / h) + 2, ny = Math.ceil((maxY - minY) / h) + 2;
  const x0 = minX - h, y0 = minY - h;
  // Cell kinds: -1 outside, 0 material, k+1 hole k (global hole number).
  const kind = new Int32Array(nx * ny).fill(-1);
  let holes = 0;
  const holeLoops: XY[][] = [];
  for (const r of rs) for (const hl of r.holes) { holeLoops.push(hl); holes++; }
  const rowCross = (loop: XY[], y: number) => {
    const xs: number[] = [];
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const [xi, yi] = loop[i], [xj, yj] = loop[j];
      if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
    }
    return xs.sort((a, b) => a - b);
  };
  const fill = (loop: XY[], value: number) => {
    for (let j = 0; j < ny; j++) {
      const y = y0 + (j + 0.5) * h;
      const xs = rowCross(loop, y);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - x0) / h - 0.5)), i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - x0) / h - 0.5));
        for (let i = i0; i <= i1; i++) kind[j * nx + i] = value;
      }
    }
  };
  for (const r of rs) fill(r.outer, 0);
  holeLoops.forEach((hl, k) => fill(hl, k + 1));
  // Unknowns: material cells, then one per hole.
  const index = new Int32Array(nx * ny).fill(-1);
  let m = 0;
  for (let c = 0; c < nx * ny; c++) if (kind[c] === 0) index[c] = m++;
  const holeCells = new Float64Array(holes);
  for (let c = 0; c < nx * ny; c++) if (kind[c] > 0) { index[c] = m + kind[c] - 1; holeCells[kind[c] - 1]++; }
  const size = m + holes;
  if (!m) return { j: 0, cells: 0, method: 'none' };
  // Boundary crossings per row (at cell-centre y) and per column (at cell-centre x), every loop: where φ's boundary
  // value applies. A link from a material cell to a cell across the boundary gets weight h / (distance to the crossing),
  // so φ = 0 (or the hole's constant) sits on the real boundary, not half a cell beyond it (Shortley–Weller, kept symmetric).
  const allLoops = [...rs.map((rg) => rg.outer), ...holeLoops];
  const rows: number[][] = [], cols: number[][] = [];
  for (let j = 0; j < ny; j++) rows.push(allLoops.flatMap((l) => rowCross(l, y0 + (j + 0.5) * h)));
  const colCross = (loop: XY[], x: number) => {
    const ys: number[] = [];
    for (let i = 0, k = loop.length - 1; i < loop.length; k = i++) {
      const [xi, yi] = loop[i], [xk, yk] = loop[k];
      if (xi > x !== xk > x) ys.push(((yk - yi) * (x - xi)) / (xk - xi) + yi);
    }
    return ys;
  };
  for (let i = 0; i < nx; i++) cols.push(allLoops.flatMap((l) => colCross(l, x0 + (i + 0.5) * h)));
  /** Weight of the link from cell (i, j) toward (di, dj) when the boundary lies between them. */
  const weight = (i: number, j: number, di: number, dj: number) => {
    const from = di ? x0 + (i + 0.5) * h : y0 + (j + 0.5) * h;
    const list = di ? rows[j] : cols[i];
    let best = Infinity;
    for (const c of list) { const d = (c - from) * (di || dj); if (d >= -1e-12 && d <= h + 1e-12 && d < best) best = d; }
    return best === Infinity ? 1 : Math.min(10, h / Math.max(best, h / 10));
  };
  const diag = new Float64Array(size);
  const links: number[] = [];   // triples (a, b, w): each link once
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    if (kind[c] < 0) continue;
    for (const [di, dj] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) {
      const ii = i + di, jj = j + dj;
      const d = ii >= 0 && jj >= 0 && ii < nx && jj < ny ? jj * nx + ii : -1;
      const nk = d >= 0 ? kind[d] : -1;
      const a = index[c], b = d >= 0 ? index[d] : -1;
      if (b === a) continue;                     // inside one hole
      if (nk < 0) {                              // to outside: only the diagonal (φ = 0 there)
        diag[a] += kind[c] === 0 ? weight(i, j, di, dj) : 1;
        continue;
      }
      if (di < 0 || dj < 0) continue;            // unknown–unknown links once, from the lower-left cell
      const across = (kind[c] === 0) !== (nk === 0);
      const w = !across ? 1 : kind[c] === 0 ? weight(i, j, di, dj) : weight(ii, jj, -di, -dj);
      diag[a] += w; diag[b] += w; links.push(a, b, w);
    }
  }
  const rhs = new Float64Array(size);
  for (let k = 0; k < m; k++) rhs[k] = 2 * h * h;
  for (let k = 0; k < holes; k++) rhs[m + k] = 2 * h * h * holeCells[k];
  const apply = (x: Float64Array, out: Float64Array) => {
    for (let k = 0; k < size; k++) out[k] = diag[k] * x[k];
    for (let l = 0; l < links.length; l += 3) { const a = links[l], b = links[l + 1], w = links[l + 2]; out[a] -= w * x[b]; out[b] -= w * x[a]; }
  };
  const x = new Float64Array(size), r = Float64Array.from(rhs), p = Float64Array.from(rhs), ap = new Float64Array(size);
  let rr = r.reduce((s, v) => s + v * v, 0);
  const stop = rr * 1e-20;
  for (let it = 0; it < 20000 && rr > stop; it++) {
    apply(p, ap);
    let pap = 0; for (let k = 0; k < size; k++) pap += p[k] * ap[k];
    const alpha = rr / pap;
    let next = 0;
    for (let k = 0; k < size; k++) { x[k] += alpha * p[k]; r[k] -= alpha * ap[k]; next += r[k] * r[k]; }
    const beta = next / rr; rr = next;
    for (let k = 0; k < size; k++) p[k] = r[k] + beta * p[k];
  }
  let sum = 0;
  for (let k = 0; k < m; k++) sum += x[k];
  for (let k = 0; k < holes; k++) sum += x[m + k] * holeCells[k];
  return { j: 2 * h * h * sum, cells: m, method: `Prandtl stress function on a ${nx - 2}×${ny - 2} grid (${(h).toPrecision(2)} mm cells)${holes ? ', holes as closed cells' : ''}` };
}

/* ───────── Walls, corners, tongues ───────── */

export interface Spot { at: XY; to?: XY; value: number }

const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const cross = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];

function rayHit(o: XY, d: XY, loops: XY[][], skip: { loop: number; edge: number }): { t: number; at: XY } | null {
  let best: { t: number; at: XY } | null = null;
  loops.forEach((loop, li) => {
    for (let i = 0; i < loop.length; i++) {
      if (li === skip.loop && i === skip.edge) continue;
      const a = loop[i], b = loop[(i + 1) % loop.length];
      const e = sub(b, a), den = cross(d, e);
      if (Math.abs(den) < 1e-15) continue;
      const w = sub(a, o);
      const t = cross(w, e) / den, u = cross(w, d) / den;
      if (t > 1e-9 && u >= 0 && u <= 1 && (!best || t < best.t)) {
        // Skip grazing hits (more than 75° from the boundary's normal): along a wall, not across it.
        const len = Math.hypot(e[0], e[1]);
        if (Math.abs(cross(d, e)) / len < Math.cos(75 * Math.PI / 180)) continue;
        best = { t, at: [o[0] + d[0] * t, o[1] + d[1] * t] };
      }
    }
  });
  return best;
}

/** Thinnest wall: from points along every boundary edge, inward along its normal to the next boundary. */
export function minWall(rs: Region[], samplesPerEdge = 6): Spot | null {
  let best: Spot | null = null;
  for (const r of rs) {
    const loops = [r.outer, ...r.holes];
    loops.forEach((loop, li) => {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], b = loop[(i + 1) % loop.length];
        const e = sub(b, a), len = Math.hypot(e[0], e[1]);
        if (len < 1e-12) continue;
        const nIn: XY = [-e[1] / len, e[0] / len];   // material on the left
        const count = Math.max(1, Math.min(samplesPerEdge, Math.ceil(len / 0.0001)));
        for (let s = 0; s < count; s++) {
          const f = (s + 0.5) / count;
          const o: XY = [a[0] + e[0] * f, a[1] + e[1] * f];
          const hit = rayHit(o, nIn, loops, { loop: li, edge: i });
          if (hit && (!best || hit.t < best.value)) best = { at: o, to: hit.at, value: hit.t };
        }
      }
    });
  }
  return best;
}

export interface Corners { inside: Spot | null; outside: Spot | null; sharpInside: number; sharpOutside: number }

/** Smallest inside and outside corner radii along the boundary (0 where a corner is sharp), and how many sharp ones. */
export function corners(rs: Region[], sharpDeg = 30): Corners {
  const out: Corners = { inside: null, outside: null, sharpInside: 0, sharpOutside: 0 };
  const sharp = Math.sin(sharpDeg * Math.PI / 180);
  for (const r of rs) for (const loop of [r.outer, ...r.holes]) {
    const nPts = loop.length;
    for (let i = 0; i < nPts; i++) {
      const p = loop[(i - 1 + nPts) % nPts], q = loop[i], s = loop[(i + 1) % nPts];
      const u = sub(q, p), v = sub(s, q);
      const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
      if (lu < 1e-12 || lv < 1e-12) continue;
      const turnSin = cross(u, v) / (lu * lv), turnCos = (u[0] * v[0] + u[1] * v[1]) / (lu * lv);
      const turn = Math.atan2(turnSin, turnCos);
      if (Math.abs(turn) < 0.5 * Math.PI / 180) continue;            // straight
      const convex = turn > 0;                                        // material on the left: a left turn is an outside corner
      const isSharp = Math.abs(turn) > sharpDeg * Math.PI / 180 || (turnCos < 0 && Math.abs(turnSin) < sharp);
      // Circumradius of p, q, s.
      const chord = Math.hypot(s[0] - p[0], s[1] - p[1]);
      const radius = isSharp ? 0 : chord / (2 * Math.abs(Math.sin(turn)));
      const spot: Spot = { at: q, value: radius };
      if (convex) { if (isSharp) out.sharpOutside++; if (!out.outside || radius < out.outside.value) out.outside = spot; }
      else { if (isSharp) out.sharpInside++; if (!out.inside || radius < out.inside.value) out.inside = spot; }
    }
  }
  return out;
}

function hull(points: XY[]): number[] {
  const idx = points.map((_, i) => i).sort((a, b) => points[a][0] - points[b][0] || points[a][1] - points[b][1]);
  const turn = (o: number, a: number, b: number) => cross(sub(points[a], points[o]), sub(points[b], points[o]));
  const lower: number[] = [], upper: number[] = [];
  for (const i of idx) { while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], i) < -1e-12) lower.pop(); lower.push(i); }
  for (const i of [...idx].reverse()) { while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], i) < -1e-12) upper.pop(); upper.push(i); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export interface Tongue { ratio: number; area: number; mouth: number; a: XY; b: XY }

/** The worst tongue (pocket area ÷ mouth width²) of the outer boundaries' openings, or null when there are none. */
export function tongue(rs: Region[], minArea = 1e-6): Tongue | null {
  let worst: Tongue | null = null;
  for (const r of rs) {
    const loop = r.outer, n = loop.length;
    const h = new Set(hull(loop));
    const onHull = [...Array(n).keys()].filter((i) => h.has(i));
    if (onHull.length < 3) continue;
    for (let k = 0; k < onHull.length; k++) {
      const i = onHull[k], j = onHull[(k + 1) % onHull.length];
      const steps = (j - i + n) % n;
      if (steps < 2) continue;
      const pocket: XY[] = [];
      for (let s = 0; s <= steps; s++) pocket.push(loop[(i + s) % n]);
      const area = Math.abs(signedArea(pocket));
      const mouth = Math.hypot(loop[j][0] - loop[i][0], loop[j][1] - loop[i][1]);
      if (area < minArea || mouth < 1e-9) continue;
      const ratio = area / (mouth * mouth);
      if (!worst || ratio > worst.ratio) worst = { ratio, area, mouth, a: loop[i], b: loop[j] };
    }
  }
  return worst;
}

/* ───────── Test shapes ───────── */

export const rect = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
export const circle = (cx: number, cy: number, r: number, n = 256): XY[] => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)] as XY);
