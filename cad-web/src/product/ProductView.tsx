import { useMemo, useState } from 'react';
import { BookOpen, Box, ChevronDown, ChevronRight, Folder as FolderIcon, Layers3, Library, Package, PanelLeftClose, X } from 'lucide-react';
import { IconButton } from '@/ui';
import { set } from '@/state/store';
import { modKey } from '@/lib/format';
import type { DocumentSummary, Folder } from '@/lib/api';
import { closeProduct, useProducts, type Product } from '@/state/products';
import { openPageDoc, usePageDocs, type PageDoc } from '@/state/pageDocs';
import { openTab } from '@/state/tabs';
import { ProductEntry } from './ProductNav';
import dock from '@/shell/Dock.module.css';
import styles from './ProductView.module.css';

/** Opens a Part or Design from the Product view: the Product view closes and the document opens in its tab. */
const openDocument = (id: string) => { closeProduct(); openTab({ id }); };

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
      <button type="button" className={styles.btn} onClick={closeProduct} title="Close the Product view" id="product-close"><X size={14} aria-hidden="true" /> Close</button>
    </div>
  );
}

/** Docs in the center of the Product view (the same center area a Part or Design uses for the model). */
export function ProductDocs() {
  const viewing = useProducts((state) => state.viewing);
  if (!viewing) return null;
  const { product, docs } = viewing;
  return (
    <div className={styles.docsPane} id="product-docs-pane">
      {docs
        ? <iframe key={docs.url} id="product-docs" className={styles.frame} title={`${product.name} docs`} src={docs.url} sandbox="allow-scripts" referrerPolicy="no-referrer" />
        : <div className={styles.empty}><BookOpen size={14} aria-hidden="true" /> This Product has no docs yet.</div>}
    </div>
  );
}

/** Left panel in the Product view: the same chrome as a Part or Design (tab bar, Hide panel, Product entry), listing the library. */
export function ProductLeftPanel() {
  const viewing = useProducts((state) => state.viewing);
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
        <div className={styles.treeWrap}><LibraryTree product={product} /></div>
      </div>
    </div>
  );
}

/** Every folder and file in the Product's library (its folder and everything under it): opening one goes to its view. */
function LibraryTree({ product }: { product: Product }) {
  const folders = useProducts((state) => state.folders);
  const documents = useProducts((state) => state.documents);
  const pages = usePageDocs((state) => state.list);
  const root = folders.find((folder) => folder.id === product.folder_id);
  if (!root) return <div className={styles.empty}>Reading the library…</div>;
  return (
    <div role="tree" aria-label="Library" id="product-library-tree">
      <FolderNode folder={root} folders={folders} documents={documents} pages={pages ?? []} depth={0} />
    </div>
  );
}

function FolderNode({ folder, folders, documents, pages, depth }: { folder: Folder; folders: Folder[]; documents: DocumentSummary[]; pages: PageDoc[]; depth: number }) {
  const [open, setOpen] = useState(true); // everything listed, for getting to any item quickly
  const children = useMemo(() => folders.filter((f) => f.parent_id === folder.id).sort((a, b) => a.name.localeCompare(b.name)), [folders, folder.id]);
  const docs = useMemo(() => documents.filter((d) => d.folder_id === folder.id).sort((a, b) => a.name.localeCompare(b.name)), [documents, folder.id]);
  const here = pages.filter((p) => p.state === 'present' && p.folder?.id === folder.id);
  const pad = { paddingLeft: 8 + depth * 14 };
  return (
    <div role="group">
      <button type="button" role="treeitem" aria-expanded={open} className={styles.row} style={pad} data-folder-id={folder.id} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}<FolderIcon size={14} aria-hidden="true" /> {folder.name}{folder.library && <span className={styles.kind}>Library</span>}
      </button>
      {open && <>
        {children.map((child) => <FolderNode key={child.id} folder={child} folders={folders} documents={documents} pages={pages} depth={depth + 1} />)}
        {docs.map((doc) => (
          <button key={doc.id} type="button" role="treeitem" className={styles.row} style={{ paddingLeft: 22 + (depth + 1) * 14 }} data-doc-id={doc.id} title={`Open ${doc.name}`} onClick={() => openDocument(doc.id)}>
            {doc.kind === 'design' ? <Layers3 size={14} aria-hidden="true" /> : <Box size={14} aria-hidden="true" />} {doc.name}<span className={styles.kind}>{doc.kind === 'design' ? 'Design' : doc.kind === 'part' ? 'Part' : doc.kind}</span>
          </button>
        ))}
        {here.map((page) => (
          <button key={page.id} type="button" role="treeitem" className={styles.row} style={{ paddingLeft: 22 + (depth + 1) * 14 }} data-page-id={page.id} title={`Open ${page.name} (stored pages)`} onClick={() => { void openPageDoc(page); }}>
            <BookOpen size={14} aria-hidden="true" color="#0072b2" /> {here.length === 1 ? 'Docs' : page.name}<span className={styles.kind}>Docs</span>
          </button>
        ))}
      </>}
    </div>
  );
}
