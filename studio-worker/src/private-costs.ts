// Private costs, stage 1: the cost sidecar (AuthStore cost_sidecar, never the CAD document, its history or the container),
// set_cost / get_cost for a Part and a Design's own components, confidential access grants, the Confidential Owner's first
// set and transfer (signed-in session plus an emailed code only), and the library currency. src/confidential.ts decides access.
//
// Web app (CAD SI session; changes same-origin and only with x-cadsi-mode: edit, which the app sends only outside Review mode):
//   GET  /studio/costs/<doc>/access               what this person may do here (no amounts)
//   GET  /studio/costs/<doc>                      the stored records (confidential access, or Public)
//   PUT  /studio/costs/<doc>                      set or clear records (confidential access + Owner/Editor)
//   GET  /studio/costs/<doc>/grants               who has confidential access (Confidential Owner)
//   POST /studio/costs/<doc>/grants {email, note?}            grant (Confidential Owner)
//   POST /studio/costs/<doc>/grants/revoke {email}            revoke (Confidential Owner)
//   GET  /studio/costs/<doc>/audit                the library's trail (Confidential Owner)
//   PUT  /studio/costs/<doc>/currency {currency}  the library currency (Confidential Owner)
//   POST /studio/costs/<doc>/owner/code {action: set|transfer, email}     emails a code to the signed-in person
//   POST /studio/costs/<doc>/owner/confirm {action, email, code}          names the Confidential Owner
// Agent API (token; under documents/<id>): GET|POST costs, GET|POST confidential-access, POST confidential-access/revoke,
// GET access-audit. Reads need costs:read, writes costs:write, beside libraries:write, and the token's own account must have
// confidential access: a scope never gives access by itself. Transfer and first set are never on the agent API or MCP.
//
// Never logged, never put in a comment, revision message, page doc, export, share, webhook or get_document.
import { FROM, domainAllowed, accountIdFor, normalizeEmail, randomCode, scopeHas, store, type Person } from "./auth";
import { cadJson, type LibraryCadEnv } from "./library-cad";
import { docAccess, type Caller, type DocAccess } from "./confidential";
const shareEnv = (env: LibraryCadEnv) => env as unknown as ShareEnv;
import { folderTree, roleOf, scopeFor, type ShareEnv } from "./shares";

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const err = (status: number, code: string, message: string, extra: Json = {}) => json({ detail: { code, message, ...extra } }, status);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const COST_PRIVATE = "Cost data isn't available to you on this document.";
const costPrivate = () => err(403, "cost_private", COST_PRIVATE);
const notFound = () => err(404, "not_found", "Document not found.");
const DEFAULT_CURRENCY = "USD";
const CODE_TTL_MS = 10 * 60 * 1000;

// ---- The record ----

export interface CostRecord {
  line_kind: "part"; amount: number | null; currency: string; quantity_basis: "each"; source_type: "quote" | "list_price" | "estimate" | null;
  as_of_date: string | null; as_of_revision: number; note: string | null; include_in_cost: boolean; zero_entered: boolean;
}
export interface CostData { document: CostRecord | null; components: Record<string, CostRecord> }
const FIELDS = ["amount", "currency", "quantity_basis", "source_type", "as_of_date", "note", "include_in_cost", "line_kind"];
const LATER = ["amount_by_size", "applies_to_sizes", "basis_unit", "basis_quantity", "pack_qty", "pack_mode", "pieces_per_pack", "panel_qty", "min_order_qty", "setup_cost", "planned_build_qty", "override", "clear_override", "allowances", "non_bom_lines", "non_bom_category", "id", "label"];
const SOURCES = ["quote", "list_price", "estimate"];

export const emptyData = (): CostData => ({ document: null, components: {} });
export function parseData(text: string | null | undefined): CostData {
  try { const d = JSON.parse(text ?? "") as CostData; return { document: d.document ?? null, components: d.components ?? {} }; } catch { return emptyData(); }
}
const validDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;

