import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import {
  EXPORTS_OFF, STEP_EXPORTS, canEdit, commandRemoved, inReview, isInContextEditPath, keptInReviewMenu, refuseIfReviewing,
  removedInReview, reviewBlocksRequest, setReviewMode, useReview,
} from '../src/review/review.ts';

const as = (role, mode) => useReview.setState({ role, mode });

test('a Reviewer is always in Review, and cannot switch to Edit', () => {
  as('reviewer', 'review');
  setReviewMode('edit');
  assert.equal(useReview.getState().mode, 'review');
  assert.equal(inReview(), true);
  as('reviewer', 'edit');            // even a stale mode of Edit counts as Review for a Reviewer
  assert.equal(inReview(), true);
});

test('an owner or Editor switches between Review and Edit', () => {
  for (const role of ['owner', 'editor']) {
    as(role, 'edit'); assert.equal(inReview(), false);
    setReviewMode('review'); assert.equal(inReview(), true);
    setReviewMode('edit'); assert.equal(inReview(), false);
  }
});

test('Review removes every command that changes the model, and keeps looking', () => {
  as('owner', 'review');
  for (const id of ['doc.save', 'doc.rename', 'doc.new.part', 'doc.new.design', 'sketch.start', 'design.extrude', 'design.fillet', 'insert.library', 'edit.undo', 'edit.redo', 'doc.importProject', 'branch.merge', 'assemble.joint', 'sim.run', 'cam.run', 'app.runAction']) {
    assert.equal(commandRemoved(id), true, `${id} should be removed in Review`);
  }
  for (const id of ['view.fit', 'view.iso', 'inspect.measure', 'inspect.section', 'inspect.zoomSelection', 'visibility.hide', 'assemble.explode', 'motion.play', 'doc.open', 'doc.close', 'app.palette', 'app.settings', 'workspace.design', 'tab.next', 'export.drawing']) {
    assert.equal(commandRemoved(id), false, `${id} should stay in Review`);
  }
  as('owner', 'edit');
  assert.equal(commandRemoved('doc.save'), false);
  assert.equal(commandRemoved('design.extrude'), false);
});

test('exports: STEP is kept (disabled elsewhere), every other off-server export is hidden, in Edit and in Review', () => {
  for (const mode of ['edit', 'review']) {
    as('owner', mode);
    for (const id of ['export.3mf', 'export.stl', 'export.printSet', 'export.drawingPdf', 'export.drawings', 'export.image', 'export.source', 'export.project', 'export.blend', 'doc.share', 'doc.carbon', 'doc.rmfg', 'motion.exportGlb', 'cam.post', 'sheet.dxf']) {
      assert.equal(commandRemoved(id), true, `${id} hidden (${mode})`);
      assert.ok(EXPORTS_OFF.has(id));
    }
    for (const id of STEP_EXPORTS) assert.equal(EXPORTS_OFF.has(id), false, `${id} is not hidden`);
  }
  for (const id of ['export.step', 'export.component']) assert.ok(STEP_EXPORTS.has(id));
  as('owner', 'edit');
  assert.equal(commandRemoved('export.step'), false);   // drawn, and disabled by availability()
  assert.equal(removedInReview('export.step'), false);
});

test('Review menus keep rows that look, select or comment, and drop everything that edits', () => {
  for (const label of ['Zoom to selection', 'Fit all', 'Show in tree', 'Select other…', 'Isolate', 'Hide', 'Show all', 'Make see-through', 'Make all opaque', 'Measure from here', 'Section at this face', 'Open part document', 'Isolate body', 'Hide body', 'Comment on selection…']) {
    assert.equal(keptInReviewMenu(label), true, label);
  }
  for (const label of ['Sketch on this face', 'Fillet…', 'Hole on this face…', 'Material…', 'Appearance…', 'Move/Copy…', 'Edit component', 'Show in source', 'Rename', 'Delete', 'Extrude…', 'Suppress', 'Add parameter', 'Export STEP']) {
    assert.equal(keptInReviewMenu(label), false, label);
  }
});

test('Review sends no request that changes the model, and view requests still go', () => {
  as('owner', 'review');
  for (const [url, method] of [['/v1/documents/d1', 'PUT'], ['/v1/documents', 'POST'], ['/v1/documents/d1/history/restore', 'POST'], ['/v1/folders', 'POST'], ['/v1/trash', 'POST'], ['/v1/imports', 'POST'], ['/v1/standard-parts/x/import', 'POST'], ['/v1/vendor-parts/mcmaster', 'POST'], ['/v1/assistant/runs', 'POST'], ['/v1/documents/d1/folder', 'POST']]) {
    assert.equal(reviewBlocksRequest(url, method), true, `${method} ${url}`);
  }
  for (const [url, method] of [['/v1/documents/d1', 'GET'], ['/v1/local/context', 'POST'], ['/v1/builds', 'POST'], ['/v1/documents/d1/docs/open', 'POST'], ['/studio/folders/f/share', 'GET']]) {
    assert.equal(reviewBlocksRequest(url, method), false, `${method} ${url}`);
  }
  as('owner', 'edit');
  assert.equal(reviewBlocksRequest('/v1/documents/d1', 'PUT'), false);
});

