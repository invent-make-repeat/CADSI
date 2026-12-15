// Page docs: web pages (HTML with their images, models, PDFs, videos, data, styles and scripts) stored as CAD SI library
// items of their own, navigable like the site they came from. A page doc needs no Part or Design: linking it to documents
// and nesting it in a library folder are both optional. (Docs inside a Part or Design, STE-55, are library-docs.ts and
// are unchanged.)
//
// Agent routes (token only; library.ts has already checked the token; the account comes from the token):
//   POST /api/v1/agent/library/pages/drafts                         open a draft (an upload area that expires)
//   GET  /api/v1/agent/library/pages/drafts/<draft>                 what the draft holds
//   PUT  /api/v1/agent/library/pages/drafts/<draft>/files/<path>    one file (raw body; Content-Length + x-cadsi-sha256)
//   GET  /api/v1/agent/library/pages                                list this account's page docs
//   POST /api/v1/agent/library/pages                                create one from a draft and/or inline files
//   GET  /api/v1/agent/library/pages/<id>                           one page doc (pages, navigation, links)
//   GET  /api/v1/agent/library/pages/<id>/files[/<path>]            its files (list, or one file's content)
//   POST /api/v1/agent/library/pages/<id>/revisions                 update: a new revision (merge or replace), metadata
//   GET|POST /api/v1/agent/library/pages/<id>/class {classification} read / set public, internal or confidential (audited)
//   "classification" on POST pages (create)                         sets the new page doc's class (only when the owner asked)
// No delete, no Trash, no permanent delete for agents. Writes to a page doc in CAD SI Trash are refused.
// A store is checked as a whole first: every file type, every link from every page (navigation menus included) to
// another stored page or asset. If anything is wrong nothing is created or changed and every problem is listed. A link
// to a STEP file is never stored (STEP is not accepted) and is listed in `broken_links`, without refusing the store.
//
// Web app routes (CAD SI session; index.ts has checked it):
//   GET  /studio/pages                     page docs this person may open (own, plus those in folders shared with them)
//   POST /studio/pages/<id>/open {path?}   a short-lived view address for the app's viewer (same-origin only)
//   POST /studio/pages/<id>/trash|restore  owner only: Trash is a state; nothing is ever permanently deleted here
//   GET  /studio/page-view/<view>/<path>   the stored files (no session: the signed view address is the permission)
// Pages are shown sandboxed: every page-view response carries CSP `sandbox allow-scripts` (no allow-same-origin), so a
// page's scripts run in an opaque origin, never as cadsi.studio: no cookies, no app storage, no API with the session.
// Root-absolute links ("/studies.html") resolve to the page doc's own root: rewritten in HTML and CSS as served, and by a
// small script for links made at run time (fetch, XHR, element src/href).
import { store } from "./auth";
import { libraryPath, type LibraryEnv } from "./library";
import { folderTree, roleOf, scopeFor, type Role, type Scope, type Tree, type ShareEnv } from "./shares";
import { INVALID_CLASS, classLabel, pageClass, readLevel, setPageClass } from "./doc-class";
import type { LibraryCadEnv } from "./library-cad";

export type PagesEnv = LibraryEnv & ShareEnv;

export const PAGES = "/api/v1/agent/library/pages";
export const STUDIO_PAGES = "/studio/pages";
export const PAGE_VIEW = "/studio/page-view/";
export const isStudioPagesPath = (p: string) => p === STUDIO_PAGES || p.startsWith(STUDIO_PAGES + "/");
export const isPageViewPath = (p: string) => p.startsWith(PAGE_VIEW);

export const PAGE_LIMITS = {
  maxFileBytes: 95 * 1024 * 1024,          // one file (below the Workers request-body limit; streamed to R2, never buffered)
  maxFiles: 20000,                          // files in one page doc revision (and in one draft)
  maxDocBytes: 4 * 1024 * 1024 * 1024,      // bytes in one page doc revision (and in one draft)
  maxAccountBytes: 20 * 1024 * 1024 * 1024, // distinct stored bytes per account (all page docs)
  maxInlineBody: 8 * 1024 * 1024,           // a JSON create/update body with inline files
  maxTextScan: 8 * 1024 * 1024,             // HTML/CSS/JS read for link checks, per file
  draftTtlMs: 24 * 3600 * 1000,
  maxOpenDrafts: 20,
  viewTtlMs: 8 * 3600 * 1000,
} as const;

const ROOT = "cadsi/pages/";
const blobKey = (accountId: string, sha256: string) => {
  if (!/^acct_[0-9a-f]{32}$/.test(accountId) || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error("bad blob key");
  return `${ROOT}${accountId}/blobs/${sha256}`;
};
const DOC_ID = /^pgd_[a-z0-9]{24}$/;
const DRAFT_ID = /^pgdraft_[A-Za-z0-9_x-]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME_MAX = 120;

// What a page doc may hold. The type is decided by the file name, never by what the uploader says.
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json", map: "application/json", csv: "text/csv; charset=utf-8", tsv: "text/tab-separated-values; charset=utf-8", md: "text/markdown; charset=utf-8", txt: "text/plain; charset=utf-8",
  vtt: "text/vtt; charset=utf-8", yaml: "text/yaml; charset=utf-8", yml: "text/yaml; charset=utf-8", xml: "application/xml", py: "text/plain; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon",
  glb: "model/gltf-binary", gltf: "model/gltf+json", bin: "application/octet-stream", ktx2: "image/ktx2", wasm: "application/wasm",
  pdf: "application/pdf", mp4: "video/mp4", webm: "video/webm", m4v: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
  license: "text/plain; charset=utf-8", notice: "text/plain; charset=utf-8",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
};
const DIR_MARK = "__cadsi_dir__";
const STEP_EXT = new Set(["step", "stp"]);
const ext = (path: string) => { const name = path.slice(path.lastIndexOf("/") + 1); const i = name.lastIndexOf("."); return i > 0 ? name.slice(i + 1).toLowerCase() : ""; };
/** The served type for a path, "step" for STEP, or null when the type isn't accepted. Files with no extension (LICENSE, _redirects) are plain text. */
export function pageType(path: string): string | null | "step" {
  const name = path.slice(path.lastIndexOf("/") + 1), e = ext(path);
  if (STEP_EXT.has(e)) return "step";
  if (e === "" && !name.startsWith(".")) return "text/plain; charset=utf-8";
  return TYPES[e] ?? null;
}
const isHtml = (path: string) => /\.html?$/i.test(path);

export interface Problem { file: string | null; line: number | null; code: string; what: string; why: string }
interface PageRow { id: string; account_id: string; name: string; revision: number; state: string; entry: string; folder_id: string | null; folder_path: string | null; linked: string[]; created_at: number; updated_at: number; classification?: string | null }
type FileRec = { path: string; sha256: string; size: number; content_type: string; title?: string | null };

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: HeadersInit = {}) => json({ detail: { code, message, ...extra } }, status, headers);
const notFound = () => err(404, "not_found", "No such page doc in your library.");
const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const newDocId = () => "pgd_" + [...crypto.getRandomValues(new Uint8Array(24))].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const checkPath = (p: string) => libraryPath(encodeURIComponent(p).replace(/%2F/g, "/"));

// ---------------------------------------------------------------------------------------------------------------
// Links: what a reference in a page points at inside the page doc.

/** A `_redirects` file (Cloudflare Pages style): exact "from to [status]" lines only. */
export function parseRedirects(text: string, file: string, problems: Problem[]): Record<string, string> {
  const out: Record<string, string> = {};
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) return;
    const [from, to] = line.split(/\s+/);
    if (!from || !to || !from.startsWith("/") || from.includes("*") || from.includes(":") || /^[a-z]+:/i.test(to) && !to.startsWith("/")) {
      problems.push({ file, line: i + 1, code: "redirect_not_supported", what: raw.trim().slice(0, 200), why: "Only exact same-site redirects (\"/old.html /new.html 301\") are supported in a page doc." });
      return;
    }
    out[from] = to.split("#")[0]!.split("?")[0]!;
  });
  return out;
}

/** Normalizes "a/b/../c" inside the doc; null if it climbs above the doc's root. */
function normalize(path: string): string | null {
  const out: string[] = [];
  const parts = path.split("/");
  let above = false;
  parts.forEach((s, i) => {
    if (s === "" && i < parts.length - 1) return;
    if (s === ".") return;
    if (s === "..") { if (!out.length) above = true; else out.pop(); return; }
    out.push(s);
  });
  return above ? null : out.join("/");
}

type Resolved = { kind: "file"; path: string } | { kind: "missing"; path: string } | { kind: "outside" } | { kind: "external" } | { kind: "step"; path: string };
/** Resolves a reference made from `from` (a path in the doc) the way the site's own host does: exact file, then
 *  ".html", then "/index.html", then a `_redirects` entry. Root-absolute ("/x") means the page doc's root. */
