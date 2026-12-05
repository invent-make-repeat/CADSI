/**
 * Products (hosted CAD SI only): the top-level object of a library. A Product is created like a Part or Design but has
 * no geometry: it holds the library's Design(s) and its docs (page docs). It lives only in the top folder of a library,
 * one per library. The Worker keeps them (/studio/products, src/products.ts); opening one never wakes the CAD server.
 * The Product view (ProductView.tsx) shows its docs in the center, the library's folders and files on the left, and a
 * right panel kept for Product tools (empty for now). Side panels share the Part/Design open state and width
 * (browserOpen, dockOpen, browserWidth, dockWidth). Where the routes don't exist (the desktop app) this stays off.
 */
import { create } from 'zustand';
import { Api, type DocumentSummary, type Folder } from '@/lib/api';
import { toast } from '@/state/store';
import { isHostedWorkspace } from '@/hosted';
import { refreshPageDocs } from '@/state/pageDocs';

export interface Product {
  id: string; kind: 'product'; name: string; revision: number; state: 'present' | 'in_trash'; folder_id: string;
  designs: { id: string; name: string; kind: string }[];
  docs: { id: string; name: string | null; state: string }[];
  role: 'owner' | 'editor' | 'reviewer';
}
export interface ProductViewing { product: Product; docs: { id: string; name: string; url: string; root?: string } | null }

interface ProductsState {
  list: Product[] | null;
  folders: Folder[];
  documents: DocumentSummary[];
  viewing: ProductViewing | null;
  creating: boolean;
}
export const useProducts = create<ProductsState>(() => ({ list: null, folders: [], documents: [], viewing: null, creating: false }));

const BASE = '/studio/products';
const post = (path: string, body: unknown = {}) => fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
const message = async (response: Response) => { try { return ((await response.json()) as { detail?: { message?: string } }).detail?.message ?? `The server answered ${response.status}.`; } catch { return `The server answered ${response.status}.`; } };

/** The Products this person may open (Worker only: never wakes the CAD server). */
export async function refreshProducts(): Promise<Product[] | null> {
  if (!isHostedWorkspace()) return null;
  try {
    const response = await fetch(BASE, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    const body = response.ok && (response.headers.get('content-type') ?? '').includes('application/json') ? await response.json() as { products?: Product[] } : null;
    useProducts.setState({ list: Array.isArray(body?.products) ? body.products : null });
  } catch { /* the last list stays */ }
  return useProducts.getState().list;
}

/** The folders and documents the left panels list (the app's own lists from the CAD server, already awake). */
export async function refreshLibraryTree(): Promise<void> {
  if (!isHostedWorkspace()) return;
  try {
    const [{ folders }, documents] = await Promise.all([Api.folders(), readAllDocuments()]);
    useProducts.setState({ folders, documents });
  } catch { /* the last lists stay */ }
}
async function readAllDocuments(): Promise<DocumentSummary[]> {
  const out: DocumentSummary[] = [];
  for (let offset = 0; offset < 5000; offset += 100) {
    const { documents } = await Api.documents({ limit: 100, offset });
    out.push(...documents);
    if (documents.length < 100) break;
  }
  return out;
}

/** The library a folder is in: its top folder (the outermost folder marked as a library up the chain), or null. */
export function libraryOf(folders: Folder[], folderId: string | null | undefined): Folder | null {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  let found: Folder | null = null;
  for (let at = folderId ?? null, n = 0; at && n < 18; n++) {
    const folder = byId.get(at);
    if (!folder) break;
    if (folder.library) found = folder;
    at = folder.parent_id;
  }
  return found;
}

/** The Product of the library a document is in (anywhere inside it, subfolders too), or null. */
export function productForFolder(list: Product[] | null, folders: Folder[], folderId: string | null | undefined): Product | null {
  const library = libraryOf(folders, folderId);
  if (!library) return null;
  return (list ?? []).find((product) => product.state === 'present' && product.folder_id === library.id) ?? null;
}

/** Libraries that can take a new Product: a top library folder (not inside another library) without one. */
export function freeLibraries(list: Product[] | null, folders: Folder[]): Folder[] {
  return folders.filter((folder) => folder.library && libraryOf(folders, folder.id)?.id === folder.id && folder.share_role !== 'reviewer'
    && !(list ?? []).some((product) => product.state === 'present' && product.folder_id === folder.id));
}

export async function openProduct(product: Pick<Product, 'id' | 'name'>): Promise<void> {
  try {
    const response = await post(`${BASE}/${encodeURIComponent(product.id)}/open`);
    if (!response.ok) throw new Error(await message(response));
    const body = await response.json() as ProductViewing;
    if (body.docs && !body.docs.url.startsWith('/studio/page-view/')) body.docs = null;
    useProducts.setState({ viewing: body });
    void refreshLibraryTree();
  } catch (error) {
    toast('warning', 'Product', `Couldn’t open ${product.name}: ${(error as Error).message}`);
  }
}
export const closeProduct = () => useProducts.setState({ viewing: null });

export async function createProduct(body: { name: string; folder_id: string; design_ids: string[]; docs_ids: string[] }): Promise<Product | null> {
  const response = await post(BASE, body).catch(() => null);
  if (!response) { toast('warning', 'Product', 'The server didn’t answer.'); return null; }
  if (!response.ok) { toast('warning', 'Product not created', await message(response)); return null; }
  const { product } = await response.json() as { product: Product };
  await refreshProducts();
  return product;
}

/** Owner only: Trash is a state; nothing is deleted. */
export async function setProductTrashed(product: Pick<Product, 'id' | 'name'>, trashed: boolean): Promise<void> {
  const response = await post(`${BASE}/${encodeURIComponent(product.id)}/${trashed ? 'trash' : 'restore'}`).catch(() => null);
  if (!response?.ok) { toast('warning', 'Product', response ? await message(response) : 'The server didn’t answer.'); return; }
  if (trashed) closeProduct();
  toast('info', 'Product', trashed ? `${product.name} is in Trash. File → Products in Trash restores it.` : `${product.name} is back.`);
  await refreshProducts();
}

/** Everything the Product view and the left-panel entry need, read once when the app is up. */
export async function refreshProductData(): Promise<void> {
  await Promise.all([refreshProducts(), refreshLibraryTree(), refreshPageDocs()]);
}
