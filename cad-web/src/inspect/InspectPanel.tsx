import { useEffect, useRef } from 'react';
import { Box, Ruler, Scale, Sigma, Spline } from 'lucide-react';
import { useSketch } from '@/sketch/session';
import { Button, Segmented } from '@/ui';
import { useApp } from '@/state/store';
import { useSetting } from '@/settings/store';
import { Panel } from '@/viewport/CommandPanels';
import ToolFooter from '@/shell/ToolFooter';
import styles from '@/viewport/Viewport.module.css';
import own from './Inspect.module.css';
import { closeInspect, useInspect, INSPECT_TITLES, type InspectMode } from './state';
import { runInspect, targetsOf } from './run';
import { exactClearance, exactMass } from './exact';
import { viewer } from '@/viewport/viewer';
import PinCheck from './PinCheck';
import StackupEditor from './StackupEditor';
import { useStackup } from './stackupState';

const HINTS: Record<InspectMode, string> = {
  clearance: 'Pick two bodies or components, in the view or the tree. Shows the smallest gap, or shades where they overlap.',
  mass: 'Pick bodies or components, or nothing for the whole model. Uses each body’s material (Modify › Material).',
  wall: 'Pick a body, or nothing for the whole model. Marks the thinnest wall.',
  stackup: 'Type the chain of dimensions with their tolerances (mm). Worst case and RSS update as you type; pin it as a check.',
  profile: 'Open a sketch with a closed profile, or pick a flat face such as the end of an extrusion. Marks the thinnest wall and weak spots.',
};

/** The Inspect card: the open tool's numbers with units, what they were measured on, and Exact where the server has it. */
export default function InspectPanel() {
  const mode = useInspect((s) => s.mode)!;
  const result = useInspect((s) => s.result);
  const error = useInspect((s) => s.error);
  const busy = useInspect((s) => s.busy);
  const selection = useApp((s) => s.selection);
  const version = useApp((s) => s.modelVersion);
  const units = useSetting('display.units');
  const signal = useRef({ cancelled: false });
  // Fast results follow the selection and the model (a stale exact result is replaced by a fresh fast one).
  const sketchShape = useSketch((s) => (s.active ? s.expansion.entities : null));
  const stackRows = useStackup((s) => s.rows);
  useEffect(() => { if (!useInspect.getState().busy) runInspect(); }, [mode, selection, version, units, sketchShape, stackRows]);
  useEffect(() => () => { signal.current.cancelled = true; }, []);
  const canExact = mode !== 'wall' && mode !== 'profile' && mode !== 'stackup' && (mode === 'mass' || (viewer.model?.build.kind === 'design' && targetsOf(viewer.model, selection).length === 2));
  const exact = async () => {
    signal.current = { cancelled: false };
    const at = useApp.getState().modelVersion;
    useInspect.setState({ busy: true, error: null });
    try {
      const done = mode === 'mass' ? await exactMass(signal.current) : await exactClearance(targetsOf(viewer.model!, useApp.getState().selection), signal.current);
      if (!signal.current.cancelled && useInspect.getState().mode === mode) useInspect.setState({ result: { ...done, version: at }, busy: false });
    } catch (e) {
      if (!signal.current.cancelled) useInspect.setState({ busy: false, error: (e as Error).message });
    }
  };
  const icon = mode === 'mass' ? <Scale size={16} /> : mode === 'wall' ? <Box size={16} /> : mode === 'profile' ? <Spline size={16} /> : mode === 'stackup' ? <Sigma size={16} /> : <Ruler size={16} />;
  return (
    <Panel id="inspect" icon={icon} title={INSPECT_TITLES[mode]} onClose={closeInspect}
      footer={<ToolFooter onCancel={closeInspect} cancelLabel="Close" cancelId="inspect-close" />}>
      <Segmented size="sm" value={mode} onChange={(next) => useInspect.setState({ mode: next, result: null, error: null })}
        options={[{ value: 'clearance', label: 'Gap' }, { value: 'mass', label: 'Mass' }, { value: 'wall', label: 'Wall' }, { value: 'profile', label: 'Profile' }, { value: 'stackup', label: 'Stack-up' }]} />
      {mode === 'stackup' && <StackupEditor />}
      {result && result.mode === mode ? (
        <div data-inspect-result={mode}>
          <div className={own.head}>
            <div className={styles.measureTitle}>{result.title}</div>
            <span className={own.basis} data-basis={result.basis} title={result.basisNote}>{result.basis === 'exact' ? '◆ Exact' : '▲ Fast mesh'}</span>
          </div>
          <dl className={styles.measureRows}>
            {result.rows.map((row) => (
              <div key={row.label} data-emphasis={row.emphasis || undefined} title={row.title}><dt>{row.label}</dt><dd className="tnum">{row.value}</dd></div>
            ))}
          </dl>
          <p className={styles.panelHint}>{result.basisNote}</p>
          {result.version !== version && <p className={own.stale}>The model changed since this was measured.</p>}
          {!busy && <PinCheck result={result} />}
        </div>
      ) : (
        <p className={styles.panelHint} data-tone={error ? 'warning' : undefined}>{error ?? HINTS[mode]}</p>
      )}
      {result && error && <p className={styles.panelHint} data-tone="warning">{error}</p>}
      <div className={own.actions}>
        {mode !== 'wall' && mode !== 'profile' && mode !== 'stackup' && (
          <Button size="sm" variant="secondary" disabled={busy || !canExact} onClick={() => { void exact(); }}
            title={mode === 'mass' ? 'Exact mass properties of the whole model from the CAD server (a full build)' : canExact ? 'Exact gap from the CAD server’s fit check (an unsaved build)' : 'Exact clearance needs two placed parts of a design'}>
            {busy ? 'Working…' : 'Exact'}
          </Button>
        )}
        {busy && <Button size="sm" variant="ghost" onClick={() => { signal.current.cancelled = true; useInspect.setState({ busy: false }); }}>Cancel</Button>}
        {result?.basis === 'exact' && !busy && <Button size="sm" variant="ghost" onClick={runInspect}>Back to fast</Button>}
      </div>
      <p className={styles.panelHint}>{HINTS[mode]}</p>
    </Panel>
  );
}
