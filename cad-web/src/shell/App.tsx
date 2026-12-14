import { Fragment, lazy, Suspense, useEffect } from 'react';
import { watchReview } from '@/review/watch';
import { useReview } from '@/review/review';
import { isHostedWorkspace } from '@/hosted';
import { AnimatePresence, motion } from 'motion/react';
import { TooltipProvider } from '@/ui';
import { get, set, useApp } from '@/state/store';
import { boot } from '@/state/actions';
import { startLocalDesktop } from '@/localDesktop';
import { installTabs, restoreTabs, resumeActiveTab } from '@/state/tabs';
import { rememberPanels, restorePanelPreference } from '@/state/panels';
import { installModelingSync } from '@/modeling/sync';
import { installToolDock, useActiveTools } from './toolDock';
import { installLinkWatch } from '@/state/linkWatch';
import { installDocumentWatch } from '@/state/documentWatch';
import { installCommentWatch } from '@/comments/comments';
import { installSelectionPrep } from '@/viewport/selectionPrep';
import { installUpdateWatch } from '@/state/updateWatch';
import { installReportWatch } from '@/feedback/feedback';
import { installDesignTabFollow } from '@/state/designTab';
import { installCircuitSync } from '@/workspaces/electronics/state';
import { installRouting } from '@/workspaces/electronics/routing';
import { escapeWiring } from '@/workspaces/electronics/schematicEdits';
import { useSketch } from '@/sketch/session';
import * as sketchTools from '@/sketch/tools';
import { handleShortcut, installFullscreenSync, toggleExplode } from '@/commands';
import { installTheme } from '@/state/theme';
import { loadToolLibrary } from '@/state/workspaceData';
import { initSpaceMouse } from '@/viewport/spacemouse';
import { DEFAULT_TOOLS } from '@/workspaces/manufacture/tools';
import TopBar from './TopBar';
import Ribbon from './Ribbon';
import LeftPanel from './LeftPanel';
import Dock from './Dock';
import StatusBar from './StatusBar';
import Resizer from './Resizer';
import PanelRail from './PanelRail';
import Toasts from './Toasts';
import UpdateNotice from './UpdateNotice';
import Viewport from '@/viewport/Viewport';
import Timeline from '@/workspaces/design/Timeline';
import AnimationStrip from '@/motion/AnimationStrip';
import SceneAnimationStrip from '@/motion/SceneAnimationStrip';
import DrawingTab from '@/drawing/DrawingTab';
import DocsView from '@/workspaces/design/DocsView';
import { ProductDocs, ProductLeftPanel, ProductToolbar } from '@/product/ProductView';
import { refreshLibraryTree, useProducts } from '@/state/products';
import { installViewPlace } from '@/state/viewPlace';
import { refreshPageDocs } from '@/state/pageDocs';
import { useDocs } from '@/state/docsTree';
import { useFeatureSync } from '@/workspaces/design/FeatureTree';
import { useBranchSync } from './BranchSwitcher';
import Dialogs from '@/dialogs/Dialogs';
import PageDocViewer from '@/dialogs/PageDocViewer';
import ErrorBoundary from '@/ui/ErrorBoundary';
import styles from './App.module.css';
import { fromPopup, handleToolKeys } from './ToolFooter';
import { isPhone } from '@/phone/detect';
import OAuthConsent from './OAuthConsent';  // An OAuth app's consent dialog (app/oauth_api.py), when one is pending.
import InvitationDialog from '@/teams/InvitationDialog';  // A team invitation link opened (teams/invite.ts).
import CopyDialog from '@/teams/CopyDialog';  // Copy or move the open document to another workspace (File → Copy to…).
import { StorageWarning } from './StorageWarning';
import { watchPanels } from '@/connectors/panels';
import { installPresentationSync, presenting } from '@/present/state';
import { handlePresentationKey } from '@/present/keys';

/** Loaded only on phones, so tablets and desktops don't download it. */
const PhoneShell = lazy(() => import('@/phone/PhoneShell'));

let booted = false;


