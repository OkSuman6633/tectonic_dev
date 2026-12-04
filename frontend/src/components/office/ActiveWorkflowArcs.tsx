import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { useReducedMotion } from 'framer-motion';
import {
  AdditiveBlending,
  DoubleSide,
  QuadraticBezierCurve3,
  TubeGeometry,
  Vector3,
  type Mesh,
  type MeshBasicMaterial,
} from 'three';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import { Halo } from './glow';
import {
  ACTIVE_YELLOW,
  ACTIVE_YELLOW_BRIGHT,
  ACTIVE_YELLOW_CORE,
  resolveActiveAgentModuleLinks,
  type ActiveAgentModuleLink,
} from './officeActivity';
import type { CampusActivityRefs } from './ExternalCampus';
import type { OfficeLayout } from './officeLayout';

const AerialDottedArc = memo(function AerialDottedArc({
  link,
  isDark,
}: {
  link: ActiveAgentModuleLink;
  isDark: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const coreRefs = useRef<(Mesh | null)[]>([]);
  const haloRefs = useRef<(Mesh | null)[]>([]);
  const coreMats = useRef<(MeshBasicMaterial | null)[]>([]);
  const haloMats = useRef<(MeshBasicMaterial | null)[]>([]);
  const startRingRef = useRef<Mesh>(null);
  const endRingRef = useRef<Mesh>(null);

  const { curve, tubeGeo, dotCount } = useMemo(() => {
    const p0 = new Vector3(...link.from);
    const p1 = new Vector3(...link.to);
    const dist = p0.distanceTo(p1);
    const peakY = Math.min(7.8, Math.max(3.6, Math.max(p0.y, p1.y) + 2.45 + dist * 0.13));
    const ctrl = new Vector3((p0.x + p1.x) * 0.5, peakY, (p0.z + p1.z) * 0.5);
    const bezier = new QuadraticBezierCurve3(p0, ctrl, p1);
    const tube = new TubeGeometry(bezier, 40, 0.016, 6, false);
    const count = Math.max(12, Math.min(28, Math.round(dist * 0.95)));
    return { curve: bezier, tubeGeo: tube, dotCount: count };
  }, [link.from, link.to]);

  useEffect(() => () => tubeGeo.dispose(), [tubeGeo]);

  const indices = useMemo(() => Array.from({ length: dotCount }, (_, i) => i), [dotCount]);
  const tmpPos = useMemo(() => new Vector3(), []);

  useFrame(({ clock }) => {
    const t = reducedMotion ? 0 : clock.elapsedTime;
    const speed = 0.26;

    for (let i = 0; i < dotCount; i++) {
      const u = reducedMotion ? (i + 0.5) / dotCount : ((i / dotCount) + t * speed) % 1;
      curve.getPointAt(u, tmpPos);

      const edgeFade = Math.min(1, Math.sin(u * Math.PI) * 2.8);
      const pulse = 0.88 + 0.14 * Math.sin(t * 5.2 - i * 0.65);
      const dotScale = (0.72 + 0.28 * edgeFade) * pulse;

      const core = coreRefs.current[i];
      if (core) {
        core.position.copy(tmpPos);
        core.scale.setScalar(dotScale);
      }
      const halo = haloRefs.current[i];
      if (halo) {
        halo.position.copy(tmpPos);
        halo.scale.setScalar(dotScale * (isDark ? 1.05 : 1.15));
      }
      const cMat = coreMats.current[i];
      if (cMat) {
        cMat.opacity = 0.95 * edgeFade;
      }
      const hMat = haloMats.current[i];
      if (hMat) {
        hMat.opacity = (isDark ? 0.55 : 0.42) * edgeFade;
      }
    }

    const ringPulse = 1 + 0.15 * Math.sin(t * 4.5);
    if (startRingRef.current) startRingRef.current.scale.setScalar(ringPulse);
    if (endRingRef.current) endRingRef.current.scale.setScalar(ringPulse);
  });

  return (
    <group raycast={() => null}>
      {/* Whisper-soft luminous guide filament tracing the smooth arc */}
      <mesh geometry={tubeGeo}>
        <meshBasicMaterial
          color={ACTIVE_YELLOW_BRIGHT}
          transparent
          opacity={isDark ? 0.2 : 0.28}
          blending={AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>

      {/* Animated glowing dotted beads flowing smoothly from agent to module */}
      {indices.map((i) => (
        <group key={i}>
          <mesh
            ref={(el) => {
              coreRefs.current[i] = el;
            }}
          >
            <sphereGeometry args={[0.072, 10, 10]} />
            <meshBasicMaterial
              ref={(el) => {
                coreMats.current[i] = el;
              }}
              color={ACTIVE_YELLOW_CORE}
              transparent
              opacity={0.95}
              toneMapped={false}
              depthWrite={false}
            />
          </mesh>
          <mesh
            ref={(el) => {
              haloRefs.current[i] = el;
            }}
          >
            <sphereGeometry args={[0.155, 10, 10]} />
            <meshBasicMaterial
              ref={(el) => {
                haloMats.current[i] = el;
              }}
              color={ACTIVE_YELLOW}
              transparent
              opacity={0.5}
              blending={AdditiveBlending}
              toneMapped={false}
              depthWrite={false}
            />
          </mesh>
        </group>
      ))}

      {/* Clean endpoint anchor rings + soft glow halos above active agent and module */}
      <mesh ref={startRingRef} position={link.from} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.13, 0.21, 24]} />
        <meshBasicMaterial color={ACTIVE_YELLOW_BRIGHT} transparent opacity={0.85} side={DoubleSide} toneMapped={false} depthWrite={false} />
      </mesh>
      <Halo position={link.from} color={ACTIVE_YELLOW} size={0.95} opacity={isDark ? 0.55 : 0.4} />

      <mesh ref={endRingRef} position={link.to} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.16, 0.26, 24]} />
        <meshBasicMaterial color={ACTIVE_YELLOW_BRIGHT} transparent opacity={0.9} side={DoubleSide} toneMapped={false} depthWrite={false} />
      </mesh>
      <Halo position={link.to} color={ACTIVE_YELLOW} size={1.25} opacity={isDark ? 0.65 : 0.45} />
    </group>
  );
});