/** One record: the earlier one with these fields changed (omitted fields stay). Problems name the field, never an amount. */
export function mergeRecord(where: string, prev: CostRecord | null, input: unknown, currency: string, revision: number): { record: CostRecord } | { problems: string[] } {
  const problems: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { problems: [`${where}: send an object of cost fields.`] };
  const f = input as Json;
  for (const k of Object.keys(f)) {
    if (LATER.includes(k)) problems.push(`${where}.${k}: not in stage 1 (sizes, packs, lengths, allowances, non-BOM lines and overrides come later).`);
    else if (!FIELDS.includes(k)) problems.push(`${where}.${k}: unknown field.`);
  }
  const r: CostRecord = prev ? { ...prev } : { line_kind: "part", amount: null, currency, quantity_basis: "each", source_type: null, as_of_date: null, as_of_revision: revision, note: null, include_in_cost: true, zero_entered: false };
  if ("line_kind" in f && f.line_kind !== "part") problems.push(`${where}.line_kind: only "part" in stage 1.`);
  if ("quantity_basis" in f && f.quantity_basis !== "each") problems.push(`${where}.quantity_basis: only "each" in stage 1.`);
  if ("currency" in f && f.currency !== currency) problems.push(`${where}.currency: this library uses ${currency}; one currency per library.`);
  if ("amount" in f) {
    if (f.amount === null) r.amount = null;
    else if (typeof f.amount !== "number" || !Number.isFinite(f.amount) || f.amount < 0 || f.amount > 1e12) problems.push(`${where}.amount: a number from 0 up, or null (not entered).`);
    else r.amount = Math.round(f.amount * 1e6) / 1e6;
  }
  if ("source_type" in f) {
    if (f.source_type === null) r.source_type = null;
    else if (typeof f.source_type !== "string" || !SOURCES.includes(f.source_type)) problems.push(`${where}.source_type: quote, list_price or estimate.`);
    else r.source_type = f.source_type as CostRecord["source_type"];
  }
  if ("as_of_date" in f) {
    if (f.as_of_date === null) r.as_of_date = null;
    else if (typeof f.as_of_date !== "string" || !validDate(f.as_of_date)) problems.push(`${where}.as_of_date: a date as YYYY-MM-DD.`);
    else r.as_of_date = f.as_of_date;
  }
  if ("note" in f) {
    if (f.note === null || f.note === "") r.note = null;
    else if (typeof f.note !== "string" || f.note.length > 1000) problems.push(`${where}.note: text up to 1000 characters.`);
    else r.note = f.note.trim() || null;
  }
  if ("include_in_cost" in f) {
    if (typeof f.include_in_cost !== "boolean") problems.push(`${where}.include_in_cost: true or false.`);
    else r.include_in_cost = f.include_in_cost;
  }
  r.currency = currency; r.line_kind = "part"; r.quantity_basis = "each"; r.as_of_revision = revision;
  r.zero_entered = r.amount === 0;
  if (r.amount !== null && !r.source_type) problems.push(`${where}.source_type: required with an amount (quote, list_price or estimate).`);
  if ((r.source_type === "quote" || r.source_type === "list_price") && !r.as_of_date) problems.push(`${where}.as_of_date: required for a quote or list price.`);
  if (r.source_type === "estimate" && !r.note) problems.push(`${where}.note: required for an estimate.`);
  if (r.amount === 0 && !r.note) problems.push(`${where}.note: a true zero needs a note saying why (otherwise leave amount null: not entered).`);
  return problems.length ? { problems } : { record: r };
}

interface DocShape { kind: string; revision: number; own: Set<string>; linked: Set<string> }
async function docShape(env: LibraryCadEnv, id: string): Promise<DocShape | null> {
  const got = await cadJson<{ document_id?: string; kind?: string; revision?: number; components?: Record<string, unknown>; linked_instances?: { instance: string }[] }>(env, `/v1/documents/${id}/material`);
  if (got.status !== 200 || got.body?.document_id !== id) return null;
  return { kind: String(got.body.kind ?? ""), revision: Number(got.body.revision ?? 0), own: new Set(Object.keys(got.body.components ?? {})), linked: new Set((got.body.linked_instances ?? []).map((r) => r.instance)) };
}

