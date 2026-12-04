/** Words and types for the Share dialog; no imports, so they can be tested alone. */
export interface PublishRecord { published_at: string; snapshot: string; revision: string; url: string; level?: ShareLevel }
/** The domain and path chosen for a share. `live` is false: choosing binds nothing, and nothing serves the address yet. */
export interface ShareAddress { domain: string; path: string; url: string; chosen: boolean; live: boolean }
export interface ShareInfo {
  name: string;
  docs: boolean;
  available: boolean;
  revision?: string | null;
  last: PublishRecord | null;
  /** This design's own link (its path inside the share site). */
  link?: string;
  credential: boolean;
  /** How to set up the Cloudflare token, in words, when none is found. */
  setup: string | null;
  /** The domains a share can be given: a fixed list (cadsi.studio only), never read from Cloudflare. */
  domains?: string[];
  address?: ShareAddress;
  /** The model's class as the server reads it (pending/legacy: no class chosen yet). */
  classification?: { classification: string; pending: boolean; legacy: boolean } | null;
  /** The live share address (the Pages site, not the recorded cadsi.studio one) and whether it asks people to sign in. */
  destination?: { site: string; url: string; sign_in: 'required' | 'none' | 'unknown' } | null;
  /** For each share level, whether the live address allows it now, and why. */
  levels?: Record<ShareLevel, { ok: boolean; reason: string }> | null;
}
export type ShareLevel = 'internal' | 'public';
export type PublishPhase = 'idle' | 'publishing' | 'done' | 'error';

/** What the dialog says about the last publish: a plain sentence, never a hash. */
export function lastPublished(last: PublishRecord | null, locale?: string): string {
  if (!last) return 'Not published yet';
  const when = new Date(last.published_at);
  return `Last published ${when.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}`;
}

/** The reason Publish is unavailable, or null when it can run. */
export function publishBlocker(info: ShareInfo | null): string | null {
  if (!info) return null;
  if (!info.available) return 'The sharing tools are not part of this install.';
  if (!info.docs) return 'This project has no docs folder yet, so there is nothing to share.';
  if (!info.credential) return info.setup || 'Cloudflare is not set up for sharing yet.';
  return null;
}

/** Settings section for the Cloudflare Pages token (Share opens this when Cloudflare is not set up). */
export const CLOUD_STORAGE_SECTION = 'local-cloud-storage';

/** Whether the Share dialog should send the person to the Cloud Storage settings card. */
export function needsCloudSetup(info: ShareInfo | null): boolean {
  return !!info && info.available && !info.credential;
}


/** The one domain a share can be given. The server holds the same list; the account's other domains are never offered. */
export const SHARE_DOMAINS: readonly string[] = ['cadsi.studio'];
const RESERVED = new Set(['api', 'v1', 'auth', 'oauth', 'login', 'logout', 'assets', 'cdn-cgi', 'dl', 'www', 'admin', 'static']);

/** A path as it would be saved (lower case, no slashes at the ends), or the reason it can't be. Mirrors the server's check. */
export function checkSharePath(raw: string): { path: string; error: null } | { path: null; error: string } {
  const text = raw.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!text) return { path: null, error: 'Enter a path for the share, for example d/my-design.' };
  if (text.length > 80) return { path: null, error: 'Keep the path under 80 characters.' };
  const parts = text.split('/');
  if (parts.length > 4 || parts.some((part) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(part))) {
    return { path: null, error: 'Use lower-case letters, numbers and hyphens, with / between up to four parts. No dots, spaces or empty parts.' };
  }
  if (RESERVED.has(parts[0])) return { path: null, error: `“${parts[0]}” is kept for CAD SI itself. Start the path with something else.` };
  return { path: parts.join('/'), error: null };
}

/** What the address would be, as a link. */
export const addressLink = (domain: string, path: string) => `https://${domain}/${path}/`;

/** The sentence under the address: saying plainly that nothing is hosted there yet and which link works today. */
export const ADDRESS_NOTE = 'Your choice is saved with this design. CAD SI doesn’t host shares at this address yet, so the link below, from the last publish, is the one that works today.';

/** The two ways to share. Confidential, or no class chosen, is never shared as it is: Share asks for one of these. */
export const SHARE_CHOICES: { id: ShareLevel; label: string; detail: string }[] = [
  { id: 'internal', label: 'Internal', detail: 'People must sign in before they can see it.' },
  { id: 'public', label: 'Public', detail: 'Anyone with the link can see it, with no sign-in.' },
];

/** The level Share starts on: the model's own class when it is Internal or Public and allowed now; otherwise none, so the person chooses. */
export function initialLevel(info: ShareInfo | null): ShareLevel | null {
  const current = info?.classification;
  if (!current || current.pending || current.legacy) return null;
  const level = current.classification;
  return (level === 'internal' || level === 'public') && info?.levels?.[level]?.ok ? level : null;
}

/** What choosing `level` does to the model's class, in words; null when it is already that class. */
export function classChangeNote(info: ShareInfo | null, level: ShareLevel | null): string | null {
  if (!level || !info?.classification) return null;
  const { classification, pending, legacy } = info.classification;
  const word = level === 'internal' ? 'Internal' : 'Public';
  if (pending || legacy) return `This model has no class chosen yet. Sharing it sets its class to ${word}.`;
  if (classification === level) return null;
  const from = classification === 'confidential' ? 'Confidential' : classification === 'internal' ? 'Internal' : 'Public';
  return `Sharing it changes its class from ${from} to ${word}.`;
}
