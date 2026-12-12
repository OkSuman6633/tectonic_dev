import { memo, useMemo, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { RoundedBox } from '@react-three/drei';
import { useReducedMotion } from 'framer-motion';
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  DoubleSide,
  SRGBColorSpace,
  type MeshBasicMaterial,
  type MeshStandardMaterial,
  type Sprite,
} from 'three';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import { MODULE_STATE_STYLES } from '../command/ModuleNode';
import type { OfficePalette } from './Desk';
import { moduleZoneKind, type CampusZoneKind, type Vec3 } from './officeLayout';
import { useIsDarkMode } from '../../hooks/useIsDarkMode';
import {
  ACTIVE_YELLOW,
  ACTIVE_YELLOW_BRIGHT,
  ACTIVE_YELLOW_CORE,
  isModuleActivelyWorking,
} from './officeActivity';
import { ReactiveScreen, useCampusActivity } from './ActiveScreenHighlight';
import { Halo } from './glow';
import { OfficeWorkTag } from './OfficeWorkTag';

function zoneAccentFor(kind: CampusZoneKind): { primary: string; secondary: string } {
  if (kind === 'tools') return { primary: '#F59E0B', secondary: '#FDE047' };
  if (kind === 'process') return { primary: '#A855F7', secondary: '#00E5FF' };
  if (kind === 'memory') return { primary: '#A855F7', secondary: '#38BDF8' };
  if (kind === 'content') return { primary: '#06B6D4', secondary: '#EC4899' };
  return { primary: '#00E5FF', secondary: '#3B82F6' };
}

