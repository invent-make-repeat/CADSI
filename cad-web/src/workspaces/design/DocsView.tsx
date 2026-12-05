import { useEffect, useRef } from 'react';
import { ArrowLeft, ExternalLink, RefreshCw } from 'lucide-react';
import { Button } from '@/ui';
import { useApp } from '@/state/store';
import { closeDocsView, openDocsInBrowser, rebuildDocs, selectDocsNode, siteUrl, useDocs } from '@/state/docsTree';
import { captureCadPlace, readCadPlace } from '@/state/viewPlace';
import { DocsMark } from './DocsGroup';
import marks from './DocsView.module.css';

/** The page a docs-site URL is: `/v1/documents/<id>/docs/site/<node>.html` → `<node>`. */
const nodeOf = (path: string) => /\/docs\/site\/([^/?#]+)\.html$/.exec(path)?.[1] ?? null;

/**
 * A node's built docs page in the main area, with Back to model. The pages are static HTML the backend serves from its
 * cache (no scripts): links between them navigate inside the frame, and the tree follows the page that's showing.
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

  // Once a page has loaded: mark it as embedded (hides the page's summary column, keeps its nav), the tree follows it, and a link out of the docs is not followed.
  const loaded = () => {
    const win = frame.current?.contentWindow;
    if (!win) return;
    try {
      win.document.documentElement.classList.add('embed');
      const id = nodeOf(win.location.pathname);
      if (id) {
        selectDocsNode(id);
        const current = useDocs.getState().viewing;
        if (current && current.page !== id) useDocs.setState({ viewing: { ...current, page: id } });
      }
      const place = readCadPlace();
      if (place?.docs && place.docs.documentId === viewing.documentId && (place.docs.page ?? null) === (id ?? viewing.page)) {
        win.scrollTo(place.docs.scroll.x, place.docs.scroll.y);
      }
      const persist = () => captureCadPlace();
      win.document.addEventListener('scroll', persist, { passive: true });
      win.document.addEventListener('click', (event) => {
        const link = (event.target as Element | null)?.closest?.('a');
        if (link && new URL(link.href, win.location.href).origin !== win.location.origin) event.preventDefault();
      }, true);
      persist();
    } catch { /* A page that isn't ours can't be read; the sandbox keeps it harmless. */ }
  };

  return (
    <div className={marks.view} id="docs-view" data-page={selected ?? 'index'}>
      <div className={marks.bar}>
        <Button variant="ghost" size="sm" icon={<ArrowLeft size={14} />} onClick={closeDocsView} id="docs-back" title="Back to the 3D model (Esc)">Back to model</Button>
        <span className={marks.title}>{node && <DocsMark status={node.status} />}{node?.title ?? 'Docs'}</span>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void rebuildDocs(viewing.documentId)} title="Rebuild the docs pages from the current revision">Rebuild</Button>
        <Button variant="ghost" size="sm" icon={<ExternalLink size={13} />} onClick={() => void openDocsInBrowser(viewing.documentId, selected)} title="Open this page in your browser">Open in browser</Button>
      </div>
      {/* Same origin so the frame can be read for navigation; the sandbox allows nothing else (no scripts, forms or popups). */}
      <iframe ref={frame} key={viewing.nonce} className={marks.frame} title="Docs" sandbox="allow-same-origin" src={siteUrl(viewing)} onLoad={loaded} />
    </div>
  );
}
