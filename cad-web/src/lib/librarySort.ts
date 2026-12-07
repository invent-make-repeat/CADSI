/** Sort and kind labels for the Open dialog file list. Kept off the API module so tests can import it directly. */

export type KindFilter = 'all' | string;
export type SortKey = 'modified' | 'name' | 'created' | 'kind' | 'versions' | 'branches';
export type SortDir = 'asc' | 'desc';
/** Name and kind start A–Z; dates, versions and branches start high-to-low (newest or most first). */
export const defaultSortDir = (sort: SortKey): SortDir => (sort === 'name' || sort === 'kind' ? 'asc' : 'desc');

const KIND_LABELS: Record<string, [string, string]> = {
  part: ['Part', 'Parts'], design: ['Design', 'Designs'], circuit: ['Circuit', 'Circuits'], blender: ['Blender scene', 'Blender scenes'], shop: ['Shop', 'Shops'],
  study: ['Simulation', 'Simulations'], program: ['CAM program', 'CAM programs'],
};
const titled = (kind: string) => kind.replace(/^./, (c) => c.toUpperCase());
export const kindLabel = (kind: string, plural = false) => KIND_LABELS[kind]?.[plural ? 1 : 0] ?? `${titled(kind)}${plural ? 's' : ''}`;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

type ArrangeDoc = { name: string; kind: string; updated_at: string; created_at: string; revision?: number; branch_count?: number };
const timeOf = (value: string) => new Date(value).getTime();

/** Every word of the query must appear in the name; the chosen column and direction are kept. */
export function arrange<T extends ArrangeDoc>(documents: T[], query: string, kind: KindFilter, sort: SortKey, dir: SortDir = defaultSortDir(sort)): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = documents.filter((doc) => (kind === 'all' || doc.kind === kind) && words.every((word) => doc.name.toLowerCase().includes(word)));
  const sign = dir === 'asc' ? 1 : -1;
  const byName = (a: T, b: T) => collator.compare(a.name, b.name) || timeOf(b.updated_at) - timeOf(a.updated_at);
  const primary = (a: T, b: T) => {
    switch (sort) {
      case 'name': return collator.compare(a.name, b.name);
      case 'kind': return collator.compare(kindLabel(a.kind), kindLabel(b.kind)) || collator.compare(a.name, b.name);
      case 'versions': return (a.revision ?? 0) - (b.revision ?? 0);
      case 'branches': return (a.branch_count ?? 0) - (b.branch_count ?? 0);
      case 'created': return timeOf(a.created_at) - timeOf(b.created_at);
      default: return timeOf(a.updated_at) - timeOf(b.updated_at);
    }
  };
  return matches.sort((a, b) => {
    const diff = primary(a, b);
    return diff ? sign * diff : byName(a, b);
  });
}

/** Every word of the query appears in the name. */
export const matches = (name: string, query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean).every((word) => name.toLowerCase().includes(word));

export const nameCollator = collator;
