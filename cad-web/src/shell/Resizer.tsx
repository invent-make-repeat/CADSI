import { useRef } from 'react';
import { get, set } from '@/state/store';
import { dragPanelWidth, snapSidePanel } from './panelSnap';
import styles from './Resizer.module.css';

/** Drag handle on a side panel's inner edge. Dragging below the minimum width snaps the panel closed
 *  (the same as Hide panel, leaving the rail). Double-click restores the default width. */
export default function Resizer({ side }: { side: 'left' | 'right' }) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const left = side === 'left';
  const key = left ? 'browserWidth' : 'dockWidth';
  const openKey = left ? 'browserOpen' : 'dockOpen';
  const [min, max, initial] = left ? [200, 460, 264] : [300, 760, 384];
  return (
    <div
      className={styles.resizer}
      data-side={side}
      role="separator"
      aria-orientation="vertical"
      aria-label={left ? 'Resize browser panel. Drag inward to snap it closed.' : 'Resize inspector panel. Drag inward to snap it closed.'}
      onPointerDown={(event) => {
        const panel = (event.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
        start.current = { x: event.clientX, width: panel.width };
        event.currentTarget.setPointerCapture(event.pointerId);
        document.body.style.cursor = 'col-resize';
        set({ resizing: true });
      }}
      onPointerMove={(event) => {
        if (!start.current) return;
        const delta = (event.clientX - start.current.x) * (left ? 1 : -1);
        set({ [key]: dragPanelWidth(start.current.width + delta, max) });
      }}
      onPointerUp={() => {
        const drag = start.current;
        start.current = null;
        document.body.style.cursor = '';
        if (!drag) { set({ resizing: false }); return; }
        const restore = drag.width >= min ? drag.width : initial;
        const result = snapSidePanel(get()[key], min, max, restore);
        set({ [key]: result.width, [openKey]: result.open, resizing: false });
      }}
      onPointerCancel={() => {
        const drag = start.current;
        start.current = null;
        document.body.style.cursor = '';
        set({ ...(drag ? { [key]: drag.width } : {}), resizing: false });
      }}
      onDoubleClick={() => set({ [key]: initial })}
    />
  );
}