async function libraryCurrency(env: LibraryCadEnv, key: string) {
  const chosen = await store(env).costCurrency(key);
  return { currency: chosen, chosen: !!chosen };   // currency is null until the Confidential Owner chooses it
}

/** True when the request is entering a numeric amount (including zero) on the document or a component. */
function bodyHasAmount(body: Json): boolean {
  if (typeof body.amount === "number") return true;
  const comps = body.components;
  if (comps && typeof comps === "object" && !Array.isArray(comps)) {
    for (const v of Object.values(comps as Record<string, unknown>)) {
      if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as Json).amount === "number") return true;
    }
  }
  return false;
}

async function readView(env: LibraryCadEnv, id: string, acc: DocAccess) {
  const row = await store(env).costGet(id);
  const data = parseData(row?.data);
  const cur = await libraryCurrency(env, acc.library.key);
  return { document_id: id, cost_revision: row?.cost_revision ?? 0, currency: cur.chosen ? cur.currency : null, currency_chosen: cur.chosen, class: acc.classLabel,
    document: data.document, components: data.components, note: "Stored cost records only (stage 1): no rollup. Costs never go on drawings, exports, comments or get_document." };
}

/** Set or clear records. `acc.canWrite` is already checked. */
async function applySet(env: LibraryCadEnv, caller: Caller, id: string, acc: DocAccess, body: Json, via: string): Promise<Response> {
  const shape = await docShape(env, id);
  if (!shape) return err(502, "cad_refused", "The CAD server couldn't read this document.");
  if (body.expected_revision !== undefined && body.expected_revision !== shape.revision) return err(409, "changed", "The document's revision is not what you expected; nothing was changed.", { revision: shape.revision });
  const exp = body.expected_cost_revision;
  if (exp !== undefined && (typeof exp !== "number" || !Number.isInteger(exp) || exp < 0)) return err(400, "invalid_request", "expected_cost_revision is a whole number (0: no cost data yet).");
  let cur = await libraryCurrency(env, acc.library.key);
  if (typeof body.currency === "string" && body.currency !== cur.currency) {
    // The first pick of the library currency, by the Confidential Owner, while nothing is stored in another one.
    if (!/^[A-Z]{3}$/.test(body.currency)) return err(400, "invalid_currency", "currency is a 3-letter ISO 4217 code, e.g. USD.");
    if (!acc.isCO || cur.chosen || (await store(env).costLibraryCurrencies(acc.library.key)).length) return err(400, "currency_mismatch", `This library uses ${cur.currency ?? "no chosen currency"}; one currency per library. Nothing was changed.`);
    await store(env).costCurrencySet(acc.library.key, body.currency, caller.id, caller.email, via);
    cur = { currency: body.currency, chosen: true };
  }
  if (!cur.chosen && (bodyHasAmount(body) || body.clear_cost === true || body.components !== undefined || [...FIELDS, ...LATER].some((k) => k !== "currency" && k in body))) {
    return err(400, "currency_not_chosen", "The library's currency hasn't been chosen yet. The Confidential Owner must choose it in File → Confidential access before costs can be entered. Nothing was changed.");
  }
  const currency = cur.currency ?? DEFAULT_CURRENCY;   // chosen, or a currency-only first pick already applied; USD only if nothing to write
  const row = await store(env).costGet(id);
  const data = parseData(row?.data);
  const fieldKeys = Object.keys(body).filter((k) => FIELDS.includes(k) || LATER.includes(k));
  const unknown = Object.keys(body).filter((k) => !FIELDS.includes(k) && !LATER.includes(k) && !["expected_revision", "expected_cost_revision", "components", "clear_cost", "document_id"].includes(k));
  if (unknown.length) return err(400, "invalid_cost", "Some fields aren't known; nothing was changed.", { problems: unknown.map((k) => `${k.slice(0, 40)}: unknown field.`) });
  const problems: string[] = [];
  if (body.clear_cost === true) { data.document = null; data.components = {}; }
  else if (body.clear_cost !== undefined && body.clear_cost !== false) problems.push("clear_cost: true or false.");
  if (shape.kind === "part") {
    if (body.components !== undefined) problems.push("components: a Part has one document-level record; send its fields directly.");
    const recordFields = Object.fromEntries(fieldKeys.filter((k) => k !== "currency" || true).map((k) => [k, body[k]]));
    if (fieldKeys.length && body.clear_cost !== true) {
      const m = mergeRecord("document", data.document, recordFields, currency, shape.revision);
      if ("problems" in m) problems.push(...m.problems); else data.document = m.record;
    }
  } else {
    const docFields = fieldKeys.filter((k) => k !== "currency");
    if (docFields.length) problems.push(`${docFields.join(", ")}: a Design's own record (its rollup or override) comes in a later stage; send components {"<own component id>": {...}}.`);
    if (body.components !== undefined) {
      if (!body.components || typeof body.components !== "object" || Array.isArray(body.components) || !Object.keys(body.components).length) problems.push('components: an object {"<own component id>": {fields} | null}.');
      else for (const [c, v] of Object.entries(body.components as Json)) {
        if (shape.linked.has(c)) { problems.push(`components.${c.slice(0, 60)}: a linked part or assembly; enter its cost at its origin document (linked_instance).`); continue; }
        if (!shape.own.has(c)) { problems.push(`components.${c.slice(0, 60)}: not one of this design's own components.`); continue; }
        if (v === null) { delete data.components[c]; continue; }
        const m = mergeRecord(`components.${c}`, data.components[c] ?? null, v, currency, shape.revision);
        if ("problems" in m) problems.push(...m.problems); else data.components[c] = m.record;
      }
    }
  }
  if (!fieldKeys.length && body.components === undefined && body.clear_cost !== true && !problems.length) problems.push("Send cost fields (a Part), components (a Design), or clear_cost: true.");
  if (problems.length) {
    const linked = problems.some((p) => p.includes("(linked_instance)"));
    return err(400, linked ? "linked_instance" : "invalid_cost", "Nothing was changed.", { problems });
  }
  const put = await store(env).costPut(id, acc.library.key, exp === undefined ? null : (exp as number), JSON.stringify(data), caller.id);
  if (!put.ok) return err(409, "cost_changed", "The cost data changed since you read it; nothing was changed. Read it again and retry.", { cost_revision: put.cost_revision });
  return json({ ...(await readView(env, id, acc)), changed: true, build: "none (a cost change never runs a build or adds a CAD revision)" });
}

