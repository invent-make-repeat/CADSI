/** Pure helpers for keeping place in Product docs and in the rest of the app. No store access. */

export const PAGE_PLACE_SOURCE = 'cadsi-page-place';

export type ScrollPos = { x: number; y: number };

/** A stored-page path the parent may keep: relative, no view token, no climb out of the doc. */
export function safePagePath(path: unknown): string {
  if (typeof path !== 'string') return '';
  const cleaned = path.replace(/^\/+/, '').replace(/\\/g, '');
  if (!cleaned || cleaned.length > 1024) return '';
  if (cleaned.split('/').includes('..')) return '';
  if (/studio\/page-view/i.test(cleaned)) return '';
  return cleaned;
}

export function safeHash(hash: unknown): string {
  if (typeof hash !== 'string' || !hash.startsWith('#') || hash.length > 256) return '';
  if (hash.includes('..')) return '';
  return hash;
}

export function pathAfterPrefix(pathname: string, prefix: string): string {
  if (pathname === prefix || pathname === `${prefix}/`) return '';
  if (pathname.startsWith(`${prefix}/`)) return safePagePath(pathname.slice(prefix.length + 1));
  return '';
}

export function docsFrameSrc(
  viewing: { docs: { id: string; url: string; root?: string } | null },
  place: { docsId: string | null; path: string; hash: string } | null,
): string | null {
  const docs = viewing.docs;
  if (!docs?.url) return null;
  const root = docs.root ?? docs.url.replace(/[^/]+$/, '');
  const path = place ? safePagePath(place.path) : '';
  if (place && place.docsId === docs.id && path) return `${root}${path}${safeHash(place.hash)}`;
  return docs.url;
}

export function parsePagePlaceMessage(data: unknown): { path: string; hash: string; scroll: ScrollPos } | null {
  if (!data || typeof data !== 'object') return null;
  const body = data as { source?: unknown; path?: unknown; hash?: unknown; x?: unknown; y?: unknown };
  if (body.source !== PAGE_PLACE_SOURCE) return null;
  return {
    path: safePagePath(body.path),
    hash: safeHash(body.hash),
    scroll: {
      x: typeof body.x === 'number' && Number.isFinite(body.x) ? body.x : 0,
      y: typeof body.y === 'number' && Number.isFinite(body.y) ? body.y : 0,
    },
  };
}
