import { Spline } from 'lucide-react';
import { Button } from '@/ui';
import { Panel } from '@/viewport/CommandPanels';
import ToolFooter from '@/shell/ToolFooter';
import vstyles from '@/viewport/Viewport.module.css';
import { COLORMAPS } from '@/workspaces/simulate/colormap';
import { num } from '@/lib/format';
import { MATERIALS } from './solver';
import { addPickedEdges, closeFrame, sectionOf, setSegments, setSplit, solve, useFrame, type SectionKind, type SupportKind } from './state';
import own from './Frame.module.css';

const SECTION_LABELS: Record<SectionKind, string> = { roundTube: 'Round tube', rod: 'Round bar', rect: 'Rectangle bar', rectTube: 'Rectangle tube' };
const DIMS: Record<SectionKind, [string, string | null, string | null]> = { roundTube: ['OD', 'ID', null], rod: ['Ø', null, null], rect: ['Width', 'Height', null], rectTube: ['Width', 'Height', 'Wall'] };
export const FRAME_STOPS = COLORMAPS.find((c) => c.id === 'cividis')!.stops;

/** The Frame / beam study: members from edges, a section and material, supports and loads on joints, and the result. */
export default function FramePanel() {
  const s = useFrame();
  const dims = DIMS[s.section.kind];
  const sec = sectionOf(s.section);
  const mat = MATERIALS[s.material];
  const r = s.solved?.result;
  const setDim = (k: 'a' | 'b' | 't', v: string) => { const x = Number(v); if (Number.isFinite(x) && x > 0) useFrame.setState({ section: { ...s.section, [k]: x }, solved: null }); };
  const setLoad = (i: number, k: number, v: string) => { const f = [...(s.loads[i] ?? [0, 0, 0])] as [number, number, number]; f[k] = Number(v) || 0; useFrame.setState({ loads: { ...s.loads, [i]: f }, solved: null }); };
  const maxStress = r?.maxStress.value ?? 0;
  return (
    <Panel id="frame" icon={<Spline size={16} />} title="Frame / beam" onClose={closeFrame}
      footer={<ToolFooter onCancel={closeFrame} cancelLabel="Close" cancelId="frame-close" />}>
      <p className={own.note}>Beams along picked edges (rails; rings as chords), solved here in the browser: linear, small deflection, Euler–Bernoulli beams.</p>
      <div className={own.actions}>
        <Button size="sm" variant="secondary" onClick={addPickedEdges} title="Adds the picked edges as members">Add picked edges</Button>
        {s.segments.length > 0 && <Button size="sm" variant="ghost" onClick={() => setSegments([])}>Clear</Button>}
        <label className={own.note}><input type="checkbox" checked={s.splitMidspans} onChange={(e) => setSplit(e.target.checked)} /> Joint at each midspan</label>
      </div>
      <p className={own.note}>{s.segments.length} member{s.segments.length === 1 ? '' : 's'}, {s.joints.length} joint{s.joints.length === 1 ? '' : 's'}</p>
      <div className={own.grid}>
        <label className={own.field}>Section
          <select value={s.section.kind} onChange={(e) => useFrame.setState({ section: { ...s.section, kind: e.target.value as SectionKind }, solved: null })}>
            {(Object.keys(SECTION_LABELS) as SectionKind[]).map((k) => <option key={k} value={k}>{SECTION_LABELS[k]}</option>)}
          </select>
        </label>
        <label className={own.field}>{dims[0]}, mm<input inputMode="decimal" defaultValue={s.section.a} onBlur={(e) => setDim('a', e.target.value)} /></label>
        {dims[1] && <label className={own.field}>{dims[1]}, mm<input inputMode="decimal" defaultValue={s.section.b} onBlur={(e) => setDim('b', e.target.value)} /></label>}
        {dims[2] && <label className={own.field}>{dims[2]}, mm<input inputMode="decimal" defaultValue={s.section.t} onBlur={(e) => setDim('t', e.target.value)} /></label>}
        <label className={own.field} style={{ gridColumn: '1 / -1' }}>Material
          <select value={s.material} onChange={(e) => useFrame.setState({ material: Number(e.target.value), solved: null })}>
            {MATERIALS.map((m, i) => <option key={m.name} value={i}>{m.name} (E {num(m.e / 1000, 3)} GPa)</option>)}
          </select>
        </label>
      </div>
      <p className={own.note}>A {num(sec.area, 4)} mm² · I {num(sec.iy, 4)} / {num(sec.iz, 4)} mm⁴ · J {num(sec.j, 4)} mm⁴</p>
      {s.joints.length > 0 && (
        <>
          <div className={own.jointHead}><span>#</span><span>Support</span><span>Fx, N</span><span>Fy, N</span><span>Fz, N</span></div>
          <div className={own.joints}>
            {s.joints.map((j, i) => (
              <div key={i} className={own.joint} title={j.map((v) => num(v, 2)).join(', ') + ' mm'}>
                <span>{i + 1}</span>
                <select aria-label={`Joint ${i + 1} support`} value={s.supports[i] ?? 'free'} onChange={(e) => useFrame.setState({ supports: { ...s.supports, [i]: e.target.value as SupportKind }, solved: null })}>
                  <option value="free">Free</option><option value="fixed">Fixed</option><option value="pinned">Pinned</option><option value="roller">Roller (z)</option>
                </select>
                {[0, 1, 2].map((k) => <input key={k} aria-label={`Joint ${i + 1} load ${'xyz'[k]}, N`} inputMode="decimal" placeholder="0" defaultValue={s.loads[i]?.[k] || ''} onBlur={(e) => setLoad(i, k, e.target.value)} />)}
              </div>
            ))}
          </div>
        </>
      )}
      <div className={own.actions}><Button size="sm" variant="primary" disabled={!s.segments.length} onClick={solve}>Solve</Button></div>
      {s.error && <p className={own.warn}>{s.error}</p>}
      {r && (
        <div data-frame-result>
          <dl className={vstyles.measureRows}>
            <div data-emphasis><dt>Max deflection</dt><dd className="tnum">{num(r.maxDisplacement.value, 4)} mm</dd></div>
            <div data-emphasis><dt>Max stress</dt><dd className="tnum">{num(maxStress, 4)} MPa</dd></div>
            <div title={`Yield ${mat.yield} MPa ÷ max stress (bending plus axial; torsional shear not included)`}><dt>Safety on yield</dt><dd className="tnum">{maxStress > 0 ? num(mat.yield / maxStress, 3) : '—'}</dd></div>
            <div><dt>Deformed shape</dt><dd className="tnum">× {num(s.scale ?? 1, 3)}</dd></div>
          </dl>
          <div className={own.legend} aria-label="Bending plus axial stress">
            <span>0</span>
            <div className={own.bar} style={{ background: `linear-gradient(90deg, ${FRAME_STOPS.join(', ')})` }} />
            <span>{num(maxStress, 3)} MPa</span>
          </div>
          <p className={own.note}>Members coloured by stress (bending + axial at their ends). Joints are rigid; loads act at joints only; self-weight is left out.</p>
        </div>
      )}
    </Panel>
  );
}
