// Helix and Thread tools (modeling/specs.ts) and sweeping along a helix or 3D curve: the dialogs, the Shapes menu
// and the sweep's path choice.   node --import ./checks/register.mjs checks/helix_thread_test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const src = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const spec = (kind: string) => { const text = src('modeling/specs.ts'); const at = text.indexOf('\n  ' + kind + ': {'); assert.ok(at >= 0, kind); return text.slice(at, text.indexOf('\n  },', at)); };

test('helix dialog writes the engine arguments', () => {
  const helix = spec('helix');
  for (const key of ['pitch', 'height', 'turns', 'radius', 'at', 'direction', 'lefthand', 'taper', 'start_angle']) assert.match(helix, new RegExp("key: '" + key + "'"));
  assert.match(helix, /turns: v\.extent === 'turns' \? v\.turns : undefined/);
});

test('thread dialog picks a cylindrical face and can be cosmetic', () => {
  const thread = spec('thread');
  assert.match(thread, /key: 'on', label: 'Face', type: 'face', required: true/);
  assert.match(thread, /key: 'modeled'.*omit: 'True'/);
  assert.match(thread, /key: 'size'.*type: 'text'/);
});

test('sweep path and guide offer helices and 3D curves', () => {
  const sweep = spec('sweep');
  assert.match(sweep, /key: 'path'[^\n]*curves: true/);
  assert.match(sweep, /key: 'guide'[^\n]*curves: true/);
  const panel = src('modeling/FeaturePanel.tsx');
  assert.match(panel, /field\.curves && \(f\.kind === 'helix' \|\| f\.kind === 'curve'\)/);
  assert.match(panel, /f\.id \+ '\.start'/);
  assert.match(panel, /f\.id \+ '\.section'/);
});

test('both tools are in the Shapes menu, not on the strip', () => {
  const commands = src('commands.ts');
  const shapes = commands.slice(commands.indexOf("menu: 'create', label: 'Shapes'"));
  const items = shapes.slice(0, shapes.indexOf(']'));
  assert.ok(items.includes("'model.helix'") && items.includes("'model.thread'"));
});
