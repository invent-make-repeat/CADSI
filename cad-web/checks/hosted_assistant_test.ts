/**
 * Hosted cadsi.studio does not call desktop-only /v1/assistant/* routes: Settings and the chat
 * panel show a calm note that Grok runs in the desktop app, with no error state.
 * Desktop sign-in is unchanged. No network, no Worker.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOSTED_ASSISTANT_NOTE, isHostedWorkspace, setHostedWorkspace } from '../src/hosted.ts';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const NOTE = "Grok runs in the CAD SI desktop app. It isn't available on cadsi.studio yet.";
check('the shared note matches the wording we show people', HOSTED_ASSISTANT_NOTE === NOTE);
setHostedWorkspace(false);
check('desktop is the default (sign-in stays available)', isHostedWorkspace() === false);
setHostedWorkspace(true);
check('hosted flag can be turned on', isHostedWorkspace() === true);
setHostedWorkspace(false);

const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(here, '..', 'src', rel), 'utf8');
const xai = src('settings/sections/LocalXai.tsx');
const chatgpt = src('settings/sections/LocalAccount.tsx');
const prefs = src('settings/sections/LocalPreferences.tsx');
const assistant = src('panels/Assistant.tsx');
const explain = src('panels/source/explain.ts');
const diagnostics = src('settings/sections/LocalDiagnostics.tsx');
const agent = src('settings/sections/LocalAgentSettings.tsx');

/** The first `if (isHostedWorkspace()) { ... }` block, not the desktop code that follows. */
function hostedBranch(source: string): string {
  const start = source.indexOf('if (isHostedWorkspace())');
  if (start < 0) return '';
  let depth = 0, end = start;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  return source.slice(start, end);
}

const xaiHosted = hostedBranch(xai);
check('xAI card uses the hosted flag and the shared note', /isHostedWorkspace\(\)/.test(xaiHosted) && /HOSTED_ASSISTANT_NOTE/.test(xaiHosted));
check('hosted xAI card does not poll or offer Sign in / Refresh', !/\/v1\/assistant/.test(xaiHosted) && !/Sign in with xAI/.test(xaiHosted) && !/Refresh models/.test(xaiHosted) && !/account\.error/.test(xaiHosted));
check('desktop xAI card still signs in and polls oauth', /function DesktopXai/.test(xai) && /const OAUTH = '\/v1\/assistant\/xai\/oauth'/.test(xai) && /Sign in with xAI/.test(xai) && /Refresh models/.test(xai));

const chatHosted = hostedBranch(chatgpt);
check('ChatGPT card uses the hosted flag and the shared note', /isHostedWorkspace\(\)/.test(chatHosted) && /HOSTED_ASSISTANT_NOTE/.test(chatHosted));
check('hosted ChatGPT card does not poll or offer Sign in / Refresh', !/\/v1\/assistant/.test(chatHosted) && !/Sign in with ChatGPT/.test(chatHosted) && !/Refresh models/.test(chatHosted) && !/styles\.error/.test(chatHosted));
check('desktop ChatGPT card still signs in and polls account', /function DesktopAccount/.test(chatgpt) && /\/v1\/assistant\/account/.test(chatgpt) && /Sign in with ChatGPT/.test(chatgpt));

check('hosted settings hide desktop-only tools and diagnostics', /isHostedWorkspace\(\)/.test(prefs) && /hosted \? null/.test(prefs) && /<LocalDiagnostics \/>/.test(prefs));
check('diagnostics and agent settings pages also show the note, and do not call assistant routes when hosted',
  /isHostedWorkspace\(\)/.test(diagnostics) && /HOSTED_ASSISTANT_NOTE/.test(diagnostics) &&
  /isHostedWorkspace\(\)/.test(agent) && /HOSTED_ASSISTANT_NOTE/.test(agent) &&
  /function DesktopDiagnostics/.test(diagnostics) && /function DesktopAgentSettings/.test(agent));

const asstHosted = hostedBranch(assistant);
check('chat panel uses the hosted flag and the shared note', /isHostedWorkspace\(\)/.test(asstHosted) && /HOSTED_ASSISTANT_NOTE/.test(asstHosted) && /role="status"/.test(asstHosted));
check('hosted chat panel does not call assistant routes or show an error state', !/\/v1\/assistant/.test(asstHosted) && !/assistantConfig/.test(asstHosted) && !/setError/.test(asstHosted) && !/styles\.error/.test(asstHosted) && !/NoKey/.test(asstHosted));
check('desktop chat panel is unchanged behind the hosted wrapper', /function AssistantPanel/.test(assistant) && /assistantConfig\(true\)/.test(assistant) && /Sign in with xAI/.test(assistant));

check('hosted Explain does not POST /v1/assistant/explain; it shows the note',
  /if \(isHostedWorkspace\(\)\) \{ sink\.text\(HOSTED_ASSISTANT_NOTE\); sink\.done\(\); return; \}/.test(explain) &&
  /fetch\('\/v1\/assistant\/explain'/.test(explain));

const redOnHosted = [xaiHosted, chatHosted, asstHosted].some((chunk) => /error|danger|--danger/.test(chunk));
check('hosted notes use status text, not an error or danger style', !redOnHosted);

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
