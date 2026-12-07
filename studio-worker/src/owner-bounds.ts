// Workspace owner settings: their bounds, defaults and validation (no I/O; shared by the AuthStore and the owner routes).
/** [min, max, default] for each numeric setting. */
export const OWNER_BOUNDS = {
  session_hours: [1, 720, 168],            // 1 hour to 30 days; 7 days as before
  agent_token_default_days: [1, 365, 90],  // what the agent tokens page offers
  agent_token_max_days: [1, 365, 365],     // the longest an agent token may be minted for
  mcp_access_minutes: [5, 1440, 60],       // MCP sign-in access token
  mcp_refresh_days: [1, 90, 30],           // MCP sign-in refresh token
  agent_requests_per_hour: [60, 5000, 1200],   // per agent token and per IP
  agent_mints_per_hour: [1, 100, 20],          // new agent tokens per account
} as const;
export type OwnerNumber = keyof typeof OWNER_BOUNDS;
export const OWNER_NUMBERS = Object.keys(OWNER_BOUNDS) as OwnerNumber[];
export const DOMAIN_HASH = /^[0-9a-f]{64}$/;
export const MAX_DOMAIN_HASHES = 50;
export const SIGN_OUT_EVERYONE = "SIGN OUT EVERYONE";

export type OwnerSettings = Record<OwnerNumber, number> & {
  domains_added: string[];
  domains_removed: string[];
  /** Exports stay off in this build: the export routes are refused in code whatever this says. */
  exports_off: true;
  updated_at: number | null;
};

export function defaultOwnerSettings(): OwnerSettings {
  const out = { domains_added: [], domains_removed: [], exports_off: true, updated_at: null } as unknown as OwnerSettings;
  for (const k of OWNER_NUMBERS) out[k] = OWNER_BOUNDS[k][2];
  return out;
}

/** Anything stored (or nothing) as a complete, in-bounds settings object. Bad stored values fall back to the default. */
export function normalizeOwnerSettings(raw: unknown): OwnerSettings {
  const out = defaultOwnerSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const k of OWNER_NUMBERS) {
    const v = r[k], [min, max] = OWNER_BOUNDS[k];
    if (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max) out[k] = v;
  }
  if (out.agent_token_default_days > out.agent_token_max_days) out.agent_token_default_days = out.agent_token_max_days;
  const hashes = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((h): h is string => typeof h === "string" && DOMAIN_HASH.test(h)))].slice(0, MAX_DOMAIN_HASHES) : []);
  out.domains_added = hashes(r.domains_added);
  out.domains_removed = hashes(r.domains_removed);
  out.updated_at = typeof r.updated_at === "number" ? r.updated_at : null;
  return out;
}

/** Applies a PUT body: only known numeric fields, each a whole number in bounds. Returns the new settings or an error. */
export function applyOwnerPatch(current: OwnerSettings, body: Record<string, unknown>): { settings: OwnerSettings; changed: string[] } | { error: string; message: string } {
  const next = { ...current };
  const changed: string[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (k === "exports_off") {
      if (v !== true) return { error: "exports_locked", message: "Exports stay off in this build. Nothing was changed." };
      continue;
    }
    if (!(OWNER_NUMBERS as string[]).includes(k)) return { error: "unknown_setting", message: `There is no owner setting called ${k.slice(0, 40)}.` };
    const [min, max] = OWNER_BOUNDS[k as OwnerNumber];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return { error: "out_of_bounds", message: `${k} must be a whole number from ${min} to ${max}.` };
    if (next[k as OwnerNumber] !== v) { next[k as OwnerNumber] = v; changed.push(k); }
  }
  if (next.agent_token_default_days > next.agent_token_max_days) {
    return { error: "out_of_bounds", message: "The default agent token lifetime can't be longer than the maximum." };
  }
  return { settings: next, changed };
}

/** Whether a domain hash is allowed: built in and not removed, or added by the owner. */
export function domainHashAllowed(hash: string, builtin: ReadonlySet<string>, s: Pick<OwnerSettings, "domains_added" | "domains_removed">): boolean {
  return (builtin.has(hash) && !s.domains_removed.includes(hash)) || s.domains_added.includes(hash);
}
export function effectiveDomainHashes(builtin: ReadonlySet<string>, s: Pick<OwnerSettings, "domains_added" | "domains_removed">): string[] {
  return [...new Set([...builtin, ...s.domains_added])].filter((h) => domainHashAllowed(h, builtin, s)).sort();
}
