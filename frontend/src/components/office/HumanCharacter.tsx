import { memo, useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { RoundedBox } from '@react-three/drei';
import { useReducedMotion } from 'framer-motion';
import {
  AdditiveBlending,
  Color,
  DoubleSide,
  LatheGeometry,
  MeshStandardMaterial,
  Vector2,
  type Group,
  type Mesh,
  type MeshBasicMaterial,
  type Sprite,
} from 'three';
import type { EmployeeAppearance, EmployeePhase, WorkActivityKind } from './employeeWorkflow';
import { ACTIVE_YELLOW, ACTIVE_YELLOW_BRIGHT } from './officeActivity';
import { Halo } from './glow';

let cachedTorsoGeo: LatheGeometry | null = null;
function getTorsoGeometry(): LatheGeometry {
  if (cachedTorsoGeo) return cachedTorsoGeo;
  const pts = [
    new Vector2(0.001, -0.03),
    new Vector2(0.132, -0.025),
    new Vector2(0.128, 0.045),
    new Vector2(0.122, 0.13),
    new Vector2(0.134, 0.24),
    new Vector2(0.146, 0.34),
    new Vector2(0.128, 0.39),
    new Vector2(0.058, 0.415),
    new Vector2(0.001, 0.418),
  ];
  const geo = new LatheGeometry(pts, 28);
  geo.computeVertexNormals();
  cachedTorsoGeo = geo;
  return geo;
}

export interface HumanPoseInput {
  phase: EmployeePhase;
  activity: WorkActivityKind;
  /** 0 = seated in chair, 1 = standing upright on floor. */
  standBlend: number;
  /** Normalized walking speed (0..1) used to drive gait amplitude. */
  walkSpeed: number;
  /** Subtle seed offset so employees don't breathe/type in robotic unison. */
  seed: number;
  /** True when the agent has an active backend task at their desk. */
  workingAtDesk: boolean;
  /** Whether the desk equipment being worked on is a laptop, desktop monitor, or hybrid. */
  workEquipment?: 'laptop' | 'monitor' | 'hybrid';
}

function lerpAngle(current: number, target: number, alpha: number): number {
  return current + (target - current) * alpha;
}

/**
 * Realistic stylized 3D human employee with articulated pelvis, torso, head, hairstyles,
 * glasses, professional attire, arms, forearms, hands, thighs, calves, and shoes.
 * Smoothly blends between seated typing/reading, reacting, standing up, walking,
 * resource-specific interactions, completing, and sitting back down.
 */
function HumanCharacterImpl({
  appearance,
  poseRef,
  active = false,
  activeRef,
}: {
  appearance: EmployeeAppearance;
  poseRef: React.RefObject<HumanPoseInput>;
  active?: boolean;
  activeRef?: React.RefObject<boolean>;
}) {
  const reducedMotion = useReducedMotion();
  const rootRef = useRef<Group>(null);
  const auraHaloRef = useRef<Sprite>(null);
  const floorRingRef = useRef<Mesh>(null);
  const floorRingMatRef = useRef<MeshBasicMaterial>(null);
  const floorGlowMatRef = useRef<MeshBasicMaterial>(null);
  const torsoRef = useRef<Group>(null);
  const headRef = useRef<Group>(null);
  const leftUpperArm = useRef<Group>(null);
  const rightUpperArm = useRef<Group>(null);
  const leftForearm = useRef<Group>(null);
  const rightForearm = useRef<Group>(null);
  const leftThigh = useRef<Group>(null);
  const rightThigh = useRef<Group>(null);
  const leftShin = useRef<Group>(null);
  const rightShin = useRef<Group>(null);

  const walkPhase = useRef(0);
  const activeBlendRef = useRef(0);
  const bodyMaterialsRef = useRef<{ mat: MeshStandardMaterial; isSkin: boolean; isEyeOrTeeth: boolean }[]>([]);
  const yellowColor = useMemo(() => new Color(ACTIVE_YELLOW), []);
  const blackColor = useMemo(() => new Color('#000000'), []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const collected: { mat: MeshStandardMaterial; isSkin: boolean; isEyeOrTeeth: boolean }[] = [];
    const seen = new Set<MeshStandardMaterial>();
    root.traverse((obj) => {
      const m = (obj as Mesh).material;
      const list = Array.isArray(m) ? m : m ? [m] : [];
      for (const mat of list) {
        if (!(mat instanceof MeshStandardMaterial) || seen.has(mat)) continue;
        seen.add(mat);
        const hex = `#${mat.color.getHexString().toUpperCase()}`;
        const isEyeOrTeeth = hex === '#FFFFFF' || hex === '#4A2C17' || hex === '#0F172A';
        const isSkin = hex === appearance.skin.toUpperCase();
        collected.push({ mat, isSkin, isEyeOrTeeth });
      }
    });
    bodyMaterialsRef.current = collected;
  }, [appearance.skin, appearance.hairStyle, appearance.hasGlasses]);

  useFrame(({ clock }, rawDelta) => {
    const pose = poseRef.current;
    if (!pose) return;
    const dt = Math.min(rawDelta, 0.05);
    const t = reducedMotion ? 0 : clock.elapsedTime + pose.seed;
    const blend = Math.min(1, dt * 11);

    const stand = pose.standBlend;
    const isWalking = (pose.phase === 'walking_to_resource' || pose.phase === 'walking_back') && pose.walkSpeed > 0.05;
    if (isWalking && !reducedMotion) {
      walkPhase.current += dt * (6.2 + pose.walkSpeed * 2.6);
    }

    const stride = isWalking ? Math.sin(walkPhase.current) * pose.walkSpeed : 0;
    const strideOpp = isWalking ? Math.sin(walkPhase.current + Math.PI) * pose.walkSpeed : 0;
    const bounce = isWalking ? Math.abs(Math.sin(walkPhase.current)) * 0.032 * pose.walkSpeed : 0;
    const breath = reducedMotion ? 0 : Math.sin(t * 2.1) * 0.008;

    // Pelvis height: seated ~0.53 above floor vs standing ~0.82 above floor (shoes flush on y=0.012 floor)
    const pelvisY = 0.53 + stand * 0.29 + bounce + breath;
    if (rootRef.current) {
      rootRef.current.position.y = lerpAngle(rootRef.current.position.y, pelvisY, blend);
    }

    // Leg angles: seated rests thighs along chair cushion (-1.46 rad) & shins straight down (+1.46 rad)
    let ltX = -1.46 * (1 - stand) + stride * 0.56 * stand;
    let rtX = -1.46 * (1 - stand) + strideOpp * 0.56 * stand;
    let lsX = 1.46 * (1 - stand) + Math.max(0, -stride) * 0.52 * stand;
    let rsX = 1.46 * (1 - stand) + Math.max(0, -strideOpp) * 0.52 * stand;

    if (pose.phase === 'standing_up' || pose.phase === 'sitting_down') {
      // Slight crouch mid-transition for believable weight shift
      const mid = Math.sin(stand * Math.PI);
      ltX -= mid * 0.22;
      rtX -= mid * 0.22;
      lsX += mid * 0.35;
      rsX += mid * 0.35;
    }

    if (leftThigh.current) leftThigh.current.rotation.x = lerpAngle(leftThigh.current.rotation.x, ltX, blend);
    if (rightThigh.current) rightThigh.current.rotation.x = lerpAngle(rightThigh.current.rotation.x, rtX, blend);
    if (leftShin.current) leftShin.current.rotation.x = lerpAngle(leftShin.current.rotation.x, lsX, blend);
    if (rightShin.current) rightShin.current.rotation.x = lerpAngle(rightShin.current.rotation.x, rsX, blend);

    // Upper body & head target angles by phase and activity
    let torsoPitch = 0.04 * (1 - stand);
    let torsoYaw = 0;
    let headPitch = 0.08 * (1 - stand);
    let headYaw = 0;
    let laX = 0;
    let raX = 0;
    let laZ = -0.09;
    let raZ = 0.09;
    let lfX = -0.18;
    let rfX = -0.18;

    if (isWalking) {
      torsoPitch = 0.08 * pose.walkSpeed;
      torsoYaw = stride * 0.08;
      headPitch = 0.02;
      headYaw = Math.sin(t * 0.7) * 0.08;
      laX = strideOpp * 0.48;
      raX = stride * 0.48;
      lfX = -0.22 - Math.max(0, -strideOpp) * 0.24;
      rfX = -0.22 - Math.max(0, -stride) * 0.24;
    } else if (pose.phase === 'reacting') {
      // Employee perks up attentively upon task assignment
      torsoPitch = -0.06;
      headPitch = -0.12;
      headYaw = Math.sin(t * 3.5) * 0.16;
      laX = -0.55;
      raX = -0.68;
      lfX = -0.85;
      rfX = -0.95;
    } else if (pose.phase === 'completing') {
      // Natural nod of completion
      torsoPitch = -0.02;
      headPitch = Math.sin(t * 7.5) * 0.14;
      headYaw = 0.05;
      laX = -0.25;
      raX = -0.85;
      rfX = -0.95;
      raZ = 0.14;
    } else if (pose.phase === 'interacting') {
      switch (pose.activity) {
        case 'coding':
        case 'browser_automation': {
          torsoPitch = 0.11;
          headPitch = 0.1 + Math.sin(t * 1.4) * 0.04;
          headYaw = Math.sin(t * 1.1) * 0.18;
          const typeA = Math.sin(t * 14) * 0.08;
          const typeB = Math.cos(t * 14.5) * 0.08;
          laX = -0.78 + typeA;
          raX = -0.78 + typeB;
          lfX = -0.72 - typeA;
          rfX = -0.72 - typeB;
          laZ = 0.08;
          raZ = -0.08;
          break;
        }
        case 'research': {
          torsoPitch = 0.14;
          headPitch = 0.08 + Math.sin(t * 1.2) * 0.06;
          headYaw = Math.sin(t * 1.6) * 0.26;
          laX = -0.65;
          lfX = -0.82;
          raX = -0.95 + Math.sin(t * 3.1) * 0.12;
          rfX = -0.88;
          break;
        }
        case 'data_analysis': {
          torsoPitch = 0.06;
          headPitch = -0.06 + Math.sin(t * 1.3) * 0.05;
          headYaw = Math.sin(t * 1.3) * 0.28;
          laX = -0.45;
          lfX = -0.95;
          raX = -1.1 + Math.sin(t * 2.6) * 0.14;
          rfX = -0.42;
          raZ = 0.12;
          break;
        }
        case 'collaboration':
        case 'communication': {
          torsoPitch = 0.05;
          torsoYaw = Math.sin(t * 1.7) * 0.14;
          headPitch = Math.sin(t * 3.2) * 0.08;
          headYaw = Math.sin(t * 1.9) * 0.24;
          laX = -0.58 + Math.sin(t * 3.8) * 0.18;
          raX = -0.64 + Math.cos(t * 3.4) * 0.2;
          laZ = -0.18;
          raZ = 0.18;
          lfX = -0.85;
          rfX = -0.85;
          break;
        }
        default: {
          torsoPitch = 0.08;
          headYaw = Math.sin(t * 1.4) * 0.2;
          laX = -0.68 + Math.sin(t * 6) * 0.06;
          raX = -0.72 + Math.cos(t * 6) * 0.06;
          lfX = -0.78;
          rfX = -0.78;
        }
      }
    } else if (stand >= 0.4) {
      // Relaxed standing idle (natural outward arm hang & gentle attentive glance)
      torsoPitch = 0.01;
      headPitch = 0.02 + Math.sin(t * 0.6) * 0.02;
      headYaw = Math.sin(t * 0.45) * 0.14;
      laX = -0.06 + Math.sin(t * 1.1) * 0.02;
      raX = -0.08 + Math.cos(t * 1.1) * 0.02;
      laZ = -0.1;
      raZ = 0.1;
      lfX = -0.22;
      rfX = -0.24;
    } else if (stand < 0.4) {
      // Seated at desk: alive natural posture with elbows & hands cleanly above desk mat & keyboard
      const activeRate = pose.workingAtDesk ? 14.0 : 6.5;
      const activeAmp = pose.workingAtDesk ? 0.055 : 0.028;
      const equip = pose.workEquipment ?? 'monitor';

      if (equip === 'laptop') {
        // Working on Laptop: head tilted naturally toward open screen, hands hovering over laptop keys
        torsoPitch = pose.workingAtDesk ? 0.09 : 0.06;
        headPitch = 0.2 + Math.sin(t * 0.9) * 0.03;
        headYaw = Math.sin(t * (pose.workingAtDesk ? 1.1 : 0.5)) * 0.1;

        const t1 = Math.sin(t * activeRate) * activeAmp;
        const t2 = Math.cos(t * (activeRate + 0.6)) * activeAmp;
        const trackpadGesture = Math.sin(t * 0.8) > 0.85 ? 0.035 : 0;

        laZ = 0.12;
        raZ = -0.12;
        laX = -0.86 + t1;
        raX = -0.86 + t2 + trackpadGesture;
        lfX = -0.92 - t1 * 0.65;
        rfX = -0.92 - t2 * 0.65;
      } else if (equip === 'hybrid') {
        // Multi-screen / Hybrid: glances between docked laptop on left and primary monitor on right
        torsoPitch = pose.workingAtDesk ? 0.08 : 0.05;
        headPitch = 0.1 + Math.sin(t * 0.7) * 0.035;
        headYaw = -0.16 + Math.sin(t * 1.1) * 0.28;

        const t1 = Math.sin(t * activeRate) * activeAmp;
        const t2 = Math.cos(t * (activeRate + 0.8)) * activeAmp;
        laX = -0.84 + t1;
        raX = -0.84 + t2;
        laZ = 0.1;
        raZ = -0.13;
        lfX = -0.92 - t1 * 0.65;
        rfX = -0.92 - t2 * 0.65;
      } else {
        // Working on Desktop Monitor: head looking up at eye-level monitors, hands on mechanical keyboard & wireless mouse
        torsoPitch = pose.workingAtDesk ? 0.07 : 0.04;
        headPitch = 0.02 + Math.sin(t * 0.8) * 0.025;
        headYaw = Math.sin(t * (pose.workingAtDesk ? 1.4 : 0.7)) * 0.26;

        const t1 = Math.sin(t * activeRate) * activeAmp;
        const t2 = Math.cos(t * (activeRate + 0.8)) * activeAmp;
        laX = -0.84 + t1;
        raX = -0.82 + t2 * 0.55;
        laZ = 0.08;
        raZ = -0.16;
        lfX = -0.92 - t1 * 0.65;
        rfX = -0.94;
      }
    }

    if (torsoRef.current) {
      torsoRef.current.rotation.x = lerpAngle(torsoRef.current.rotation.x, torsoPitch, blend);
      torsoRef.current.rotation.y = lerpAngle(torsoRef.current.rotation.y, torsoYaw, blend);
    }
    if (headRef.current) {
      headRef.current.rotation.x = lerpAngle(headRef.current.rotation.x, headPitch, blend);
      headRef.current.rotation.y = lerpAngle(headRef.current.rotation.y, headYaw, blend);
    }
    if (leftUpperArm.current) {
      leftUpperArm.current.rotation.x = lerpAngle(leftUpperArm.current.rotation.x, laX, blend);
      leftUpperArm.current.rotation.z = lerpAngle(leftUpperArm.current.rotation.z, laZ, blend);
    }
    if (rightUpperArm.current) {
      rightUpperArm.current.rotation.x = lerpAngle(rightUpperArm.current.rotation.x, raX, blend);
      rightUpperArm.current.rotation.z = lerpAngle(rightUpperArm.current.rotation.z, raZ, blend);
    }
    if (leftForearm.current) leftForearm.current.rotation.x = lerpAngle(leftForearm.current.rotation.x, lfX, blend);
    if (rightForearm.current) rightForearm.current.rotation.x = lerpAngle(rightForearm.current.rotation.x, rfX, blend);

    // Smooth active yellow illumination across the entire worker (emissive glow + rim light + floor aura)
    const isActiveNow = Boolean(activeRef ? activeRef.current : active);
    const activeTarget = isActiveNow ? 1 : 0;
    activeBlendRef.current += (activeTarget - activeBlendRef.current) * Math.min(1, dt * 8);
    const ab = activeBlendRef.current;
    const pulse = reducedMotion ? 1 : 0.88 + 0.14 * Math.sin(clock.elapsedTime * 4.4 + pose.seed);

    for (const entry of bodyMaterialsRef.current) {
      if (ab > 0.01) {
        entry.mat.emissive.lerpColors(blackColor, yellowColor, ab);
        const targetIntensity = entry.isEyeOrTeeth ? 0.1 : entry.isSkin ? 0.34 : 0.52;
        entry.mat.emissiveIntensity = ab * targetIntensity * pulse;
      } else if (entry.mat.emissiveIntensity !== 0) {
        entry.mat.emissive.copy(blackColor);
        entry.mat.emissiveIntensity = 0;
      }
    }

    if (auraHaloRef.current) {
      auraHaloRef.current.visible = ab > 0.02;
      const haloMat = auraHaloRef.current.material;
      haloMat.opacity = ab * 0.42 * pulse;
      const hs = 1.85 + 0.16 * Math.sin(clock.elapsedTime * 4.2 + pose.seed);
      auraHaloRef.current.scale.set(hs, hs, 1);
    }
    if (floorRingMatRef.current) {
      floorRingMatRef.current.opacity = ab * (0.78 + 0.16 * Math.sin(clock.elapsedTime * 4.8 + pose.seed));
    }
    if (floorGlowMatRef.current) {
      floorGlowMatRef.current.opacity = ab * 0.28 * pulse;
    }
    if (floorRingRef.current) {
      floorRingRef.current.visible = ab > 0.02;
      const rs = 1 + (reducedMotion ? 0 : 0.06 * Math.sin(clock.elapsedTime * 4.0 + pose.seed));
      floorRingRef.current.scale.set(rs, rs, 1);
    }
  });

  const jacketColor = appearance.jacket ?? appearance.top;
  const showTie = appearance.hairStyle === 'short' || appearance.hairStyle === 'fade';
  const showBeard = appearance.hairStyle === 'fade' || (appearance.hasGlasses && appearance.hairStyle === 'short');
  const tieColor = jacketColor === '#2B4C7E' ? '#1D4ED8' : '#1E293B';
  const collarColor = appearance.top;
  const torsoGeo = useMemo(() => getTorsoGeometry(), []);

  return (
    <group>
      {/* Soft golden aura halo illuminating the active worker without extra WebGL pointLight shaders */}
      <Halo ref={auraHaloRef} position={[0, 0.92, 0]} color={ACTIVE_YELLOW_BRIGHT} size={1.85} opacity={0} />

      {/* Sleek active yellow ground aura ring around the worker */}
      <group position={[0, 0.022, 0]} raycast={() => null}>
        <mesh ref={floorRingRef} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
          <ringGeometry args={[0.42, 0.54, 32]} />
          <meshBasicMaterial
            ref={floorRingMatRef}
            color={ACTIVE_YELLOW_BRIGHT}
            transparent
            opacity={0}
            side={DoubleSide}
            toneMapped={false}
            depthWrite={false}
          />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.52, 28]} />
          <meshBasicMaterial
            ref={floorGlowMatRef}
            color={ACTIVE_YELLOW}
            transparent
            opacity={0}
            blending={AdditiveBlending}
            toneMapped={false}
            depthWrite={false}
          />
        </mesh>
      </group>

      <group ref={rootRef} position={[0, 0.53, 0]}>
      {/* Smooth Pelvis / Trouser Seat (tucked seamlessly inside belt & torso hem) */}
      <RoundedBox args={[0.285, 0.14, 0.185]} radius={0.055} smoothness={3} position={[0, 0.04, 0]} castShadow>
        <meshStandardMaterial color={appearance.pants} roughness={0.78} />
      </RoundedBox>

      {/* Smooth Articulated Trousers & Anatomical Dress Shoes */}
      {[
        { x: -0.082, thighRef: leftThigh, shinRef: leftShin },
        { x: 0.082, thighRef: rightThigh, shinRef: rightShin },
      ].map(({ x, thighRef, shinRef }) => (
        <group key={x} ref={thighRef} position={[x, -0.015, 0]}>
          {/* Smooth Hip Blend tucked into Pelvis */}
          <mesh position={[0, -0.01, 0]}>
            <sphereGeometry args={[0.056, 14, 12]} />
            <meshStandardMaterial color={appearance.pants} roughness={0.78} />
          </mesh>
          {/* Tapered Tailored Trouser Thigh */}
          <mesh position={[0, -0.165, 0]} castShadow>
            <cylinderGeometry args={[0.056, 0.046, 0.31, 16]} />
            <meshStandardMaterial color={appearance.pants} roughness={0.78} />
          </mesh>
          {/* Seamless Knee Joint -> Tapered Trouser Leg, Cuff, Sock & Contoured Oxford Shoe */}
          <group ref={shinRef} position={[0, -0.33, 0]}>
            {/* Seamless Knee Cap matching exact thigh/shin radius */}
            <mesh>
              <sphereGeometry args={[0.046, 14, 12]} />
              <meshStandardMaterial color={appearance.pants} roughness={0.78} />
            </mesh>
            {/* Tapered Lower Trouser Leg */}
            <mesh position={[0, -0.18, 0]} castShadow>
              <cylinderGeometry args={[0.046, 0.036, 0.36, 16]} />
              <meshStandardMaterial color={appearance.pants} roughness={0.8} />
            </mesh>
            {/* Tailored Trouser Hem Cuff */}
            <mesh position={[0, -0.36, 0]} castShadow>
              <cylinderGeometry args={[0.037, 0.039, 0.022, 16]} />
              <meshStandardMaterial color={appearance.pants} roughness={0.8} />
            </mesh>
            {/* Dark Sock Ankle Transition */}
            <mesh position={[0, -0.385, 0]}>
              <cylinderGeometry args={[0.026, 0.025, 0.04, 14]} />
              <meshStandardMaterial color="#1E293B" roughness={0.88} />
            </mesh>
            {/* Anatomical Contoured Leather Oxford / Loafer Shoe (no boxy sole plate) */}
            <group position={[0, -0.422, 0.024]}>
              {/* Heel Counter */}
              <mesh position={[0, -0.004, -0.026]} castShadow>
                <cylinderGeometry args={[0.032, 0.034, 0.046, 16]} />
                <meshStandardMaterial color={appearance.shoes} roughness={0.44} />
              </mesh>
              {/* Contoured Vamp / Midfoot Upper */}
              <mesh position={[0, -0.006, 0.014]} rotation={[Math.PI / 2, 0, 0]} scale={[1.0, 1.0, 0.68]} castShadow>
                <capsuleGeometry args={[0.033, 0.068, 8, 14]} />
                <meshStandardMaterial color={appearance.shoes} roughness={0.42} />
              </mesh>
              {/* Tapered Rounded Almond Toe */}
              <mesh position={[0, -0.012, 0.056]} scale={[0.96, 0.56, 1.55]} castShadow>
                <sphereGeometry args={[0.034, 16, 12]} />
                <meshStandardMaterial color={appearance.shoes} roughness={0.4} />
              </mesh>
              {/* Subtle Tongue / Lace Ridge */}
              <RoundedBox
                args={[0.032, 0.012, 0.036]}
                radius={0.005}
                smoothness={2}
                position={[0, 0.012, 0.012]}
                rotation={[0.25, 0, 0]}
              >
                <meshStandardMaterial color={appearance.shoes} roughness={0.46} />
              </RoundedBox>
              {/* Contoured Outsole & Low Heel (flush inside shoe silhouette) */}
              <mesh position={[0, -0.034, -0.026]}>
                <cylinderGeometry args={[0.033, 0.033, 0.014, 16]} />
                <meshStandardMaterial color="#18181B" roughness={0.62} />
              </mesh>
              <mesh position={[0, -0.036, 0.012]}>
                <boxGeometry args={[0.05, 0.009, 0.062]} />
                <meshStandardMaterial color="#18181B" roughness={0.62} />
              </mesh>
              <mesh position={[0, -0.036, 0.052]} scale={[0.98, 1.0, 1.45]}>
                <cylinderGeometry args={[0.032, 0.033, 0.01, 16]} />
                <meshStandardMaterial color="#18181B" roughness={0.62} />
              </mesh>
            </group>
          </group>
        </group>
      ))}

      {/* Upper Body / Seamless Sculpted Torso, Fitted Belt, Shirt Collar & Tie */}
      <group ref={torsoRef} position={[0, 0.08, 0]}>
        {/* Single Continuous Smooth Lathe Torso (overlapping pelvis seamlessly — zero waist gap) */}
        <mesh geometry={torsoGeo} scale={[1.14, 1.0, 0.72]} castShadow>
          <meshStandardMaterial color={jacketColor} roughness={0.68} />
        </mesh>

        {/* Fitted Leather Belt & Silver Buckle sealing Waistline */}
        <mesh position={[0, 0.015, 0]} scale={[1.14, 1.0, 0.72]} castShadow>
          <cylinderGeometry args={[0.131, 0.134, 0.032, 24]} />
          <meshStandardMaterial color="#1E293B" roughness={0.48} />
        </mesh>
        <RoundedBox args={[0.046, 0.034, 0.014]} radius={0.004} smoothness={2} position={[0, 0.015, 0.096]}>
          <meshStandardMaterial color="#CBD5E1" metalness={0.75} roughness={0.25} />
        </RoundedBox>

        {/* Recessed Upper-Chest Shirt V-Opening + Tailored Blazer Lapels (stops cleanly above chest button) */}
        <mesh position={[0, 0.34, 0.095]} rotation={[0.14, 0, Math.PI]} scale={[1.0, 1.0, 0.25]}>
          <coneGeometry args={[0.054, 0.145, 4]} />
          <meshStandardMaterial color={collarColor} roughness={0.58} />
        </mesh>
        {[-0.034, 0.034].map((lx) => (
          <RoundedBox
            key={lx}
            args={[0.028, 0.155, 0.014]}
            radius={0.004}
            smoothness={2}
            position={[lx, 0.33, 0.1]}
            rotation={[-0.08, 0, lx > 0 ? -0.22 : 0.22]}
          >
            <meshStandardMaterial color={jacketColor} roughness={0.64} />
          </RoundedBox>
        ))}

        {/* Continuous Shirt Collar Band Wrapping Neck + Snug Folded Collar Tips */}
        <mesh position={[0, 0.415, 0.005]}>
          <cylinderGeometry args={[0.058, 0.064, 0.034, 22]} />
          <meshStandardMaterial color={collarColor} roughness={0.55} />
        </mesh>
        {[-0.026, 0.026].map((cx) => (
          <mesh key={cx} position={[cx, 0.402, 0.055]} rotation={[0.35, cx > 0 ? -0.3 : 0.3, cx > 0 ? -0.45 : 0.45]}>
            <boxGeometry args={[0.044, 0.03, 0.012]} />
            <meshStandardMaterial color={collarColor} roughness={0.55} />
          </mesh>
        ))}

        {/* Slim Tailored Silk Tie (tucked cleanly inside V-opening down to jacket button) */}
        {showTie && (
          <group position={[0, 0.345, 0.104]}>
            <mesh position={[0, 0.052, 0.002]}>
              <sphereGeometry args={[0.014, 12, 10]} />
              <meshStandardMaterial color={tieColor} roughness={0.42} />
            </mesh>
            <mesh position={[0, -0.015, -0.002]} rotation={[-0.08, 0, 0]} scale={[1.0, 1.0, 0.38]}>
              <coneGeometry args={[0.018, 0.125, 10]} />
              <meshStandardMaterial color={tieColor} roughness={0.44} />
            </mesh>
          </group>
        )}
        {[0.23, 0.165].map((by) => (
          <mesh key={by} position={[0, by, 0.098]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.008, 0.008, 0.008, 12]} />
            <meshStandardMaterial color="#1E293B" roughness={0.38} />
          </mesh>
        ))}

        {/* Smooth Neck */}
        <mesh position={[0, 0.455, 0.005]}>
          <cylinderGeometry args={[0.048, 0.055, 0.09, 18]} />
          <meshStandardMaterial color={appearance.skin} roughness={0.62} />
        </mesh>

        {/* Expressive Pixar-Style Sculpted Head, Facial Features & Organic Hair */}
        <group ref={headRef} position={[0, 0.598, 0.008]}>
          {/* Smooth Well-Proportioned Cranium */}
          <mesh scale={[1.0, 1.05, 0.99]} castShadow>
            <sphereGeometry args={[0.138, 28, 22]} />
            <meshStandardMaterial color={appearance.skin} roughness={0.62} />
          </mesh>
          {/* Soft Warm Cheek & Jaw Contour */}
          <mesh position={[0, -0.034, 0.014]} scale={[1.03, 0.88, 0.95]} castShadow>
            <sphereGeometry args={[0.102, 22, 18]} />
            <meshStandardMaterial color={appearance.skin} roughness={0.62} />
          </mesh>

          {/* Rounded Ears */}
          {[-0.134, 0.134].map((ex) => (
            <group key={ex} position={[ex, -0.008, -0.006]}>
              <mesh scale={[0.66, 1.12, 0.84]}>
                <sphereGeometry args={[0.028, 14, 12]} />
                <meshStandardMaterial color={appearance.skin} roughness={0.62} />
              </mesh>
            </group>
          ))}

          {/* Soft Sculpted Nose */}
          <mesh position={[0, -0.015, 0.135]} scale={[1.12, 0.86, 1.05]}>
            <sphereGeometry args={[0.021, 14, 12]} />
            <meshStandardMaterial color={appearance.skin} roughness={0.58} />
          </mesh>

          {/* Larger Warm Expressive Eyes (Sclera, Brown Iris, Pupil, Catchlight, Eyelid) & Eyebrows */}
          {[-0.046, 0.046].map((ex) => (
            <group key={ex} position={[ex, 0.018, 0.114]}>
              {/* White Sclera */}
              <mesh scale={[1.06, 1.18, 0.56]}>
                <sphereGeometry args={[0.0235, 16, 14]} />
                <meshStandardMaterial color="#FFFFFF" roughness={0.26} />
              </mesh>
              {/* Warm Brown Iris */}
              <mesh position={[0, 0, 0.009]} scale={[1, 1.08, 0.58]}>
                <sphereGeometry args={[0.0145, 14, 12]} />
                <meshStandardMaterial color="#4A2C17" roughness={0.24} />
              </mesh>
              {/* Deep Pupil */}
              <mesh position={[0, 0, 0.013]} scale={[1, 1.05, 0.5]}>
                <sphereGeometry args={[0.0085, 12, 10]} />
                <meshStandardMaterial color="#0F172A" roughness={0.18} />
              </mesh>
              {/* Glossy Catchlight Highlight */}
              <mesh position={[0.005, 0.006, 0.017]}>
                <sphereGeometry args={[0.0045, 10, 8]} />
                <meshBasicMaterial color="#FFFFFF" />
              </mesh>
              {/* Sculpted Expressive Eyebrow */}
              <RoundedBox
                args={[0.042, 0.012, 0.015]}
                radius={0.005}
                smoothness={2}
                position={[0, 0.036, 0.004]}
                rotation={[0, 0, ex < 0 ? 0.09 : -0.09]}
              >
                <meshStandardMaterial color={appearance.hair} roughness={0.78} />
              </RoundedBox>
            </group>
          ))}

          {/* Clean Warm Friendly Pixar-Style Crescent Smile (no floating pill) */}
          <group position={[0, -0.052, 0.12]}>
            {/* Soft lip border */}
            <mesh rotation={[0.24, 0, Math.PI]} scale={[1.3, 0.68, 0.55]}>
              <torusGeometry args={[0.024, 0.0048, 10, 20, Math.PI]} />
              <meshStandardMaterial color="#9E4F44" roughness={0.55} />
            </mesh>
            {/* Clean flat-front curved white teeth crescent */}
            <mesh position={[0, 0.001, -0.001]} rotation={[0.22, 0, 0]} scale={[1.25, 0.56, 0.45]}>
              <cylinderGeometry args={[0.023, 0.021, 0.016, 18, 1, false, -0.95, 1.9]} />
              <meshStandardMaterial color="#FFFFFF" roughness={0.28} />
            </mesh>
          </group>

          {/* Optional Neatly Groomed Beard & Mustache */}
          {showBeard && (
            <group position={[0, -0.042, 0.016]}>
              <mesh position={[0, -0.022, 0.014]} scale={[1.02, 0.86, 0.96]}>
                <sphereGeometry args={[0.108, 20, 16, 0, Math.PI * 2, Math.PI * 0.46, Math.PI * 0.54]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.86} />
              </mesh>
              {[-0.096, 0.096].map((bx) => (
                <mesh key={bx} position={[bx, 0.028, 0.018]} rotation={[0.25, 0, 0]}>
                  <capsuleGeometry args={[0.014, 0.046, 6, 8]} />
                  <meshStandardMaterial color={appearance.hair} roughness={0.86} />
                </mesh>
              ))}
              <mesh position={[0, 0.004, 0.096]} rotation={[0.22, 0, 0]} scale={[1.35, 0.68, 0.6]}>
                <torusGeometry args={[0.024, 0.006, 8, 18, Math.PI]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.84} />
              </mesh>
            </group>
          )}

          {/* Crisp Modern Rounded Eyeglasses */}
          {appearance.hasGlasses && (
            <group position={[0, 0.018, 0.132]}>
              {[-0.046, 0.046].map((gx) => (
                <mesh key={gx} position={[gx, 0, 0]} scale={[1.1, 0.94, 1]}>
                  <torusGeometry args={[0.031, 0.0046, 8, 20]} />
                  <meshStandardMaterial color="#18181B" metalness={0.5} roughness={0.28} />
                </mesh>
              ))}
              <mesh position={[0, 0.005, 0]}>
                <boxGeometry args={[0.032, 0.0055, 0.006]} />
                <meshStandardMaterial color="#18181B" metalness={0.5} roughness={0.28} />
              </mesh>
              {[-0.08, 0.08].map((tx) => (
                <mesh key={tx} position={[tx, 0.002, -0.056]} rotation={[0, tx > 0 ? 0.24 : -0.24, 0]}>
                  <boxGeometry args={[0.005, 0.006, 0.11]} />
                  <meshStandardMaterial color="#18181B" metalness={0.5} roughness={0.28} />
                </mesh>
              ))}
            </group>
          )}

          {/* Clean-Forehead Organic Sculpted Hairstyles */}
          {appearance.hairStyle === 'short' && (
            <group>
              {/* Hair cap tilted back cleanly off the forehead */}
              <mesh position={[0, 0.038, -0.022]} rotation={[-0.24, 0, 0]} scale={[1.03, 1.0, 1.04]} castShadow>
                <sphereGeometry args={[0.141, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.58]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.78} />
              </mesh>
              {/* Tapered temple sides */}
              {[-0.12, 0.12].map((sx) => (
                <mesh key={sx} position={[sx, 0.022, -0.018]} rotation={[0.15, 0, sx < 0 ? 0.15 : -0.15]} castShadow>
                  <capsuleGeometry args={[0.024, 0.055, 6, 10]} />
                  <meshStandardMaterial color={appearance.hair} roughness={0.78} />
                </mesh>
              ))}
              {/* Swept Pixar-style front quiff / wave */}
              <mesh position={[-0.01, 0.126, 0.036]} rotation={[0.16, -0.16, -0.14]} scale={[1.35, 0.68, 1.15]} castShadow>
                <sphereGeometry args={[0.068, 18, 14]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.76} />
              </mesh>
              <mesh position={[0.035, 0.116, 0.022]} rotation={[0.12, 0.2, -0.22]} scale={[1.05, 0.6, 1.0]} castShadow>
                <sphereGeometry args={[0.058, 16, 12]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.76} />
              </mesh>
            </group>
          )}
          {appearance.hairStyle === 'fade' && (
            <group>
              <mesh position={[0, 0.052, -0.02]} rotation={[-0.22, 0, 0]} scale={[1.01, 0.92, 1.03]} castShadow>
                <sphereGeometry args={[0.139, 22, 18, 0, Math.PI * 2, 0, Math.PI * 0.52]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.82} />
              </mesh>
              <mesh position={[0, 0.125, 0.022]} rotation={[0.14, 0, -0.08]} scale={[1.1, 0.62, 1.18]} castShadow>
                <sphereGeometry args={[0.072, 16, 12]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.82} />
              </mesh>
            </group>
          )}
          {appearance.hairStyle === 'bun' && (
            <group>
              <mesh position={[0, 0.034, -0.018]} rotation={[-0.18, 0, 0]} scale={[1.04, 1.02, 1.04]} castShadow>
                <sphereGeometry args={[0.142, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.64]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.76} />
              </mesh>
              {/* Twisted top bun */}
              <mesh position={[0, 0.136, -0.09]} scale={[1.08, 0.92, 1.02]} castShadow>
                <sphereGeometry args={[0.064, 16, 14]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.76} />
              </mesh>
              <mesh position={[0, 0.108, -0.07]} rotation={[0.75, 0, 0]}>
                <torusGeometry args={[0.05, 0.008, 8, 16]} />
                <meshStandardMaterial color="#334155" roughness={0.6} />
              </mesh>
            </group>
          )}
          {appearance.hairStyle === 'bob' && (
            <group>
              <mesh position={[0, 0.032, -0.018]} rotation={[-0.22, 0, 0]} scale={[1.05, 1.02, 1.05]} castShadow>
                <sphereGeometry args={[0.143, 22, 18, 0, Math.PI * 2, 0, Math.PI * 0.64]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.76} />
              </mesh>
              {[-0.122, 0.122].map((hx) => (
                <mesh key={hx} position={[hx, -0.052, -0.014]} rotation={[0.08, 0, hx < 0 ? 0.06 : -0.06]} castShadow>
                  <capsuleGeometry args={[0.038, 0.105, 8, 12]} />
                  <meshStandardMaterial color={appearance.hair} roughness={0.76} />
                </mesh>
              ))}
              {/* Curved back hair drape */}
              <mesh position={[0, -0.052, -0.082]} scale={[1.1, 1.15, 0.65]} castShadow>
                <sphereGeometry args={[0.112, 18, 14]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.76} />
              </mesh>
            </group>
          )}
          {appearance.hairStyle === 'wavy' && (
            <group>
              <mesh position={[0, 0.03, -0.02]} rotation={[-0.22, 0, 0]} scale={[1.05, 1.02, 1.05]} castShadow>
                <sphereGeometry args={[0.143, 22, 18, 0, Math.PI * 2, 0, Math.PI * 0.64]} />
                <meshStandardMaterial color={appearance.hair} roughness={0.76} />
              </mesh>
              {[-0.085, 0, 0.085].map((wx, idx) => (
                <mesh key={wx} position={[wx, -0.095, -0.105 + Math.abs(wx) * 0.25]} rotation={[0.12, 0, 0]} castShadow>
                  <capsuleGeometry args={[0.048 - (idx === 1 ? 0 : 0.006), 0.16, 8, 12]} />
                  <meshStandardMaterial color={appearance.hair} roughness={0.76} />
                </mesh>
              ))}
            </group>
          )}
        </group>

        {/* Tailored Jacket Sleeves, White Shirt Cuffs & Sculpted Hands */}
        {[
          { x: -0.166, isLeft: true, upperRef: leftUpperArm, foreRef: leftForearm },
          { x: 0.166, isLeft: false, upperRef: rightUpperArm, foreRef: rightForearm },
        ].map(({ x, isLeft, upperRef, foreRef }) => (
          <group key={x} ref={upperRef} position={[x, 0.362, 0]}>
            {/* Smooth blended shoulder cap tucked inside chest curve */}
            <mesh scale={[0.92, 0.96, 0.96]} castShadow>
              <sphereGeometry args={[0.044, 16, 12]} />
              <meshStandardMaterial color={jacketColor} roughness={0.68} />
            </mesh>
            {/* Tapered Upper Jacket Sleeve */}
            <mesh position={[0, -0.11, 0]} castShadow>
              <cylinderGeometry args={[0.044, 0.039, 0.21, 16]} />
              <meshStandardMaterial color={jacketColor} roughness={0.68} />
            </mesh>
            {/* Smooth Blended Elbow -> Tapered Forearm, Crisp Shirt Cuff & Sculpted Hand */}
            <group ref={foreRef} position={[0, -0.22, 0]}>
              <mesh>
                <sphereGeometry args={[0.039, 14, 12]} />
                <meshStandardMaterial color={jacketColor} roughness={0.68} />
              </mesh>
              <mesh position={[0, -0.085, 0]} castShadow>
                <cylinderGeometry args={[0.039, 0.033, 0.165, 16]} />
                <meshStandardMaterial color={jacketColor} roughness={0.68} />
              </mesh>
              {/* Crisp Shirt Cuff */}
              <mesh position={[0, -0.17, 0]}>
                <cylinderGeometry args={[0.032, 0.03, 0.022, 16]} />
                <meshStandardMaterial color={collarColor} roughness={0.55} />
              </mesh>
              {/* Wrist */}
              <mesh position={[0, -0.185, 0]}>
                <cylinderGeometry args={[0.022, 0.021, 0.016, 14]} />
                <meshStandardMaterial color={appearance.skin} roughness={0.62} />
              </mesh>
              {/* Sculpted Hand (Palm, Fingers & Opposable Thumb) */}
              <group position={[0, -0.208, 0.006]}>
                <RoundedBox args={[0.05, 0.044, 0.024]} radius={0.01} smoothness={2} castShadow>
                  <meshStandardMaterial color={appearance.skin} roughness={0.6} />
                </RoundedBox>
                <RoundedBox args={[0.046, 0.032, 0.018]} radius={0.008} smoothness={2} position={[0, -0.026, 0.004]} rotation={[-0.22, 0, 0]} castShadow>
                  <meshStandardMaterial color={appearance.skin} roughness={0.6} />
                </RoundedBox>
                <mesh
                  position={[isLeft ? 0.027 : -0.027, -0.005, 0.012]}
                  rotation={[0.25, 0, isLeft ? -0.45 : 0.45]}
                  castShadow
                >
                  <capsuleGeometry args={[0.009, 0.02, 6, 8]} />
                  <meshStandardMaterial color={appearance.skin} roughness={0.6} />
                </mesh>
              </group>
            </group>
          </group>
        ))}
      </group>
      </group>
    </group>
  );
}

export const HumanCharacter = memo(HumanCharacterImpl);
