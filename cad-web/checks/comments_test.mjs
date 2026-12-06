// The Comments client (src/comments/comments.ts) against the routes the CAD server serves (steve_desktop/cad_comments.py):
// the exact URL and method of add, list, reply, resolve, reopen and delete, and that Review mode allows add, reply and
// resolve while still refusing delete.
// The real client code is bundled (rolldown, from cad-web's own node_modules) and run with a fake fetch; no network.
//
//   node checks/comments_test.mjs   (from cad-web)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';

const src = resolve(import.meta.dirname, '../src');
const dir = mkdtempSync(join(tmpdir(), 'cadsi-comments-'));
writeFileSync(join(dir, 'entry.ts'), [
  `export * from '${src}/comments/comments.ts';`,
  `export { useApp } from '${src}/state/store.ts';`,
  `export { useReview } from '${src}/review/review.ts';`,
].join('\n'));
const stub = { name: 'stub', resolveId: (id) => (/\?raw$|\.(css|svg|png|woff2?|glsl)(\?.*)?$/.test(id) ? '\0stub:' + id : null), load: (id) => (id.startsWith('\0stub:') ? 'export default ""' : null) };
const bundle = await rolldown({ input: join(dir, 'entry.ts'), platform: 'node', plugins: [stub], resolve: { alias: { '@': src } }, logLevel: 'silent' });
await bundle.write({ file: join(dir, 'client.mjs'), format: 'esm' });
const { addComment, deleteComment, loadComments, replyTo, setThreadStatus, useComments, useApp, useReview } = await import(pathToFileURL(join(dir, 'client.mjs')).href);

const ID = '9f6afb0c-299f-46ed-988a-4a7eb5fe7afb';
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const method = init.method ?? 'GET';
  calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null });
  if (method === 'DELETE') return new Response(null, { status: 204 });
  if (method === 'GET') return Response.json({ comments: [{ id: 'c1', number: 1, replies: [], status: 'open', body: 'x', anchor: [] }] });
  return Response.json({ id: 'c1', status: 'open' }, { status: method === 'POST' ? 201 : 200 });
};
const open = (revision = 3, branch = 'main') => useApp.setState((s) => ({ doc: { ...s.doc, open: true, branch, saved: { id: ID, revision } } }));
const anchor = [{ kind: 'face', description: 'Face 1', component: null, part_document_id: null, topology_ref: 'F1', point: [0, 0, 0] }];
const thread = { id: 'c1', number: 1, replies: [] };

test('edit mode: add, list, reply, resolve, reopen and delete hit the comment routes', async () => {
  useReview.setState({ role: 'owner', mode: 'edit' });
  open();
  calls.length = 0;
  assert.equal(await addComment('Bigger hole', anchor, true), true);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [`POST /v1/documents/${ID}/comments`, `GET /v1/documents/${ID}/comments?branch=main`]);
  assert.deepEqual(calls[0].body, { body: 'Bigger hole', anchor, branch: 'main', revision: 3, build_id: null, for_agents: true });
  calls.length = 0;
  assert.equal(await replyTo(thread, 'Done'), true);
  assert.deepEqual(calls[0], { url: `/v1/documents/${ID}/comments`, method: 'POST', body: { body: 'Done', parent_id: 'c1' } });
  calls.length = 0;
  await setThreadStatus(thread, 'resolved');
  await setThreadStatus(thread, 'open');
  assert.deepEqual(calls.filter((c) => c.method === 'PATCH').map((c) => [c.url, c.body]), [[`/v1/documents/${ID}/comments/c1`, { status: 'resolved' }], [`/v1/documents/${ID}/comments/c1`, { status: 'open' }]]);
  calls.length = 0;
  await deleteComment(thread);
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].url, `/v1/documents/${ID}/comments/c1`);
  await loadComments();
  assert.equal(useComments.getState().threads.length, 1);
  assert.equal(useComments.getState().error, '');
});

test('a branch is part of the list request and of a new comment', async () => {
  useReview.setState({ role: 'owner', mode: 'edit' });
  open(2, 'wider');
  calls.length = 0;
  await addComment('On a branch', [], false);
  assert.equal(calls[0].body.branch, 'wider');
  assert.equal(calls[1].url, `/v1/documents/${ID}/comments?branch=wider`);
});

test('Review mode (owner in Review, or a Reviewer) may add, reply and resolve, but not delete', async () => {
  for (const [role, mode] of [['owner', 'review'], ['reviewer', 'review']]) {
    useReview.setState({ role, mode });
    open();
    calls.length = 0;
    assert.equal(await addComment('Looks good', anchor), true, role);
    assert.equal(calls[0].method, 'POST', role);
    assert.equal(calls[0].url, `/v1/documents/${ID}/comments`);
    calls.length = 0;
    assert.equal(await replyTo(thread, 'Agreed'), true, role);
    assert.deepEqual(calls[0], { url: `/v1/documents/${ID}/comments`, method: 'POST', body: { body: 'Agreed', parent_id: 'c1' } });
    calls.length = 0;
    await setThreadStatus(thread, 'resolved');
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 1, role);
    calls.length = 0;
    await deleteComment(thread);
    assert.deepEqual(calls, [], `${role}: deleting a comment is still refused in Review`);
    await loadComments();
    assert.equal(calls.length, 1, `${role}: reading still works`);
    assert.equal(calls[0].method, 'GET');
  }
});

test('an unsaved document has no comment routes to call', async () => {
  useReview.setState({ role: 'owner', mode: 'edit' });
  useApp.setState((s) => ({ doc: { ...s.doc, open: true, saved: null } }));
  calls.length = 0;
  assert.equal(await addComment('x', anchor), false);
  assert.deepEqual(calls, []);
});
