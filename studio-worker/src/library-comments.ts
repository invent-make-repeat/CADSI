// Comments on a document, for an AI agent (the same threads the Comments panel in the web app shows; the CAD server
// keeps them beside the document: steve_desktop/cad_comments.py).
//
//   GET  documents/<id>/comments[?status=open|resolved|all&for_agents=1&branch=main]   the threads, each with its replies (WAKES CAD)
//   POST documents/<id>/comments  {body, parent_id?, for_agents?}   a reply to a thread (parent_id), or a general comment    (WAKES CAD)
//   POST documents/<id>/comments/<comment id>/resolve  {status?: "resolved" | "open"}   resolve (default) or reopen a thread   (WAKES CAD)
// An agent reads and answers; it never deletes a person's comment. The owner, an Editor or a Reviewer may add, reply
// to and resolve comments; anyone else without a role on the document gets no write here. Everything else a Reviewer
// can see stays read only.
// library-docs.ts calls handleComments for the "comments" action; mcp-comments.ts has the MCP tools.
import { store } from "./auth";
import type { LibraryCadEnv } from "./library-cad";
import { normalizeEmail, WHO_HEADER } from "./comments-who";

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const err = (status: number, code: string, message: string, headers: HeadersInit = {}) => json({ detail: { code, message } }, status, headers);
const COMMENT_ID = /^[0-9a-f]{32}$/;
export const AGENT_VIA = "AI agent (MCP)";

async function cadComments(env: LibraryCadEnv, path: string, method: string, who: string, body?: unknown, email?: string): Promise<Response> {
  const stub = env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> };
  const identity: { name: string; via: string; email?: string } = { name: who, via: AGENT_VIA };
  const account = normalizeEmail(email ?? null);
  if (account) identity.email = account;
  const headers = new Headers({ [WHO_HEADER]: JSON.stringify(identity) });
  if (body !== undefined) headers.set("content-type", "application/json");
  return stub.fetch(new Request(new URL(path, "https://cadsi.internal"), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
}

/** What the CAD server answered, as the agent API's reply (its own refusal text kept: it says what was wrong). */
async function relay(res: Response, extra: Record<string, unknown> = {}): Promise<Response> {
  if (res.status === 204) return json({ ok: true, ...extra, woke_cad: true });
  const text = await res.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  if (res.ok) return json({ ...(parsed as Record<string, unknown>), ...extra, woke_cad: true }, res.status);
  const detail = (parsed as { detail?: unknown } | null)?.detail;
  const message = typeof detail === "string" ? detail : "The CAD server refused this.";
  if (res.status === 404) return err(404, "not_found", message);
  if (res.status === 422) return err(400, "invalid_comment", message);
  return err(502, "cad_refused", message);
}

export async function handleComments(request: Request, env: LibraryCadEnv, accountId: string, id: string, rest: string[], role: string | null): Promise<Response> {
  const method = request.method, url = new URL(request.url);
  const email = (await store(env).accountEmail(accountId)) ?? "";
  const who = email.slice(0, Math.max(email.indexOf("@"), 0)) || "Someone";
  const accountEmail = normalizeEmail(email) ?? undefined;
  const base = `/v1/documents/${id}/comments`;
  const canWrite = role === "owner" || role === "editor" || role === "reviewer";
  const readBody = async (): Promise<Record<string, unknown> | Response> => {
    try {
      const v = await request.json<unknown>();
      if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error();
      return v as Record<string, unknown>;
    } catch { return err(400, "invalid_json", "Send a JSON object."); }
  };
  if (rest.length === 0) {
    if (method === "GET") {
      const q = new URLSearchParams();
      for (const k of ["status", "branch"]) { const v = url.searchParams.get(k); if (v) q.set(k, v); }
      if (/^(1|true|yes)$/i.test(url.searchParams.get("for_agents") ?? "")) q.set("for_agents", "true");
      return relay(await cadComments(env, base + (q.size ? `?${q}` : ""), "GET", who, undefined, accountEmail));
    }
    if (method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.", { allow: "GET, POST" });
    if (!canWrite) return err(404, "not_found", "No such document in your agent library.");
    const b = await readBody();
    if (b instanceof Response) return b;
    const send: Record<string, unknown> = { body: b.body };
    if (typeof b.parent_id === "string") send.parent_id = b.parent_id;
    if (b.for_agents === true) send.for_agents = true;
    if (typeof b.branch === "string") send.branch = b.branch;
    return relay(await cadComments(env, base, "POST", who, send, accountEmail));
  }
  if (rest.length === 2 && rest[1] === "resolve" && COMMENT_ID.test(rest[0]!)) {
    if (method !== "POST") return err(405, "method_not_allowed", "Use POST.", { allow: "POST" });
    if (!canWrite) return err(404, "not_found", "No such document in your agent library.");
    const b = await readBody();
    if (b instanceof Response) return b;
    const status = b.status === undefined ? "resolved" : b.status;
    if (status !== "resolved" && status !== "open") return err(400, "invalid_comment", 'status is "resolved" or "open".');
    return relay(await cadComments(env, `${base}/${rest[0]}`, "PATCH", who, { status }, accountEmail));
  }
  return err(404, "not_found", "Unknown agent API path.");
}
