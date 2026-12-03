/** Words and types for the Share dialog; no imports, so they can be tested alone. */
export interface PublishRecord { published_at: string; snapshot: string; revision: string; url: string }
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
}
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

