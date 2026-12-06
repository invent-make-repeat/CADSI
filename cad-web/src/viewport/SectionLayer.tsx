import { useEffect, useMemo, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { get, set, useApp, viewportTheme } from '@/state/store';
import { viewer } from './viewer';
import { perFrame } from './dragStep';
import { ARROW_GRAB_PIXELS, distanceToSegment2d, rayAxisParameter, sectionArrowTip, sectionCapColors, sectionCapGroupId, sectionKeepsPositive, sectionPlane, sectionPlaneIntersectsBox, sectionPlaneIntersections } from './sectionCut';
import type { FaceInfo } from './model';

export { sectionPlane } from './sectionCut';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

const capVertex = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;
const capFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uHatch;
  uniform float uSpacing;
  uniform vec3 uU;
  uniform vec3 uV;
  varying vec3 vWorld;
  void main() {
    float s = dot(vWorld, uU) + dot(vWorld, uV);
    float coord = s / uSpacing;
    float line = abs(fract(coord) - 0.5) / fwidth(coord);
    float hatch = 1.0 - min(line / 0.75, 1.0);
    gl_FragColor = vec4(mix(uColor, uHatch, hatch * 0.7), 1.0);
    #include <colorspace_fragment>
  }
`;

/** Section view: clips the model and fills each solid's interior with a hatched cap in that part's
 *  own display or material colour, using the stencil buffer (one pass per instance or body, so
 *  overlaps read as different fills). A thin high-contrast neutral outline marks the cut, including
 *  when two parts share a colour or when hue alone would not distinguish them. The plane or its
 *  arrow can be dragged along the axis (the same offset the Section analysis slider sets); the clip
 *  updates live without rebuilding the writers. A saved section view (`section.saved`) is fixed:
 *  just the cut and its caps, no plane to drag. */
export default function SectionLayer() {
  const section = useApp((state) => state.section);
  const version = useApp((state) => state.modelVersion);
  const theme = useApp(viewportTheme);
  const gl = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  const [hot, setHot] = useState(false);
  const [dragging, setDragging] = useState(false);

  const box = useMemo(() => viewer.model?.bounds(false) ?? new THREE.Box3(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const cut = useMemo(() => (box.isEmpty() ? null : sectionPlane(section, box)), [section, box]);
  const plane = viewer.sectionPlane;

  // Keep the shared plane in sync; materials hold a reference, so this is all a drag needs.
  if (cut) plane.copy(cut.plane);
  useEffect(() => { invalidate(); }, [cut, invalidate]);

  useEffect(() => {
    const model = viewer.model;
    if (!model || !section.enabled) return;
    model.setClipping([plane]);
    invalidate();
    return () => { model.setClipping([]); invalidate(); };
  }, [section.enabled, version, plane, invalidate]);

  const groups = useMemo(() => {
    const model = viewer.model;
    if (!model || !section.enabled) return [];
    const colorOf = (mesh: THREE.Mesh) => {
      const material = mesh.material as THREE.MeshStandardMaterial | undefined;
      return material?.color ? `#${material.color.getHexString(THREE.SRGBColorSpace)}` : '#c3cbd1';
    };
    const collected = new Map<string, { id: string; color: string; meshes: THREE.Mesh[] }>();
    for (const mesh of model.faces) {
      if (mesh.userData.lazyFace || mesh.userData.hiddenFace) continue;
      const face = mesh.userData.face as FaceInfo | undefined;
      if (!face) continue;
      const id = sectionCapGroupId(face, model.instanceNode(face.node), model.topologyFor(face.meshIndex)?.faces?.[face.faceIndex]?.bodies, model.isMerged(mesh));
      const entry = collected.get(id);
      if (entry) entry.meshes.push(mesh);
      else collected.set(id, { id, color: colorOf(mesh), meshes: [mesh] });
    }
    return [...collected.values()];
  }, [section.enabled, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const capMaterials = useMemo(() => groups.map(() => new THREE.ShaderMaterial({
    vertexShader: capVertex,
    fragmentShader: capFragment,
    uniforms: { uColor: { value: new THREE.Color() }, uHatch: { value: new THREE.Color() }, uSpacing: { value: 2 }, uU: { value: new THREE.Vector3() }, uV: { value: new THREE.Vector3() } },
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
    side: THREE.DoubleSide,
  })), [groups]);
  useEffect(() => () => { capMaterials.forEach((material) => material.dispose()); }, [capMaterials]);

  const stencil = useMemo(() => {
    const base = { depthWrite: false, depthTest: false, colorWrite: false, stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc };
    return {
      back: new THREE.MeshBasicMaterial({ ...base, side: THREE.BackSide, stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp }),
      front: new THREE.MeshBasicMaterial({ ...base, side: THREE.FrontSide, stencilFail: THREE.DecrementWrapStencilOp, stencilZFail: THREE.DecrementWrapStencilOp, stencilZPass: THREE.DecrementWrapStencilOp }),
    };
  }, []);

  // Stencil writers mirror every face mesh, one render-order pair per solid; built once per model, not per drag step.
  // Each cap (renderOrder + 1) draws that solid's colour and replaces stencil with 0, so the next solid starts clean.
  useEffect(() => {
    const model = viewer.model;
    if (!model || !section.enabled) return;
    stencil.back.clippingPlanes = stencil.front.clippingPlanes = [plane];
    const added: THREE.Mesh[] = [];
    groups.forEach((group, i) => {
      const order = 20 + i * 2;
      for (const face of group.meshes) {
        for (const material of [stencil.back, stencil.front]) {
          const writer = new THREE.Mesh(face.geometry, material);
          writer.renderOrder = order;
          writer.raycast = () => {};
          writer.onBeforeRender = () => { writer.layers.mask = face.layers.mask; };
          face.add(writer);
          added.push(writer);
        }
      }
    });
    invalidate();
    return () => { added.forEach((mesh) => mesh.removeFromParent()); invalidate(); };
  }, [section.enabled, version, stencil, plane, invalidate, groups]);

  useEffect(() => {
    const spacing = Math.max(box.getSize(new THREE.Vector3()).length() / 26, 0.05);
    capMaterials.forEach((material, i) => {
      const colors = sectionCapColors(groups[i]?.color ?? '#c3cbd1', theme);
      material.uniforms.uColor.value.copy(colors.fill);
      material.uniforms.uHatch.value.copy(colors.hatch);
      material.uniforms.uSpacing.value = spacing;
    });
  }, [theme, box, capMaterials, groups]);

  const frame = useMemo(() => {
    if (!cut || box.isEmpty()) return null;
    const axis = AXES[section.axis];
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    center.addScaledVector(axis, cut.position - center.dot(axis));
    const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
    const u = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);
    const v = axis.clone().cross(u);
    const margin = size.length() * 0.08;
    const w = Math.abs(size.dot(u)) + margin * 2, h = Math.abs(size.dot(v)) + margin * 2;
    return { axis, center, quaternion, u, v, w, h, span: Math.max(w, h) * 2, min: box.min.dot(axis), max: box.max.dot(axis), handle: size.length() * 0.09 };
  }, [cut, box, section.axis]);

  // Drag the plane along its axis. Capture-phase listeners run before camera-controls,
  // so a press on the plane never orbits; a press without movement still selects.
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const fixed = !!section.saved;
  useEffect(() => {
    const canvas = gl.domElement;
    const container = canvas.parentElement;
    if (!container || !section.enabled || fixed) return;
    const raycaster = new THREE.Raycaster();
    const rayAt = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      raycaster.setFromCamera(new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1), viewer.camera!);
      return raycaster.ray;
    };
    const onPlane = (event: PointerEvent) => {
      const f = frameRef.current;
      if (!f || !viewer.camera) return false;
      const hit = rayAt(event).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(f.axis, f.center), new THREE.Vector3());
      if (!hit) return false;
      const local = hit.sub(f.center);
      return Math.abs(local.dot(f.u)) <= f.w / 2 && Math.abs(local.dot(f.v)) <= f.h / 2;
    };
    // The arrow is a grab target too: a press within a few pixels of its line drags the cut like a press on the plane,
    // which matters when the plane is nearly edge-on and the arrow is the part you can see.
    const onArrow = (event: PointerEvent) => {
      const f = frameRef.current;
      const camera = viewer.camera;
      if (!f || !camera) return false;
      const rect = canvas.getBoundingClientRect();
      const screen = (point: THREE.Vector3): [number, number] | null => {
        const projected = point.clone().project(camera);
        return projected.z > 1 ? null : [(projected.x + 1) / 2 * rect.width, (1 - projected.y) / 2 * rect.height];
      };
      const from = screen(f.center), to = screen(sectionArrowTip(f.center, f.axis, get().section.axis, get().section.flip, f.handle));
      if (!from || !to) return false;
      return distanceToSegment2d([event.clientX - rect.left, event.clientY - rect.top], from, to) <= ARROW_GRAB_PIXELS;
    };
    const onHandle = (event: PointerEvent) => onArrow(event) || onPlane(event);
    // Parameter along the section axis closest to the pointer ray, measured from a fixed origin.
    const axisParameter = (event: PointerEvent, origin: THREE.Vector3, axis: THREE.Vector3) => rayAxisParameter(rayAt(event), origin, axis);
    let drag: { id: number; x: number; y: number; origin: THREE.Vector3; axis: THREE.Vector3; t0: number | null; start: number; moved: boolean; button: number } | null = null;
    const frames = perFrame((offset: number) => { const current = get().section; if (current.offset !== offset) set({ section: { ...current, offset } }); });

    const onDown = (event: PointerEvent) => {
      const f = frameRef.current;
      if (event.button !== 0 || !f || !onHandle(event)) return;
      event.stopPropagation();
      event.preventDefault();
      const state = get();
      const origin = f.center.clone(), axis = f.axis.clone();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, origin, axis, t0: axisParameter(event, origin, axis), start: THREE.MathUtils.lerp(f.min, f.max, state.section.offset), moved: false, button: event.button };
      window.addEventListener('pointermove', onDrag);
      window.addEventListener('pointerup', onUp);
    };
    const onDrag = (event: PointerEvent) => {
      const f = frameRef.current;
      if (!drag || event.pointerId !== drag.id || !f) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
      if (!drag.moved) { drag.moved = true; setDragging(true); }
      let position: number;
      const t = axisParameter(event, drag.origin, drag.axis);
      if (t !== null && drag.t0 !== null) position = drag.start + (t - drag.t0);
      else {
        // Looking straight down the axis: fall back to vertical mouse travel.
        const camera = viewer.camera!;
        const perPixel = camera instanceof THREE.OrthographicCamera ? 1 / camera.zoom : (f.max - f.min) / 300;
        position = drag.start + (drag.y - event.clientY) * perPixel;
      }
      const offset = THREE.MathUtils.clamp((position - f.min) / Math.max(f.max - f.min, 1e-9), 0, 1);
      frames.push(offset);
    };
    const onUp = (event: PointerEvent) => {
      frames.flush();
      window.removeEventListener('pointermove', onDrag);
      window.removeEventListener('pointerup', onUp);
      const finished = drag;
      drag = null;
      setDragging(false);
      if (finished && !finished.moved) viewer.clickAt(event, finished.button);
    };
    const onHover = (event: PointerEvent) => {
      if (drag || event.buttons) return;
      const over = onHandle(event);
      viewer.sectionHot = over;
      setHot((current) => (current === over ? current : over));
      canvas.style.cursor = over ? 'grab' : canvas.style.cursor === 'grab' ? '' : canvas.style.cursor;
    };
    container.addEventListener('pointerdown', onDown, { capture: true });
    container.addEventListener('pointermove', onHover);
    return () => {
      container.removeEventListener('pointerdown', onDown, { capture: true });
      container.removeEventListener('pointermove', onHover);
      window.removeEventListener('pointermove', onDrag);
      window.removeEventListener('pointerup', onUp);
      if (canvas.style.cursor === 'grab') canvas.style.cursor = '';
      viewer.sectionHot = false;
    };
  }, [gl, section.enabled, fixed]);

  useEffect(() => {
    const canvas = gl.domElement;
    if (dragging) canvas.style.cursor = 'grabbing';
    else if (canvas.style.cursor === 'grabbing') canvas.style.cursor = hot ? 'grab' : '';
  }, [dragging, hot, gl]);

  const capGeometry = useMemo(() => new THREE.PlaneGeometry(frame?.span ?? 1, frame?.span ?? 1), [frame?.span]);
  useEffect(() => () => capGeometry.dispose(), [capGeometry]);

  const capOutlines = useMemo(() => {
    if (!cut || !section.enabled) return [];
    const worldBox = new THREE.Box3();
    const lift = cut.plane.normal.clone().multiplyScalar(Math.max(box.getSize(new THREE.Vector3()).length() * 1e-5, 1e-4));
    return groups.map((group) => {
      const points: number[] = [];
      for (const mesh of group.meshes) {
        if (mesh.userData.hiddenFace) continue;
        mesh.updateMatrixWorld();
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const local = mesh.geometry.boundingBox;
        if (local && !local.isEmpty() && !sectionPlaneIntersectsBox(cut.plane, worldBox.copy(local).applyMatrix4(mesh.matrixWorld))) continue;
        sectionPlaneIntersections(mesh.geometry, mesh.matrixWorld, cut.plane, points);
      }
      for (let i = 0; i < points.length; i += 3) {
        points[i] += lift.x;
        points[i + 1] += lift.y;
        points[i + 2] += lift.z;
      }
      const geometry = new THREE.BufferGeometry();
      if (points.length >= 6) geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      return { id: group.id, color: `#${sectionCapColors(group.color, theme).outline.getHexString(THREE.SRGBColorSpace)}`, geometry, count: points.length };
    });
  }, [groups, cut, theme, box, section.enabled]);
  useEffect(() => () => { capOutlines.forEach((line) => line.geometry.dispose()); }, [capOutlines]);

  if (!section.enabled || !frame) return null;
  for (const material of capMaterials) {
    material.uniforms.uU.value.copy(frame.u);
    material.uniforms.uV.value.copy(frame.v);
  }
  const { w, h } = frame;
  const outline: [number, number, number][] = [[-w / 2, -h / 2, 0], [w / 2, -h / 2, 0], [w / 2, h / 2, 0], [-w / 2, h / 2, 0], [-w / 2, -h / 2, 0]];
  const accent = theme === 'dark' ? '#8fdcc0' : '#1f9a73';
  const active = hot || dragging;
  // The handle points into the removed half, the side the viewer is looking from.
  const toward = sectionKeepsPositive(section.axis, section.flip) ? -1 : 1;
  const overlay = 20 + Math.max(groups.length, 1) * 2;
  const caps = capMaterials.map((material, i) => (
    <mesh key={groups[i].id} geometry={capGeometry} material={material} renderOrder={20 + i * 2 + 1} onUpdate={(mesh) => { mesh.raycast = () => {}; }} />
  ));
  const lines = capOutlines.map((line) => (line.count < 6 ? null : (
    <lineSegments key={line.id} geometry={line.geometry} renderOrder={overlay} frustumCulled={false} onUpdate={(mesh) => { mesh.raycast = () => {}; }}>
      <lineBasicMaterial color={line.color} depthWrite={false} />
    </lineSegments>
  )));
  if (fixed) return <><group position={frame.center} quaternion={frame.quaternion}>{caps}</group>{lines}</>;
  return (
    <>
      <group position={frame.center} quaternion={frame.quaternion}>
        {caps}
        <mesh renderOrder={overlay + 1}>
          <planeGeometry args={[w, h]} />
          <meshBasicMaterial color={accent} transparent opacity={active ? 0.13 : 0.05} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
        <Line points={outline} color={accent} lineWidth={active ? 2.4 : 1.4} transparent opacity={active ? 1 : 0.8} />
        <group rotation={[toward > 0 ? Math.PI / 2 : -Math.PI / 2, 0, 0]}>
          <mesh position={[0, frame.handle * 0.45, 0]} renderOrder={overlay + 2}>
            <cylinderGeometry args={[frame.handle * 0.035, frame.handle * 0.035, frame.handle * 0.9, 12]} />
            <meshBasicMaterial color={accent} depthTest={false} transparent opacity={active ? 1 : 0.85} />
          </mesh>
          <mesh position={[0, frame.handle * 1.05, 0]} renderOrder={overlay + 2}>
            <coneGeometry args={[frame.handle * 0.11, frame.handle * 0.3, 20]} />
            <meshBasicMaterial color={accent} depthTest={false} transparent opacity={active ? 1 : 0.85} />
          </mesh>
        </group>
      </group>
      {lines}
    </>
  );
}
