// Dragging a section cut's plane or arrow, as plain number maths (no three.js, no DOM) so a check can run it without a
// browser and compare it with the app's copy (cad-web/src/viewport/sectionCut.ts). Vectors are [x, y, z] in CAD space.
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The arrow's tip, 1.2 handles from the plane toward the removed half (toward: +1 along the axis, -1 against it). */
export function arrowTip(center, axis, toward, handle) {
  return [0, 1, 2].map((k) => center[k] + axis[k] * toward * handle * 1.2);
}

/** Parameter along the axis line (through origin) that is closest to the pointer ray; null when the ray runs along the axis.
 *  The origin must stay fixed during a drag, or each step undoes the last one. */
export function rayAxisParameter(ray, origin, axis) {
  const w0 = sub(ray.origin, origin);
  const b = dot(ray.direction, axis);
  const denominator = 1 - b * b;
  if (denominator < 1e-4) return null;
  return (dot(w0, axis) - b * dot(w0, ray.direction)) / denominator;
}

/** Pixels from a point to the segment a-b. */
export function distanceToSegment2d(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** The cut's new position along its axis, clamped to the model's extent (the slider's range). */
export function draggedPosition(start, t0, t, lo, hi) {
  return Math.min(hi, Math.max(lo, start + (t - t0)));
}

export const ARROW_GRAB_PIXELS = 10;