export default function App() {
  const workspace = useApp((state) => state.workspace);
  const documentId = useApp((state) => state.doc.saved?.id ?? null);
  const designOpen = useApp((state) => state.workspace === 'design' && state.doc.open);
  const docsOpen = useDocs((state) => !!state.viewing && state.viewing.documentId === documentId) && designOpen;
  // The Product view (product/ProductView.tsx): its own toolbar and center docs, in the same shell as a Part or Design
  // (same side panels, snap, rails, and stored widths).
  const productOpen = useProducts((state) => !!state.viewing);
  const productId = useProducts((state) => state.viewing?.product.id ?? null);
  const browserOpen = useApp((state) => state.browserOpen) && (!docsOpen || productOpen);
  // Review mode: the right dock stays available, read-only (Inspector, source, comments, history, and the Bot guide).
  const dockOpen = useApp((state) => state.dockOpen) && (!docsOpen || productOpen);
  const browserWidth = useApp((state) => state.browserWidth);
  const dockWidth = useApp((state) => state.dockWidth);
  const resizing = useApp((state) => state.resizing);
  const tools = useActiveTools();
  useFeatureSync();
  useBranchSync();
  useEffect(() => { if (productId) { void refreshLibraryTree(); void refreshPageDocs(); } }, [productId]);
  const panelTransition = resizing ? { duration: 0 } : { type: 'spring' as const, stiffness: 420, damping: 42 };

  // An invitation link (?folder=) names a folder: once the app is up (after CAD SI sign-in) Open shows it. The link grants nothing:
  // the server lists only folders shared with this person.
  useEffect(() => { if (useReview.getState().folder && isHostedWorkspace()) set({ dialog: 'open' }); }, []);
  useEffect(() => {
    installTheme();
    loadToolLibrary(DEFAULT_TOOLS);
    initSpaceMouse();
    if (!booted) { booted = true; restorePanelPreference(); rememberPanels(); restoreTabs(); installViewPlace(); installTabs(); installModelingSync(); installToolDock(); installLinkWatch(); installDocumentWatch(); watchPanels(); installUpdateWatch(); installReportWatch(); installCommentWatch(); installSelectionPrep(); installDesignTabFollow(); installCircuitSync(); installRouting(); watchReview(); void boot(resumeActiveTab).then(startLocalDesktop); }
    const onKey = (event: KeyboardEvent) => {
      if (fromPopup(event)) return;  // A dropdown's own keys (its Esc closes just it).
      if (presenting() && handlePresentationKey(event)) return;
      const typing = (event.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable], .cm-editor');
      if (useSketch.getState().active && !typing && !get().dialog) {
        if (event.key === 'Escape') { event.preventDefault(); sketchTools.escape(); return; }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); sketchTools.enter(); return; }
      }
      if (useSketch.getState().choosing && event.key === 'Escape') { useSketch.setState({ choosing: false }); return; }
      // The open tool's footer: Enter is OK, Esc is Cancel (ToolFooter).
      if (!get().dialog && !get().contextMenu && !get().pickList && handleToolKeys(event)) return;
      // The schematic's Wire tool: Esc drops a half-drawn wire, then the tool.
      if (event.key === 'Escape' && !typing && !get().dialog && escapeWiring()) { event.preventDefault(); return; }
      if (event.key === 'Escape' && !get().dialog) {
        const state = get();
        if (state.contextMenu) set({ contextMenu: null });
        else if (state.pickList) set({ pickList: null, hover: null });
        else if (state.tool === 'explode') toggleExplode();
        else if (state.tool !== 'select') set({ tool: 'select', measurePicks: [] });
        else if (state.section.enabled) set({ section: { ...state.section, enabled: false } });
        else set({ selection: [] });
        return;
      }
      handleShortcut(event);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const state = get();
      if (state.doc.open && state.doc.savedSnapshot !== null && state.busy) event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onBeforeUnload);
    const uninstallFullscreen = installFullscreenSync();
    const uninstallPresentation = installPresentationSync();
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('beforeunload', onBeforeUnload); uninstallFullscreen(); uninstallPresentation(); };
  }, []);

  // Phones get their own shell over the same app (phone/detect.ts); tablets and desktops keep this one.
  if (isPhone()) return <TooltipProvider><Suspense fallback={null}><PhoneShell /><OAuthConsent /><InvitationDialog /></Suspense></TooltipProvider>;

  return (
    <TooltipProvider>
      <div className={styles.app} data-workspace={workspace} data-docs={(docsOpen && !productOpen) || undefined} data-product={productOpen || undefined}>
        <TopBar />
        <div><UpdateNotice /></div>
        <StorageWarning />
        <OAuthConsent />
        <InvitationDialog />
        <CopyDialog />
        {/* The model edit toolbar (Sketch / Create…) has nothing to act on in the docs view; Back to model brings it back. */}
        {productOpen ? <ErrorBoundary name="Product toolbar"><ProductToolbar /></ErrorBoundary> : docsOpen ? null : <ErrorBoundary name="Ribbon"><Ribbon /></ErrorBoundary>}
        <main className={styles.main} id={productOpen ? 'product-view' : undefined} data-product-id={productId || undefined}>
          {/* Phone width only (CSS): a tap beside an open drawer closes it. Not while a tool's options are open, whose picks are on the canvas. */}
          {(browserOpen || (dockOpen && !tools.length)) && <div className={styles.scrim} aria-hidden onClick={() => set({ browserOpen: false, ...(tools.length ? {} : { dockOpen: false }) })} />}
          <AnimatePresence initial={false}>
            {!productOpen && docsOpen ? null : browserOpen ? (
              <motion.aside
                key="browser"
                className={styles.sidePanel}
                style={{ width: browserWidth }}
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: browserWidth, opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={panelTransition}
              >
                <div className={styles.sideInner} style={{ width: browserWidth }}>
                  <div className={styles.keep} data-idle={productOpen || undefined} inert={productOpen ? true : undefined} aria-hidden={productOpen || undefined}>
                    <ErrorBoundary name="Browser"><LeftPanel /></ErrorBoundary>
                  </div>
                  {productOpen ? <div className={styles.keep}><ErrorBoundary name="Product library"><ProductLeftPanel /></ErrorBoundary></div> : null}
                </div>
                <Resizer side="left" />
              </motion.aside>
            ) : <PanelRail key="browser-rail" side="left" transition={panelTransition} />}
          </AnimatePresence>
          <section className={styles.center} aria-label={productOpen ? 'Docs' : undefined}>
            <div className={styles.keep} data-idle={productOpen || undefined} inert={productOpen ? true : undefined} aria-hidden={productOpen || undefined}>
              <Fragment key="cad-center">
                <ErrorBoundary name="Viewport"><Viewport /></ErrorBoundary><ErrorBoundary name="Timeline"><Timeline /></ErrorBoundary><ErrorBoundary name="Animation"><AnimationStrip /></ErrorBoundary><ErrorBoundary name="Scene animation"><SceneAnimationStrip /></ErrorBoundary><ErrorBoundary name="Drawing"><DrawingTab /></ErrorBoundary><ErrorBoundary name="Docs"><DocsView /></ErrorBoundary>
              </Fragment>
            </div>
            {productOpen ? <ProductDocs /> : null}
            {/* A stored page doc (Docs) fills the center only; the left nav keeps its place, state and navigation. */}
            <ErrorBoundary name="Docs viewer"><PageDocViewer /></ErrorBoundary>
          </section>
          <AnimatePresence initial={false}>
            {!productOpen && docsOpen ? null : dockOpen ? (
              <motion.aside
                key="dock"
                className={`${styles.sidePanel} ${styles.dockPanel}`}
                style={{ width: dockWidth }}
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: dockWidth, opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={panelTransition}
              >
                <Resizer side="right" />
                <div className={styles.sideInner} style={{ width: dockWidth }}><ErrorBoundary name="Inspector"><Dock /></ErrorBoundary></div>
              </motion.aside>
            ) : <PanelRail key="dock-rail" side="right" transition={panelTransition} />}
          </AnimatePresence>
        </main>
        <StatusBar />
        <Toasts />
        <Dialogs />
      </div>
    </TooltipProvider>
  );
}
