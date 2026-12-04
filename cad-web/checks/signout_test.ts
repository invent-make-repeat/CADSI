/**
 * Local unit tests for hosted CAD SI Sign out (src/auth/signOutDestination.ts) the email sign-in click feedback, and the six-box code
 * (src/auth/sendFeedback.ts, src/auth/EmailSignIn.tsx, src/auth/codeBoxes.ts). No network, no Worker, no email.
 * Run: node checks/signout_test.ts (from cad-web)
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signOutNext } from '../src/auth/signOutDestination.ts';
import { sendLabel, sentText } from '../src/auth/sendFeedback.ts';
import { backspace, CODE_LENGTH, codeComplete, codeValue, digitsOf, emptyCode, moveFocus, pasteCode, typeDigit } from '../src/auth/codeBoxes.ts';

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
check('a new code clears the old code boxes', /if \(again\) setCodeBoxes\(emptyCode\(\)\)/.test(email));
const body = email.replace(/\/\*[\s\S]*?\*\//g, '');
check('brand lockup is CAD SI plus the full studio name', /id="email-sign-in-title"[^>]*>CAD SI</.test(email) && /id="email-sign-in-subtitle"[^>]*>Computer Aided Design Super Intelligence Studio</.test(email));
check('heading is no longer the bare Sign in to CAD SI title', !/Sign in to CAD SI/.test(body));
check('screen says CAD SI (with a space) and not a Cloudflare, Google, X or Microsoft sign-in', /CAD SI/.test(body) && !/Cloudflare|CADSI|Google|Microsoft/.test(body));
check('sign-in screen only on EmailSignInRequired', /if \(error instanceof EmailSignInRequired\)/.test(src('main.tsx')) && /<EmailSignIn \/>/.test(src('main.tsx')));
check('wait screen still runs after sign-in (enterApp -> ServerReadyWait)', /enterApp\(root\)/.test(src('main.tsx')) && /<ServerReadyWait onReady/.test(src('main.tsx')));
check('six separate code boxes', /id=\{\`email-sign-in-code-\$\{index\}\`\}/.test(email) && /Digit \$\{index \+ 1\} of \$\{CODE_LENGTH\}/.test(email) && email.includes('role="group"') && (email.match(/email-sign-in-code-\$\{index\}/g) ?? []).length >= 1);
check('sixth digit or a complete paste auto-submits verify', /if \(result\.submit\) void verifyCode\(codeValue\(result\.state\)\)/.test(email) && /typeDigit\(/.test(email) && /pasteCode\(/.test(email));
check('incorrect code is shown and the boxes reset', /setError\(problem instanceof Error \? problem\.message/.test(email) && /setCodeBoxes\(emptyCode\(\)\)/.test(email) && /role="alert"/.test(email));
check('Sign in remains, as do Send a new code and Use a different email', /id="email-sign-in-verify"/.test(email) && />Sign in</.test(email) && /Send a new code/.test(src('auth/sendFeedback.ts')) && /Use a different email</.test(email));
check('successful verify still reloads, then the wait screen can run', /location\.reload\(\)/.test(email) && /verifyEmailCode\(email\.trim\(\), value\)/.test(email));
check('status hues are azure, iris and amber, not a red/green pair', /--azure/.test(email) && /--iris/.test(email) && /--amber/.test(email) && !/--danger|--success/.test(email));

// ---- Six-box code logic (no DOM) ----
const start = emptyCode();
check('empty code has six blank boxes, focus first', start.digits.length === CODE_LENGTH && start.digits.every((d) => d === '') && start.focus === 0 && !codeComplete(start));

let next = typeDigit(start, '1');
check('first digit is registered and advances', codeValue(next.state) === '1' && next.state.focus === 1 && !next.submit, next);
next = typeDigit(next.state, '2');
next = typeDigit(next.state, '3');
next = typeDigit(next.state, '4');
next = typeDigit(next.state, '5');
check('five digits do not auto-submit', codeValue(next.state) === '12345' && next.state.focus === 5 && !next.submit && !codeComplete(next.state), next);
const sixth = typeDigit(next.state, '6');
check('sixth digit auto-submits', sixth.submit === true && codeValue(sixth.state) === '123456' && codeComplete(sixth.state) && sixth.state.focus === 5, sixth);
check('non-digits are ignored', typeDigit(start, 'a').submit === false && codeValue(typeDigit(start, 'a').state) === '' && typeDigit(sixth.state, '.').submit === false);

const afterFive = typeDigit(typeDigit(typeDigit(typeDigit(typeDigit(start, '1').state, '2').state, '3').state, '4').state, '5').state;
const fromFilled = backspace({ digits: [...afterFive.digits], focus: 4 }); // box 5 (index 4) has '5'
check('Backspace clears the current box and moves back', fromFilled.digits[4] === '' && fromFilled.focus === 3 && codeValue(fromFilled) === '1234', fromFilled);
const fromEmpty = backspace({ digits: ['1', '2', '3', '4', '', ''], focus: 4 });
check('Backspace on an empty box clears the previous box and moves back', fromEmpty.digits[3] === '' && fromEmpty.focus === 3 && codeValue(fromEmpty) === '123', fromEmpty);
check('Backspace on the first empty box stays there', backspace(emptyCode()).focus === 0 && codeValue(backspace(emptyCode())) === '');

const pasted = pasteCode(' 12-34-56 ');
check('paste of a 6-digit code fills every box and auto-submits', pasted.submit === true && codeValue(pasted.state) === '123456' && pasted.state.focus === 5, pasted);
const short = pasteCode('98 7');
check('a shorter paste fills from the start and does not submit', short.submit === false && codeValue(short.state) === '987' && short.state.focus === 3, short);
check('digitsOf keeps at most six digits', digitsOf('12a34b567890') === '123456');
check('moveFocus stays inside the six boxes', moveFocus(start, -1).focus === 0 && moveFocus(start, 9).focus === 5);
const reset = emptyCode();
check('reset after an incorrect code is a blank first box', reset.focus === 0 && codeValue(reset) === '' && !codeComplete(reset));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
