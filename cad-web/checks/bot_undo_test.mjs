import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { reviewBlocksRequest, setReviewMode, useReview } from '../src/review/review.ts';
import { whoLabel } from '../src/teams/attribution.ts';

const panel = readFileSync(new URL('../src/panels/versions/VersionsPanel.tsx', import.meta.url), 'utf8');
const graph = readFileSync(new URL('../src/panels/versions/VersionGraph.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/panels/versions/Versions.module.css', import.meta.url), 'utf8');
const URL_UNDO = '/v1/documents/abc/history/undo';

test('a Bot version shows the Bot name and a Bot badge; a person shows the name; no author shows nothing', () => {
  assert.equal(whoLabel({ name: 'Agent01', via: 'Bot', bot: true }), 'Agent01');
  assert.equal(whoLabel({ name: 'casey', via: 'web', bot: false }), 'casey');
  assert.equal(whoLabel(null), '');
  assert.equal(whoLabel(undefined), '');
  assert.match(graph, /node\.by\?\.bot && <span className=\{styles\.botBadge\}[^>]*>Bot<\/span>/, 'the history row carries a text "Bot" badge');
  assert.match(graph, /node\.by && <span className=\{styles\.nodeBy\}/, 'rows with no author render nothing');
});

test('the badge colours are colour-blind safe (blue, orange) and the words carry the meaning', () => {
  const block = css.slice(css.indexOf('.botBadge'));
  assert.match(block, /#0072b2/i);
  assert.match(block, /#e69f00/i);
  assert.doesNotMatch(block, /#(?:f00|e00|d00|c00|0f0|0a0|080|2ecc71|e74c3c)\b|\b(?:red|green)\b/i);
});

test('undo is offered only to someone who can edit, on a Bot version, off past versions, and never in Review', () => {
  assert.match(panel, /const canUndo = \(node: GraphNode\) => canEdit && !readOnly && !pastVersion && !!node\.by\?\.bot && node\.revision > 1 && !!node\.commit_id/);
  assert.match(panel, /This also rolls back \{laterCount\(selected\)\} later change/, 'later changes are confirmed first');
  useReview.setState({ role: 'owner', mode: 'edit' });
  assert.equal(reviewBlocksRequest(URL_UNDO, 'POST'), false, 'Edit may undo');
  for (const [role, mode] of [['owner', 'review'], ['editor', 'review'], ['reviewer', 'review'], ['reviewer', 'edit']]) {
    useReview.setState({ role, mode });
    assert.equal(reviewBlocksRequest(URL_UNDO, 'POST'), true, `${role}/${mode} is refused before it is sent`);
  }
  setReviewMode('edit');
});

test('the undo request names the Bot revision and sends the Edit-mode header', () => {
  const history = readFileSync(new URL('../src/lib/history.ts', import.meta.url), 'utf8');
  assert.match(history, /history\/undo/);
  assert.match(history, /'x-cadsi-mode': 'edit'/);
});
