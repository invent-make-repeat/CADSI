// CAD server routes behind settings that moved to Settings → Workspace (owner). The CAD server keeps one set of these for
// the whole workspace, so only the workspace owner may change them (src/index.ts refuses anyone else with 403 owner_only).
// Reading stays open: the app needs the current values to work (the default class, for example).
//
//   /v1/settings/cloud-storage            Cloudflare Pages token for share sites (any method but GET)
//   /v1/assistant/settings...             the assistant's system prompt, script execution and MCP servers (changes)
//   PUT /v1/settings with classification.*   the default security class for new documents

/** Settings keys in PUT /v1/settings that only the owner may change. */
export const OWNER_SETTING_PREFIXES = ["classification."] as const;

export function ownerOnlyCadRoute(method: string, path: string, body: string | null): boolean {
  if (method === "GET" || method === "HEAD") return false;
  if (path === "/v1/settings/cloud-storage") return true;
  if (path === "/v1/assistant/settings" || path.startsWith("/v1/assistant/settings/")) return true;
  if (method === "PUT" && path === "/v1/settings") {
    let parsed: unknown = null;
    try { parsed = body ? JSON.parse(body) : null; } catch { return false; }   // not JSON: the CAD server refuses it anyway
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    return Object.keys(parsed).some((key) => OWNER_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix)));
  }
  return false;
}
