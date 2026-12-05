import { useEffect } from 'react';
import { BookOpen, Layers3, Trash2, X } from 'lucide-react';
import { closePageDoc, setPageDocTrashed, usePageDocs } from '@/state/pageDocs';
import { openTab } from '@/state/tabs';
import styles from './PageDocViewer.module.css';

/**
 * A stored page doc, shown as the site showed it: its own menu, dropdowns and links work inside the frame. The frame is
 * sandboxed (scripts only: no same-origin, no top navigation, no downloads, no popups) and the Worker serves every
 * file with a CSP sandbox too, so the page never runs as cadsi.studio.
 */
export default function PageDocViewer() {
  const viewer = usePageDocs((state) => state.viewer);
  useEffect(() => {
    if (!viewer) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closePageDoc(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewer]);
  if (!viewer) return null;
  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={`Docs: ${viewer.name}`} id="page-doc-viewer">
      <header className={styles.bar}>
        <span className={styles.kind}><BookOpen size={15} aria-hidden="true" /> Docs</span>
        <b className={styles.name} title={viewer.name}>{viewer.name}</b>
        <span className={styles.note} data-role={viewer.role}>{viewer.role === 'reviewer' ? 'View only (Reviewer)' : 'Stored page, sandboxed'}</span>
        <span className={styles.spacer} />
        {viewer.linked.filter((doc) => doc.state === 'present').map((doc) => (
          <button key={doc.id} type="button" className={styles.link} title={`Open ${doc.name ?? 'the linked document'} in a new tab`}
            onClick={() => { closePageDoc(); openTab({ id: doc.id }); }}>
            <Layers3 size={14} aria-hidden="true" /> Linked {doc.kind ?? 'document'}: {doc.name ?? doc.id}
          </button>
        ))}
        {viewer.role === 'owner' && (
          <button type="button" className={styles.trash} onClick={() => { void setPageDocTrashed(viewer, true); }} title="Move to Trash (you can restore it from File → Docs in Trash)">
            <Trash2 size={14} aria-hidden="true" /> Move to Trash
          </button>
        )}
        <button type="button" className={styles.close} onClick={closePageDoc} aria-label="Close docs" title="Close (Esc)"><X size={16} aria-hidden="true" /> Close</button>
      </header>
      <iframe key={viewer.url} className={styles.frame} title={viewer.name} src={viewer.url} sandbox="allow-scripts" referrerPolicy="no-referrer" />
    </div>
  );
}
