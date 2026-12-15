/**
 * Download PDF for the Docs viewer (stored pages and documentation pages). Approved Dec 14 2026 as the one exception to
 * exports being off, for everyone who can view the doc, Reviewers included.
 *
 * Client-side only: the doc frame prints itself with the browser's print dialog ("Save as PDF"). No server route is
 * added and nothing is sent off the server; the PDF is made from the page exactly as the viewer received it, so
 * confidential costs stay "—" for anyone without the per-document cost grant.
 *
 * Every doc frame is sandboxed without same-origin, so the app can't reach into it: it asks the print helper the Worker
 * adds to every stored page and every design docs page ({ source: 'cadsi-print' }) by postMessage.
 */
import { appTheme, postPageTheme, type PageTheme } from '@/state/pageTheme';

export const DOC_PRINT_SOURCE = 'cadsi-print';

/** Print the doc shown in `frame` (the browser's dialog offers Save as PDF). `title` is the fallback footer title. */
export function downloadDocPdf(frame: HTMLIFrameElement | null | undefined, title: string): void {
  const win = frame?.contentWindow;
  if (!frame || !win) return;
  const before: PageTheme = appTheme();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    window.removeEventListener('message', onDone);
    window.clearTimeout(guard);
    // The page follows the app theme again.
    if (before !== 'light') postPageTheme(frame, before);
  };
  const onDone = (event: MessageEvent) => {
    const data = event.data as { source?: unknown; done?: unknown } | null;
    if (data && data.source === DOC_PRINT_SOURCE && data.done === true && event.source === win) finish();
  };
  window.addEventListener('message', onDone);
  // If the page never reports back (an old cached page, say), still return to the app theme.
  const guard = window.setTimeout(finish, 10 * 60 * 1000);
  const ask = () => { try { win.postMessage({ source: DOC_PRINT_SOURCE, title }, '*'); } catch { finish(); } };
  if (before !== 'light') {
    // Print always uses a light background: switch the page to light first, so dark-theme colours don't end up as pale
    // text on white.
    postPageTheme(frame, 'light');
    window.setTimeout(ask, 300);
  } else ask();
}

// The Product view shows its docs in the center with the Product toolbar above, so the toolbar's button finds that frame.
let productDocs: { current: HTMLIFrameElement | null } | null = null;
export function registerProductDocsFrame(ref: { current: HTMLIFrameElement | null }): () => void {
  productDocs = ref;
  return () => { if (productDocs === ref) productDocs = null; };
}
export const productDocsFrame = (): HTMLIFrameElement | null => productDocs?.current ?? null;
