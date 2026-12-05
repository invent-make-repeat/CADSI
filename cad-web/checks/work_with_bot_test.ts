/**
 * No built-in chat: the right dock's Bot tab and Settings → Work with a Bot show the guide (MCP URL, invite steps, what a
 * Bot can do, limits) on cadsi.studio and on desktop; desktop also says a Bot only works on files hosted on cadsi.studio.
 * The AI-provider sign-in cards are gone and Explain never calls the old assistant route. Source checks; no network.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let failed = 0;
function check(name: string, ok: boolean) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name); }
}
const here = dirname(fileURLToPath(import.meta.url));
const path = (rel: string) => join(here, '..', 'src', rel);
const src = (rel: string) => readFileSync(path(rel), 'utf8');

const guide = src('panels/WorkWithBot.tsx');
const css = src('panels/WorkWithBot.module.css');
const dock = src('shell/Dock.tsx');
const prefs = src('settings/sections/LocalPreferences.tsx');
const registry = src('settings/registry.ts');
const tokens = src('settings/sections/AgentTokensSection.tsx');
const explain = src('panels/source/explain.ts');

check('chat panel removed', !existsSync(path('panels/Assistant.tsx')) && !/panels\/Assistant'/.test(dock));
check('xAI and ChatGPT sign-in cards removed', !existsSync(path('settings/sections/LocalXai.tsx')) && !existsSync(path('settings/sections/LocalAccount.tsx')) && !/LocalXai|LocalAccount'/.test(prefs));
check('dock Bot tab shows the guide', /<WorkWithBot compact \/>/.test(dock) && /label: 'Bot'/.test(dock));
check('Settings page shows the guide', /<WorkWithBot \/>/.test(prefs) && /label: 'Work with a Bot'/.test(registry));
check('guide gives the MCP URL', /export const MCP_URL = 'https:\/\/cadsi\.studio\/mcp'/.test(guide));
check('guide explains invites: Agent tokens, bearer header, revoke', /Agent tokens/.test(guide) && /Authorization: Bearer <token>/.test(guide) && /revoke its token/.test(guide));
check('guide lists what a Bot can do and the limits', /What a Bot can do/.test(guide) && /Limits/.test(guide) && /90 s/.test(guide) && /Exports that take model data off cadsi\.studio stay off/.test(guide));
check('desktop guide says files must be hosted on cadsi.studio', /!hosted && <p[^>]*work-with-bot-hosted-only/.test(guide) && /only work on files hosted on cadsi\.studio/.test(guide));
check('guide and Agent tokens give the connector-first wording', /Add https:\/\/cadsi\.studio\/mcp as a connector in your Bot; it will ask you to sign in to CAD SI\. Bots that can\\'t sign in can use an agent token as a bearer header\./.test(guide) && /\{CONNECT_NOTE\}/.test(guide) && /CONNECT_NOTE/.test(tokens));
check('guide explains sign-in, Allow/Deny and Connected Bots', /sign-in page/.test(guide) && /<strong>Allow<\/strong>/.test(guide) && /<strong>Deny<\/strong>/.test(guide) && /Connected Bots/.test(guide));
check('Agent tokens lists Connected Bots with name, client, created, last used and Revoke', /title="Connected Bots"/.test(tokens) && /\/v1\/auth\/mcp-grants/.test(tokens) && /item\.redirect_host/.test(tokens) && /last used \{when\(item\.last_used\)\}/.test(tokens) && /data-action="revoke-bot"/.test(tokens) && /method: 'DELETE'/.test(tokens));
check('guide says a Bot sets the class the owner asks for and never picks one', /Set the class the owner asks for, and don\\'t pick one on its own\./.test(guide) && /\{CLASS_NOTE\}/.test(guide) && /public, internal or confidential/.test(guide));
check('chat-only settings pages are no longer listed', !/'local-mcp', 'local-instructions', 'local-skills', 'local-memory'/.test(registry));
check('Explain never calls the old assistant route', !/\/v1\/assistant/.test(explain) && /BOT_INSTEAD_NOTE/.test(explain));
check('guide styling has no red or green', !/danger|--mint|#(?:f00|ff0000|0f0|00ff00|22c55e|ef4444)\b|red|green/i.test(css));
check('no names or token values in the guide', !/cadsi_ag_[A-Za-z0-9_-]{10}/.test(guide) && !/steelcase|sculley|darrin/i.test(guide + css));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