test('the old publish-a-snapshot dialog is gone from the app, and Share is the Review | Edit toggle', () => {
  assert.equal(existsSync(new URL('../src/dialogs/PublishShareDialog.tsx', import.meta.url)), false);
  const dialogs = readFileSync(new URL('../src/dialogs/Dialogs.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(dialogs, /PublishShare/);
  const topbar = readFileSync(new URL('../src/shell/TopBar.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(topbar, /publish-share/);
  assert.match(topbar, /<ReviewToggle \/>/);
  const toggle = readFileSync(new URL('../src/shell/ReviewToggle.tsx', import.meta.url), 'utf8');
  assert.match(toggle, /id="share-button"/);
  assert.match(toggle, /aria-disabled=\{locked \|\| undefined\}/);   // Edit stays, greyed out, for a Reviewer
});

test('the top bar Export is STEP and disabled; menus keep the STEP rows disabled', () => {
  const topbar = readFileSync(new URL('../src/shell/TopBar.tsx', import.meta.url), 'utf8');
  assert.match(topbar, /id="download"[^]*aria-disabled data-disabled/);
  const menu = readFileSync(new URL('../src/shell/ExportMenu.tsx', import.meta.url), 'utf8');
  assert.match(menu, /disabled=\{!on\(id\) \|\| STEP_EXPORTS\.has\(id\)\}/);
});

test('Review keeps the right dock: comment writes go through; model writes stay blocked', () => {
  as('owner', 'review');
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments', 'POST'), false);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments/c1', 'PATCH'), false);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments/c1', 'DELETE'), false);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/properties', 'PUT'), true);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/history/restore', 'POST'), true);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments', 'GET'), false);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/history', 'GET'), false);
  as('reviewer', 'review');
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments', 'POST'), false);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments/c1', 'PATCH'), false);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments/c1', 'DELETE'), false);
  assert.equal(reviewBlocksRequest('/v1/documents/d1/comments', 'GET'), false);
});

test('the right dock opens in Review, with comments in the tab list, and write controls stay hidden', () => {
  const app = readFileSync(new URL('../src/shell/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /the right dock stays available, read-only/);
  assert.doesNotMatch(app, /dockOpen && !state\.reviewing/);
  const dock = readFileSync(new URL('../src/shell/Dock.tsx', import.meta.url), 'utf8');
  assert.match(dock, /id: 'comments', label: 'Comments'/);
  assert.doesNotMatch(dock, /id: 'comments'[^]*visible: \(\) => false/);
  const comments = readFileSync(new URL('../src/panels/Comments.tsx', import.meta.url), 'utf8');
  assert.match(comments, /<Composer \/>/);
  assert.doesNotMatch(comments, /\{!reviewing && <Composer \/>\}/);
  assert.match(comments, /item\.can_edit/);
  assert.match(comments, /item\.can_delete/);
  assert.match(comments, /<Pencil /);
  assert.doesNotMatch(comments, /onDelete=\{reviewing \? undefined/);
  const properties = readFileSync(new URL('../src/panels/Properties.tsx', import.meta.url), 'utf8');
  assert.match(properties, /!readOnly && !reviewing/);
  const source = readFileSync(new URL('../src/panels/SourcePanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /readOnlyReason\(state\) !== null\) \|\| reviewMode/);
  const history = readFileSync(new URL('../src/panels/SteveHistory.tsx', import.meta.url), 'utf8');
  assert.match(history, /\{!reviewing && <button[^]*history-new-chat/);
  assert.match(history, /readOnly=\{reviewing\}/);
});

test('canEdit is false in Review for everyone, including an owner or Editor', () => {
  as('reviewer', 'review');
  assert.equal(canEdit(), false);
  as('reviewer', 'edit');
  assert.equal(canEdit(), false);
  assert.equal(inReview(), true);
  for (const role of ['owner', 'editor']) {
    as(role, 'review');
    assert.equal(canEdit(), false, role);
    as(role, 'edit');
    assert.equal(canEdit(), true, role);
  }
  assert.equal(isInContextEditPath('components/b003.py'), true);
  assert.equal(isInContextEditPath('main.py'), false);
  assert.equal(isInContextEditPath('params.py'), false);
});

test('every write entry point is gated on Review (canEdit / refuseIfReviewing / reviewing)', () => {
  const files = {
    'src/state/actions.ts': ['refuseIfReviewing', 'isInContextEditPath(path)'],
    'src/sketch/actions.ts': ['refuseIfReviewing()'],
    'src/modeling/dialog.ts': ['refuseIfReviewing()', 'canEdit()'],
    'src/modeling/features.ts': ['if (canEdit())'],
    'src/materials/actions.ts': ['refuseIfReviewing()'],
    'src/drawing/state.ts': ['refuseIfReviewing()'],
    'src/drawing/DrawingTab.tsx': ['canEdit()'],
    'src/review/watch.ts': ['isInContextEditPath', 'openFile(MAIN)', 'cancelSketch', "tool: 'select'"],
    'src/shell/TopBar.tsx': ['!reviewing && setEditing(true)'],
    'src/state/imports.ts': ['refuseIfReviewing()'],
    'src/workspaces/design/ModelStructure.tsx': ['useCanEdit', 'if (writable) openFile(path)'],
    'src/commands.ts': ['commandRemoved(cmd.id)'],
    'src/workspaces/design/ItemMenu.tsx': ['keptInReviewMenu', 'if (get().reviewing) return'],
    'src/viewport/ContextMenu.tsx': ['keptInReviewMenu'],
  };
  for (const [file, needles] of Object.entries(files)) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const needle of needles) {
      assert.ok(src.includes(needle), `${file} should gate Review with ${needle}`);
    }
  }
});
