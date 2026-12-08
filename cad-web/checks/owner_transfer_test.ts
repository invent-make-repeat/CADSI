/**
 * Hosted CAD SI workspace ownership transfer, the web app side: the owner's card checks first (preflight) and asks for the
 * typed confirmation; the offered account gets the banner at the top of Settings. Checked from the source text.
 *
 *   node --import ./checks/register.mjs checks/owner_transfer_test.ts
 */
import { readFileSync } from 'node:fs';

let failed = 0;
function check(name: string, ok: boolean) { if (ok) console.log('ok  ' + name); else { failed++; console.log('FAIL  ' + name); } }
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ui = read('../src/settings/sections/OwnershipTransfer.tsx');
const owner = read('../src/settings/sections/OwnerSettingsSection.tsx');
const dialog = read('../src/settings/SettingsDialog.tsx');
const auth = read('../src/auth/auth.ts');
const css = read('../src/settings/sections/OwnerSettings.module.css');
const registry = read('../src/settings/registry.ts');

check('the card is titled Transfer ownership and sits in Sign-in & sessions', ui.includes('title="Transfer ownership"') && /<TransferOwnership \/>/.test(owner.slice(owner.indexOf('function Sessions'), owner.indexOf('function Domains'))));
check('it checks the other account first (preflight) before any offer', ui.includes('`${TRANSFER_API}/preflight?email=') && ui.indexOf('preflight?email=') < ui.indexOf("json('POST', { email: pre.target.email, confirm: pre.confirm })"));
check('the offer button reads Transfer ownership… and only shows without clashes', /pre\.clashes\.length \? [\s\S]*Transfer ownership…/.test(ui));
check('clashes are listed', ui.includes('id="owner-transfer-clashes"') && ui.includes('pre.clashes.map('));
check('offering asks for the typed confirmation', ui.includes('await askText(') && ui.includes('typed.trim() !== pre.confirm'));
check('a pending offer can be withdrawn', ui.includes("api(TRANSFER_API, { method: 'DELETE' })") && ui.includes('Withdraw offer'));
check('the banner reads Workspace ownership offered to you, with Accept and Decline', ui.includes('Workspace ownership offered to you') && ui.includes('>Decline<') && ui.includes("act('accept')"));
check('the banner shows only for an offered account', ui.includes('state.account?.ownership_offered === true') && ui.includes('if (!offered || !info) return null;'));
check('the banner is at the top of Settings for everyone (not inside an owner section)', dialog.includes('<OwnershipOffer />') && dialog.indexOf('<OwnershipOffer />') < dialog.indexOf('<Suspense'));
check('the account carries ownership_offered', auth.includes('ownership_offered?: boolean;'));
check('accepting reloads so the owner sections appear', ui.includes("if (action === 'accept') { location.reload(); return; }"));
check('Settings search finds it by transfer', /'owner-sessions'[^\n]*'transfer'/.test(registry));
check('no red or green in the styles', !/#(?:e5|dc|ef|f4|b9|ff0000|16a34a|22c55e|10b981|00ff00)|\bred\b|\bgreen\b/i.test(css));

check('the preview says "to copy", never "copied"', ui.includes('stored files to copy to the other account') && !/stored files copied/.test(ui));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
