// Workspace owner settings: sign-in session length, token lifetimes, agent rate limits, allowed email domains (as SHA-256
// hashes only) and the export switch. Stored in the AuthStore's meta table (one JSON row; additive, no schema change).
// Only the workspace owner (the same check the feedback queue uses) may read or change them: every route here answers
// 403 owner_only to anyone else, whatever the web app shows.
//
//   GET    /studio/owner/settings                     the settings, their bounds and defaults, and the domain hashes
//   PUT    /studio/owner/settings  {field: value...}   change some; out-of-bounds or unknown fields are refused (400)
//   POST   /studio/owner/domains   {hash}              allow a domain by its SHA-256 hex (the browser hashes it; never the name)
//   DELETE /studio/owner/domains/<hash>               stop allowing one (not the owner's own domain, and never the last)
//   POST   /studio/owner/sign-out  {scope: "me"|"everyone", confirm?}   end web sessions ("everyone" needs confirm)
//
// Changes are same-origin only. Logs carry the field names changed, never a value that could identify a domain.
import { store, type AuthEnv, type Person } from "./auth";
export { OWNER_BOUNDS, OWNER_NUMBERS, DOMAIN_HASH, MAX_DOMAIN_HASHES, SIGN_OUT_EVERYONE, defaultOwnerSettings, normalizeOwnerSettings, applyOwnerPatch, domainHashAllowed, effectiveDomainHashes } from "./owner-bounds";
export type { OwnerNumber, OwnerSettings } from "./owner-bounds";
import { DOMAIN_HASH, SIGN_OUT_EVERYONE } from "./owner-bounds";
import { handleOwnerTransfer, isTransferPath, type TransferEnv } from "./owner-transfer";

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const err = (status: number, code: string, message: string) => json({ detail: { code, message } }, status);

export const OWNER_PREFIX = "/studio/owner";
export const isOwnerPath = (path: string) => path === OWNER_PREFIX || path.startsWith(OWNER_PREFIX + "/");

async function readObject(request: Request): Promise<Json | Response> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return err(415, "unsupported_media_type", "Send JSON.");
  const text = await request.text();
  if (text.length > 8192) return err(413, "too_large", "Too large.");
  try { const v = JSON.parse(text) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) return v as Json; } catch { /* below */ }
  return err(400, "invalid_json", "Send a JSON object.");
}

export async function handleOwnerSettings(request: Request, env: AuthEnv, person: Person): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname, method = request.method;
  if (request.headers.get("sec-fetch-site") === "cross-site") return err(403, "cross_site", "Cross-site request refused.");
  // The gate: the workspace owner only, checked here on every request (the web app's hiding is only for looks).
  if ((await store(env).workspaceOwnerId()) !== person.id) return err(403, "owner_only", "Only the workspace owner can see or change workspace settings.");
  if (method !== "GET" && request.headers.get("origin") !== url.origin) return err(403, "cross_site", "Cross-site request refused.");
  if (isTransferPath(path)) return handleOwnerTransfer(request, env as TransferEnv, person);   // ownership transfer (src/owner-transfer.ts)
  const s = store(env);
  if (path === OWNER_PREFIX + "/settings") {
    if (method === "GET") return json(await s.ownerSettingsView(person.email));
    if (method !== "PUT") return err(405, "method_not_allowed", "Use GET or PUT.");
    const body = await readObject(request);
    if (body instanceof Response) return body;
    const result = await s.ownerSettingsPut(body);
    if ("error" in result) return err(result.error === "exports_locked" ? 409 : 400, result.error, result.message);
    console.log(JSON.stringify({ kind: "owner-settings-changed", fields: result.changed }));
    return json(await s.ownerSettingsView(person.email));
  }
  if (path === OWNER_PREFIX + "/domains" && method === "POST") {
    const body = await readObject(request);
    if (body instanceof Response) return body;
    const hash = typeof body.hash === "string" ? body.hash.toLowerCase() : "";
    if (!DOMAIN_HASH.test(hash)) return err(400, "invalid_hash", "Send the domain's SHA-256 as 64 hex characters.");
    const r = await s.ownerDomainAdd(hash);
    if (r !== "ok") return err(409, r, "The workspace already has the most allowed domains it can keep.");
    console.log(JSON.stringify({ kind: "owner-domain-added" }));
    return json(await s.ownerSettingsView(person.email));
  }
  const m = /^\/studio\/owner\/domains\/([0-9a-f]{64})$/.exec(path);
  if (m && method === "DELETE") {
    const r = await s.ownerDomainRemove(m[1]!, person.email);
    if (r === "own_domain") return err(409, r, "That is your own sign-in domain; removing it would lock you out.");
    if (r === "last_domain") return err(409, r, "At least one domain must stay allowed.");
    if (r === "not_found") return err(404, r, "That domain isn't allowed now.");
    console.log(JSON.stringify({ kind: "owner-domain-removed" }));
    return json(await s.ownerSettingsView(person.email));
  }
  if (path === OWNER_PREFIX + "/sign-out" && method === "POST") {
    const body = await readObject(request);
    if (body instanceof Response) return body;
    if (body.scope === "me") return json({ ended: await s.endWebSessions(person.id), scope: "me" });
    if (body.scope === "everyone") {
      if (body.confirm !== SIGN_OUT_EVERYONE) return err(400, "confirm_required", `Type ${SIGN_OUT_EVERYONE} to sign everyone out.`);
      const ended = await s.endWebSessions(null);
      console.log(JSON.stringify({ kind: "owner-sign-out-everyone", ended }));
      return json({ ended, scope: "everyone" });
    }
    return err(400, "invalid_scope", 'scope is "me" or "everyone".');
  }
  return err(404, "not_found", "Not found.");
}
