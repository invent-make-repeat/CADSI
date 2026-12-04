/**
 * Local unit tests for hosted CAD SI Sign out (src/auth/signOutDestination.ts) and the email sign-in click feedback
 * (src/auth/sendFeedback.ts, src/auth/EmailSignIn.tsx). No network, no Worker, no email.
 * Run: node checks/signout_test.ts (from cad-web)
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signOutNext } from '../src/auth/signOutDestination.ts';
import { sendLabel, sentText } from '../src/auth/sendFeedback.ts';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(here, '..', 'src', rel), 'utf8');
const reload = JSON.stringify({ kind: 'email-reload', url: '/' });

// ---- Sign out destination ----
check('hosted (email-code) Sign out ends the session and reloads /', JSON.stringify(signOutNext({ hosted: true, emailMode: true, oidc: false })) === reload);
check('hosted Sign out reloads / even if the mode flag is not set yet', JSON.stringify(signOutNext({ hosted: true, emailMode: false, oidc: false })) === reload);
check('hosted never uses the OIDC logout', JSON.stringify(signOutNext({ hosted: true, emailMode: false, oidc: true })) === reload);
check('desktop email Sign out still reloads /', JSON.stringify(signOutNext({ hosted: false, emailMode: true, oidc: false })) === reload);
check('desktop OIDC Sign out still uses the provider logout', JSON.stringify(signOutNext({ hosted: false, emailMode: false, oidc: true })) === JSON.stringify({ kind: 'oidc' }));
check('desktop local/dev Sign out does nothing more', JSON.stringify(signOutNext({ hosted: false, emailMode: false, oidc: false })) === JSON.stringify({ kind: 'none' }));

const auth = src('auth/auth.ts');
check('signOut deletes the CAD SI session first', /nativeFetch\('\/v1\/auth\/session', \{ method: 'DELETE' \}/.test(auth));
check('signOut uses signOutNext with the hosted flag', /signOutNext\(\{ hosted: isHostedWorkspace\(\), emailMode, oidc: !!manager \}\)/.test(auth));
check('email reload navigates to /', /next\.kind === 'email-reload'[\s\S]*location\.assign\(next\.url\)/.test(auth));
check('desktop OIDC still uses signoutRedirect', /next\.kind === 'oidc' && manager[\s\S]*manager\.signoutRedirect/.test(auth));
for (const file of ['auth/auth.ts', 'auth/signOutDestination.ts', 'shell/TopBar.tsx', 'phone/PhoneTopBar.tsx', 'terms/BeforeYouStart.tsx', 'auth/EmailSignIn.tsx']) {
  const text = src(file);
  check(`${file} never uses the Cloudflare Access logout`, !/cdn-cgi\/access/.test(text) && !/cloudflareaccess\.com/.test(text));
}
check('config sets mode "email" handling (code screen on 401)', /if \(config\.mode === 'email'\)[\s\S]*EmailSignInRequired/.test(auth));

const top = src('shell/TopBar.tsx');
check('account menu Sign out calls signOut', /onSelect=\{\(\) => \{ void signOut\(\); \}\}>Sign out</.test(top));
check('account menu shows Sign out when hosted (dev is off when hosted)', /const hosted = isHostedWorkspace\(\);/.test(top) && /const dev = !hosted &&/.test(top) && /\{!dev && \(/.test(top));
const phone = src('phone/PhoneTopBar.tsx');
check('phone Sign out calls signOut', /label="Sign out"[\s\S]*void signOut\(\)/.test(phone));
check('phone treats hosted as signed in, not local dev', /const hosted = isHostedWorkspace\(\);/.test(phone) && /const dev = !hosted &&/.test(phone));
check('account menu and phone say the email-code sign-in, not Access', !/Signed in with Cloudflare Access/.test(top + phone));
const terms = src('terms/BeforeYouStart.tsx');
check('Before you start sign out uses the same signOut', /onClick=\{\(\) => void signOut\(\)\}>sign out</.test(terms));

// ---- Send a new code click feedback ----
check('idle label is "Send a new code"', sendLabel({ state: 'idle' }, true) === 'Send a new code');
check('busy label changes while sending a new code', sendLabel({ state: 'sending' }, true) === 'Sending a new code…');
check('first send has its own busy label', sendLabel({ state: 'sending' }, false) === 'Sending code…' && sendLabel({ state: 'idle' }, false) === 'Send code');
check('confirmation says a new code was requested and the older one stops working', /new code was requested/.test(sentText(new Date())) && /older code no longer works/.test(sentText(new Date())));
const email = src('auth/EmailSignIn.tsx');
check('resend button exists and is busy-aware (aria-busy, label from sendLabel)', /id="email-sign-in-resend"/.test(email) && /aria-busy=\{feedback\.state === 'sending'\}/.test(email) && /sendLabel\(feedback, true\)/.test(email));
check('resend sets sending, then sent with a time', /setFeedback\(\{ state: 'sending' \}\)/.test(email) && /setFeedback\(again \? \{ state: 'sent', at: new Date\(\) \}/.test(email));
check('confirmation is announced (role=status, aria-live)', /id="email-sign-in-resend-status" role="status" aria-live="polite"/.test(email));
check('status lines use an icon plus words, not colour alone (no red/green colours)', /aria-hidden="true">✔</.test(email) && /aria-hidden="true">⚠</.test(email) && !/#[0-9a-f]{3,6}\b|danger|'(red|green)'/i.test(email));
check('a new code clears the old code field', /if \(again\) setCode\(''\)/.test(email));
check('screen says CAD SI (with a space) and not Cloudflare', /Sign in to CAD SI</.test(email) && !/Cloudflare|CADSI/.test(email.replace(/\/\*[\s\S]*?\*\//g, '')));
check('sign-in screen only on EmailSignInRequired', /if \(error instanceof EmailSignInRequired\)/.test(src('main.tsx')) && /<EmailSignIn \/>/.test(src('main.tsx')));
check('wait screen still runs after sign-in (enterApp -> ServerReadyWait)', /enterApp\(root\)/.test(src('main.tsx')) && /<ServerReadyWait onReady/.test(src('main.tsx')));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
