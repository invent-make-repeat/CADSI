import { CircleCheck, CircleDashed, ClipboardCheck, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { set, useApp, type Pick } from '@/state/store';
import { useSetting } from '@/settings/store';
import { lengthText, mass as massText } from '@/lib/format';
import TreeRow from '@/shell/TreeRow';
import { BrowserGroup } from '@/shell/Browser';
import styles from '@/shell/Browser.module.css';
import own from './Inspect.module.css';
import { isStale, type SavedCheck } from './checkMath';
import { removeCheck, rerunChecks, useChecks } from './checks';
import { useInspect } from './state';
import { setRows } from './stackupState';

/** A check's value in its unit, for people (mm in the display units, g as g or kg). */
export function checkValue(value: number | null, unit: string, units: 'mm' | 'in'): string {
  if (value === null) return '—';
  if (unit === 'g') return massText(value);
  if (unit === 'mm') return lengthText(value, units, 3);
  return `${value} ${unit}`;
}

/** Pass: a blue circle with a tick. Fail: an orange triangle. Not run: a grey dashed circle. Shape and colour, never colour alone. */
function Mark({ check, stale }: { check: SavedCheck; stale: boolean }) {
  const pass = check.last?.pass;
  const label = (pass === true ? 'Passes' : pass === false ? 'Fails' : 'Not run yet') + (stale ? ' (stale: the geometry changed since it ran)' : '');
  return (
    <span className={own.checkMark} data-pass={pass === true ? 'yes' : pass === false ? 'no' : 'none'} title={label} aria-label={label}>
      {pass === true ? <CircleCheck size={13} /> : pass === false ? <TriangleAlert size={13} /> : <CircleDashed size={13} />}
    </span>
  );
}

function open(check: SavedCheck) {
  if (check.kind === 'stackup' && check.stack?.length) { setRows(check.stack); useInspect.setState({ mode: 'stackup', result: null, error: null, busy: false }); return; }
  if (check.kind === 'profile') { useInspect.setState({ mode: 'profile', result: null, error: null, busy: false }); return; }
  if (check.kind === 'clearance' || check.kind === 'mass' || check.kind === 'wall') {
    set({ selection: check.nodes.map((node): Pick => ({ kind: 'component', node })) });
    useInspect.setState({ mode: check.kind, result: null, error: null, busy: false });
  }
}

/** Checks: Inspect results pinned with a limit, their last verdict, and a stale badge when the geometry moved on. */
export default function ChecksGroup() {
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const checks = useChecks((state) => (state.documentId === documentId ? state.checks : []));
  const current = useChecks((state) => state.current);
  const canWrite = useChecks((state) => state.canWrite);
  const units = useSetting('display.units');
  if (!documentId || !checks.length) return null;
  const failing = checks.filter((c) => c.last?.pass === false).length;
  return (
    <BrowserGroup title="Checks" icon={<ClipboardCheck size={15} />} count={checks.length} depth={1} item="checks"
      tooltip={failing ? `${failing} of ${checks.length} checks fail` : 'Inspect results pinned with a limit. They re-run on every save.'}
      actions={(
        <button type="button" className={styles.eye} aria-label="Re-run checks" title="Re-run every check now (fast, on the mesh)"
          onClick={(event) => { event.stopPropagation(); void rerunChecks(); }}><RefreshCw size={12} /></button>
      )}>
      {checks.map((check) => {
        const stale = isStale(check, current[check.id]);
        const limit = `${check.op === '>=' ? '≥' : '≤'} ${checkValue(check.limit, check.unit, units)}`;
        const value = checkValue(check.last?.value ?? null, check.unit, units);
        return (
          <TreeRow key={check.id} depth={2} item={`check:${check.id}`} icon={<Mark check={check} stale={stale} />}
            label={check.name} meta={<>{value} {limit}{stale && <span className={own.staleBadge}>stale</span>}</>}
            title={`${check.name}: ${value}, limit ${limit}${check.last ? ` · ${check.last.basis === 'exact' ? 'exact' : 'fast mesh'} · ${new Date(check.last.at).toLocaleString()}` : ''}${check.targets.length ? ` · ${check.targets.join(' ↔ ')}` : ' · whole model'}`}
            onClick={() => open(check)}
            actions={canWrite ? (
              <button type="button" className={styles.eye} aria-label={`Remove check ${check.name}`} title="Remove this check"
                onClick={(event) => { event.stopPropagation(); void removeCheck(check.id); }}><X size={12} /></button>
            ) : undefined} />
        );
      })}
    </BrowserGroup>
  );
}
