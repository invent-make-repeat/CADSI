// File › Open's list (GET /v1/files) for hosted CAD SI. The CAD server's /v1/files ignores paging and returns only the 100
// most recently changed live files of the whole workspace; the Worker then drops what the person can't see. Someone whose
// shared files are older than the newest 100 got an empty list. So the Worker builds the full list itself by paging
// /v1/documents (the same rows /v1/files returns: designs, parts, simulation studies and CAM programs, with the same search
// and kind filters), and index.ts applies the usual access filter to it. Worker only; the CAD server is unchanged.

export const FILE_PAGE = 100;
const MAX_PAGES = 500;

/** Every live file matching search/kind, newest first, as {"files": [...]}. A failed page is returned as it came. */
export async function allFiles(fetchCad: (path: string) => Promise<Response>, params: URLSearchParams): Promise<Response> {
  const files: unknown[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams();
    const search = params.get("search"), kind = params.get("kind");
    if (search) q.set("search", search);
    if (kind) q.set("kind", kind);
    q.set("limit", String(FILE_PAGE));
    q.set("offset", String(page * FILE_PAGE));
    const r = await fetchCad("/v1/documents?" + q.toString());
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("application/json")) return r;
    const list = ((await r.json()) as { documents?: { id?: unknown }[] }).documents ?? [];
    for (const d of list) {
      const id = String(d?.id ?? "");
      if (id && seen.has(id)) continue; // a file saved between two pages can shift into the next one
      if (id) seen.add(id);
      files.push(d);
    }
    if (list.length < FILE_PAGE) break;
  }
  return Response.json({ files }, { headers: { "cache-control": "no-store" } });
}
