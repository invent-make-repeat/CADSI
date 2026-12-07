/**
 * Settings groups and which sections belong to the workspace owner (Settings → Workspace (owner) on hosted CAD SI).
 * Standalone (no app imports) so checks can load it. Only decides what Settings shows: the Worker refuses everyone but
 * the workspace owner on the owner routes (403 owner_only).
 */
export type SettingsGroup = 'CADSI' | 'Integrations' | 'Developers' | 'Workspace' | 'General' | 'Owner';
export const GROUP_ORDER: SettingsGroup[] = ['CADSI', 'Integrations', 'Developers', 'Workspace', 'General', 'Owner'];
/** Each group's heading in the nav (the keys are identifiers). */
export const GROUP_TITLE: Record<SettingsGroup, string> = { CADSI: 'CAD SI', Integrations: 'Integrations', Developers: 'Developers', Workspace: 'Workspace', General: 'General', Owner: 'Workspace (owner)' };

/** Workspace settings that moved to Workspace (owner) on hosted CAD SI. Those not shown on hosted today (their servers
 * aren't there) stay marked, so they stay owner-only if they are brought back. */
export const OWNER_SECTIONS = new Set(['developers', 'connected-apps', 'steve-workspace', 'mcp', 'connectors', 'carbon', 'teams', 'classification', 'local-instructions', 'local-cloud-storage',
  'owner-sessions', 'owner-tokens', 'owner-domains', 'owner-exports', 'owner-feedback']);

/**
 * One section as this person sees it: on hosted, owner sections move under Workspace (owner) for the owner and are
 * dropped (null) for anyone else; owner-only hosted sections are never on the desktop app.
 */
export function ownerScoped<T extends { id: string; group: SettingsGroup; owner?: boolean; hostedOnly?: boolean }>(section: T, hosted: boolean, owner: boolean): T | null {
  if (!hosted) return section.hostedOnly ? null : section;
  if (!(section.owner || OWNER_SECTIONS.has(section.id))) return section;
  return owner ? { ...section, group: 'Owner' as const, owner: true } : null;
}
