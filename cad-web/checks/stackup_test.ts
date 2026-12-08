/**
 * Tolerance stack-up (src/inspect/stackup.ts) by hand.
 *
 *   node --import ./checks/register.mjs checks/stackup_test.ts
 */
const { cleanRows, contributions, stackup } = await import('../src/inspect/stackup.ts');
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

// A housing 30.5 ± 0.2 holding three parts 10 ± 0.1: gap 0.5; worst case 0 to 1.0; RSS ± √(0.2² + 3·0.1²) = ± 0.26458.
const rows = [
  { name: 'Housing', nominal: 30.5, plus: 0.2, minus: 0.2, sign: 1 as const },
  ...[1, 2, 3].map((i) => ({ name: `Part ${i}`, nominal: 10, plus: 0.1, minus: 0.1, sign: -1 as const })),
];
const r = stackup(rows);
check('nominal gap 0.5', near(r.nominal, 0.5), r.nominal);
check('worst case 0.0 to 1.0', near(r.worst.min, 0) && near(r.worst.max, 1.0), r.worst);
check('RSS ± 0.26458 (√0.07)', near(r.rss.band, Math.sqrt(0.07)) && near(r.rss.min, 0.5 - Math.sqrt(0.07)), r.rss);
// Unequal tolerances shift the mean: 20 +0.3/−0.1 alone → mean 20.1, band ± 0.2, worst 19.9 to 20.3.
const u = stackup([{ name: 'Pin', nominal: 20, plus: 0.3, minus: 0.1, sign: 1 }]);
check('unequal tolerances: mean 20.1 ± 0.2, worst 19.9 to 20.3', near(u.rss.mean, 20.1) && near(u.rss.band, 0.2) && near(u.worst.min, 19.9) && near(u.worst.max, 20.3), u);
// A subtracted unequal dimension: −(20 +0.3/−0.1) gives −20.3 to −19.9.
const s = stackup([{ name: 'Pin', nominal: 20, plus: 0.3, minus: 0.1, sign: -1 }]);
check('subtracted: worst −20.3 to −19.9, mean −20.1', near(s.worst.min, -20.3) && near(s.worst.max, -19.9) && near(s.rss.mean, -20.1), s);
check('negative tolerances are read as magnitudes', near(stackup([{ name: 'x', nominal: 5, plus: -0.1, minus: -0.1, sign: 1 }]).worst.min, 4.9));
const c = contributions(rows);
check('contributions: housing 40%, each part 20%', near(c[0], 0.4) && near(c[1], 0.2), c);
check('RSS band is never wider than worst case', r.rss.band <= (r.worst.max - r.worst.min) / 2 + 1e-12);
const cleaned = cleanRows([{ name: 'a', nominal: 1, plus: 0.1, minus: 0.1, sign: -1, extra: 1 }, { name: 'bad', nominal: '1' }, ...Array(40).fill({ nominal: 1, plus: 0, minus: 0 })]);
check('clean: bad rows dropped, extra fields gone, at most 30 kept', cleaned.length === 30 && !('extra' in cleaned[0]) && cleaned[0].sign === -1, cleaned.length);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