// ---- Confidential access (grants, list, audit) ----

async function grantTarget(env: LibraryCadEnv, raw: unknown): Promise<{ email: string; id: string } | Response> {
  const email = normalizeEmail(raw);
  if (!email) return err(400, "invalid_email", "Enter the person's sign-in email address.");
  if (!(await domainAllowed(email))) return err(422, "not_allowed", "That address can't sign in to CAD SI.");
  return { email, id: await accountIdFor(email) };
}

async function hasRole(env: LibraryCadEnv, who: { id: string; email: string }, docId: string) {
  const e = env as unknown as ShareEnv;
  return !!roleOf("d", docId, await scopeFor(e, { id: who.id, email: who.email, name: "" }), await folderTree(e));
}

async function grantsView(env: LibraryCadEnv, id: string, acc: DocAccess) {
  const grants = await store(env).confGrants(acc.library.key, id);
  return { document_id: id, library: { name: acc.library.name, kind: acc.library.kind }, confidential_owner: acc.co?.email ?? null,
    grants: grants.map((g) => ({ email: g.email, scope: g.document_id === "*" ? "library (kept after a transfer)" : "this document", granted_at: new Date(g.granted_at).toISOString(), note: g.note })) };
}

async function doGrant(env: LibraryCadEnv, caller: Caller, id: string, acc: DocAccess, body: Json, via: string): Promise<Response> {
  const t = await grantTarget(env, body.email);
  if (t instanceof Response) return t;
  if (acc.co && t.id === acc.co.account_id) return err(409, "is_confidential_owner", "That person is the Confidential Owner and always has access.");
  if (!(await hasRole(env, t, id))) return err(409, "no_role", "Share the folder with them first (Reviewer or Editor). Confidential access never opens a document by itself.");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) || null : null;
  const r = await store(env).confGrant({ libraryKey: acc.library.key, documentId: id, email: t.email, accountId: t.id, note, actor: caller.id, actorEmail: caller.email, via });
  return json({ ...(await grantsView(env, id, acc)), result: r, audited: r === "granted" });
}

