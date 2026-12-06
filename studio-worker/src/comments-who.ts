// Comments (the CAD server's /v1/documents/<id>/comments routes, steve_desktop/cad_comments.py): who is writing.
// The CAD server can't see the session, so after the session is checked the Worker tells it who the person is with
// x-cadsi-who ({name, via}). A header a client sends itself is always dropped first, so nobody can write as someone else.
export const COMMENT_PATH = /^\/v1\/documents\/[^/]+\/comments(\/|$)/;
export const WHO_HEADER = "x-cadsi-who";

export function withWho(headers: Headers, path: string, person: { name?: string | null }, via = "web"): Headers {
  const out = new Headers(headers);
  out.delete(WHO_HEADER);
  if (COMMENT_PATH.test(path)) out.set(WHO_HEADER, JSON.stringify({ name: String(person.name ?? "").slice(0, 120) || "Someone", via }));
  return out;
}
