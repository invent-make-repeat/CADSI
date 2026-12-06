// Comments (the CAD server's /v1/documents/<id>/comments routes, steve_desktop/cad_comments.py): who is writing.
// The CAD server can't see the session, so after the session is checked the Worker tells it who the person is with
// x-cadsi-who ({name, via, email?}). A header a client sends itself is always dropped first, so nobody can write as
// someone else. Email is stored for ownership and never returned by the CAD server. x-cadsi-comment-scope is the same:
// the Worker sets it (own for a Reviewer or Review mode, any in Edit for an owner or Editor) and a client-sent value is dropped.
export const COMMENT_PATH = /^\/v1\/documents\/[^/]+\/comments(\/|$)/;
export const WHO_HEADER = "x-cadsi-who";
export const SCOPE_HEADER = "x-cadsi-comment-scope";

export function normalizeEmail(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || !email.includes("@") || email.includes("\0")) return null;
  return email;
}

export function withWho(headers: Headers, path: string, person: { name?: string | null; email?: string | null }, via = "web"): Headers {
  const out = new Headers(headers);
  out.delete(WHO_HEADER);
  out.delete(SCOPE_HEADER);
  if (COMMENT_PATH.test(path)) {
    const who: { name: string; via: string; email?: string } = { name: String(person.name ?? "").slice(0, 120) || "Someone", via };
    const email = normalizeEmail(person.email ?? null);
    if (email) who.email = email;
    out.set(WHO_HEADER, JSON.stringify(who));
  }
  return out;
}

/** own: only the author, and only until someone else has replied. any: an owner or Editor in Edit may delete any comment. */
export function withCommentScope(headers: Headers, path: string, scope: "own" | "any"): Headers {
  const out = new Headers(headers);
  out.delete(SCOPE_HEADER);
  if (COMMENT_PATH.test(path)) out.set(SCOPE_HEADER, scope);
  return out;
}
