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

const SRGB = THREE.SRGBColorSpace;
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _point = new THREE.Vector3();

/**
 * Section-cap fill and hatch follow the part's own display colour: the same hue, slightly darkened
 * so the cut reads as an interior. Lightness only — no red/green shift. The outline is a high-contrast
 * neutral (dark when the fill is light enough, otherwise a light grey), so two parts that share a
 * colour, or that a red/green-blind viewer cannot tell apart by hue, still show a clear boundary.
 */
export function sectionCapColors(display: string | THREE.Color, theme: 'dark' | 'light'): { fill: THREE.Color; hatch: THREE.Color; outline: THREE.Color } {
  const source = display instanceof THREE.Color ? display : new THREE.Color(display);
  const hsl = { h: 0, s: 0, l: 0 };
  source.getHSL(hsl, SRGB);
  const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
  const fillL = theme === 'dark' ? clamp(hsl.l * 0.8, 0.18, 0.62) : clamp(hsl.l * 0.86, 0.28, 0.76);
  const hatchL = theme === 'dark' ? clamp(hsl.l * 0.36, 0.07, 0.3) : clamp(hsl.l * 0.42, 0.12, 0.4);
  // Prefer a dark neutral outline. In a dark theme a very dark fill would hide that line, so flip to a light grey.
  const darkOutline = theme === 'dark' ? 0.06 : 0.08;
  const outlineL = theme === 'light' || fillL - darkOutline >= 0.2 ? darkOutline : 0.88;
  const at = (l: number, s = hsl.s) => new THREE.Color().setHSL(hsl.h, s, l, SRGB);
  return { fill: at(fillL), hatch: at(hatchL), outline: at(outlineL, 0) };
}

/**
 * One closed solid per cap: a design instance (every body of that placement), or a part body.
 * Face-look slices of the same body share `bodyIds` so they stay one volume for the stencil.
 */
export function sectionCapGroupId(face: { node: string; meshIndex: number; faceIndex: number }, instanceId?: string | null, bodyIds?: readonly string[] | null, merged = false): string {
  if (instanceId) return `instance:${instanceId}`;
  if (bodyIds?.length) return `body:${face.node}:${face.meshIndex}:${[...bodyIds].join(',')}`;
  if (merged) return `body:${face.node}:${face.meshIndex}:${face.faceIndex}`;
  return `body:${face.node}:${face.meshIndex}`;
}

/** Whether the section plane cuts this world-space box (including a face that lies on the plane). */
export function sectionPlaneIntersectsBox(plane: THREE.Plane, box: THREE.Box3): boolean {
  if (box.isEmpty()) return false;
  let positive = false, negative = false;
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const distance = plane.distanceToPoint(_point.set(x, y, z));
        if (distance >= 0) positive = true;
        if (distance <= 0) negative = true;
        if (positive && negative) return true;
      }
    }
  }
  return false;
}

const ON_PLANE = 1e-8;

function pushUnique(points: number[], x: number, y: number, z: number) {
  for (let i = 0; i < points.length; i += 3) {
    if (Math.abs(points[i] - x) < ON_PLANE && Math.abs(points[i + 1] - y) < ON_PLANE && Math.abs(points[i + 2] - z) < ON_PLANE) return;
  }
  points.push(x, y, z);
}

function collectEdge(a: THREE.Vector3, b: THREE.Vector3, sa: number, sb: number, points: number[]) {
  const onA = Math.abs(sa) <= ON_PLANE, onB = Math.abs(sb) <= ON_PLANE;
  if (onA && onB) {
    pushUnique(points, a.x, a.y, a.z);
    pushUnique(points, b.x, b.y, b.z);
    return;
  }
  if (onA) { pushUnique(points, a.x, a.y, a.z); return; }
  if (onB) { pushUnique(points, b.x, b.y, b.z); return; }
  if (sa * sb > 0) return;
  const t = sa / (sa - sb);
  _point.copy(a).lerp(b, t);
  pushUnique(points, _point.x, _point.y, _point.z);
}

/**
 * Line segments (world x,y,z pairs) where `geometry` meets `plane`. Used as the cap outline so two
 * parts that share a colour still show a boundary, including at a clash.
 */
export function sectionPlaneIntersections(geometry: THREE.BufferGeometry, matrixWorld: THREE.Matrix4, plane: THREE.Plane, out: number[] = []): number[] {
  const position = geometry.getAttribute('position');
  if (!position) return out;
  const index = geometry.getIndex();
  const triangleCount = index ? index.count / 3 : position.count / 3;
  const hits: number[] = [];
  for (let i = 0; i < triangleCount; i++) {
    const ia = index ? index.getX(i * 3) : i * 3;
    const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
    const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;
    _a.fromBufferAttribute(position, ia).applyMatrix4(matrixWorld);
    _b.fromBufferAttribute(position, ib).applyMatrix4(matrixWorld);
    _c.fromBufferAttribute(position, ic).applyMatrix4(matrixWorld);
    const sa = plane.distanceToPoint(_a), sb = plane.distanceToPoint(_b), sc = plane.distanceToPoint(_c);
    if ((sa > ON_PLANE && sb > ON_PLANE && sc > ON_PLANE) || (sa < -ON_PLANE && sb < -ON_PLANE && sc < -ON_PLANE)) continue;
    hits.length = 0;
    collectEdge(_a, _b, sa, sb, hits);
    collectEdge(_b, _c, sb, sc, hits);
    collectEdge(_c, _a, sc, sa, hits);
    if (hits.length >= 6) {
      out.push(hits[0], hits[1], hits[2], hits[3], hits[4], hits[5]);
      for (let p = 6; p + 2 < hits.length; p += 3) out.push(hits[0], hits[1], hits[2], hits[p], hits[p + 1], hits[p + 2]);
    }
  }
  return out;
}
