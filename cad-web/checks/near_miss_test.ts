/**
 * Motion near-miss at the current pose (src/motion/nearMissCore.ts): pairs closer than the minimum clearance.
 *
 *   node --import ./checks/register.mjs checks/near_miss_test.ts
 */
const { boxSoup } = await import('../src/inspect/core.ts');
const { pairsWithin } = await import('../src/motion/nearMissCore.ts');
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
// A at x 0–10, B 0.6 mm away, C overlapping A, D 50 mm away.
const A = boxSoup([0, 0, 0], [10, 10, 10]), B = boxSoup([10.6, 0, 0], [20, 10, 10]), C = boxSoup([8, 2, 2], [12, 8, 8]), D = boxSoup([70, 0, 0], [80, 10, 10]);
const r = pairsWithin([A, B, C, D], 1);
check('the overlap comes first', r.found[0]?.overlaps === true && r.found[0].i === 0 && r.found[0].j === 2, r.found);
check('A–B flagged as a 0.6 mm near miss under a 1 mm limit', r.found.some((h) => h.i === 0 && h.j === 1 && Math.abs(h.distance - 0.6) < 1e-5), r.found);
check('the far part is never measured (bounding boxes)', !r.found.some((h) => h.j === 3) && r.checked === 3, r.checked);
const tight = pairsWithin([A, B], 0.5);
check('a 0.5 mm limit passes the 0.6 mm gap', tight.found.length === 0 && tight.checked === 0, tight);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