function makeResourceScreen(
  label: string,
  accent: string,
  secondary: string,
  kind: CampusZoneKind,
  isDark = true,
): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = isDark ? '#07122B' : '#FFFFFF';
  ctx.fillRect(0, 0, 256, 160);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.strokeRect(3, 3, 250, 154);

  ctx.fillStyle = accent;
  ctx.fillRect(4, 4, 248, 30);
  ctx.fillStyle = isDark ? '#040B1A' : '#FFFFFF';
  ctx.font = 'bold 13px Inter, sans-serif';
  ctx.fillText(label.toUpperCase().slice(0, 20), 12, 23);

  if (kind === 'memory') {
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = isDark ? 'rgba(168, 85, 247, 0.22)' : 'rgba(168, 85, 247, 0.12)';
      ctx.fillRect(14, 44 + i * 26, 228, 18);
      ctx.fillStyle = i % 2 === 0 ? '#C084FC' : '#38BDF8';
      ctx.fillRect(20, 49 + i * 26, 95 + (i % 3) * 42, 8);
    }
  } else if (kind === 'tools') {
    [48, 84, 66, 98, 76, 92].forEach((h, i) => {
      ctx.fillStyle = i % 2 === 0 ? '#FBBF24' : '#38BDF8';
      ctx.fillRect(20 + i * 36, 144 - h, 22, h);
    });
  } else if (kind === 'process') {
    ctx.strokeStyle = '#F472B6';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(16, 128);
    ctx.lineTo(64, 92);
    ctx.lineTo(118, 108);
    ctx.lineTo(176, 58);
    ctx.lineTo(240, 70);
    ctx.stroke();
    ctx.fillStyle = secondary;
    ctx.fillRect(16, 46, 130, 8);
    ctx.fillRect(16, 62, 86, 6);
  } else {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(16, 126);
    ctx.lineTo(70, 96);
    ctx.lineTo(126, 114);
    ctx.lineTo(182, 64);
    ctx.lineTo(240, 74);
    ctx.stroke();
    ctx.fillStyle = secondary;
    ctx.fillRect(16, 44, 146, 8);
    ctx.fillRect(16, 60, 102, 7);
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * Substantial External Futuristic AI Infrastructure Module Installation:
 * Adaptively renders in both Dark Mode (deep obsidian & glowing neon) and Light Mode (pearl white & luminous accents).
 */
function StationImpl({
  id,
  position,
  facingYaw = Math.PI,
  showLabel = false,
  isDark: propIsDark,
}: {
  id: string;
  position: Vec3;
  facingYaw?: number;
  palette?: OfficePalette;
  showLabel?: boolean;
  isDark?: boolean;
}) {
  const hookIsDark = useIsDarkMode();
  const isDark = propIsDark ?? hookIsDark;

  const reducedMotion = useReducedMotion();
  const activityRef = useCampusActivity();
  const mod = useTelemetryStore((s) => s.modules[id]);
  const selected = useTelemetryStore((s) => s.selectedModuleId === id);
  const selectModule = useTelemetryStore((s) => s.selectModule);
  const glowMat = useRef<MeshStandardMaterial>(null);
  const ledMat = useRef<MeshBasicMaterial>(null);
  const ringMat = useRef<MeshBasicMaterial>(null);
  const perimeterMats = useRef<(MeshBasicMaterial | null)[]>([]);
  const cornerMats = useRef<(MeshBasicMaterial | null)[]>([]);
  const floorWashMat = useRef<MeshBasicMaterial>(null);
  const activeHaloRef = useRef<Sprite>(null);
  const activeBlendRef = useRef(0);
  const [hovered, setHovered] = useState(false);
  const [inAction, setInAction] = useState(false);
  const inActionRef = useRef(false);
  const hoveredRef = useRef(false);

  const kind = moduleZoneKind(id);
  const { primary: accent, secondary } = zoneAccentFor(kind);
  const screenTex = useMemo(
    () => makeResourceScreen(mod?.label ?? id, accent, secondary, kind, isDark),
    [mod?.label, id, accent, secondary, kind, isDark],
  );
  const idleBladeCol = useMemo(() => new Color(accent), [accent]);
  const activeBladeCol = useMemo(() => new Color(ACTIVE_YELLOW_BRIGHT), []);

  useFrame(({ clock }, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const s = useTelemetryStore.getState();
    const live = s.modules[id];
    if (!live) return;
    const t = reducedMotion ? 0 : clock.elapsedTime;
    const serving = isModuleActivelyWorking(
      id,
      {
        agents: s.agents,
        agentOrder: s.agentOrder,
        modules: s.modules,
        moduleOrder: s.moduleOrder,
        toolCalls: s.toolCalls,
        moduleCalls: s.moduleCalls,
        packets: s.packets,
      },
      undefined,
      Date.now(),
      activityRef?.current?.activeModules,
    );
    if (serving !== inActionRef.current) {
      inActionRef.current = serving;
      setInAction(serving);
    }

    activeBlendRef.current += ((serving ? 1 : 0) - activeBlendRef.current) * Math.min(1, dt * 8);
    const ab = activeBlendRef.current;
    const wave = 0.5 + 0.5 * Math.sin(t * 5.8 + position[0]);

    if (glowMat.current) {
      glowMat.current.emissive.lerpColors(idleBladeCol, activeBladeCol, ab);
      glowMat.current.emissiveIntensity = 0.75 + ab * (2.1 + 0.65 * wave);
    }
    if (ledMat.current) {
      ledMat.current.color.set(live.state === 'error' ? '#EF4444' : serving ? ACTIVE_YELLOW_BRIGHT : accent);
    }
    if (ringMat.current) {
      ringMat.current.opacity = serving ? 0.78 + 0.2 * wave : selected ? 0.85 : hoveredRef.current ? 0.52 : 0.14;
    }
    for (const m of perimeterMats.current) {
      if (m) m.opacity = serving ? 0.82 + 0.16 * wave : selected ? 0.75 : hoveredRef.current ? 0.55 : 0;
    }
    for (const m of cornerMats.current) {
      if (m) m.opacity = ab * (0.72 + 0.24 * wave);
    }
    if (floorWashMat.current) {
      floorWashMat.current.opacity = ab * (0.24 + 0.08 * wave);
    }
    if (activeHaloRef.current) {
      activeHaloRef.current.visible = ab > 0.02;
      activeHaloRef.current.material.opacity = ab * (isDark ? 0.42 : 0.28) * (0.85 + 0.15 * wave);
    }
  });

  if (!mod) return null;
  const stateStyle = MODULE_STATE_STYLES[mod.state];
  const activeColor = inAction ? ACTIVE_YELLOW : selected ? '#38BDF8' : accent;
  const showTag = showLabel || inAction || hovered || selected || mod.state === 'error';

  const stationRotY = facingYaw + Math.PI;

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    selectModule(id, 'office');
  };
  const hover = (on: boolean) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = on ? 'pointer' : '';
    hoveredRef.current = on;
    setHovered(on);
  };

  const towerHeight = kind === 'memory' ? 2.38 : kind === 'tools' ? 2.65 : 2.22;

  // All five external AI infrastructure platforms (Tool Orchestration, Shared Memory Infrastructure,
  // Process Studio, Operations & Safety Center & Content Studio - RCP) are reconstructed as dedicated
  // 3D architectural dioramas. Render an integrated interactive hit-volume, luminous section-colored
  // outline, and telemetry HUD card so clicking, hovering, focus, and live status work seamlessly
  // without obstructing the hardware.
  if (kind === 'tools' || kind === 'memory' || kind === 'process' || kind === 'hub' || kind === 'content') {
    const isMemory = kind === 'memory';
    const isProcess = kind === 'process';
    const isHub = kind === 'hub';
    const isContent = kind === 'content';
    const isCoreTarget =
      id === 'tool_orchestration' ||
      id === 'agentic_rag' ||
      id === 'auditability' ||
      id === 'intent_detection' ||
      id === 'promptops';
    const isStm = id === 'short_term_memory';
    const sectionAccent = isMemory
      ? isStm
        ? '#00E5FF'
        : '#A855F7'
      : isProcess
        ? id === 'finops'
          ? '#00E5FF'
          : '#A855F7'
        : isHub
          ? id === 'guardrails'
            ? '#F59E0B'
            : '#00B8FF'
          : isContent
            ? id === 'image_generation'
              ? '#A855F7'
              : '#00B8FF'
            : accent;
    const outlineColor = inAction ? ACTIVE_YELLOW_BRIGHT : selected ? '#38BDF8' : sectionAccent;
    const showOutline = selected || inAction || hovered;
    const half = isCoreTarget ? (isProcess || isHub || isContent ? 1.85 : 1.62) : isMemory || isProcess || isHub || isContent ? 1.15 : 0.92;
    const labelBadgeClass = inAction
      ? isDark
        ? 'border-yellow-400/90 bg-slate-950/88 text-white shadow-[0_10px_30px_rgba(250,204,21,0.3)] ring-1 ring-yellow-300/35'
        : 'border-amber-500 bg-white/94 text-slate-950 shadow-[0_10px_28px_rgba(245,158,11,0.28)] ring-1 ring-amber-400/40'
      : selected
        ? isDark
          ? 'border-cyan-400/85 bg-slate-950/88 text-white shadow-[0_10px_28px_rgba(56,189,248,0.25)]'
          : 'border-blue-500 bg-white/94 text-slate-950 shadow-lg'
        : isDark
          ? 'border-slate-600/80 bg-slate-950/85 text-slate-100 shadow-xl'
          : 'border-slate-300 bg-white/92 text-slate-900 shadow-lg';

    return (
      <group position={position} onClick={onClick} onDoubleClick={onClick} onPointerOver={hover(true)} onPointerOut={hover(false)}>
        {/* Soft yellow beacon halo above active module (zero extra WebGL pointLight shaders) */}
        <Halo
          ref={activeHaloRef}
          position={[0, isCoreTarget ? 2.4 : 1.75, 0]}
          color={ACTIVE_YELLOW_BRIGHT}
          size={isCoreTarget ? 4.2 : 2.8}
          opacity={0}
        />

        {/* Sleek glowing yellow perimeter outline + corner light beacons when active, hovered, or selected */}
        <group position={[0, 0.028, 0]} visible={showOutline} raycast={() => null}>
          {[
            { pos: [0, 0, half] as Vec3, size: [half * 2 + 0.1, 0.032, 0.068] as Vec3 },
            { pos: [0, 0, -half] as Vec3, size: [half * 2 + 0.1, 0.032, 0.068] as Vec3 },
            { pos: [half, 0, 0] as Vec3, size: [0.068, 0.032, half * 2 + 0.1] as Vec3 },
            { pos: [-half, 0, 0] as Vec3, size: [0.068, 0.032, half * 2 + 0.1] as Vec3 },
          ].map((seg, i) => (
            <mesh key={i} position={seg.pos}>
              <boxGeometry args={seg.size} />
              <meshBasicMaterial
                ref={(el) => {
                  perimeterMats.current[i] = el;
                  if (i === 0) ringMat.current = el;
                }}
                color={outlineColor}
                transparent
                opacity={0.78}
                toneMapped={false}
                depthWrite={false}
              />
            </mesh>
          ))}

          {/* Luminous corner beacons & soft yellow floor aura when actively working */}
          {inAction && (
            <>
              <mesh position={[0, -0.005, 0]} rotation={[-Math.PI / 2, 0, 0]}>
                <planeGeometry args={[half * 2.15, half * 2.15]} />
                <meshBasicMaterial
                  ref={floorWashMat}
                  color={ACTIVE_YELLOW}
                  transparent
                  opacity={0.22}
                  blending={AdditiveBlending}
                  toneMapped={false}
                  depthWrite={false}
                />
              </mesh>
              {[
                [-half, 0.48, -half] as Vec3,
                [half, 0.48, -half] as Vec3,
                [-half, 0.48, half] as Vec3,
                [half, 0.48, half] as Vec3,
              ].map((cPos, idx) => (
                <mesh key={`pillar-${idx}`} position={cPos}>
                  <cylinderGeometry args={[0.022, 0.032, 0.96, 8]} />
                  <meshBasicMaterial
                    ref={(el) => {
                      cornerMats.current[idx] = el;
                    }}
                    color={ACTIVE_YELLOW_CORE}
                    transparent
                    opacity={0.85}
                    blending={AdditiveBlending}
                    toneMapped={false}
                    depthWrite={false}
                  />
                </mesh>
              ))}
            </>
          )}
        </group>

        {/* Transparent interactive click/hover bounding target matching the hardware silhouette */}
        <mesh position={[0, isCoreTarget ? 1.65 : 1.15, 0]}>
          <boxGeometry args={isCoreTarget ? (isProcess ? [4.2, 3.4, 1.2] : [2.8, 3.2, 2.8]) : isMemory || isProcess ? [2.2, 2.1, 2.2] : [1.4, 2.2, 1.8]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>

        {showTag && (
          <OfficeWorkTag position={[0, isCoreTarget ? 3.25 : 2.15, 0]} zIndexRange={[25, 0]}>
            <div
              className={`office-tag relative -translate-y-1/2 inline-flex max-w-[172px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 whitespace-nowrap backdrop-blur-md transition-colors ${labelBadgeClass}`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${inAction ? 'animate-pulse shadow-[0_0_8px_#FACC15]' : ''}`}
                style={{ background: inAction ? ACTIVE_YELLOW : stateStyle.color }}
              />
              <span className="truncate text-[11px] font-semibold tracking-tight">{mod.label}</span>
            </div>
          </OfficeWorkTag>
        )}
      </group>
    );
  }

  // Material tone adaptation based on current theme
  const plinthColor = isDark ? '#0C1B38' : '#E2E8F0';
  const chassisColor = isDark ? '#112040' : '#FFFFFF';
  const glassBayColor = isDark ? '#071126' : '#F1F5F9';
  const crownColor = isDark ? '#172A50' : '#E2E8F0';
  const pedestalColor = isDark ? '#132548' : '#F1F5F9';
  const touchDeckColor = isDark ? '#1E3A63' : '#E2E8F0';
  const displayFrameColor = isDark ? '#0A1936' : '#FFFFFF';

  return (
    <group position={position} onClick={onClick} onDoubleClick={onClick} onPointerOver={hover(true)} onPointerOut={hover(false)}>
      <Halo
        ref={activeHaloRef}
        position={[0, towerHeight * 0.65, 0]}
        color={ACTIVE_YELLOW_BRIGHT}
        size={2.8}
        opacity={0}
      />

      {/* Luminous floor energy pad ring */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.022, 0.15]}>
        <ringGeometry args={[0.92, 1.06, 40]} />
        <meshBasicMaterial ref={ringMat} color={activeColor} transparent opacity={0.18} depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.018, 0.15]}>
        <circleGeometry args={[0.92, 32]} />
        <meshBasicMaterial color={inAction ? ACTIVE_YELLOW : accent} transparent opacity={inAction ? 0.24 : 0.05} depthWrite={false} />
      </mesh>

      <group rotation={[0, stationRotY, 0]}>
        {/* Foundation plinth */}
        <RoundedBox args={[1.48, 0.18, 1.18]} radius={0.04} smoothness={2} position={[0, 0.09, 0.04]} castShadow receiveShadow>
          <meshStandardMaterial color={plinthColor} roughness={0.4} metalness={isDark ? 0.72 : 0.25} />
        </RoundedBox>

        {/* Main Server Monolith */}
        <RoundedBox
          args={[1.22, towerHeight, 0.78]}
          radius={0.05}
          smoothness={2}
          position={[0, 0.18 + towerHeight / 2, -0.14]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color={chassisColor} roughness={0.34} metalness={isDark ? 0.68 : 0.15} />
        </RoundedBox>

        {/* Recessed glass front bay */}
        <mesh position={[0, 0.18 + towerHeight / 2, 0.255]}>
          <boxGeometry args={[0.98, towerHeight - 0.24, 0.03]} />
          <meshStandardMaterial color={glassBayColor} roughness={0.2} metalness={isDark ? 0.5 : 0.1} />
        </mesh>

        {/* Illuminated server blade layers */}
        {[0.52, 0.86, 1.2, 1.54, 1.88, 2.16].filter((by) => by < towerHeight + 0.05).map((by, idx) => (
          <mesh key={idx} position={[0, by, 0.275]}>
            <boxGeometry args={[0.84, 0.1, 0.025]} />
            <meshStandardMaterial
              ref={idx === 2 ? glowMat : undefined}
              color={idx % 2 === 0 ? accent : secondary}
              emissive={idx % 2 === 0 ? accent : secondary}
              emissiveIntensity={1.25}
              roughness={0.22}
            />
          </mesh>
        ))}

        {/* Side vertical luminous fins */}
        {[-0.62, 0.62].map((fx, i) => (
          <mesh key={i} position={[fx, 0.18 + towerHeight / 2, -0.05]}>
            <boxGeometry args={[0.05, towerHeight - 0.16, 0.12]} />
            <meshStandardMaterial color={accent} emissive={accent} emissiveIntensity={1.35} />
          </mesh>
        ))}

        {/* Crown energy cap */}
        <RoundedBox args={[0.96, 0.12, 0.62]} radius={0.03} position={[0, 0.22 + towerHeight, -0.14]} castShadow>
          <meshStandardMaterial color={crownColor} roughness={0.32} metalness={isDark ? 0.75 : 0.3} />
        </RoundedBox>
        <mesh position={[0, 0.34 + towerHeight, -0.14]}>
          <octahedronGeometry args={[0.16, 0]} />
          <meshBasicMaterial ref={ledMat} color={accent} />
        </mesh>

        {/* Front Interactive Operator Console */}
        <group position={[0, 0, 0.52]}>
          <RoundedBox args={[0.78, 0.9, 0.32]} radius={0.03} position={[0, 0.48, 0]} castShadow>
            <meshStandardMaterial color={pedestalColor} roughness={0.42} metalness={isDark ? 0.65 : 0.2} />
          </RoundedBox>
          <RoundedBox args={[0.86, 0.05, 0.38]} radius={0.015} position={[0, 0.95, 0.04]} rotation={[0.22, 0, 0]} castShadow>
            <meshStandardMaterial color={touchDeckColor} roughness={0.35} metalness={isDark ? 0.6 : 0.25} />
          </RoundedBox>
          <mesh position={[0, 0.985, 0.05]} rotation={[-Math.PI / 2 + 0.22, 0, 0]}>
            <planeGeometry args={[0.72, 0.24]} />
            <meshBasicMaterial color={secondary} transparent opacity={0.45} />
          </mesh>
          {/* Angled Holographic Display */}
          <group position={[0, 1.46, -0.05]} rotation={[-0.1, 0, 0]}>
            <RoundedBox args={[1.06, 0.64, 0.035]} radius={0.018}>
              <meshStandardMaterial color={displayFrameColor} roughness={0.3} metalness={isDark ? 0.6 : 0.15} />
            </RoundedBox>
            <ReactiveScreen
              moduleIds={[id]}
              size={[0.98, 0.56]}
              position={[0, 0, 0.022]}
              texture={screenTex}
              idleEmissiveIntensity={0.48}
              fallbackColor={isDark ? '#0F172A' : '#FFFFFF'}
              fallbackEmissive={accent}
            />
          </group>
        </group>
      </group>

      {showTag && (
        <OfficeWorkTag position={[0, towerHeight + 0.55, 0]} zIndexRange={[25, 0]}>
          <div
            className={`office-tag relative -translate-y-1/2 inline-flex max-w-[172px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 whitespace-nowrap backdrop-blur-md transition-colors ${
              inAction
                ? isDark
                  ? 'border-yellow-400/90 bg-slate-950/90 text-white shadow-[0_6px_20px_rgba(250,204,21,0.28)] ring-1 ring-yellow-300/35'
                  : 'border-amber-500 bg-white/95 text-slate-950 shadow-[0_6px_18px_rgba(245,158,11,0.24)] ring-1 ring-amber-400/40'
                : selected
                  ? isDark
                    ? 'border-cyan-400/85 bg-slate-950/90 text-white shadow-cyan-500/20'
                    : 'border-blue-500 bg-white/95 text-slate-950 shadow-md'
                  : isDark
                    ? 'border-slate-600/80 bg-slate-950/88 text-slate-100 shadow-lg'
                    : 'border-slate-300 bg-white/94 text-slate-900 shadow-md'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${inAction ? 'animate-pulse shadow-[0_0_8px_#FACC15]' : ''}`}
              style={{ background: inAction ? ACTIVE_YELLOW : stateStyle.color }}
            />
            <span className="truncate text-[11px] font-semibold tracking-tight">{mod.label}</span>
          </div>
        </OfficeWorkTag>
      )}
    </group>
  );
}

export const Station = memo(StationImpl);