/**
 * Renders smooth, animated glowing yellow dotted aerial arcs linking active seated agents
 * directly to the external modules they are currently interacting with.
 */
export const ActiveWorkflowArcs = memo(function ActiveWorkflowArcs({
  layout,
  activityRef,
  isDark,
}: {
  layout: OfficeLayout;
  activityRef: React.RefObject<CampusActivityRefs>;
  isDark: boolean;
}) {
  const [links, setLinks] = useState<ActiveAgentModuleLink[]>([]);
  const lastSignatureRef = useRef('');
  const lastCheckRef = useRef(0);

  useFrame(({ clock }) => {
    // Poll store at ~10Hz inside useFrame; only trigger React state update when links change
    if (clock.elapsedTime - lastCheckRef.current < 0.1) return;
    lastCheckRef.current = clock.elapsedTime;

    const s = useTelemetryStore.getState();
    const runnerLinks = activityRef.current?.activeLinks ?? [];
    const next = resolveActiveAgentModuleLinks(
      {
        agents: s.agents,
        agentOrder: s.agentOrder,
        modules: s.modules,
        moduleOrder: s.moduleOrder,
        toolCalls: s.toolCalls,
        moduleCalls: s.moduleCalls,
        packets: s.packets,
      },
      layout,
      Date.now(),
      runnerLinks,
    );

    const sig = next.map((l) => `${l.key}:${l.from.join(',')}:${l.to.join(',')}`).join('|');
    if (sig !== lastSignatureRef.current) {
      lastSignatureRef.current = sig;
      setLinks(next);
    }
  });

  return (
    <group>
      {links.map((link) => (
        <AerialDottedArc key={link.key} link={link} isDark={isDark} />
      ))}
    </group>
  );
});
