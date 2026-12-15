/**
 * Place in Product docs and in the rest of the app (a part, a design, or other docs): the open document or page,
 * the tree selection, and scroll. Switching to Product docs and back keeps each area as it was. Kept for this tab
 * only (sessionStorage), one entry per library.
 */
import { accountKey } from './accountStorage';
import { get, set, useApp, type Pick as SelectionPick } from './store';
import { libraryOf, openProduct, useProducts, type Product } from './products';
import { openPageDoc, usePageDocs, type PageDoc } from './pageDocs';
import { selectDocsNode, useDocs } from './docsTree';
import { PAGE_PLACE_SOURCE, parsePagePlaceMessage, safeHash, safePagePath, type ScrollPos } from './viewPlaceCore';

export { PAGE_PLACE_SOURCE, docsFrameSrc, pathAfterPrefix, safeHash, safePagePath } from './viewPlaceCore';
export type { ScrollPos } from './viewPlaceCore';

const STORAGE_KEY = 'steve-view-place';

export type TreeSelected = { kind: 'folder' | 'doc' | 'page'; id: string };

export interface CadPlace {
  documentId: string | null;
  tabKey: string | null;
  leftTab: string;
  selection: SelectionPick[];
  treeScroll: ScrollPos;
  docs: { documentId: string; page: string | null; scroll: ScrollPos } | null;
}

export interface ProductPlace {
  productId: string;
  docsId: string | null;
  path: string;
  hash: string;
  scroll: ScrollPos;
  treeScroll: ScrollPos;
  treeSelected: TreeSelected | null;
  foldersOpen: Record<string, boolean>;
  pageDocId: string | null;
}

export interface LibraryPlace { cad: CadPlace | null; product: ProductPlace | null; area: 'cad' | 'product' }
export interface PlaceState { v: 1; last?: string; libraries: Record<string, LibraryPlace> }

const emptyScroll = (): ScrollPos => ({ x: 0, y: 0 });
const sameScroll = (a: ScrollPos, b: ScrollPos) => a.x === b.x && a.y === b.y;

type Stored = PlaceState;
const blank = (): Stored => ({ v: 1, last: undefined, libraries: {} });

function read(): Stored {
  try {
    const raw = sessionStorage.getItem(accountKey(STORAGE_KEY));
    if (!raw) return blank();
    const parsed = JSON.parse(raw) as Stored;
    if (parsed?.v !== 1 || typeof parsed.libraries !== 'object' || !parsed.libraries) return blank();
    return parsed;
  } catch { return blank(); }
}

function write(state: Stored) {
  try { sessionStorage.setItem(accountKey(STORAGE_KEY), JSON.stringify(state)); } catch { /* Optional. */ }
}

export function libraryKey(folderId?: string | null): string {
  const folders = useProducts.getState().folders;
  const library = libraryOf(folders, folderId);
  return library?.id ?? (folderId ? `folder:${folderId}` : '_');
}

export function currentLibraryKey(): string {
  const viewing = useProducts.getState().viewing;
  if (viewing) return viewing.product.folder_id;
  const folderId = get().doc.saved?.folder_id
    ?? useProducts.getState().documents.find((doc) => doc.id === get().doc.saved?.id)?.folder_id
    ?? null;
  return libraryKey(folderId);
}

export function readLibrary(key = currentLibraryKey()): LibraryPlace {
  return read().libraries[key] ?? { cad: null, product: null, area: 'cad' };
}

export function patchLibrary(patch: Partial<LibraryPlace>, key = currentLibraryKey()) {
  const state = read();
  const prev = state.libraries[key] ?? { cad: null, product: null, area: 'cad' as const };
  state.libraries[key] = { ...prev, ...patch };
  state.last = key;
  write(state);
}

export function lastLibraryKey(): string { return read().last ?? currentLibraryKey(); }

export function readCadPlace(key?: string): CadPlace | null { return readLibrary(key).cad; }
export function readProductPlace(product?: Pick<Product, 'id' | 'folder_id'>): ProductPlace | null {
  const place = readLibrary(product?.folder_id ?? currentLibraryKey()).product;
  if (!place) return null;
  if (product && place.productId !== product.id) return null;
  return place;
}

let lastFramePlace: { docsId: string | null; path: string; hash: string; scroll: ScrollPos } | null = null;

export function lastReportedFramePlace() { return lastFramePlace; }

export function noteFramePlace(docsId: string | null, path: string, hash: string, scroll: ScrollPos) {
  const clean = { docsId, path: safePagePath(path), hash: safeHash(hash), scroll: { x: Number(scroll.x) || 0, y: Number(scroll.y) || 0 } };
  lastFramePlace = clean;
  const key = currentLibraryKey();
  const prev = readLibrary(key).product;
  if (!prev) return;
  patchLibrary({
    product: { ...prev, docsId: clean.docsId ?? prev.docsId, path: clean.path, hash: clean.hash, scroll: clean.scroll },
    area: 'product',
  }, key);
}

