/** Keeps Review mode in step with the open document (its role from the hosted Worker) and with the app store. */
import { get, set, toast, useApp } from '@/state/store';
import { touchCommands } from '@/commandEpoch';
import { isHostedWorkspace } from '@/hosted';
import { bindReviewNotice, inReview, isInContextEditPath, loadRole, useReview } from './review';
import { openFile } from '@/state/actions';
import { MAIN } from '@/state/design';
import { cancelSketch } from '@/sketch/actions';
import { useSketch } from '@/sketch/session';
import { useFeatureDialog } from '@/modeling/dialog';
import { closeAppearance } from '@/materials/actions';

let started = false;
export function watchReview() {
  if (started) return;
  started = true;
  bindReviewNotice((title, detail) => toast('info', title, detail));
  const sync = () => {
    const reviewing = inReview();
    if (get().reviewing !== reviewing) {
      // Leave every in-progress edit when Review starts. The right dock stays, read-only, on the tab already open.
      if (reviewing) {
        const wasEditingComponent = isInContextEditPath(get().doc.activeFile);
        set({
          reviewing, renaming: false, leftTab: 'model', tool: 'select',
          dialog: get().dialog === 'material' || get().dialog === 'classify' ? null : get().dialog,
          ...(get().dockTab === 'tool' ? { dockTab: 'properties' as const } : {}),
        });
        if (wasEditingComponent) openFile(MAIN);
        if (useSketch.getState().active) cancelSketch();
        if (useFeatureDialog.getState().open) useFeatureDialog.setState({ open: false, target: null });
        closeAppearance();
      } else {
        set({ reviewing });
      }
    }
    touchCommands();
  };
  useReview.subscribe(sync);
  useApp.subscribe((state) => state.doc.saved?.id ?? null, (id) => { void loadRole(id, isHostedWorkspace()); }, { fireImmediately: true });
  sync();
}
