/**
 * Settings → Workspace (owner) on hosted CAD SI: the owner sees the workspace settings under that heading; anyone else
 * sees only their own settings. The desktop app is unchanged. Domains are hashed in the browser before they are sent.
 *
 *   node --import ./checks/register.mjs checks/owner_settings_test.ts
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// The rules are standalone (ownerSections.ts); the registry's wiring is checked from its source text.
const { GROUP_TITLE, OWNER_SECTIONS, ownerScoped } = await import('../src/settings/ownerSections.ts');
const registry = readFileSync(new URL('../src/settings/registry.ts', import.meta.url), 'utf8');
const localLine = registry.slice(registry.indexOf('const localSections = new Set(['), registry.indexOf(']);', registry.indexOf('const localSections = new Set([')));
const listed = [...localLine.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
const ownerDefs = new Set([...registry.matchAll(/\['(owner-[a-z]+)'/g)].map((m) => m[1]));
const groupOf = (id) => {
  const at = registry.indexOf(`registerSection({ id: '${id}'`);
  if (ownerDefs.has(id)) return 'Owner';
  return at < 0 ? null : /group: '([A-Za-z]+)'/.exec(registry.slice(at, at + 400))?.[1] ?? null;
};

const shown = (hosted, owner) => listed.map((id) => ownerScoped({ id, group: groupOf(id), hostedOnly: id.startsWith('owner-') }, hosted, owner)).filter(Boolean);

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log('ok  ' + name);
  else { failed++; console.log('FAIL  ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); }
}

const OWNER_ONLY = ['owner-sessions', 'owner-tokens', 'owner-domains', 'owner-exports', 'owner-feedback', 'classification', 'local-cloud-storage'];
const PERSONAL = ['display', 'navigation', 'keyboard', 'editor', 'about', 'agent-tokens'];

check('hosted, not the owner: no owner section', !shown(true, false).some((s) => OWNER_ONLY.includes(s.id)), shown(true, false));
check('hosted, not the owner: personal settings stay', PERSONAL.every((id) => shown(true, false).some((s) => s.id === id)), shown(true, false));
check('hosted, not the owner: no Workspace (owner) group', !shown(true, false).some((s) => s.group === 'Owner'));

const owned = shown(true, true).filter((s) => s.group === 'Owner').map((s) => s.id);
check('hosted owner: the owner sections under Workspace (owner)', OWNER_ONLY.every((id) => owned.includes(id)), owned);
check('hosted owner: personal settings stay where they were', PERSONAL.every((id) => shown(true, true).some((s) => s.id === id) && !owned.includes(id)));
check('the heading reads Workspace (owner)', GROUP_TITLE.Owner === 'Workspace (owner)');
check('Workspace (owner) comes last in the nav', shown(true, true).at(-1)?.group === 'Owner');
check('every approved move is marked owner-only', ['developers', 'connected-apps', 'mcp', 'connectors', 'carbon', 'teams', 'classification', 'local-instructions', 'local-cloud-storage'].every((id) => OWNER_SECTIONS.has(id)));

check('desktop: no owner-only hosted sections', !shown(false, false).some((s) => s.id.startsWith('owner-')));
check('desktop: classification and cloud storage unchanged', shown(false, false).some((s) => s.id === 'classification') && shown(false, false).some((s) => s.id === 'local-cloud-storage')
  && shown(false, false).find((s) => s.id === 'classification')?.group === 'Workspace');
check('the registry filters through these rules', /\.map\(\(section\) => ownerScoped\(section, hosted, owner\)\)/.test(registry));
check('owner sections are hosted only and owner-only', [...ownerDefs].every((id) => registry.includes(`id, label, icon, description, group: 'Owner'`)) && /owner: true, hostedOnly: true/.test(registry), [...ownerDefs]);

const { hashDomain, normalizeDomain, DOMAIN_OK } = await import('../src/settings/ownerDomains.ts');
check('domains are normalized', normalizeDomain('  Someone@Example.INVALID. ') === 'example.invalid');
check('a domain is checked before hashing', DOMAIN_OK.test('example.invalid') && !DOMAIN_OK.test('not a domain') && !DOMAIN_OK.test('localhost'));
check('the browser hash matches the server (SHA-256 hex of the domain)', await hashDomain('example.invalid') === createHash('sha256').update('example.invalid').digest('hex'));

const ui = readFileSync(new URL('../src/settings/sections/OwnerSettingsSection.tsx', import.meta.url), 'utf8');
check('only the hash is posted', ui.includes('`${OWNER_API}/domains`, json(\'POST\', { hash })') && !/json\('POST', \{[^}]*\b(domain|text)\b/.test(ui));
check('signing everyone out asks for the typed confirmation', ui.includes('await askText(') && ui.includes('{ scope, confirm: view.sign_out_confirm }'));
check('turning exports on asks first', ui.includes("askConfirm({ title: 'Turn exports on?'"));
const css = readFileSync(new URL('../src/settings/sections/OwnerSettings.module.css', import.meta.url), 'utf8');
check('no red or green in the owner styles', !/#(?:e5|dc|ef|f4|b9|ff0000|16a34a|22c55e|10b981|00ff00)|\bred\b|\bgreen\b/i.test(css));

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
