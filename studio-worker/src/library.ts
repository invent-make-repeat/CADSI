// Agent library API: a per-account file library in R2, reached only with an agent token (Authorization: Bearer cadsi_ag_...).
//
// - The file routes (list, GET/HEAD/PUT/DELETE of files) never start or reach the CAD container: they touch only env.AUTH
//   (AuthStore DO) and env.DATA (R2). The document routes (src/library-docs.ts) answer from the Worker's records and do not
//   wake CAD either, EXCEPT these, which reach the CAD server (and so wake it) and say so in their replies: documents?refresh=1,
//   documents/folders, documents/<id>?refresh=1, documents/<id>/source, documents/<id>/rename|move|revisions, DELETE
//   documents/<id>, POST documents (create from Design/Part source), absorb, and links/resolve. Uploading a file never absorbs it: a STEP file waits for the signed-in person's library sync, and Design/Part source waits for the agent's POST absorb;
//   the PUT reply's `absorb` receipt says pending vs absorbed from the Worker's records.
// - Runs BEFORE the session check (index.ts), so it must answer every path under AGENT_PREFIX itself:
//   no valid agent token means 401, never a fall-through to the web app or the CAD server.
// - Every R2 key is LIBRARY_ROOT + <account id from the token> + "/" + <validated relative path>. The account id never
//   comes from the request, and the CAD workspace prefix (cadsi/data/) is never read, written or listed.
// - Files live outside the CAD workspace on purpose: the CAD container's sync deletes cadsi/data/ keys it doesn't know.
import { authoredCad, botAuthor } from "./doc-author";
import type { AuthEnv } from "./auth";
import { store } from "./auth";
import { cadView, syncLibraryToCad, type LibraryCadEnv } from "./library-cad";
import { absorbReceipt, handleAgentAbsorb, handleAgentDocuments, handleAgentLinks } from "./library-docs";
import { handleMaterials } from "./library-material";
import { PAGES, handleAgentPages, type PagesEnv } from "./pages";
import { INVALID_CLASS, readLevel } from "./doc-class";
import { handleAgentAssistant, isAssistantPath, type AssistantEnv } from "./agent-assistant";
import { handleAgentFeedback, isAgentFeedbackPath } from "./feedback";

export interface LibraryEnv extends AuthEnv { DATA: R2Bucket }

export const AGENT_PREFIX = "/api/v1/agent";
export const LIBRARY_ROOT = "cadsi/libraries/";
const FILES = AGENT_PREFIX + "/library/files/";
const DOCUMENTS = AGENT_PREFIX + "/library/documents";
export const LIBRARY_LIMITS = {
  maxFileBytes: 32 * 1024 * 1024,
  maxFiles: 5000,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxPathChars: 512,
  maxSegmentChars: 128,
  maxDepth: 16,
} as const;

export const isAgentPath = (path: string) => path === AGENT_PREFIX || path.startsWith(AGENT_PREFIX + "/");

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const err = (status: number, code: string, message: string, headers: HeadersInit = {}) => json({ detail: { code, message } }, status, headers);
const invalidToken = () => err(401, "invalid_token", "A valid CAD SI agent token is required.",
  { "www-authenticate": 'Bearer realm="cadsi", error="invalid_token"' });

const ACCOUNT_ID = /^acct_[0-9a-f]{32}$/;
const SEGMENT = /^[A-Za-z0-9 ._()+,=@~-]+$/;

/**
 * A library-relative path from the raw (still percent-encoded) URL remainder, or an error. Rejects absolute paths,
 * empty segments, "." and "..", backslashes, encoded dots/slashes/backslashes/NULs, control characters, characters
 * outside a small safe set, and overlong paths. `folder` allows (and keeps) one trailing slash, for list prefixes.
 */
