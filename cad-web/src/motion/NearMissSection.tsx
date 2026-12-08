import { Button } from '@/ui';
import { set, useApp, type Pick } from '@/state/store';
import { useSetting } from '@/settings/store';
import { lengthText } from '@/lib/format';
import { useInspect } from '@/inspect/state';
import { checkNearMisses, setNearMissLimit, useNearMiss } from './nearMiss';
import styles from './Motion.module.css';

/** Minimum clearance at the current pose: parts closer than the limit are flagged (orange), overlaps first. */
export default function NearMissSection() {
  const { limit, checking, found, checked, at, note } = useNearMiss();
  const version = useApp((s) => s.modelVersion);
  const units = useSetting('display.units');
  const len = (v: number) => lengthText(v, units, 3);
  const show = (a: string, b: string) => {
    set({ selection: [a, b].map((node): Pick => ({ kind: 'component', node })) });
    useInspect.setState({ mode: 'clearance', result: null, error: null, busy: false });
  };
  return (
    <div className={styles.nearMiss} data-near-miss>
      <div className={styles.nearMissRow}>
        <span>Minimum clearance</span>
        <input aria-label="Minimum clearance, mm" inputMode="decimal" defaultValue={limit} onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0) setNearMissLimit(v); }} />
        <span>mm</span>
        <Button size="sm" variant="secondary" disabled={checking} onClick={checkNearMisses} title="Checks every pair of parts where the mechanism is now, on the displayed meshes (fast, in the browser)">{checking ? 'Checking…' : 'Check this pose'}</Button>
      </div>
      {note && <p className={styles.hint}>{note}</p>}
      {found && (found.length === 0
        ? <p className={styles.hint}>● No parts closer than {len(limit)} at this pose ({checked} nearby pair{checked === 1 ? '' : 's'} measured).</p>
        : <ul className={styles.nearMissList}>
          {found.slice(0, 12).map((hit) => (
            <li key={`${hit.a.node}|${hit.b.node}`}>
              <button type="button" data-overlap={hit.overlaps || undefined} onClick={() => show(hit.a.node, hit.b.node)} title="Show this pair in Clearance">
                ▲ {hit.a.label} ↔ {hit.b.label}: {hit.overlaps ? 'overlap' : `${len(hit.distance)} (near miss)`}
              </button>
            </li>
          ))}
          {found.length > 12 && <li>{found.length - 12} more</li>}
        </ul>)}
      {found && at !== null && at !== version && <p className={styles.hint}>The model changed: check again.</p>}
      <p className={styles.hint}>Measured on the displayed mesh at the current pose; move the mechanism and check again.</p>
    </div>
  );
}