export function onPagePlaceMessage(event: MessageEvent): boolean {
  const parsed = parsePagePlaceMessage(event.data);
  if (!parsed) return false;
  const docsId = useProducts.getState().viewing?.docs?.id ?? usePageDocs.getState().viewer?.id ?? null;
  noteFramePlace(docsId, parsed.path, parsed.hash, parsed.scroll);
  return true;
}

export function restoreFramePlace(frame: HTMLIFrameElement | null, place: { path: string; hash: string; scroll: ScrollPos } | null) {
  if (!frame?.contentWindow || !place) return;
  const payload = { source: PAGE_PLACE_SOURCE, action: 'restore', path: safePagePath(place.path), hash: safeHash(place.hash), x: place.scroll.x, y: place.scroll.y };
  try { frame.contentWindow.postMessage(payload, '*'); } catch { /* sandboxed frame may not be ready yet */ }
}

function treeScrollOf(id: string, fallback?: ScrollPos | null): ScrollPos {
  const node = document.getElementById(id);
  return node ? { x: node.scrollLeft, y: node.scrollTop } : (fallback ?? emptyScroll());
}

function applyScroll(id: string, pos: ScrollPos | null | undefined) {
  if (!pos) return;
  const node = document.getElementById(id);
  if (!node) return;
  node.scrollLeft = pos.x;
  node.scrollTop = pos.y;
}

/** Last scroll position a design docs page reported (the docs frame is sandboxed without same-origin, so it can't be read). */
let lastDocsScroll: ScrollPos | null = null;
export function noteDocsScroll(pos: ScrollPos) { lastDocsScroll = { x: Number(pos.x) || 0, y: Number(pos.y) || 0 }; }

function docsScrollOf(fallback?: ScrollPos | null): ScrollPos {
  if (lastDocsScroll) return lastDocsScroll;
  try {
    const frame = document.querySelector<HTMLIFrameElement>('#docs-view iframe');
    const win = frame?.contentWindow;
    return win ? { x: win.scrollX, y: win.scrollY } : (fallback ?? emptyScroll());
  } catch { return fallback ?? emptyScroll(); }
}

function applyDocsScroll(pos: ScrollPos | null | undefined) {
  if (!pos) return;
  try {
    const frame = document.querySelector<HTMLIFrameElement>('#docs-view iframe');
    frame?.contentWindow?.postMessage({ source: 'cadsi-docs-place', action: 'restore', x: pos.x, y: pos.y }, '*');
  } catch { /* not ready */ }
}

export function captureCadPlace(key = currentLibraryKey()) {
  const state = get();
  const documentId = state.doc.saved?.id ?? null;
  const docs = useDocs.getState();
  const viewing = docs.viewing && docs.viewing.documentId === documentId ? docs.viewing : null;
  const prev = readCadPlace(key);
  patchLibrary({
    cad: {
      documentId,
      tabKey: state.activeTab,
      leftTab: state.leftTab,
      selection: state.selection,
      treeScroll: treeScrollOf('model-tree', prev?.treeScroll),
      docs: viewing ? { documentId: viewing.documentId, page: docs.selected ?? viewing.page, scroll: docsScrollOf(prev?.docs?.scroll) } : prev?.docs ?? null,
    },
    area: 'cad',
  }, key);
}

export function restoreCadPlace(key = currentLibraryKey()) {
  const place = readCadPlace(key);
  if (!place) return;
  const state = get();
  if (place.documentId && state.doc.saved?.id && place.documentId !== state.doc.saved.id) return;
  if (place.leftTab && place.leftTab !== state.leftTab) set({ leftTab: place.leftTab as typeof state.leftTab });
  if (place.selection?.length) set({ selection: place.selection });
  const apply = () => {
    applyScroll('model-tree', place.treeScroll);
    if (place.docs && place.docs.documentId === (get().doc.saved?.id ?? null)) {
      const docs = useDocs.getState();
      if (place.docs.page && docs.selected !== place.docs.page) selectDocsNode(place.docs.page);
      if (place.docs.page && docs.viewing && docs.viewing.page !== place.docs.page) {
        useDocs.setState({ viewing: { ...docs.viewing, page: place.docs.page } });
      }
      applyDocsScroll(place.docs.scroll);
    }
  };
  apply();
  requestAnimationFrame(() => requestAnimationFrame(apply));
}

export function captureProductPlace(viewing = useProducts.getState().viewing) {
  if (!viewing) return;
  const reported = lastFramePlace;
  const prev = readProductPlace(viewing.product);
  const viewer = usePageDocs.getState().viewer;
  patchLibrary({
    product: {
      productId: viewing.product.id,
      docsId: reported?.docsId ?? viewing.docs?.id ?? prev?.docsId ?? null,
      path: reported?.path ?? prev?.path ?? '',
      hash: reported?.hash ?? prev?.hash ?? '',
      scroll: reported?.scroll ?? prev?.scroll ?? emptyScroll(),
      treeScroll: treeScrollOf('product-library-scroll', prev?.treeScroll),
      treeSelected: prev?.treeSelected ?? null,
      foldersOpen: prev?.foldersOpen ?? {},
      pageDocId: viewer?.id ?? prev?.pageDocId ?? null,
    },
    area: 'product',
  }, viewing.product.folder_id);
}

