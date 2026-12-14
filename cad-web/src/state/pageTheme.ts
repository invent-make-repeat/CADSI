/**
 * Stored page docs are shown in a sandboxed frame (scripts only, no same-origin), so they can't read the app's theme.
 * The app passes its current light/dark theme in the frame address (?cadsi_theme=), and when the theme changes, or the
 * page says it is ready, it posts { source: 'cadsi-theme', theme } to the frame. The Worker injects the small script
 * that applies it (and keeps text readable in either theme). The sandbox is unchanged.
 */
import { useEffect, type RefObject } from 'react';
import { useApp } from './store';

export type PageTheme = 'light' | 'dark';

export const appTheme = (): PageTheme => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

/** The frame address with the app's current theme added. */
export function withPageTheme(src: string | null | undefined): string | null {
  if (!src) return null;
  if (!src.includes('/studio/page-view/')) return src;
  const hash = src.indexOf('#');
  const base = hash >= 0 ? src.slice(0, hash) : src;
  const rest = hash >= 0 ? src.slice(hash) : '';
  const clean = base.replace(/([?&])cadsi_theme=(?:light|dark)(&|$)/, (_m, a: string, b: string) => (b ? a : '')).replace(/[?&]$/, '');
  return `${clean}${clean.includes('?') ? '&' : '?'}cadsi_theme=${appTheme()}${rest}`;
}

export function postPageTheme(frame: HTMLIFrameElement | null | undefined, theme: PageTheme = appTheme()) {
  try { frame?.contentWindow?.postMessage({ source: 'cadsi-theme', theme }, '*'); } catch { /* The frame may be gone. */ }
}

/** Keeps a stored-page frame on the app's theme, live. */
export function usePageTheme(frame: RefObject<HTMLIFrameElement | null>) {
  const theme = useApp((state) => state.theme);
  useEffect(() => { postPageTheme(frame.current, theme); }, [frame, theme]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { source?: unknown; ready?: unknown } | null;
      const node = frame.current;
      if (!node || !data || data.source !== 'cadsi-theme' || data.ready !== true || event.source !== node.contentWindow) return;
      postPageTheme(node);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frame]);
}
