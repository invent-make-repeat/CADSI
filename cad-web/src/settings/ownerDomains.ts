// Allowed email domains (Settings → Workspace (owner)): the browser hashes a domain (SHA-256) before it is sent, so the
// server only ever gets or keeps the hash. Standalone (no app imports) so checks can load it.
/** A domain name as people type it ("@Example.com ") to the form the server hashes: lower case, no @, no spaces. */
export const normalizeDomain = (text: string) => text.trim().toLowerCase().replace(/^.*@/, '').replace(/\.$/, '');
export const DOMAIN_OK = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** SHA-256 hex of the normalized domain: the only thing sent to or kept on the server. */
export async function hashDomain(domain: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(domain));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

