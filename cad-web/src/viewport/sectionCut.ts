import * as THREE from 'three';
import type { Axis, SectionState } from '@/state/store';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const AXIS_INDEX = { x: 0, y: 1, z: 2 } as const;

/**
 * Whether a section cut keeps the positive-axis half.
 * X and Z: flip=false keeps the negative-axis side.
 * Y: Flip's meaning is swapped, so flip=false keeps the positive-axis side (the back / +Y). From Front or
 * isometric (camera on -Y) that removes the half toward the camera so the cap faces the viewer.
 */
export function sectionKeepsPositive(axis: Axis, flip: boolean): boolean {
  return axis === 'y' ? !flip : flip;
}

/**
 * The plane that clips a section cut. Clipping keeps the side where the signed distance is positive.
 */
export function sectionPlane(section: SectionState, box: THREE.Box3): { plane: THREE.Plane; position: number } {
  const axis = AXES[section.axis];
  const min = box.min.dot(axis), max = box.max.dot(axis);
  // Stay a hair inside the extremes so the cap never z-fights with an end face. A saved section is at its own
  // millimetres, so it stays put when the geometry changes; one outside the model still cuts where it was saved.
  const inset = (max - min) * 0.0005;
  const position = section.at != null
    ? (section.at >= min && section.at <= max ? THREE.MathUtils.clamp(section.at, min + inset, max - inset) : section.at)
    : THREE.MathUtils.lerp(min, max, THREE.MathUtils.clamp(section.offset, 0.0005, 0.9995));
  const keepPositive = sectionKeepsPositive(section.axis, section.flip);
  const normal = axis.clone().multiplyScalar(keepPositive ? 1 : -1);
  return { plane: new THREE.Plane(normal, keepPositive ? -position : position), position };
}

/** Near-ties (for example isometric) prefer Z, then Y. */
export function sectionAxisFromView(direction: THREE.Vector3): Axis {
  const axisIndex = [2, 1, 0].reduce((best, index) => (Math.abs(direction.getComponent(index)) > Math.abs(direction.getComponent(best)) + 1e-3 ? index : best));
  return (['x', 'y', 'z'] as const)[axisIndex];
}

/**
 * Default flip when starting a cut on this axis, or when switching the tool to Y.
 * Y starts with Flip unchecked, which keeps the back of the part (the +Y side) so the cap faces a Front or
 * isometric viewer. X and Z still remove the half toward the camera so the cap faces the viewer.
 */
export function defaultSectionFlip(axis: Axis, direction?: THREE.Vector3): boolean {
  if (axis === 'y' || !direction) return false;
  return direction.getComponent(AXIS_INDEX[axis]) < 0;
}

/** The arrow's tip, 1.2 handles from the plane toward the removed half (the side the viewer looks from). */
export function sectionArrowTip(center: THREE.Vector3, axis: THREE.Vector3, axisName: Axis, flip: boolean, handle: number): THREE.Vector3 {
  const toward = sectionKeepsPositive(axisName, flip) ? -1 : 1;
  return center.clone().addScaledVector(axis, toward * handle * 1.2);
}

/** Parameter along the axis line (through origin) closest to the pointer ray, or null when the ray runs along the axis.
 *  The origin must stay fixed during a drag, or each step undoes the last one. */
export function rayAxisParameter(ray: THREE.Ray, origin: THREE.Vector3, axis: THREE.Vector3): number | null {
  const w0 = ray.origin.clone().sub(origin);
  const b = ray.direction.dot(axis);
  const denominator = 1 - b * b;
  if (denominator < 1e-4) return null;
  return (w0.dot(axis) - b * w0.dot(ray.direction)) / denominator;
}

/** Pixels from a point to the segment a-b. */
export function distanceToSegment2d(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** How close (px) a press must be to the arrow's line to grab it. */
export const ARROW_GRAB_PIXELS = 10;
