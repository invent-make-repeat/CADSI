// MCP tools for private costs (src/private-costs.ts): set_cost, get_cost, grant_confidential_access,
// revoke_confidential_access, list_confidential_access, list_access_audit. Each is one agent API call with the caller's
// token, so the cost scopes and the account's own confidential access are checked there. Transfer of the Confidential Owner
// and its first set are not tools: they take a person's signed-in session and an emailed code.
import { AGENT_PREFIX } from "./library";
type Json = Record<string, unknown>;
const str = (a: Json, k: string): string | null => (typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : null);
const S = (description: string, extra: Json = {}) => ({ type: "string", description, ...extra });
const DOC = S("A CAD SI document id (UUID) from list_documents.");
const EMAIL = S("The person's sign-in email address (the one they use for the CAD SI code).");
const base = (d: string) => AGENT_PREFIX + "/library/documents/" + encodeURIComponent(d);
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const PRIVATE = " Costs are private: never paste an amount into a comment, revision message, page doc, chat or report.";
const RECORD = {
  amount: { type: ["number", "null"], description: "Unit cost in the library currency; null means not entered. A true 0 needs a note." },
  currency: S("ISO 4217 code. get_cost returns null until the Confidential Owner chooses the library currency (in File → Confidential access, or here on the first set_cost). After that, currency must match and can't be changed this way."),
  source_type: S("quote, list_price or estimate.", { enum: ["quote", "list_price", "estimate"] }),
  as_of_date: S("YYYY-MM-DD. Required for quote and list_price."),
  note: S("Up to 1000 characters. Required for an estimate and for a true zero."),
  include_in_cost: { type: "boolean", description: "Default true. False for reference or envelope geometry that is not bought." },
  quantity_basis: S("each (the only basis in stage 1).", { enum: ["each"] }),
};

export const COST_TOOLS = [
  { name: "get_cost", title: "Read stored costs", annotations: READ,
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: { document_id: DOC } },
    description: "Reads a Part's cost record, or a Design's own components' records, with cost_revision and the library currency (currency is null and currency_chosen is false until the Confidential Owner chooses it). Needs the costs:read scope and confidential access on the document for the account this token belongs to (otherwise cost_private). No rollup in this stage." + PRIVATE,
    call: (a: Json) => str(a, "document_id") ? { method: "GET", path: base(a.document_id as string) + "/costs" } : "\"document_id\" is required." },
  { name: "set_cost", title: "Set or clear costs", annotations: WRITE,
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: {
      document_id: DOC, ...RECORD,
      components: { type: "object", description: "A Design's OWN components: {\"<component id>\": {fields} | null}. null clears one. Linked instances are refused (linked_instance): set the origin document." },
      clear_cost: { type: "boolean", description: "Clear every cost record on this document." },
      expected_cost_revision: { type: "integer", description: "Refuse if the cost data changed since you read it (0: none yet)." },
      expected_revision: { type: "integer", description: "Refuse if the CAD document changed. A cost change never adds a CAD revision." } } },
    description: "Writes or clears a Part's cost record (send the fields directly) or a Design's own-component records (components). Omitted fields stay. Amounts are refused (currency_not_chosen) until the library currency is chosen. The Confidential Owner can pick it on the first set_cost by sending currency, while none is chosen yet and no costs are stored in another currency; after that, currency must match and can't be changed this way. Never runs a build and never changes the model, its revision, drawings or exports. Needs the costs:write scope, confidential access on the document, and Owner or Editor role." + PRIVATE,
    call: (a: Json) => { const d = str(a, "document_id"); if (!d) return "\"document_id\" is required."; const { document_id: _d, ...body } = a; return { method: "POST", path: base(d) + "/costs", body }; } },
  { name: "list_confidential_access", title: "Who has confidential access", annotations: READ,
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: { document_id: DOC } },
    description: "The library's Confidential Owner and who else has confidential access on this document. Only the Confidential Owner's token can read it (costs:read). No amounts.",
    call: (a: Json) => str(a, "document_id") ? { method: "GET", path: base(a.document_id as string) + "/confidential-access" } : "\"document_id\" is required." },
  { name: "grant_confidential_access", title: "Grant confidential access", annotations: WRITE,
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id", "email"], properties: { document_id: DOC, email: EMAIL, note: S("Optional reason, up to 300 characters.") } },
    description: "Gives a person confidential access (costs) on one document. Only when the Confidential Owner asked; their token only (costs:write). The person must already have a share on it (Reviewer or Editor); access never opens a document. Losing every role ends it. Audited.",
    call: (a: Json) => { const d = str(a, "document_id"), e = str(a, "email"); if (!d || !e) return "\"document_id\" and \"email\" are required."; return { method: "POST", path: base(d) + "/confidential-access", body: { email: e, ...(str(a, "note") ? { note: a.note } : {}) } }; } },
  { name: "revoke_confidential_access", title: "Revoke confidential access", annotations: { ...WRITE, destructiveHint: true },
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id", "email"], properties: { document_id: DOC, email: EMAIL } },
    description: "Ends a person's confidential access on this document (and a library-wide access kept after a transfer). The Confidential Owner's own access can't be revoked. Confidential Owner's token only (costs:write). Audited.",
    call: (a: Json) => { const d = str(a, "document_id"), e = str(a, "email"); if (!d || !e) return "\"document_id\" and \"email\" are required."; return { method: "POST", path: base(d) + "/confidential-access/revoke", body: { email: e } }; } },
  { name: "list_access_audit", title: "Confidential access audit trail", annotations: READ,
    inputSchema: { type: "object", additionalProperties: false, required: ["document_id"], properties: { document_id: DOC } },
    description: "The append-only trail for this document's library: Confidential Owner set and transfers, grants, revokes (including when someone lost every role), currency, and class changes to or from Public. Confidential Owner's token only (costs:read). No amounts.",
    call: (a: Json) => str(a, "document_id") ? { method: "GET", path: base(a.document_id as string) + "/access-audit" } : "\"document_id\" is required." },
];