export function libraryPath(raw: string, folder = false): { path: string } | { error: string } {
  if (raw.length === 0) return folder ? { path: "" } : { error: "A file path is required." };
  if (raw.length > LIBRARY_LIMITS.maxPathChars * 3) return { error: "The path is too long." };
  if (/%(2e|2f|5c|00)/i.test(raw)) return { error: "Encoded dots, slashes and backslashes are not allowed in a path." };
  if (raw.includes("\\")) return { error: "Backslashes are not allowed in a path." };
  let path: string;
  try { path = decodeURIComponent(raw); } catch { return { error: "The path is not valid percent-encoding." }; }
  if (path.length > LIBRARY_LIMITS.maxPathChars) return { error: "The path is too long." };
  const trailing = folder && path.endsWith("/");
  const body = trailing ? path.slice(0, -1) : path;
  const segments = body.split("/");
  if (segments.length > LIBRARY_LIMITS.maxDepth) return { error: "The path is nested too deeply." };
  for (const s of segments) {
    if (s === "") return { error: "Absolute paths and empty path segments are not allowed." };
    if (s === "." || s === "..") return { error: "'.' and '..' are not allowed in a path." };
    if (s.length > LIBRARY_LIMITS.maxSegmentChars) return { error: "A path segment is too long." };
    if (!SEGMENT.test(s) || s.startsWith(" ") || s.endsWith(" ")) return { error: "The path has characters that are not allowed." };
  }
  return { path: trailing ? body + "/" : body };
}

/** R2 key for a validated path inside one account's library. Throws (500) if anything would escape it. */
export function libraryKey(accountId: string, path: string): string {
  if (!ACCOUNT_ID.test(accountId)) throw new Error("bad account id");
  const checked = libraryPath(encodeURIComponent(path).replace(/%2F/g, "/"));
  if ("error" in checked || checked.path !== path) throw new Error("bad library path");
  const key = `${LIBRARY_ROOT}${accountId}/${path}`;
  if (!key.startsWith(`${LIBRARY_ROOT}${accountId}/`) || key.startsWith("cadsi/data/")) throw new Error("library key escape");
  return key;
}

const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;
const cleanContentType = (value: string | null) => {
  const base = (value ?? "").split(";")[0]!.trim().toLowerCase();
  return CONTENT_TYPE.test(base) ? base : "application/octet-stream";
};

