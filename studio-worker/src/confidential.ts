// Confidential access for private costs (stage 1). Who may see or enter a cost on a document, decided here in the Worker.
//
// - A library is the outermost folder marked as a library above the document; a document in no library folder belongs to its
//   owner's own workspace library. Each library has at most one named Confidential Owner (AuthStore conf_owner), set on
//   purpose in a signed-in session with an emailed code, apart from the Owner role and from whoever made a document.
//   Until it is set, nobody has cost access in that library.
// - Confidential access is a person attribute, not a role: the Confidential Owner always has it; others only by a grant on
//   one document, keyed by their normalized sign-in email (bound to the account that email-code sign-in makes). Opening the
//   document still needs a role (Owner, Editor or Reviewer). Losing every role on the document revokes the grant (audited);
//   a later re-share does not bring it back.
// - Class: protection applies on Confidential, Internal and unclassified (which counts as confidential). On Public anyone who
//   can open the document may read its cost. Writes always need confidential access and a role that can change it.
// - Nothing here returns an amount; src/private-costs.ts is the only place cost records are read or written.
import { randomToken, store } from "./auth";
import type { LibraryCadEnv } from "./library-cad";
import { cadJson } from "./library-cad";
import { cadClassOf } from "./doc-class";
import { canChange, chainOwner, folderTree, roleOf, scopeFor, type Role, type Scope, type ShareEnv, type Tree } from "./shares";

export interface Caller { id: string; email: string }
export interface Library { key: string; name: string; kind: "library_folder" | "workspace"; owner: string | null }
export interface DocAccess {
  role: Role; library: Library; co: { account_id: string; email: string } | null;
  isCO: boolean; granted: boolean; hasAttr: boolean; isLibraryOwner: boolean;
  classLabel: "public" | "internal" | "confidential" | "unclassified"; publicDoc: boolean; canRead: boolean; canWrite: boolean;
}

const shareEnv = (env: LibraryCadEnv) => env as unknown as ShareEnv;

/** The library a document belongs to (see the top of this file). */
export function libraryOf(docId: string, a: Scope, t: Tree, workspaceOwner: string | null): Library {
  let lib: string | null = null;
  for (let at = t.docFolder.get(docId) ?? null, n = 0; at && n < 18; n++) {
    if (t.folderLibrary?.has(at)) lib = at;
    at = t.folderParent.get(at) ?? null;
  }
  if (lib) return { key: "f:" + lib, name: t.folderName.get(lib) ?? "Library", kind: "library_folder", owner: chainOwner(lib, a, t) ?? workspaceOwner };
  const owner = a.owners.get("d:" + docId) ?? chainOwner(t.docFolder.get(docId) ?? null, a, t) ?? workspaceOwner;
  return { key: "a:" + (owner ?? "none"), name: "Workspace (not in a library folder)", kind: "workspace", owner };
}

/** This caller's access to one document's cost data, or null when they may not open the document at all. Wakes CAD (class). */
export async function docAccess(env: LibraryCadEnv, caller: Caller, docId: string): Promise<DocAccess | null> {
  const t = await folderTree(shareEnv(env));
  if (!t.docFolder.has(docId)) return null;
  const a = await scopeFor(shareEnv(env), { id: caller.id, email: caller.email, name: "" });
  const role = roleOf("d", docId, a, t);
  if (!role) return null;
  const library = libraryOf(docId, a, t, await store(env).workspaceOwnerId());
  const co = await store(env).confOwner(library.key);
  const isCO = !!co && co.account_id === caller.id;
  const granted = !!co && (await store(env).confGrants(library.key, docId)).some((g) => g.email === caller.email && g.account_id === caller.id);
  const hasAttr = isCO || granted;
  const info = await cadClassOf(env, docId);   // null (CAD can't say) counts as confidential: fail closed
  const classLabel = !info || info.pending || info.legacy ? "unclassified" : info.classification;
  const publicDoc = classLabel === "public";
  return {
    role, library, co: co ? { account_id: co.account_id, email: co.email } : null, isCO, granted, hasAttr,
    isLibraryOwner: library.owner === caller.id, classLabel, publicDoc,
    canRead: !!co && (hasAttr || publicDoc), canWrite: !!co && hasAttr && canChange(role),
  };
}

/** Revokes (and audits) every grant whose holder no longer has any role on its document. Run after share and folder changes. */
export async function sweepGrants(env: LibraryCadEnv): Promise<number> {
  const grants = await store(env).confAllActiveGrants();
  if (!grants.length) return 0;
  const t = await folderTree(shareEnv(env));
  const scopes = new Map<string, Scope>();
  let n = 0;
  for (const g of grants) {
    let a = scopes.get(g.email);
    if (!a) { a = await scopeFor(shareEnv(env), { id: g.account_id, email: g.email, name: "" }); scopes.set(g.email, a); }
    let keeps = true;
    if (g.document_id === "*") {
      if (g.library_key.startsWith("f:")) keeps = !!roleOf("f", g.library_key.slice(2), a, t);
    } else keeps = t.docFolder.has(g.document_id) && !!roleOf("d", g.document_id, a, t);
    if (!keeps) n += await store(env).confRevoke({ libraryKey: g.library_key, documentId: g.document_id, email: g.email, library: g.document_id === "*", actor: "system", actorEmail: null, reason: "role_lost", via: "role check" });
  }
  return n;
}

