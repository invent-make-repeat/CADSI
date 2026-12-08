/**
 * Profile section (src/profile/section.ts) against hand formulas.
 *
 *   node --import ./checks/register.mjs checks/profile_section_test.ts
 */
const { circle, corners, minWall, rect, regions, sectionProps, tongue, torsion } = await import('../src/profile/section.ts');

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

// Rectangle 40 × 20 from (10, 5): A = 800, centroid (30, 15), Ixx = b h³/12, Iyy = h b³/12.
const r = regions([rect(10, 5, 50, 25)]);
const p = sectionProps(r);
check('rectangle area 800', rel(p.area, 800) < 1e-12, p.area);
check('rectangle centroid (30, 15)', rel(p.centroid[0], 30) < 1e-12 && rel(p.centroid[1], 15) < 1e-12, p.centroid);
check('rectangle Ixx = 40·20³/12', rel(p.ixx, 40 * 8000 / 12) < 1e-9, p.ixx);
check('rectangle Iyy = 20·40³/12', rel(p.iyy, 20 * 64000 / 12) < 1e-9, p.iyy);
check('rectangle Ixy = 0, principal = Iyy, Ixx', Math.abs(p.ixy) < 1e-6 && rel(p.i1, p.iyy) < 1e-9 && rel(p.i2, p.ixx) < 1e-9, [p.ixy, p.i1, p.i2]);
const cw = sectionProps(regions([[...rect(10, 5, 50, 25)].reverse()]));
check('a clockwise loop gives the same area', rel(cw.area, 800) < 1e-12, cw.area);

// L angle 30 × 30 × 10 (legs 10 thick): A = 500, centroid at 11 from the outside faces, Ixy ≠ 0.
const L = sectionProps(regions([[[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]]]));
check('L angle area 500, centroid (11, 11)', rel(L.area, 500) < 1e-12 && rel(L.centroid[0], 11) < 1e-12 && rel(L.centroid[1], 11) < 1e-12, L);
// Ixx about the centroid: legs 30×10 at y=5 and 10×20 at y=20 → 30·10³/12 + 300·6² + 10·20³/12 + 200·9² = 37916.67
check('L angle Ixx = 37 916.7 mm⁴ (parallel axis by hand)', rel(L.ixx, 2500 + 10800 + 8000 / 12 * 10 + 16200) < 1e-9, L.ixx);
check('L angle principal axis at 45°', Math.abs(Math.abs(L.angle) - 45) < 1e-6, L.angle);

// Torsion: circle J = π r⁴ / 2 (exact Saint-Venant).
const disk = regions([circle(0, 0, 10, 512)]);
const jd = torsion(disk);
check(`circle r 10: J ≈ π r⁴/2 = 15 708 (got ${jd.j.toFixed(0)}, within 1%)`, rel(jd.j, Math.PI * 1e4 / 2) < 0.01, jd);
// Square a: J = 0.1406 a⁴ (Timoshenko).
const js = torsion(regions([rect(0, 0, 20, 20)]));
check(`square 20: J ≈ 0.1406 a⁴ = 22 496 (got ${js.j.toFixed(0)}, within 2%)`, rel(js.j, 0.1406 * 160000) < 0.02, js.j);
// Rectangle 2:1: J = 0.229 a b³ with a = 40, b = 20.
const jr = torsion(regions([rect(0, 0, 40, 20)]));
check(`rectangle 40×20: J ≈ 0.229·40·20³ = 73 280 (got ${jr.j.toFixed(0)}, within 2%)`, rel(jr.j, 0.229 * 40 * 8000) < 0.02, jr.j);
// Circular tube Ro 10, Ri 7: J = π (Ro⁴ − Ri⁴)/2 exactly, needs the hole's circulation condition.
const tube = regions([circle(0, 0, 10, 512), circle(0, 0, 7, 512)]);
const jt = torsion(tube);
check(`tube 20/14: J ≈ π(Ro⁴ − Ri⁴)/2 = 11 937 (got ${jt.j.toFixed(0)}, within 3%)`, rel(jt.j, Math.PI * (1e4 - 2401) / 2) < 0.03, jt);
// Without the hole treated as a closed cell, J would be the open-section value, far smaller: make sure it is not.
check('tube J is the closed-section value (not an open slit)', jt.j > 0.8 * Math.PI * (1e4 - 2401) / 2);
// Square tube 40 outside, 3 wall: Bredt-Batho thin wall J = 4 Am² t / s, Am = 37², s = 4·37.
const sq = torsion(regions([rect(0, 0, 40, 40), rect(3, 3, 37, 37)]), 400);
const bredt = 4 * 37 ** 4 * 3 / (4 * 37);
// Bredt is a thin-wall formula (it ignores the wall's own Saint-Venant share and the corners); the grid solution converges
// (158 184, 158 122, 158 098 at 200, 400, 800 cells) about 4% above it, as a 3 mm wall on a 37 mm cell should.
check(`square tube 40×3: J ≈ Bredt 4Am²t/s = ${bredt.toFixed(0)} (got ${sq.j.toFixed(0)}, 0 to 5% above)`, sq.j >= bredt && rel(sq.j, bredt) < 0.05, sq.j);

// Walls, corners and tongues.
const wall = minWall(regions([rect(0, 0, 40, 40), rect(3, 3, 37, 37)]));
check('square tube: thinnest wall 3 mm', !!wall && rel(wall.value, 3) < 1e-9, wall);
const ring = minWall(tube);
check('tube: thinnest wall 3 mm (polygon of 512)', !!ring && rel(ring.value, 3) < 0.002, ring?.value);
const cs = corners(regions([rect(0, 0, 40, 40), rect(3, 3, 37, 37)]));
check('square tube: 4 sharp outside and 4 sharp inside corners, radius 0', cs.sharpOutside === 4 && cs.sharpInside === 4 && cs.inside?.value === 0 && cs.outside?.value === 0, cs);
const cr = corners(tube);
check('tube: inside radius 7, outside radius 10', !!cr.inside && !!cr.outside && rel(cr.inside.value, 7) < 1e-3 && rel(cr.outside.value, 10) < 1e-3 && cr.sharpInside === 0, cr);
// U channel 30 × 30, slot 10 wide 20 deep: tongue = 200 / 10² = 2.
const u = regions([[[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]]]);
const t = tongue(u);
check('U channel: tongue ratio 2 (200 mm² / 10 mm²)', !!t && rel(t.ratio, 2) < 1e-9 && rel(t.mouth, 10) < 1e-9, t);
check('U channel: two sharp inside corners at the slot bottom', corners(u).sharpInside === 2);
check('a rectangle has no tongue', tongue(r) === null);

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