export function resolveRef(from: string, ref: string, has: (p: string) => boolean, redirects: Record<string, string>): Resolved {
  let r = ref.trim();
  if (!r || r.startsWith("#") || r.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(r)) return { kind: "external" };
  r = r.split("#")[0]!.split("?")[0]!;
  if (!r) return { kind: "external" };
  try { r = decodeURIComponent(r); } catch { /* keep as written */ }
  const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  const joined = r.startsWith("/") ? r.slice(1) : dir + r;
  const trailing = joined === "" || joined.endsWith("/");
  const n = normalize(joined);
  if (n === null) return { kind: "outside" };
  const find = (p: string, depth = 0): string | null => {
    const cands = p === "" ? ["index.html"] : trailing || p.endsWith("/") ? [p.replace(/\/$/, "") + "/index.html"] : [p, p + ".html", p + "/index.html"];
    for (const c of cands) if (has(c)) return c;
    if (depth < 3) for (const key of [`/${p}`, `/${p}/`, `/${p.replace(/\/$/, "")}`]) {
      const to = redirects[key];
      if (to !== undefined) { const t = normalize(to.replace(/^\//, "")); if (t !== null) return find(t, depth + 1); }
    }
    return null;
  };
  const got = find(n);
  if (got) return { kind: "file", path: got };
  if (STEP_EXT.has(ext(n))) return { kind: "step", path: n };
  return { kind: "missing", path: n };
}

const lineAt = (text: string) => {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (index: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= index) lo = mid; else hi = mid - 1; } return lo + 1; };
};

export interface Ref { ref: string; line: number; nav: boolean; kind: "link" | "asset" | "module_map"; attr: string }
const TAG = /<!--[\s\S]*?-->|<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>|<\/(nav)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/g;
const ATTR = /([^\s=>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
const unq = (v: string | undefined) => (v === undefined ? "" : v.startsWith('"') || v.startsWith("'") ? v.slice(1, -1) : v);
const ent = (v: string) => v.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/g;
// Root-absolute file references written as string literals in scripts ('/bom_data.json'): checked too.
const JS_ABS = /(["'`])(\/[A-Za-z0-9_][A-Za-z0-9_\-./ ()+,=@~]*\.([A-Za-z0-9]{1,5}))\1/g;

export function cssRefs(text: string, base = 0, line = lineAt(text)): Ref[] {
  const out: Ref[] = [];
  for (const m of text.matchAll(CSS_URL)) {
    const v = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "";
    if (v) out.push({ ref: v, line: line(base + m.index!), nav: false, kind: "asset", attr: "url()" });
  }
  return out;
}
export function jsRefs(text: string, base = 0, line = lineAt(text)): Ref[] {
  const out: Ref[] = [];
  for (const m of text.matchAll(JS_ABS)) {
    const e = m[3]!.toLowerCase();
    if (TYPES[e] || STEP_EXT.has(e)) out.push({ ref: m[2]!, line: line(base + m.index!), nav: false, kind: e === "html" ? "link" : "asset", attr: "script" });
  }
  return out;
}

export interface NavSection { label: string; items: { title: string; href: string; path: string | null }[] }
/** Every reference an HTML page makes, its <title>, and its primary navigation menu (sections and their links). */
export function htmlRefs(text: string): { refs: Ref[]; title: string | null; nav: NavSection[] } {
  const line = lineAt(text);
  const refs: Ref[] = [];
  let title: string | null = null;
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  if (t) title = ent(t[1]!.replace(/\s+/g, " ").trim()).slice(0, 200) || null;
  let navDepth = 0;
  for (const m of text.matchAll(TAG)) {
    const at = m.index!;
    if (m[0].startsWith("<!--")) continue;
    if (m[4]) { navDepth = Math.max(0, navDepth - 1); continue; }
    if (m[1]) {
      // <script> / <style>: attributes, then the body.
      const attrs = m[2] ?? "", body = m[3] ?? "", bodyAt = at + m[0].indexOf(">") + 1;
      const a = Object.fromEntries([...attrs.matchAll(ATTR)].map((x) => [x[1]!.toLowerCase(), ent(unq(x[2]))]));
      if (m[1].toLowerCase() === "script") {
        if (a.src) refs.push({ ref: a.src, line: line(at), nav: false, kind: "asset", attr: "src" });
        if ((a.type ?? "").toLowerCase() === "importmap") {
          try {
            const map = JSON.parse(body) as { imports?: Record<string, string>; scopes?: Record<string, Record<string, string>> };
            const values = [...Object.values(map.imports ?? {}), ...Object.values(map.scopes ?? {}).flatMap((s) => Object.values(s))];
            for (const v of values) if (typeof v === "string") refs.push({ ref: v, line: line(bodyAt), nav: false, kind: "module_map", attr: "importmap" });
          } catch { refs.push({ ref: "", line: line(bodyAt), nav: false, kind: "module_map", attr: "importmap-invalid" }); }
        } else if (!a.src) refs.push(...jsRefs(body, bodyAt, line));
      } else refs.push(...cssRefs(body, bodyAt, line));
      continue;
    }
    const tag = (m[5] ?? "").toLowerCase();
    const attrs = [...(m[6] ?? "").matchAll(ATTR)].map((x) => [x[1]!.toLowerCase(), ent(unq(x[2]))] as [string, string]);
    if (tag === "nav") navDepth++;
    const a = Object.fromEntries(attrs);
    const push = (ref: string | undefined, attr: string, kind: Ref["kind"]) => { if (ref) refs.push({ ref, line: line(at), nav: navDepth > 0, kind, attr }); };
    if (tag === "a" || tag === "area") push(a.href, "href", "link");
    else if (tag === "link") { const rel = (a.rel ?? "").toLowerCase(); if (!/\b(preconnect|dns-prefetch|canonical|alternate)\b/.test(rel)) push(a.href, "href", "asset"); }
    else if (tag !== "base") {
      push(a.src, "src", "asset");
      push(a.poster, "poster", "asset");
      if (tag === "object") push(a.data, "data", "asset");
      if (tag === "use" || tag === "image") push(a.href ?? a["xlink:href"], "href", "asset");
      if (a.srcset) for (const part of a.srcset.split(",")) push(part.trim().split(/\s+/)[0], "srcset", "asset");
      if (a["data-src"]) push(a["data-src"], "data-src", "asset");
    }
    if (a.style) refs.push(...cssRefs(a.style).map((r) => ({ ...r, line: line(at) })));
  }
  return { refs, title, nav: primaryNav(text) };
}

/** The site's own primary menu: each dropdown section (its button text) and the links in it, in order. */
function primaryNav(text: string): NavSection[] {
  const start = /<nav\b[^>]*aria-label\s*=\s*["']Primary["'][^>]*>/i.exec(text) ?? /<nav\b[^>]*>/i.exec(text);
  if (!start) return [];
  const end = text.indexOf("</nav>", start.index);
  const body = text.slice(start.index, end < 0 ? undefined : end);
  const sections: NavSection[] = [];
  let cur: NavSection | null = null;
  const clean = (s: string) => ent(s.replace(/<[^>]*>/g, "").replace(/[▾▸▼]/g, "").replace(/\s+/g, " ").trim());
  for (const m of body.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>|<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (m[1] !== undefined) { cur = { label: clean(m[1]), items: [] }; sections.push(cur); continue; }
    const href = ent(unq(/\bhref\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/i.exec(m[2] ?? "")?.[1]));
    if (!href) continue;
    if (!cur) { cur = { label: "", items: [] }; sections.push(cur); }
    cur.items.push({ title: clean(m[3] ?? ""), href, path: null });
  }
  return sections;
}

// ---------------------------------------------------------------------------------------------------------------
// Checking a whole page doc before anything is stored.

type Pending = { path: string; size: number; sha256: string; content_type: string; bytes?: Uint8Array };
interface Checked { problems: Problem[]; broken: Problem[]; titles: Map<string, string | null>; nav: NavSection[]; redirects: Record<string, string>; entry: string | null }

async function readText(env: PagesEnv, accountId: string, f: Pending): Promise<string | null> {
  if (f.bytes) return new TextDecoder().decode(f.bytes);
  if (f.size > PAGE_LIMITS.maxTextScan) return null;
  const o = await env.DATA.get(blobKey(accountId, f.sha256));
  return o ? await o.text() : null;
}

export async function checkPageSet(env: PagesEnv, accountId: string, files: Map<string, Pending>, entryWanted: string | null): Promise<Checked> {
  const problems: Problem[] = [], broken: Problem[] = [];
  const titles = new Map<string, string | null>();
  let redirects: Record<string, string> = {};
  for (const f of files.values()) {
    const t = pageType(f.path);
    if (t === "step") problems.push({ file: f.path, line: null, code: "step_not_accepted", what: `${f.path} is a STEP file.`, why: "STEP files are not stored in page docs (exports stay off). Leave it out; a page that links to it is still stored and the link is listed in broken_links." });
    else if (t === null) problems.push({ file: f.path, line: null, code: "type_not_accepted", what: `${f.path}: the .${ext(f.path) || "(none)"} type is not accepted in a page doc.`, why: "Accepted: HTML, CSS, JavaScript, JSON, CSV, Markdown, text, images (PNG, JPEG, SVG, GIF, WebP, AVIF, ICO), 3D (GLB, glTF), PDF, video/audio (MP4, WebM), fonts, WebAssembly." });
    if (f.size > PAGE_LIMITS.maxFileBytes) problems.push({ file: f.path, line: null, code: "too_large", what: `${f.path} is ${f.size} bytes.`, why: `A file in a page doc can be at most ${PAGE_LIMITS.maxFileBytes} bytes.` });
  }
  const total = [...files.values()].reduce((a, f) => a + f.size, 0);
  if (files.size > PAGE_LIMITS.maxFiles) problems.push({ file: null, line: null, code: "too_many_files", what: `${files.size} files.`, why: `A page doc can hold at most ${PAGE_LIMITS.maxFiles} files.` });
  if (total > PAGE_LIMITS.maxDocBytes) problems.push({ file: null, line: null, code: "too_large", what: `${total} bytes in all.`, why: `A page doc can hold at most ${PAGE_LIMITS.maxDocBytes} bytes.` });
  const pages = [...files.keys()].filter(isHtml).sort();
  if (!pages.length) problems.push({ file: null, line: null, code: "no_page", what: "There is no HTML page.", why: "A page doc needs at least one .html page to open." });
  const red = files.get("_redirects");
  if (red) { const text = await readText(env, accountId, red); if (text !== null) redirects = parseRedirects(text, "_redirects", problems); }
  let entry: string | null = null;
  if (entryWanted !== null) {
    const r = resolveRef("", "/" + entryWanted.replace(/^\//, ""), (p) => files.has(p), redirects);
    if (r.kind === "file" && isHtml(r.path)) entry = r.path;
    else problems.push({ file: entryWanted, line: null, code: "no_entry", what: `The entry page "${entryWanted}" is not in this page doc.`, why: "entry must name a stored .html page (it opens first)." });
  } else entry = files.has("index.html") ? "index.html" : pages[0] ?? null;

  const has = (p: string) => files.has(p);
  const check = (file: string, refs: Ref[]) => {
    for (const r of refs) {
      if (r.attr === "importmap-invalid") { problems.push({ file, line: r.line, code: "importmap_invalid", what: "The import map is not valid JSON.", why: "Module imports could not be resolved." }); continue; }
      const dirMap = r.kind === "module_map" && r.ref.endsWith("/");
      const res = resolveRef(file, dirMap ? r.ref + DIR_MARK : r.ref, has, redirects);
      if (res.kind === "external" || res.kind === "file") continue;
      if (dirMap && res.kind === "missing") {
        const prefix = res.path.slice(0, -DIR_MARK.length);
        if ([...files.keys()].some((p) => p.startsWith(prefix))) continue;
      }
      if (res.kind === "outside") { problems.push({ file, line: r.line, code: "outside_doc", what: `${r.attr} "${r.ref}" climbs above the page doc's root.`, why: "Links must stay inside the page doc." }); continue; }
      if (res.kind === "step") { broken.push({ file, line: r.line, code: "step_link", what: `${r.attr} "${r.ref}" points at a STEP file (${res.path}) that is not stored.`, why: "STEP files are not stored in page docs; this link will not open. The page is stored anyway." }); continue; }
      const target = dirMap ? res.path.slice(0, -DIR_MARK.length) : res.path;
      const page = r.kind === "link" && (isHtml(target) || ext(target) === "");
      if (r.nav || page) {
        // A link to another page (the site's menu included) that isn't stored: listed, never a refusal. It opens once
        // that page is stored in this page doc (a later revision can add it).
        broken.push({ file, line: r.line, code: r.nav ? "missing_nav_page" : "missing_page", what: `${r.nav ? "Menu link" : "Link"} ${r.attr} "${r.ref}" points at ${target || "/"}, which is not in this page doc.`,
          why: "That page is not stored here yet, so this link won't open. Store it in this page doc (a later revision can add it) and the link works." });
        continue;
      }
      problems.push({ file, line: r.line, code: r.attr === "script" ? "missing_script_ref" : "missing_asset", what: `${r.kind === "link" ? "Link" : "Reference"} ${r.attr} "${r.ref}" points at ${target || "/"}, which is not in this page doc.`,
        why: "The page needs that file. Store it in the same page doc so the reference resolves." });
    }
  };
  let nav: NavSection[] = [];
  for (const p of pages) {
    const text = await readText(env, accountId, files.get(p)!);
    if (text === null) { problems.push({ file: p, line: null, code: "page_too_large_to_check", what: `${p} is larger than ${PAGE_LIMITS.maxTextScan} bytes.`, why: "Pages are checked for broken links before they are stored." }); continue; }
    const got = htmlRefs(text);
    titles.set(p, got.title);
    if (p === entry) nav = got.nav;
    check(p, got.refs);
  }
  for (const f of files.values()) {
    const e = ext(f.path);
    if (e !== "css" && e !== "js" && e !== "mjs") continue;
    if (f.path.includes("/vendor/")) continue; // third-party libraries: their own internal relative imports
    const text = await readText(env, accountId, f);
    if (text === null) continue;
    check(f.path, e === "css" ? cssRefs(text) : jsRefs(text));
  }
  for (const s of nav) for (const it of s.items) { const r = resolveRef(entry ?? "", it.href, has, redirects); it.path = r.kind === "file" ? r.path : null; }
  return { problems, broken, titles, nav, redirects, entry };
}

// ---------------------------------------------------------------------------------------------------------------
// Agent routes.

async function readJson(request: Request, cap: number): Promise<{ body: Record<string, unknown> } | { error: Response }> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return { error: err(415, "json_required", "Send a JSON body (content-type: application/json).") };
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > cap) return { error: err(413, "too_large", `The request is too large (at most ${cap} bytes). Upload big files to a draft.`) };
  const text = await request.text();
  if (text.length > cap) return { error: err(413, "too_large", `The request is too large (at most ${cap} bytes). Upload big files to a draft.`) };
  try { const v = JSON.parse(text); if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(); return { body: v as Record<string, unknown> }; }
  catch { return { error: err(400, "invalid_json", "Send a JSON object.") }; }
}

/** Inline files from a JSON body: {path: "text"} or {path: {base64, ...}}. */
async function inlineFiles(raw: unknown, problems: Problem[]): Promise<Pending[]> {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) { problems.push({ file: null, line: null, code: "invalid_files", what: '"files" must be an object of path -> text or {"base64": ...}.', why: "Nothing could be read from it." }); return []; }
  const out: Pending[] = [];
  for (const [p, v] of Object.entries(raw as Record<string, unknown>)) {
    const checked = checkPath(p);
    if ("error" in checked) { problems.push({ file: p, line: null, code: "invalid_path", what: `"${p}" is not a valid path.`, why: checked.error }); continue; }
    let bytes: Uint8Array | null = null;
    if (typeof v === "string") bytes = new TextEncoder().encode(v);
    else if (v && typeof v === "object" && typeof (v as { base64?: unknown }).base64 === "string") {
      try { bytes = Uint8Array.from(atob((v as { base64: string }).base64), (c) => c.charCodeAt(0)); } catch { bytes = null; }
    }
    if (!bytes) { problems.push({ file: p, line: null, code: "invalid_content", what: `"${p}" has no text or valid base64 content.`, why: 'Send "path": "text" or "path": {"base64": "..."}.' }); continue; }
    const t = pageType(checked.path);
    out.push({ path: checked.path, size: bytes.byteLength, bytes, sha256: hex(await crypto.subtle.digest("SHA-256", bytes)), content_type: typeof t === "string" && t !== "step" ? t : "application/octet-stream" });
  }
  return out;
}

async function agentScope(env: PagesEnv, accountId: string): Promise<Scope> {
  const email = (await store(env).accountEmail(accountId)) ?? "";
  return scopeFor(env, { id: accountId, email, name: "" });
}

/** Where the page doc is nested: a folder this account may change (owner or Editor). A Reviewer folder is refused (403). */
async function placeIn(env: PagesEnv, accountId: string, body: Record<string, unknown>, current: { id: string | null; path: string | null } | null): Promise<{ id: string | null; path: string | null; checked: boolean } | Response> {
  const hasId = Object.prototype.hasOwnProperty.call(body, "folder_id"), hasPath = typeof body.folder_path === "string";
  if (!hasId && !hasPath) {
    if (current?.id) {
      // Still nested where it was: the account must still be able to change things there.
      const a = await agentScope(env, accountId), t = await folderTree(env);
      const role = roleOf("f", current.id, a, t);
      if (role === "reviewer") return err(403, "reviewer", "This page doc is in a folder where you're a Reviewer, so it can't be changed. Nothing was changed.");
      return { id: current.id, path: current.path, checked: true };
    }
    return { id: null, path: null, checked: false };
  }
  if (hasId && hasPath) return err(400, "invalid_folder", 'Send at most one of "folder_id" (a folder id, or null for not nested) or "folder_path".');
  if (hasId && body.folder_id === null) return { id: null, path: null, checked: false };
  if (hasId && typeof body.folder_id !== "string") return err(400, "invalid_folder", '"folder_id" must be a folder id or null.');
  const a = await agentScope(env, accountId), t = await folderTree(env);
  const hidden = new Set((await store(env).cadForeign(accountId)).folders);
  const visible = (id: string): Role | null => {
    for (let at: string | null = id, n = 0; at && n < 18; n++) { if (hidden.has(at)) return null; at = t.folderParent.get(at) ?? null; }
    return t.folderParent.has(id) ? roleOf("f", id, a, t) : null;
  };
  let target: string;
  if (hasId) target = body.folder_id as string;
  else {
    const names = (body.folder_path as string).split("/").map((x) => x.trim());
    if (names.some((x) => !x)) return err(400, "invalid_folder", "folder_path has an empty part.");
    let parent: string | null = null;
    for (const n of names) {
      const match = [...t.folderName.entries()].filter(([id, name]) => name === n && (t.folderParent.get(id) ?? null) === parent && visible(id)).map(([id]) => id);
      if (match.length !== 1) return err(404, "no_such_folder", match.length ? `More than one folder is named "${n}" there; use folder_id.` : "No such folder. Nothing was changed.");
      parent = match[0]!;
    }
    target = parent!;
  }
  const role = visible(target);
  if (!role) return err(404, "no_such_folder", "No such folder. Nothing was changed.");
  if (role === "reviewer") return err(403, "reviewer", "You're a Reviewer of that folder, so nothing can be stored there. Nothing was changed.");
  const names: string[] = [];
  for (let at: string | null = target, n = 0; at && n < 18; n++) { names.unshift(t.folderName.get(at) ?? "?"); at = t.folderParent.get(at) ?? null; }
  return { id: target, path: names.join("/"), checked: true };
}

/** Linked Parts/Designs: optional; each must be one of this account's own documents and not in Trash. */
async function linkedDocs(env: PagesEnv, accountId: string, raw: unknown, problems: Problem[]): Promise<string[] | undefined> {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 50) { problems.push({ file: null, line: null, code: "invalid_links", what: '"linked_document_ids" must be a list of up to 50 document ids.', why: "Linking is optional; send [] for none." }); return []; }
  const rows = new Map((await store(env).cadDocuments(accountId)).map((r) => [r.id, r]));
  const out: string[] = [];
  for (const v of raw) {
    const id = typeof v === "string" ? v : "";
    const row = UUID.test(id) ? rows.get(id) : undefined;
    if (!row) { problems.push({ file: null, line: null, code: "unknown_document", what: `Document "${String(v).slice(0, 60)}" is not in your agent library.`, why: "A page doc can only link to your own Parts and Designs (by id)." }); continue; }
    if (row.state === "in_trash") { problems.push({ file: null, line: null, code: "linked_in_trash", what: `Document ${id} is in CAD SI Trash.`, why: "Restore it in CAD SI first, or leave it out." }); continue; }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

const validName = (v: unknown): string | null => {
  const name = typeof v === "string" ? v.trim() : "";
  return name && name.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
};

async function docView(env: PagesEnv, row: PageRow, detail: boolean) {
  const rev = (await store(env).pageRevision(row.id, row.revision)) as { files: number; bytes: number; message: string; nav: NavSection[] | null; redirects: Record<string, string> } | null;
  const docs = new Map((await store(env).cadDocuments(row.account_id)).map((r) => [r.id, r]));
  const base = {
    id: row.id, kind: "page_doc", name: row.name, revision: row.revision, state: row.state, entry: row.entry,
    folder: row.folder_id ? { id: row.folder_id, path: row.folder_path } : null,
    linked_documents: row.linked.map((id) => { const d = docs.get(id); return { id, name: d?.name ?? null, kind: d?.kind ?? null, state: d?.state ?? "unknown" }; }),
    classification: classLabel(pageClass(row.classification)),   // unclassified counts as confidential
    files: rev?.files ?? 0, bytes: rev?.bytes ?? 0, created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    open_in_cad_si: "File → Docs, or File → Open in its folder",
  };
  if (!detail) return base;
  const files = await store(env).pageFiles(row.id, row.revision);
  return { ...base, message: rev?.message ?? "", pages: files.filter((f) => isHtml(f.path)).map((f) => ({ path: f.path, title: f.title })), navigation: rev?.nav ?? [], redirects: rev?.redirects ?? {} };
}

export async function handleAgentPages(request: Request, env: PagesEnv, accountId: string, tokenId: string, path: string): Promise<Response> {
  const method = request.method;
  const rest = path.slice(PAGES.length).replace(/^\//, "");
  const parts = rest === "" ? [] : rest.split("/");

  // ---- Drafts: where files are uploaded before a store. ----
  if (parts[0] === "drafts") {
    if (parts.length === 1) {
      if (method !== "POST") return err(405, "method_not_allowed", "Use POST to open a draft.", {}, { allow: "POST" });
      const d = await store(env).pageDraftNew(accountId, PAGE_LIMITS.draftTtlMs, PAGE_LIMITS.maxOpenDrafts);
      if ("error" in d) return err(429, "too_many_drafts", d.error);
      return json({ draft: { id: d.id, expires_at: iso(d.expires_at), files: [] }, upload: `PUT ${PAGES}/drafts/${d.id}/files/<path> (raw body, Content-Length and x-cadsi-sha256 required)`, limits: limitsView() }, 201);
    }
    const draftId = parts[1]!;
    if (!DRAFT_ID.test(draftId)) return err(404, "not_found", "No such draft.");
    if (parts.length === 2) {
      if (method !== "GET") return err(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
      const d = await store(env).pageDraft(accountId, draftId);
      return d ? json({ draft: { id: d.id, expires_at: iso(d.expires_at), files: d.files, bytes: d.files.reduce((a, f) => a + f.size, 0) } }) : err(404, "not_found", "No such draft.");
    }
    if (parts[2] !== "files" || parts.length < 4) return err(404, "not_found", "Unknown agent API path.");
    if (method !== "PUT") return err(405, "method_not_allowed", "Use PUT to upload a file to a draft.", {}, { allow: "PUT" });
    return putDraftFile(request, env, accountId, draftId, path.slice(path.indexOf("/files/") + 7));
  }

  if (parts.length === 0) {
    if (method === "GET") {
      const docs = (await store(env).pageDocs(accountId)) as PageRow[];
      return json({ page_docs: await Promise.all(docs.map((d) => docView(env, d, false))), count: docs.length, limits: limitsView() });
    }
    if (method === "POST") return storePages(request, env, accountId, tokenId, null);
    return err(405, "method_not_allowed", "Use GET to list page docs or POST to create one.", {}, { allow: "GET, POST" });
  }
  const id = parts[0]!;
  if (!DOC_ID.test(id)) return notFound();
  const row = (await store(env).pageDoc(accountId, id)) as PageRow | null;
  if (!row) return notFound();
  if (parts.length === 1) {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET to read a page doc; POST .../revisions to update it. Page docs can't be deleted through the agent API.", {}, { allow: "GET" });
    return json({ page_doc: await docView(env, row, true) });
  }
  if (parts[1] === "class" && parts.length === 2) {
    if (method === "GET") return json({ page_doc_id: id, ...pageClass(row.classification), unclassified_counts_as: "confidential" });
    if (method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.", {}, { allow: "GET, POST" });
    const parsed = await readJson(request, 16 * 1024);
    if ("error" in parsed) return parsed.error;
    const level = readLevel(parsed.body.classification);
    if (!level || level === "invalid") return err(400, "invalid_class", INVALID_CLASS);
    if (row.folder_id) {
      // Nested in a folder: a Reviewer there can't change it (the same rule as a new revision).
      const role = roleOf("f", row.folder_id, await agentScope(env, accountId), await folderTree(env));
      if (role === "reviewer") return err(403, "reviewer", "This page doc is in a folder where you're a Reviewer, so its class can't be changed. Nothing was changed.");
    }
    const set = await setPageClass(env as unknown as LibraryCadEnv, { accountId, actor: tokenId, id, level, via: "set_document_class" });
    if (!set.ok) return err(set.status, set.code, set.message);
    return json({ page_doc_id: id, classification: set.classification.classification, previous: classLabel(set.previous), audited: true });
  }
  if (parts[1] === "revisions" && parts.length === 2) {
    if (method !== "POST") return err(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
    return storePages(request, env, accountId, tokenId, row);
  }
  if (parts[1] === "files") {
    if (method !== "GET" && method !== "HEAD") return err(405, "method_not_allowed", "Use GET.", {}, { allow: "GET, HEAD" });
    const url = new URL(request.url);
    const revision = url.searchParams.has("revision") ? Number(url.searchParams.get("revision")) : row.revision;
    if (!Number.isInteger(revision) || revision < 1 || revision > row.revision) return err(404, "not_found", "No such revision.");
    if (parts.length === 2) return json({ id, revision, files: await store(env).pageFiles(id, revision) });
    const checked = libraryPath(path.slice(path.indexOf("/files/") + 7));
    if ("error" in checked) return err(400, "invalid_path", checked.error);
    const f = await store(env).pageFile(id, revision, checked.path);
    if (!f) return err(404, "not_found", "No such file in this page doc.");
    const headers = { "content-type": f.content_type, "content-length": String(f.size), "x-cadsi-sha256": f.sha256, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'", "content-disposition": "attachment" };
    if (method === "HEAD") return new Response(null, { headers });
    const o = await env.DATA.get(blobKey(accountId, f.sha256));
    return o ? new Response(o.body, { headers }) : err(404, "not_found", "No such file in this page doc.");
  }
  return err(404, "not_found", "Unknown agent API path.");
}

const limitsView = () => ({
  max_file_bytes: PAGE_LIMITS.maxFileBytes, max_files: PAGE_LIMITS.maxFiles, max_doc_bytes: PAGE_LIMITS.maxDocBytes, max_account_bytes: PAGE_LIMITS.maxAccountBytes,
  max_inline_body_bytes: PAGE_LIMITS.maxInlineBody, draft_hours: PAGE_LIMITS.draftTtlMs / 3600000,
  accepted_types: Object.keys(TYPES).concat(["(no extension: plain text)"]), refused_types: ["step", "stp"],
});

async function putDraftFile(request: Request, env: PagesEnv, accountId: string, draftId: string, raw: string): Promise<Response> {
  const checked = libraryPath(raw);
  if ("error" in checked) return err(400, "invalid_path", checked.error, { problems: [{ file: raw, line: null, code: "invalid_path", what: `"${raw}" is not a valid path.`, why: checked.error }] });
  const p = checked.path, t = pageType(p);
  if (t === "step") return err(422, "pages_rejected", "STEP files are not stored in page docs. Nothing was stored.", { problems: [{ file: p, line: null, code: "step_not_accepted", what: `${p} is a STEP file.`, why: "STEP files are not stored in page docs (exports stay off)." }] });
  if (t === null) return err(422, "pages_rejected", "That file type is not accepted in a page doc. Nothing was stored.", { problems: [{ file: p, line: null, code: "type_not_accepted", what: `${p}: .${ext(p) || "(none)"} is not accepted.`, why: "See limits.accepted_types." }] });
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d{1,12}$/.test(declared)) return err(411, "length_required", "Send a Content-Length header.");
  const size = Number(declared);
  if (size > PAGE_LIMITS.maxFileBytes) return err(413, "too_large", `A file in a page doc can be at most ${PAGE_LIMITS.maxFileBytes} bytes. Nothing was stored.`, { problems: [{ file: p, line: null, code: "too_large", what: `${p} is ${size} bytes.`, why: `At most ${PAGE_LIMITS.maxFileBytes} bytes per file.` }] });
  const sha256 = request.headers.get("x-cadsi-sha256") ?? "";
  if (!/^[0-9a-f]{64}$/.test(sha256)) return err(400, "checksum_required", "Send x-cadsi-sha256: the file's SHA-256 as 64 lowercase hex characters.");
  if (!(await store(env).pageDraft(accountId, draftId))) return err(404, "not_found", "No such draft (it may have expired).");
  const known = await store(env).pageBlobKnown(accountId, sha256);
  if (!known) {
    if ((await store(env).pageBlobBytes(accountId)) + size > PAGE_LIMITS.maxAccountBytes) return err(413, "quota_exceeded", `Page docs can hold at most ${PAGE_LIMITS.maxAccountBytes} bytes per account.`);
    if (!request.body && size > 0) return err(400, "bad_body", "The body doesn't match Content-Length.");
    if (size === 0) {
      if (sha256 !== "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") return err(400, "checksum_mismatch", "The body's SHA-256 doesn't match x-cadsi-sha256. Nothing was stored.");
      await env.DATA.put(blobKey(accountId, sha256), new Uint8Array(0), { httpMetadata: { contentType: t } });
    } else {
    // Streamed straight to R2 (never held in memory); R2 checks the SHA-256 and refuses the write if it differs.
    const { readable, writable } = new FixedLengthStream(size);
    const piping = (request.body ?? new ReadableStream({ start(c) { c.close(); } })).pipeTo(writable).catch(() => undefined);
    try { await env.DATA.put(blobKey(accountId, sha256), readable, { sha256, httpMetadata: { contentType: t } }); }
    catch { await piping; return err(400, "checksum_mismatch", "The body's length or SHA-256 doesn't match what was sent. Nothing was stored."); }
    await piping;
    }
    await store(env).pageBlobAdd(accountId, sha256, size);
  } else if (request.body) {
    // Already stored (same bytes): read the body to its end so the client's upload finishes cleanly.
    const reader = request.body.getReader();
    for (;;) { const { done } = await reader.read(); if (done) break; }
  }
  const plan = await store(env).pageDraftPut(accountId, draftId, p, sha256, size, t, { maxFiles: PAGE_LIMITS.maxFiles, maxBytes: PAGE_LIMITS.maxDocBytes });
  if (plan === "no_draft") return err(404, "not_found", "No such draft (it may have expired).");
  if (plan !== "ok") return err(413, "quota_exceeded", plan);
  return json({ path: p, size, sha256, content_type: t, stored: known ? "already_had" : "uploaded" }, 201);
}

/** Create (row null) or update (a new revision of row). Checked as a whole; nothing is created or changed on any problem. */
async function storePages(request: Request, env: PagesEnv, accountId: string, tokenId: string, row: PageRow | null): Promise<Response> {
  const parsed = await readJson(request, PAGE_LIMITS.maxInlineBody);
  if ("error" in parsed) return parsed.error;
  const b = parsed.body;
  if (row && row.state !== "present") return err(409, "in_trash", "This page doc is in CAD SI Trash, so it can't be changed. Restore it in CAD SI first. Nothing was changed.");
  if (row && b.expected_revision !== undefined && b.expected_revision !== row.revision) return err(409, "changed", "The page doc's revision is not what you expected; nothing was changed.", { revision: row.revision });
  const wantedClass = readLevel(b.classification);
  if (wantedClass === "invalid") return err(400, "invalid_class", INVALID_CLASS);
  if (wantedClass && row) return err(400, "invalid_class", `To change a page doc's class, POST ${PAGES}/<id>/class {"classification": ...}. Nothing was changed.`);
  const problems: Problem[] = [];
  const name = b.name === undefined && row ? row.name : validName(b.name);
  if (!name) problems.push({ file: null, line: null, code: "invalid_name", what: '"name" is required (1-120 characters, no control characters).', why: "A page doc is listed by its name." });
  const mode = b.mode === undefined ? "merge" : b.mode;
  if (mode !== "merge" && mode !== "replace") problems.push({ file: null, line: null, code: "invalid_mode", what: '"mode" must be "merge" (default) or "replace".', why: "merge keeps the files you don't send; replace stores exactly the files sent." });
  const message = typeof b.message === "string" ? b.message.slice(0, 200) : "";
  const files = new Map<string, Pending>();
  if (row && mode === "merge") for (const f of await store(env).pageFiles(row.id, row.revision)) files.set(f.path, f);
  let draftId: string | null = null;
  if (b.draft_id !== undefined) {
    const d = typeof b.draft_id === "string" && DRAFT_ID.test(b.draft_id) ? await store(env).pageDraft(accountId, b.draft_id) : null;
    if (!d) return err(404, "no_such_draft", "No such draft (it may have expired). Nothing was changed.");
    draftId = d.id;
    for (const f of d.files) files.set(f.path, f);
  }
  for (const f of await inlineFiles(b.files, problems)) files.set(f.path, f);
  const sent = draftId !== null || b.files !== undefined;
  if (!row && !sent) problems.push({ file: null, line: null, code: "no_files", what: "No files were sent.", why: 'Send "draft_id" (files uploaded to a draft) and/or "files".' });
  if (row && mode === "replace" && !sent) problems.push({ file: null, line: null, code: "no_files", what: 'mode "replace" needs the files to store.', why: 'Send "draft_id" and/or "files".' });
  const place = await placeIn(env, accountId, b, row ? { id: row.folder_id, path: row.folder_path } : null);
  if (place instanceof Response) return place;
  const entryWanted = typeof b.entry === "string" ? b.entry : row && files.has(row.entry) ? row.entry : null;
  const linked = await linkedDocs(env, accountId, b.linked_document_ids, problems);
  const checked = await checkPageSet(env, accountId, files, entryWanted);
  problems.push(...checked.problems);
  if (problems.length) {
    return err(422, "pages_rejected", `Nothing was ${row ? "changed" : "created"}. Each problem is listed in "problems" with its file, line, code, what it is and why.`, { problems, broken_links: checked.broken });
  }
  // Inline files go to R2 only now that everything passed.
  for (const f of files.values()) if (f.bytes) {
    if (!(await store(env).pageBlobKnown(accountId, f.sha256))) {
      await env.DATA.put(blobKey(accountId, f.sha256), f.bytes, { sha256: f.sha256, httpMetadata: { contentType: f.content_type } });
      await store(env).pageBlobAdd(accountId, f.sha256, f.size);
    }
  }
  const list = [...files.values()].map((f) => ({ path: f.path, sha256: f.sha256, size: f.size, content_type: pageType(f.path) as string, title: checked.titles.get(f.path) ?? null }));
  if (row) {
    const before = await store(env).pageFiles(row.id, row.revision);
    const same = before.length === list.length && before.every((f) => files.get(f.path)?.sha256 === f.sha256) && name === row.name && checked.entry === row.entry
      && place.id === row.folder_id && JSON.stringify(linked ?? row.linked) === JSON.stringify(row.linked);
    if (same) return json({ changed: false, page_doc: await docView(env, row, true), broken_links: checked.broken });
  }
  const id = row?.id ?? newDocId();
  const done = await store(env).pageCommit({ accountId, id, create: !row, baseRevision: row?.revision ?? 0, name: name!, entry: checked.entry!, folderId: place.id, folderPath: place.path, linked: linked ?? row?.linked ?? [], by: tokenId, message, files: list, nav: checked.nav, redirects: checked.redirects, draftId });
  if ("error" in done) {
    if (done.error === "name_taken") return err(409, "name_taken", `You already have a page doc named "${name}". To change it, POST ${PAGES}/<id>/revisions. Nothing was ${row ? "changed" : "created"}.`);
    if (done.error === "in_trash") return err(409, "in_trash", "This page doc is in CAD SI Trash, so it can't be changed. Nothing was changed.");
    return err(409, "changed", "The page doc changed while this was being stored; nothing was changed. Read it again and retry.");
  }
  let classSet: Record<string, unknown> = {};
  if (wantedClass && !row) {
    const set = await setPageClass(env as unknown as LibraryCadEnv, { accountId, actor: tokenId, id, level: wantedClass, via: "create_page_doc" });
    classSet = set.ok ? { classification_set: true } : { classification_set: false, classification_error: { code: set.code, message: set.message } };
  }
  const fresh = (await store(env).pageDoc(accountId, id)) as PageRow;
  return json({ ...classSet, [row ? "changed" : "created"]: true, revision: done.revision, page_doc: await docView(env, fresh, true), broken_links: checked.broken, woke_cad: place.checked }, row ? 200 : 201);
}

// ---------------------------------------------------------------------------------------------------------------
// Web app routes (CAD SI session).

interface Person { id: string; email: string; name: string }

/** The person's role for a page doc: owner for their own; otherwise what folder share gives them where it is nested. */
async function roleFor(env: PagesEnv, person: Person, doc: { id?: string; account_id: string; folder_id: string | null }, ctx: { a?: Scope; t?: Tree }): Promise<Role | null> {
  if (doc.account_id === person.id) return "owner";
  ctx.a ??= await scopeFor(env, person);
  const item = ctx.a.items?.get((doc as { id?: string }).id ?? "") ?? null;   // a project share of this page doc
  if (!doc.folder_id || !ctx.a.shares.size) return item;
  const viaFolder = await roleForFolder(env, doc.folder_id, ctx);
  return viaFolder === "editor" || item === "editor" ? "editor" : viaFolder ?? item;
}
async function roleForFolder(env: PagesEnv, folderId: string, ctx: { a?: Scope; t?: Tree }): Promise<Role | null> {
  const doc = { folder_id: folderId };
  ctx.t ??= await folderTree(env);
  const role = roleOf("f", doc.folder_id, ctx.a!, ctx.t);
  return role === "owner" ? "editor" : role;
}

export async function handleStudioPages(request: Request, env: PagesEnv, person: Person): Promise<Response> {
  const url = new URL(request.url), method = request.method;
  if (request.headers.get("sec-fetch-site") === "cross-site") return err(403, "cross_site", "Cross-site request refused.");
  const parts = url.pathname.slice(STUDIO_PAGES.length).replace(/^\//, "").split("/").filter(Boolean);
  if (parts.length === 0) {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET.", {}, { allow: "GET" });
    const own = (await store(env).pageDocs(person.id)) as PageRow[];
    const ctx: { a?: Scope; t?: Tree } = {};
    const out = [];
    for (const d of own) out.push({ ...(await docView(env, d, false)), role: "owner" });
    ctx.a = await scopeFor(env, person);
    // Page docs of other accounts reach this person through a folder share, or one by one through a project share
    // (item shares), including page docs that sit in no folder.
    if (ctx.a.shares.size || ctx.a.items?.size) {
      for (const d of (await store(env).pageDocsOthers(person.id)) as PageRow[]) {
        const role = await roleFor(env, person, d, ctx);
        if (role) { const v = await docView(env, d, false); out.push({ ...v, linked_documents: [], role }); }
      }
    }
    return json({ page_docs: out });
  }
  const id = parts[0]!;
  const doc = (DOC_ID.test(id) ? await store(env).pageDocAny(id) : null) as PageRow | null;
  const role = doc ? await roleFor(env, person, doc, {}) : null;
  if (!doc || !role) return err(404, "not_found", "No such page doc.");
  if (parts.length === 1 && method === "GET") return json({ page_doc: { ...(await docView(env, doc, true)), role } });
  if (parts.length !== 2 || method !== "POST") return err(405, "method_not_allowed", "Use POST.", {}, { allow: "POST" });
  if (request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  const action = parts[1];
  if (action === "open") {
    if (doc.state !== "present") return err(409, "in_trash", "This page doc is in Trash. Restore it to open it.");
    let path: string | null = null;
    try { const b = await request.json() as { path?: unknown }; if (typeof b?.path === "string") path = b.path; } catch { /* no body */ }
    const view = await store(env).pageViewMint(doc.id, doc.revision, PAGE_LIMITS.viewTtlMs);
    const start = path && !("error" in checkPath(path)) ? path : doc.entry;
    return json({ url: `${PAGE_VIEW}${view.token}/${start.split("/").map(encodeURIComponent).join("/")}`, root: `${PAGE_VIEW}${view.token}/`, expires_at: iso(view.expires_at), revision: doc.revision, name: doc.name, role });
  }
  if (action === "trash" || action === "restore") {
    if (role !== "owner") return err(403, "reviewer", "Only the page doc's owner can move it to Trash or restore it.");
    const r = await store(env).pageSetState(person.id, doc.id, action === "trash" ? "in_trash" : "present");
    if (r === "name_taken") return err(409, "name_taken", "Another page doc already has this name, so it can't be restored. Rename that one first.");
    return json({ id: doc.id, state: action === "trash" ? "in_trash" : "present" });
  }
  return err(404, "not_found", "Unknown path.");
}

// ---------------------------------------------------------------------------------------------------------------
// Serving a stored page doc to the app's viewer: sandboxed, links kept inside the doc.

const VIEW_CSP = [
  // allow-modals: lets the page open the browser print dialog for Download PDF (still no same-origin, popups or downloads).
  "sandbox allow-scripts allow-fullscreen allow-modals",
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "media-src 'self' data: blob:", "font-src 'self' data:",
  "connect-src 'self' data: blob:", "worker-src 'self' blob:", "frame-src 'self'", "object-src 'none'",
  "form-action 'none'", "base-uri 'self'", "frame-ancestors 'self'",
].join("; ");
const viewHeaders = (type: string, html: boolean): Record<string, string> => ({
  "content-type": type, "content-security-policy": VIEW_CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "cache-control": html ? "no-store" : "private, max-age=600", "access-control-allow-origin": "*", "x-robots-tag": "noindex, nofollow", "content-disposition": "inline",
});

const absPrefix = (prefix: string, v: string) => (v.startsWith("/") && !v.startsWith("//") && !v.startsWith(prefix + "/") ? prefix + v : v);
const cssRewrite = (prefix: string, text: string) => text.replace(/url\(\s*(["']?)(\/(?!\/)[^"')]*)\1\s*\)/g, (_m, q: string, v: string) => `url(${q}${absPrefix(prefix, v)}${q})`)
  .replace(/@import\s+(["'])(\/(?!\/)[^"']*)\1/g, (_m, q: string, v: string) => `@import ${q}${absPrefix(prefix, v)}${q}`);

/** Runs first in every stored page: keeps root-absolute addresses made at run time inside the page doc. */
const shim = (prefix: string) => `<script>(function(){var P=${JSON.stringify(prefix)};var H=location.protocol+"//"+location.host;
try{window.localStorage}catch(e){try{var mk=function(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};Object.defineProperty(window,"localStorage",{value:mk(),configurable:true});Object.defineProperty(window,"sessionStorage",{value:mk(),configurable:true})}catch(e2){}}
function fx(u){if(typeof u!=="string")return u;if(u.indexOf(H+"/")===0&&u.indexOf(H+P+"/")!==0)return H+P+u.slice(H.length);if(u.charAt(0)==="/"&&u.charAt(1)!=="/"&&u.indexOf(P+"/")!==0)return P+u;return u}
var F=window.fetch;if(F)window.fetch=function(i,o){if(typeof i==="string")i=fx(i);else if(i&&typeof URL!=="undefined"&&i instanceof URL)i=fx(i.href);return F.call(this,i,o)};
var O=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=fx(typeof u==="string"?u:String(u));return O.apply(this,arguments)};
var S=Element.prototype.setAttribute;var A={href:1,src:1,poster:1,data:1};Element.prototype.setAttribute=function(n,v){if(A[String(n).toLowerCase()])v=fx(String(v));return S.call(this,n,v)};
[["HTMLImageElement","src"],["HTMLScriptElement","src"],["HTMLSourceElement","src"],["HTMLMediaElement","src"],["HTMLIFrameElement","src"],["HTMLAnchorElement","href"],["HTMLLinkElement","href"],["HTMLVideoElement","poster"]].forEach(function(p){var C=window[p[0]];if(!C)return;var d=Object.getOwnPropertyDescriptor(C.prototype,p[1]);if(!d||!d.set)return;Object.defineProperty(C.prototype,p[1],{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){d.set.call(this,fx(String(v)))}})});
function fixEl(e){if(!e||e.nodeType!==1)return;for(var k in A){var v=e.getAttribute&&e.getAttribute(k);if(v&&v.charAt(0)==="/"&&v.charAt(1)!=="/"&&v.indexOf(P+"/")!==0)S.call(e,k,P+v)}}
new MutationObserver(function(ms){ms.forEach(function(m){if(m.type==="attributes")fixEl(m.target);else m.addedNodes.forEach(function(n){fixEl(n);if(n.querySelectorAll)n.querySelectorAll("[href],[src],[poster],[data]").forEach(fixEl)})})}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["href","src","poster","data"]});
document.addEventListener("click",function(ev){var a=ev.target&&ev.target.closest?ev.target.closest("a[href]"):null;if(!a)return;var h=a.getAttribute("href");if(h&&h.charAt(0)==="/"&&h.charAt(1)!=="/"&&h.indexOf(P+"/")!==0){ev.preventDefault();location.href=P+h}},true);
try{var rel=function(){var p=location.pathname;return p.indexOf(P+"/")===0?p.slice(P.length+1):(p===P||p===P+"/"?"":"");};var send=function(){if(!window.parent||window.parent===window)return;window.parent.postMessage({source:"cadsi-page-place",path:rel(),hash:location.hash||"",x:window.scrollX||0,y:window.scrollY||0},"*")};window.addEventListener("message",function(ev){var d=ev.data;if(!d||d.source!=="cadsi-page-place"||d.action!=="restore")return;var want=typeof d.path==="string"?d.path.replace(/^\\/+/,""):"";if(!want||want.length>1024||want.split("/").indexOf("..")>=0||/studio\\/page-view/i.test(want))want="";if(want&&want!==rel()){location.replace(P+"/"+want+(typeof d.hash==="string"&&d.hash.charAt(0)==="#"?d.hash:""));return}if(typeof d.x==="number"||typeof d.y==="number")window.scrollTo(d.x||0,d.y||0);send()});window.addEventListener("scroll",send,{passive:true});window.addEventListener("hashchange",send);window.addEventListener("load",send);send()}catch(e){}
})();</script>`;

/** Injected into every stored page shown in the app: follows the app light/dark theme and keeps text readable (WCAG AA). */
const VIEWER_HELPER = "<script>\n/* CAD SI stored-page viewer helper (injected when the page is served; the stored files are not changed).\n   1. Follows the app's light/dark theme: data-theme on <html>, set from the view address (?cadsi_theme=), window.name\n      across in-page navigation, and live by postMessage from the app.\n   2. Contrast guard: any visible text below WCAG AA against the background actually painted behind it gets a readable\n      colour (its own hue kept, darkened or lightened only as far as needed). Re-runs on theme change and DOM changes. */\n(function () {\n  var doc = document, root = doc.documentElement;\n  var theme = null;\n  function valid(t) { return t === \"light\" || t === \"dark\"; }\n  function fromName() { var m = /(?:^|;)cadsi_theme=(light|dark)(?:;|$)/.exec(window.name || \"\"); return m ? m[1] : null; }\n  function fromUrl() { try { var m = /[?&]cadsi_theme=(light|dark)(?:&|$)/.exec(location.search); return m ? m[1] : null; } catch (e) { return null; } }\n  function remember(t) { try { var n = (window.name || \"\").replace(/(?:^|;)cadsi_theme=(?:light|dark)(?=;|$)/g, \"\").replace(/^;|;$/g, \"\"); window.name = (n ? n + \";\" : \"\") + \"cadsi_theme=\" + t; } catch (e) {} }\n  function setTheme(t) {\n    if (!valid(t)) return;\n    theme = t; remember(t);\n    if (root && root.getAttribute(\"data-theme\") !== t) root.setAttribute(\"data-theme\", t);\n    schedule();\n  }\n  window.addEventListener(\"message\", function (ev) {\n    var d = ev.data;\n    if (!d || d.source !== \"cadsi-theme\" || ev.source !== window.parent) return;\n    setTheme(d.theme);\n  });\n\n  var cv = doc.createElement(\"canvas\"); cv.width = cv.height = 1;\n  var cx = cv.getContext(\"2d\", { willReadFrequently: true });\n  var cache = {};\n  function parse(s) {\n    if (!s || s === \"transparent\") return { r: 0, g: 0, b: 0, a: 0 };\n    if (cache[s]) return cache[s];\n    var m = /^rgba?\\(([^)]+)\\)$/.exec(s), c;\n    if (m) { var p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(parseFloat); c = { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }\n    else { cx.clearRect(0, 0, 1, 1); cx.fillStyle = \"#000\"; cx.fillStyle = s; cx.fillRect(0, 0, 1, 1); var d = cx.getImageData(0, 0, 1, 1).data; c = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; }\n    cache[s] = c; return c;\n  }\n  function over(t, b) {\n    var a = t.a + b.a * (1 - t.a); if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };\n    return { r: (t.r * t.a + b.r * b.a * (1 - t.a)) / a, g: (t.g * t.a + b.g * b.a * (1 - t.a)) / a, b: (t.b * t.a + b.b * b.a * (1 - t.a)) / a, a: a };\n  }\n  function lum(c) { function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); } return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); }\n  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }\n  function hex(c) { function h(v) { v = Math.max(0, Math.min(255, Math.round(v))); return (v < 16 ? \"0\" : \"\") + v.toString(16); } return \"#\" + h(c.r) + h(c.g) + h(c.b); }\n  function hsl(c) {\n    var r = c.r / 255, g = c.g / 255, b = c.b / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, h = 0, s = 0;\n    if (mx !== mn) { var d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);\n      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }\n    return { h: h, s: s, l: l };\n  }\n  function fromHsl(h, s, l) {\n    function f(p, q, t) { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; }\n    if (s === 0) return { r: l * 255, g: l * 255, b: l * 255, a: 1 };\n    var q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;\n    return { r: f(p, q, h + 1 / 3) * 255, g: f(p, q, h) * 255, b: f(p, q, h - 1 / 3) * 255, a: 1 };\n  }\n  function backdrop(el) {\n    var layers = [], stops = [], unknownImg = false;\n    for (var e = el; e && e.nodeType === 1; e = e.parentElement) {\n      var cs = getComputedStyle(e);\n      var bi = cs.backgroundImage;\n      if (bi && bi !== \"none\") {\n        if (/gradient\\(/.test(bi) && !/url\\(/.test(bi)) {\n          var cols = bi.match(/rgba?\\([^)]*\\)|#[0-9a-f]{3,8}\\b/gi) || [];\n          for (var k = 0; k < cols.length; k++) stops.push(parse(cols[k]));\n        } else unknownImg = true;\n      }\n      var c = parse(cs.backgroundColor);\n      if (c.a > 0) { layers.push(c); if (c.a >= 0.999) break; }\n      if (e === root) break;\n    }\n    function flat(extra) {\n      var acc = { r: 0, g: 0, b: 0, a: 0 };\n      if (extra) acc = over(acc, extra);\n      for (var i = 0; i < layers.length; i++) { acc = over(acc, layers[i]); if (acc.a >= 0.999) break; }\n      if (acc.a < 0.999) acc = over(acc, { r: 255, g: 255, b: 255, a: 1 });\n      return acc;\n    }\n    var base = flat(null), cands = [base];\n    for (var j = 0; j < stops.length; j++) if (stops[j].a > 0) cands.push(flat(stops[j]));\n    return { base: base, cands: cands, unknownImg: unknownImg };\n  }\n  function worst(fg, bd) { var w = Infinity; for (var i = 0; i < bd.cands.length; i++) w = Math.min(w, ratio(over(fg, bd.cands[i]), bd.cands[i])); return w; }\n  function opacityOf(el) { var o = 1; for (var e = el; e && e.nodeType === 1; e = e.parentElement) { var v = parseFloat(getComputedStyle(e).opacity); if (!isNaN(v)) o *= v; } return o; }\n  function pick(fg, bd, need) {\n    var h = hsl(fg), best = null;\n    var dirs = lum(bd.base) > 0.18 ? [-1, 1] : [1, -1];\n    for (var d = 0; d < 2; d++) {\n      var dir = dirs[d];\n      for (var step = 1; step <= 50; step++) {\n        var l = h.l + dir * step * 0.02;\n        if (l < 0 || l > 1) break;\n        var c = fromHsl(h.h, h.s, l);\n        if (worst(c, bd) >= need) { best = c; break; }\n      }\n      if (best) break;\n      var ex = fromHsl(h.h, h.s, dir < 0 ? 0 : 1);\n      if (worst(ex, bd) >= need) { best = ex; break; }\n    }\n    if (!best) { var blk = { r: 17, g: 17, b: 17, a: 1 }, wht = { r: 255, g: 255, b: 255, a: 1 }; best = worst(blk, bd) >= worst(wht, bd) ? blk : wht; }\n    return best;\n  }\n  var fixed = [];\n  function restore() {\n    for (var i = 0; i < fixed.length; i++) { var f = fixed[i]; if (f.v) f.el.style.setProperty(\"color\", f.v, f.p); else f.el.style.removeProperty(\"color\"); if (f.fill) f.el.style.removeProperty(\"-webkit-text-fill-color\"); }\n    fixed = [];\n  }\n  var SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|CANVAS|OPTION|TITLE|IFRAME|VIDEO|AUDIO|IMG|OBJECT|EMBED)$/;\n  function run() {\n    if (!doc.body) return;\n    restore();\n    var walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT), hosts = [], seen = typeof Set === \"function\" ? new Set() : null, n;\n    while ((n = walker.nextNode())) {\n      if (!n.nodeValue || !/\\S/.test(n.nodeValue)) continue;\n      var el = n.parentElement; if (!el) continue;\n      if (seen) { if (seen.has(el)) continue; seen.add(el); }\n      hosts.push(el);\n    }\n    var todo = [];\n    for (var i = 0; i < hosts.length; i++) {\n      var e = hosts[i];\n      if (SKIP.test(e.tagName.toUpperCase()) || (e.closest && e.closest(\"svg\"))) continue;\n      var cs = getComputedStyle(e);\n      if (cs.display === \"none\" || cs.visibility === \"hidden\") continue;\n      var rect = e.getBoundingClientRect(); if (rect.width === 0 && rect.height === 0) continue;\n      var fillDiff = cs.webkitTextFillColor && cs.webkitTextFillColor !== cs.color;\n      if (cs.webkitTextFillColor === \"rgba(0, 0, 0, 0)\") continue;\n      var fg = parse(fillDiff ? cs.webkitTextFillColor : cs.color);\n      if (fg.a === 0) continue;\n      var op = opacityOf(e); if (op === 0) continue;\n      var bd = backdrop(e); if (bd.unknownImg) continue;\n      var fgo = { r: fg.r, g: fg.g, b: fg.b, a: fg.a * op };\n      var size = parseFloat(cs.fontSize) || 16, bold = (parseInt(cs.fontWeight, 10) || 400) >= 700;\n      var need = (size >= 24 || (bold && size >= 18.66)) ? 3 : 4.5;\n      if (worst(fgo, bd) + 0.005 < need) todo.push({ el: e, c: pick(fg, bd, need + 0.1), fill: !!fillDiff });\n    }\n    for (var j = 0; j < todo.length; j++) {\n      var t = todo[j];\n      fixed.push({ el: t.el, v: t.el.style.getPropertyValue(\"color\"), p: t.el.style.getPropertyPriority(\"color\"), fill: t.fill });\n      t.el.style.setProperty(\"color\", hex(t.c), \"important\");\n      if (t.fill) t.el.style.setProperty(\"-webkit-text-fill-color\", hex(t.c), \"important\");\n    }\n  }\n  var timer = 0;\n  function schedule() { if (timer) return; timer = setTimeout(function () { timer = 0; try { run(); } catch (e) {} }, 60); }\n  function startWatch() {\n    schedule();\n    try { new MutationObserver(function () { schedule(); }).observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [\"class\", \"hidden\", \"open\", \"data-theme\", \"aria-expanded\", \"checked\"] }); } catch (e) {}\n    window.addEventListener(\"load\", schedule);\n    doc.addEventListener(\"transitionend\", schedule, true);\n    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(schedule);\n    [\"click\", \"change\", \"input\"].forEach(function (ev) { doc.addEventListener(ev, schedule, true); });\n    try { new MutationObserver(function () { if (theme && root.getAttribute(\"data-theme\") !== theme) root.setAttribute(\"data-theme\", theme); }).observe(root, { attributes: true, attributeFilter: [\"data-theme\"] }); } catch (e) {}\n  }\n  function boot() {\n    root = doc.documentElement;\n    var start = fromUrl() || fromName();\n    if (start) { theme = start; remember(start); if (root.getAttribute(\"data-theme\") !== start) root.setAttribute(\"data-theme\", start); }\n    if (doc.readyState === \"loading\") doc.addEventListener(\"DOMContentLoaded\", startWatch); else startWatch();\n    try { if (window.parent && window.parent !== window) window.parent.postMessage({ source: \"cadsi-theme\", ready: true }, \"*\"); } catch (e) {}\n  }\n  if (doc.documentElement) boot(); else { var w = setInterval(function () { if (doc.documentElement) { clearInterval(w); boot(); } }, 1); }\n})();\n</script>";

/** Injected into every stored page shown in the app: Download PDF (client-side print-to-PDF, approved Dec 14 2026 as the
 *  one exception to exports being off; no server export route). */
const PRINT_HELPER = "<script>\n/* CAD SI Download PDF helper (injected when a stored page is served; the stored files are not changed).\n   The app's Docs viewer posts { source: 'cadsi-print', title } and this page prepares itself for printing and calls\n   window.print(): the browser's print dialog then offers \"Save as PDF\". Nothing is sent to or made by the server.\n   Before printing: the page switches to its light theme, closed sections open and \"show all rows\" tables expand (as the\n   earlier PDF rendering did), lazy images load. The print CSS hides the site header, menus and controls, keeps the\n   CONFIDENTIAL banner, keeps table rows whole, repeats table headers and puts the page title, the date and\n   \"Page N of M\" in the page margin. Afterwards the page goes back to how the viewer had it. */\n(function () {\n  if (window.parent === window) return;\n  var CSS = [\n    '@media print {',\n    '  html, body { background: #fff !important; color: #111 !important; color-scheme: light !important; }',\n    '  header, nav, nav[aria-label=\"Primary\"], .nav-root, .nav-panel, .more-tools, .stick, .navbar,',\n    '  .sysbar, button, input, select, textarea, .tcol-btn, .page-tools, a.to-top, #lb, .lb-help,',\n    '  .sheetshow, details.more > summary .more-btn { display: none !important; }',\n    '  .banner { display: block !important; visibility: visible !important; background: #fff !important; color: #000 !important;',\n    '            border: 2px solid #000 !important; font-weight: 700 !important; font-size: 10.5pt !important; margin: 0 0 .3rem !important; }',\n    '  main { max-width: none !important; overflow: visible !important; padding: 0 !important; font-size: 9.5pt; }',\n    '  body { font-family: \"Inter Variable\", system-ui, -apple-system, \"Segoe UI\", Roboto, Arial, sans-serif; }',\n    '  table { width: 100% !important; max-width: 100% !important; table-layout: auto; border-collapse: collapse;',\n    '          display: table !important; overflow: visible !important; font-size: 7.6pt !important; }',\n    '  th, td { padding: 3px 4px !important; vertical-align: top; overflow-wrap: break-word !important; word-break: normal; hyphens: manual; }',\n    '  code { overflow-wrap: anywhere; }',\n    '  thead { display: table-header-group !important; }',\n    '  tfoot { display: table-footer-group !important; }',\n    '  tr, img, figure, svg, details.more { break-inside: avoid; page-break-inside: avoid; }',\n    '  h1, h2, h3, h4, summary { break-after: avoid; page-break-after: avoid; }',\n    '  h2, h3 { break-inside: avoid; }',\n    '  table.tcol tbody tr { display: table-row !important; }',\n    '  table.req-t td:nth-child(1) strong { white-space: nowrap; }',\n    '  details.req-grp > summary::before { display: none !important; }',\n    '  details > summary { list-style: none; }',\n    '  a { color: #0B3D75 !important; text-decoration: none !important; }',\n    '  .card { break-inside: avoid; margin: .3rem 0 .5rem !important; }',\n    '  table.tcol { width: 62% !important; font-size: 8pt !important; }',\n    '  table.tcol th, table.tcol td { padding: 2px 5px !important; }',\n    '  main > table:not(.req-t):not(.tcol) { font-size: 8.5pt !important; }',\n    '  li:empty { display: none !important; }',\n    '  main h1 { margin: .3rem 0 .5rem !important; }',\n    '  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }',\n    '  [data-cadsi-print-scroll] { overflow: visible !important; max-height: none !important; }',\n    '  /* design docs pages are dark by default: light paper, dark text, light panels */',\n    '  body *:not(img):not(svg):not(svg *):not(video):not(canvas) { background-color: transparent !important; background-image: none !important; color: #111 !important; border-color: #999 !important; box-shadow: none !important; }',\n    '  body a, body a * { color: #0B3D75 !important; }',\n    '  .banner, .banner * { color: #000 !important; }',\n    '}'\n  ].join('\\n');\n  var busy = false, saved = null;\n  function q(s) { return '\"' + String(s).replace(/\\\\/g, '\\\\\\\\').replace(/\"/g, '\\\\\"').replace(/[\\n\\r\\f]/g, ' ') + '\"'; }\n  function pageCss(title) {\n    var date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });\n    var f = ' font: 8pt Arial, Helvetica, sans-serif; color: #444;';\n    return '@page { size: letter; margin: 0.6in 0.6in 0.7in 0.6in;'\n      + ' @bottom-left { content: ' + q(title) + ';' + f + ' }'\n      + ' @bottom-center { content: ' + q(date) + ';' + f + ' }'\n      + ' @bottom-right { content: \"Page \" counter(page) \" of \" counter(pages);' + f + ' } }';\n  }\n  function docTitle(fallback) {\n    var h = document.querySelector('main h1') || document.querySelector('h1');\n    var t = (document.title || '').trim() || (h && h.textContent || '').trim() || String(fallback || '').trim() || 'Docs';\n    t = t.replace(/\\s+/g, ' ');\n    if (t.length > 110) t = t.slice(0, 107) + '...';\n    var banner = document.querySelector('.banner');\n    if (banner && /confidential/i.test(banner.textContent || '') && !/confidential/i.test(t)) t += ' (CONFIDENTIAL)';\n    return t;\n  }\n  function prepare(fallback) {\n    var root = document.documentElement;\n    saved = { theme: root.getAttribute('data-theme'), details: [], tcol: [], lazy: [], scroll: [] };\n    if (saved.theme !== 'light') root.setAttribute('data-theme', 'light');\n    Array.prototype.forEach.call(document.querySelectorAll('details:not([open])'), function (d) { saved.details.push(d); d.open = true; });\n    Array.prototype.forEach.call(document.querySelectorAll('table.tcol:not(.t-open)'), function (t) { saved.tcol.push(t); t.classList.add('t-open'); });\n    Array.prototype.forEach.call(document.querySelectorAll('img[loading=\"lazy\"]'), function (i) { saved.lazy.push(i); i.loading = 'eager'; });\n    // Boxes that scroll on screen would be cut off on paper: let them show everything.\n    Array.prototype.forEach.call(document.querySelectorAll('main *'), function (el) {\n      if (el.scrollHeight > el.clientHeight + 4 || el.scrollWidth > el.clientWidth + 4) {\n        var o = getComputedStyle(el);\n        if (/auto|scroll/.test(o.overflowY + o.overflowX)) { el.setAttribute('data-cadsi-print-scroll', ''); saved.scroll.push(el); }\n      }\n    });\n    var st = document.createElement('style');\n    st.id = 'cadsi-print-css';\n    st.textContent = CSS + '\\n' + pageCss(docTitle(fallback));\n    (document.head || root).appendChild(st);\n  }\n  function restore() {\n    if (!saved) return;\n    var st = document.getElementById('cadsi-print-css'); if (st && st.parentNode) st.parentNode.removeChild(st);\n    saved.details.forEach(function (d) { d.open = false; });\n    saved.tcol.forEach(function (t) { t.classList.remove('t-open'); });\n    saved.lazy.forEach(function (i) { i.loading = 'lazy'; });\n    saved.scroll.forEach(function (el) { el.removeAttribute('data-cadsi-print-scroll'); });\n    var root = document.documentElement;\n    if (saved.theme === null) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', saved.theme);\n    saved = null; busy = false;\n    try { window.parent.postMessage({ source: 'cadsi-print', done: true }, '*'); } catch (e) {}\n  }\n  function waitForContent() {\n    var imgs = Array.prototype.slice.call(document.images).filter(function (i) { return !i.complete; });\n    var loaded = Promise.all(imgs.map(function (i) { return new Promise(function (r) { i.onload = i.onerror = r; }); }));\n    var fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();\n    var timeout = new Promise(function (r) { setTimeout(r, 4000); });\n    // Let the theme and contrast helper settle after the switch to light.\n    var settle = new Promise(function (r) { setTimeout(r, 250); });\n    return Promise.race([Promise.all([loaded, fonts, settle]), timeout]);\n  }\n  window.addEventListener('message', function (ev) {\n    var d = ev.data;\n    if (!d || d.source !== 'cadsi-print' || d.done || ev.source !== window.parent || busy) return;\n    busy = true;\n    try { prepare(d.title); } catch (e) { busy = false; return; }\n    waitForContent().then(function () {\n      window.addEventListener('afterprint', restore, { once: true });\n      try { window.print(); } catch (e) { restore(); }\n    });\n  });\n})();\n</script>";

/** Design docs pages (/v1/documents/<id>/docs/site/*.html) shown in the app's docs view: the same Download PDF print
 *  helper as stored pages, plus a small helper that reports the page and scroll to the app, so the docs frame can stay
 *  sandboxed without same-origin. The pages' own CSP allows no scripts; the served copy allows this inline helper only. */
const DOCS_SITE_HELPER = "<script>\n/* CAD SI design docs helper (added by the Worker when a docs page is served to the app; the stored site is not changed).\n   The docs frame is sandboxed without same-origin, so the app can't read it. This script does what the app used to do\n   by reading the frame: marks the page as embedded, tells the app which page is showing and where it is scrolled\n   ({ source: 'cadsi-docs-place' }), restores a scroll position the app sends, and stops links that leave the site. */\n(function () {\n  if (window.parent === window) return;\n  var root = document.documentElement;\n  function embed() { if (!root.classList.contains('embed')) root.classList.add('embed'); }\n  embed();\n  function node() { var m = /\\/docs\\/site\\/([^\\/?#]+)\\.html$/.exec(location.pathname); return m ? m[1] : null; }\n  function send() {\n    try { window.parent.postMessage({ source: 'cadsi-docs-place', node: node(), path: location.pathname, x: window.scrollX || 0, y: window.scrollY || 0 }, '*'); } catch (e) {}\n  }\n  window.addEventListener('scroll', send, { passive: true });\n  window.addEventListener('message', function (ev) {\n    var d = ev.data;\n    if (!d || d.source !== 'cadsi-docs-place' || ev.source !== window.parent) return;\n    if (d.action === 'restore') { window.scrollTo(Number(d.x) || 0, Number(d.y) || 0); send(); }\n  });\n  document.addEventListener('click', function (ev) {\n    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;\n    if (!a) return;\n    try { if (new URL(a.href, location.href).origin !== new URL(location.href).origin) ev.preventDefault(); } catch (e) {}\n  }, true);\n  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { embed(); send(); });\n  window.addEventListener('load', function () { embed(); send(); });\n  send();\n})();\n</script>";
const DOCS_SITE_CSP = "sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
export const isDocsSiteHtml = (p: string) => /^\/v1\/documents\/[^/]+\/docs\/site\/(?:.*\.html)?$/.test(p);
export function rewriteDocsSite(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("content-security-policy", DOCS_SITE_CSP);
  headers.delete("content-length");
  headers.delete("etag");
  const rewriter = new HTMLRewriter().on("head", { element(el) { el.prepend(DOCS_SITE_HELPER + PRINT_HELPER, { html: true }); } });
  return rewriter.transform(new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
}

function rewriteHtml(prefix: string, body: ReadableStream, type: string, theme: "light" | "dark" | null = null): Response {
  const attr = (name: string) => ({ element(el: Element) { const v = el.getAttribute(name); if (v) { const n = absPrefix(prefix, v.trim()); if (n !== v.trim()) el.setAttribute(name, n); } } });
  let map = "", css = "";
  const rewriter = new HTMLRewriter()
    .on("head", { element(el) { el.prepend(shim(prefix) + VIEWER_HELPER + PRINT_HELPER, { html: true }); } })
    .on("html", { element(el) { if (theme && !el.hasAttribute("data-theme")) el.setAttribute("data-theme", theme); } })
    .on("[href]", attr("href")).on("[src]", attr("src")).on("[poster]", attr("poster")).on("object[data]", attr("data")).on("[data-src]", attr("data-src"))
    .on("[srcset]", { element(el) { const v = el.getAttribute("srcset"); if (v) el.setAttribute("srcset", v.split(",").map((p) => { const s = p.trim().split(/\s+/); s[0] = absPrefix(prefix, s[0] ?? ""); return s.join(" "); }).join(", ")); } })
    .on("[style]", { element(el) { const v = el.getAttribute("style"); if (v && /url\(|@import/.test(v)) el.setAttribute("style", cssRewrite(prefix, v)); } })
    .on('script[type="importmap"]', { text(t) {
      map += t.text; t.remove();
      if (t.lastInTextNode) {
        let out = map;
        try {
          const m = JSON.parse(map) as { imports?: Record<string, string>; scopes?: Record<string, Record<string, string>> };
          const fix = (o?: Record<string, string>) => { if (o) for (const k of Object.keys(o)) if (typeof o[k] === "string") o[k] = absPrefix(prefix, o[k]!); };
          fix(m.imports); for (const s of Object.values(m.scopes ?? {})) fix(s);
          out = JSON.stringify(m);
        } catch { /* left as written */ }
        t.after(out, { html: true }); map = "";
      }
    } })
    .on("style", { text(t) { css += t.text; t.remove(); if (t.lastInTextNode) { t.after(cssRewrite(prefix, css), { html: true }); css = ""; } } });
  return rewriter.transform(new Response(body, { headers: viewHeaders(type, true) }));
}

export async function handlePageView(request: Request, env: PagesEnv): Promise<Response> {
  const method = request.method;
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, HEAD", "access-control-allow-headers": "range", "cache-control": "no-store" } });
  if (method !== "GET" && method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const rest = url.pathname.slice(PAGE_VIEW.length);
  const slash = rest.indexOf("/");
  const token = slash < 0 ? rest : rest.slice(0, slash);
  const gone = () => new Response("This page view has expired or isn't available. Open the doc again in CAD SI.", { status: 401, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": "sandbox; default-src 'none'" } });
  const view = (await store(env).pageViewCheck(token)) as { doc_id: string; revision: number; entry: string; redirects: Record<string, string> } | null;
  if (!view) return gone();
  const prefix = PAGE_VIEW + token;
  if (slash < 0) return Response.redirect(new URL(`${prefix}/${view.entry}`, url).toString(), 302);
  const rawPath = rest.slice(slash + 1);
  let decoded: string;
  try { decoded = decodeURIComponent(rawPath); } catch { return gone(); }
  const doc = (await store(env).pageDocAny(view.doc_id)) as PageRow | null;
  if (!doc) return gone();
  const fileOf = (p: string) => store(env).pageFile(view.doc_id, view.revision, p);
  // The same rules as the check: exact, then .html, then /index.html, then _redirects. A folder index is served at
  // "<folder>/" so the page's own relative links resolve.
  let f = decoded === "" ? (await fileOf("index.html")) ?? (await fileOf(view.entry)) : await fileOf(decoded);
  if (!f) {
    const n = normalize(decoded);
    if (n !== null) {
      if (!decoded.endsWith("/") && n && await fileOf(n + "/index.html")) return Response.redirect(new URL(`${prefix}/${rawPath}/${url.search}`, url).toString(), 302);
      const cand = decoded.endsWith("/") ? [n.replace(/\/$/, "") + "/index.html", n + "index.html"] : [n + ".html"];
      for (const c of cand) { f = await fileOf(c.replace(/^\//, "")); if (f) break; }
      if (!f) {
        const to = view.redirects["/" + n] ?? view.redirects["/" + n + "/"] ?? view.redirects["/" + n.replace(/\/$/, "")];
        if (to !== undefined) return Response.redirect(new URL(`${prefix}${to.startsWith("/") ? to : "/" + to}`, url).toString(), 302);
      }
    }
  }
  if (!f) return new Response("Not in this page doc.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": VIEW_CSP } });
  const key = blobKey(doc.account_id, f.sha256);
  const html = isHtml(f.path), css = ext(f.path) === "css";
  if (method === "HEAD") return new Response(null, { headers: { ...viewHeaders(f.content_type, html), "content-length": String(f.size), "accept-ranges": "bytes" } });
  if (html || css) {
    const o = await env.DATA.get(key);
    if (!o) return gone();
    if (css) return new Response(cssRewrite(prefix, await o.text()), { headers: viewHeaders(f.content_type, false) });
    const want = url.searchParams.get("cadsi_theme");
    return rewriteHtml(prefix, o.body, f.content_type, want === "light" || want === "dark" ? want : null);
  }
  const range = request.headers.get("range");
  const o = await env.DATA.get(key, range ? { range: request.headers } : {});
  if (!o) return gone();
  const headers: Record<string, string> = { ...viewHeaders(f.content_type, false), "accept-ranges": "bytes", etag: `"${f.sha256}"` };
  const r = (o as R2ObjectBody).range as { offset?: number; length?: number; suffix?: number } | undefined;
  if (range && r && (r.offset !== undefined || r.suffix !== undefined)) {
    const offset = r.offset ?? Math.max(0, f.size - (r.suffix ?? 0));
    const length = r.length ?? f.size - offset;
    headers["content-range"] = `bytes ${offset}-${offset + length - 1}/${f.size}`;
    headers["content-length"] = String(length);
    return new Response((o as R2ObjectBody).body, { status: 206, headers });
  }
  headers["content-length"] = String(f.size);
  return new Response((o as R2ObjectBody).body, { headers });
}
