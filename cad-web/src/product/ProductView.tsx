import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Box, FileDown, ChevronDown, ChevronRight, Folder as FolderIcon, Layers3, Library, Package, PanelLeftClose, X } from 'lucide-react';
import { IconButton } from '@/ui';
import { set } from '@/state/store';
import { modKey } from '@/lib/format';
import type { DocumentSummary, Folder } from '@/lib/api';
import { closeProduct, useProducts, type Product } from '@/state/products';
import { openPageDoc, usePageDocs, type PageDoc } from '@/state/pageDocs';
import { openTab } from '@/state/tabs';
import { postPageTheme, usePageTheme, withPageTheme } from '@/state/pageTheme';
import { docsFrameSrc, leaveProductToDocument, readProductPlace, rememberProductTree, restoreProductChrome, restoreProductFrame } from '@/state/viewPlace';
import { ProductEntry } from './ProductNav';
import { downloadDocPdf, productDocsFrame, registerProductDocsFrame } from '@/dialogs/docPrint';
import dock from '@/shell/Dock.module.css';
import styles from './ProductView.module.css';

/** Opens a Part or Design from the Product view: the Product view closes and the document opens in its tab. */
const openDocument = (id: string) => { leaveProductToDocument(); openTab({ id }); };

/** The Product view's toolbar (where the model's ribbon is): no CAD tools, only what a Product does.
 *  Panel snap and Trash use the same controls as a Part or Design (the standard Hide panel buttons / File → Open). */
export function ProductToolbar() {
  const viewing = useProducts((state) => state.viewing);
  if (!viewing) return null;
  const { product } = viewing;
  return (
    <div className={styles.toolbar} id="product-toolbar" role="toolbar" aria-label={`Product: ${product.name}`}>
      <span className={styles.accent} aria-hidden="true" />
      <span className={styles.badge}><Package size={14} aria-hidden="true" /> Product</span>
      <b className={styles.name} title={product.name} id="product-name">{product.name}</b>
      <span className={styles.muted}>Revision {product.revision}{product.role === 'reviewer' ? ' · View only (Reviewer)' : ''}</span>
      {product.designs.map((design) => (
        <button key={design.id} type="button" className={styles.btn} data-tone="link" data-design-id={design.id} title={`Open ${design.name}`} onClick={() => openDocument(design.id)}>
          {design.kind === 'part' ? <Box size={14} aria-hidden="true" /> : <Layers3 size={14} aria-hidden="true" />} Open {design.kind === 'part' ? 'part' : 'design'}: {design.name}
        </button>
      ))}
      <span className={styles.spacer} />
      {/* Product docs: everyone who can view them, Reviewers included (approved Dec 14 2026). */}
      {viewing.docs && (
        <button type="button" className={styles.btn} data-tone="link" id="product-docs-pdf" onClick={() => downloadDocPdf(productDocsFrame(), viewing.docs?.name ?? product.name)} title="Download this docs page as a PDF: opens the print dialog, choose Save as PDF">
          <FileDown size={14} aria-hidden="true" /> Download PDF
        </button>
      )}
      <span className={styles.spacer} />
      <button type="button" className={styles.btn} onClick={closeProduct} title="Close the Product view" id="product-close"><X size={14} aria-hidden="true" /> Close</button>
    </div>
  );
}

/** Docs in the center of the Product view (the same center area a Part or Design uses for the model). */
export function ProductDocs() {
  const viewing = useProducts((state) => state.viewing);
  const frame = useRef<HTMLIFrameElement>(null);
  const place = viewing ? readProductPlace(viewing.product) : null;
  const baseSrc = viewing ? docsFrameSrc(viewing, place) : null;
  // The theme goes in the address only when the frame opens; later switches are posted, so the frame keeps its page.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const src = useMemo(() => withPageTheme(baseSrc), [baseSrc]);
  usePageTheme(frame);
  useEffect(() => registerProductDocsFrame(frame), []);
  // Restore the remembered page only for the frame's first load (opening or reopening the docs). Later loads are the
  // page's own navigation (its menus and links), which must never be sent back to the remembered page.
  const loads = useRef(0);
  const restored = useRef(false);
  const restoreFirstLoad = (node: HTMLIFrameElement | null) => {
    if (restored.current || loads.current !== 1) return;
    restored.current = true;
    const latest = viewing ? readProductPlace(viewing.product) : null;
    restoreProductFrame(node, latest ?? place);
  };
  useEffect(() => { loads.current = 0; restored.current = false; }, [viewing?.docs?.id]);
  useEffect(() => {
    const node = frame.current;
    if (!node || !place || loads.current !== 1 || restored.current) return;
    const timer = window.setTimeout(() => restoreFirstLoad(node), 50);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, place?.path, place?.hash, place?.scroll.x, place?.scroll.y]);
  if (!viewing) return null;
  const { product, docs } = viewing;
  return (
    <div className={styles.docsPane} id="product-docs-pane">
      {docs && src
        ? <iframe ref={frame} key={docs.id} id="product-docs" className={styles.frame} title={`${product.name} docs`} src={src} sandbox="allow-scripts allow-modals" allow="fullscreen" referrerPolicy="no-referrer" onLoad={() => { loads.current += 1; restoreFirstLoad(frame.current); postPageTheme(frame.current); }} />
        : <div className={styles.empty}><BookOpen size={14} aria-hidden="true" /> This Product has no docs yet.</div>}
    </div>
  );
}

