// The model edit toolbar (the ribbon: Sketch / Create…) is hidden while a document's docs are showing, and its grid row goes
// with it, so the docs page rises into it; Back to model (which clears the docs view) brings it back. The Product view has
// its own toolbar in that same slot, so the docs-hidden layout applies only when Product is not open. App.tsx is a React
// component, so this reads the source the way the share's string tests do.
//
//   node --test checks/docs_ribbon_test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the ribbon is only drawn when the docs view is not open', () => {
  const app = read('../src/shell/App.tsx');
  // Product has its own toolbar in this slot; docs hide the model ribbon; otherwise the ribbon is drawn.
  assert.match(app, /\{productOpen \? <ErrorBoundary name="Product toolbar"><ProductToolbar \/><\/ErrorBoundary> : docsOpen \? null : <ErrorBoundary name="Ribbon"><Ribbon \/><\/ErrorBoundary>\}/);
  assert.match(app, /data-docs=\{\(docsOpen && !productOpen\) \|\| undefined\}/);
  // the same flag already hides the browser and inspector, and Back to model clears it
  assert.match(app, /const docsOpen = useDocs\(\(state\) => !!state\.viewing && state\.viewing\.documentId === documentId\) && designOpen;/);
  assert.match(read('../src/workspaces/design/DocsView.tsx'), /onClick=\{closeDocsView\}[^>]*>Back to model</);
});

test('the ribbon row leaves the grid with it, and returns with it', () => {
  const css = read('../src/shell/App.module.css');
  const base = /\.app \{[^}]*grid-template-rows: ([^;]+);/.exec(css)[1];
  const docs = /\.app\[data-docs\] \{ grid-template-rows: ([^;]+); \}/.exec(css)[1];
  assert.match(base, /var\(--ribbon-h\)/);
  assert.doesNotMatch(docs, /ribbon-h/);
  assert.equal(base.replace(' var(--ribbon-h)', ''), docs);   // everything else in the grid stays as it was
});
