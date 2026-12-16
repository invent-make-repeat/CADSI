/**
 * Audit trail wording (library-wide, Confidential Owner only). Each line says who did what, to whom, with which role,
 * and whether it came from the app or an agent. Amounts are never shown, whatever the server sends.
 */
export interface AuditEntry {
  at: string; action: string; actor: string; target: string | null; document_id: string | null;
  old_class?: string | null; new_class?: string | null; via: string; detail?: Record<string, unknown> | null;
}

export const ACTION_WORDS: Record<string, string> = {
  confidential_owner_set: 'named Confidential Owner',
  confidential_owner_transferred: 'transferred Confidential Owner',
  confidential_owner_recovered: 'recovered Confidential Owner (operator)',
  access_granted: 'granted access',
  access_revoked: 'revoked access',
  access_revoked_role_lost: 'access ended (no role left)',
  currency_set: 'set the currency',
  class_set_public: 'made a model Public',
  class_changed_from_public: 'changed a model from Public',
  class_left_public: 'changed a model from Public',
  project_shared: 'shared the project with',
  project_share_made_public: 'made an item Public through a project share',
  project_share_role_changed: 'changed the project role of',
  project_unshared: 'removed project access for',
};

const AMOUNT_KEY = /amount|cost|price|total|currency|money|usd|eur/i;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function sourceOf(e: AuditEntry): string | null {
  const d = e.detail ?? {};
  const s = str(d.source);
  if (s === 'agent' || /agent/i.test(e.via ?? '')) return 'by an agent';
  if (s === 'app' || /app/i.test(e.via ?? '')) return 'in the CAD SI app';
  return null;
}

/** One readable line for an audit entry. */
export function auditLine(e: AuditEntry): string {
  const d = (e.detail && typeof e.detail === 'object' ? e.detail : {}) as Record<string, unknown>;
  const parts: string[] = [new Date(e.at).toLocaleString(), e.actor, ACTION_WORDS[e.action] ?? e.action.replace(/_/g, ' ')];
  if (e.target) parts[parts.length - 1] += ` ${e.target}`;
  const bits: string[] = [];
  const role = str(d.role);
  const from = str(d.from);
  if (role) bits.push(from && from !== role ? `role ${from} → ${role}` : `role ${role}`);
  else if (from && e.action === 'project_unshared') bits.push(`was ${from}`);
  const item = str(d.item_name);
  const root = d.root && typeof d.root === 'object' ? str((d.root as Record<string, unknown>).name) : null;
  if (item) bits.push(`item ${item}`);
  if (root && root !== item) bits.push(`project ${root}`);
  if (e.new_class) bits.push(`${e.old_class ?? 'unclassified'} → ${e.new_class}`);
  if (Array.isArray(d.listed) && d.listed.length) bits.push(`was listed in ${d.listed.filter((x) => typeof x === 'string').join(', ')}`);
  for (const [k, v] of Object.entries(d)) {
    if (AMOUNT_KEY.test(k) || ['source', 'role', 'item_name', 'root', 'listed', 'item_type'].includes(k)) continue;
    if (typeof v === 'string' && v && !/^(from|to)$/.test(k)) bits.push(`${k.replace(/_/g, ' ')}: ${v}`);
  }
  const src = sourceOf(e);
  if (src) bits.push(src);
  return parts.join(' · ') + (bits.length ? ` (${bits.join('; ')})` : '');
}
