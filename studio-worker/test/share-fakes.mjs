// Local folder-share test only: a fake CAD SI CAD server (port 18095) with the folder / document / trash / context /
// build routes the Worker scopes, in memory. It counts every request per path so the test can show refused routes
// (exports, other people's documents, Reviewer changes) never reach it. Never deployed.
import http from "node:http";
import { randomUUID } from "node:crypto";
const folders = new Map(), docs = new Map(), builds = new Map();
let context = { document: null, document_id: null, build_id: null, selection: [] };
const hits = new Map();
const now = () => new Date().toISOString();
const send = (r, status, body, type = "application/json") => { r.writeHead(status, { "content-type": type }); r.end(type === "application/json" ? JSON.stringify(body) : body); };
http.createServer(async (q, r) => {
  const url = new URL(q.url, "http://x"), p = url.pathname, m = q.method;
  let raw = ""; for await (const c of q) raw += c;
  let b = {}; try { b = raw ? JSON.parse(raw) : {}; } catch { /* not JSON */ }
  if (p === "/__count") return send(r, 200, { hits: [...hits.values()].reduce((a, n) => a + n, 0), by: Object.fromEntries(hits) });
  if (p === "/__reset") { folders.clear(); docs.clear(); builds.clear(); hits.clear(); return send(r, 200, {}); }
  if (p === "/__cadsi/status") return send(r, 200, { started: true });
  if (p === "/__cadsi/manifest") return send(r, 200, { files: { "catalog.json": ["44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a", 2] }, skipped: [] });
  if (p === "/__cadsi/file") return send(r, 200, "{}", "application/octet-stream");
  if (p === "/health") return send(r, 200, { ok: true });
  const key = `${m} ${p.replace(/[0-9a-f-]{36}/g, ":id")}`;
  hits.set(key, (hits.get(key) ?? 0) + 1);
  let x;
  if (p === "/v1/folders" && m === "GET") return send(r, 200, { folders: [...folders.values()], max_depth: 16 });
  if (p === "/v1/folders" && m === "POST") { const f = { id: randomUUID(), name: b.name, parent_id: b.parent_id ?? null, library: false, created_at: now() }; folders.set(f.id, f); return send(r, 200, f); }
  if ((x = /^\/v1\/folders\/([^/]+)$/.exec(p))) {
    const f = folders.get(x[1]); if (!f) return send(r, 404, { detail: "Folder not found" });
    if (m === "POST") { for (const k of ["name", "parent_id", "library"]) if (k in b) f[k] = b[k]; return send(r, 200, f); }
    if (m === "DELETE") { for (const c of folders.values()) if (c.parent_id === f.id) c.parent_id = f.parent_id; for (const d of docs.values()) if (d.folder_id === f.id) d.folder_id = f.parent_id; folders.delete(f.id); return send(r, 200, { deleted: f.id }); }
  }
  const live = () => [...docs.values()].filter((d) => !d.deleted_at);
  if ((p === "/v1/documents" || p === "/v1/files") && m === "GET") {
    const off = Number(url.searchParams.get("offset") ?? 0), lim = Math.min(Number(url.searchParams.get("limit") ?? 100), 100);
    const list = live().slice(off, off + lim); return send(r, 200, p === "/v1/files" ? { files: list } : { documents: list });
  }
  if (p === "/v1/documents" && m === "POST") {
    const d = { id: randomUUID(), name: b.name, kind: b.kind ?? "part", code: b.code ?? "", revision: 1, folder_id: b.folder_id && folders.has(b.folder_id) ? b.folder_id : null, updated_at: now(), deleted_at: null };
    docs.set(d.id, d); return send(r, 201, d);
  }
  if ((x = /^\/v1\/documents\/([^/]+)(\/.*)?$/.exec(p))) {
    const d = docs.get(x[1]); if (!d) return send(r, 404, { detail: "Document not found" });
    const rest = x[2] ?? "";
    if (!rest && m === "GET") { context = { document: d, document_id: d.id, build_id: null, selection: [] }; return send(r, 200, d); }
    if (!rest && m === "PUT") { Object.assign(d, { code: b.code ?? d.code, name: b.name ?? d.name, revision: d.revision + 1, updated_at: now() }); return send(r, 200, d); }
    if (rest === "/folder" && m === "POST") { d.folder_id = b.folder_id ?? null; return send(r, 200, { document_id: d.id, folder_id: d.folder_id }); }
    if (rest === "/history" && m === "GET") return send(r, 200, { history: [{ revision: d.revision }] });
    if (rest === "/history/restore" && m === "POST") { d.revision++; return send(r, 200, d); }
    if (rest === "/preview" && m === "POST") return send(r, 200, d);
    if (rest === "/package") return send(r, 200, { documents: [d] });
    if (rest.startsWith("/share")) return send(r, 200, { published: true });
    return send(r, 200, { fake_cad: true, path: p });
  }
  if (p === "/v1/trash" && m === "GET") return send(r, 200, { documents: [...docs.values()].filter((d) => d.deleted_at) });
  if (p === "/v1/trash" && m === "POST") { for (const id of b.ids ?? []) { const d = docs.get(id); if (d) d.deleted_at = now(); } return send(r, 200, { moved: b.ids ?? [] }); }
  if (p === "/v1/trash/restore" && m === "POST") { for (const id of b.ids ?? []) { const d = docs.get(id); if (d) d.deleted_at = null; } return send(r, 200, { restored: b.ids ?? [] }); }
  if (p === "/v1/local/context") { if (m === "POST") context = { ...context, document_id: b.document_id ?? null, ...(b.document_id ? {} : { document: null }) }; return send(r, 200, context); }
  // The app's account settings: an empty set, so its own defaults stand (a stand-in reply would replace them).
  if (p === "/v1/settings") return send(r, 200, { settings: {}, defaults: {} });
  if (p === "/v1/examples/catalog") return send(r, 200, { examples: [] });
  if (p === "/v1/actions") return send(r, 200, { actions: [] });
  if (p === "/v1/connectors/panels") return send(r, 200, { panels: [] });
  if (p === "/v1/builds" && m === "POST") { const e = { id: randomUUID(), document_id: b.document_id ?? null, status: "succeeded" }; builds.set(e.id, e); return send(r, 202, e); }
  if (p === "/v1/builds" && m === "GET") return send(r, 200, { builds: [...builds.values()] });
  if (/^\/v1\/builds\/[^/]+\/artifacts\/preview$/.test(p)) return send(r, 200, "glb-bytes", "model/gltf-binary");
  return send(r, 200, { fake_cad: true, path: p, bytes: "MODEL-DATA" });
}).listen(18095, "127.0.0.1");
console.log("share-fakes ready");
