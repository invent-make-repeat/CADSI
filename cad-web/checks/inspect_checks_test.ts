/**
 * Saved checks (src/inspect/checkMath.ts): verdicts, stale marks, fingerprints and the 100-check cap.
 *
 *   node --import ./checks/register.mjs checks/inspect_checks_test.ts
 */
const { addCheck, fingerprint, isStale, verdict, withResult, newCheckId } = await import('../src/inspect/checkMath.ts');

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

check('gap 2.4 ≥ 2 passes', verdict(2.4, '>=', 2) === true);
check('gap 1.9 ≥ 2 fails', verdict(1.9, '>=', 2) === false);
check('exactly on the limit passes', verdict(2, '>=', 2) === true && verdict(2, '<=', 2) === true);
check('mass 4210 g ≤ 4000 g fails', verdict(4210, '<=', 4000) === false);
check('no value: no verdict', verdict(null, '>=', 1) === null && verdict(NaN, '<=', 1) === null);

const base = { id: newCheckId(), name: 'Gap', kind: 'clearance' as const, metric: 'gap', op: '>=' as const, limit: 2, unit: 'mm', targets: ['a', 'b'], nodes: ['n1', 'n2'], created_at: new Date().toISOString(), last: null };
check('check ids are unique and well formed', /^chk_[a-z0-9]+$/.test(base.id) && base.id !== newCheckId());
check('never run: stale', isStale(base, 'abc'));
const ran = withResult(base, 1.5, 'mesh', 'fp-1', 3);
check('result records the verdict from value and limit', ran.last?.pass === false && ran.last.unit === 'mm' && ran.last.revision === 3);
check('same geometry: not stale', !isStale(ran, 'fp-1'));
check('changed geometry: stale', isStale(ran, 'fp-2'));
check('targets gone (no print): not marked stale by print', !isStale(ran, null));

const f1 = fingerprint([12, 0, 0, 0, 10, 10, 10]);
check('fingerprint is stable', f1 === fingerprint([12, 0, 0, 0, 10, 10, 10]) && /^[0-9a-f]{16}$/.test(f1));
check('fingerprint ignores float noise below 0.0005 mm', f1 === fingerprint([12, 0, 0, 0.0001, 10, 10, 10.0002]));
check('fingerprint changes with geometry', f1 !== fingerprint([12, 0, 0, 0, 10, 10, 10.5]) && f1 !== fingerprint([14, 0, 0, 0, 10, 10, 10]));
check('fingerprint is order sensitive', fingerprint([1, 2]) !== fingerprint([2, 1]));

const many = Array.from({ length: 100 }, () => ({ ...base, id: newCheckId() }));
check('the 101st check is refused with a reason', typeof addCheck(many, base) === 'string');
check('a check is added last', (addCheck([ran], base) as typeof many).at(-1) === base);

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
