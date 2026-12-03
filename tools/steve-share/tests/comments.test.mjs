// Comments API rules that do not need a database: identity, validation. Run with `node --test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/comments.js';

const db = () => ({ prepare: (sql) => ({ bind: (...args) => ({ all: async () => ({ results: [] }), first: async () => ({ id: 1, snapshot: args[0], node_id: args[1], px: args[2], py: args[3], pz: args[4], body: args[5], author: args[6], created_at: 't' }), run: async () => ({ meta: { changes: 0 } }) }) }) });
const call = (method, path, { body, headers = {}, env = {} } = {}) =>
  onRequest({ request: new Request(`https://share.test${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) }), env: { DB: db(), ...env } });
const who = { 'cf-access-authenticated-user-email': 'a@work.test' };

test('no Access identity is refused', async () => { assert.equal((await call('GET', '/api/comments?snapshot=s1')).status, 401); assert.equal((await call('POST', '/api/comments', { body: { snapshot: 's1', body: 'x', node_id: 'n' } })).status, 401); });
test('author comes from Access, not the body', async () => {
  const res = await call('POST', '/api/comments', { headers: who, body: { snapshot: 's1', body: 'hi', node_id: 'feat-holes', author: 'someone@else.test' } });
  assert.equal(res.status, 201); assert.equal((await res.json()).comment.author, 'a@work.test');
});
test('with a JWT configured the plain header is not enough', async () => {
  assert.equal((await call('GET', '/api/comments?snapshot=s1', { headers: who, env: { ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com', ACCESS_AUD: 'aud' } })).status, 401);
});
test('validation', async () => {
  const post = (body) => call('POST', '/api/comments', { headers: who, body }).then((r) => r.status);
  assert.equal(await post({ snapshot: 'bad id', body: 'x', node_id: 'n' }), 400);
  assert.equal(await post({ snapshot: 's1', body: '', node_id: 'n' }), 400);
  assert.equal(await post({ snapshot: 's1', body: 'x'.repeat(2001), node_id: 'n' }), 400);
  assert.equal(await post({ snapshot: 's1', body: 'x' }), 400);                                   // no anchor
  assert.equal(await post({ snapshot: 's1', body: 'x', node_id: 'n', point: [1, 2, 3] }), 400);   // two anchors
  assert.equal(await post({ snapshot: 's1', body: 'x', point: [1, 2] }), 400);
  assert.equal(await post({ snapshot: 's1', body: 'x', point: [1, 2, 3] }), 201);
  assert.equal((await call('PUT', '/api/comments', { headers: who })).status, 405);
});
