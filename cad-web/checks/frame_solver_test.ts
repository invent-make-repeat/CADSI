/**
 * Frame / beam solver (src/frame/solver.ts) against the textbook cases, by hand.
 *
 *   node --import ./checks/register.mjs checks/frame_solver_test.ts
 */
const { MATERIALS, SUPPORTS, sections, solveFrame } = await import('../src/frame/solver.ts');
type V3 = [number, number, number];
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const steel = MATERIALS[0];
const sq = sections.rect(20, 20);              // I = 20⁴/12 = 13 333.3 mm⁴
const E = steel.e, I = sq.iy, P = 100, L = 1000;
/** A straight line of nodes from (0,0,0) along x, split into n members. */
const line = (n: number, len: number) => ({ nodes: Array.from({ length: n + 1 }, (_, i) => [len * i / n, 0, 0] as V3), members: Array.from({ length: n }, (_, i) => ({ a: i, b: i + 1, section: sq, material: steel })) });

// 1. Cantilever, tip load P down: δ = P L³ / 3EI = 12.5 mm; root moment P L; σ = M c / I.
{
  const m = line(4, L);
  const r = solveFrame({ ...m, fixed: new Map([[0, SUPPORTS.fixed]]), loads: new Map([[4, [0, 0, -P, 0, 0, 0]]]) });
  const expect = P * L ** 3 / (3 * E * I);
  const got = -r.displacements[4][2];
  console.log(`    cantilever: δ = PL³/3EI = ${expect.toFixed(4)} mm, solver ${got.toFixed(4)} mm`);
  check('cantilever tip deflection = PL³/3EI (12.5 mm)', rel(got, expect) < 1e-9, [got, expect]);
  check('cantilever tip slope = PL²/2EI', rel(Math.abs(r.displacements[4][4]), P * L * L / (2 * E * I)) < 1e-9);
  check('cantilever root stress = PL·c/I = 75 MPa', rel(r.maxStress.value, P * L * 10 / I) < 1e-9 && r.maxStress.member === 0, r.maxStress);
  const reaction = r.reactions.get(0)!;
  check('cantilever reaction: Fz = +P, My = −PL·(sign)', rel(reaction[2], P) < 1e-9 && rel(Math.abs(reaction[4]), P * L) < 1e-9, reaction);
  check('cantilever is stable', r.stable);
}
// 2. Simply supported (pinned + roller), centre load: δ = P L³ / 48EI = 0.78125 mm; reactions P/2 each.
{
  const m = line(2, L);
  const pinned: [boolean, boolean, boolean, boolean, boolean, boolean] = [true, true, true, true, false, false];   // hold the spin about the beam's own axis
  const r = solveFrame({ ...m, fixed: new Map([[0, pinned], [2, [false, true, true, false, false, false]]]), loads: new Map([[1, [0, 0, -P, 0, 0, 0]]]) });
  const expect = P * L ** 3 / (48 * E * I);
  const got = -r.displacements[1][2];
  console.log(`    simply supported: δ = PL³/48EI = ${expect.toFixed(5)} mm, solver ${got.toFixed(5)} mm`);
  check('simply supported midspan deflection = PL³/48EI (0.78125 mm)', rel(got, expect) < 1e-9, [got, expect]);
  check('simply supported reactions P/2 each', rel(r.reactions.get(0)![2], P / 2) < 1e-9 && rel(r.reactions.get(2)![2], P / 2) < 1e-9);
  check('simply supported max moment PL/4 → σ = 18.75 MPa', rel(r.maxStress.value, P * L / 4 * 10 / I) < 1e-9, r.maxStress);
  // The same beam with the pin's own-axis spin left free: still solved (tiny stabilising springs), same deflection.
  const r2 = solveFrame({ ...m, fixed: new Map([[0, SUPPORTS.pinned], [2, [false, true, true, false, false, false]]]), loads: new Map([[1, [0, 0, -P, 0, 0, 0]]]) });
  check('a free spin about the beam axis doesn’t break the solve', rel(-r2.displacements[1][2], expect) < 1e-6 && r2.stable);
}
// 3. L frame: column fixed at its base, height H up z; arm length L along x; tip load P down.
//    Tip deflection δ = P L³/3EI (arm) + P L² H/EI (column rotation from moment P L) + P H/EA (column shortening).
{
  const H = 600;
  const nodes: V3[] = [[0, 0, 0], [0, 0, H / 2], [0, 0, H], [L / 2, 0, H], [L, 0, H]];
  const members = [[0, 1], [1, 2], [2, 3], [3, 4]].map(([a, b]) => ({ a, b, section: sq, material: steel }));
  const r = solveFrame({ nodes, members, fixed: new Map([[0, SUPPORTS.fixed]]), loads: new Map([[4, [0, 0, -P, 0, 0, 0]]]) });
  const expect = P * L ** 3 / (3 * E * I) + P * L * L * H / (E * I) + P * H / (E * sq.area);
  const got = -r.displacements[4][2];
  console.log(`    L frame: δ = PL³/3EI + PL²H/EI + PH/EA = ${expect.toFixed(4)} mm, solver ${got.toFixed(4)} mm`);
  check('L frame tip deflection (arm bending + column rotation + column shortening)', rel(got, expect) < 1e-9, [got, expect]);
  // The column's top also sways sideways: u = P L H² / 2EI.
  check('L frame column-top sway = PLH²/2EI', rel(Math.abs(r.displacements[2][0]), P * L * H * H / (2 * E * I)) < 1e-9, r.displacements[2]);
}
// 4. Torsion: a round rod cantilever with a tip torque T: twist = T L / G J.
{
  const rod = sections.rod(20);
  const m = { nodes: [[0, 0, 0], [L, 0, 0]] as V3[], members: [{ a: 0, b: 1, section: rod, material: steel }] };
  const T = 50000;
  const r = solveFrame({ ...m, fixed: new Map([[0, SUPPORTS.fixed]]), loads: new Map([[1, [0, 0, 0, T, 0, 0]]]) });
  check('rod twist = TL/GJ', rel(r.displacements[1][3], T * L / (steel.g * rod.j)) < 1e-9);
}
// 5. Unsupported frame: refused with a reason, or reported unstable.
{
  const m = line(2, L);
  let reason = '';
  let unstable = false;
  try { unstable = !solveFrame({ ...m, fixed: new Map(), loads: new Map([[1, [0, 0, -P, 0, 0, 0]]]) }).stable; } catch (e) { reason = (e as Error).message; }
  check('a frame with no supports is refused or reported unstable', unstable || /not held/.test(reason), reason);
}
// 6. Sections: round tube and rectangular tube by hand.
{
  const t = sections.roundTube(25, 21);
  check('round tube 25/21: I = π(25⁴ − 21⁴)/64', rel(t.iy, Math.PI * (25 ** 4 - 21 ** 4) / 64) < 1e-12 && rel(t.j, 2 * t.iy) < 1e-12);
  const b = sections.rectTube(40, 20, 2);
  check('rect tube 40×20×2: A = 224, Iy = (40·20³ − 36·16³)/12', rel(b.area, 224) < 1e-12 && rel(b.iy, (40 * 8000 - 36 * 4096) / 12) < 1e-12);
  check('square 20: J ≈ 0.1406 a⁴ (series)', rel(sq.j, 0.1406 * 160000) < 0.01, sq.j);
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
