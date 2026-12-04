/**
 * Local unit tests for hosted CAD SI Sign out (src/auth/accessLogout.ts) and source checks
 * that the hosted app ends the Access session while the desktop app does not.
 * No network, no Worker.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCESS_LOGOUT_PATH, hostedAccessLogoutUrl, signOutNext } from '../src/auth/accessLogout.ts';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(here, '..', 'src', rel), 'utf8');

check('path is same-origin Access logout', ACCESS_LOGOUT_PATH === '/cdn-cgi/access/logout');

{
  const url = hostedAccessLogoutUrl('https://app.example');
  check('returnTo is the app origin with a trailing slash', url === '/cdn-cgi/access/logout?returnTo=https%3A%2F%2Fapp.example%2F', url);
}
{
  const url = hostedAccessLogoutUrl('https://app.example/');
  check('a trailing slash on origin is not doubled', url === '/cdn-cgi/access/logout?returnTo=https%3A%2F%2Fapp.example%2F', url);
}
{
  const url = hostedAccessLogoutUrl('https://app.example:8443');
  check('an origin with a port is kept in returnTo', url === '/cdn-cgi/access/logout?returnTo=https%3A%2F%2Fapp.example%3A8443%2F', url);
}
check('no origin: path only, no invented returnTo', hostedAccessLogoutUrl('') === '/cdn-cgi/access/logout');

check('hosted Sign out goes to Access logout, even in dev/email/oidc modes',
  JSON.stringify(signOutNext({ hosted: true, emailMode: true, oidc: true, origin: 'https://app.example' }))
  === JSON.stringify({ kind: 'access', url: hostedAccessLogoutUrl('https://app.example') }));

check('desktop email Sign out still reloads /',
  JSON.stringify(signOutNext({ hosted: false, emailMode: true, oidc: false, origin: 'https://app.example' }))
  === JSON.stringify({ kind: 'email-reload', url: '/' }));

check('desktop OIDC Sign out still uses the provider logout',
  JSON.stringify(signOutNext({ hosted: false, emailMode: false, oidc: true, origin: 'https://app.example' }))
  === JSON.stringify({ kind: 'oidc' }));

check('desktop local/dev Sign out does not go to Access logout',
  JSON.stringify(signOutNext({ hosted: false, emailMode: false, oidc: false, origin: 'https://app.example' }))
  === JSON.stringify({ kind: 'none' }));

const auth = src('auth/auth.ts');
check('signOut still deletes the session cookie first', /nativeFetch\('\/v1\/auth\/session', \{ method: 'DELETE' \}/.test(auth));
check('signOut uses signOutNext with the hosted flag', /signOutNext\(\{ hosted: isHostedWorkspace\(\)/.test(auth));
check('hosted Sign out navigates to the Access logout URL', /next\.kind === 'access'[\s\S]*location\.assign\(next\.url\)/.test(auth));
check('desktop email reload is unchanged', /next\.kind === 'email-reload'[\s\S]*location\.assign\(next\.url\)/.test(auth));
check('desktop OIDC still uses signoutRedirect', /next\.kind === 'oidc' && manager[\s\S]*manager\.signoutRedirect/.test(auth));
check('auth.ts does not hardcode an Access hostname', !/cdn-cgi\/access\/logout/.test(auth) && !/cloudflareaccess\.com/.test(auth));

const top = src('shell/TopBar.tsx');
check('account menu Sign out calls signOut', /onSelect=\{\(\) => \{ void signOut\(\); \}\}>Sign out</.test(top));
check('account menu shows Sign out when hosted (dev is off when hosted)', /const hosted = isHostedWorkspace\(\);/.test(top) && /const dev = !hosted &&/.test(top) && /\{!dev && \(/.test(top));

const phone = src('phone/PhoneTopBar.tsx');
check('phone Sign out calls signOut', /label="Sign out"[\s\S]*void signOut\(\)/.test(phone));
check('phone treats hosted as signed in, not local dev', /const hosted = isHostedWorkspace\(\);/.test(phone) && /const dev = !hosted &&/.test(phone));
check('phone Sign out is shown when hosted', /\{!dev && \(/.test(phone));
check('phone does not say local CAD or development server when hosted', /hosted \? \(account\?\.email/.test(phone) && /Signed in with Cloudflare Access/.test(phone));

const terms = src('terms/BeforeYouStart.tsx');
check('Before you start sign out uses the same signOut', /onClick=\{\(\) => void signOut\(\)\}>sign out</.test(terms));

const email = src('auth/EmailSignIn.tsx');
const main = src('main.tsx');
check('Send a new code exists only on the unused email sign-in screen', email.includes('Send a new code'));
check('email sign-in is shown only when EmailSignInRequired is thrown', /if \(error instanceof EmailSignInRequired\)/.test(main) && /<EmailSignIn \/>/.test(main));
check('EmailSignInRequired is thrown only in email auth mode', /if \(config\.mode === 'email'\)[\s\S]*EmailSignInRequired/.test(auth));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
