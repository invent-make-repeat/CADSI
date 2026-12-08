import { useEffect, useState } from 'react';
import { Pin } from 'lucide-react';
import { Button } from '@/ui';
import { useApp } from '@/state/store';
import { useSetting } from '@/settings/store';
import { viewer } from '@/viewport/viewer';
import own from './Inspect.module.css';
import { verdict, type CheckOp } from './checkMath';
import { pinCheck, useChecks } from './checks';
import { targetsOf } from './run';
import type { InspectResult } from './state';
import { useStackup } from './stackupState';

/**
 * Pin an Inspect result as a saved check: a comparison and a limit (gap and wall in the display length unit, mass in kg),
 * with a name. Shows the verdict for the current value as it is typed.
 */
export default function PinCheck({ result }: { result: InspectResult }) {
  const units = useSetting('display.units');
  const documentId = useApp((s) => s.doc.saved?.id ?? null);
  const canWrite = useChecks((s) => s.canWrite);
  const [op, setOp] = useState<CheckOp>(result.mode === 'mass' ? '<=' : '>=');
  const what = result.mode === 'stackup' ? 'worst-case minimum' : result.mode === 'profile' ? 'thinnest wall' : result.mode === 'mass' ? 'mass' : result.mode === 'wall' ? 'thinnest wall' : 'gap';
  const [limit, setLimit] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setOp(result.mode === 'mass' ? '<=' : '>='); setName(''); }, [result.mode, result.title]);
  if (result.value === null) return null;
  const unitLabel = result.unit === 'g' ? 'kg' : units;
  const factor = result.unit === 'g' ? 1000 : units === 'in' ? 25.4 : 1;   // typed unit → stored unit (g or mm)
  const typed = Number(limit);
  const valid = limit.trim() !== '' && Number.isFinite(typed) && typed >= 0;
  const pass = valid ? verdict(result.value, op, typed * factor) : null;
  if (!documentId) return <p className={own.stale}>Save the design to pin this as a check.</p>;
  if (!canWrite) return null;
  const pin = async () => {
    setBusy(true);
    const own = result.mode === 'stackup' || result.mode === 'profile';
    const nodes = own || result.targets[0] === 'Whole model' || !viewer.model ? [] : targetsOf(viewer.model, useApp.getState().selection).map((t) => t.node);
    const ok = await pinCheck(result, op, typed * factor, name || result.title, nodes, result.mode === 'stackup' ? useStackup.getState().rows : undefined);
    setBusy(false);
    if (ok) { setLimit(''); setName(''); }
  };
  return (
    <div data-pin-check>
      <div className={own.pin}>
        <select aria-label="Comparison" value={op} onChange={(e) => setOp(e.target.value as CheckOp)} title={`The ${what} must be at least or at most the limit`}>
          <option value=">=">{what} ≥</option>
          <option value="<=">{what} ≤</option>
        </select>
        <input aria-label={`Limit in ${unitLabel}`} inputMode="decimal" placeholder={`Limit, ${unitLabel}`} value={limit} onChange={(e) => setLimit(e.target.value)} />
        <Button size="sm" variant="secondary" disabled={!valid || busy} onClick={() => { void pin(); }} title="Keep this result as a check with a pass/fail limit. Checks re-run on every save.">
          <Pin size={13} /> Pin as check
        </Button>
        <input className={own.pinName} aria-label="Check name" placeholder={`Name (${result.title})`} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      {pass !== null && <p className={own.verdict} data-pass={pass ? 'yes' : 'no'}>{pass ? '● Passes now' : '▲ Fails now'}</p>}
    </div>
  );
}
