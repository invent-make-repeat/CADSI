import { useEffect, useMemo } from 'react';
import { Html, Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { viewer } from '@/viewport/viewer';
import styles from '@/viewport/Viewport.module.css';
import { useInspect } from './state';

/** Colour-blind-safe marks: blue for a gap, a wall or a centre of gravity, orange for overlaps and weak spots. */
const BLUE = '#4ea3e8', ORANGE = '#f08a24';

/** The Inspect tool's marks in the view: the gap or wall as a dimension line, the centre of gravity, sampled overlap. */
export default function InspectLayer() {
  const mode = useInspect((s) => s.mode);
  const marks = useInspect((s) => s.result?.marks ?? null);
  const invalidate = useThree((s) => s.invalidate);
  const r = viewer.modelRadius() * 0.012;
  const clash = useMemo(() => {
    if (!marks?.clash?.points.length) return null;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.55, depthWrite: false }), marks.clash.points.length);
    const m = new THREE.Matrix4(), s = marks.clash.cell * 0.9;
    marks.clash.points.forEach((p, i) => { m.makeScale(s, s, s).setPosition(p[0], p[1], p[2]); mesh.setMatrixAt(i, m); });
    mesh.renderOrder = 32; mesh.raycast = () => {}; mesh.frustumCulled = false;
    return mesh;
  }, [marks]);
  useEffect(() => { invalidate(); return () => { clash?.geometry.dispose(); (clash?.material as THREE.Material | undefined)?.dispose(); }; }, [clash, marks, invalidate]);
  if (!mode || !marks) return null;
  const line = marks.line;
  return (
    <group name="inspect-marks">
      {line && (
        <group>
          <Line points={[line.a, line.b]} color={BLUE} lineWidth={2.5} depthTest={false} renderOrder={33} />
          {[line.a, line.b].map((p, i) => (
            <mesh key={i} position={p} renderOrder={34} raycast={() => {}}><sphereGeometry args={[r, 16, 12]} /><meshBasicMaterial color={BLUE} depthTest={false} /></mesh>
          ))}
          <Html position={new THREE.Vector3(...line.a).lerp(new THREE.Vector3(...line.b), 0.5)} center zIndexRange={[20, 10]} style={{ pointerEvents: 'none' }}>
            <div className={styles.dimension}>{line.label}</div>
          </Html>
        </group>
      )}
      {marks.point && (
        <group position={marks.point}>
          <mesh renderOrder={34} raycast={() => {}}><octahedronGeometry args={[r * 1.8, 0]} /><meshBasicMaterial color={BLUE} depthTest={false} wireframe /></mesh>
          <mesh renderOrder={34} raycast={() => {}}><sphereGeometry args={[r * 0.7, 12, 8]} /><meshBasicMaterial color={BLUE} depthTest={false} /></mesh>
          {mode === 'mass' && <Html center zIndexRange={[20, 10]} style={{ pointerEvents: 'none', transform: 'translateY(-18px)' }}><div className={styles.dimension}>CoG</div></Html>}
        </group>
      )}
      {clash && <primitive object={clash} />}
      {marks.outline?.map((loop, i) => (
        <Line key={`o${i}`} points={[...loop, loop[0]]} color={BLUE} lineWidth={1.5} transparent opacity={0.7} depthTest={false} renderOrder={31} />
      ))}
      {marks.weak?.map((spot, i) => (
        <group key={`w${i}`}>
          {spot.b && <Line points={[spot.a, spot.b]} color={ORANGE} lineWidth={2.5} dashed dashSize={r * 2} gapSize={r} depthTest={false} renderOrder={33} />}
          <mesh position={spot.a} renderOrder={34} raycast={() => {}}><sphereGeometry args={[r * 0.9, 12, 8]} /><meshBasicMaterial color={ORANGE} depthTest={false} /></mesh>
          <Html position={spot.b ? new THREE.Vector3(...spot.a).lerp(new THREE.Vector3(...spot.b), 0.5) : spot.a} center zIndexRange={[20, 10]} style={{ pointerEvents: 'none', transform: 'translateY(-16px)' }}>
            <div className={styles.dimension} data-tone="warning">{spot.label}</div>
          </Html>
        </group>
      ))}
    </group>
  );
}
