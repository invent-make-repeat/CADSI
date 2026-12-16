// CAD SI sign-in (email + one-time code), session, desktop OAuth and agent tokens, checked by this Worker and its
// AuthStore Durable Object. Nothing here starts or reaches the CAD container.
//
// - One gate: the CAD SI session made here by an emailed one-time code (Cloudflare Access is not used). The account is
//   keyed by the normalized email the person signs in with (accountIdFor), the same id earlier sign-ins used, so
//   existing workspaces and agent libraries stay theirs.
// - The allowed email domain is never written in source: only SHA-256 of the normalized domain (lowercase, exact
//   domain, no subdomains) is kept, in the ALLOWED_DOMAIN_HASHES secret, and a request's domain is hashed and compared to it.
// - Codes, session tokens, OAuth codes and refresh tokens are stored only as HMAC hashes (pepper kept in the DO).
// - OAuth codes, desktop tokens and agent tokens are stored only as HMAC hashes (pepper kept in the DO).
// - Agent tokens (cadsi_ag_...): long-lived, bound to one account, scope libraries:write, usable only on the agent
//   library API (src/library.ts). The secret is shown once at mint and never stored or logged.
// - Logs never contain an email address, a code or a token: at most a short hash prefix.
import { DurableObject } from "cloudflare:workers";
import { applyOwnerPatch, domainHashAllowed, effectiveDomainHashes, normalizeOwnerSettings, MAX_DOMAIN_HASHES, OWNER_BOUNDS, SIGN_OUT_EVERYONE, type OwnerSettings } from "./owner-bounds";
import { transferApply, transferLog, transferObjects, transferPending, transferPlan, transferSetPending, type TransferPending } from "./owner-transfer-store";
import { checksGet, checksPut, checksTables } from "./checks-store";
import { feedbackAdd, feedbackDecide, feedbackList, feedbackQueue, feedbackTables, feedbackTake, type FeedbackContext, type FeedbackStatus, type FeedbackType } from "./feedback-store";

export interface AuthEnv {
  AUTH: DurableObjectNamespace<AuthStore>;
  EMAIL: SendEmail;
  ALLOWED_DOMAIN_HASHES?: string;   // secret: comma-separated SHA-256 hex of each allowed email domain
}

// SHA-256 hex of each allowed domain (normalized). Never put a domain name or its hash in source: set the
// ALLOWED_DOMAIN_HASHES secret (comma-separated hex hashes) and index.ts loads it on every request. Unset = nobody can sign in.
const ALLOWED_DOMAIN_HASHES = new Set<string>();
/** Load the comma-separated SHA-256 domain hashes from the Worker secret (idempotent). */
export function configureAllowedDomains(csv: string | undefined): void {
  for (const h of (csv ?? "").split(",")) { const t = h.trim().toLowerCase(); if (/^[0-9a-f]{64}$/.test(t)) ALLOWED_DOMAIN_HASHES.add(t); }
}

export const FROM = { email: "auth@cadsi.studio", name: "CAD SI" };
const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;
// The web session length is the workspace owner's setting (src/owner-settings.ts, session_hours; 7 days unless changed).
// It applies to sessions made after a change; existing sessions keep the expiry they were given.
const ACCESS_TOKEN_S = 900;
const REFRESH_TOKEN_MS = 30 * 24 * 3600 * 1000;
const OAUTH_CODE_MS = 60 * 1000;
export const SESSION_COOKIE = "__Host-cadsi_session";
// MCP sign-in (OAuth 2.1 for Bots, src/mcp-oauth.ts): short-lived access tokens, rotating refresh tokens, one grant per Allow.
// MCP access and refresh lifetimes are owner settings too (mcp_access_minutes, mcp_refresh_days; 1 hour and 30 days by default).
export const MCP_ACCESS_S = OWNER_BOUNDS.mcp_access_minutes[2] * 60;
const MCP_CODE_MS = 5 * 60 * 1000;
const MCP_PENDING_MS = 10 * 60 * 1000;
const MCP_RESTART_MS = 24 * 3600 * 1000;
export const MCP_GRANTS_PER_ACCOUNT = 20;
export interface McpGrantMeta { id: string; client_id: string; name: string; redirect_host: string; scope: string; created_at: string; last_used: string | null; revoked_at: string | null; active: boolean }
export interface McpClient { client_id: string; client_name: string; redirect_uris: string[]; created_at: number }

// Rate limits: [max, window ms].
const LIMITS = {
  sendPerEmail: [3, 15 * 60 * 1000],
  sendPerIp: [10, 60 * 60 * 1000],
  verifyPerIp: [30, 60 * 60 * 1000],
  tokenPerIp: [60, 60 * 60 * 1000],
  // agentPerIp, agentPerToken and agentMintPerAccount are owner settings (agent_requests_per_hour, agent_mints_per_hour).
  assistantPerToken: [60, 60 * 60 * 1000],
} as const;

// Agent tokens: one per agent, revocable by the owner, limited to that owner's library.
export const AGENT_SCOPE = "libraries:write";
// Optional cost scopes, beside libraries:write (never instead of it). Off unless the person turns them on. A scope alone
// never gives cost access: the cost routes also check that the token's own account has confidential access (src/confidential.ts).
export const COST_SCOPES = ["costs:read", "costs:write"] as const;
/** A stored token scope is valid when it is libraries:write plus, optionally, costs:read and/or costs:write (any order). */
export function agentScopeOk(scope: string, allowTest = false): boolean {
  const parts = scope.split(" ");
  if (!parts.includes(AGENT_SCOPE) || new Set(parts).size !== parts.length) return false;
  return parts.every((p) => p === AGENT_SCOPE || (COST_SCOPES as readonly string[]).includes(p) || (allowTest && p === TEST_SCOPE));
}
// Grok test runs (src/agent-assistant.ts): agent tokens only, never an MCP sign-in connection. Off unless the owner turns
// it on for one token on the agent tokens page. It only reaches documents whose name starts with the test prefix.
export const TEST_SCOPE = "assistant:test";
export const scopeHasTest = (scope: string) => agentScopeOk(scope, true) && scope.split(" ").includes(TEST_SCOPE);
/** Adds or removes assistant:test on a scope string, keeping the rest. */
export function withTestScope(scope: string, on: boolean): string {
  const parts = scope.split(" ").filter((p) => p && p !== TEST_SCOPE);
  return (on ? [...parts, TEST_SCOPE] : parts).join(" ");
}
export const scopeHas = (scope: string, want: (typeof COST_SCOPES)[number]) => agentScopeOk(scope, true) && scope.split(" ").includes(want);
/** libraries:write plus the cost scopes asked for (unknown names are dropped). */
export function agentScopeString(extra: unknown): string {
  const asked = Array.isArray(extra) ? extra.filter((x): x is string => typeof x === "string") : [];
  return [AGENT_SCOPE, ...COST_SCOPES.filter((c) => asked.includes(c))].join(" ");
}
// Agent token lifetimes (default and longest) are owner settings: agent_token_default_days, agent_token_max_days.
const AGENT_TOKENS_PER_ACCOUNT = 20;

// The CADSI desktop app's public OAuth client (what /api/v1/capabilities advertises). Shape required by the desktop:
// app_ + 16 lowercase letters/digits, public, loopback redirect on any port.
export const DESKTOP_CLIENT = {
  client_id: "app_cadsidesktop0001",
  name: "CAD SI desktop",
  public: true,
  redirect_uri: "http://127.0.0.1/callback",
  redirect_ports: "any",
  scopes: ["designs:read", "profile"],
};
export const SERVER_ID = "srv_cadsistudioapex0001";
const SCOPE_TEXT: Record<string, string> = {
  "designs:read": "Read and download your CAD SI Studio parts and designs.",
  profile: "See your name and email address.",
};

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
export function randomToken(prefix: string, bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  const b64 = btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return prefix + b64;
}
export function randomCode(): string {
  // 6 digits, uniform (rejection sampling).
  const max = 4_294_967_296 - (4_294_967_296 % 1_000_000);
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    if (n! < max) return String(n! % 1_000_000).padStart(6, "0");
  }
}
export function randomId(prefix: string, length = 16): string {
  // lowercase letters/digits, uniform (36 * 7 = 252).
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) if (b < 252 && out.length < length) out += alphabet[b % 36];
  }
  return prefix + out;
}
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Lowercased address if it is a plain, single-@ email; otherwise null. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) return null;
  return email;
}
/** Local test harness only (test/harness.ts): lets a made-up test domain sign in. Never called by the Worker itself. */
export function allowDomainHashForTests(hash: string): void { ALLOWED_DOMAIN_HASHES.add(hash); }
/** Hash of an email's normalized domain (what the allow list holds). */
export const domainHashOf = (email: string) => sha256Hex(email.slice(email.lastIndexOf("@") + 1));
/** Allowed: a built-in hash the owner hasn't removed, or one the owner added (Settings, Workspace (owner)). */
export async function domainAllowed(email: string, env?: AuthEnv): Promise<boolean> {
  const hash = await domainHashOf(email);
  if (!env) return ALLOWED_DOMAIN_HASHES.has(hash);
  return domainHashAllowed(hash, ALLOWED_DOMAIN_HASHES, await store(env).ownerSettings());
}
/** Stable account id from the normalized email; never a display name, never "local". */
export async function accountIdFor(email: string): Promise<string> {
  return "acct_" + (await sha256Hex("cadsi-account:v1:" + email)).slice(0, 32);
}
export const logId = async (value: string) => (await sha256Hex("cadsi-log:" + value)).slice(0, 10);

export interface Person { id: string; email: string; name: string }
interface Grant { account: Person; scope: string; client_id: string }

type Json = Record<string, unknown>;
export interface AgentTokenMeta { id: string; client_id: string; label: string; scope: string; created_at: string; expires_at: string; last_used: string | null; revoked_at: string | null; active: boolean }
const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const unauthenticated = () =>
  json({ detail: { code: "unauthenticated", message: "Sign in to continue." } }, 401, { "www-authenticate": 'Bearer realm="cadsi"' });
const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status);