export function rememberProductTree(patch: Partial<Pick<ProductPlace, 'treeSelected' | 'foldersOpen' | 'treeScroll'>>, product?: Pick<Product, 'id' | 'folder_id'>) {
  const viewing = useProducts.getState().viewing;
  const target = product ?? viewing?.product;
  if (!target) return;
  const prev = readProductPlace(target) ?? {
    productId: target.id, docsId: viewing?.docs?.id ?? null, path: '', hash: '', scroll: emptyScroll(),
    treeScroll: emptyScroll(), treeSelected: null, foldersOpen: {}, pageDocId: null,
  };
  patchLibrary({ product: { ...prev, ...patch, productId: target.id }, area: 'product' }, target.folder_id);
}

export function restoreProductChrome(product: Pick<Product, 'id' | 'folder_id'>) {
  const place = readProductPlace(product);
  if (!place) return;
  const apply = () => applyScroll('product-library-scroll', place.treeScroll);
  apply();
  requestAnimationFrame(() => requestAnimationFrame(apply));
}

/** After a stored page frame loads: ask it to resume its path and scroll (the frame itself applies it). */
export function restoreProductFrame(frame: HTMLIFrameElement | null, place: ProductPlace | null) {
  if (!place || (!place.path && !place.hash && sameScroll(place.scroll, emptyScroll()))) return;
  restoreFramePlace(frame, place);
}

let skipCadRestore = false;
let resuming = false;
let installed = false;
let resumed = false;

/** Close Product docs and open a Part or Design: the new document is the place, not the one left behind. */
export function leaveProductToDocument() {
  skipCadRestore = true;
  captureProductPlace();
  useProducts.setState({ viewing: null });
}

async function resumePageDoc(id: string) {
  const list = usePageDocs.getState().list ?? [];
  const doc = list.find((item) => item.id === id && item.state === 'present') as PageDoc | undefined;
  if (doc) await openPageDoc(doc);
}

async function resumeSession() {
  if (resumed) return;
  resumed = true;
  const key = lastLibraryKey();
  const place = readLibrary(key);
  if (place.area === 'product' && place.product) {
    const product = (useProducts.getState().list ?? []).find((item) => item.id === place.product!.productId && item.state === 'present');
    if (product) {
      resuming = true;
      try {
        await openProduct(product);
        if (place.product.pageDocId) void resumePageDoc(place.product.pageDocId);
      } finally { resuming = false; }
      return;
    }
  }
  restoreCadPlace(key);
  const cad = place.cad;
  if (cad?.docs && cad.docs.documentId === (get().doc.saved?.id ?? null)) {
    const docs = useDocs.getState();
    if (docs.tree?.present) {
      selectDocsNode(cad.docs.page);
      useDocs.setState({ viewing: { documentId: cad.docs.documentId, page: cad.docs.page, nonce: (docs.viewing?.nonce ?? 0) + 1 } });
      requestAnimationFrame(() => requestAnimationFrame(() => applyDocsScroll(cad.docs!.scroll)));
    }
  }
}

export function installViewPlace() {
  if (installed) return;
  installed = true;
  lastFramePlace = null;
  useProducts.subscribe((state, prev) => {
    if (state.viewing && !prev.viewing) {
      if (!resuming) captureCadPlace();
      patchLibrary({ area: 'product' }, state.viewing.product.folder_id);
    } else if (!state.viewing && prev.viewing) {
      captureProductPlace(prev.viewing);
      if (skipCadRestore) skipCadRestore = false;
      else {
        patchLibrary({ area: 'cad' }, prev.viewing.product.folder_id);
        restoreCadPlace(prev.viewing.product.folder_id);
      }
    }
  });
  window.addEventListener('message', onPagePlaceMessage);
  const persist = () => {
    if (useProducts.getState().viewing) captureProductPlace();
    else captureCadPlace();
  };
  window.addEventListener('pagehide', persist);
  useApp.subscribe((state, prev) => {
    if (!useProducts.getState().viewing && (state.doc.saved?.id !== prev.doc.saved?.id || state.selection !== prev.selection || state.leftTab !== prev.leftTab)) {
      captureCadPlace();
    }
  });
  useDocs.subscribe(() => {
    if (!useProducts.getState().viewing) captureCadPlace();
  });
  // After tabs and the library list have had a chance to come back, reopen the area this tab was in.
  const tryResume = () => {
    if (useProducts.getState().list === null && !get().doc.saved?.id) return;
    void resumeSession();
  };
  const unsubList = useProducts.subscribe((state) => { if (state.list) { tryResume(); unsubList(); } });
  const unsubDoc = useApp.subscribe((state) => { if (state.doc.saved?.id) { tryResume(); unsubDoc(); } });
  setTimeout(tryResume, 2000);
}

// Test seam: reset module state between cases (the stores themselves are the caller's).
export function resetViewPlaceForTests() {
  lastFramePlace = null;
  skipCadRestore = false;
  resuming = false;
  installed = false;
  resumed = false;
  try { sessionStorage.removeItem(accountKey(STORAGE_KEY)); } catch { /* Optional. */ }
}