/** Left panel in the Product view: the same chrome as a Part or Design (tab bar, Hide panel, Product entry), listing the library. */
export function ProductLeftPanel() {
  const viewing = useProducts((state) => state.viewing);
  useEffect(() => { if (viewing) restoreProductChrome(viewing.product); }, [viewing?.product.id]);
  if (!viewing) return null;
  const { product } = viewing;
  return (
    <div className={dock.dock} id="product-left" aria-label="Library">
      <div className={dock.tabs} role="tablist" aria-label="Library">
        <button type="button" role="tab" aria-selected="true" data-tab="library" className={dock.tab} data-active={true}>
          <span className={dock.tabThumb} />
          <Library size={14} strokeWidth={1.7} />
          <span>Library</span>
        </button>
        <span className={dock.close}>
          <IconButton small label="Hide panel" shortcut={`${modKey}+B`} onClick={() => set({ browserOpen: false })}><PanelLeftClose /></IconButton>
        </span>
      </div>
      <ProductEntry product={product} current />
      <div className={dock.body}>
        <div className={styles.treeWrap} id="product-library-scroll" onScroll={(event) => rememberProductTree({ treeScroll: { x: event.currentTarget.scrollLeft, y: event.currentTarget.scrollTop } }, product)}>
          <LibraryTree product={product} />
        </div>
      </div>
    </div>
  );
}

/** Every folder and file in the Product's library (its folder and everything under it): opening one goes to its view. */
function LibraryTree({ product }: { product: Product }) {
  const folders = useProducts((state) => state.folders);
  const documents = useProducts((state) => state.documents);
  const pages = usePageDocs((state) => state.list);
  const saved = readProductPlace(product);
  const [open, setOpen] = useState<Record<string, boolean>>(() => saved?.foldersOpen ?? {});
  const [selected, setSelected] = useState(saved?.treeSelected ?? null);
  const setFolderOpen = (id: string, value: boolean) => {
    setOpen((prev) => {
      const next = { ...prev, [id]: value };
      rememberProductTree({ foldersOpen: next }, product);
      return next;
    });
  };
  const select = (treeSelected: { kind: 'folder' | 'doc' | 'page'; id: string }) => {
    setSelected(treeSelected);
    rememberProductTree({ treeSelected }, product);
  };
  const root = folders.find((folder) => folder.id === product.folder_id);
  // Shared with this person through a project share: they can't see the library folder, so list the Product's own
  // models and docs here, with the role they were given.
  if (!root && product.role !== 'owner') return <SharedWithMe product={product} pages={pages ?? []} />;
  if (!root) return <div className={styles.empty}>Reading the library…</div>;
  return (
    <div role="tree" aria-label="Library" id="product-library-tree">
      <FolderNode folder={root} folders={folders} documents={documents} pages={pages ?? []} depth={0} openMap={open} setFolderOpen={setFolderOpen} selected={selected} onSelect={select} />
    </div>
  );
}