// ---------------------------------------------------------------------------------------------------------------
// Durable Object: everything that must persist. SQLite only; no container.
export class AuthStore extends DurableObject {
  private pepper: string;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS codes (email_key TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS rate (k TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_sign_in INTEGER NOT NULL)");
    // kind: web | access | refresh | refresh_used. family groups one desktop sign-in's tokens (revoked together).
    sql.exec("CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, account_id TEXT NOT NULL, client_id TEXT NOT NULL, scope TEXT NOT NULL, family TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS oauth_codes (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, scope TEXT NOT NULL, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    // Agent token metadata (never the secret; tokens.hash holds its HMAC). family in tokens = agent_tokens.id.
    sql.exec("CREATE TABLE IF NOT EXISTS agent_tokens (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, client_id TEXT NOT NULL, label TEXT NOT NULL, scope TEXT NOT NULL, log_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_used INTEGER, revoked_at INTEGER)");
    // MCP sign-in for Bots (src/mcp-oauth.ts). Tokens live in `tokens` (kinds mcp_access, mcp_refresh, mcp_refresh_used;
    // family = the grant id). Codes, pending requests and their CSRF values are stored only as HMAC hashes.
    sql.exec("CREATE TABLE IF NOT EXISTS mcp_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, created_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS mcp_grants (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, client_id TEXT NOT NULL, name TEXT NOT NULL, redirect_host TEXT NOT NULL, scope TEXT NOT NULL, created_at INTEGER NOT NULL, last_used INTEGER, revoked_at INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS mcp_codes (hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS mcp_pending (hash TEXT PRIMARY KEY, params TEXT NOT NULL, account_id TEXT, csrf TEXT, expires_at INTEGER NOT NULL)");
    // The checked authorization parameters (client, return address, state, PKCE challenge; no secret) kept 24 hours under a
    // separate keyed hash, so an old or used sign-in link can be restarted instead of dead-ending.
    sql.exec("CREATE TABLE IF NOT EXISTS mcp_pending_params (hash TEXT PRIMARY KEY, params TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    // Per-account agent library index (objects live in R2 under cadsi/libraries/<account_id>/).
    sql.exec("CREATE TABLE IF NOT EXISTS library_files (account_id TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY (account_id, path))");
    // Which CAD SI document each agent-library file became (src/library-cad.ts), and each account's library folder in the
    // CAD workspace. revision: the document revision this Worker last wrote; a higher one means the person edited it.
    sql.exec("CREATE TABLE IF NOT EXISTS library_cad (account_id TEXT NOT NULL, path TEXT NOT NULL, document_id TEXT, kind TEXT, imported_sha256 TEXT, revision INTEGER, source_hash TEXT, waiting_sha256 TEXT, failed_sha256 TEXT, error TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (account_id, path))");
    sql.exec("CREATE INDEX IF NOT EXISTS library_cad_document ON library_cad (document_id)");
    sql.exec("CREATE TABLE IF NOT EXISTS library_cad_retired (account_id TEXT NOT NULL, document_id TEXT NOT NULL, PRIMARY KEY (account_id, document_id))");
    sql.exec("CREATE TABLE IF NOT EXISTS library_cad_folder (account_id TEXT PRIMARY KEY, folder_id TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    // What the Worker last learned about each absorbed document of an account (src/library-docs.ts): its name, state
    // (present | in_trash | missing), folder, and the library file it came from. A document stays here, and stays listed,
    // after its library file is deleted. Rows are added lazily; the listing also reads library_cad and library_cad_retired.
    sql.exec("CREATE TABLE IF NOT EXISTS library_cad_docs (account_id TEXT NOT NULL, document_id TEXT NOT NULL, name TEXT, kind TEXT, revision INTEGER, file_path TEXT, state TEXT NOT NULL DEFAULT 'present', folder_id TEXT, checked_at INTEGER, updated_at INTEGER NOT NULL, components TEXT, PRIMARY KEY (account_id, document_id))");
    try { sql.exec("ALTER TABLE library_cad_docs ADD COLUMN components TEXT"); } catch { /* already there */ }
    // Folder share (src/shares.ts). cad_owner: who owns a CAD SI folder or document ("f" | "d"). Every account sees only
    // what it owns and what is shared with it. Items made before folder share have no row and no owner up their folder
    // chain: they belong to the workspace owner (meta workspace_owner), the person account that already had them.
    sql.exec("CREATE TABLE IF NOT EXISTS cad_owner (kind TEXT NOT NULL, item_id TEXT NOT NULL, account_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (kind, item_id))");
    // One row per person a folder is shared with, keyed by normalized email (an account may not exist yet).
    sql.exec("CREATE TABLE IF NOT EXISTS folder_shares (folder_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, added_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (folder_id, email))");
    sql.exec("CREATE INDEX IF NOT EXISTS folder_shares_email ON folder_shares (email)");
    // Page docs (src/pages.ts): stored web pages with their assets, as library items of their own. Content lives in R2
    // (content-addressed, cadsi/pages/<account>/blobs/<sha256>); each revision is a manifest of path -> blob. Nothing here
    // is ever deleted by an agent: a new revision adds rows, Trash is a state.
    sql.exec("CREATE TABLE IF NOT EXISTS page_docs (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, entry TEXT NOT NULL, folder_id TEXT, folder_path TEXT, linked TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS page_docs_account ON page_docs (account_id)");
    sql.exec("CREATE TABLE IF NOT EXISTS page_doc_revisions (doc_id TEXT NOT NULL, revision INTEGER NOT NULL, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, message TEXT NOT NULL, files INTEGER NOT NULL, bytes INTEGER NOT NULL, entry TEXT NOT NULL, nav TEXT, redirects TEXT, PRIMARY KEY (doc_id, revision))");
    sql.exec("CREATE TABLE IF NOT EXISTS page_doc_files (doc_id TEXT NOT NULL, revision INTEGER NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL, title TEXT, PRIMARY KEY (doc_id, revision, path))");
    sql.exec("CREATE TABLE IF NOT EXISTS page_drafts (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS page_draft_files (draft_id TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL, PRIMARY KEY (draft_id, path))");
    sql.exec("CREATE TABLE IF NOT EXISTS page_blobs (account_id TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (account_id, sha256))");
    // Security class (src/doc-class.ts). A page doc's class lives here (NULL: never chosen, which counts as confidential);
    // a Part or Design's class lives in its project.steve on the CAD server. Every change by a Bot is in class_audit.
    try { sql.exec("ALTER TABLE page_docs ADD COLUMN classification TEXT"); } catch { /* already there */ }
    sql.exec("CREATE TABLE IF NOT EXISTS class_audit (at INTEGER NOT NULL, account_id TEXT NOT NULL, actor TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL, before TEXT, after TEXT NOT NULL, via TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS class_audit_account ON class_audit (account_id, at)");
    // A class asked for with a library file upload, applied when the library sync absorbs that file into a document.
    sql.exec("CREATE TABLE IF NOT EXISTS library_class_wanted (account_id TEXT NOT NULL, path TEXT NOT NULL, classification TEXT NOT NULL, actor TEXT NOT NULL, requested_at INTEGER NOT NULL, PRIMARY KEY (account_id, path))");
    // Products (src/products.ts): the top-level object of a library. No geometry: a name, where it lives (the top folder of
    // a library, one per library), the Design(s) it holds and its docs (page docs). Every change is a new revision;
    // Trash is a state; nothing is ever deleted.
    sql.exec("CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, folder_id TEXT NOT NULL, design_ids TEXT NOT NULL, docs_ids TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS products_folder ON products (folder_id)");
    sql.exec("CREATE TABLE IF NOT EXISTS product_revisions (product_id TEXT NOT NULL, revision INTEGER NOT NULL, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, message TEXT NOT NULL, name TEXT NOT NULL, folder_id TEXT NOT NULL, design_ids TEXT NOT NULL, docs_ids TEXT NOT NULL, PRIMARY KEY (product_id, revision))");
    // Private costs, stage 1 (src/confidential.ts, src/private-costs.ts). Kept here, in the Worker's auth store, and never in
    // the CAD document folder (that tree is copied to R2) or the container: the CAD server never sees a cost.
    // conf_owner: the one named Confidential Owner of each library (apart from the Owner role and from who made a document).
    // conf_grants: confidential access on one document (document_id) or, after a transfer, library-wide for the previous
    // Confidential Owner (document_id '*'). Rows are never deleted; a revoke only fills revoked_at once.
    // conf_audit: append-only trail (first set, transfers, recovery, grants, revokes, role-loss revokes, Public class changes).
    // No amounts are ever written to it. cost_sidecar: one row per document, with its own cost_revision.
    sql.exec("CREATE TABLE IF NOT EXISTS conf_owner (library_key TEXT PRIMARY KEY, account_id TEXT NOT NULL, email TEXT NOT NULL, set_at INTEGER NOT NULL, set_by TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS conf_grants (id TEXT PRIMARY KEY, library_key TEXT NOT NULL, document_id TEXT NOT NULL, email TEXT NOT NULL, account_id TEXT NOT NULL, note TEXT, granted_by TEXT NOT NULL, granted_at INTEGER NOT NULL, revoked_at INTEGER, revoked_by TEXT, revoke_reason TEXT)");
    sql.exec("CREATE INDEX IF NOT EXISTS conf_grants_doc ON conf_grants (document_id, email)");
    sql.exec("CREATE INDEX IF NOT EXISTS conf_grants_lib ON conf_grants (library_key)");
    sql.exec("CREATE TABLE IF NOT EXISTS conf_audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, library_key TEXT NOT NULL, document_id TEXT, actor_account TEXT NOT NULL, actor_email TEXT, action TEXT NOT NULL, target_email TEXT, old_class TEXT, new_class TEXT, detail TEXT, via TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS conf_audit_lib ON conf_audit (library_key, seq)");
    sql.exec("CREATE TABLE IF NOT EXISTS cost_sidecar (document_id TEXT PRIMARY KEY, library_key TEXT NOT NULL, cost_revision INTEGER NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS cost_sidecar_lib ON cost_sidecar (library_key)");
    sql.exec("CREATE TABLE IF NOT EXISTS cost_settings (library_key TEXT PRIMARY KEY, currency TEXT NOT NULL, set_at INTEGER NOT NULL, set_by TEXT NOT NULL)");
    // Step-up confirmations: an emailed code for the first set / transfer of a Confidential Owner, and the one-time confirm
    // value of a Public-class warning. Only HMAC hashes are kept.
    sql.exec("CREATE TABLE IF NOT EXISTS conf_confirm (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, purpose TEXT NOT NULL, secret_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL)");
    feedbackTables(sql);   // bug reports and enhancement suggestions (src/feedback.ts)
    checksTables(sql);     // saved checks per document (src/checks.ts)
    if (!sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'workspace_owner'").toArray()[0]) this.chooseWorkspaceOwner();
    const row = sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'pepper'").toArray()[0];
    if (row) this.pepper = row.v;
    else {
      this.pepper = randomToken("", 32);
      sql.exec("INSERT INTO meta (k, v) VALUES ('pepper', ?)", this.pepper);
    }
  }

  // ---- Workspace owner settings (src/owner-settings.ts): one JSON row in meta, read on each use ----
  private settings(): OwnerSettings {
    const row = this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'owner_settings'").toArray()[0];
    let raw: unknown = null;
    try { raw = row ? JSON.parse(row.v) : null; } catch { raw = null; }
    return normalizeOwnerSettings(raw);
  }
  private saveSettings(next: OwnerSettings) {
    this.ctx.storage.sql.exec("INSERT INTO meta (k, v) VALUES ('owner_settings', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", JSON.stringify({ ...next, updated_at: Date.now() }));
  }
  async ownerSettings(): Promise<OwnerSettings> { return this.settings(); }
  async ownerSettingsView(ownerEmail: string) {
    const s = this.settings();
    const own = await domainHashOf(ownerEmail);
    return {
      settings: s, bounds: OWNER_BOUNDS,
      domains: { builtin: [...ALLOWED_DOMAIN_HASHES].sort(), added: s.domains_added, removed: s.domains_removed, effective: effectiveDomainHashes(ALLOWED_DOMAIN_HASHES, s), own: own, max: MAX_DOMAIN_HASHES },
      exports: { off: true, locked: true, note: "Exports stay off in this build: the export routes are refused in code." },
      sign_out_confirm: SIGN_OUT_EVERYONE,
      sessions: { active: this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM tokens WHERE kind = 'web' AND expires_at > ?", Date.now()).one().n },
    };
  }
  async ownerSettingsPut(body: Record<string, unknown>): Promise<{ changed: string[] } | { error: string; message: string }> {
    const result = applyOwnerPatch(this.settings(), body);
    if ("error" in result) return result;
    if (result.changed.length) this.saveSettings(result.settings);
    return { changed: result.changed };
  }
  async ownerDomainAdd(hash: string): Promise<"ok" | "too_many"> {
    const s = this.settings();
    if (domainHashAllowed(hash, ALLOWED_DOMAIN_HASHES, s)) return "ok";
    const removed = s.domains_removed.filter((h) => h !== hash);
    const added = ALLOWED_DOMAIN_HASHES.has(hash) ? s.domains_added : [...s.domains_added, hash];
    if (added.length > MAX_DOMAIN_HASHES) return "too_many";
    this.saveSettings({ ...s, domains_added: added, domains_removed: removed });
    return "ok";
  }
  async ownerDomainRemove(hash: string, ownerEmail: string): Promise<"ok" | "own_domain" | "last_domain" | "not_found"> {
    const s = this.settings();
    if (!domainHashAllowed(hash, ALLOWED_DOMAIN_HASHES, s)) return "not_found";
    if (hash === await domainHashOf(ownerEmail)) return "own_domain";
    if (effectiveDomainHashes(ALLOWED_DOMAIN_HASHES, s).length <= 1) return "last_domain";
    const added = s.domains_added.filter((h) => h !== hash);
    const removed = ALLOWED_DOMAIN_HASHES.has(hash) ? [...new Set([...s.domains_removed, hash])] : s.domains_removed;
    this.saveSettings({ ...s, domains_added: added, domains_removed: removed });
    return "ok";
  }
  /** Ends web sessions: one account's, or (null) everyone's. Agent tokens and MCP connections are not touched. */
  async endWebSessions(accountId: string | null): Promise<number> {
    const sql = this.ctx.storage.sql;
    const n = accountId === null ? sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM tokens WHERE kind = 'web'").one().n
      : sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM tokens WHERE kind = 'web' AND account_id = ?", accountId).one().n;
    if (accountId === null) sql.exec("DELETE FROM tokens WHERE kind = 'web'");
    else sql.exec("DELETE FROM tokens WHERE kind = 'web' AND account_id = ?", accountId);
    return n;
  }
  private agentLimit(): [number, number] { return [this.settings().agent_requests_per_hour, 60 * 60 * 1000]; }

  private async mac(value: string): Promise<string> {
    const key = await crypto.subtle.importKey("raw", enc.encode(this.pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return hex(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
  }

  private sweep(now: number) {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM codes WHERE expires_at < ?", now);
    sql.exec("DELETE FROM tokens WHERE expires_at < ?", now);
    sql.exec("DELETE FROM oauth_codes WHERE expires_at < ?", now);
    sql.exec("DELETE FROM mcp_codes WHERE expires_at < ?", now);
    sql.exec("DELETE FROM mcp_pending WHERE expires_at < ?", now);
    sql.exec("DELETE FROM mcp_pending_params WHERE expires_at < ?", now);
    sql.exec("DELETE FROM rate WHERE window_start < ?", now - 24 * 3600 * 1000);
  }

  /** Counts one hit; true when still within the limit. */
  async hit(key: string, max: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const k = await this.mac("rate:" + key);
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ window_start: number; n: number }>("SELECT window_start, n FROM rate WHERE k = ?", k).toArray()[0];
    if (!row || now - row.window_start > windowMs) {
      sql.exec("INSERT INTO rate (k, window_start, n) VALUES (?, ?, 1) ON CONFLICT(k) DO UPDATE SET window_start = excluded.window_start, n = 1", k, now);
      return true;
    }
    if (row.n >= max) return false;
    sql.exec("UPDATE rate SET n = n + 1 WHERE k = ?", k);
    return true;
  }

  /** A new code for an (already allowed) address, or null when that address is over its send limit. */
  async newCode(email: string): Promise<string | null> {
    const now = Date.now();
    this.sweep(now);
    if (!(await this.hit("send-email:" + email, ...LIMITS.sendPerEmail))) return null;
    const code = randomCode();
    const emailKey = await this.mac("email:" + email);
    this.ctx.storage.sql.exec(
      "INSERT INTO codes (email_key, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0) ON CONFLICT(email_key) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0",
      emailKey, await this.mac("code:" + email + ":" + code), now + CODE_TTL_MS);
    return code;
  }

  /** Checks a code; on success creates or updates the account and returns a new web session token. */
  async verifyCode(email: string, code: string): Promise<{ token: string; person: Person; session_s: number } | null> {
    const now = Date.now();
    this.sweep(now);
    const sql = this.ctx.storage.sql;
    const emailKey = await this.mac("email:" + email);
    const row = sql.exec<{ code_hash: string; expires_at: number; attempts: number }>(
      "SELECT code_hash, expires_at, attempts FROM codes WHERE email_key = ?", emailKey).toArray()[0];
    if (!row || row.expires_at < now || row.attempts >= CODE_MAX_ATTEMPTS) return null;
    if (!timingSafeEqual(row.code_hash, await this.mac("code:" + email + ":" + code))) {
      sql.exec("UPDATE codes SET attempts = attempts + 1 WHERE email_key = ?", emailKey);
      return null;
    }
    sql.exec("DELETE FROM codes WHERE email_key = ?", emailKey);   // a code works once
    const id = await accountIdFor(email);
    const name = email.slice(0, email.indexOf("@"));
    sql.exec("INSERT INTO accounts (id, email, name, created_at, last_sign_in) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET last_sign_in = excluded.last_sign_in",
      id, email, name, now, now);
    const token = randomToken("cadsi_ws_");
    const sessionMs = this.settings().session_hours * 3600 * 1000;   // the owner's setting at sign-in; later changes don't move it
    sql.exec("INSERT INTO tokens (hash, kind, account_id, client_id, scope, family, expires_at) VALUES (?, 'web', ?, 'web', 'web', ?, ?)",
      await this.mac("token:" + token), id, randomToken("", 12), now + sessionMs);
    return { token, person: this.person(id)!, session_s: sessionMs / 1000 };
  }

  /** The account for a normalized email (created on first sight). Same id as verifyCode makes. */
  async ensureAccount(email: string): Promise<Person> {
    const now = Date.now();
    const id = await accountIdFor(email);
    const name = email.slice(0, email.indexOf("@"));
    const sql = this.ctx.storage.sql;
    const known = this.person(id);
    if (!known) sql.exec("INSERT INTO accounts (id, email, name, created_at, last_sign_in) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING", id, email, name, now, now);
    else sql.exec("UPDATE accounts SET last_sign_in = ? WHERE id = ? AND last_sign_in < ?", now, id, now - 3600 * 1000);
    return known ?? this.person(id)!;
  }

  private person(id: string): Person | null {
    const row = this.ctx.storage.sql.exec<{ id: string; email: string; name: string }>("SELECT id, email, name FROM accounts WHERE id = ?", id).toArray()[0];
    return row ? { id: row.id, email: row.email, name: row.name } : null;
  }

  /** The grant behind a token of the given kind, or null. */
  async lookup(token: string, kind: "web" | "access"): Promise<Grant | null> {
    const now = Date.now();
    const row = this.ctx.storage.sql.exec<{ account_id: string; client_id: string; scope: string; expires_at: number }>(
      "SELECT account_id, client_id, scope, expires_at FROM tokens WHERE hash = ? AND kind = ?", await this.mac("token:" + token), kind).toArray()[0];
    if (!row || row.expires_at < now) return null;
    const account = this.person(row.account_id);
    return account ? { account, scope: row.scope, client_id: row.client_id } : null;
  }

  async endWebSession(token: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM tokens WHERE hash = ? AND kind = 'web'", await this.mac("token:" + token));
  }

  async newAuthorizationCode(accountId: string, clientId: string, redirectUri: string, scope: string, challenge: string): Promise<string> {
    const code = randomToken("cadsi_ac_");
    this.ctx.storage.sql.exec("INSERT INTO oauth_codes (hash, account_id, client_id, redirect_uri, scope, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      await this.mac("oauth-code:" + code), accountId, clientId, redirectUri, scope, challenge, Date.now() + OAUTH_CODE_MS);
    return code;
  }

  private async issue(accountId: string, clientId: string, scope: string, family: string) {
    const now = Date.now();
    const access = randomToken("cadsi_at_"), refresh = randomToken("cadsi_rt_");
    const sql = this.ctx.storage.sql;
    sql.exec("INSERT INTO tokens (hash, kind, account_id, client_id, scope, family, expires_at) VALUES (?, 'access', ?, ?, ?, ?, ?)",
      await this.mac("token:" + access), accountId, clientId, scope, family, now + ACCESS_TOKEN_S * 1000);
    sql.exec("INSERT INTO tokens (hash, kind, account_id, client_id, scope, family, expires_at) VALUES (?, 'refresh', ?, ?, ?, ?, ?)",
      await this.mac("token:" + refresh), accountId, clientId, scope, family, now + REFRESH_TOKEN_MS);
    return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: ACCESS_TOKEN_S, scope };
  }

  /** authorization_code grant. Returns tokens or an OAuth error code. */
  async exchangeCode(code: string, clientId: string, redirectUri: string, verifier: string): Promise<Json | { error: string }> {
    const now = Date.now();
    this.sweep(now);
    const sql = this.ctx.storage.sql;
    const hash = await this.mac("oauth-code:" + code);
    const row = sql.exec<{ account_id: string; client_id: string; redirect_uri: string; scope: string; challenge: string; expires_at: number }>(
      "SELECT account_id, client_id, redirect_uri, scope, challenge, expires_at FROM oauth_codes WHERE hash = ?", hash).toArray()[0];
    sql.exec("DELETE FROM oauth_codes WHERE hash = ?", hash);   // once, whatever happens
    if (!row || row.expires_at < now || row.client_id !== clientId || row.redirect_uri !== redirectUri) return { error: "invalid_grant" };
    const digest = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    if (!timingSafeEqual(challenge, row.challenge)) return { error: "invalid_grant" };
    return this.issue(row.account_id, clientId, row.scope, randomToken("", 12));
  }

  /** refresh_token grant with rotation. A refresh token used twice ends that whole sign-in. */
  async refresh(token: string, clientId: string): Promise<Json | { error: string }> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const hash = await this.mac("token:" + token);
    const row = sql.exec<{ kind: string; account_id: string; client_id: string; scope: string; family: string; expires_at: number }>(
      "SELECT kind, account_id, client_id, scope, family, expires_at FROM tokens WHERE hash = ? AND kind IN ('refresh', 'refresh_used')", hash).toArray()[0];
    if (!row || row.client_id !== clientId) return { error: "invalid_grant" };
    if (row.kind === "refresh_used") {
      sql.exec("DELETE FROM tokens WHERE family = ?", row.family);
      console.log(JSON.stringify({ kind: "auth-refresh-reuse", family: await logId(row.family) }));
      return { error: "invalid_grant" };
    }
    if (row.expires_at < now) return { error: "invalid_grant" };
    sql.exec("UPDATE tokens SET kind = 'refresh_used' WHERE hash = ?", hash);
    sql.exec("DELETE FROM tokens WHERE family = ? AND kind = 'access'", row.family);
    return this.issue(row.account_id, clientId, row.scope, row.family);
  }

  /** Revokes the sign-in a token belongs to (best effort; unknown tokens are fine). */
  async revoke(token: string, clientId: string): Promise<void> {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ family: string; client_id: string }>("SELECT family, client_id FROM tokens WHERE hash = ? AND kind != 'web'",
      await this.mac("token:" + token)).toArray()[0];
    if (row && row.client_id === clientId) sql.exec("DELETE FROM tokens WHERE family = ?", row.family);
  }

  // ---- Agent tokens ----
  // (AgentTokenMeta is a concrete type so the RPC return types stay serializable.)
  private agentMeta(row: { id: string; client_id: string; label: string; scope: string; created_at: number; expires_at: number; last_used: number | null; revoked_at: number | null }) {
    const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);
    const meta: AgentTokenMeta = {
      id: row.id, client_id: row.client_id, label: row.label, scope: row.scope, created_at: iso(row.created_at)!, expires_at: iso(row.expires_at)!,
      last_used: iso(row.last_used), revoked_at: iso(row.revoked_at), active: !row.revoked_at && row.expires_at > Date.now() };
    return meta;
  }

  /** Mints an agent token for an account. The secret is returned once and only its HMAC is stored. */
  async mintAgentToken(accountId: string, label: string, days: number, costScopes: string[] = [], testScope = false): Promise<{ token: string; meta: AgentTokenMeta } | { error: string }> {
    const now = Date.now();
    this.sweep(now);
    const sql = this.ctx.storage.sql;
    if (!(await this.hit("agent-mint:" + accountId, this.settings().agent_mints_per_hour, 60 * 60 * 1000))) return { error: "rate_limited" };
    const active = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM agent_tokens WHERE account_id = ? AND revoked_at IS NULL AND expires_at > ?", accountId, now).one().n;
    if (active >= AGENT_TOKENS_PER_ACCOUNT) return { error: "too_many_tokens" };
    const token = randomToken("cadsi_ag_");
    const id = randomId("agt_"), clientId = randomId("app_"), expires = now + days * 24 * 3600 * 1000;
    const hash = await this.mac("token:" + token);
    const scope = withTestScope(agentScopeString(costScopes), testScope);
    sql.exec("INSERT INTO tokens (hash, kind, account_id, client_id, scope, family, expires_at) VALUES (?, 'agent', ?, ?, ?, ?, ?)",
      hash, accountId, clientId, scope, id, expires);
    sql.exec("INSERT INTO agent_tokens (id, account_id, client_id, label, scope, log_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id, accountId, clientId, label, scope, hash.slice(0, 10), now, expires);
    console.log(JSON.stringify({ kind: "agent-token-minted", token: hash.slice(0, 10) }));
    const row = sql.exec<Parameters<AuthStore["agentMeta"]>[0]>("SELECT * FROM agent_tokens WHERE id = ?", id).one();
    return { token, meta: this.agentMeta(row) };
  }

  async listAgentTokens(accountId: string): Promise<AgentTokenMeta[]> {
    return this.ctx.storage.sql.exec<Parameters<AuthStore["agentMeta"]>[0]>(
      "SELECT * FROM agent_tokens WHERE account_id = ? ORDER BY created_at DESC LIMIT 100", accountId).toArray().map((r) => this.agentMeta(r));
  }

  /** Revokes one of the account's agent tokens by id. False if the account has no such token. */
  /** The owner turns Grok test runs (assistant:test) on or off for one of their agent tokens. Same secret, no new token. */
  async setAgentTokenTestScope(accountId: string, id: string, on: boolean): Promise<string | null> {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ scope: string; revoked_at: number | null; expires_at: number }>("SELECT scope, revoked_at, expires_at FROM agent_tokens WHERE id = ? AND account_id = ?", id, accountId).toArray()[0];
    if (!row || row.revoked_at || row.expires_at < Date.now()) return null;
    const scope = withTestScope(row.scope, on);
    sql.exec("UPDATE agent_tokens SET scope = ? WHERE id = ?", scope, id);
    sql.exec("UPDATE tokens SET scope = ? WHERE kind = 'agent' AND family = ? AND account_id = ?", scope, id, accountId);
    console.log(JSON.stringify({ kind: "agent-token-test-scope", on }));
    return scope;
  }
  /** Grok test runs: per-token rate limit plus one run at a time per token (a lease that ends by itself after leaseMs). */
  async assistantStart(tokenId: string, leaseMs: number): Promise<"ok" | "rate_limited" | "busy"> {
    const sql = this.ctx.storage.sql, now = Date.now();
    sql.exec("CREATE TABLE IF NOT EXISTS assistant_runs (token_id TEXT PRIMARY KEY, until INTEGER NOT NULL)");
    const held = sql.exec<{ until: number }>("SELECT until FROM assistant_runs WHERE token_id = ?", tokenId).toArray()[0];
    if (held && held.until > now) return "busy";
    if (!(await this.hit("assistant:" + tokenId, ...LIMITS.assistantPerToken))) return "rate_limited";
    sql.exec("INSERT OR REPLACE INTO assistant_runs (token_id, until) VALUES (?, ?)", tokenId, now + leaseMs);
    return "ok";
  }
  async assistantEnd(tokenId: string): Promise<void> {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS assistant_runs (token_id TEXT PRIMARY KEY, until INTEGER NOT NULL)");
    sql.exec("DELETE FROM assistant_runs WHERE token_id = ?", tokenId);
  }
  async revokeAgentToken(accountId: string, id: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ log_id: string; revoked_at: number | null }>("SELECT log_id, revoked_at FROM agent_tokens WHERE id = ? AND account_id = ?", id, accountId).toArray()[0];
    if (!row) return false;
    sql.exec("DELETE FROM tokens WHERE kind = 'agent' AND family = ? AND account_id = ?", id, accountId);
    if (!row.revoked_at) sql.exec("UPDATE agent_tokens SET revoked_at = ? WHERE id = ?", Date.now(), id);
    console.log(JSON.stringify({ kind: "agent-token-revoked", token: row.log_id }));
    return true;
  }


  // ---- MCP sign-in (OAuth 2.1 for Bots; HTTP side in src/mcp-oauth.ts) ----
  /** Dynamic client registration: a public client (PKCE, no secret) with exact redirect URIs. */
  async mcpRegister(name: string, redirectUris: string[]): Promise<McpClient> {
    const id = randomId("mcp_", 24), now = Date.now();
    this.ctx.storage.sql.exec("INSERT INTO mcp_clients (id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)", id, name, JSON.stringify(redirectUris), now);
    return { client_id: id, client_name: name, redirect_uris: redirectUris, created_at: now };
  }
  async mcpClient(id: string): Promise<McpClient | null> {
    const r = this.ctx.storage.sql.exec<{ id: string; name: string; redirect_uris: string; created_at: number }>("SELECT * FROM mcp_clients WHERE id = ?", id).toArray()[0];
    return r ? { client_id: r.id, client_name: r.name, redirect_uris: JSON.parse(r.redirect_uris) as string[], created_at: r.created_at } : null;
  }
  /** Keeps a checked authorization request across sign-in and consent (10 minutes). Returns its handle. */
  async mcpPendingNew(params: Record<string, string>): Promise<string> {
    this.sweep(Date.now());
    const handle = randomToken("mcpr_");
    this.ctx.storage.sql.exec("INSERT INTO mcp_pending (hash, params, expires_at) VALUES (?, ?, ?)", await this.mac("mcp-pending:" + handle), JSON.stringify(params), Date.now() + MCP_PENDING_MS);
    this.ctx.storage.sql.exec("INSERT INTO mcp_pending_params (hash, params, expires_at) VALUES (?, ?, ?)", await this.mac("mcp-restart:" + handle), JSON.stringify(params), Date.now() + MCP_RESTART_MS);
    return handle;
  }
  /** An old, expired or already-used sign-in link: starts the same checked request again under a new handle (never a grant;
   *  the person still signs in and chooses Allow on a fresh consent page). Null when the link is unknown or over a day old. */
  async mcpPendingRestart(handle: string): Promise<string | null> {
    const r = this.ctx.storage.sql.exec<{ params: string; expires_at: number }>("SELECT params, expires_at FROM mcp_pending_params WHERE hash = ?", await this.mac("mcp-restart:" + handle)).toArray()[0];
    if (!r || r.expires_at <= Date.now()) return null;
    return this.mcpPendingNew(JSON.parse(r.params) as Record<string, string>);
  }
  async mcpPendingGet(handle: string): Promise<Record<string, string> | null> {
    const r = this.ctx.storage.sql.exec<{ params: string; expires_at: number }>("SELECT params, expires_at FROM mcp_pending WHERE hash = ?", await this.mac("mcp-pending:" + handle)).toArray()[0];
    return r && r.expires_at > Date.now() ? JSON.parse(r.params) as Record<string, string> : null;
  }
  /** The consent form's CSRF value: a keyed hash of this request and the signed-in account. Reading it writes and
   *  consumes nothing, so every render (a reload, a prefetch, a second tab) gives a value that works; only the POST
   *  uses the request up, once. */
  private async mcpCsrfFor(handle: string, accountId: string): Promise<string> {
    return this.mac("mcp-csrf:v2:" + handle + ":" + accountId);
  }
  async mcpPendingCsrf(handle: string, accountId: string): Promise<string | null> {
    if (!(await this.mcpPendingGet(handle))) return null;
    return this.mcpCsrfFor(handle, accountId);
  }
  /** Takes the request once: only for the account the consent page was shown to, with that page's CSRF value. */
  async mcpPendingTake(handle: string, accountId: string, csrf: string): Promise<Record<string, string> | null> {
    const hash = await this.mac("mcp-pending:" + handle);
    const sql = this.ctx.storage.sql;
    const r = sql.exec<{ params: string; expires_at: number }>("SELECT params, expires_at FROM mcp_pending WHERE hash = ?", hash).toArray()[0];
    if (!r || r.expires_at <= Date.now() || !timingSafeEqual(csrf, await this.mcpCsrfFor(handle, accountId))) return null;
    sql.exec("DELETE FROM mcp_pending WHERE hash = ?", hash);
    return JSON.parse(r.params) as Record<string, string>;
  }
  /** Allow: a new grant for this account and client, and a one-time code (5 minutes) bound to the redirect and PKCE. */
  async mcpGrantCode(accountId: string, p: { client_id: string; client_name: string; redirect_uri: string; code_challenge: string }): Promise<{ code: string } | { error: string }> {
    const sql = this.ctx.storage.sql, now = Date.now();
    if (!this.person(accountId)) return { error: "access_denied" };
    const active = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM mcp_grants WHERE account_id = ? AND revoked_at IS NULL", accountId).one().n;
    if (active >= MCP_GRANTS_PER_ACCOUNT) return { error: "too_many_grants" };
    // A retry for the same Bot app: earlier Allows that were never exchanged for tokens (the Bot never came back) end here,
    // so they don't pile up as phantom connections.
    for (const o of sql.exec<{ id: string }>("SELECT g.id FROM mcp_grants g WHERE g.account_id = ? AND g.client_id = ? AND g.revoked_at IS NULL AND g.last_used IS NULL AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.family = g.id)", accountId, p.client_id).toArray()) {
      await this.mcpEndGrant(o.id, "retry-superseded");
    }
    const grant = randomId("grt_");
    sql.exec("INSERT INTO mcp_grants (id, account_id, client_id, name, redirect_host, scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      grant, accountId, p.client_id, p.client_name, new URL(p.redirect_uri).host || new URL(p.redirect_uri).protocol, AGENT_SCOPE, now);
    const code = randomToken("cadsi_mc_");
    sql.exec("INSERT INTO mcp_codes (hash, grant_id, client_id, redirect_uri, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      await this.mac("mcp-code:" + code), grant, p.client_id, p.redirect_uri, p.code_challenge, now + MCP_CODE_MS);
    console.log(JSON.stringify({ kind: "mcp-grant-allowed", grant: await logId(grant) }));
    return { code };
  }
  private liveGrant(id: string): { account_id: string; client_id: string; scope: string } | null {
    const g = this.ctx.storage.sql.exec<{ account_id: string; client_id: string; scope: string; revoked_at: number | null }>("SELECT account_id, client_id, scope, revoked_at FROM mcp_grants WHERE id = ?", id).toArray()[0];
    return g && !g.revoked_at && this.person(g.account_id) ? g : null;
  }
  private async mcpTokens(grant: string, clientId: string, scope: string, accountId: string): Promise<Json> {
    const sql = this.ctx.storage.sql, now = Date.now();
    const access = randomToken("cadsi_mt_"), refresh = randomToken("cadsi_mr_");
    const set = this.settings(), accessS = set.mcp_access_minutes * 60;
    sql.exec("INSERT INTO tokens (hash, kind, account_id, client_id, scope, family, expires_at) VALUES (?, 'mcp_access', ?, ?, ?, ?, ?)", await this.mac("token:" + access), accountId, clientId, scope, grant, now + accessS * 1000);
    sql.exec("INSERT INTO tokens (hash, kind, account_id, client_id, scope, family, expires_at) VALUES (?, 'mcp_refresh', ?, ?, ?, ?, ?)", await this.mac("token:" + refresh), accountId, clientId, scope, grant, now + set.mcp_refresh_days * 24 * 3600 * 1000);
    return { access_token: access, token_type: "Bearer", expires_in: accessS, refresh_token: refresh, scope };
  }
  /** authorization_code grant: the code once, the same client and redirect, and the PKCE S256 verifier. */
  async mcpExchange(code: string, clientId: string, redirectUri: string, verifier: string): Promise<Json | { error: string }> {
    const sql = this.ctx.storage.sql, now = Date.now();
    if (!code.startsWith("cadsi_mc_") || code.length > 100) return { error: "invalid_grant" };
    const hash = await this.mac("mcp-code:" + code);
    const row = sql.exec<{ grant_id: string; client_id: string; redirect_uri: string; challenge: string; expires_at: number }>("SELECT grant_id, client_id, redirect_uri, challenge, expires_at FROM mcp_codes WHERE hash = ?", hash).toArray()[0];
    sql.exec("DELETE FROM mcp_codes WHERE hash = ?", hash);   // once, whatever happens
    if (!row) return { error: "invalid_grant" };
    const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    if (row.expires_at < now || row.client_id !== clientId || row.redirect_uri !== redirectUri || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !timingSafeEqual(challenge, row.challenge)) {
      return { error: "invalid_grant" };
    }
    const g = this.liveGrant(row.grant_id);
    if (!g || g.client_id !== clientId) return { error: "invalid_grant" };
    return this.mcpTokens(row.grant_id, clientId, g.scope, g.account_id);
  }
  /** refresh_token grant with rotation. A refresh token used twice ends that whole grant (every token of it). */
  async mcpRefresh(token: string, clientId: string): Promise<Json | { error: string }> {
    const sql = this.ctx.storage.sql, now = Date.now();
    if (!token.startsWith("cadsi_mr_") || token.length > 100) return { error: "invalid_grant" };
    const hash = await this.mac("token:" + token);
    const row = sql.exec<{ kind: string; client_id: string; family: string; expires_at: number }>("SELECT kind, client_id, family, expires_at FROM tokens WHERE hash = ? AND kind IN ('mcp_refresh', 'mcp_refresh_used')", hash).toArray()[0];
    if (!row || row.client_id !== clientId) return { error: "invalid_grant" };
    if (row.kind === "mcp_refresh_used") {
      await this.mcpEndGrant(row.family, "refresh-reuse");
      return { error: "invalid_grant" };
    }
    if (row.expires_at < now) return { error: "invalid_grant" };
    const g = this.liveGrant(row.family);
    if (!g) return { error: "invalid_grant" };
    sql.exec("UPDATE tokens SET kind = 'mcp_refresh_used' WHERE hash = ?", hash);
    return this.mcpTokens(row.family, clientId, g.scope, g.account_id);
  }
  /** RFC 7009: revoking an access or refresh token ends its whole grant. Unknown tokens are ignored. */
  async mcpRevokeToken(token: string, clientId: string | null): Promise<void> {
    if (!/^cadsi_m[tr]_[A-Za-z0-9_-]{20,100}$/.test(token)) return;
    const row = this.ctx.storage.sql.exec<{ client_id: string; family: string }>("SELECT client_id, family FROM tokens WHERE hash = ? AND kind IN ('mcp_access', 'mcp_refresh', 'mcp_refresh_used')", await this.mac("token:" + token)).toArray()[0];
    if (row && (clientId === null || row.client_id === clientId)) await this.mcpEndGrant(row.family, "client-revoke");
  }
  private async mcpEndGrant(grant: string, why: string): Promise<void> {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM tokens WHERE family = ? AND kind IN ('mcp_access', 'mcp_refresh', 'mcp_refresh_used')", grant);
    sql.exec("DELETE FROM mcp_codes WHERE grant_id = ?", grant);
    sql.exec("UPDATE mcp_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", Date.now(), grant);
    console.log(JSON.stringify({ kind: "mcp-grant-ended", why, grant: await logId(grant) }));
  }
  /** Checks an MCP access token (kind, expiry, live grant) and the agent rate limits, like agentGrant. */
  async mcpAccess(token: string, ip: string): Promise<{ account_id: string; token_id: string; scope: string } | { error: "invalid_token" | "rate_limited" }> {
    const now = Date.now();
    if (!(await this.hit("agent-ip:" + ip, ...this.agentLimit()))) return { error: "rate_limited" };
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ account_id: string; client_id: string; scope: string; family: string; expires_at: number }>(
      "SELECT account_id, client_id, scope, family, expires_at FROM tokens WHERE hash = ? AND kind = 'mcp_access'", await this.mac("token:" + token)).toArray()[0];
    if (!row || row.expires_at < now || !agentScopeOk(row.scope)) return { error: "invalid_token" };
    const g = this.liveGrant(row.family);
    if (!g || g.account_id !== row.account_id || g.client_id !== row.client_id || !agentScopeOk(g.scope)) return { error: "invalid_token" };
    if (!(await this.hit("agent-token:" + row.family, ...this.agentLimit()))) return { error: "rate_limited" };
    sql.exec("UPDATE mcp_grants SET last_used = ? WHERE id = ? AND (last_used IS NULL OR last_used < ?)", now, row.family, now - 60 * 1000);
    return { account_id: row.account_id, token_id: row.family, scope: g.scope };   // the connection's current scope (cost scopes can be turned off later)
  }
  async listMcpGrants(accountId: string): Promise<McpGrantMeta[]> {
    const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);
    return this.ctx.storage.sql.exec<{ id: string; client_id: string; name: string; redirect_host: string; scope: string; created_at: number; last_used: number | null; revoked_at: number | null }>(
      "SELECT id, client_id, name, redirect_host, scope, created_at, last_used, revoked_at FROM mcp_grants WHERE account_id = ? ORDER BY created_at DESC LIMIT 100", accountId).toArray()
      .map((r) => ({ id: r.id, client_id: r.client_id, name: r.name, redirect_host: r.redirect_host, scope: r.scope, created_at: iso(r.created_at)!, last_used: iso(r.last_used), revoked_at: iso(r.revoked_at), active: !r.revoked_at }));
  }
  /** The owner revokes one of their Bot connections: access and refresh tokens stop at once. */
  async revokeMcpGrant(accountId: string, id: string): Promise<boolean> {
    const r = this.ctx.storage.sql.exec<{ id: string }>("SELECT id FROM mcp_grants WHERE id = ? AND account_id = ?", id, accountId).toArray()[0];
    if (!r) return false;
    await this.mcpEndGrant(id, "owner-revoke");
    return true;
  }

  /** What a Bot is called in version history: its agent token's label, or its MCP connection's name. Never an id. */
  async agentLabel(tokenId: string): Promise<string | null> {
    const sql = this.ctx.storage.sql;
    const token = sql.exec<{ label: string }>("SELECT label FROM agent_tokens WHERE id = ?", tokenId).toArray()[0];
    if (token) return token.label;
    const grant = sql.exec<{ name: string }>("SELECT name FROM mcp_grants WHERE id = ?", tokenId).toArray()[0];
    return grant ? grant.name : null;
  }
  /** Checks an agent token (kind, expiry, scope, not revoked) and the agent rate limits, in one call. */
  async agentGrant(token: string, ip: string): Promise<{ account_id: string; token_id: string; scope: string } | { error: "invalid_token" | "rate_limited" }> {
    const now = Date.now();
    if (!(await this.hit("agent-ip:" + ip, ...this.agentLimit()))) return { error: "rate_limited" };
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ account_id: string; client_id: string; scope: string; family: string; expires_at: number }>(
      "SELECT account_id, client_id, scope, family, expires_at FROM tokens WHERE hash = ? AND kind = 'agent'", await this.mac("token:" + token)).toArray()[0];
    if (!row || row.expires_at < now || !agentScopeOk(row.scope, true)) return { error: "invalid_token" };
    const meta = sql.exec<{ account_id: string; client_id: string; revoked_at: number | null }>(
      "SELECT account_id, client_id, revoked_at FROM agent_tokens WHERE id = ?", row.family).toArray()[0];
    if (!meta || meta.revoked_at || meta.account_id !== row.account_id || meta.client_id !== row.client_id || !this.person(row.account_id)) return { error: "invalid_token" };
    if (!(await this.hit("agent-token:" + row.family, ...this.agentLimit()))) return { error: "rate_limited" };
    sql.exec("UPDATE agent_tokens SET last_used = ? WHERE id = ? AND (last_used IS NULL OR last_used < ?)", now, row.family, now - 60 * 1000);
    return { account_id: row.account_id, token_id: row.family, scope: row.scope };
  }

  // ---- Agent library index (one account at a time; the account id always comes from a verified token) ----
  async libraryList(accountId: string, prefix: string, after: string, limit: number) {
    const sql = this.ctx.storage.sql;
    const rows = sql.exec<{ path: string; sha256: string; size: number; content_type: string; updated_at: number }>(
      "SELECT path, sha256, size, content_type, updated_at FROM library_files WHERE account_id = ? AND substr(path, 1, length(?)) = ? AND path > ? ORDER BY path LIMIT ?",
      accountId, prefix, prefix, after, limit + 1).toArray();
    const more = rows.length > limit;
    const files = rows.slice(0, limit).map((r) => ({ path: r.path, size: r.size, sha256: r.sha256, content_type: r.content_type, updated_at: new Date(r.updated_at).toISOString() }));
    const totals = sql.exec<{ n: number; bytes: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM library_files WHERE account_id = ?", accountId).one();
    return { files, next_cursor: more ? files[files.length - 1]!.path : null, total_files: totals.n, total_bytes: totals.bytes };
  }

  async libraryStat(accountId: string, path: string) {
    return this.ctx.storage.sql.exec<{ sha256: string; size: number; content_type: string; updated_at: number }>(
      "SELECT sha256, size, content_type, updated_at FROM library_files WHERE account_id = ? AND path = ?", accountId, path).toArray()[0] ?? null;
  }

  /** "ok", or why a file of this size can't be stored at this path. */
  async libraryPlan(accountId: string, path: string, size: number, limits: { maxFiles: number; maxTotalBytes: number }): Promise<string> {
    const t = this.ctx.storage.sql.exec<{ n: number; bytes: number }>(
      "SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM library_files WHERE account_id = ? AND path != ?", accountId, path).one();
    if (t.n + 1 > limits.maxFiles) return `A library can hold at most ${limits.maxFiles} files.`;
    if (t.bytes + size > limits.maxTotalBytes) return `A library can hold at most ${limits.maxTotalBytes} bytes.`;
    return "ok";
  }

  async libraryRecord(accountId: string, tokenId: string, path: string, sha256: string, size: number, contentType: string) {
    const now = Date.now();
    this.ctx.storage.sql.exec("INSERT INTO library_files (account_id, path, sha256, size, content_type, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, path) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, content_type = excluded.content_type, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
      accountId, path, sha256, size, contentType, now, tokenId);
    return { path, size, sha256, content_type: contentType, updated_at: new Date(now).toISOString() };
  }

  async libraryRemove(accountId: string, tokenId: string, path: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM library_files WHERE account_id = ? AND path = ?", accountId, path);
    this.ctx.storage.sql.exec("DELETE FROM library_class_wanted WHERE account_id = ? AND path = ?", accountId, path);
    console.log(JSON.stringify({ kind: "agent-library-delete", by: tokenId.slice(0, 8) }));
  }

  // ---- Security class (src/doc-class.ts) ----
  /** One audit entry per class change a Bot made (or asked for): who (token or connection id), what, before, after, how. */
  async classAudit(o: { account_id: string; actor: string; target_kind: "document" | "page_doc"; target_id: string; before: string | null; after: string; via: string }): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO class_audit (at, account_id, actor, target_kind, target_id, before, after, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      Date.now(), o.account_id, o.actor, o.target_kind, o.target_id, o.before, o.after, o.via);
    console.log(JSON.stringify({ kind: "class-change", target: o.target_kind, before: o.before, after: o.after, via: o.via }));
  }
  async classAuditList(accountId: string, targetId: string | null = null, limit = 50) {
    return this.ctx.storage.sql.exec<{ at: number; actor: string; target_kind: string; target_id: string; before: string | null; after: string; via: string }>(
      "SELECT at, actor, target_kind, target_id, before, after, via FROM class_audit WHERE account_id = ? AND (? IS NULL OR target_id = ?) ORDER BY at DESC, rowid DESC LIMIT ?",
      accountId, targetId, targetId, limit).toArray().map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
  }
  /** Set a page doc's class (owner's own page doc only). Returns the class before, or why not. */
  async pageSetClass(accountId: string, id: string, level: string): Promise<{ before: string | null } | { error: "not_found" | "in_trash" }> {
    const r = this.ctx.storage.sql.exec<{ state: string; classification: string | null }>("SELECT state, classification FROM page_docs WHERE id = ? AND account_id = ?", id, accountId).toArray()[0];
    if (!r) return { error: "not_found" };
    if (r.state !== "present") return { error: "in_trash" };
    this.ctx.storage.sql.exec("UPDATE page_docs SET classification = ? WHERE id = ? AND account_id = ?", level, id, accountId);
    return { before: r.classification };
  }
  async libraryClassWant(accountId: string, path: string, level: string, actor: string): Promise<void> {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO library_class_wanted (account_id, path, classification, actor, requested_at) VALUES (?, ?, ?, ?, ?)", accountId, path, level, actor, Date.now());
  }
  async libraryClassWanted(accountId: string, path: string | null = null) {
    return this.ctx.storage.sql.exec<{ path: string; classification: string; actor: string; requested_at: number }>(
      "SELECT path, classification, actor, requested_at FROM library_class_wanted WHERE account_id = ? AND (? IS NULL OR path = ?) ORDER BY path", accountId, path, path).toArray();
  }
  async libraryClassDone(accountId: string, path: string, level: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM library_class_wanted WHERE account_id = ? AND path = ? AND classification = ?", accountId, path, level);
  }

  // ---- Agent library → CAD SI documents (src/library-cad.ts). One account at a time, from the session ----
  async cadFolder(accountId: string): Promise<string | null> {
    return this.ctx.storage.sql.exec<{ folder_id: string }>("SELECT folder_id FROM library_cad_folder WHERE account_id = ?", accountId).toArray()[0]?.folder_id ?? null;
  }
  async setCadFolder(accountId: string, folderId: string): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO library_cad_folder (account_id, folder_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET folder_id = excluded.folder_id, updated_at = excluded.updated_at", accountId, folderId, Date.now());
  }
  /** Every file of the account's library with what it became in CAD SI (nulls where nothing yet). */
  async cadFiles(accountId: string) {
    return this.ctx.storage.sql.exec<{ path: string; sha256: string; size: number; document_id: string | null; kind: string | null; imported_sha256: string | null; revision: number | null; source_hash: string | null; waiting_sha256: string | null; failed_sha256: string | null; error: string | null }>(
      "SELECT f.path, f.sha256, f.size, c.document_id, c.kind, c.imported_sha256, c.revision, c.source_hash, c.waiting_sha256, c.failed_sha256, c.error FROM library_files f LEFT JOIN library_cad c ON c.account_id = f.account_id AND c.path = f.path WHERE f.account_id = ? ORDER BY f.path",
      accountId).toArray();
  }
  /** source_hash: hash of the document's code + files as the CAD server stored them when this Worker last wrote it. */
  async cadRecord(accountId: string, path: string, documentId: string, kind: string, sha256: string, revision: number, sourceHash: string): Promise<void> {
    // A file that now maps to a different document leaves the old one behind: keep it as this account's (hidden from
    // others, still listed with the file it came from) instead of losing track of it.
    const before = this.ctx.storage.sql.exec<{ document_id: string | null }>("SELECT document_id FROM library_cad WHERE account_id = ? AND path = ?", accountId, path).toArray()[0]?.document_id;
    if (before && before !== documentId) await this.cadRetire(accountId, before, { file_path: path });
    this.ctx.storage.sql.exec("INSERT INTO library_cad (account_id, path, document_id, kind, imported_sha256, revision, source_hash, waiting_sha256, failed_sha256, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?) ON CONFLICT(account_id, path) DO UPDATE SET document_id = excluded.document_id, kind = excluded.kind, imported_sha256 = excluded.imported_sha256, revision = excluded.revision, source_hash = excluded.source_hash, waiting_sha256 = NULL, failed_sha256 = NULL, error = NULL, updated_at = excluded.updated_at",
      accountId, path, documentId, kind, sha256, revision, sourceHash, Date.now());
  }
  /** A document this account's library no longer maps to (its kind changed): still the account's, still hidden from others. */
  async cadRetire(accountId: string, documentId: string, info: { name?: string; kind?: string; revision?: number; file_path?: string } = {}): Promise<void> {
    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO library_cad_retired (account_id, document_id) VALUES (?, ?)", accountId, documentId);
    await this.cadDocNote(accountId, documentId, info);
  }
  // ---- Agent API document operations (src/library-docs.ts). Everything is scoped to one account's own documents ----
  /** Whether this account's agent library absorbed this document (live, retired, or noted). Never true for another account's. */
  async cadOwnsDocument(accountId: string, documentId: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    return sql.exec("SELECT 1 FROM library_cad WHERE account_id = ? AND document_id = ? UNION SELECT 1 FROM library_cad_retired WHERE account_id = ? AND document_id = ? UNION SELECT 1 FROM library_cad_docs WHERE account_id = ? AND document_id = ?",
      accountId, documentId, accountId, documentId, accountId, documentId).toArray().length > 0;
  }
  /** Record what is known about a document (only the fields given change). */
  async cadDocNote(accountId: string, documentId: string, patch: { name?: string | null; kind?: string; revision?: number; file_path?: string; state?: string; folder_id?: string | null; checked?: boolean; components?: { id: string; name: string | null }[] }): Promise<void> {
    const sql = this.ctx.storage.sql, now = Date.now();
    sql.exec("INSERT OR IGNORE INTO library_cad_docs (account_id, document_id, updated_at) VALUES (?, ?, ?)", accountId, documentId, now);
    const sets: string[] = ["updated_at = ?"], args: unknown[] = [now];
    for (const key of ["name", "kind", "revision", "file_path", "state"] as const) if (patch[key] !== undefined) { sets.push(`${key} = ?`); args.push(patch[key]); }
    if (patch.folder_id !== undefined) { sets.push("folder_id = ?"); args.push(patch.folder_id); }
    if (patch.components !== undefined) { sets.push("components = ?"); args.push(JSON.stringify(patch.components)); }
    if (patch.checked) { sets.push("checked_at = ?"); args.push(now); }
    sql.exec(`UPDATE library_cad_docs SET ${sets.join(", ")} WHERE account_id = ? AND document_id = ?`, ...args, accountId, documentId);
  }
  /** Every absorbed document of the account, including those whose library file was deleted. From the Worker's records only. */
  async cadDocuments(accountId: string) {
    const sql = this.ctx.storage.sql;
    const mapped = sql.exec<{ document_id: string; path: string; kind: string | null; revision: number | null; updated_at: number }>(
      "SELECT document_id, path, kind, revision, updated_at FROM library_cad WHERE account_id = ? AND document_id IS NOT NULL ORDER BY updated_at DESC, path", accountId).toArray();
    const retired = sql.exec<{ document_id: string }>("SELECT document_id FROM library_cad_retired WHERE account_id = ?", accountId).toArray();
    const noted = new Map(sql.exec<{ document_id: string; name: string | null; kind: string | null; revision: number | null; file_path: string | null; state: string; folder_id: string | null; checked_at: number | null; components: string | null }>(
      "SELECT document_id, name, kind, revision, file_path, state, folder_id, checked_at, components FROM library_cad_docs WHERE account_id = ?", accountId).toArray().map((r) => [r.document_id, r]));
    const files = new Set(sql.exec<{ path: string }>("SELECT path FROM library_files WHERE account_id = ?", accountId).toArray().map((r) => r.path));
    const ids = new Set<string>([...mapped.map((r) => r.document_id), ...retired.map((r) => r.document_id), ...noted.keys()]);
    return [...ids].map((id) => {
      const live = mapped.find((r) => r.document_id === id);
      const note = noted.get(id);
      const filePath = live?.path ?? note?.file_path ?? null;
      return {
        id,
        name: note?.name ?? null,
        kind: note?.kind ?? live?.kind ?? null,
        revision: Math.max(note?.revision ?? 0, live?.revision ?? 0) || null,
        state: note?.state ?? "present",
        folder_id: note?.folder_id ?? null,
        checked_at: note?.checked_at ?? null,
        components: note?.components ? (JSON.parse(note.components) as { id: string; name: string | null }[]) : null,   // null: not known yet
        file_path: filePath,
        file_exists: filePath !== null && files.has(filePath),
        retired: retired.some((r) => r.document_id === id),
      };
    });
  }
  /** One library file with what it became in CAD SI (the same row `cadFiles` gives), or null if the file isn't in the library. */
  async cadFileRow(accountId: string, path: string) {
    return this.ctx.storage.sql.exec<{ path: string; sha256: string; size: number; document_id: string | null; kind: string | null; imported_sha256: string | null; revision: number | null; source_hash: string | null; waiting_sha256: string | null; failed_sha256: string | null; error: string | null }>(
      "SELECT f.path, f.sha256, f.size, c.document_id, c.kind, c.imported_sha256, c.revision, c.source_hash, c.waiting_sha256, c.failed_sha256, c.error FROM library_files f LEFT JOIN library_cad c ON c.account_id = f.account_id AND c.path = f.path WHERE f.account_id = ? AND f.path = ?",
      accountId, path).toArray()[0] ?? null;
  }
  /** The document a library path was absorbed as, if any (a failed or never-synced file has none). */
  async cadDocumentForPath(accountId: string, path: string): Promise<{ document_id: string; kind: string | null; revision: number | null } | null> {
    return this.ctx.storage.sql.exec<{ document_id: string; kind: string | null; revision: number | null }>(
      "SELECT document_id, kind, revision FROM library_cad WHERE account_id = ? AND path = ? AND document_id IS NOT NULL", accountId, path).toArray()[0] ?? null;
  }
  /** The file changed but the person edited the document since: keep theirs, note the waiting update. */
  async cadWaiting(accountId: string, path: string, sha256: string): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE library_cad SET waiting_sha256 = ?, updated_at = ? WHERE account_id = ? AND path = ?", sha256, Date.now(), accountId, path);
  }
  async cadFailed(accountId: string, path: string, sha256: string, error: string): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO library_cad (account_id, path, failed_sha256, error, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id, path) DO UPDATE SET failed_sha256 = excluded.failed_sha256, error = excluded.error, updated_at = excluded.updated_at",
      accountId, path, sha256, error.slice(0, 300), Date.now());
  }
  /** One sync per account at a time (two tabs must not make the same document twice). Expires after 10 minutes. */
  async cadLock(accountId: string, take: boolean): Promise<boolean> {
    const sql = this.ctx.storage.sql, key = "cad-sync:" + accountId, now = Date.now();
    if (!take) { sql.exec("DELETE FROM meta WHERE k = ?", key); return true; }
    const held = sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", key).toArray()[0];
    if (held && Number(held.v) > now) return false;
    sql.exec("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", key, String(now + 10 * 60 * 1000));
    return true;
  }
  // ---- Folder share (src/shares.ts) ----
  /**
   * Once, when folder share first runs: which existing person account owns the workspace made before it (everything with
   * no recorded owner). Rule: the only account if there is one; otherwise the account with the most agent-library
   * records (files it put in its library and documents its library made); ties go to the most recent sign-in. Logged
   * as counts only, never an id or an address. With no account yet, nobody: the first account to sign in gets it.
   */
  private chooseWorkspaceOwner(): string | null {
    const sql = this.ctx.storage.sql;
    const rows = sql.exec<{ id: string; last_sign_in: number; lib: number }>(
      `SELECT a.id, a.last_sign_in,
        (SELECT COUNT(*) FROM library_files f WHERE f.account_id = a.id) + (SELECT COUNT(*) FROM library_cad c WHERE c.account_id = a.id)
        + (SELECT COUNT(*) FROM library_cad_docs d WHERE d.account_id = a.id) + (SELECT COUNT(*) FROM library_cad_folder g WHERE g.account_id = a.id) AS lib
       FROM accounts a`).toArray();
    if (!rows.length) return null;
    rows.sort((x, y) => y.lib - x.lib || y.last_sign_in - x.last_sign_in);
    const owner = rows[0]!.id;
    sql.exec("INSERT INTO meta (k, v) VALUES ('workspace_owner', ?) ON CONFLICT(k) DO NOTHING", owner);
    console.log(JSON.stringify({ kind: "workspace-owner-chosen", accounts: rows.length, by: rows.length === 1 ? "only_account" : rows[0]!.lib > (rows[1]?.lib ?? 0) ? "library_records" : "latest_sign_in" }));
    return owner;
  }
  private workspaceOwner(): string | null {
    return this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'workspace_owner'").toArray()[0]?.v ?? this.chooseWorkspaceOwner();
  }
  /** Everything the Worker needs to decide what one person may see and change: explicit owners (cad_owner and the
   *  agent-library records), the folders shared with this person's email, and whether the account predates folder share. */
  async shareAccess(accountId: string, email: string): Promise<{ workspaceOwner: boolean; owners: [string, string, string][]; shares: [string, string][]; items?: [string, string][]; reviewerAnywhere: boolean }> {
    const sql = this.ctx.storage.sql;
    const owners: [string, string, string][] = [];
    for (const r of sql.exec<{ kind: string; item_id: string; account_id: string }>("SELECT kind, item_id, account_id FROM cad_owner")) owners.push([r.kind, r.item_id, r.account_id]);
    for (const r of sql.exec<{ folder_id: string; account_id: string }>("SELECT folder_id, account_id FROM library_cad_folder")) owners.push(["f", r.folder_id, r.account_id]);
    for (const r of sql.exec<{ document_id: string; account_id: string }>("SELECT document_id, account_id FROM library_cad WHERE document_id IS NOT NULL UNION SELECT document_id, account_id FROM library_cad_retired UNION SELECT document_id, account_id FROM library_cad_docs")) owners.push(["d", r.document_id, r.account_id]);
    const shares = sql.exec<{ folder_id: string; role: string }>("SELECT folder_id, role FROM folder_shares WHERE email = ?", email).toArray().map((r) => [r.folder_id, r.role] as [string, string]);
    this.itemSharesTable();
    const items = sql.exec<{ item_id: string; role: string }>("SELECT item_id, role FROM item_shares WHERE email = ?", email).toArray().map((r) => [r.item_id, r.role] as [string, string]);
    return { workspaceOwner: this.workspaceOwner() === accountId, owners, shares, items, reviewerAnywhere: shares.some(([, role]) => role === "reviewer") || items.some(([, role]) => role === "reviewer") };
  }
  // ---- Project share (src/project-share.ts): one row per item (document, Product or page doc) and person. ----
  private itemSharesTable() {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS item_shares (item_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, added_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (item_id, email))");
    sql.exec("CREATE INDEX IF NOT EXISTS item_shares_email ON item_shares (email)");
  }
  async itemShareList(itemId: string): Promise<{ email: string; role: string }[]> {
    this.itemSharesTable();
    return this.ctx.storage.sql.exec<{ email: string; role: string }>("SELECT email, role FROM item_shares WHERE item_id = ? ORDER BY created_at, email", itemId).toArray().map((r) => ({ email: r.email, role: r.role }));
  }
  /** Adds (or sets the role of) each person on each item. Never removes anyone; never touches folder shares or cost grants. */
  async itemShareAdd(itemIds: string[], by: string, members: { email: string; role: string }[]): Promise<{ added: string[] }> {
    this.itemSharesTable();
    const sql = this.ctx.storage.sql, now = Date.now(), added = new Set<string>();
    for (const id of itemIds) for (const m of members) {
      const had = sql.exec<{ role: string }>("SELECT role FROM item_shares WHERE item_id = ? AND email = ?", id, m.email).toArray()[0];
      if (!had) { sql.exec("INSERT INTO item_shares (item_id, email, role, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", id, m.email, m.role, by, now, now); added.add(m.email); }
      else if (had.role !== m.role) sql.exec("UPDATE item_shares SET role = ?, updated_at = ? WHERE item_id = ? AND email = ?", m.role, now, id, m.email);
    }
    return { added: [...added] };
  }
  /** Project grants (src/project-share.ts): sets the role of a person who already has a share on these items; adds nobody.
   *  Returns the items whose role changed (with the old role). Never touches folder shares or cost grants. */
  async itemShareSetRole(itemIds: string[], email: string, role: string): Promise<{ item_id: string; from: string }[]> {
    this.itemSharesTable();
    const sql = this.ctx.storage.sql, now = Date.now(), changed: { item_id: string; from: string }[] = [];
    for (const id of itemIds) {
      const had = sql.exec<{ role: string }>("SELECT role FROM item_shares WHERE item_id = ? AND email = ?", id, email).toArray()[0];
      if (had && had.role !== role) { sql.exec("UPDATE item_shares SET role = ?, updated_at = ? WHERE item_id = ? AND email = ?", role, now, id, email); changed.push({ item_id: id, from: had.role }); }
    }
    return changed;
  }
  /** Project grants: removes a person's share on these items. Returns the items removed (with the role they had). Cost
   *  grants are left to the role sweep (confidential.ts sweepGrants), which revokes any whose holder has no role left. */
  async itemShareRemove(itemIds: string[], email: string): Promise<{ item_id: string; from: string }[]> {
    this.itemSharesTable();
    const sql = this.ctx.storage.sql, removed: { item_id: string; from: string }[] = [];
    for (const id of itemIds) {
      const had = sql.exec<{ role: string }>("SELECT role FROM item_shares WHERE item_id = ? AND email = ?", id, email).toArray()[0];
      if (had) { sql.exec("DELETE FROM item_shares WHERE item_id = ? AND email = ?", id, email); removed.push({ item_id: id, from: had.role }); }
    }
    return removed;
  }
  /** Records the owner of a folder or document, unless it already has one. */
  async setCadOwner(kind: "f" | "d", itemId: string, accountId: string): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO cad_owner (kind, item_id, account_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, item_id) DO NOTHING", kind, itemId, accountId, Date.now());
  }
  async folderShareList(folderId: string): Promise<{ email: string; role: string; created_at: number }[]> {
    return this.ctx.storage.sql.exec<{ email: string; role: string; created_at: number }>(
      "SELECT email, role, created_at FROM folder_shares WHERE folder_id = ? ORDER BY created_at, email", folderId).toArray().map((r) => ({ email: r.email, role: r.role, created_at: r.created_at }));
  }
  /** Replaces who a folder is shared with. claim: the folder had no recorded owner (so it is the workspace owner's, who is
   *  making this change): that is recorded first.
   *  Returns the emails that were not on the list before (they get an invitation) and the new list. */
  async folderShareReplace(folderId: string, ownerId: string, claim: boolean, members: { email: string; role: string }[]): Promise<{ added: string[]; members: { email: string; role: string; created_at: number }[] } | { error: string }> {
    const sql = this.ctx.storage.sql, now = Date.now();
    const owner = sql.exec<{ account_id: string }>("SELECT account_id FROM cad_owner WHERE kind = 'f' AND item_id = ?", folderId).toArray()[0]?.account_id;
    if (claim) {
      if (owner && owner !== ownerId) return { error: "not_owner" };
      if (!owner) sql.exec("INSERT INTO cad_owner (kind, item_id, account_id, created_at) VALUES ('f', ?, ?, ?)", folderId, ownerId, now);
    }
    const before = new Map(sql.exec<{ email: string; role: string }>("SELECT email, role FROM folder_shares WHERE folder_id = ?", folderId).toArray().map((r) => [r.email, r.role]));
    const next = new Map(members.map((m) => [m.email, m.role]));
    const added: string[] = [];
    for (const email of before.keys()) if (!next.has(email)) sql.exec("DELETE FROM folder_shares WHERE folder_id = ? AND email = ?", folderId, email);
    for (const [email, role] of next) {
      if (!before.has(email)) {
        sql.exec("INSERT INTO folder_shares (folder_id, email, role, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", folderId, email, role, ownerId, now, now);
        added.push(email);
      } else if (before.get(email) !== role) {
        sql.exec("UPDATE folder_shares SET role = ?, updated_at = ? WHERE folder_id = ? AND email = ?", role, now, folderId, email);
      }
    }
    return { added, members: await this.folderShareList(folderId) };
  }
  /** How many people each of these folders is shared with (for the owner's folder list). */
  async folderShareCounts(folderIds: string[]): Promise<[string, number][]> {
    if (!folderIds.length) return [];
    const wanted = new Set(folderIds);
    return this.ctx.storage.sql.exec<{ folder_id: string; n: number }>("SELECT folder_id, COUNT(*) AS n FROM folder_shares GROUP BY folder_id").toArray()
      .filter((r) => wanted.has(r.folder_id)).map((r) => [r.folder_id, r.n]);
  }
  /** Display name of an account (the part of its email before @), for an invitation. */
  async accountName(accountId: string): Promise<string | null> { return this.person(accountId)?.name ?? null; }

  /** CAD SI folders and documents made from OTHER accounts' agent libraries (hidden from this person). */
  async cadForeign(accountId: string | null): Promise<{ folders: string[]; documents: string[] }> {
    const sql = this.ctx.storage.sql;
    const me = accountId ?? "";
    return {
      folders: sql.exec<{ folder_id: string }>("SELECT folder_id FROM library_cad_folder WHERE account_id != ?", me).toArray().map((r) => r.folder_id),
      documents: sql.exec<{ document_id: string }>("SELECT document_id FROM library_cad WHERE account_id != ? AND document_id IS NOT NULL UNION SELECT document_id FROM library_cad_retired WHERE account_id != ? UNION SELECT document_id FROM library_cad_docs WHERE account_id != ?", me, me, me).toArray().map((r) => r.document_id),
    };
  }

  // ---- Page docs (src/pages.ts). The account id always comes from a verified agent token or CAD SI session. ----
  async accountEmail(accountId: string): Promise<string | null> { return this.person(accountId)?.email ?? null; }
  async pageBlobKnown(accountId: string, sha256: string): Promise<boolean> {
    return !!this.ctx.storage.sql.exec("SELECT 1 FROM page_blobs WHERE account_id = ? AND sha256 = ?", accountId, sha256).toArray()[0];
  }
  async pageBlobBytes(accountId: string): Promise<number> {
    return Number(this.ctx.storage.sql.exec<{ b: number }>("SELECT COALESCE(SUM(size), 0) AS b FROM page_blobs WHERE account_id = ?", accountId).one().b);
  }
  async pageBlobAdd(accountId: string, sha256: string, size: number): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO page_blobs (account_id, sha256, size) VALUES (?, ?, ?) ON CONFLICT(account_id, sha256) DO NOTHING", accountId, sha256, size);
  }
  private pageSweep(now: number) {
    const sql = this.ctx.storage.sql;
    for (const r of sql.exec<{ id: string }>("SELECT id FROM page_drafts WHERE expires_at < ?", now).toArray()) {
      sql.exec("DELETE FROM page_draft_files WHERE draft_id = ?", r.id);
      sql.exec("DELETE FROM page_drafts WHERE id = ?", r.id);
    }
  }
  async pageDraftNew(accountId: string, ttlMs: number, maxOpen: number): Promise<{ id: string; expires_at: number } | { error: string }> {
    const now = Date.now();
    this.pageSweep(now);
    const open = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM page_drafts WHERE account_id = ?", accountId).one().n;
    if (open >= maxOpen) return { error: `At most ${maxOpen} drafts can be open at once; use one of them or wait for it to expire.` };
    const id = "pgdraft_" + randomToken("", 18).replace(/[^A-Za-z0-9]/g, "x");
    this.ctx.storage.sql.exec("INSERT INTO page_drafts (id, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)", id, accountId, now, now + ttlMs);
    return { id, expires_at: now + ttlMs };
  }
  async pageDraft(accountId: string, draftId: string) {
    const now = Date.now();
    this.pageSweep(now);
    const row = this.ctx.storage.sql.exec<{ id: string; created_at: number; expires_at: number }>("SELECT id, created_at, expires_at FROM page_drafts WHERE id = ? AND account_id = ?", draftId, accountId).toArray()[0];
    if (!row) return null;
    const files = this.ctx.storage.sql.exec<{ path: string; sha256: string; size: number; content_type: string }>("SELECT path, sha256, size, content_type FROM page_draft_files WHERE draft_id = ? ORDER BY path", draftId).toArray()
      .map((f) => ({ path: f.path, sha256: f.sha256, size: Number(f.size), content_type: f.content_type }));
    return { id: row.id, created_at: row.created_at, expires_at: row.expires_at, files };
  }
  /** "ok", or why this file can't go in the draft. */
  async pageDraftPut(accountId: string, draftId: string, path: string, sha256: string, size: number, contentType: string, limits: { maxFiles: number; maxBytes: number }): Promise<string> {
    const sql = this.ctx.storage.sql;
    if (!sql.exec("SELECT 1 FROM page_drafts WHERE id = ? AND account_id = ? AND expires_at >= ?", draftId, accountId, Date.now()).toArray()[0]) return "no_draft";
    const t = sql.exec<{ n: number; b: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM page_draft_files WHERE draft_id = ? AND path != ?", draftId, path).one();
    if (t.n + 1 > limits.maxFiles) return `A draft can hold at most ${limits.maxFiles} files.`;
    if (Number(t.b) + size > limits.maxBytes) return `A draft can hold at most ${limits.maxBytes} bytes.`;
    sql.exec("INSERT INTO page_draft_files (draft_id, path, sha256, size, content_type) VALUES (?, ?, ?, ?, ?) ON CONFLICT(draft_id, path) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, content_type = excluded.content_type",
      draftId, path, sha256, size, contentType);
    return "ok";
  }
  private pageRow(where: string, ...args: unknown[]) {
    return this.ctx.storage.sql.exec<{ id: string; account_id: string; name: string; revision: number; state: string; entry: string; folder_id: string | null; folder_path: string | null; linked: string; created_at: number; updated_at: number; classification: string | null }>(
      "SELECT id, account_id, name, revision, state, entry, folder_id, folder_path, linked, created_at, updated_at, classification FROM page_docs WHERE " + where, ...args).toArray()
      .map((r) => ({ ...r, revision: Number(r.revision), linked: JSON.parse(r.linked) as string[] }));
  }
  async pageDocs(accountId: string) { return this.pageRow("account_id = ? ORDER BY name, id", accountId); }
  async pageDoc(accountId: string, id: string) { return this.pageRow("account_id = ? AND id = ?", accountId, id)[0] ?? null; }
  /** Present page docs of OTHER accounts nested in a folder (folder share decides who may see them). */
  async pageDocsInFolders(accountId: string) { return this.pageRow("account_id != ? AND folder_id IS NOT NULL AND state = 'present' ORDER BY name, id", accountId); }
  /** Present page docs of OTHER accounts, wherever they sit (folder share or project share decides who may see them). */
  async pageDocsOthers(accountId: string) { return this.pageRow("account_id != ? AND state = 'present' ORDER BY name, id", accountId); }
  async pageDocAny(id: string) { return this.pageRow("id = ?", id)[0] ?? null; }
  async pageRevision(docId: string, revision: number) {
    const r = this.ctx.storage.sql.exec<{ revision: number; created_at: number; message: string; files: number; bytes: number; entry: string; nav: string | null; redirects: string | null }>(
      "SELECT revision, created_at, message, files, bytes, entry, nav, redirects FROM page_doc_revisions WHERE doc_id = ? AND revision = ?", docId, revision).toArray()[0];
    return r ? { ...r, revision: Number(r.revision), files: Number(r.files), bytes: Number(r.bytes), nav: r.nav ? JSON.parse(r.nav) : null, redirects: r.redirects ? JSON.parse(r.redirects) as Record<string, string> : {} } : null;
  }
  async pageFiles(docId: string, revision: number) {
    return this.ctx.storage.sql.exec<{ path: string; sha256: string; size: number; content_type: string; title: string | null }>(
      "SELECT path, sha256, size, content_type, title FROM page_doc_files WHERE doc_id = ? AND revision = ? ORDER BY path", docId, revision).toArray()
      .map((f) => ({ path: f.path, sha256: f.sha256, size: Number(f.size), content_type: f.content_type, title: f.title }));
  }
  async pageFile(docId: string, revision: number, path: string) {
    const f = this.ctx.storage.sql.exec<{ path: string; sha256: string; size: number; content_type: string }>(
      "SELECT path, sha256, size, content_type FROM page_doc_files WHERE doc_id = ? AND revision = ? AND path = ?", docId, revision, path).toArray()[0];
    return f ? { ...f, size: Number(f.size) } : null;
  }
  /** Writes one new revision (and, for a new doc, the doc) in one go. Refuses if the doc moved on since `baseRevision`. */
  async pageCommit(o: { accountId: string; id: string; create: boolean; baseRevision: number; name: string; entry: string; folderId: string | null; folderPath: string | null; linked: string[]; by: string; message: string;
    files: { path: string; sha256: string; size: number; content_type: string; title: string | null }[]; nav: unknown; redirects: Record<string, string>; draftId: string | null }): Promise<{ revision: number } | { error: "changed" | "name_taken" | "in_trash" | "exists" }> {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const cur = this.pageRow("id = ?", o.id)[0];
    if (o.create ? !!cur : !cur || cur.account_id !== o.accountId) return { error: o.create ? "exists" : "changed" };
    if (cur && cur.state !== "present") return { error: "in_trash" };
    if (cur && cur.revision !== o.baseRevision) return { error: "changed" };
    if (this.pageRow("account_id = ? AND name = ? AND state = 'present' AND id != ?", o.accountId, o.name, o.id).length) return { error: "name_taken" };
    const revision = (cur?.revision ?? 0) + 1;
    const bytes = o.files.reduce((a, f) => a + f.size, 0);
    if (cur) sql.exec("UPDATE page_docs SET name = ?, revision = ?, entry = ?, folder_id = ?, folder_path = ?, linked = ?, updated_at = ?, updated_by = ? WHERE id = ?", o.name, revision, o.entry, o.folderId, o.folderPath, JSON.stringify(o.linked), now, o.by, o.id);
    else sql.exec("INSERT INTO page_docs (id, account_id, name, revision, state, entry, folder_id, folder_path, linked, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 'present', ?, ?, ?, ?, ?, ?, ?)",
      o.id, o.accountId, o.name, revision, o.entry, o.folderId, o.folderPath, JSON.stringify(o.linked), now, now, o.by);
    sql.exec("INSERT INTO page_doc_revisions (doc_id, revision, created_at, created_by, message, files, bytes, entry, nav, redirects) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      o.id, revision, now, o.by, o.message, o.files.length, bytes, o.entry, JSON.stringify(o.nav ?? null), JSON.stringify(o.redirects));
    for (const f of o.files) sql.exec("INSERT INTO page_doc_files (doc_id, revision, path, sha256, size, content_type, title) VALUES (?, ?, ?, ?, ?, ?, ?)", o.id, revision, f.path, f.sha256, f.size, f.content_type, f.title);
    if (o.draftId) { sql.exec("DELETE FROM page_draft_files WHERE draft_id = ?", o.draftId); sql.exec("DELETE FROM page_drafts WHERE id = ? AND account_id = ?", o.draftId, o.accountId); }
    return { revision };
  }
  /** Moves the person's own page doc to Trash or back (the web app; never an agent). */
  async pageSetState(accountId: string, id: string, state: "present" | "in_trash"): Promise<"ok" | "not_found" | "name_taken"> {
    const cur = this.pageRow("account_id = ? AND id = ?", accountId, id)[0];
    if (!cur) return "not_found";
    if (state === "present" && cur.state !== "present" && this.pageRow("account_id = ? AND name = ? AND state = 'present' AND id != ?", accountId, cur.name, id).length) return "name_taken";
    this.ctx.storage.sql.exec("UPDATE page_docs SET state = ?, updated_at = ? WHERE id = ?", state, Date.now(), id);
    return "ok";
  }
  // ---- Products (src/products.ts). The account id always comes from a verified CAD SI session. ----
  private productRows(where: string, ...args: unknown[]) {
    return this.ctx.storage.sql.exec<{ id: string; account_id: string; name: string; revision: number; state: string; folder_id: string; design_ids: string; docs_ids: string; created_at: number; updated_at: number }>(
      "SELECT id, account_id, name, revision, state, folder_id, design_ids, docs_ids, created_at, updated_at FROM products WHERE " + where, ...args).toArray()
      .map((r) => ({ ...r, revision: Number(r.revision), design_ids: JSON.parse(r.design_ids) as { id: string; name: string; kind: string }[], docs_ids: JSON.parse(r.docs_ids) as string[] }));
  }
  /** Every product (all accounts): few rows; folder share decides who sees which. */
  async productsAll() { return this.productRows("1 = 1 ORDER BY name, id"); }
  async productAny(id: string) { return this.productRows("id = ?", id)[0] ?? null; }
  async productRevisions(id: string) {
    return this.ctx.storage.sql.exec<{ revision: number; created_at: number; message: string; name: string; folder_id: string; design_ids: string; docs_ids: string }>(
      "SELECT revision, created_at, message, name, folder_id, design_ids, docs_ids FROM product_revisions WHERE product_id = ? ORDER BY revision DESC", id).toArray()
      .map((r) => ({ ...r, revision: Number(r.revision), design_ids: JSON.parse(r.design_ids) as { id: string; name: string; kind: string }[], docs_ids: JSON.parse(r.docs_ids) as string[] }));
  }
  /** One new revision (and, for a new product, the product) in one go. A library holds one product: another present
   * product in the same folder refuses it (checked here, inside the store, so two at once can't both win). */
  async productCommit(o: { accountId: string; id: string; create: boolean; baseRevision: number; name: string; folderId: string; designIds: { id: string; name: string; kind: string }[]; docsIds: string[]; by: string; message: string }):
    Promise<{ revision: number } | { error: "changed" | "name_taken" | "in_trash" | "exists" | "library_has_product"; other?: string }> {
    const sql = this.ctx.storage.sql;
    const cur = this.productRows("id = ?", o.id)[0];
    if (o.create ? !!cur : !cur) return { error: o.create ? "exists" : "changed" };
    if (cur && cur.state !== "present") return { error: "in_trash" };
    if (cur && cur.revision !== o.baseRevision) return { error: "changed" };
    if (this.productRows("account_id = ? AND name = ? AND state = 'present' AND id != ?", cur?.account_id ?? o.accountId, o.name, o.id).length) return { error: "name_taken" };
    const other = this.productRows("folder_id = ? AND state = 'present' AND id != ?", o.folderId, o.id)[0];
    if (other) return { error: "library_has_product", other: other.name };
    const now = Date.now(), revision = (cur?.revision ?? 0) + 1;
    if (cur) sql.exec("UPDATE products SET name = ?, revision = ?, folder_id = ?, design_ids = ?, docs_ids = ?, updated_at = ?, updated_by = ? WHERE id = ?", o.name, revision, o.folderId, JSON.stringify(o.designIds), JSON.stringify(o.docsIds), now, o.by, o.id);
    else sql.exec("INSERT INTO products (id, account_id, name, revision, state, folder_id, design_ids, docs_ids, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 'present', ?, ?, ?, ?, ?, ?)",
      o.id, o.accountId, o.name, revision, o.folderId, JSON.stringify(o.designIds), JSON.stringify(o.docsIds), now, now, o.by);
    sql.exec("INSERT INTO product_revisions (product_id, revision, created_at, created_by, message, name, folder_id, design_ids, docs_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      o.id, revision, now, o.by, o.message, o.name, o.folderId, JSON.stringify(o.designIds), JSON.stringify(o.docsIds));
    return { revision };
  }
  /** The owner moves their product to Trash or back. Restoring re-checks one per library and the name. */
  async productSetState(accountId: string, id: string, state: "present" | "in_trash"): Promise<"ok" | "not_found" | "name_taken" | "library_has_product"> {
    const cur = this.productRows("account_id = ? AND id = ?", accountId, id)[0];
    if (!cur) return "not_found";
    if (state === "present" && cur.state !== "present") {
      if (this.productRows("account_id = ? AND name = ? AND state = 'present' AND id != ?", accountId, cur.name, id).length) return "name_taken";
      if (this.productRows("folder_id = ? AND state = 'present' AND id != ?", cur.folder_id, id).length) return "library_has_product";
    }
    this.ctx.storage.sql.exec("UPDATE products SET state = ?, updated_at = ? WHERE id = ?", state, Date.now(), id);
    return "ok";
  }
  /** A view address for one revision of a page doc (signed, short-lived). The page's own links stay under it. */
  async pageViewMint(docId: string, revision: number, ttlMs: number): Promise<{ token: string; expires_at: number }> {
    const exp = Date.now() + ttlMs;
    const payload = `${docId}.${revision}.${exp}`;
    return { token: `pv1.${payload}.${(await this.mac("page-view:" + payload)).slice(0, 40)}`, expires_at: exp };
  }
  /** What a view address may show: the doc and revision, if the signature holds, it hasn't expired and the doc is not in Trash. */
  async pageViewCheck(token: string): Promise<{ doc_id: string; revision: number; entry: string; redirects: Record<string, string> } | null> {
    const m = /^pv1\.(pgd_[a-z0-9]{24})\.(\d{1,9})\.(\d{13})\.([0-9a-f]{40})$/.exec(token);
    if (!m) return null;
    const payload = `${m[1]}.${m[2]}.${m[3]}`;
    const want = (await this.mac("page-view:" + payload)).slice(0, 40);
    let diff = 0;
    for (let i = 0; i < 40; i++) diff |= want.charCodeAt(i) ^ m[4]!.charCodeAt(i);
    if (diff || Number(m[3]) < Date.now()) return null;
    const doc = this.pageRow("id = ?", m[1])[0];
    if (!doc || doc.state !== "present") return null;
    const rev = await this.pageRevision(m[1]!, Number(m[2]));
    return rev ? { doc_id: m[1]!, revision: rev.revision, entry: rev.entry, redirects: rev.redirects } : null;
  }

  // ---- Feedback reports (src/feedback.ts; the SQL is in src/feedback-store.ts). Account ids come from a verified session or token. ----
  async feedbackAdd(o: { id: string; accountId: string; reporter: string; type: FeedbackType; title: string; description: string; context: FeedbackContext }) { return feedbackAdd(this.ctx.storage.sql, o); }
  async feedbackList(accountId: string, owner: boolean, type?: FeedbackType, status?: FeedbackStatus) { return feedbackList(this.ctx.storage.sql, { accountId, owner, type, status }); }
  async feedbackDecide(id: string, decision: "approved" | "declined", by: string) { return feedbackDecide(this.ctx.storage.sql, id, decision, by); }
  async feedbackQueue(limit: number) { return feedbackQueue(this.ctx.storage.sql, limit); }
  async feedbackTake(id: string, by: string) { return feedbackTake(this.ctx.storage.sql, id, by); }

  // ---- Saved checks (src/checks.ts; SQL in src/checks-store.ts). The caller has already checked the document role. ----
  async checksGet(documentId: string) { return checksGet(this.ctx.storage.sql, documentId); }
  async checksPut(documentId: string, data: string, by: string) { return checksPut(this.ctx.storage.sql, documentId, data, by); }

  // ---- Workspace ownership transfer (src/owner-transfer.ts; SQL in src/owner-transfer-store.ts) ----
  async transferAccount(id: string): Promise<{ id: string; email: string } | null> { const p = this.person(id); return p ? { id: p.id, email: p.email } : null; }
  async transferPlan(from: string, to: string) { return transferPlan(this.ctx.storage.sql, from, to); }
  async transferObjects(from: string) { return transferObjects(this.ctx.storage.sql, from); }
  async transferPending() { return transferPending(this.ctx.storage.sql); }
  async transferSetPending(p: TransferPending | null) { transferSetPending(this.ctx.storage.sql, p); }
  async transferLog() { return transferLog(this.ctx.storage.sql); }
  /** Whether a live (not expired) ownership offer waits for this account. */
  async transferOfferedTo(accountId: string): Promise<boolean> { const p = transferPending(this.ctx.storage.sql); return !!p && p.to === accountId && p.expires_at > Date.now(); }
  /** The whole rewrite in one transaction: all of it, or (on a clash or any error) none of it. */
  async transferApply(from: string, to: string) {
    const email = this.person(to)?.email;
    if (!email) throw new Error("no_account");
    const run = () => transferApply(this.ctx.storage.sql, from, to, email);
    const storage = this.ctx.storage as DurableObjectStorage & { transactionSync?: <T>(fn: () => T) => T };
    return typeof storage.transactionSync === "function" ? storage.transactionSync(run) : run();
  }

  // ---- Private costs, stage 1 (src/confidential.ts and src/private-costs.ts call these; nothing else does) ----
  async workspaceOwnerId(): Promise<string | null> { return this.workspaceOwner(); }
  async confOwner(libraryKey: string): Promise<{ account_id: string; email: string; set_at: number } | null> {
    const r = this.ctx.storage.sql.exec<{ account_id: string; email: string; set_at: number }>("SELECT account_id, email, set_at FROM conf_owner WHERE library_key = ?", libraryKey).toArray()[0];
    return r ? { account_id: r.account_id, email: r.email, set_at: r.set_at } : null;
  }
  /** Names a library's Confidential Owner. first_set: only when none is named yet. transfer: only from the current one
   *  (`from`), and the previous one keeps a library-wide retained grant. recovery: the operator path. Always audited. */
  async confOwnerSet(o: { libraryKey: string; accountId: string; email: string; actor: string; actorEmail: string | null; mode: "first_set" | "transfer" | "recovery"; from?: string; reason?: string; via: string }): Promise<"ok" | "already_set" | "not_owner"> {
    const sql = this.ctx.storage.sql, now = Date.now();
    const cur = await this.confOwner(o.libraryKey);
    if (o.mode === "first_set" && cur) return "already_set";
    if (o.mode === "transfer" && (!cur || cur.account_id !== o.from)) return "not_owner";
    sql.exec("INSERT INTO conf_owner (library_key, account_id, email, set_at, set_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(library_key) DO UPDATE SET account_id = excluded.account_id, email = excluded.email, set_at = excluded.set_at, set_by = excluded.set_by",
      o.libraryKey, o.accountId, o.email, now, o.actor);
    if (cur && cur.account_id !== o.accountId && o.mode === "transfer") {
      sql.exec("INSERT INTO conf_grants (id, library_key, document_id, email, account_id, note, granted_by, granted_at) VALUES (?, ?, '*', ?, ?, ?, ?, ?)",
        randomId("cgr_"), o.libraryKey, cur.email, cur.account_id, "kept after transfer", o.actor, now);
    }
    this.confAuditRow({ libraryKey: o.libraryKey, documentId: null, actor: o.actor, actorEmail: o.actorEmail, action: o.mode === "first_set" ? "confidential_owner_set" : o.mode === "transfer" ? "confidential_owner_transferred" : "confidential_owner_recovered",
      targetEmail: o.email, detail: { previous: cur?.email ?? null, ...(o.reason ? { reason: o.reason.slice(0, 300) } : {}) }, via: o.via });
    return "ok";
  }
  async confGrants(libraryKey: string, documentId: string | null): Promise<{ id: string; document_id: string; email: string; account_id: string; note: string | null; granted_by: string; granted_at: number }[]> {
    return this.ctx.storage.sql.exec<{ id: string; document_id: string; email: string; account_id: string; note: string | null; granted_by: string; granted_at: number }>(
      documentId === null ? "SELECT id, document_id, email, account_id, note, granted_by, granted_at FROM conf_grants WHERE library_key = ? AND revoked_at IS NULL ORDER BY granted_at"
        : "SELECT id, document_id, email, account_id, note, granted_by, granted_at FROM conf_grants WHERE library_key = ? AND revoked_at IS NULL AND document_id IN (?, '*') ORDER BY granted_at",
      ...(documentId === null ? [libraryKey] : [libraryKey, documentId])).toArray();
  }
  async confAllActiveGrants(): Promise<{ id: string; library_key: string; document_id: string; email: string; account_id: string }[]> {
    return this.ctx.storage.sql.exec<{ id: string; library_key: string; document_id: string; email: string; account_id: string }>("SELECT id, library_key, document_id, email, account_id FROM conf_grants WHERE revoked_at IS NULL").toArray();
  }
  async confGrant(o: { libraryKey: string; documentId: string; email: string; accountId: string; note: string | null; actor: string; actorEmail: string | null; via: string }): Promise<"granted" | "already"> {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT id FROM conf_grants WHERE library_key = ? AND document_id = ? AND email = ? AND revoked_at IS NULL", o.libraryKey, o.documentId, o.email).toArray().length) return "already";
    sql.exec("INSERT INTO conf_grants (id, library_key, document_id, email, account_id, note, granted_by, granted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      randomId("cgr_"), o.libraryKey, o.documentId, o.email, o.accountId, o.note, o.actor, Date.now());
    this.confAuditRow({ libraryKey: o.libraryKey, documentId: o.documentId, actor: o.actor, actorEmail: o.actorEmail, action: "access_granted", targetEmail: o.email, detail: o.note ? { note: o.note } : null, via: o.via });
    return "granted";
  }
  /** Ends a person's grants on a document (and any library-wide retained grant, when `library` is true). Returns how many. */
  async confRevoke(o: { libraryKey: string; documentId: string; email: string; library: boolean; actor: string; actorEmail: string | null; reason: "revoked" | "role_lost"; via: string }): Promise<number> {
    const sql = this.ctx.storage.sql, now = Date.now();
    const rows = sql.exec<{ id: string; document_id: string }>(o.library
      ? "SELECT id, document_id FROM conf_grants WHERE library_key = ? AND email = ? AND revoked_at IS NULL AND document_id IN (?, '*')"
      : "SELECT id, document_id FROM conf_grants WHERE library_key = ? AND email = ? AND revoked_at IS NULL AND document_id = ?", o.libraryKey, o.email, o.documentId).toArray();
    for (const r of rows) {
      sql.exec("UPDATE conf_grants SET revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL", now, o.actor, o.reason, r.id);
      this.confAuditRow({ libraryKey: o.libraryKey, documentId: r.document_id === "*" ? null : r.document_id, actor: o.actor, actorEmail: o.actorEmail,
        action: o.reason === "role_lost" ? "access_revoked_role_lost" : "access_revoked", targetEmail: o.email, detail: r.document_id === "*" ? { scope: "library (kept after transfer)" } : null, via: o.via });
    }
    return rows.length;
  }
  private confAuditRow(e: { libraryKey: string; documentId: string | null; actor: string; actorEmail: string | null; action: string; targetEmail?: string | null; oldClass?: string | null; newClass?: string | null; detail?: unknown; via: string }) {
    this.ctx.storage.sql.exec("INSERT INTO conf_audit (at, library_key, document_id, actor_account, actor_email, action, target_email, old_class, new_class, detail, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      Date.now(), e.libraryKey, e.documentId, e.actor, e.actorEmail, e.action, e.targetEmail ?? null, e.oldClass ?? null, e.newClass ?? null, e.detail == null ? null : JSON.stringify(e.detail).slice(0, 4000), e.via);
  }
  /** An item a project share (app opt-in, confirmed) made Public. */
  async confAuditPublic(e: { libraryKey: string; documentId: string; actor: string; actorEmail: string | null; detail: unknown }): Promise<void> {
    this.confAuditRow({ libraryKey: e.libraryKey, documentId: e.documentId, actor: e.actor, actorEmail: e.actorEmail, action: "project_share_made_public", oldClass: null, newClass: "public", detail: e.detail, via: "project share (CAD SI app, confirmed)" });
  }
  /** A project share made through the MCP tool share_project: who shared which item with whom, as what role. */
  async confAuditShare(e: { libraryKey: string; documentId: string; actor: string; actorEmail: string | null; targetEmail: string; detail: unknown; via: string; action?: "project_shared" | "project_share_role_changed" | "project_unshared" }): Promise<void> {
    this.confAuditRow({ libraryKey: e.libraryKey, documentId: e.documentId, actor: e.actor, actorEmail: e.actorEmail, action: e.action ?? "project_shared", targetEmail: e.targetEmail, detail: e.detail, via: e.via });
  }
  /** A class change to or from Public on a document that holds confidential data (what the warning listed; never amounts). */
  async confAuditClass(e: { libraryKey: string; documentId: string; actor: string; actorEmail: string | null; oldClass: string | null; newClass: string; listed: unknown; via: string }): Promise<void> {
    this.confAuditRow({ libraryKey: e.libraryKey, documentId: e.documentId, actor: e.actor, actorEmail: e.actorEmail, action: e.newClass === "public" ? "class_set_public" : "class_left_public", oldClass: e.oldClass, newClass: e.newClass, detail: { listed: e.listed }, via: e.via });
  }
  async confAudit(libraryKey: string, limit: number): Promise<{ seq: number; at: number; document_id: string | null; actor_email: string | null; action: string; target_email: string | null; old_class: string | null; new_class: string | null; detail: string | null; via: string }[]> {
    return this.ctx.storage.sql.exec<{ seq: number; at: number; document_id: string | null; actor_email: string | null; action: string; target_email: string | null; old_class: string | null; new_class: string | null; detail: string | null; via: string }>(
      "SELECT seq, at, document_id, actor_email, action, target_email, old_class, new_class, detail, via FROM conf_audit WHERE library_key = ? ORDER BY seq DESC LIMIT ?", libraryKey, Math.max(1, Math.min(limit, 500))).toArray();
  }
  async costGet(documentId: string): Promise<{ library_key: string; cost_revision: number; data: string; updated_at: number } | null> {
    return this.ctx.storage.sql.exec<{ library_key: string; cost_revision: number; data: string; updated_at: number }>("SELECT library_key, cost_revision, data, updated_at FROM cost_sidecar WHERE document_id = ?", documentId).toArray()[0] ?? null;
  }
  /** Writes a document's cost data if its cost_revision is still `expected` (0: none yet). Returns the new revision, or the current one on a mismatch. */
  async costPut(documentId: string, libraryKey: string, expected: number | null, data: string, by: string): Promise<{ ok: true; cost_revision: number } | { ok: false; cost_revision: number }> {
    const sql = this.ctx.storage.sql;
    const cur = sql.exec<{ cost_revision: number }>("SELECT cost_revision FROM cost_sidecar WHERE document_id = ?", documentId).toArray()[0]?.cost_revision ?? 0;
    if (expected !== null && expected !== cur) return { ok: false, cost_revision: cur };
    const next = cur + 1;
    sql.exec("INSERT INTO cost_sidecar (document_id, library_key, cost_revision, data, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(document_id) DO UPDATE SET library_key = excluded.library_key, cost_revision = excluded.cost_revision, data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
      documentId, libraryKey, next, data, Date.now(), by);
    return { ok: true, cost_revision: next };
  }
  /** Which of these documents hold any cost record (no amounts leave this call). */
  async costHeld(documentIds: string[]): Promise<string[]> {
    const want = new Set(documentIds);
    return this.ctx.storage.sql.exec<{ document_id: string; data: string }>("SELECT document_id, data FROM cost_sidecar").toArray()
      .filter((r) => want.has(r.document_id) && r.data !== "{}" && r.data !== '{"document":null,"components":{}}').map((r) => r.document_id);
  }
  async costLibraryCurrencies(libraryKey: string): Promise<string[]> {
    const out = new Set<string>();
    for (const r of this.ctx.storage.sql.exec<{ data: string }>("SELECT data FROM cost_sidecar WHERE library_key = ?", libraryKey).toArray()) {
      try {
        const d = JSON.parse(r.data) as { document?: { currency?: string } | null; components?: Record<string, { currency?: string }> };
        if (d.document?.currency) out.add(d.document.currency);
        for (const c of Object.values(d.components ?? {})) if (c?.currency) out.add(c.currency);
      } catch { /* skip */ }
    }
    return [...out];
  }
  async costCurrency(libraryKey: string): Promise<string | null> {
    return this.ctx.storage.sql.exec<{ currency: string }>("SELECT currency FROM cost_settings WHERE library_key = ?", libraryKey).toArray()[0]?.currency ?? null;
  }
  async costCurrencySet(libraryKey: string, currency: string, by: string, byEmail: string | null, via: string): Promise<void> {
    const before = await this.costCurrency(libraryKey);
    this.ctx.storage.sql.exec("INSERT INTO cost_settings (library_key, currency, set_at, set_by) VALUES (?, ?, ?, ?) ON CONFLICT(library_key) DO UPDATE SET currency = excluded.currency, set_at = excluded.set_at, set_by = excluded.set_by", libraryKey, currency, Date.now(), by);
    this.confAuditRow({ libraryKey, documentId: null, actor: by, actorEmail: byEmail, action: "currency_set", detail: { from: before ?? "USD (default)", to: currency }, via });
  }
  /** A step-up secret for one account and purpose (an emailed code, or a Public-warning confirm value). null when over the limit. */
  async confConfirmNew(accountId: string, purpose: string, secret: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM conf_confirm WHERE expires_at < ?", now);
    if (!(await this.hit("conf-confirm:" + accountId, 20, 3600 * 1000))) return false;
    const key = await this.mac("conf-confirm:" + accountId + ":" + purpose);
    this.ctx.storage.sql.exec("INSERT INTO conf_confirm (hash, account_id, purpose, secret_hash, expires_at, attempts) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT(hash) DO UPDATE SET secret_hash = excluded.secret_hash, expires_at = excluded.expires_at, attempts = 0",
      key, accountId, purpose, await this.mac("conf-secret:" + purpose + ":" + secret), now + ttlMs);
    return true;
  }
  /** Checks (and uses up) a step-up secret. Five wrong tries end it. */
  async confConfirmTake(accountId: string, purpose: string, secret: string): Promise<boolean> {
    const sql = this.ctx.storage.sql, now = Date.now();
    const key = await this.mac("conf-confirm:" + accountId + ":" + purpose);
    const row = sql.exec<{ secret_hash: string; expires_at: number; attempts: number }>("SELECT secret_hash, expires_at, attempts FROM conf_confirm WHERE hash = ?", key).toArray()[0];
    if (!row || row.expires_at < now || row.attempts >= CODE_MAX_ATTEMPTS) return false;
    if (!timingSafeEqual(row.secret_hash, await this.mac("conf-secret:" + purpose + ":" + secret))) {
      sql.exec("UPDATE conf_confirm SET attempts = attempts + 1 WHERE hash = ?", key);
      return false;
    }
    sql.exec("DELETE FROM conf_confirm WHERE hash = ?", key);
    return true;
  }
  /** The person signed in with this account id, by email (for grants, bound to the email-code account). */
  async accountByEmail(email: string): Promise<{ id: string; email: string } | null> {
    const id = await accountIdFor(email);
    const p = this.person(id);
    return p ? { id: p.id, email: p.email } : null;
  }
  /** Connected Bot: turn the optional cost scopes on or off (the signed-in owner of that connection only). */
  async setMcpGrantCostScopes(accountId: string, id: string, scopes: string[]): Promise<string | null> {
    const sql = this.ctx.storage.sql;
    const r = sql.exec<{ revoked_at: number | null }>("SELECT revoked_at FROM mcp_grants WHERE id = ? AND account_id = ?", id, accountId).toArray()[0];
    if (!r || r.revoked_at) return null;
    const scope = agentScopeString(scopes);
    sql.exec("UPDATE mcp_grants SET scope = ? WHERE id = ?", scope, id);
    return scope;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP side (runs in the Worker). Every function here touches only env.AUTH (env.EMAIL is no longer used).

export const store = (env: AuthEnv) => env.AUTH.getByName("auth");

function cookieValue(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=") || null;
  }
  return null;
}
const sessionCookie = (token: string, maxAgeS: number) =>
  `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeS}`;

/** The signed-in person of a web request (CAD SI session cookie), or null. Never reads Cloudflare Access. */
export async function webPerson(request: Request, env: AuthEnv): Promise<Person | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || !token.startsWith("cadsi_ws_") || token.length > 100) return null;
  return (await store(env).lookup(token, "web"))?.account ?? null;
}

async function bearerGrant(request: Request, env: AuthEnv): Promise<Grant | null> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (cadsi_at_[A-Za-z0-9_-]{20,100})$/.exec(header);
  return match ? store(env).lookup(match[1]!, "access") : null;
}

const meBody = (p: Person) => ({ mode: "email", name: p.name, username: p.email, email: p.email, workspace: p.id, person: p.id, team_role: null, admin: false });

async function readJson(request: Request): Promise<Json | null> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return null;
  const text = await request.text();
  if (text.length > 4096) return null;
  try { const v = JSON.parse(text); return v && typeof v === "object" ? v as Json : null; } catch { return null; }
}
export async function readForm(request: Request): Promise<URLSearchParams | null> {
  if (!(request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) return null;
  const text = await request.text();
  return text.length > 8192 ? null : new URLSearchParams(text);
}
export const clientIp = (request: Request) => request.headers.get("cf-connecting-ip") ?? "unknown";

function emailBodies(code: string) {
  const text = `Your CAD SI sign-in code is ${code}\n\nIt works once, for 10 minutes. If you didn't ask for it, ignore this email.\n`;
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#111">
<p>Your CAD SI sign-in code is</p>
<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,monospace">${code}</p>
<p style="color:#555">It works once, for 10 minutes. If you didn't ask for it, ignore this email.</p></body></html>`;
  return { text, html };
}

const GENERIC_SENT = { ok: true, message: "If this address can sign in to CAD SI, a code is on its way. Check your email." };

function validAuthorizeRequest(p: URLSearchParams): { client_id: string; redirect_uri: string; scope: string; code_challenge: string; code_challenge_method: string; state: string } | string {
  for (const key of new Set(p.keys())) if (p.getAll(key).length > 1) return "A parameter is repeated.";
  if (p.get("response_type") !== "code") return "response_type must be code.";
  if (p.get("client_id") !== DESKTOP_CLIENT.client_id) return "Unknown client.";
  const redirect = p.get("redirect_uri") ?? "";
  let url: URL;
  try { url = new URL(redirect); } catch { return "Invalid redirect_uri."; }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/callback" || url.search || url.hash || url.username || url.password) return "redirect_uri must be http://127.0.0.1:<port>/callback.";
  if (p.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(p.get("code_challenge") ?? "")) return "PKCE S256 is required.";
  const scopes = (p.get("scope") ?? "").split(" ").filter(Boolean);
  if (!scopes.includes("designs:read") || scopes.some((s) => !DESKTOP_CLIENT.scopes.includes(s))) return "Unsupported scope.";
  const state = p.get("state") ?? "";
  if ([...state].length > 500) return "state is too long.";
  return { client_id: DESKTOP_CLIENT.client_id, redirect_uri: redirect, scope: [...new Set(scopes)].join(" "), code_challenge: p.get("code_challenge")!, code_challenge_method: "S256", state };
}

export function capabilities(origin: string) {
  return {
    api: "steve", api_version: 1, sync_version: 1,
    server: { id: SERVER_ID, url: origin },
    oauth: {
      authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`, revocation_endpoint: `${origin}/oauth/revoke`,
      code_challenge_methods: ["S256"], loopback_redirects: "any port", access_token_seconds: ACCESS_TOKEN_S, refresh_token_days: 30,
      refresh_rotation: true, read_scope: "designs:read", return_scopes: [], profile_scope: "profile", desktop_client: DESKTOP_CLIENT,
    },
    // Advertised so desktop Connect can sign in; project listing and snapshots answer 501 until they are built.
    features: ["workspaces", "projects", "project_snapshots"],
    project_archive: { format: "steve.project", version: 2, reads_versions: [1, 2], kinds: ["part", "design"] },
  };
}

/**
 * Handles every sign-in, session and OAuth route. Returns null for paths it doesn't own. Never wakes the container.
 * The caller passes the CAD SI session person (or null).
 */
export async function handleAuth(request: Request, env: AuthEnv, ctx: ExecutionContext, person: Person | null): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname, method = request.method;
  const sameOrigin = request.headers.get("origin") === url.origin;

  if (path === "/v1/auth/config" && method === "GET") {
    // "email": the web app shows the CAD SI email-code sign-in until /v1/me answers. hosted_workspace / cad_server_wait:
    // hosted Open and the wait-until-ready screen (the wait runs only after sign-in; see /studio/ready in index.ts).
    return json({ mode: "email", workspaces: ["design"], unavailable: { simulate: "CAD only locally", manufacture: "CAD only locally", electronics: "CAD only locally" }, blender_installed: false, cad_server_wait: true, hosted_workspace: true });
  }
  if ((path === "/v1/me" || path === "/v1/auth/me") && method === "GET") {
    // workspace_owner: whether Settings shows the Workspace (owner) sections. Only for looks: the owner routes check again.
    return person ? json({ ...meBody(person), workspace_owner: (await store(env).workspaceOwnerId()) === person.id, ownership_offered: await store(env).transferOfferedTo(person.id) }) : unauthenticated();
  }
  if (path === "/v1/auth/email/request" && method === "POST") {
    if (!sameOrigin) return json({ detail: "Cross-site request refused." }, 403);
    // Per-IP limit first, for every request alike, so a 429 says nothing about the address.
    if (!(await store(env).hit("send-ip:" + clientIp(request), ...LIMITS.sendPerIp))) {
      return json({ detail: { code: "rate_limited", message: "Too many requests. Try again later." } }, 429);
    }
    const body = await readJson(request);
    const email = normalizeEmail(body?.email);
    if (!email) return json({ detail: { code: "invalid_email", message: "Enter a valid email address." } }, 400);
    if (await domainAllowed(email, env)) {
      const code = await store(env).newCode(email);
      if (code) {
        const who = await logId(email);
        ctx.waitUntil(env.EMAIL.send({ to: email, from: FROM, subject: "Your CAD SI sign-in code", ...emailBodies(code) })
          .then(() => console.log(JSON.stringify({ kind: "auth-code-sent", who })),
                (e: unknown) => console.log(JSON.stringify({ kind: "auth-code-send-failed", who, code: (e as { code?: string })?.code ?? "unknown" }))));
      }
    }
    return json(GENERIC_SENT);
  }
  if (path === "/v1/auth/email/verify" && method === "POST") {
    if (!sameOrigin) return json({ detail: "Cross-site request refused." }, 403);
    if (!(await store(env).hit("verify-ip:" + clientIp(request), ...LIMITS.verifyPerIp))) {
      return json({ detail: { code: "rate_limited", message: "Too many attempts. Try again later." } }, 429);
    }
    const body = await readJson(request);
    const email = normalizeEmail(body?.email);
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    const result = email && /^\d{6}$/.test(code) && (await domainAllowed(email, env)) ? await store(env).verifyCode(email, code) : null;
    if (!result) return json({ detail: { code: "invalid_code", message: "That code didn't work. Check it, or ask for a new one." } }, 400);
    return json(meBody(result.person), 200, { "set-cookie": sessionCookie(result.token, result.session_s) });
  }
  if (path === "/v1/auth/session" && method === "DELETE") {
    if (!sameOrigin) return json({ detail: "Cross-site request refused." }, 403);
    const token = cookieValue(request, SESSION_COOKIE);
    if (token) await store(env).endWebSession(token);
    return new Response(null, { status: 204, headers: { "set-cookie": sessionCookie("", 0), "cache-control": "no-store" } });
  }
  if (path === "/v1/auth/session" && method === "POST") return new Response(null, { status: 204 });   // OIDC-only route; nothing to do

  // ---- Agent tokens (managed by the signed-in person; the agent API itself is src/library.ts) ----
  // External copy helper for the mint page. No secrets; the CAD SI session is required.
  if (path === "/agent-tokens-copy.js" && (method === "GET" || method === "HEAD")) {
    if (!person) return unauthenticated();
    return new Response(method === "HEAD" ? null : AGENT_TOKEN_COPY_JS, { status: 200, headers: {
      "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store",
      "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
    } });
  }
  if (path === "/agent-tokens" && (method === "GET" || method === "POST")) {
    const life = await store(env).ownerSettings();   // the owner's default and longest agent token lifetimes
    const page = (o: Parameters<typeof agentTokensPage>[0], status?: number) => agentTokensPage({ ...o, life: { def: life.agent_token_default_days, max: life.agent_token_max_days } }, status);
    if (!person) {
      return page({ tokens: [], error: "Sign in to CAD SI at the main page first, then open this page again." }, 401);
    }
    const listed = () => store(env).listAgentTokens(person.id);
    if (method === "GET") return page({ tokens: await listed() });
    // A normal form post, so the page works when the browser (or a proxy in front of it) doesn't run the page script.
    // Same-origin Origin is enough. Some clients send Origin "null" (or omit it); then the browser's Sec-Fetch-Site
    // must say the form came from this site. A cross-site form still has Sec-Fetch-Site cross-site.
    const origin = request.headers.get("origin");
    const formOk = sameOrigin || ((origin === null || origin === "null") && request.headers.get("sec-fetch-site") === "same-origin");
    if (!formOk) return page({ tokens: await listed(), error: "Cross-site request refused." }, 403);
    const form = await readForm(request);
    if (!form) return page({ tokens: await listed(), error: "Send the form from this page." }, 400);
    if (form.get("action") === "revoke") {
      const id = form.get("id") ?? "";
      if (!/^agt_[a-z0-9]{16}$/.test(id) || !(await store(env).revokeAgentToken(person.id, id))) {
        return page({ tokens: await listed(), error: "No such agent token." }, 404);
      }
      return page({ tokens: await listed(), notice: "Revoked. Agents using that token stop working right away." });
    }
    if (form.get("action") === "test_scope") {
      const id = form.get("id") ?? "", on = form.get("on") === "1";
      if (!/^agt_[a-z0-9]{16}$/.test(id) || (await store(env).setAgentTokenTestScope(person.id, id, on)) === null) {
        return page({ tokens: await listed(), error: "No such active agent token." }, 404);
      }
      return page({ tokens: await listed(), notice: on ? "Grok test runs are on for that token (same token, nothing to copy)." : "Grok test runs are off for that token." });
    }
    const label = (form.get("label") ?? "").trim();
    if (!/^[A-Za-z0-9 ._()+,:@#/-]{1,64}$/.test(label)) {
      return page({ tokens: await listed(), error: "Give the token a label of 1-64 letters, digits, spaces or ._()+,:@#/-" }, 400);
    }
    const daysRaw = (form.get("days") ?? "").trim();
    const days = daysRaw === "" ? life.agent_token_default_days : Number(daysRaw);
    if (!Number.isInteger(days) || days < 1 || days > life.agent_token_max_days) {
      return page({ tokens: await listed(), error: `Days until it expires must be a whole number from 1 to ${life.agent_token_max_days}.` }, 400);
    }
    const minted = await store(env).mintAgentToken(person.id, label, days, form.getAll("cost_scope"), form.get("test_scope") === "assistant:test");
    if ("error" in minted) {
      return minted.error === "rate_limited"
        ? page({ tokens: await listed(), error: "Too many new tokens. Try again later." }, 429)
        : page({ tokens: await listed(), error: `Revoke a token first; an account can have ${AGENT_TOKENS_PER_ACCOUNT} active agent tokens.` }, 409);
    }
    return page({ tokens: await listed(), secret: minted.token });
  }
  if (path === "/v1/auth/agent-tokens" || path.startsWith("/v1/auth/agent-tokens/")) {
    if (!person) return unauthenticated();
    if (path === "/v1/auth/agent-tokens" && method === "GET") {
      const life = await store(env).ownerSettings();   // lifetimes the owner set, for the form's choices (enforced on POST)
      return json({ tokens: await store(env).listAgentTokens(person.id), lifetime: { default_days: life.agent_token_default_days, max_days: life.agent_token_max_days } });
    }
    if (method !== "GET" && !sameOrigin) return json({ detail: { code: "cross_site", message: "Cross-site request refused." } }, 403);
    if (path === "/v1/auth/agent-tokens" && method === "POST") {
      const body = await readJson(request);
      if (!body) return json({ detail: { code: "invalid_request", message: "Send a JSON body." } }, 400);
      const label = typeof body.label === "string" ? body.label.trim() : "";
      if (!/^[A-Za-z0-9 ._()+,:@#/-]{1,64}$/.test(label)) return json({ detail: { code: "invalid_label", message: "Give the token a label of 1-64 letters, digits, spaces or ._()+,:@#/-" } }, 400);
      const life = await store(env).ownerSettings();
      // Left out: the longest the owner allows (as before, when that was always 365 days).
      const days = body.expires_in_days === undefined ? life.agent_token_max_days : body.expires_in_days;
      if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > life.agent_token_max_days) {
        return json({ detail: { code: "invalid_expiry", message: `expires_in_days must be a whole number from 1 to ${life.agent_token_max_days}.` } }, 400);
      }
      const minted = await store(env).mintAgentToken(person.id, label, days, Array.isArray(body.scopes) ? body.scopes : []);
      if ("error" in minted) {
        return minted.error === "rate_limited"
          ? json({ detail: { code: "rate_limited", message: "Too many new tokens. Try again later." } }, 429)
          : json({ detail: { code: "too_many_tokens", message: `Revoke a token first; an account can have ${AGENT_TOKENS_PER_ACCOUNT} active agent tokens.` } }, 409);
      }
      // The only time the secret leaves the Worker. Never logged.
      return json({ token: minted.token, ...minted.meta, note: "Copy this token now. CAD SI shows it only once." }, 201);
    }
    const id = path.slice("/v1/auth/agent-tokens/".length);
    if (/^agt_[a-z0-9]{16}$/.test(id) && method === "DELETE") {
      return (await store(env).revokeAgentToken(person.id, id)) ? new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
        : json({ detail: { code: "not_found", message: "No such agent token." } }, 404);
    }
    return json({ detail: { code: "not_found", message: "Not found." } }, 404);
  }
  // ---- Connected Bots (MCP sign-in grants; src/mcp-oauth.ts makes them) ----
  if (path === "/v1/auth/mcp-grants" || path.startsWith("/v1/auth/mcp-grants/")) {
    if (!person) return unauthenticated();
    if (path === "/v1/auth/mcp-grants" && method === "GET") return json({ grants: await store(env).listMcpGrants(person.id) });
    if (method !== "GET" && !sameOrigin) return json({ detail: { code: "cross_site", message: "Cross-site request refused." } }, 403);
    const id = path.slice("/v1/auth/mcp-grants/".length);
    if (/^grt_[a-z0-9]{16}$/.test(id) && method === "DELETE") {
      return (await store(env).revokeMcpGrant(person.id, id)) ? new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
        : json({ detail: { code: "not_found", message: "No such connection." } }, 404);
    }
    // Optional cost tools for a connected Bot: {"scopes": ["costs:read", "costs:write"]} ([] turns them off). They still work
    // only where this person has confidential access (src/confidential.ts).
    if (/^grt_[a-z0-9]{16}$/.test(id) && method === "PATCH") {
      const body = await readJson(request);
      if (!body || !Array.isArray(body.scopes)) return json({ detail: { code: "invalid_request", message: 'Send {"scopes": ["costs:read", "costs:write"]} (an empty list turns them off).' } }, 400);
      const scope = await store(env).setMcpGrantCostScopes(person.id, id, body.scopes);
      return scope ? json({ id, scope }) : json({ detail: { code: "not_found", message: "No such connection." } }, 404);
    }
    return json({ detail: { code: "not_found", message: "Not found." } }, 404);
  }
  // ---- Desktop Connect (OAuth 2.1 public client + PKCE) ----
  if (path === "/api/v1/capabilities" && method === "GET") return json(capabilities(url.origin));
  if (path === "/oauth/authorize" && method === "GET") {
    const checked = validAuthorizeRequest(url.searchParams);
    if (typeof checked === "string") return new Response(checked, { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
    return new Response(null, { status: 302, headers: { location: "/#oauth?" + url.searchParams.toString(), "cache-control": "no-store" } });
  }
  if (path === "/v1/oauth/request" && method === "GET") {
    if (!person) return unauthenticated();
    const checked = validAuthorizeRequest(url.searchParams);
    if (typeof checked === "string") return json({ detail: checked }, 400);
    const { state: _state, ...req } = checked;
    return json({
      app: { id: DESKTOP_CLIENT.client_id, name: DESKTOP_CLIENT.name, description: "The CAD SI desktop app: download your CAD SI Studio projects to work on them on this computer.",
        homepage: url.origin, reviewed: true, verified: true, new: false, developer: "CAD SI", created_at: "2026-12-03T00:00:00Z", own: false },
      redirect_host: "127.0.0.1",
      scopes: checked.scope.split(" ").map((name) => ({ name, description: SCOPE_TEXT[name] ?? name, sensitive: false })),
      request: req,
    });
  }
  if (path === "/v1/oauth/consent" && method === "POST") {
    if (!sameOrigin) return json({ detail: "Cross-site request refused." }, 403);
    if (!person) return unauthenticated();
    const body = await readJson(request);
    if (!body) return json({ detail: "Invalid request." }, 400);
    const params = new URLSearchParams({ response_type: "code" });
    for (const key of ["client_id", "redirect_uri", "scope", "code_challenge", "code_challenge_method", "state"]) {
      if (typeof body[key] === "string") params.set(key, body[key] as string);
    }
    const checked = validAuthorizeRequest(params);
    if (typeof checked === "string") return json({ detail: checked }, 400);
    const back = new URL(checked.redirect_uri);
    if (body.allow !== true) {
      back.searchParams.set("error", "access_denied");
    } else {
      back.searchParams.set("code", await store(env).newAuthorizationCode(person.id, checked.client_id, checked.redirect_uri, checked.scope, checked.code_challenge));
    }
    back.searchParams.set("state", checked.state);
    return json({ redirect: back.toString() });
  }
  if (path === "/oauth/token" && method === "POST") {
    if (!(await store(env).hit("token-ip:" + clientIp(request), ...LIMITS.tokenPerIp))) return oauthError("slow_down", "Too many requests.", 429);
    const form = await readForm(request);
    if (!form) return oauthError("invalid_request", "Send a form-encoded body.");
    if (form.get("client_id") !== DESKTOP_CLIENT.client_id) return oauthError("invalid_client", "Unknown client.", 401);
    let result: Json | { error: string };
    if (form.get("grant_type") === "authorization_code") {
      result = await store(env).exchangeCode(form.get("code") ?? "", DESKTOP_CLIENT.client_id, form.get("redirect_uri") ?? "", form.get("code_verifier") ?? "");
    } else if (form.get("grant_type") === "refresh_token") {
      result = await store(env).refresh(form.get("refresh_token") ?? "", DESKTOP_CLIENT.client_id);
    } else return oauthError("unsupported_grant_type", "Unsupported grant_type.");
    if ("error" in result) return oauthError(String(result.error), "The code or refresh token is invalid, expired or already used.");
    return json(result);
  }
  if (path === "/oauth/revoke" && method === "POST") {
    const form = await readForm(request);
    if (form?.get("token") && form.get("client_id") === DESKTOP_CLIENT.client_id) await store(env).revoke(form.get("token")!, DESKTOP_CLIENT.client_id);
    return json({});
  }
  if (path === "/api/v1/workspaces" && method === "GET") {
    const grant = await bearerGrant(request, env);
    if (!grant) return json({ detail: { code: "invalid_token", message: "Sign in again." } }, 401, { "www-authenticate": 'Bearer realm="cadsi"' });
    const p = grant.account;
    return json({
      account: p.id,
      workspaces: [{ id: p.id, workspace_id: p.id, kind: "personal", name: "Personal", role: "owner", allowed: true }],
      ...(grant.scope.split(" ").includes("profile") ? { account_profile: { name: p.name, email: p.email, avatar_url: null } } : {}),
    });
  }
  if (path.startsWith("/api/v1/")) {
    const grant = await bearerGrant(request, env);
    if (!grant) return json({ detail: { code: "invalid_token", message: "Sign in again." } }, 401, { "www-authenticate": 'Bearer realm="cadsi"' });
    return json({ detail: { code: "not_available", message: "Project listing and downloads are not available on CAD SI Studio yet." } }, 501);
  }
  return null;
}

export const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** External script for the mint-page copy icon. No secrets; it only reads the readonly textarea already on the page. */
const AGENT_TOKEN_COPY_JS = `(function () {
  var box = document.getElementById("agent-token-secret");
  var btn = document.getElementById("copy-token");
  if (!box || !btn) return;
  function selectToken() {
    box.focus();
    box.select();
    try { box.setSelectionRange(0, box.value.length); } catch (e) {}
  }
  function markCopied() {
    btn.setAttribute("data-copied", "true");
    btn.setAttribute("title", "Copied");
    btn.setAttribute("aria-label", "Copied");
    if (!btn.querySelector(".copy-status")) {
      var status = document.createElement("span");
      status.className = "copy-status";
      status.textContent = "Copied";
      btn.appendChild(status);
    }
  }
  function copyWithCommand() {
    try { return document.execCommand("copy"); } catch (e) { return false; }
  }
  function onCopyClick(event) {
    event.preventDefault();
    selectToken();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(box.value).then(markCopied, function () {
        if (copyWithCommand()) markCopied();
      });
      return;
    }
    if (copyWithCommand()) markCopied();
  }
  btn.addEventListener("click", onCopyClick);
})();
`;

/** Owner page to mint, list and revoke agent tokens (behind the CAD SI session). Renders the list on the server; the new secret is only put into the page that created it. */
function agentTokensPage(opts: { tokens: AgentTokenMeta[]; secret?: string; error?: string; notice?: string; life?: { def: number; max: number } }, status = 200): Response {
  const life = opts.life ?? { def: OWNER_BOUNDS.agent_token_default_days[2], max: OWNER_BOUNDS.agent_token_max_days[2] };
  const nonce = randomId("", 22);
  const fmt = (iso: string | null, n: number) => escapeHtml(iso ? iso.slice(0, n).replace("T", " ") : "—");
  const signedOut = !opts.secret && opts.error === "Sign in to CAD SI at the main page first, then open this page again.";
  const statusOf = (t: AgentTokenMeta) => t.revoked_at ? "revoked" : t.active ? "active" : "expired";
  const STATUS_LABEL: Record<string, string> = { active: "Active", expired: "Expired", revoked: "Revoked" };
  const scopeBits = (scope: string) => {
    const parts = scope.split(" ").filter(Boolean);
    const label: Record<string, string> = { "libraries:write": "Library", "costs:read": "Read costs", "costs:write": "Write costs", "assistant:test": "Grok test runs" };
    return parts.map((p) => `<span class="badge" data-kind="scope">${escapeHtml(label[p] ?? p)} <code>${escapeHtml(p)}</code></span>`).join("");
  };
  const rows = opts.tokens.map((t) => {
    const statusText = statusOf(t);
    const testOn = t.scope.split(" ").includes(TEST_SCOPE);
    const revoke = t.active
      ? `<div class="row-actions">`
        + `<form method="post" action="/agent-tokens"><input type="hidden" name="action" value="revoke"><input type="hidden" name="id" value="${escapeHtml(t.id)}"><button type="submit" class="btn sm">Revoke</button></form>`
        + `<form method="post" action="/agent-tokens" class="test-runs" data-on="${testOn ? "true" : "false"}"><input type="hidden" name="action" value="test_scope"><input type="hidden" name="id" value="${escapeHtml(t.id)}"><input type="hidden" name="on" value="${testOn ? "0" : "1"}">`
        + `<span class="badge" data-kind="${testOn ? "test-on" : "test-off"}">Grok test runs: ${testOn ? "On" : "Off"}</span>`
        + `<button type="submit" class="btn sm">${testOn ? "Turn off Grok test runs" : "Allow Grok test runs"}</button></form>`
        + `</div>`
      : "";
    return `<tr data-status="${statusText}" data-token-label="${escapeHtml(t.label)}"><td><b>${escapeHtml(t.label)}</b></td><td class="access">${scopeBits(t.scope)}</td><td>${fmt(t.created_at, 16)}</td><td>${fmt(t.last_used, 16)}</td><td>${fmt(t.expires_at, 10)}</td><td><span class="badge" data-kind="${statusText}">${STATUS_LABEL[statusText]}</span></td><td>${revoke}</td></tr>`;
  }).join("");
  // Copy icon: external script copies when it runs; the same control is a same-page link that focuses the box if it does not.
  const secret = opts.secret
    ? `<div id="secret" class="banner" data-kind="warning" role="status"><p><b>Copy this token now; CAD SI shows it only once.</b> Click the copy icon, or select the token in the box and copy it. Send it as <code>Authorization: Bearer</code> plus the token.</p><div class="token-box"><textarea id="agent-token-secret" readonly rows="3" spellcheck="false" autocomplete="off" autofocus>${escapeHtml(opts.secret)}</textarea><a href="#agent-token-secret" id="copy-token" class="btn sm icon" title="Copy token" aria-label="Copy token"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="5.25" y="1.25" width="9.5" height="9.5" rx="1.5" fill="var(--bg-2)" stroke="currentColor" stroke-width="1.5"/><rect x="1.25" y="5.25" width="9.5" height="9.5" rx="1.5" fill="var(--bg-2)" stroke="currentColor" stroke-width="1.5"/></svg></a></div></div>`
    : "";
  const error = opts.error ? `<p id="msg" class="banner" data-kind="warning" role="alert">${escapeHtml(opts.error)}</p>` : "";
  const notice = opts.notice ? `<p id="notice" class="banner" data-kind="info" role="status">${escapeHtml(opts.notice)}</p>` : "";
  const copyScript = opts.secret ? `<script src="/agent-tokens-copy.js" nonce="${nonce}" defer></script>` : "";
  const csp = opts.secret
    ? `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`
    : `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
  const form = signedOut ? "" : `<section class="card" id="agent-tokens-create-card">
<header class="card-head"><div><h2>Create a token</h2><p>The secret is shown once. Copy it now. It lets a Bot or agent read and write your CAD SI library only.</p></div></header>
<form method="post" action="/agent-tokens" class="card-body" id="agent-tokens-form">
<input type="hidden" name="action" value="create">
<div class="fields">
<div class="field"><label for="agent-tokens-label">Label</label><input id="agent-tokens-label" name="label" placeholder="Label, e.g. Agent01" maxlength="64" required autocomplete="off" spellcheck="false"></div>
<div class="field"><label for="agent-tokens-days">Expires after</label><div class="inline"><input id="agent-tokens-days" name="days" type="number" min="1" max="${life.max}" value="${life.def}" title="Days until it expires"><span>days</span></div></div>
</div>
<fieldset class="scopes" id="agent-tokens-cost-scopes">
<legend>Optional access</legend>
<p class="hint">Cost tools (off unless you check them). Cost access also needs a confidential grant on the document.</p>
<label class="check"><input type="checkbox" name="cost_scope" value="costs:read"> Read costs (costs:read)</label>
<label class="check"><input type="checkbox" name="cost_scope" value="costs:write"> Write costs (costs:write)</label>
<label class="check"><input type="checkbox" name="test_scope" value="assistant:test"> Grok test runs (assistant:test, zz-harness- documents only)</label>
</fieldset>
<button type="submit" class="btn primary">Create token</button>
</form>
</section>`;
  const list = signedOut ? "" : `<section class="card" id="agent-tokens-list-card">
<header class="card-head"><div><h2>Your tokens</h2><p>The secret is never listed again. Revoking a token stops agents that use it at once.</p></div></header>
<div class="card-body">
<table id="agent-tokens-table"><thead><tr><th>Label</th><th>Access</th><th>Created</th><th>Last used</th><th>Expires</th><th>Status</th><th></th></tr></thead><tbody>${rows || ""}</tbody></table>
${opts.tokens.length ? "" : "<p class=\"empty\">No agent tokens yet.</p>"}
</div>
</section>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><meta name="theme-color" content="#0c0e10">
<title>Agent tokens — CAD SI</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style nonce="${nonce}">
:root{
  color-scheme:dark;
  --bg-0:#0c0e10;--bg-1:#121518;--bg-2:#171b1f;--bg-3:#1d2226;--bg-4:#242a2f;--bg-5:#2c3339;
  --line-1:rgb(255 255 255 / 0.055);--line-2:rgb(255 255 255 / 0.085);--line-3:rgb(255 255 255 / 0.13);--line-4:rgb(255 255 255 / 0.2);
  --text-1:#eef1f2;--text-2:#b4bcc0;--text-3:#7d878d;--text-4:#555e64;
  --mint:#8fdcc0;--mint-strong:#5fcfa5;--ws:#8fdcc0;--ws-ink:#07251b;--ws-soft:rgb(143 220 192 / 0.12);--ws-softer:rgb(143 220 192 / 0.07);--ws-glow:rgb(143 220 192 / 0.35);
  --amber:#e8bd84;--iris:#a99bff;--azure:#5cb8ff;--sel:#53b6ff;--sel-soft:rgb(83 182 255 / 0.16);
  --warning:#eec077;--warning-soft:rgb(238 192 119 / 0.12);
  --font-sans:'Inter Variable','Inter',ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;
  --font-mono:'JetBrains Mono Variable','JetBrains Mono',ui-monospace,'SF Mono',Menlo,Consolas,monospace;
  --fs-2xs:9.5px;--fs-xs:10.5px;--fs-sm:11.5px;--fs-md:12.5px;--fs-lg:14px;--r-xs:4px;--r-sm:4px;--r-md:6px;--r-lg:8px;--topbar-h:40px;
}
@media (prefers-color-scheme:light){:root{
  color-scheme:light;
  --bg-0:#e9ecee;--bg-1:#f4f6f7;--bg-2:#fbfcfc;--bg-3:#eef1f3;--bg-4:#e4e8eb;--bg-5:#d9dee2;
  --line-1:rgb(12 22 28 / 0.07);--line-2:rgb(12 22 28 / 0.1);--line-3:rgb(12 22 28 / 0.15);--line-4:rgb(12 22 28 / 0.24);
  --text-1:#141a1e;--text-2:#465157;--text-3:#6f7b82;--text-4:#a2acb2;
  --mint:#1f9a73;--mint-strong:#14805e;--ws:#1f9a73;--ws-ink:#fff;--ws-soft:rgb(31 154 115 / 0.12);--ws-softer:rgb(31 154 115 / 0.06);--ws-glow:rgb(31 154 115 / 0.3);
  --amber:#b87318;--iris:#6a55e8;--azure:#1d5fb8;--sel:#1682e0;--sel-soft:rgb(22 130 224 / 0.12);
  --warning:#b87318;--warning-soft:rgb(184 115 24 / 0.1);
}}
*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:var(--bg-0);color:var(--text-1);font-family:var(--font-sans);font-size:var(--fs-md);line-height:1.45}
a{color:var(--sel)}a:hover{color:var(--azure)}
.topbar{display:flex;align-items:center;gap:14px;height:var(--topbar-h);padding:0 10px 0 12px;background:var(--bg-1);border-bottom:1px solid var(--line-1);position:sticky;top:0;z-index:20}
.brand{display:flex;align-items:center;gap:9px;padding-right:4px;flex-shrink:0;text-decoration:none;color:var(--text-1)}
.brand img{width:22px;height:22px;border-radius:5px;box-shadow:0 0 0 1px var(--line-2);background:var(--bg-2)}
.wordmark{font-size:12.5px;font-weight:700;letter-spacing:0.2em;color:var(--text-1);white-space:nowrap}
.divider{width:1px;height:20px;background:var(--line-2)}
.page-name{font-size:var(--fs-sm);font-weight:600;color:var(--text-1)}
.spacer{flex:1}
.tool{display:inline-flex;align-items:center;height:28px;padding:0 8px;border-radius:var(--r-xs);border:0;background:transparent;color:var(--text-2);font:inherit;font-size:var(--fs-sm);font-weight:500;text-decoration:none;cursor:pointer}
.tool:hover{color:var(--text-1);background:var(--bg-3)}
main{max-width:860px;margin:0 auto;padding:20px 28px 48px;display:flex;flex-direction:column;gap:16px}
.page-head{display:flex;align-items:flex-start;gap:14px;padding:2px 0 8px}
.page-icon{display:grid;place-items:center;flex:none;width:38px;height:38px;border-radius:10px;color:var(--ws);background:var(--ws-softer);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ws) 22%,transparent)}
.page-head h1{margin:0;font-size:var(--fs-lg);font-weight:600;letter-spacing:0;word-spacing:0.06em}
.lede{margin:2px 0 0;color:var(--text-3);font-size:var(--fs-sm);line-height:1.5;max-width:72ch}
.lede code{font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-2)}
.card{border:1px solid var(--line-2);border-radius:var(--r-lg);background:var(--bg-1);overflow:hidden}
.card-head{display:flex;align-items:flex-start;gap:12px;padding:14px 18px 10px}
.card-head h2{margin:0;font-size:var(--fs-md);font-weight:600;letter-spacing:0;word-spacing:0.06em}
.card-head p{margin:3px 0 0;color:var(--text-3);font-size:var(--fs-xs);line-height:1.5}
.card-body{padding:0 18px 16px}
.fields{display:grid;gap:12px;margin:4px 0 14px}
@media (min-width:640px){.fields{grid-template-columns:1fr 160px;gap:16px}}
.field{display:flex;flex-direction:column;gap:6px;min-width:0}
.field label,.scopes legend{color:var(--text-2);font-size:var(--fs-xs);font-weight:500}
.field input,input,button,textarea,select{font:inherit}
.field input{width:100%;height:32px;padding:0 10px;border-radius:var(--r-lg);border:1px solid var(--line-2);background:var(--bg-2);color:var(--text-1);font-size:var(--fs-sm)}
.field input:focus{outline:none;border-color:var(--ws);box-shadow:0 0 0 3px var(--ws-softer)}
.inline{display:flex;align-items:center;gap:8px;color:var(--text-3);font-size:var(--fs-sm)}
.scopes{border:0;margin:0 0 14px;padding:0;display:grid;gap:6px}
.hint{margin:0 0 4px;color:var(--text-2);font-size:var(--fs-xs);line-height:1.45;max-width:42em}
.check{display:flex;align-items:flex-start;gap:8px;color:var(--text-1);font-size:var(--fs-sm);cursor:pointer;line-height:1.4}
.check input{margin:3px 0 0;flex:none;accent-color:var(--sel)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:30px;padding:0 12px;border-radius:var(--r-sm);border:1px solid var(--line-2);background:var(--bg-4);color:var(--text-1);font:inherit;font-size:var(--fs-sm);font-weight:500;cursor:pointer;text-decoration:none}
.btn:hover{background:var(--bg-5);border-color:var(--line-3)}
.btn:focus-visible{outline:2px solid var(--sel);outline-offset:2px}
.btn.sm{height:26px;padding:0 9px;font-size:var(--fs-xs)}
.btn.primary{color:var(--ws-ink);background:var(--ws);border-color:color-mix(in srgb,var(--ws) 70%,black 30%);box-shadow:0 1px 0 rgb(255 255 255 / 0.22) inset}
.btn.primary:hover{background:var(--mint-strong)}
.btn.icon{width:32px;padding:0}
#copy-token[data-copied]{width:auto;padding:0 8px;border-color:var(--sel);background:var(--sel-soft);color:var(--text-1)}
table{border-collapse:collapse;width:100%;margin:0}
th,td{padding:11px 8px 11px 0;text-align:left;font-size:var(--fs-xs);vertical-align:top;border-top:1px solid var(--line-1);color:var(--text-3)}
th{font-weight:500;color:var(--text-3);border-top:0;padding-top:4px}
td b{color:var(--text-1);font-size:var(--fs-sm);font-weight:600}
tr[data-status="revoked"] b,tr[data-status="expired"] b{color:var(--text-3)}
.access{display:flex;flex-wrap:wrap;gap:4px}
.row-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.row-actions form{margin:0;display:inline-flex;flex-wrap:wrap;align-items:center;gap:8px}
.empty{margin:8px 0 4px;color:var(--text-3);font-size:var(--fs-xs)}
.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px 2px 6px;border-radius:999px;font-size:var(--fs-2xs);font-weight:600;white-space:nowrap;border:1px solid var(--line-3);color:var(--text-2);background:var(--bg-4)}
.badge code{font-family:var(--font-mono);font-size:9px;font-weight:500;color:var(--text-3)}
.badge[data-kind="active"]{color:var(--azure);background:color-mix(in srgb,var(--azure) 14%,transparent);border-color:color-mix(in srgb,var(--azure) 55%,transparent)}
.badge[data-kind="expired"],.badge[data-kind="revoked"]{color:var(--text-3);background:transparent;border-style:dashed}
.badge[data-kind="test-on"]{color:var(--iris);background:color-mix(in srgb,var(--iris) 16%,transparent);border-color:color-mix(in srgb,var(--iris) 55%,transparent)}
.badge[data-kind="test-off"]{color:var(--amber);background:color-mix(in srgb,var(--amber) 14%,transparent);border-color:color-mix(in srgb,var(--amber) 55%,transparent)}
.banner{margin:0;padding:12px 14px;border-radius:var(--r-lg);font-size:var(--fs-sm);line-height:1.5}
.banner[data-kind="warning"]{color:var(--warning);background:var(--warning-soft);border:1px solid color-mix(in srgb,var(--warning) 40%,transparent)}
.banner[data-kind="info"]{color:var(--azure);background:color-mix(in srgb,var(--azure) 12%,transparent);border:1px solid color-mix(in srgb,var(--azure) 40%,transparent)}
#secret p{margin:0 0 8px;color:var(--text-2)}
#secret b{color:var(--text-1)}
#secret code{font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-1)}
.token-box{position:relative}
.token-box textarea{display:block;width:100%;padding:8px 44px 8px 10px;border-radius:var(--r-md);border:1px solid var(--line-2);background:var(--bg-0);color:var(--text-1);font-family:var(--font-mono);font-size:12px;line-height:1.45;word-break:break-all;resize:vertical}
#copy-token{position:absolute;top:8px;right:8px}
.token-box:has(#copy-token[data-copied]) textarea{padding-right:6.5rem}
@media (max-width:640px){.topbar{gap:8px;padding:0 6px 0 8px}main{padding:16px 16px 40px}.wordmark{display:none}}
</style></head>
<body id="agent-tokens-page">
<header class="topbar">
  <a class="brand" href="/" aria-label="CAD SI home"><img src="/favicon.svg" alt=""><span class="wordmark" id="wordmark">CAD SI</span></a>
  <span class="divider" aria-hidden="true"></span>
  <span class="page-name">Agent tokens</span>
  <span class="spacer"></span>
  <a class="tool" href="/">Open CAD SI</a>
</header>
<main>
  <header class="page-head">
    <div class="page-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg></div>
    <div><h1>Agent tokens</h1>
      <p class="lede">Add <code>https://cadsi.studio/mcp</code> as a connector in your Bot; it will ask you to sign in to CAD SI. Bots that can't sign in can use an agent token as a bearer header (<code>Authorization: Bearer</code> plus the token). An agent token lets a Bot or agent read and write <b>your</b> CAD SI library only, through that MCP server or <code>/api/v1/agent/library</code>. It can't open your CAD workspace or anyone else's library, and it never starts the CAD server.</p>
    </div>
  </header>
${error}${notice}${secret}
${form}
${list}
</main>
${copyScript}
</body></html>`;
  return new Response(html, { status, headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
    "content-security-policy": csp,
  } });
}

