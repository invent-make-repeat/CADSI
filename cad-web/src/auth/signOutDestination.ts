/**
 * Where Sign out goes after the session DELETE.
 * Hosted CAD SI (cadsi.studio) and any email-code install: the CAD SI session is ended and `/` loads again, so the
 * email-code screen shows (on the hosted app that is still behind Cloudflare Access, which Sign out does not touch;
 * it never goes to the Access logout path). Other installs keep today's paths: OIDC uses the provider logout, and
 * local dev does nothing more.
 */
export type SignOutNext =
  | { kind: 'email-reload'; url: '/' }
  | { kind: 'oidc' }
  | { kind: 'none' };

export function signOutNext(opts: { hosted: boolean; emailMode: boolean; oidc: boolean }): SignOutNext {
  if (opts.hosted || opts.emailMode) return { kind: 'email-reload', url: '/' };
  if (opts.oidc) return { kind: 'oidc' };
  return { kind: 'none' };
}