function FolderNode({ folder, folders, documents, pages, depth, openMap, setFolderOpen, selected, onSelect }: {
  folder: Folder; folders: Folder[]; documents: DocumentSummary[]; pages: PageDoc[]; depth: number;
  openMap: Record<string, boolean>; setFolderOpen: (id: string, value: boolean) => void;
  selected: { kind: 'folder' | 'doc' | 'page'; id: string } | null;
  onSelect: (item: { kind: 'folder' | 'doc' | 'page'; id: string }) => void;
}) {
  const open = openMap[folder.id] ?? true;
  const children = useMemo(() => folders.filter((f) => f.parent_id === folder.id).sort((a, b) => a.name.localeCompare(b.name)), [folders, folder.id]);
  const docs = useMemo(() => documents.filter((d) => d.folder_id === folder.id).sort((a, b) => a.name.localeCompare(b.name)), [documents, folder.id]);
  const here = pages.filter((p) => p.state === 'present' && p.folder?.id === folder.id);
  const pad = { paddingLeft: 8 + depth * 14 };
  return (
    <div role="group">
      <button type="button" role="treeitem" aria-expanded={open} aria-selected={selected?.kind === 'folder' && selected.id === folder.id} data-selected={selected?.kind === 'folder' && selected.id === folder.id || undefined} className={styles.row} style={pad} data-folder-id={folder.id} onClick={() => { onSelect({ kind: 'folder', id: folder.id }); setFolderOpen(folder.id, !open); }}>
        {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}<FolderIcon size={14} aria-hidden="true" /> {folder.name}{folder.library && <span className={styles.kind}>Library</span>}
      </button>
      {open && <>
        {children.map((child) => <FolderNode key={child.id} folder={child} folders={folders} documents={documents} pages={pages} depth={depth + 1} openMap={openMap} setFolderOpen={setFolderOpen} selected={selected} onSelect={onSelect} />)}
        {docs.map((doc) => (
          <button key={doc.id} type="button" role="treeitem" aria-selected={selected?.kind === 'doc' && selected.id === doc.id} data-selected={selected?.kind === 'doc' && selected.id === doc.id || undefined} className={styles.row} style={{ paddingLeft: 22 + (depth + 1) * 14 }} data-doc-id={doc.id} title={`Open ${doc.name}`} onClick={() => { onSelect({ kind: 'doc', id: doc.id }); openDocument(doc.id); }}>
            {doc.kind === 'design' ? <Layers3 size={14} aria-hidden="true" /> : <Box size={14} aria-hidden="true" />} {doc.name}<span className={styles.kind}>{doc.kind === 'design' ? 'Design' : doc.kind === 'part' ? 'Part' : doc.kind}</span>
          </button>
        ))}
        {here.map((page) => (
          <button key={page.id} type="button" role="treeitem" aria-selected={selected?.kind === 'page' && selected.id === page.id} data-selected={selected?.kind === 'page' && selected.id === page.id || undefined} className={styles.row} style={{ paddingLeft: 22 + (depth + 1) * 14 }} data-page-id={page.id} title={`Open ${page.name} (stored pages)`} onClick={() => { onSelect({ kind: 'page', id: page.id }); void openPageDoc(page); }}>
            <BookOpen size={14} aria-hidden="true" color="#0072b2" /> {here.length === 1 ? 'Docs' : page.name}<span className={styles.kind}>Docs</span>
          </button>
        ))}
      </>}
    </div>
  );
}

/** Library panel for a Product shared with this person (project share): its models and docs, with their role. */
function SharedWithMe({ product, pages }: { product: Product; pages: PageDoc[] }) {
  const roleWord = product.role === 'editor' ? 'Editor: you can open and change these' : 'Reviewer: you can open and view these';
  const docs = product.docs.filter((d) => d.state === 'present');
  return (
    <div role="tree" aria-label="Shared with me" id="product-shared-with-me">
      <div className={styles.row} style={{ paddingLeft: 8, fontWeight: 600 }}><Package size={14} aria-hidden="true" color="#0072b2" /> Shared with me</div>
      <div className={styles.empty} style={{ paddingLeft: 22 }}>{roleWord}</div>
      <div role="treeitem" aria-selected={false} className={styles.row} style={{ paddingLeft: 22 }}><Package size={14} aria-hidden="true" /> {product.name}<span className={styles.kind}>Product · {product.role === 'editor' ? 'Editor' : 'Reviewer'}</span></div>
      {product.designs.map((design) => (
        <button key={design.id} type="button" role="treeitem" aria-selected={false} className={styles.row} style={{ paddingLeft: 36 }} data-doc-id={design.id} title={`Open ${design.name}`} onClick={() => openDocument(design.id)}>
          {design.kind === 'part' ? <Box size={14} aria-hidden="true" /> : <Layers3 size={14} aria-hidden="true" />} {design.name}<span className={styles.kind}>{design.kind === 'part' ? 'Part' : 'Design'}</span>
        </button>
      ))}
      {docs.map((d) => {
        const page = pages.find((p) => p.id === d.id);
        return (
          <button key={d.id} type="button" role="treeitem" aria-selected={false} className={styles.row} style={{ paddingLeft: 36 }} data-page-id={d.id} title={`Open ${d.name ?? 'Docs'} (stored pages)`} disabled={!page} onClick={() => { if (page) void openPageDoc(page); }}>
            <BookOpen size={14} aria-hidden="true" color="#0072b2" /> {docs.length === 1 ? 'Docs' : d.name ?? 'Docs'}<span className={styles.kind}>Docs</span>
          </button>
        );
      })}
    </div>
  );
}
