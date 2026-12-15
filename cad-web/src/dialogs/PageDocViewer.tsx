import { useEffect, useMemo, useRef } from 'react';
import { postPageTheme, usePageTheme, withPageTheme } from '@/state/pageTheme';
import { BookOpen, FileDown, Layers3, Trash2, X } from 'lucide-react';
import { closePageDoc, setPageDocTrashed, usePageDocs } from '@/state/pageDocs';
import { openTab } from '@/state/tabs';
import { downloadDocPdf } from './docPrint';
import styles from './PageDocViewer.module.css';

/**
 * A stored page doc, shown as the site showed it: its own menu, dropdowns and links work inside the frame. The frame is
 * sandboxed (scripts, and the print dialog for Download PDF: no same-origin, no top navigation, no downloads, no popups) and the Worker serves every
 * file with a CSP sandbox too, so the page never runs as cadsi.studio.
 */
export default function PageDocViewer() {
  const viewer = usePageDocs((state) => state.viewer);
  const frame = useRef<HTMLIFrameElement>(null);
  usePageTheme(frame);
  // The theme goes in the address only when the frame opens; later switches are posted, so the frame keeps its page.
  const frameSrc = useMemo(() => (viewer ? withPageTheme(viewer.url) ?? viewer.url : null), [viewer?.url]);
  useEffect(() => {
    if (!viewer) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closePageDoc(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewer]);
  if (!viewer) return null;
  // Shown in the center area only (shell/App.tsx places it there), so the left nav stays visible and usable.
  return (
    <div className={styles.overlay} role="region" aria-label={`Docs: ${viewer.name}`} id="page-doc-viewer">
      <header className={styles.bar}>
        <span className={styles.kind}><BookOpen size={15} aria-hidden="true" /> Docs</span>
        <b className={styles.name} title={viewer.name}>{viewer.name}</b>
        <span className={styles.note} data-role={viewer.role}>{viewer.role === 'reviewer' ? 'View only (Reviewer)' : 'Stored page, sandboxed'}</span>
        <span className={styles.spacer} />
        {/* Everyone who can view the doc, Reviewers included (approved Dec 14 2026). */}
        <button type="button" className={styles.pdf} id="page-doc-pdf" onClick={() => downloadDocPdf(frame.current, viewer.name)} title="Download this page as a PDF: opens the print dialog, choose Save as PDF">
          <FileDown size={14} aria-hidden="true" /> Download PDF
        </button>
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
      <iframe ref={frame} key={viewer.url} className={styles.frame} title={viewer.name} src={frameSrc ?? viewer.url} sandbox="allow-scripts allow-modals" allow="fullscreen" referrerPolicy="no-referrer" onLoad={() => postPageTheme(frame.current)} />
    </div>
  );
}