/** Handles every request under AGENT_PREFIX. Called before the session check; never returns null. Wakes the CAD server only on the document routes listed at the top of this file (library-docs.ts), never for files, the file list or the token check. */
export interface AgentAuth { account_id: string; token_id: string; scope: string }
/** `pre`: an MCP sign-in grant already checked by src/mcp.ts (in-process only; HTTP callers can't supply it). */
export async function handleAgentLibrary(request: Request, env: LibraryCadEnv, pre?: AgentAuth): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname, method = request.method;

  // 1. Agent token, before anything else. Only the agent prefix is accepted (not desktop, not a session cookie).
  let auth: AgentAuth | { error: string };
  if (pre) auth = pre;
  else {
    const match = /^Bearer (cadsi_ag_[A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
    if (!match) return invalidToken();
    auth = await store(env).agentGrant(match[1]!, request.headers.get("cf-connecting-ip") ?? "unknown");
  }
  if ("error" in auth) {
    if (auth.error === "rate_limited") return err(429, "rate_limited", "Too many requests. Try again later.", { "retry-after": "60" });
    return invalidToken();
  }
  const { account_id: accountId, token_id: tokenId, scope } = auth;
  const baseEnv = env;
  // Every version this request saves is the Bot's (src/doc-author.ts): its requests to the CAD server name it.
  env = { ...env, CAD: authoredCad(env.CAD, botAuthor(await store(env).agentLabel(tokenId))) };

  // 2. Routes. accountId comes only from the verified token.
  if (path === AGENT_PREFIX + "/token" && method === "GET") {
    return json({ token_id: tokenId, account: accountId, scope, library: { max_file_bytes: LIBRARY_LIMITS.maxFileBytes, max_files: LIBRARY_LIMITS.maxFiles, max_total_bytes: LIBRARY_LIMITS.maxTotalBytes } });
  }
  if (path === AGENT_PREFIX + "/library" || path === AGENT_PREFIX + "/library/") {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET to list the library.", { allow: "GET" });
    const prefix = libraryPath(url.searchParams.get("prefix") === null ? "" : encodeURIComponent(url.searchParams.get("prefix")!).replace(/%2F/g, "/"), true);
    if ("error" in prefix) return err(400, "invalid_path", prefix.error);
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "500", 10) || 500, 1), 1000);
    const after = url.searchParams.get("cursor") ?? "";
    if (after.length > LIBRARY_LIMITS.maxPathChars) return err(400, "invalid_cursor", "The cursor is not valid.");
    return json(await store(env).libraryList(accountId, prefix.path, after, limit));
  }
  // Absorbed documents (src/library-docs.ts): list, rename, move, delete. Listing answers from the Worker's records; changes
  // wake the CAD server for the one document they name.
  // Page docs (src/pages.ts): stored web pages with their assets, library items of their own.
  if (path === PAGES || path.startsWith(PAGES + "/")) return handleAgentPages(request, env as unknown as PagesEnv, accountId, tokenId, path);
  if (path === AGENT_PREFIX + "/library/materials") return handleMaterials(request, env, accountId);
  // The owner's feedback queue (src/feedback.ts): approved reports not yet taken. Worker + AuthStore only; wakes nothing.
  if (isAgentFeedbackPath(path)) return handleAgentFeedback(request, env, accountId, tokenId, scope);
  // Geometry summary and Grok test runs (src/agent-assistant.ts). Grok's tools call this API in-process with the same token.
  if (isAssistantPath(path)) { const a = auth; return handleAgentAssistant(request, env as unknown as AssistantEnv, a, (req) => handleAgentLibrary(req, baseEnv, a)); }
  // MCP tool share_project (src/project-share.ts): a Product or Design the token's account owns, plus every linked document.
  if (path.startsWith(AGENT_PREFIX + "/library/project-share/")) {
    const { handleProjectShareTool } = await import("./project-share");
    return handleProjectShareTool(request, env as unknown as Parameters<typeof handleProjectShareTool>[1], accountId, scope, tokenId, decodeURIComponent(path.slice((AGENT_PREFIX + "/library/project-share/").length)));
  }
  if (path === DOCUMENTS || path.startsWith(DOCUMENTS + "/")) return handleAgentDocuments(request, env, accountId, path, tokenId, scope);
  if (path === AGENT_PREFIX + "/library/links/resolve") return handleAgentLinks(request, env, accountId);
  if (path === AGENT_PREFIX + "/library/absorb") return handleAgentAbsorb(request, env, accountId, tokenId);
  if (path.startsWith(FILES)) {
    // The raw (encoded) remainder is checked before decoding.
    const checked = libraryPath(path.slice(FILES.length));
    if ("error" in checked) return err(400, "invalid_path", checked.error);
    let key: string;
    try { key = libraryKey(accountId, checked.path); } catch { return err(403, "forbidden_path", "That path is outside your library."); }
    const filePath = checked.path;

    if (method === "GET" || method === "HEAD") {
      const meta = await store(env).libraryStat(accountId, filePath);
      if (!meta) return err(404, "not_found", "No such file in your library.");
      const headers: Record<string, string> = {
        "content-type": meta.content_type, "content-length": String(meta.size), "x-cadsi-sha256": meta.sha256,
        "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
        "content-disposition": "attachment",
      };
      if (method === "HEAD") return new Response(null, { status: 200, headers });
      const object = await env.DATA.get(key);
      if (!object) return err(404, "not_found", "No such file in your library.");
      return new Response(object.body, { status: 200, headers });
    }
    if (method === "PUT") {
      const declared = request.headers.get("content-length");
      if (declared === null || !/^\d{1,12}$/.test(declared)) return err(411, "length_required", "Send a Content-Length header.");
      const size = Number(declared);
      if (size > LIBRARY_LIMITS.maxFileBytes) return err(413, "too_large", `Files can be at most ${LIBRARY_LIMITS.maxFileBytes} bytes.`);
      // Optional security class for the document this file becomes (only when the owner asked): applied by the library
      // sync when it absorbs the file, through the CAD server's class route, with an audit entry.
      const wantedClass = readLevel(request.headers.get("x-cadsi-class") ?? undefined);
      if (wantedClass === "invalid") return err(400, "invalid_class", INVALID_CLASS);
      const expected = request.headers.get("x-cadsi-sha256");
      if (expected !== null && !/^[0-9a-f]{64}$/.test(expected)) return err(400, "invalid_checksum", "x-cadsi-sha256 must be 64 lowercase hex characters.");
      const plan = await store(env).libraryPlan(accountId, filePath, size, { maxFiles: LIBRARY_LIMITS.maxFiles, maxTotalBytes: LIBRARY_LIMITS.maxTotalBytes });
      if (plan !== "ok") return err(413, "quota_exceeded", plan);
      const body = await readCapped(request, LIBRARY_LIMITS.maxFileBytes);
      if (!body || body.byteLength !== size) return err(400, "bad_body", "The body doesn't match Content-Length.");
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (expected !== null && expected !== sha256) return err(400, "checksum_mismatch", "The body's SHA-256 doesn't match x-cadsi-sha256.");
      const contentType = cleanContentType(request.headers.get("content-type"));
      await env.DATA.put(key, body, { sha256, httpMetadata: { contentType } });
      const saved = await store(env).libraryRecord(accountId, tokenId, filePath, sha256, size, contentType);
      // Additive receipt: what became (or will become) of this file as a CAD SI document, from records only (no CAD wake).
      if (wantedClass) await store(env).libraryClassWant(accountId, filePath, wantedClass, tokenId);
      return json({ ...saved, absorb: await absorbReceipt(env, accountId, filePath),
        ...(wantedClass ? { classification: { requested: wantedClass, applied: "when CAD SI absorbs this file into a document (the next library sync)" } } : {}) }, 201);
    }
    if (method === "DELETE") {
      if (!(await store(env).libraryStat(accountId, filePath))) return err(404, "not_found", "No such file in your library.");
      // A file that was absorbed as a CAD SI document: deleting the file never deletes that document. The reply says where
      // the document stands (from the Worker's records; it does not wake the CAD server).
      const absorbed = await store(env).cadDocumentForPath(accountId, filePath);
      await env.DATA.delete(key);
      await store(env).libraryRemove(accountId, tokenId, filePath);
      if (!absorbed) return new Response(null, { status: 204, headers: { "cache-control": "no-store", "x-cadsi-absorbed-document": "none" } });
      const doc = (await store(env).cadDocuments(accountId)).find((d) => d.id === absorbed.document_id);
      const state = doc?.state ?? "present";
      return json({
        deleted: true,
        path: filePath,
        absorbed_document: {
          id: absorbed.document_id,
          name: doc?.name ?? filePath.slice(filePath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""),
          kind: doc?.kind ?? absorbed.kind,
          revision: doc?.revision ?? absorbed.revision,
          removed: false,
          status: state === "present" ? "still_there" : state === "in_trash" ? "in_trash" : "gone",
          message: state === "present"
            ? "The library file was deleted. The CAD SI document made from it was NOT deleted and is still there."
            : state === "in_trash" ? "The library file was deleted. The CAD SI document made from it was not deleted by this request; it is already in CAD SI Trash."
              : "The library file was deleted. The CAD SI document made from it was not deleted by this request, and CAD SI no longer has it.",
          checked: doc?.checked_at ? "worker_records, last confirmed with CAD SI " + new Date(doc.checked_at).toISOString() : "worker_records",
          how_to_remove: "DELETE " + DOCUMENTS + "/<id> moves it to CAD SI Trash.",
        },
      });
    }
    return err(405, "method_not_allowed", "Use GET, HEAD, PUT or DELETE.", { allow: "GET, HEAD, PUT, DELETE" });
  }
  return err(404, "not_found", "Unknown agent API path.");
}

