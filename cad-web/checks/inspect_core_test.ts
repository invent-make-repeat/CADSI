/**
 * Inspect tools (src/inspect/core.ts): mass properties, clearance and wall thickness on known shapes, by hand.
 *
 *   node --import ./checks/register.mjs checks/inspect_core_test.ts
 */
const { boxSoup, clearance, combineMass, joinSoups, massProperties, principal, reversed, wallThickness } = await import('../src/inspect/core.ts');

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

// A 10 × 20 × 30 mm box from (5, 0, -15): V = 6000 mm³, centroid (10, 10, 0), Ixx = V(b² + c²)/12 per unit density.
const box = massProperties(boxSoup([5, 0, -15], [15, 20, 15]));
check('box volume 6000 mm³', near(box.volume, 6000), box.volume);
check('box centroid (10, 10, 0)', near(box.centroid[0], 10) && near(box.centroid[1], 10) && near(box.centroid[2], 0, 1e-6), box.centroid);
check('box Ixx = V(20² + 30²)/12', near(box.inertia[0][0], 6000 * (400 + 900) / 12, 1e-5), box.inertia[0][0]);
check('box Iyy = V(10² + 30²)/12', near(box.inertia[1][1], 6000 * (100 + 900) / 12, 1e-5), box.inertia[1][1]);
check('box Izz = V(10² + 20²)/12', near(box.inertia[2][2], 6000 * (100 + 400) / 12, 1e-5), box.inertia[2][2]);
check('box products of inertia are 0', Math.abs(box.inertia[0][1]) < 1e-3 && Math.abs(box.inertia[1][2]) < 1e-3 && Math.abs(box.inertia[0][2]) < 1e-3, box.inertia);
const flipped = massProperties(reversed(boxSoup([0, 0, 0], [10, 10, 10])));
check('inward-wound box still gives a positive volume', near(flipped.volume, 1000), flipped.volume);

// A hollow box (outer 40³, inner 30³ wound inward): V = 64000 − 27000.
const hollow = joinSoups(boxSoup([0, 0, 0], [40, 40, 40]), reversed(boxSoup([5, 5, 5], [35, 35, 35])));
check('hollow box volume 37000 mm³', near(massProperties(hollow).volume, 37000), massProperties(hollow).volume);

// Two 1 cm³ cubes of density 2.7 g/cm³, 20 mm apart along x: mass 5.4 g, CoG between them.
const c1 = massProperties(boxSoup([0, 0, 0], [10, 10, 10])), c2 = massProperties(boxSoup([20, 0, 0], [30, 10, 10]));
const both = combineMass([{ props: c1, density: 2.7 }, { props: c2, density: 2.7 }]);
check('two cubes: mass 5.4 g', !!both && near(both.mass, 5.4), both?.mass);
check('two cubes: CoG at x = 15', !!both && near(both.cog[0], 15), both?.cog);
// Iyy about the CoG = 2 × (m a²/6 + m d²) with m = 2.7 g, a = 10, d = 10 → 2 × (45 + 270) = 630 g·mm²
check('two cubes: Iyy by parallel axis = 630 g·mm²', !!both && near(both.inertia[1][1], 630, 1e-5), both?.inertia);
const p = principal([[4, 1, 0], [1, 3, 0], [0, 0, 2]]);
check('principal moments of a 3×3 tensor', near(p[0], 2) && near(p[1], (7 - Math.sqrt(5)) / 2) && near(p[2], (7 + Math.sqrt(5)) / 2), p);

// Clearance: two cubes 2.5 mm apart.
const gap = clearance(boxSoup([0, 0, 0], [10, 10, 10]), boxSoup([12.5, 2, 3], [20, 8, 9]));
check('clearance 2.5 mm between separated boxes', !gap.intersects && near(gap.distance, 2.5, 1e-5), gap.distance);
check('clearance points lie on the facing faces', near(gap.a[0], 10, 1e-5) && near(gap.b[0], 12.5, 1e-5), [gap.a, gap.b]);
// Overlap: a 10³ cube and one shifted by 6 mm in x overlap 4 × 10 × 10 = 400 mm³.
const clash = clearance(boxSoup([0, 0, 0], [10, 10, 10]), boxSoup([6, 0, 0], [16, 10, 10]), 40);
check('overlapping boxes intersect, gap 0', clash.intersects && clash.distance === 0);
check('overlap volume ≈ 400 mm³ (sampled, within 5%)', !!clash.overlap && Math.abs(clash.overlap.volume - 400) / 400 < 0.05, clash.overlap?.volume);

// Wall thickness: the hollow box has 5 mm walls everywhere.
const wall = wallThickness(hollow);
check('wall thickness of a 5 mm hollow box = 5 mm', !!wall && near(wall.min, 5, 1e-4), wall?.min);
const plate = wallThickness(boxSoup([0, 0, 0], [50, 40, 3]));
check('wall thickness of a 3 mm plate = 3 mm', !!plate && near(plate.min, 3, 1e-4), plate?.min);

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
