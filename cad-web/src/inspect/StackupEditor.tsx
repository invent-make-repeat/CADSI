import { useEffect } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/ui';
import { useApp } from '@/state/store';
import { viewer } from '@/viewport/viewer';
import own from './Inspect.module.css';
import { clearanceResult, targetsOf } from './run';
import { loadStackup, setRows, useStackup } from './stackupState';
import type { StackRow } from './stackup';

const num = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** The stack-up table: name, direction (+ opens the gap, − closes it), nominal, + and − tolerances, in mm. */
export default function StackupEditor() {
  const rows = useStackup((s) => s.rows);
  const selection = useApp((s) => s.selection);
  const documentId = useApp((s) => s.doc.saved?.id ?? null);
  useEffect(() => { loadStackup(); }, [documentId]);
  const update = (i: number, patch: Partial<StackRow>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const picked = viewer.model ? targetsOf(viewer.model, selection) : [];
  const addPicked = () => {
    if (picked.length !== 2) return;
    const r = clearanceResult(picked, 0);
    if (r.value === null) return;
    setRows([...rows, { name: `${picked[0].label}–${picked[1].label}`, nominal: Math.round(r.value * 1e4) / 1e4, plus: 0.1, minus: 0.1, sign: 1 }]);
  };
  return (
    <div className={own.stack} data-stackup>
      <div className={own.stackHead}><span>Dimension</span><span>±</span><span>Nominal</span><span>+tol</span><span>−tol</span><span /></div>
      {rows.map((row, i) => (
        <div key={i} className={own.stackRow}>
          <input aria-label={`Row ${i + 1} name`} value={row.name} maxLength={60} placeholder={`Row ${i + 1}`} onChange={(e) => update(i, { name: e.target.value })} />
          <button type="button" className={own.sign} data-sign={row.sign} title={row.sign > 0 ? 'Adds to the result (opens the gap): click to subtract' : 'Subtracts from the result (closes the gap): click to add'}
            aria-label={row.sign > 0 ? 'Adds' : 'Subtracts'} onClick={() => update(i, { sign: row.sign > 0 ? -1 : 1 })}>{row.sign > 0 ? '+' : '−'}</button>
          <input aria-label={`Row ${i + 1} nominal, mm`} inputMode="decimal" defaultValue={row.nominal} onBlur={(e) => { const v = num(e.target.value); if (v !== null) update(i, { nominal: v }); }} />
          <input aria-label={`Row ${i + 1} plus tolerance, mm`} inputMode="decimal" defaultValue={row.plus} onBlur={(e) => { const v = num(e.target.value); if (v !== null) update(i, { plus: Math.abs(v) }); }} />
          <input aria-label={`Row ${i + 1} minus tolerance, mm`} inputMode="decimal" defaultValue={row.minus} onBlur={(e) => { const v = num(e.target.value); if (v !== null) update(i, { minus: Math.abs(v) }); }} />
          <button type="button" className={own.rowRemove} aria-label={`Remove row ${i + 1}`} title="Remove this row" onClick={() => setRows(rows.filter((_, k) => k !== i))}><Trash2 size={12} /></button>
        </div>
      ))}
      <div className={own.actions}>
        <Button size="sm" variant="secondary" disabled={rows.length >= 30} onClick={() => setRows([...rows, { name: '', nominal: 0, plus: 0.1, minus: 0.1, sign: rows.length ? -1 : 1 }])}><Plus size={13} /> Add dimension</Button>
        <Button size="sm" variant="ghost" disabled={picked.length !== 2 || rows.length >= 30} onClick={addPicked} title="Adds the measured gap between the two picked bodies as a row (fast, on the mesh)">Add picked gap</Button>
        {rows.length > 0 && <Button size="sm" variant="ghost" onClick={() => setRows([])}>Clear</Button>}
      </div>
    </div>
  );
}
