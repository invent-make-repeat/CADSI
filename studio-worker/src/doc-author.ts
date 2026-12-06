// Who made each saved version (steve_desktop/doc_author.py): the CAD server can't see the session or the agent token,
// so after checking them the Worker names the author in x-cadsi-author: {kind: "person", name: the display name} for a
// signed-in person, {kind: "bot", name: the agent token's label (or the MCP connection's name)} for a Bot. Never an
// email. A header a client sends itself is always dropped first, so nobody can save as someone else.
// Undo (POST /v1/documents/<id>/history/undo) is a person's action in Edit mode only: UNDO_PATH and undoRefused below.
export const AUTHOR_HEADER = "x-cadsi-author";
export const UNDO_PATH = /^\/v1\/documents\/[^/]+\/history\/undo$/;

export interface Author { kind: "person" | "bot"; name: string }

/** A display name or label as the history shows it: one line, at most 120 characters, nothing from "@" on. */
export function cleanName(name: string | null | undefined, fallback: string): string {
  const text = String(name ?? "").replace(/\s+/g, " ").trim().split("@")[0]!.trim().slice(0, 120);
  return text || fallback;
}

/** JSON with every non-ASCII character escaped, so it is a valid header value; the CAD server parses it as JSON. */
const asciiJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

export function withAuthor(headers: Headers, author: Author | null): Headers {
  const out = new Headers(headers);
  out.delete(AUTHOR_HEADER);
  if (author) out.set(AUTHOR_HEADER, asciiJson({ kind: author.kind, name: cleanName(author.name, author.kind === "bot" ? "Bot" : "Someone") }));
  return out;
}

export const personAuthor = (person: { name?: string | null }): Author => ({ kind: "person", name: cleanName(person.name, "Someone") });
export const botAuthor = (label: string | null | undefined): Author => ({ kind: "bot", name: cleanName(label, "Bot") });

/** Undo is refused outside Edit mode (the app sends x-cadsi-mode: edit only in Edit), and for anything but POST. */
export function undoRefused(method: string, path: string, mode: string | null): Response | null {
  if (!UNDO_PATH.test(path)) return null;
  if (method !== "POST") return Response.json({ detail: "Use POST." }, { status: 405, headers: { allow: "POST" } });
  if (mode !== "edit") return Response.json({ detail: { code: "review_mode", message: "You’re in Review mode: switch to Edit to undo a change." } }, { status: 403 });
  return null;
}

/**
 * The CAD namespace as a Bot's requests see it: every request to the CAD server carries the Bot's author header. Used
 * for one agent request only (src/library.ts wraps env for it), so concurrent requests never share an author.
 */
export function authoredCad(ns: DurableObjectNamespace, author: Author): DurableObjectNamespace {
  const wrapStub = (stub: DurableObjectStub) => new Proxy(stub, {
    get(target, prop) {
      if (prop === "fetch") {
        return (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input as RequestInfo, init);
          return target.fetch(new Request(request, { headers: withAuthor(request.headers, author) }));
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(ns, {
    get(target, prop) {
      if (prop === "getByName") return (name: string, options?: unknown) => wrapStub((target as unknown as { getByName(n: string, o?: unknown): DurableObjectStub }).getByName(name, options));
      if (prop === "get") return (id: DurableObjectId, options?: unknown) => wrapStub((target as unknown as { get(i: DurableObjectId, o?: unknown): DurableObjectStub }).get(id, options));
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
