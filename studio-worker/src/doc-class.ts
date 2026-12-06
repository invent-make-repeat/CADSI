// Security class for what a Bot works on: public, internal or confidential.
//
// - A Part or Design's class lives in its project.steve on the CAD server and is set through the CAD server's own route,
//   PUT /v1/documents/<id>/classification: the same route and checks the CAD SI app's class prompt uses (only the three
//   levels; Internal <-> Public checks the live share address first, cad_share.class_change_problem). No other path writes it.
// - A page doc's class is a column on page_docs (NULL: never chosen).
// - The fail-closed rule is the CAD server's (steve_desktop/doc_class.py): no class chosen, "pending", or anything that is
//   not exactly one of the three levels counts as confidential.
// - A Bot sets a class only when the owner asks; it never picks one on its own (the MCP tool descriptions and the Work with
//   a Bot guide say so). Every change it makes is in AuthStore.class_audit with the token or connection id.
// - Reviewers can't change a class: callers check ownership (the token's own account) and the folder role first.
import { store } from "./auth";
import type { LibraryCadEnv } from "./library-cad";

export const CLASS_LEVELS = ["public", "internal", "confidential"] as const;
export type ClassLevel = (typeof CLASS_LEVELS)[number];
export interface ClassInfo { classification: ClassLevel; pending: boolean; legacy: boolean }

/** undefined: not sent; "invalid": sent but not exactly one of the three levels. */
export function readLevel(v: unknown): ClassLevel | undefined | "invalid" {
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" && (CLASS_LEVELS as readonly string[]).includes(v) ? (v as ClassLevel) : "invalid";
}
export const INVALID_CLASS = 'The class must be exactly "public", "internal" or "confidential". Set the class the owner asked for; nothing was changed.';

/** The effective class of a page doc row: NULL or anything odd is confidential, and says it was never chosen. */
export function pageClass(raw: string | null | undefined): ClassInfo {
  const level = readLevel(raw);
  return level && level !== "invalid" ? { classification: level, pending: false, legacy: false } : { classification: "confidential", pending: true, legacy: raw == null };
}

function cad(env: LibraryCadEnv, path: string, init: RequestInit = {}): Promise<Response> {
  const stub = env.CAD.getByName("studio") as unknown as { fetch(request: Request): Promise<Response> };
  return stub.fetch(new Request(new URL(path, "https://cadsi.internal"), init));
}

function infoOf(body: unknown): ClassInfo | null {
  const b = body as { classification?: unknown; pending?: unknown; legacy?: unknown } | null;
  if (!b || typeof b !== "object") return null;
  const level = readLevel(b.classification);
  return { classification: level && level !== "invalid" ? level : "confidential", pending: b.pending === true || !level || level === "invalid", legacy: b.legacy === true };
}

/** A Part or Design's class from the CAD server (wakes CAD). null if CAD can't say. */
export async function cadClassOf(env: LibraryCadEnv, id: string): Promise<ClassInfo | null> {
  try {
    const r = await cad(env, `/v1/documents/${id}/classification`);
    if (!r.ok) { await r.body?.cancel(); return null; }
    return infoOf(await r.json());
  } catch { return null; }
}

/** What to show: the chosen level, or "unclassified" (never chosen: pending, or a model from before classes; counts as confidential). */
export const classLabel = (i: ClassInfo | null): string | null => (!i ? null : i.pending || i.legacy ? "unclassified" : i.classification);
const label = classLabel;

export type ClassResult = { ok: true; previous: ClassInfo | null; classification: ClassInfo } | { ok: false; status: number; code: string; message: string };

/** Set a Part or Design's class through the CAD server's class route, then write the audit entry. The caller has checked
 *  that the document is the token's account's own and that the account isn't a Reviewer there. */
export async function setCadClass(env: LibraryCadEnv, o: { accountId: string; actor: string; id: string; level: ClassLevel; via: string }): Promise<ClassResult> {
  const previous = await cadClassOf(env, o.id);
  // Agents and tokens never make a document holding confidential data Public: that takes the warning and an explicit
  // confirmation in the CAD SI app (index.ts publicGuard).
  if (o.level === "public" && !(previous && !previous.pending && !previous.legacy && previous.classification === "public")) {
    const { publicExposure } = await import("./confidential");
    if ((await publicExposure(env, o.id)).length) return { ok: false, status: 403, code: "public_needs_person", message: "This document holds confidential data, so only a person can make it Public, in the CAD SI app, after a warning. The class is unchanged." };
  }
  let r: Response;
  try {
    r = await cad(env, `/v1/documents/${o.id}/classification`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ classification: o.level }) });
  } catch { return { ok: false, status: 502, code: "cad_unavailable", message: "The CAD server couldn't be reached, so the class is unchanged." }; }
  const text = await r.text();
  let body: unknown = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
  const detail = typeof (body as { detail?: unknown } | null)?.detail === "string" ? ((body as { detail: string }).detail).slice(0, 300) : "";
  if (r.status === 404) return { ok: false, status: 404, code: "document_gone", message: "CAD SI no longer has this document, so the class is unchanged." };
  if (r.status === 409) return { ok: false, status: 409, code: "class_refused", message: detail || "CAD SI refused this class change. The class is unchanged." };
  if (r.status === 422) return { ok: false, status: 400, code: "invalid_class", message: detail || INVALID_CLASS };
  if (!r.ok) return { ok: false, status: 502, code: "cad_refused", message: `The CAD server refused the class change (${r.status}). The class is unchanged.` };
  const now = infoOf(body) ?? { classification: o.level, pending: false, legacy: false };
  await store(env).classAudit({ account_id: o.accountId, actor: o.actor, target_kind: "document", target_id: o.id, before: label(previous), after: o.level, via: o.via });
  return { ok: true, previous, classification: now };
}

/** Set a page doc's class (the account's own page doc), with the audit entry. */
export async function setPageClass(env: LibraryCadEnv, o: { accountId: string; actor: string; id: string; level: ClassLevel; via: string }): Promise<ClassResult> {
  const done = await store(env).pageSetClass(o.accountId, o.id, o.level);
  if ("error" in done) return done.error === "in_trash"
    ? { ok: false, status: 409, code: "in_trash", message: "This page doc is in CAD SI Trash, so its class can't be changed. Restore it in CAD SI first." }
    : { ok: false, status: 404, code: "not_found", message: "No such page doc in your library." };
  const previous = pageClass(done.before);
  await store(env).classAudit({ account_id: o.accountId, actor: o.actor, target_kind: "page_doc", target_id: o.id, before: label(previous), after: o.level, via: o.via });
  return { ok: true, previous, classification: pageClass(o.level) };
}

/** The reply fields for a class that was set (or failed) as part of a create/absorb. */
export const classReply = (r: ClassResult) => r.ok
  ? { classification: r.classification.classification, classification_set: true }
  : { classification: "unclassified", classification_set: false, classification_error: { code: r.code, message: r.message } };
