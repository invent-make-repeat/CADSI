import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLOUD_STORAGE_SECTION, lastPublished, needsCloudSetup, publishBlocker } from '../src/state/publishShareText.ts';

const info = (over = {}) => ({ name: 'Plate', docs: true, available: true, last: null, credential: true, setup: null, ...over });

test('never published reads plainly, a publish shows its date and no hash', () => {
  assert.equal(lastPublished(null), 'Not published yet');
  const text = lastPublished({ published_at: '2026-12-03T01:30:00+00:00', snapshot: 'afef1684f074-20261203-0130', revision: 'afef1684f074', url: 'https://x/' }, 'en-US');
  assert.match(text, /^Last published Dec 2, 2026/);
  assert.doesNotMatch(text, /afef/);
});

test('publish is blocked with the reason, in the order: tools, docs, credential', () => {
  assert.equal(publishBlocker(null), null);
  assert.equal(publishBlocker(info()), null);
  assert.match(publishBlocker(info({ available: false })), /not part of this install/);
  assert.match(publishBlocker(info({ docs: false })), /no docs folder/);
  assert.equal(publishBlocker(info({ credential: false, setup: 'Open Settings → Cloud Storage / Server' })), 'Open Settings → Cloud Storage / Server');
});

test('share sends people to the Cloud Storage settings card when Cloudflare is not set up', () => {
  assert.equal(CLOUD_STORAGE_SECTION, 'local-cloud-storage');
  assert.equal(needsCloudSetup(null), false);
  assert.equal(needsCloudSetup(info()), false);
  assert.equal(needsCloudSetup(info({ credential: false })), true);
  assert.equal(needsCloudSetup(info({ available: false, credential: false })), false);
});

import { readFileSync } from 'node:fs';
import { ADDRESS_NOTE, SHARE_DOMAINS, addressLink, checkSharePath } from '../src/state/publishShareText.ts';

test('the publish picker offers only cadsi.studio, from a fixed list', () => {
  assert.deepEqual([...SHARE_DOMAINS], ['cadsi.studio']);
  const dialog = readFileSync(new URL('../src/dialogs/PublishShareDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /SHARE_DOMAINS\.map\(/);
  // no zone is listed from Cloudflare: the picker never asks the account
  for (const name of ['grevenstuk', 'mowbot', 'sculley', 'api.cloudflare.com', '/zones']) {
    assert.doesNotMatch(dialog + readFileSync(new URL('../src/state/publishShare.ts', import.meta.url), 'utf8'), new RegExp(name));
  }
});

test('a path is lower-case parts of letters, numbers and hyphens, and keeps CAD SI’s own paths free', () => {
  assert.deepEqual(checkSharePath(' /D/My-Plate/ '), { path: 'd/my-plate', error: null });
  assert.equal(addressLink('cadsi.studio', 'd/my-plate'), 'https://cadsi.studio/d/my-plate/');
  for (const bad of ['', '   ', '/', 'a b', 'a.b', 'a//b', '../x', 'a/../b', '-a', 'a-', 'x?y=1', 'a/b/c/d/e', 'a'.repeat(81), 'api', 'api/x', 'login', 'cdn-cgi/trace', 'www', 'dl/x']) {
    assert.notEqual(checkSharePath(bad).error, null, JSON.stringify(bad));
  }
});

test('the dialog says plainly that nothing is hosted at the address yet', () => {
  assert.match(ADDRESS_NOTE, /doesn’t host shares at this address yet/);
  assert.match(ADDRESS_NOTE, /link below/);
});
