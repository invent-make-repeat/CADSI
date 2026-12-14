import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, MoreHorizontal, Package, ScrollText, Share2, Trash2 } from 'lucide-react';
import ProjectShareDialog from './ProjectShareDialog';
import LibraryAuditDialog from '@/dialogs/LibraryAuditDialog';
import { ContextContent, ContextItem, ContextRoot, ContextSeparator, ContextTrigger, IconButton, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/ui';
import { isHostedWorkspace } from '@/hosted';
import { api } from '@/lib/api';
import { useApp } from '@/state/store';
import { usePageDocs } from '@/state/pageDocs';
import { createProduct, freeLibraries, libraryOf, openProduct, productForFolder, refreshProductData, refreshProducts, setProductTrashed, useProducts, type Product } from '@/state/products';
import styles from './ProductView.module.css';

/** The Product row at the top of the left panel, in a Part, a Design, and the Product view; its owner gets Share (the whole project). */
export function ProductEntry({ product, current = false }: { product: Product; current?: boolean }) {
  const [sharing, setSharing] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [isConfOwner, setIsConfOwner] = useState(false);
  // The library audit trail is for the library's Confidential Owner only; the server decides and enforces it.
  useEffect(() => {
    if (!isHostedWorkspace() || product.state !== 'present') return;
    let live = true;
    api<{ is_confidential_owner: boolean }>(`/studio/library-audit/${encodeURIComponent(product.folder_id)}?check=1`)
      .then((body) => { if (live) setIsConfOwner(body.is_confidential_owner === true); })
      .catch(() => { if (live) setIsConfOwner(false); });
    return () => { live = false; };
  }, [product.folder_id, product.state]);
  const canShare = isHostedWorkspace() && product.role === 'owner' && product.state === 'present';
  return (
    <div className={styles.navRow}>
    <button
      type="button"
      className={styles.nav}
      id={current ? 'product-view-entry' : 'product-nav-entry'}
      data-product-id={product.id}
      aria-current={current || undefined}
      title={current ? `${product.name} (this Product)` : `Open the Product ${product.name}`}
      onClick={current ? undefined : () => { void openProduct(product); }}
    >
      <Package size={14} aria-hidden="true" color="#6a3d9a" /><b>{product.name}</b><span className={styles.navTag}>Product</span>
    </button>
    {canShare && (
      <IconButton small label="Share the project" description="Share this Product and every document it links" id="product-share" data-product-id={product.id} onClick={() => setSharing(true)}><Share2 /></IconButton>
    )}
    {isConfOwner && (
      <IconButton small label="Audit trail" description="The library's audit trail (Confidential Owner only)" id="product-audit" data-product-id={product.id} onClick={() => setAuditOpen(true)}><ScrollText /></IconButton>
    )}
    {sharing && <ProjectShareDialog product={product} onClose={() => setSharing(false)} />}
    {auditOpen && <LibraryAuditDialog folderId={product.folder_id} libraryName={product.name} onClose={() => setAuditOpen(false)} />}
    </div>
  );
}

/**
 * At the top of every left-panel list in a Part or Design: the Product of the library the document is in (anywhere
 * inside it, subfolders too), as a way back to it. Nothing at all when its library has no Product.
 */
export function ProductNavEntry() {
  const docId = useApp((state) => state.doc.saved?.id ?? null);
  const savedFolder = useApp((state) => state.doc.saved?.folder_id);
  const list = useProducts((state) => state.list);
  const folders = useProducts((state) => state.folders);
  const documents = useProducts((state) => state.documents);
  useEffect(() => { if (isHostedWorkspace() && docId) void refreshProductData(); }, [docId]);
  const folderId = savedFolder !== undefined ? savedFolder : documents.find((doc) => doc.id === docId)?.folder_id;
  let product = docId ? productForFolder(list, folders, folderId) : null;
  // A model shared through a project share arrives with no folder this person can see: find its Product by membership.
  if (!product && docId) product = (list ?? []).find((p) => p.state === 'present' && p.role !== 'owner' && p.designs.some((d) => d.id === docId)) ?? null;
  if (!product) return null;
  return <ProductEntry product={product} />;
}

/** File → Open: the Product in the folder being shown (all of them under "All documents"). */
export function ProductsHere({ here, query, onOpen }: { here: string | null; query: string; onOpen: () => void }) {
  const list = useProducts((state) => state.list);
  useEffect(() => { if (isHostedWorkspace()) void refreshProducts(); }, []);
  const q = query.trim().toLowerCase();
  const shown = (list ?? []).filter((p) => p.state === 'present' && (here === null || p.folder_id === here) && (!q || p.name.toLowerCase().includes(q)));
  if (!shown.length) return null;
  return (
    <div className={styles.here} id="products-here" aria-label="Product in this folder">
      <span className={styles.hereLabel}><Package size={13} aria-hidden="true" /> Product</span>
      {shown.map((p) => (
        <ContextRoot key={p.id}>
          <span className={styles.hereWrap} data-product-id={p.id}>
            <ContextTrigger asChild>
              <button type="button" className={styles.hereItem} data-product-id={p.id} title={`Open the Product ${p.name}`} onClick={() => { onOpen(); void openProduct(p); }}>
                <Package size={13} aria-hidden="true" /> {p.name}
              </button>
            </ContextTrigger>
            {p.role === 'owner' && (
              <Menu>
                <MenuTrigger asChild>
                  <IconButton small label={`Actions for ${p.name}`} id="product-here-actions" data-product-id={p.id}><MoreHorizontal /></IconButton>
                </MenuTrigger>
                <MenuContent align="start">
                  <MenuItem icon={<FolderOpen />} onSelect={() => { onOpen(); void openProduct(p); }}>Open</MenuItem>
                  <MenuSeparator />
                  <MenuItem icon={<Trash2 />} danger onSelect={() => { void setProductTrashed(p, true); }}>Delete</MenuItem>
                </MenuContent>
              </Menu>
            )}
          </span>
          <ContextContent>
            <ContextItem icon={<FolderOpen />} onSelect={() => { onOpen(); void openProduct(p); }}>Open</ContextItem>
            {p.role === 'owner' && <>
              <ContextSeparator />
              <ContextItem icon={<Trash2 />} danger onSelect={() => { void setProductTrashed(p, true); }}>Delete</ContextItem>
            </>}
          </ContextContent>
        </ContextRoot>
      ))}
    </div>
  );
}

/** File → New product: a name, the library it belongs to (one per library, its top folder), its Design and docs. */
export function NewProductDialog() {
  const creating = useProducts((state) => state.creating);
  const list = useProducts((state) => state.list);
  const folders = useProducts((state) => state.folders);
  const documents = useProducts((state) => state.documents);
  const pages = usePageDocs((state) => state.list);
  const [name, setName] = useState('');
  const [library, setLibrary] = useState('');
  const [design, setDesign] = useState('');
  const [docs, setDocs] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (creating) { void refreshProductData(); setName(''); setLibrary(''); setDesign(''); setDocs(''); } }, [creating]);
  const libraries = useMemo(() => freeLibraries(list, folders), [list, folders]);
  const lib = library || libraries[0]?.id || '';
  const inLibrary = (folderId: string | null | undefined) => !!lib && libraryOf(folders, folderId)?.id === lib;
  const designs = documents.filter((doc) => (doc.kind === 'design' || doc.kind === 'part') && inLibrary(doc.folder_id));
  const docChoices = (pages ?? []).filter((page) => page.state === 'present' && inLibrary(page.folder?.id));
  if (!creating) return null;
  const close = () => useProducts.setState({ creating: false });
  const chosenDesign = design || designs.find((doc) => doc.kind === 'design')?.id || designs[0]?.id || '';
  const chosenDocs = docs === 'none' ? '' : docs || docChoices[0]?.id || '';
  const submit = async () => {
    setBusy(true);
    const made = await createProduct({ name: name.trim(), folder_id: lib, design_ids: chosenDesign ? [chosenDesign] : [], docs_ids: chosenDocs ? [chosenDocs] : [] });
    setBusy(false);
    if (made) { close(); void openProduct(made); }
  };
  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="New product" id="new-product-dialog" onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
      <form className={styles.dialog} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <b><Package size={14} aria-hidden="true" color="#6a3d9a" /> New product</b>
        <span className="muted">A Product lives in the top folder of a library, one per library. It holds the library’s design and its docs.</span>
        {libraries.length === 0 ? <span>Every library already has a Product, or there are no libraries yet. Right-click a folder in Open and choose Use as library.</span> : <>
          <label>Name<input autoFocus value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="Product name" /></label>
          <label>Library<select value={lib} onChange={(event) => { setLibrary(event.target.value); setDesign(''); setDocs(''); }}>{libraries.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
          <label>Design<select value={chosenDesign} onChange={(event) => setDesign(event.target.value)}>
            {designs.length === 0 && <option value="">No designs in this library</option>}
            {designs.map((doc) => <option key={doc.id} value={doc.id}>{doc.name} ({doc.kind})</option>)}
          </select></label>
          <label>Docs<select value={chosenDocs || 'none'} onChange={(event) => setDocs(event.target.value)}>
            <option value="none">None</option>
            {docChoices.map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}
          </select></label>
        </>}
        <div className={styles.dialogButtons}>
          <button type="button" className={styles.btn} onClick={close}>Cancel</button>
          {libraries.length > 0 && <button type="submit" className={styles.btn} data-tone="link" disabled={busy || !name.trim() || !lib}>Create product</button>}
        </div>
      </form>
    </div>
  );
}