async function doRevoke(env: LibraryCadEnv, caller: Caller, id: string, acc: DocAccess, body: Json, via: string): Promise<Response> {
  const email = normalizeEmail(body.email);
  if (!email) return err(400, "invalid_email", "Enter the person's sign-in email address.");
  if (acc.co && email === acc.co.email) return err(409, "is_confidential_owner", "The Confidential Owner's access can't be revoked. Transfer it first, in the app.");
  const n = await store(env).confRevoke({ libraryKey: acc.library.key, documentId: id, email, library: true, actor: caller.id, actorEmail: caller.email, reason: "revoked", via });
  if (!n) return err(404, "no_grant", "That person has no confidential access grant here.");
  return json({ ...(await grantsView(env, id, acc)), revoked: n, audited: true });
}

async function auditView(env: LibraryCadEnv, acc: DocAccess, limit: number) {
  const rows = await store(env).confAudit(acc.library.key, limit);
  return { library: { name: acc.library.name, kind: acc.library.kind }, entries: rows.map((r) => ({ at: new Date(r.at).toISOString(), action: r.action, actor: r.actor_email ?? "CAD SI (automatic)", target: r.target_email, document_id: r.document_id,
    ...(r.old_class || r.new_class ? { old_class: r.old_class, new_class: r.new_class } : {}), detail: r.detail ? JSON.parse(r.detail) : null, via: r.via })), note: "Append-only. No amounts." };
}

// ---- Web app routes ----

export const STUDIO_COSTS = /^\/studio\/costs\/([^/]+)(?:\/(access|grants|grants\/revoke|audit|currency|owner\/code|owner\/confirm))?$/;

async function readJson(request: Request): Promise<Json | null> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return null;
  const text = await request.text();
  if (text.length > 64 * 1024) return null;
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v as Json : null; } catch { return null; }
}

function codeMail(code: string, what: string) {
  const text = `Your CAD SI confirmation code is ${code}\n\nIt confirms: ${what}\nIt works once, for 10 minutes. If you didn't ask for it, ignore this email and nothing changes.\n`;
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#111"><p>Your CAD SI confirmation code is</p>
<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,monospace">${code}</p><p>It confirms: ${esc(what)}</p>
<p style="color:#555">It works once, for 10 minutes. If you didn't ask for it, ignore this email and nothing changes.</p></body></html>`;
  return { text, html };
}

