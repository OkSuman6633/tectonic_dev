import { createContext, memo, useContext, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useReducedMotion } from 'framer-motion';
import {
  AdditiveBlending,
  Color,
  DoubleSide,
  FrontSide,
  type Group,
  type Mesh,
  type MeshBasicMaterial,
  type MeshStandardMaterial,
  type Side,
  type Texture,
} from 'three';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import type { CampusActivityRefs } from './ExternalCampus';
import {
  ACTIVE_YELLOW,
  ACTIVE_YELLOW_BRIGHT,
  ACTIVE_YELLOW_CORE,
  isModuleActivelyWorking,
} from './officeActivity';
import type { Vec3 } from './officeLayout';

export const CampusActivityContext = createContext<React.RefObject<CampusActivityRefs> | null>(null);

export function useCampusActivity(): React.RefObject<CampusActivityRefs> | null {
  return useContext(CampusActivityContext);
}

/**
 * Checks whether any of `moduleIds` is currently active (busy, booting, recent call, or active runner mission).
 */
export function areAnyModulesActive(
  moduleIds: ReadonlyArray<string>,
  activityRef: React.RefObject<CampusActivityRefs> | null,
): boolean {
  const s = useTelemetryStore.getState();
  const extra = activityRef?.current?.activeModules;
  const now = Date.now();
  const snapshot = {
    agents: s.agents,
    agentOrder: s.agentOrder,
    modules: s.modules,
    moduleOrder: s.moduleOrder,
    toolCalls: s.toolCalls,
    moduleCalls: s.moduleCalls,
    packets: s.packets,
  };
  for (const id of moduleIds) {
    if (isModuleActivelyWorking(id, snapshot, undefined, now, extra)) return true;
  }
  return false;
}

/**
 * Reusable 3D computer/console screen surface that stays calm when idle and visibly lights up
 * in radiant golden-yellow (yellow emissive boost, luminous yellow wash, and yellow rim bezel)
 * whenever any of its owning `moduleIds` is actively working.
 */
export const ReactiveScreen = memo(function ReactiveScreen({
  moduleIds,
  size,
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  texture,
  idleEmissiveIntensity = 0.52,
  idleColor = '#E2E8F0',
  fallbackColor = '#07142C',
  fallbackEmissive = '#00E5FF',
  transparent = false,
  opacity = 1,
  side = FrontSide,
  rimThickness = 0.022,
}: {
  moduleIds: string[];
  size: [number, number];
  position?: Vec3;
  rotation?: [number, number, number];
  texture: Texture | null;
  idleEmissiveIntensity?: number;
  idleColor?: string;
  fallbackColor?: string;
  fallbackEmissive?: string;
  transparent?: boolean;
  opacity?: number;
  side?: Side;
  rimThickness?: number;
}) {
  const reducedMotion = useReducedMotion();
  const activityRef = useCampusActivity();
  const screenMatRef = useRef<MeshStandardMaterial>(null);
  const washMeshRef = useRef<Mesh>(null);
  const washMatRef = useRef<MeshBasicMaterial>(null);
  const rimMatsRef = useRef<(MeshBasicMaterial | null)[]>([]);
  const rimGroupRef = useRef<Group>(null);
  const blendRef = useRef(0);

  const idleCol = useMemo(() => new Color(texture ? idleColor : fallbackColor), [texture, idleColor, fallbackColor]);
  const idleEmis = useMemo(() => new Color(texture ? '#FFFFFF' : fallbackEmissive), [texture, fallbackEmissive]);
  const activeCol = useMemo(() => new Color(ACTIVE_YELLOW_CORE), []);
  const activeEmis = useMemo(() => new Color(ACTIVE_YELLOW_BRIGHT), []);

  const [w, h] = size;

  useFrame(({ clock }, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const active = areAnyModulesActive(moduleIds, activityRef);
    const rate = 1 - Math.exp(-8.5 * dt);
    blendRef.current += ((active ? 1 : 0) - blendRef.current) * rate;
    const b = blendRef.current;
    const pulse = reducedMotion ? 1 : 0.88 + 0.16 * Math.sin(clock.elapsedTime * 5.6);

    if (screenMatRef.current) {
      screenMatRef.current.color.lerpColors(idleCol, activeCol, b * 0.85);
      screenMatRef.current.emissive.lerpColors(idleEmis, activeEmis, b);
      screenMatRef.current.emissiveIntensity = idleEmissiveIntensity + b * (2.15 * pulse - idleEmissiveIntensity);
    }

    if (washMeshRef.current && washMatRef.current) {
      washMeshRef.current.visible = b > 0.02;
      washMatRef.current.opacity = b * 0.28 * pulse;
    }

    if (rimGroupRef.current) {
      rimGroupRef.current.visible = b > 0.02;
    }
    for (const mat of rimMatsRef.current) {
      if (mat) mat.opacity = b * (0.85 + 0.12 * pulse);
    }
  });

  return (
    <group position={position} rotation={rotation}>
      <mesh>
        <planeGeometry args={[w, h]} />
        {texture ? (
          <meshStandardMaterial
            ref={screenMatRef}
            map={texture}
            color={idleColor}
            emissive="#FFFFFF"
            emissiveMap={texture}
            emissiveIntensity={idleEmissiveIntensity}
            roughness={0.18}
            metalness={0.12}
            transparent={transparent}
            opacity={opacity}
            side={side}
          />
        ) : (
          <meshStandardMaterial
            ref={screenMatRef}
            color={fallbackColor}
            emissive={fallbackEmissive}
            emissiveIntensity={idleEmissiveIntensity}
            roughness={0.2}
            transparent={transparent}
            opacity={opacity}
            side={side}
          />
        )}
      </mesh>

      {/* Luminous golden-yellow surface glow wash when active */}
      <mesh ref={washMeshRef} position={[0, 0, 0.005]} visible={false} raycast={() => null}>
        <planeGeometry args={[w, h]} />
        <meshBasicMaterial
          ref={washMatRef}
          color={ACTIVE_YELLOW}
          transparent
          opacity={0}
          blending={AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
          side={side}
        />
      </mesh>

      {/* Crisp glowing yellow bezel frame when active */}
      <group ref={rimGroupRef} visible={false} position={[0, 0, 0.007]} raycast={() => null}>
        {[
          { pos: [0, h / 2, 0] as Vec3, args: [w + rimThickness, rimThickness] as [number, number] },
          { pos: [0, -h / 2, 0] as Vec3, args: [w + rimThickness, rimThickness] as [number, number] },
          { pos: [-w / 2, 0, 0] as Vec3, args: [rimThickness, h + rimThickness] as [number, number] },
          { pos: [w / 2, 0, 0] as Vec3, args: [rimThickness, h + rimThickness] as [number, number] },
        ].map((edge, idx) => (
          <mesh key={idx} position={edge.pos}>
            <planeGeometry args={edge.args} />
            <meshBasicMaterial
              ref={(el) => {
                rimMatsRef.current[idx] = el;
              }}
              color={ACTIVE_YELLOW_BRIGHT}
              transparent
              opacity={0}
              toneMapped={false}
              depthWrite={false}
              side={DoubleSide}
            />
          </mesh>
        ))}
      </group>
    </group>
  );
});
