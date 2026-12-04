/**
 * Hosted CAD SI signs out through Cloudflare Access on the same origin
 * (`/cdn-cgi/access/logout`). That path clears the app Access cookie and
 * revokes the Access session. Optional `returnTo` must be a URL in the same
 * Access account; the app origin is that URL, so after logout the next visit
 * is Access sign-in, then the wait screen. Desktop and other installs must
 * not use this path.
 */

export const ACCESS_LOGOUT_PATH = '/cdn-cgi/access/logout';

/** Same-origin Access logout URL, with `returnTo` set to `{origin}/` when origin is known. */
export function hostedAccessLogoutUrl(origin: string): string {
  const base = origin.replace(/\/$/, '');
  if (!base) return ACCESS_LOGOUT_PATH;
  return `${ACCESS_LOGOUT_PATH}?returnTo=${encodeURIComponent(`${base}/`)}`;
}

export type SignOutNext =
  | { kind: 'access'; url: string }
  | { kind: 'email-reload'; url: '/' }
  | { kind: 'oidc' }
  | { kind: 'none' };

/**
 * Where Sign out goes after the harmless session DELETE.
 * Hosted always ends the Access session. Other installs keep today's paths:
 * email reloads `/`, OIDC uses the provider logout, and local dev does nothing more.
 */
export function signOutNext(opts: { hosted: boolean; emailMode: boolean; oidc: boolean; origin: string }): SignOutNext {
  if (opts.hosted) return { kind: 'access', url: hostedAccessLogoutUrl(opts.origin) };
  if (opts.emailMode) return { kind: 'email-reload', url: '/' };
  if (opts.oidc) return { kind: 'oidc' };
  return { kind: 'none' };
}