/** The request body, or null if it is larger than `cap` (stops reading as soon as it is). */
async function readCapped(request: Request, cap: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

// ---- The signed-in person's own agent library, for the CAD SI web app (File → Libraries) ----
//
// - Behind the CAD SI session (index.ts calls this only after it is verified), and
//   NOT under AGENT_PREFIX. No agent token is used or accepted here.
// - The account comes only from the CAD SI session (the same account an agent token minted on /agent-tokens
//   belongs to), so a person sees only their own library.
// - Read-only (GET/HEAD); never touches env.CAD, so listing or downloading never wakes the CAD server.
export const OWN_LIBRARY = "/studio/library";
const OWN_FILES = OWN_LIBRARY + "/files/";
export const isOwnLibraryPath = (path: string) => path === OWN_LIBRARY || path.startsWith(OWN_LIBRARY + "/");

export async function handleOwnLibrary(request: Request, env: LibraryCadEnv, accountId: string | null): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname, method = request.method;
  const sync = path === OWN_LIBRARY + "/sync";
  if (sync ? method !== "POST" : method !== "GET" && method !== "HEAD") {
    return err(405, "method_not_allowed", sync ? "Use POST to turn library files into CAD SI documents." : "The library files are read-only here.", { allow: sync ? "POST" : "GET, HEAD" });
  }
  if (!accountId || !ACCOUNT_ID.test(accountId)) return err(401, "no_account", "This sign-in has no email, so it has no CAD SI library.");
  // Only the app's own pages read it: a cross-site page can't pull files with the person's session.
  if (request.headers.get("sec-fetch-site") === "cross-site") return err(403, "cross_site", "Cross-site request refused.");
  if (sync) {
    // Changes only from the app's own pages (same rule as the CAD paths in index.ts).
    if (request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
    let take: string[] = [];
    if ((request.headers.get("content-type") ?? "").includes("application/json")) {
      const text = await request.text();
      if (text.length > 64 * 1024) return err(413, "too_large", "The request is too large.");
      try { const body = JSON.parse(text) as { take?: unknown }; if (Array.isArray(body.take)) take = body.take.filter((p): p is string => typeof p === "string").slice(0, 100); }
      catch { return err(400, "invalid_json", "Send a JSON body."); }
    }
    const result = await syncLibraryToCad(env, accountId, new Set(take));
    const files = (await store(env).cadFiles(accountId)).map((r) => ({ path: r.path, size: r.size, cad: cadView(r) }));
    return json({ ...result, files }, 200, { "cross-origin-resource-policy": "same-origin" });
  }
  if (path === OWN_LIBRARY || path === OWN_LIBRARY + "/") {
    const prefix = libraryPath(url.searchParams.get("prefix") === null ? "" : encodeURIComponent(url.searchParams.get("prefix")!).replace(/%2F/g, "/"), true);
    if ("error" in prefix) return err(400, "invalid_path", prefix.error);
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "500", 10) || 500, 1), 1000);
    const after = url.searchParams.get("cursor") ?? "";
    if (after.length > LIBRARY_LIMITS.maxPathChars) return err(400, "invalid_cursor", "The cursor is not valid.");
    const listed = await store(env).libraryList(accountId, prefix.path, after, limit);
    // What each file became in CAD SI, from the Worker's own records (never asks the CAD server).
    const cad = new Map((await store(env).cadFiles(accountId)).map((r) => [r.path, cadView(r)]));
    const files = listed.files.map((f) => ({ ...f, cad: cad.get(f.path) ?? null }));
    return json({ ...listed, files, cad_folder: await store(env).cadFolder(accountId) }, 200, { "cross-origin-resource-policy": "same-origin" });
  }
  if (path.startsWith(OWN_FILES)) {
    const checked = libraryPath(path.slice(OWN_FILES.length));
    if ("error" in checked) return err(400, "invalid_path", checked.error);
    let key: string;
    try { key = libraryKey(accountId, checked.path); } catch { return err(403, "forbidden_path", "That path is outside your library."); }
    const meta = await store(env).libraryStat(accountId, checked.path);
    if (!meta) return err(404, "not_found", "No such file in your library.");
    const headers: Record<string, string> = {
      "content-type": meta.content_type, "content-length": String(meta.size), "x-cadsi-sha256": meta.sha256,
      "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
      "content-disposition": "attachment", "cross-origin-resource-policy": "same-origin",
    };
    if (method === "HEAD") return new Response(null, { status: 200, headers });
    // Downloading a library file is an export off cadsi.studio: turned off for now (the file stays in the library and
    // its CAD SI document opens on the site).
    return err(403, "exports_off", "Downloading files from CAD SI is turned off for now. Open the document on cadsi.studio.");
  }
  return err(404, "not_found", "Unknown library path.");
}
