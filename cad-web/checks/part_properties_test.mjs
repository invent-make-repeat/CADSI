// What a selected component shows for Part number and Description: the instance's override, else the part's; the alias when there is no description.
//
//   node --import ./checks/register.mjs --test checks/part_properties_test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partNumberShown, propertiesSentence, resolveInstance, subtitleOf } from '../src/lib/partProperties.ts';

const linked = { name: 'signage', component: 'signage', link: true };

test('a linked instance shows the part’s values and its alias in this design', () => {
  const info = resolveInstance(linked, { signage: { part_number: 'K02', description: 'Entry sign' } }, undefined);
  assert.equal(info.partNumber, 'K02');
  assert.equal(info.description, 'Entry sign');
  assert.equal(info.alias, 'signage');
  assert.equal(subtitleOf(info), 'Entry sign');
});

test('with no description the subtitle falls back to the alias', () => {
  const info = resolveInstance(linked, { signage: { part_number: 'K02' } }, undefined);
  assert.equal(info.description, '');
  assert.equal(subtitleOf(info), 'signage');
});

test('an instance override wins; an empty override field uses the part’s', () => {
  const parts = { signage: { part_number: 'K02', description: 'Entry sign' } };
  const info = resolveInstance(linked, parts, { signage: { description: 'Lobby sign' } });
  assert.equal(info.description, 'Lobby sign');
  assert.equal(info.partNumber, 'K02');
  assert.deepEqual(info.override, { description: 'Lobby sign' });
});

test('a component (not a link) has no alias and only its override', () => {
  const info = resolveInstance({ name: 'lid_1', component: 'lid' }, { lid: { description: 'ignored' } }, { lid_1: { part_number: 'L1' } });
  assert.equal(info.alias, null);
  assert.equal(info.partNumber, 'L1');
  assert.equal(info.description, '');
  assert.equal(subtitleOf(info), '');
});

test('the part number is shown only when it differs from the name', () => {
  assert.equal(partNumberShown('K02', 'K02'), false);
  assert.equal(partNumberShown('K02-A', 'K02'), true);
  assert.equal(partNumberShown('', 'K02'), false);
});

test('the assistant’s summary names the part number, description and alias', () => {
  const sentence = propertiesSentence(resolveInstance(linked, { signage: { part_number: 'K02', description: 'Entry sign' } }, undefined));
  assert.match(sentence, /part number K02/);
  assert.match(sentence, /Entry sign/);
  assert.match(sentence, /called “signage” in this design/);
  assert.equal(propertiesSentence(resolveInstance(undefined, {}, undefined)), '');
});
