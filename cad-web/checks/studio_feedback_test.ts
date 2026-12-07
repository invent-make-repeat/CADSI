// Hosted feedback panel (feedback/studioFeedbackCore.ts and the wiring around it): the type is required, only four optional
// strings can ride along, the owner's actions follow the report's state, the icon and dialog are hosted only, and the badges
// say their meaning in words and icons and avoid red against green. Run: node --import ./checks/register.mjs checks/studio_feedback_test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DESCRIPTION_MAX, TITLE_MAX, buildContext, buildIdFromSrc, contextLines, draftProblem, ownerActions, pageName, shortDate, statusNote,
} from '../src/feedback/studioFeedbackCore.ts';

let passed = 0;
const ok = (name: string) => { passed += 1; console.log(`ok - ${name}`); };
const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

// A draft needs a type, a title and a description.
assert.equal(draftProblem({ type: '', title: 'x', description: 'y' }), 'Choose Bug or Enhancement.');
assert.match(draftProblem({ type: 'bug', title: '  ', description: 'y' })!, /title/i);
assert.match(draftProblem({ type: 'bug', title: 'x', description: '' })!, /description/i);
assert.equal(draftProblem({ type: 'enhancement', title: 'x', description: 'y' }), null);
assert.match(draftProblem({ type: 'bug', title: 'x'.repeat(TITLE_MAX + 1), description: 'y' })!, /title/i);
assert.match(draftProblem({ type: 'bug', title: 'x', description: 'y'.repeat(DESCRIPTION_MAX + 1) })!, /description/i);
ok('draft: type, title and description are required and bounded');

// Context: four strings at most, a document id only when it is a real id, and the document's name is never used.
const id = '3c1d5e7a-4b2f-4a60-8d19-6e7f0a1b2c3d';
assert.deepEqual(buildContext({ page: 'Design workspace', documentId: id, appVersion: 'build abc', browser: 'UA' }), { page: 'Design workspace', document_id: id, app_version: 'build abc', browser: 'UA' });
assert.deepEqual(buildContext({ documentId: 'not-an-id; DROP', page: null }), {});
assert.deepEqual(Object.keys(buildContext({ page: 'p', documentId: id, appVersion: 'v', browser: 'b', ...({ geometry: 'x', code: 'y' } as object) })).sort(), ['app_version', 'browser', 'document_id', 'page']);
assert.equal(buildContext({ browser: 'b'.repeat(999) }).browser!.length, 240);
assert.equal(pageName('design', true), 'Design workspace, a document open');
assert.equal(pageName('nonsense', false), 'App workspace');
assert.equal(buildIdFromSrc('/assets/main-CVxqRakl.js'), 'build CVxqRakl');
assert.equal(buildIdFromSrc('/assets/other.js'), null);
assert.deepEqual(contextLines({ browser: 'B', page: 'P' }), [['Page', 'P'], ['Browser', 'B']]);
assert.deepEqual(contextLines(null), []);
ok('context: page, document id, app version and browser only, in a fixed order; nothing else can ride along');

// The owner's actions and the line under a report.
assert.deepEqual(ownerActions({ status: 'new', taken_at: null }), { approve: true, decline: true });
assert.deepEqual(ownerActions({ status: 'approved', taken_at: null }), { approve: false, decline: true });
assert.deepEqual(ownerActions({ status: 'approved', taken_at: '2026-12-07T10:00:00Z' }), { approve: false, decline: false });
assert.deepEqual(ownerActions({ status: 'declined', taken_at: null }), { approve: true, decline: false });
assert.match(statusNote({ status: 'new', taken_at: null }), /waiting for a decision/);
assert.match(statusNote({ status: 'approved', taken_at: null }), /waiting in the queue/);
assert.match(statusNote({ status: 'approved', taken_at: 'x' }), /picked up/);
assert.equal(statusNote({ status: 'declined', taken_at: null }), 'Declined');
assert.equal(shortDate('nope'), '');
ok('owner actions follow the report; each status reads in words');

// Wiring: hosted only, in the toolbar's right cluster, a registered dialog, nothing sent anywhere else.
const bar = src('shell/TopBar.tsx');
assert.match(bar, /isHostedWorkspace\(\) && <StudioFeedbackButton \/>/);
assert.match(bar, /label="Send feedback"/);
assert.ok(bar.indexOf('<StudioFeedbackButton />') > bar.indexOf('id="docs-button"') && bar.indexOf('<StudioFeedbackButton />') < bar.indexOf('fullscreenAvailable() && ('), 'sits between Documentation and full screen');
assert.ok(!bar.includes('data-mcp-button'), 'the toolbar has no MCP button');
assert.match(src('dialogs/Dialogs.tsx'), /isHostedWorkspace\(\) && <StudioFeedbackDialog open=\{dialog === 'studioFeedback'\}/);
assert.match(src('state/store.ts'), /'studioFeedback'/);
const client = src('feedback/studioFeedback.ts');
assert.match(client, /const BASE = '\/studio\/feedback'/);
assert.ok(!/localStorage|sessionStorage|sendBeacon|export(Document|Step)|\/v1\/(documents|models)|captureCanvas|toDataURL/.test(client), 'the client reads no model, canvas or storage');
assert.ok(!/\.code\b|\.files\b|savedSnapshot|links/.test(client), 'no document content is read for the context');
ok('wiring: hosted-only icon after Documentation, no MCP toolbar button, dialog registered, only /studio/feedback is called');

// The panel: a required type with words and icons, filters, and Approve/Decline for the owner only; no red/green pairing.
const dialog = src('feedback/StudioFeedbackDialog.tsx');
assert.match(dialog, /role="radiogroup"/);
assert.match(dialog, /\(required\)/);
assert.match(dialog, /TYPE_LABEL\[type\]/);
assert.match(dialog, /Approve<\/Button>/);
assert.match(dialog, /Decline<\/Button>/);
assert.match(dialog, /\{owner && \(\s*<div className=\{styles\.actions\}/);
assert.match(dialog, /\{owner && \(\s*<div className=\{styles\.filters\}/);
assert.match(dialog, /Never your designs, geometry, files or exports/);
assert.ok(!/variant="danger"/.test(dialog), 'Approve and Decline are not colored as good against bad');
const css = src('feedback/StudioFeedbackDialog.module.css');
assert.ok(!/--danger|--mint|green|\bred\b|#ff0000/i.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'no red or green in the badges');
assert.match(css, /\.badge\[data-kind='bug'\][^}]*--fb-bug/);
assert.match(css, /\.badge\[data-kind='enhancement'\][^}]*--fb-enh/);
assert.match(css, /:root\[data-theme='light'\] \.root/);
assert.match(src('feedback/studioFeedback.ts'), /Approving only records|only records the decision/);
ok('panel: required type, filters and Approve/Decline for the owner only, labelled blue/orange/purple badges with icons');

process.stdout.write(`\n${passed} passed\n`);
