import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { reviewBlocksRequest, useReview } from '../src/review/review.ts';

const as = (role, mode) => useReview.setState({ role, mode });
const W = '/studio/costs/00000000-0000-4000-8000-000000000001';

test('Review mode blocks every cost, grant, currency and Confidential Owner write, owners included; reads stay', () => {
  for (const role of ['owner', 'editor', 'reviewer']) {
    as(role, 'review');
    for (const [method, url] of [['PUT', W], ['POST', `${W}/grants`], ['POST', `${W}/grants/revoke`], ['PUT', `${W}/currency`], ['POST', `${W}/owner/code`], ['POST', `${W}/owner/confirm`]]) {
      assert.equal(reviewBlocksRequest(url, method), true, `${role} ${method} ${url}`);
    }
    for (const url of [W, `${W}/access`, `${W}/grants`, `${W}/audit`]) assert.equal(reviewBlocksRequest(url, 'GET'), false, url);
  }
  as('owner', 'edit');
  assert.equal(reviewBlocksRequest(W, 'PUT'), false, 'Edit lets it through (the server still checks access)');
});

test('the dialog sends the edit header only in Edit, and the Public warning needs an explicit confirm', () => {
  const dialog = readFileSync(new URL('../src/dialogs/ConfidentialDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /canEdit\(\) \? \{ 'x-cadsi-mode': 'edit' \}/);
  assert.ok(!/#(?:d55e00|ff0000|00ff00|008000|2ca02c|d62728)\b/i.test(dialog), 'no red or green');
  const cls = readFileSync(new URL('../src/state/documentClass.ts', import.meta.url), 'utf8');
  assert.match(cls, /error\.code === 'public_warning'/);
  assert.match(cls, /'x-cadsi-confirm-public': confirmToken/);
  const classify = readFileSync(new URL('../src/dialogs/ClassifyDialog.tsx', import.meta.url), 'utf8');
  assert.match(classify, /can't be recalled/);
  assert.match(classify, /Keep the current class/);
});

test('the Confidential Owner gets a currency picker until it is chosen, with a can\'t-be-changed warning, and Review blocks the write', () => {
  const dialog = readFileSync(new URL('../src/dialogs/ConfidentialDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /is_confidential_owner && access\.currency_chosen === false/);
  assert.match(dialog, /const CURRENCIES = \['USD', 'EUR', 'GBP', 'CAD', 'MXN', 'JPY', 'CNY', 'AUD', 'CHF', 'INR'\]/);
  assert.match(dialog, /Other \(type a 3-letter code\)/);
  assert.match(dialog, /can\'t be changed once chosen/);
  assert.match(dialog, /write\(`\$\{base\(documentId\)}\/currency`, 'PUT', \{ currency: picked \}\)/);
  assert.match(dialog, /\(chosen\)/);
  assert.match(dialog, /Switch to Edit to choose the currency/);
});