export async function handleStudioCosts(request: Request, env: LibraryCadEnv, person: Person): Promise<Response> {
  const url = new URL(request.url), method = request.method;
  const m = STUDIO_COSTS.exec(url.pathname)!;
  const id = decodeURIComponent(m[1]!), action = m[2] ?? "";
  if (!UUID.test(id)) return notFound();
  const writing = method !== "GET" && method !== "HEAD";
  if (writing && request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  // Review mode is read-only for everyone, owners included: the app sends this header only in Edit.
  if (writing && request.headers.get("x-cadsi-mode") !== "edit") return err(403, "review_mode", "You're in Review mode: switch to Edit to change this. Nothing was changed.");
  const caller: Caller = { id: person.id, email: person.email };
  const acc = await docAccess(env, caller, id);
  if (!acc) return notFound();
  const body = writing ? await readJson(request) : null;
  if (writing && !body) return err(400, "invalid_request", "Send a JSON object.");
  const via = "CAD SI app";

  if (action === "access") {
    if (method !== "GET") return err(405, "method_not_allowed", "Use GET.");
    const knows = acc.hasAttr || acc.isLibraryOwner;
    const cur = (acc.hasAttr || acc.canRead || acc.isLibraryOwner) ? await libraryCurrency(env, acc.library.key) : null;
    return json({ document_id: id, you: person.email, class: acc.classLabel, can_read: acc.canRead, can_write: acc.canWrite, has_confidential_access: acc.hasAttr, is_confidential_owner: acc.isCO,
      ...(knows ? { library: { name: acc.library.name, kind: acc.library.kind }, confidential_owner: acc.co?.email ?? null, confidential_owner_set: !!acc.co,
        can_set_confidential_owner: acc.isLibraryOwner && !acc.co, can_transfer: acc.isCO } : {}),
      ...(cur ? { currency: cur.chosen ? cur.currency : null, currency_chosen: cur.chosen } : {}) });
  }
  if (action === "owner/code" || action === "owner/confirm") {
    if (method !== "POST") return err(405, "method_not_allowed", "Use POST.");
    const kind = body!.action;
    if (kind !== "set" && kind !== "transfer") return err(400, "invalid_request", 'action is "set" (first time) or "transfer".');
    if (kind === "set" && (!acc.isLibraryOwner || acc.co)) return err(403, "not_allowed", acc.co ? "This library already has a Confidential Owner; only a transfer can change it." : "Only the library's owner can name its Confidential Owner.");
    if (kind === "transfer" && !acc.isCO) return err(403, "not_allowed", "Only the current Confidential Owner can transfer it.");
    const t = await grantTarget(env, body!.email);
    if (t instanceof Response) return t;
    if (kind === "transfer" && t.id === person.id) return err(409, "same_person", "You're already the Confidential Owner.");
    const purpose = `${kind}:${acc.library.key}:${t.email}`;
    if (action === "owner/code") {
      const code = randomCode();
      if (!(await store(env).confConfirmNew(person.id, purpose, code, CODE_TTL_MS))) return err(429, "rate_limited", "Too many codes. Try again later.");
      const what = kind === "set" ? `naming ${t.email} Confidential Owner of "${acc.library.name}"` : `transferring Confidential Owner of "${acc.library.name}" to ${t.email}`;
      try { await env.EMAIL.send({ to: person.email, from: FROM, subject: "Your CAD SI confirmation code", ...codeMail(code, what) }); }
      catch { return err(502, "email_failed", "The code email couldn't be sent. Try again."); }
      return json({ sent: true, to: person.email, expires_in_s: CODE_TTL_MS / 1000 });
    }
    const code = typeof body!.code === "string" ? body!.code.trim() : "";
    if (!/^\d{6}$/.test(code) || !(await store(env).confConfirmTake(person.id, purpose, code))) return err(400, "invalid_code", "That code didn't work. Check it, or ask for a new one.");
    const r = await store(env).confOwnerSet({ libraryKey: acc.library.key, accountId: t.id, email: t.email, actor: person.id, actorEmail: person.email, mode: kind === "set" ? "first_set" : "transfer", from: person.id, via });
    if (r !== "ok") return err(409, r, r === "already_set" ? "This library already has a Confidential Owner." : "You're no longer the Confidential Owner.");
    return json({ library: { name: acc.library.name, kind: acc.library.kind }, confidential_owner: t.email, audited: true });
  }
  if (action === "grants" || action === "grants/revoke" || action === "audit") {
    if (!acc.isCO) return costPrivate();
    if (action === "audit") return method === "GET" ? json(await auditView(env, acc, Number(url.searchParams.get("limit") ?? "200") || 200)) : err(405, "method_not_allowed", "Use GET.");
    if (action === "grants" && method === "GET") return json(await grantsView(env, id, acc));
    if (method !== "POST") return err(405, "method_not_allowed", "Use POST.");
    return action === "grants" ? doGrant(env, caller, id, acc, body!, via) : doRevoke(env, caller, id, acc, body!, via);
  }
  if (action === "currency") {
    if (method !== "PUT") return err(405, "method_not_allowed", "Use PUT.");
    if (!acc.isCO) return costPrivate();
    const c = body!.currency;
    if (typeof c !== "string" || !/^[A-Z]{3}$/.test(c)) return err(400, "invalid_currency", "currency is a 3-letter ISO 4217 code, e.g. USD.");
    const cur = await libraryCurrency(env, acc.library.key);
    // Once the Confidential Owner has chosen it, it can't be changed (even if no records exist yet).
    if (cur.chosen && cur.currency !== c) return err(409, "currency_in_use", "This library's currency is already chosen and can't be changed. Nothing was changed.");
    const used = (await store(env).costLibraryCurrencies(acc.library.key)).filter((x) => x !== c);
    if (used.length) return err(409, "currency_in_use", "Costs in this library are stored in another currency. Clear them first; one currency per library. Nothing was changed.");
    if (!cur.chosen) await store(env).costCurrencySet(acc.library.key, c, person.id, person.email, via);
    return json({ currency: c, currency_chosen: true, audited: true });
  }
  // the records
  if (method === "GET") return acc.canRead ? json(await readView(env, id, acc)) : costPrivate();
  if (method !== "PUT") return err(405, "method_not_allowed", "Use GET or PUT.");
  if (!acc.canWrite) return costPrivate();
  return applySet(env, caller, id, acc, body!, via);
}

// ---- Agent API (library-docs.ts calls this after its own ownership check) ----

export const AGENT_COST_ACTIONS = ["costs", "confidential-access", "access-audit"];

export async function handleAgentCosts(request: Request, env: LibraryCadEnv, accountId: string, scope: string, id: string, action: string, rest: string[]): Promise<Response> {
  const method = request.method;
  const email = (await store(env).accountEmail(accountId)) ?? "";
  const caller: Caller = { id: accountId, email };
  const reads = method === "GET";
  if (!scopeHas(scope, reads ? "costs:read" : "costs:write")) return err(403, "cost_private", `${COST_PRIVATE} (This connection needs the ${reads ? "costs:read" : "costs:write"} scope, which is off unless its owner turns it on; it still works only where that person has confidential access.)`);
  if (action === "access-audit" && (method !== "GET" || rest.length)) return err(405, "method_not_allowed", "Use GET.");
  if (action === "costs" && rest.length) return err(404, "not_found", "Unknown agent API path.");
  if (action === "confidential-access" && !(rest.length === 0 || (rest.length === 1 && rest[0] === "revoke" && method === "POST"))) return err(404, "not_found", "Unknown agent API path.");
  const acc = await docAccess(env, caller, id);
  if (!acc) return err(404, "not_found", "No such document in your agent library.");
  let body: Json = {};
  if (!reads) { const b = await readJson(request); if (!b) return err(400, "invalid_request", "Send a JSON object."); body = b; }
  const via = "AI agent (MCP)";
  if (action === "costs") {
    if (reads) return acc.canRead ? json(await readView(env, id, acc)) : costPrivate();
    if (method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.");
    if (!acc.canWrite) return acc.role === "reviewer" && acc.hasAttr ? err(403, "reviewer", "You're a Reviewer here, so costs are read only. Nothing was changed.") : costPrivate();
    return applySet(env, caller, id, acc, body, via);
  }
  if (!acc.isCO) return costPrivate();
  if (action === "access-audit") return json(await auditView(env, acc, 200));
  if (reads) return json(await grantsView(env, id, acc));
  return rest[0] === "revoke" ? doRevoke(env, caller, id, acc, body, via) : doGrant(env, caller, id, acc, body, via);
}

// ---- Library audit trail (web app): GET /studio/library-audit/<library folder>, Confidential Owner only ----
// The same library-wide trail as /studio/costs/<doc>/audit, reachable without opening a document.
// ?check=1 answers only whether the caller is this library's Confidential Owner (so the app can show or hide the entry).
export const STUDIO_LIBRARY_AUDIT = /^\/studio\/library-audit\/([^/]+)$/;

export async function handleStudioLibraryAudit(request: Request, env: LibraryCadEnv, person: Person): Promise<Response> {
  const url = new URL(request.url);
  const m = STUDIO_LIBRARY_AUDIT.exec(url.pathname);
  if (!m) return notFound();
  if (request.method !== "GET") return err(405, "method_not_allowed", "Use GET.");
  const folderId = decodeURIComponent(m[1]!);
  if (!UUID.test(folderId)) return notFound();
  const t = await folderTree(shareEnv(env));
  const a = await scopeFor(shareEnv(env), { id: person.id, email: person.email, name: "" });
  // Someone the project was shared with can't see the library folder: the check still answers "not the Confidential
  // Owner" (so the app just keeps the button hidden); the trail itself stays refused.
  const seesFolder = !!roleOf("f", folderId, a, t);
  if (!seesFolder && url.searchParams.get("check") === "1") return json({ is_confidential_owner: false });
  if (!seesFolder) return notFound();
  let lib: string | null = null;
  for (let at: string | null = folderId, n = 0; at && n < 18; n++) {
    if (t.folderLibrary?.has(at)) lib = at;
    at = t.folderParent.get(at) ?? null;
  }
  if (!lib) return costPrivate();
  const key = "f:" + lib;
  const co = await store(env).confOwner(key);
  const isCO = !!co && co.account_id === person.id;
  if (url.searchParams.get("check") === "1") return json({ is_confidential_owner: isCO });
  if (!isCO) return costPrivate();
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "200") || 200, 1), 500);
  const rows = await store(env).confAudit(key, limit);
  return json({ library: { name: t.folderName.get(lib) ?? "Library", kind: "library_folder" }, entries: rows.map((r) => ({ at: new Date(r.at).toISOString(), action: r.action, actor: r.actor_email ?? "CAD SI (automatic)", target: r.target_email, document_id: r.document_id,
    ...(r.old_class || r.new_class ? { old_class: r.old_class, new_class: r.new_class } : {}), detail: r.detail ? JSON.parse(r.detail) : null, via: r.via })), note: "Append-only. No amounts." });
}