interface MaterialView { kind?: string; linked_instances?: { instance: string; link: string; document_id: string | null }[] }

/** What a change to Public would expose on this document: its own cost records and linked children (any depth) that hold
 *  cost records. Labels only; never an amount. */
export async function publicExposure(env: LibraryCadEnv, docId: string): Promise<{ what: string; document_id: string }[]> {
  const out: { what: string; document_id: string }[] = [];
  const own = await store(env).costGet(docId);
  if (own) {
    try {
      const d = JSON.parse(own.data) as { document?: unknown; components?: Record<string, unknown> };
      if (d.document) out.push({ what: "This document's cost record", document_id: docId });
      for (const c of Object.keys(d.components ?? {})) out.push({ what: `Cost on component ${c}`, document_id: docId });
    } catch { out.push({ what: "This document's cost data", document_id: docId }); }
  }
  const seen = new Set<string>([docId]);
  const walk = async (id: string, path: string, depth: number) => {
    if (depth >= 16) return;
    let v: MaterialView | null = null;
    try { const got = await cadJson<MaterialView>(env, `/v1/documents/${id}/material`); v = got.status === 200 ? got.body : null; } catch { v = null; }
    for (const r of v?.linked_instances ?? []) {
      if (!r.document_id || seen.has(r.document_id)) continue;
      seen.add(r.document_id);
      const label = path ? `${path} / ${r.link}` : r.link;
      if ((await store(env).costHeld([r.document_id])).length) out.push({ what: `Linked "${label}" has cost records (they would roll up into this Public parent once rollups exist)`, document_id: r.document_id });
      await walk(r.document_id, label, depth + 1);
    }
  };
  await walk(docId, "", 0);
  return out;
}

/** The library key of a document for callers that already know they may act on it (agents' Public refusal, recovery). */
export async function libraryKeyOf(env: LibraryCadEnv, docId: string): Promise<Library | null> {
  const t = await folderTree(shareEnv(env));
  if (!t.docFolder.has(docId)) return null;
  const ws = await store(env).workspaceOwnerId();
  const a = await scopeFor(shareEnv(env), { id: ws ?? "none", email: "", name: "" });
  return libraryOf(docId, a, t, ws);
}

/** Class change guard (see scopedCad). Returns a refusal, or what to audit after the CAD server accepts the change (null: nothing). */
export async function publicGuard(env: LibraryCadEnv, person: { id: string; email: string }, id: string, text: string, confirm: string | null): Promise<Response | (() => Promise<void>) | null> {
  let level: unknown; try { level = (JSON.parse(text) as { classification?: unknown })?.classification; } catch { level = undefined; }
  if (typeof level !== "string") return null;
  const prior = await cadClassOf(env, id);
  const wasPublic = !!prior && !prior.pending && !prior.legacy && prior.classification === "public";
  if ((level === "public") === wasPublic) return null;
  const listed = await publicExposure(env, id);
  if (!listed.length) return null;
  const acc = await docAccess(env, { id: person.id, email: person.email }, id);
  const priorLabel = !prior || prior.pending || prior.legacy ? "unclassified" : prior.classification;
  const audit = async () => {
    if (!acc) return;
    await store(env).confAuditClass({ libraryKey: acc.library.key, documentId: id, actor: person.id, actorEmail: person.email, oldClass: priorLabel, newClass: level, listed: listed.map((x) => x.what), via: "CAD SI app" });
  };
  if (level !== "public") return audit;   // back to Internal or Confidential: protection returns; recorded
  if (!acc?.hasAttr) return Response.json({ detail: { code: "public_needs_access", message: "This document holds confidential data. Only its library's Confidential Owner, or someone they gave confidential access, can make it Public. Nothing was changed." } }, { status: 403 });
  if (confirm && await store(env).confConfirmTake(person.id, "public:" + id, confirm)) return audit;
  const token = randomToken("cpw_", 24);
  await store(env).confConfirmNew(person.id, "public:" + id, token, 10 * 60 * 1000);
  return Response.json({ detail: { code: "public_warning", message: "Making this Public exposes confidential data to anyone who can open it. Data that is exposed can't be recalled later, even if you change the class back. Costs still never go on drawings or exports.",
    exposed: listed.map((x) => x.what), confirm_token: token } }, { status: 409, headers: { "cache-control": "no-store" } });
}

/** Which of these documents hold cost records (ids only, never an amount): for project share's Public-with-costs skip. */
export async function documentsWithCosts(env: LibraryCadEnv, ids: string[]): Promise<string[]> {
  return ids.length ? store(env).costHeld(ids) : [];
}
