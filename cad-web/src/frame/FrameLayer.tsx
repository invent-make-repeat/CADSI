import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { viewer } from '@/viewport/viewer';
import { mapColor } from '@/workspaces/simulate/colormap';
import { useFrame } from './state';

/** The frame in the view: members (grey), supports and loads on joints, and the deformed shape coloured by stress. */
export default function FrameLayer() {
  const { open, segments, joints, supports, loads, solved, scale } = useFrame();
  const r = viewer.modelRadius() * 0.012;
  const deformed = useMemo(() => {
    if (!solved) return null;
    const { result, nodes, elements } = solved;
    const max = result.maxStress.value || 1;
    const k = scale ?? 1;
    const at = (i: number): [number, number, number] => { const d = result.displacements[i]; return [nodes[i][0] + d[0] * k, nodes[i][1] + d[1] * k, nodes[i][2] + d[2] * k]; };
    return elements.map((e, i) => ({ points: [at(e.a), at(e.b)], color: '#' + mapColor('cividis', result.members[i].stress / max).getHexString() }));
  }, [solved, scale]);
  if (!open) return null;
  return (
    <group name="frame-study">
      {segments.map((s, i) => <Line key={`m${i}`} points={[s.a, s.b]} color="#8d939b" lineWidth={1.5} dashed={!!deformed} dashSize={r * 2} gapSize={r} depthTest={false} renderOrder={30} />)}
      {deformed?.map((d, i) => <Line key={`d${i}`} points={d.points} color={d.color} lineWidth={4} depthTest={false} renderOrder={31} />)}
      {joints.map((j, i) => {
        const kind = supports[i] ?? 'free';
        const load = loads[i];
        const mag = load ? Math.hypot(...load) : 0;
        return (
          <group key={`j${i}`} position={j}>
            {kind === 'fixed' && <mesh renderOrder={32} raycast={() => {}}><boxGeometry args={[r * 2.4, r * 2.4, r * 2.4]} /><meshBasicMaterial color="#4ea3e8" depthTest={false} /></mesh>}
            {(kind === 'pinned' || kind === 'roller') && <mesh renderOrder={32} raycast={() => {}} rotation={[Math.PI / 2, 0, 0]}><coneGeometry args={[r * 1.4, r * 2.4, kind === 'roller' ? 16 : 4]} /><meshBasicMaterial color="#4ea3e8" depthTest={false} wireframe={kind === 'roller'} /></mesh>}
            {kind === 'free' && <mesh renderOrder={32} raycast={() => {}}><sphereGeometry args={[r * 0.6, 10, 8]} /><meshBasicMaterial color="#c9ced6" depthTest={false} /></mesh>}
            {mag > 0 && <primitive object={new THREE.ArrowHelper(new THREE.Vector3(...load!).normalize(), new THREE.Vector3(...load!).normalize().multiplyScalar(-r * 8), r * 8, 0xf08a24, r * 2.5, r * 1.5)} />}
          </group>
        );
      })}
    </group>
  );
}