// ---- Operator recovery (not MCP, not any session) ----
// Off unless the Worker secret CADSI_RECOVERY_KEY is set (404 otherwise). The operator sets it for one recovery, sends
//   POST /ops/confidential-recovery  x-cadsi-recovery-key: <secret>  {document_id, email, reason}
// to name a new Confidential Owner of that document's library (audited as recovery), or
//   GET  /ops/confidential-recovery?document_id=<id>   (same header) to read that library's trail as part of the recovery,
// then deletes the secret. README "Private costs" has the steps.
export async function handleRecovery(request: Request, env: LibraryCadEnv, secret: string | undefined): Promise<Response> {
  if (!secret || secret.length < 32) return new Response("Not found", { status: 404 });
  const given = request.headers.get("x-cadsi-recovery-key") ?? "";
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(given)), crypto.subtle.digest("SHA-256", enc.encode(secret))]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0; for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  if (diff) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const { libraryKeyOf } = await import("./confidential");
  if (request.method === "GET") {
    const id = url.searchParams.get("document_id") ?? "";
    const lib = UUID.test(id) ? await libraryKeyOf(env, id) : null;
    if (!lib) return notFound();
    const rows = await store(env).confAudit(lib.key, 500);
    return json({ library: { name: lib.name, kind: lib.kind }, confidential_owner: (await store(env).confOwner(lib.key))?.email ?? null, entries: rows });
  }
  if (request.method !== "POST") return err(405, "method_not_allowed", "Use GET or POST.");
  const body = await readJson(request);
  const id = typeof body?.document_id === "string" ? body.document_id : "";
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!UUID.test(id) || !reason) return err(400, "invalid_request", "Send {document_id, email, reason}.");
  const lib = await libraryKeyOf(env, id);
  if (!lib) return notFound();
  const t = await grantTarget(env, body!.email);
  if (t instanceof Response) return t;
  await store(env).confOwnerSet({ libraryKey: lib.key, accountId: t.id, email: t.email, actor: "operator", actorEmail: null, mode: "recovery", reason, via: "operator recovery (Worker secret)" });
  return json({ library: { name: lib.name, kind: lib.kind }, confidential_owner: t.email, audited: true });
}
