/** Keeps Review mode in step with the open document (its role from the hosted Worker) and with the app store. */
import { get, set, useApp } from '@/state/store';
import { touchCommands } from '@/commandEpoch';
import { isHostedWorkspace } from '@/hosted';
import { inReview, loadRole, useReview } from './review';

let started = false;
export function watchReview() {
  if (started) return;
  started = true;
  const sync = () => {
    const reviewing = inReview();
    if (get().reviewing !== reviewing) {
      // Leave a tool that changes the model when Review starts. The right dock stays, read-only, on the tab already open.
      set(reviewing
        ? { reviewing, renaming: false, leftTab: 'model', ...(get().dockTab === 'tool' ? { dockTab: 'properties' as const } : {}) }
        : { reviewing });
    }
    touchCommands();
  };
  useReview.subscribe(sync);
  useApp.subscribe((state) => state.doc.saved?.id ?? null, (id) => { void loadRole(id, isHostedWorkspace()); }, { fireImmediately: true });
  sync();
}
