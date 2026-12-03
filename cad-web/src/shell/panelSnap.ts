/**
 * Snap close for a side panel's resize handle (shell/Resizer.tsx).
 * Dragging below the minimum width closes the panel (the same as Hide panel) and keeps the last open width,
 * so it comes back usable. Widths at or above the minimum stay in [min, max]. Double-click still restores the default.
 */
export function snapSidePanel(width: number, min: number, max: number, restore: number): { width: number; open: boolean } {
  if (width < min) return { width: Math.round(Math.min(max, Math.max(min, restore))), open: false };
  return { width: Math.round(Math.min(max, Math.max(min, width))), open: true };
}

/** While dragging, the panel may shrink below min so you can see it heading for a snap close; it never grows past max. */
export function dragPanelWidth(width: number, max: number): number {
  return Math.round(Math.min(max, Math.max(0, width)));
}
