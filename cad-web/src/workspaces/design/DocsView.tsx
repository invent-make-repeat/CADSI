import { useEffect, useRef } from 'react';
import { ArrowLeft, ExternalLink, FileDown, RefreshCw } from 'lucide-react';
import { downloadDocPdf } from '@/dialogs/docPrint';
import { Button } from '@/ui';
import { useApp } from '@/state/store';
import { closeDocsView, openDocsInBrowser, rebuildDocs, selectDocsNode, siteUrl, useDocs } from '@/state/docsTree';
import { captureCadPlace, noteDocsScroll, readCadPlace } from '@/state/viewPlace';
import { DocsMark } from './DocsGroup';
import marks from './DocsView.module.css';


/**
 * A node's built docs page in the main area, with Back to model. The pages are static HTML the backend serves from its
 * cache (no scripts of their own): links between them navigate inside the frame, and the tree follows the page that's showing.
 */
export default function DocsView() {
  const viewing = useDocs((state) => state.viewing);
  const selected = useDocs((state) => state.selected);
  const tree = useDocs((state) => state.tree);
  const busy = useDocs((state) => state.busy);
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const design = useApp((state) => state.workspace === 'design' && state.doc.open);
  const frame = useRef<HTMLIFrameElement>(null);
  const shown = !!viewing && viewing.documentId === documentId && design;
  // Another document or workspace leaves the view; so does Esc outside a text box.
  useEffect(() => { if (viewing && !shown) closeDocsView(); }, [viewing, shown]);
  useEffect(() => {
    if (!shown) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as HTMLElement | null)?.closest?.('input, textarea, [role="menu"], [role="dialog"]')) closeDocsView();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [shown]);
  if (!shown || !viewing) return null;
  const node = tree?.nodes?.find((item) => item.id === selected);

  // The frame is sandboxed without same-origin, so the app can't read it. The helper the Worker adds to each docs page
  // marks it as embedded, reports which page is showing and its scroll ({ source: 'cadsi-docs-place' }), and stops links
  // that leave the docs. The tree follows the page that's showing.
  useEffect(() => {
    if (!shown || !viewing) return;
    const onMessage = (event: MessageEvent) => {
      const node = frame.current;
      const data = event.data as { source?: unknown; node?: unknown; x?: unknown; y?: unknown } | null;
      if (!node || !data || data.source !== 'cadsi-docs-place' || event.source !== node.contentWindow) return;
      const id = typeof data.node === 'string' && data.node ? data.node : null;
      if (id) {
        selectDocsNode(id);
        const current = useDocs.getState().viewing;
        if (current && current.page !== id) useDocs.setState({ viewing: { ...current, page: id } });
      }
      if (typeof data.x === 'number' && typeof data.y === 'number') noteDocsScroll({ x: data.x, y: data.y });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [shown, viewing]);
  // Once a page has loaded: put back the remembered scroll position for that page.
  const loaded = () => {
    const win = frame.current?.contentWindow;
    if (!win || !viewing) return;
    const place = readCadPlace();
    const current = useDocs.getState().viewing;
    if (place?.docs && place.docs.documentId === viewing.documentId && (place.docs.page ?? null) === (current?.page ?? viewing.page)) {
      try { win.postMessage({ source: 'cadsi-docs-place', action: 'restore', x: place.docs.scroll.x, y: place.docs.scroll.y }, '*'); } catch { /* frame gone */ }
    }
    captureCadPlace();
  };

  return (
    <div className={marks.view} id="docs-view" data-page={selected ?? 'index'}>
      <div className={marks.bar}>
        <Button variant="ghost" size="sm" icon={<ArrowLeft size={14} />} onClick={closeDocsView} id="docs-back" title="Back to the 3D model (Esc)">Back to model</Button>
        <span className={marks.title}>{node && <DocsMark status={node.status} />}{node?.title ?? 'Docs'}</span>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void rebuildDocs(viewing.documentId)} title="Rebuild the docs pages from the current revision">Rebuild</Button>
        {/* Everyone who can view the docs, Reviewers included (approved Dec 14 2026). */}
        <Button variant="ghost" size="sm" icon={<FileDown size={13} />} onClick={() => downloadDocPdf(frame.current, node?.title ?? 'Docs')} id="docs-pdf" title="Download this page as a PDF: opens the print dialog, choose Save as PDF">Download PDF</Button>
        <Button variant="ghost" size="sm" icon={<ExternalLink size={13} />} onClick={() => void openDocsInBrowser(viewing.documentId, selected)} title="Open this page in your browser">Open in browser</Button>
      </div>
      {/* Sandboxed without same-origin (scripts, and the print dialog for Download PDF): the page can't reach the app. The
          Worker adds a small helper to each docs page that reports the page and scroll here (see onDocsPlace). */}
      <iframe ref={frame} key={viewing.nonce} className={marks.frame} title="Docs" sandbox="allow-scripts allow-modals" src={siteUrl(viewing)} onLoad={loaded} />
    </div>
  );
}
