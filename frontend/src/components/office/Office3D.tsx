import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { ACESFilmicToneMapping, MOUSE, TOUCH, Vector3, type Material, type Mesh, type Texture } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  Building2,
  Camera,
  CheckCircle2,
  ChevronDown,
  Code2,
  Eye,
  EyeOff,
  Focus,
  Hand,
  Image as ImageIcon,
  LocateFixed,
  Orbit,
  Play,
  RotateCcw,
  RotateCw,
  Sparkles,
  Users,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { shallow } from 'zustand/shallow';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import { useAgentStudioStore } from '../../store/useAgentStudioStore';
import { useWorkspaceStore } from '../../workspace/useWorkspaceStore';
import { cancelSimulation, startSimulation, startTourSimulation } from '../../services/telemetrySimulator';
import { getUser } from '../../services/auth';
import { extractLiveDeliverables, type LiveDeliverable } from '../studio/studioStorytelling';
import { AgentTelemetryPanel } from '../command/AgentTelemetryPanel';
import { ModuleTelemetryPanel } from '../command/ModuleTelemetryPanel';
import { STATE_STYLES } from '../command/agentStateStyles';
import { MODULE_STATE_STYLES } from '../command/ModuleNode';
import { Desk, DARK_PALETTE, LIGHT_PALETTE } from './Desk';
import { Station } from './Station';
import { Couriers } from './Couriers';
import { OfficeEnvironment } from './OfficeEnvironment';
import { layoutOffice, type OfficeLayout } from './officeLayout';
import {
  CAMERA_VIEW_PRESETS,
  clampPanTarget,
  computeCameraViewPosition,
  computeCampusPanBounds,
  getOfficeFocusTarget,
  getOfficeRotationCenter,
  stepOrbitAzimuth,
  type CameraViewId,
} from './officeCamera';
import { ExternalCampus, type CampusActivityRefs } from './ExternalCampus';
import { useIsDarkMode } from '../../hooks/useIsDarkMode';

/** Warm isometric 3/4 room camera vector matching diorama framing with full campus visibility. */
const VIEW_DIR = new Vector3(0.76, 0.64, 0.78).normalize();
const LABELS_KEY = 'tectonic.office.employee_labels';
export type NavInteractionMode = 'hand' | 'orbit';
const FIRST_TOUR_KEY = 'tectonic.office.first_tour_seen.v1';

function tourStorageKey(): string {
  const uid = getUser()?.id ?? 'local';
  return `${FIRST_TOUR_KEY}.${uid}`;
}

/** Glides the camera to frame the office, focus a selected employee or resource, switch camera views, or step 360° orbit. */
function CameraRig({
  layout,
  fitNonce,
  resetNonce,
  focusNonce,
  centerNonce,
  zoomDelta,
  focusTarget,
  navMode,
  cameraView,
  viewNonce,
  rotateDelta,
}: {
  layout: OfficeLayout;
  fitNonce: number;
  resetNonce: number;
  focusNonce: number;
  centerNonce: number;
  zoomDelta: { step: number; nonce: number };
  focusTarget: [number, number, number] | null;
  navMode: NavInteractionMode;
  cameraView: CameraViewId;
  viewNonce: number;
  rotateDelta: { angle: number; nonce: number };
}) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height));
  const conversationEpoch = useTelemetryStore((s) => s.conversationEpoch);
  const goal = useRef<{ pos: Vector3; target: Vector3; until: number } | null>(null);
  const didInitialFit = useRef(false);

  const bounds = useMemo(() => computeCampusPanBounds(layout), [layout]);
  const officeCenter = useMemo(() => getOfficeRotationCenter(layout), [layout]);

  // Immediately cancel automated glides when user grabs/pans/rotates/zooms so camera never fights user drag
  useEffect(() => {
    if (!controls) return;
    const onStart = () => {
      goal.current = null;
    };
    controls.addEventListener('start', onStart);
    return () => {
      controls.removeEventListener('start', onStart);
    };
  }, [controls]);

  // Keep OrbitControls mouse & touch bindings synced with active interaction mode (Hand Pan vs 360° Orbit)
  useEffect(() => {
    if (!controls) return;
    if (navMode === 'hand') {
      controls.mouseButtons.LEFT = MOUSE.PAN;
      controls.mouseButtons.RIGHT = MOUSE.ROTATE;
      controls.touches.ONE = TOUCH.PAN;
    } else {
      controls.mouseButtons.LEFT = MOUSE.ROTATE;
      controls.mouseButtons.RIGHT = MOUSE.PAN;
      controls.touches.ONE = TOUCH.ROTATE;
    }
    controls.mouseButtons.MIDDLE = MOUSE.DOLLY;
    controls.touches.TWO = TOUCH.DOLLY_PAN;
  }, [controls, navMode]);

  const explicitFitKey = `${fitNonce}:${resetNonce}`;
  const fitKey = `${Math.round(layout.radius)}:${layout.center.map((n) => Math.round(n)).join(',')}:${aspect.toFixed(1)}:${fitNonce}:${resetNonce}:${conversationEpoch}`;
  const focusKey = `${focusTarget?.join(',') ?? ''}:${focusNonce}`;

  // Initial framing on mount + explicit Fit / Reset triggers centered on the Human AI Office
  useEffect(() => {
    const isInitial = !didInitialFit.current;
    if (isInitial) {
      if (!controls) return;
      didInitialFit.current = true;
    } else if (fitNonce === 0 && resetNonce === 0) {
      return;
    }

    const target = new Vector3(...officeCenter);
    const distance = (layout.radius * 2.15 + 6.0) * Math.max(1, 1.28 / Math.max(0.4, aspect));
    const pos = target.clone().addScaledVector(VIEW_DIR, distance);
    if (isInitial) {
      camera.position.copy(pos);
      controls!.target.copy(target);
      controls!.update();
      goal.current = null;
      return;
    }
    goal.current = {
      target,
      pos,
      until: performance.now() + 900,
    };
  }, [explicitFitKey, controls]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-center pivot on the office center when switching to 360° Orbit / Auto-Orbit (preserving view direction & zoom)
  useEffect(() => {
    if (centerNonce === 0) return;
    const nextTarget = focusTarget
      ? new Vector3(focusTarget[0], focusTarget[1] + 0.85, focusTarget[2])
      : new Vector3(...officeCenter);
    const currentTarget = controls ? controls.target.clone() : nextTarget.clone();
    const offset = camera.position.clone().sub(currentTarget);
    const dist = Math.max(bounds.minDistance, Math.min(bounds.maxDistance, offset.length() || layout.radius * 2.0));
    if (offset.lengthSq() < 1e-4) {
      offset.copy(VIEW_DIR);
    } else {
      offset.normalize();
    }
    goal.current = {
      target: nextTarget,
      pos: nextTarget.clone().addScaledVector(offset, dist),
      until: performance.now() + 550,
    };
  }, [centerNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Smooth Camera View preset transition (Iso, Top-Down, Front, Right, Back, Left) around office center (or focused target)
  useEffect(() => {
    if (viewNonce === 0) return;
    const preset = CAMERA_VIEW_PRESETS.find((v) => v.id === cameraView) ?? CAMERA_VIEW_PRESETS[0];
    const currentTarget = focusTarget
      ? new Vector3(focusTarget[0], focusTarget[1] + 0.85, focusTarget[2])
      : new Vector3(...officeCenter);
    const basePos = goal.current?.pos ? goal.current.pos.clone() : camera.position.clone();
    const prevTarget = goal.current?.target
      ? goal.current.target.clone()
      : controls
        ? controls.target.clone()
        : currentTarget.clone();
    const preservedDistPos: [number, number, number] = [
      currentTarget.x + (basePos.x - prevTarget.x),
      currentTarget.y + (basePos.y - prevTarget.y),
      currentTarget.z + (basePos.z - prevTarget.z),
    ];
    const nextPos = computeCameraViewPosition(
      preservedDistPos,
      [currentTarget.x, currentTarget.y, currentTarget.z],
      preset.dir,
      bounds,
    );
    goal.current = {
      target: currentTarget,
      pos: new Vector3(...nextPos),
      until: performance.now() + 650,
    };
  }, [viewNonce, cameraView]); // eslint-disable-line react-hooks/exhaustive-deps

  // Smooth 360° azimuth step rotation (Q / E or toolbar ±90° spin) around office center (or focused target)
  useEffect(() => {
    if (rotateDelta.nonce === 0) return;
    const currentTarget = focusTarget
      ? new Vector3(focusTarget[0], focusTarget[1] + 0.85, focusTarget[2])
      : new Vector3(...officeCenter);
    const prevTarget = goal.current?.target
      ? goal.current.target.clone()
      : controls
        ? controls.target.clone()
        : currentTarget.clone();
    const basePos = goal.current?.pos ? goal.current.pos.clone() : camera.position.clone();
    const shiftedBase: [number, number, number] = [
      currentTarget.x + (basePos.x - prevTarget.x),
      currentTarget.y + (basePos.y - prevTarget.y),
      currentTarget.z + (basePos.z - prevTarget.z),
    ];
    const nextPos = stepOrbitAzimuth(
      shiftedBase,
      [currentTarget.x, currentTarget.y, currentTarget.z],
      rotateDelta.angle,
    );
    goal.current = {
      target: currentTarget,
      pos: new Vector3(...nextPos),
      until: performance.now() + 450,
    };
  }, [rotateDelta]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!focusTarget) return;
    const target = new Vector3(focusTarget[0], focusTarget[1] + 0.85, focusTarget[2]);
    const distance = Math.max(9.5, Math.min(16, layout.radius * 0.9));
    goal.current = {
      target,
      pos: target.clone().addScaledVector(VIEW_DIR, distance),
      until: performance.now() + 850,
    };
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (zoomDelta.nonce === 0) return;
    const currentTarget = goal.current?.target
      ? goal.current.target.clone()
      : controls
        ? controls.target.clone()
        : new Vector3(...layout.center);
    const basePos = goal.current?.pos ? goal.current.pos.clone() : camera.position.clone();
    const offset = basePos.sub(currentTarget);
    const dist = Math.max(
      bounds.minDistance,
      Math.min(bounds.maxDistance, offset.length() * (zoomDelta.step > 0 ? 0.8 : 1.25)),
    );
    offset.normalize().multiplyScalar(dist);
    goal.current = {
      target: currentTarget,
      pos: currentTarget.clone().add(offset),
      until: performance.now() + 450,
    };
  }, [zoomDelta]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((_, rawDelta) => {
    const g = goal.current;
    if (g) {
      const dt = Math.min(rawDelta, 0.05);
      const blend = 1 - Math.exp(-8.5 * dt);
      camera.position.lerp(g.pos, blend);
      controls?.target.lerp(g.target, blend);
      controls?.update();
      if (performance.now() > g.until) goal.current = null;
    }

    // Enforce sensible campus pan bounds while preserving exact camera angle
    if (controls) {
      const clamped = clampPanTarget([controls.target.x, controls.target.y, controls.target.z], bounds);
      if (
        clamped[0] !== controls.target.x ||
        clamped[1] !== controls.target.y ||
        clamped[2] !== controls.target.z
      ) {
        const dx = clamped[0] - controls.target.x;
        const dy = clamped[1] - controls.target.y;
        const dz = clamped[2] - controls.target.z;
        controls.target.set(clamped[0], clamped[1], clamped[2]);
        camera.position.set(camera.position.x + dx, camera.position.y + dy, camera.position.z + dz);
      }
    }
  });
  return null;
}

function Scene({
  showLabels,
  fitNonce,
  resetNonce,
  focusNonce,
  centerNonce,
  zoomDelta,
  navMode,
  cameraView,
  viewNonce,
  rotateDelta,
  autoOrbit,
  isDark,
}: {
  showLabels: boolean;
  fitNonce: number;
  resetNonce: number;
  focusNonce: number;
  centerNonce: number;
  zoomDelta: { step: number; nonce: number };
  navMode: NavInteractionMode;
  cameraView: CameraViewId;
  viewNonce: number;
  rotateDelta: { angle: number; nonce: number };
  autoOrbit: boolean;
  isDark: boolean;
}) {
  const palette = isDark ? DARK_PALETTE : LIGHT_PALETTE;
  const topology = useTelemetryStore(
    (s) => ({
      order: s.agentOrder,
      parents: s.agentOrder.map((id) => s.agents[id]?.parentId ?? '').join('|'),
      modules: s.moduleOrder,
    }),
    shallow,
  );
  const layout = useMemo(() => {
    const { agents } = useTelemetryStore.getState();
    return layoutOffice(topology.order, agents, topology.modules);
  }, [topology]);

  const selectedAgentId = useTelemetryStore((s) => s.selectedAgentId);
  const selectedModuleId = useTelemetryStore((s) => s.selectedModuleId);
  const focusTarget = getOfficeFocusTarget(layout, selectedAgentId, selectedModuleId);
  const shadowExtent = Math.max(34, layout.radius + 10);
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);

  // Boost anisotropic filtering across all canvas/screen/sign textures so angled views remain ultra-sharp
  useEffect(() => {
    const maxAniso = Math.min(8, gl.capabilities.getMaxAnisotropy());
    if (maxAniso <= 1) return;
    const seen = new Set<Texture>();
    const bump = (tex: Texture | null | undefined) => {
      if (!tex || seen.has(tex)) return;
      seen.add(tex);
      if (tex.anisotropy < maxAniso) {
        tex.anisotropy = maxAniso;
        tex.needsUpdate = true;
      }
    };
    scene.traverse((obj) => {
      const mat = (obj as Mesh).material as (Material & { map?: Texture | null; emissiveMap?: Texture | null }) | Material[] | undefined;
      if (!mat) return;
      if (Array.isArray(mat)) {
        for (const m of mat) {
          const typed = m as Material & { map?: Texture | null; emissiveMap?: Texture | null };
          bump(typed.map);
          bump(typed.emissiveMap);
        }
      } else {
        bump(mat.map);
        bump(mat.emissiveMap);
      }
    });
  }, [gl, scene, layout, isDark]);

  // Shared campus activity refs passed to Couriers (writer) and ExternalCampus (reader)
  const activityRef = useRef<CampusActivityRefs>({
    activeBridges: new Set(),
    activeZones: new Set(),
  });

  const bounds = useMemo(() => computeCampusPanBounds(layout), [layout]);
  const bgColor = isDark ? '#040B1A' : '#EDE6DB';
  // Keep atmospheric fog far beyond campus edges so distant modules stay clear while panning
  const fogArgs: [string, number, number] = [
    bgColor,
    Math.max(92, layout.radius * 3.2),
    Math.max(280, layout.radius * 9.0),
  ];

  return (
    <>
      {/* Background & atmospheric depth adapting to Light & Dark theme */}
      <color attach="background" args={[bgColor]} />
      <fog attach="fog" args={fogArgs} />

      {/* Campus ambient and hemisphere lighting */}
      <ambientLight intensity={isDark ? 0.68 : 0.88} color={isDark ? '#DCEBFF' : '#FFFBF5'} />
      <hemisphereLight args={[isDark ? '#1E293B' : '#FFFDF7', isDark ? '#020617' : '#D1C4B2', isDark ? 0.85 : 0.95]} />

      {/* Main directional light casting crisp architectural shadows */}
      <directionalLight
        position={[layout.center[0] - 16, 28, layout.center[2] - 14]}
        intensity={isDark ? 1.85 : 2.15}
        color={isDark ? '#F8FAFC' : '#FFF7E6'}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-near={2}
        shadow-camera-far={115}
        shadow-camera-left={-shadowExtent}
        shadow-camera-right={shadowExtent}
        shadow-camera-top={shadowExtent}
        shadow-camera-bottom={-shadowExtent}
        shadow-bias={-0.00025}
        shadow-normalBias={0.02}
      />
      {/* Cool secondary rim/fill light from opposite campus quadrant */}
      <directionalLight
        position={[layout.center[0] + 20, 16, layout.center[2] + 18]}
        intensity={isDark ? 0.62 : 0.65}
        color={isDark ? '#38BDF8' : '#E0EDFF'}
      />

      {/* Warm natural interior pendant & lounge lights preserving the cozy human office */}
      <pointLight position={[-7.2, 3.2, -6.4]} color="#FFE8B8" intensity={isDark ? 1.2 : 0.85} distance={16} decay={2} />
      <pointLight position={[7.4, 3.2, -6.4]} color="#FFE8B8" intensity={isDark ? 1.2 : 0.85} distance={16} decay={2} />
      <pointLight position={[-7.5, 2.2, 7.2]} color="#FFDDA1" intensity={isDark ? 1.0 : 0.75} distance={12} decay={2} />
      <pointLight position={[0.0, 3.4, 0.0]} color="#FFF7ED" intensity={isDark ? 1.1 : 0.9} distance={18} decay={2} />

      {/* Domain-specific glowing point lights illuminating each external facility platform */}
      {/* 1. DATA & KNOWLEDGE / MEMORY (Purple) */}
      <pointLight position={[0.0, 4.4, -20.2]} color="#C084FC" intensity={isDark ? 3.4 : 1.95} distance={26} decay={2} />
      {/* 2. OPERATIONS & SAFETY (Electric Cyan) */}
      <pointLight position={[-22.5, 4.0, -16.2]} color="#00E5FF" intensity={isDark ? 2.9 : 1.85} distance={24} decay={2} />
      {/* 3. PROCESSING & GOVERNANCE / PROCESS STUDIO (Magenta / Pink) */}
      <pointLight position={[22.5, 4.0, -16.2]} color="#F472B6" intensity={isDark ? 3.1 : 1.85} distance={24} decay={2} />
      {/* 4. PROMPTOPS & CREATIVE AI / CONTENT STUDIO (Cyan / Sky-Blue) */}
      <pointLight position={[-22.8, 3.8, 1.8]} color="#38BDF8" intensity={isDark ? 2.8 : 1.75} distance={24} decay={2} />
      {/* 5. TOOL ORCHESTRATION (Golden Amber) */}
      <pointLight position={[22.8, 3.8, 1.8]} color="#FBBF24" intensity={isDark ? 3.3 : 1.95} distance={24} decay={2} />

      {/* Surrounding Futuristic External AI Infrastructure Campus (adapts to Dark & Light) */}
      <ExternalCampus layout={layout} activityRef={activityRef} isDark={isDark} />

      {/* Sunlit modern isometric office shell, glass partitions, lounge, cafe, plants & conference room */}
      <OfficeEnvironment layout={layout} />

      {/* Interactive Live Resource Workstations (Tectonic Modules) */}
      {Object.entries(layout.stations).map(([id, pos]) => (
        <Station
          key={id}
          id={id}
          position={pos}
          facingYaw={layout.stationFacings[id]}
          palette={palette}
          showLabel={showLabels}
          isDark={isDark}
        />
      ))}

      {/* Modern Ergonomic Employee Desks & Chairs */}
      {Object.entries(layout.desks).map(([id, pos]) => (
        <Desk key={id} id={id} position={pos} palette={palette} showLabel={showLabels} />
      ))}

      {/* Living Articulated Human Employees with A* Pathfinding & Real Telemetry Workflows */}
      <Couriers layout={layout} showLabels={showLabels} activityRef={activityRef} />

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.14}
        enablePan
        panSpeed={1.35}
        screenSpacePanning={false}
        enableRotate
        rotateSpeed={1.0}
        enableZoom
        zoomSpeed={1.05}
        autoRotate={autoOrbit}
        autoRotateSpeed={1.25}
        mouseButtons={
          navMode === 'hand'
            ? { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }
            : { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN }
        }
        touches={
          navMode === 'hand'
            ? { ONE: TOUCH.PAN, TWO: TOUCH.DOLLY_PAN }
            : { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN }
        }
        minAzimuthAngle={-Infinity}
        maxAzimuthAngle={Infinity}
        minPolarAngle={0.04}
        maxPolarAngle={1.48}
        minDistance={bounds.minDistance}
        maxDistance={bounds.maxDistance}
      />
      <CameraRig
        layout={layout}
        fitNonce={fitNonce}
        resetNonce={resetNonce}
        focusNonce={focusNonce}
        centerNonce={centerNonce}
        zoomDelta={zoomDelta}
        focusTarget={focusTarget}
        navMode={navMode}
        cameraView={cameraView}
        viewNonce={viewNonce}
        rotateDelta={rotateDelta}
      />
    </>
  );
}

function Hud({
  onFit,
  onReset,
  onFocus,
  onZoomIn,
  onZoomOut,
  hasFocus,
  navMode,
  onSetNavMode,
  cameraView,
  onSelectCameraView,
  onStepRotate,
  autoOrbit,
  onToggleAutoOrbit,
  showLabels,
  toggleLabels,
  isDark,
}: {
  onFit: () => void;
  onReset: () => void;
  onFocus: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  hasFocus: boolean;
  navMode: NavInteractionMode;
  onSetNavMode: (mode: NavInteractionMode) => void;
  cameraView: CameraViewId;
  onSelectCameraView: (id: CameraViewId) => void;
  onStepRotate: (angle: number) => void;
  autoOrbit: boolean;
  onToggleAutoOrbit: () => void;
  showLabels: boolean;
  toggleLabels: () => void;
  isDark: boolean;
}) {
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!viewMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) {
        setViewMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [viewMenuOpen]);

  const activePreset = CAMERA_VIEW_PRESETS.find((v) => v.id === cameraView) ?? CAMERA_VIEW_PRESETS[0];
  const working = useTelemetryStore((s) =>
    s.agentOrder.filter((id) => ['thinking', 'tool_execution', 'running'].includes(s.agents[id]?.state ?? '')).length,
  );
  const staff = useTelemetryStore((s) => s.agentOrder.length);
  const serving = useTelemetryStore((s) => {
    const cutoff = Date.now() / 1000 - 1.6;
    return s.moduleOrder.filter(
      (id) => ['busy', 'booting'].includes(s.modules[id]?.state ?? '') || (s.moduleCalls[id]?.at(-1)?.startedAt ?? 0) > cutoff,
    ).length;
  });
  const modules = useTelemetryStore((s) => s.moduleOrder.length);

  const pillSurface = isDark
    ? 'rounded-xl border border-slate-700/90 bg-slate-950/96 shadow-[0_10px_28px_rgba(0,0,0,0.65)] ring-1 ring-white/5 text-slate-50'
    : 'rounded-xl border border-slate-300 bg-white/98 shadow-[0_8px_24px_rgba(15,23,42,0.14)] ring-1 ring-slate-900/5 text-slate-900';

  const pillBtn = isDark
    ? 'flex h-7 items-center gap-1.5 px-2.5 text-[12px] font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-40'
    : 'flex h-7 items-center gap-1.5 px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-stone-100 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-40';

  const iconBtn = isDark
    ? 'flex h-7 w-7 items-center justify-center rounded-lg text-slate-300 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35'
    : 'flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-stone-100 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-35';

  return (
    <>
      {/* Responsive Top HUD Bar: auto-adapts & wraps cleanly to any Office3D panel width without overlap */}
      <div className="pointer-events-none absolute inset-x-2.5 top-2.5 sm:inset-x-3 sm:top-3 z-10 flex flex-wrap items-start justify-between gap-1.5 sm:gap-2">
        {/* Live Office Stats Pill */}
        <div className={`pointer-events-auto flex max-w-full flex-wrap items-center gap-x-2.5 sm:gap-x-3 gap-y-1 px-2.5 sm:px-3 py-1 sm:py-1.5 ${pillSurface}`}>
          <span className="flex items-center gap-1.5">
            <Users className={`h-3.5 w-3.5 shrink-0 ${isDark ? 'text-cyan-400' : 'text-blue-600'}`} />
            <Stat value={working} of={staff} label="agents working" color={STATE_STYLES.running.color} isDark={isDark} />
          </span>
          <span className={`h-3.5 w-px ${isDark ? 'bg-white/15' : 'bg-stone-300'}`} />
          <span className="flex items-center gap-1.5">
            <Wrench className={`h-3.5 w-3.5 shrink-0 ${isDark ? 'text-amber-400' : 'text-amber-600'}`} />
            <Stat value={serving} of={modules} label="modules serving" color={MODULE_STATE_STYLES.busy.color} isDark={isDark} />
          </span>
        </div>

        {/* Camera & Simulation Controls */}
        <div className="pointer-events-auto ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
          {/* Compact Hand Pan vs 360° Orbit Switch */}
          <div
            className={`flex items-center gap-0.5 p-0.5 ${pillSurface}`}
            role="group"
            aria-label="Mouse drag mode"
          >
            <button
              type="button"
              onClick={() => onSetNavMode('hand')}
              aria-pressed={navMode === 'hand'}
              title="Hand Drag — left-drag pans the office, right-drag rotates 360° (H)"
              className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium transition-colors ${
                navMode === 'hand'
                  ? isDark
                    ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                    : 'bg-blue-600 text-white shadow-sm'
                  : isDark
                    ? 'text-slate-300 hover:bg-white/10 hover:text-white'
                    : 'text-slate-600 hover:bg-stone-100 hover:text-slate-950'
              }`}
            >
              <Hand className="h-3.5 w-3.5 shrink-0" />
              <span>Hand</span>
            </button>
            <button
              type="button"
              onClick={() => onSetNavMode('orbit')}
              aria-pressed={navMode === 'orbit'}
              title="360° Orbit — left-drag rotates 360° around the office, right-drag pans (O)"
              className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium transition-colors ${
                navMode === 'orbit'
                  ? isDark
                    ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                    : 'bg-blue-600 text-white shadow-sm'
                  : isDark
                    ? 'text-slate-300 hover:bg-white/10 hover:text-white'
                    : 'text-slate-600 hover:bg-stone-100 hover:text-slate-950'
              }`}
            >
              <Orbit className="h-3.5 w-3.5 shrink-0" />
              <span>360°</span>
            </button>
          </div>

          {/* Camera View Preset Selector + 360° Spin Controls */}
          <div ref={viewMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setViewMenuOpen((o) => !o)}
              aria-expanded={viewMenuOpen}
              title="Camera View presets & 360° rotation"
              className={`${pillSurface} ${pillBtn} h-8`}
            >
              <Camera className={`h-3.5 w-3.5 shrink-0 ${isDark ? 'text-cyan-400' : 'text-blue-600'}`} />
              <span className="whitespace-nowrap">{activePreset.shortLabel}</span>
              <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${viewMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {viewMenuOpen && (
              <div
                className={`absolute right-0 top-full z-30 mt-1.5 w-48 rounded-xl border p-1.5 shadow-2xl ${
                  isDark
                    ? 'border-slate-700 bg-slate-950 text-slate-100'
                    : 'border-slate-300 bg-white text-slate-900'
                }`}
              >
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Camera View
                </div>
                {CAMERA_VIEW_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      onSelectCameraView(preset.id);
                      setViewMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] font-medium transition-colors ${
                      cameraView === preset.id
                        ? isDark
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'bg-blue-50 text-blue-700'
                        : isDark
                          ? 'text-slate-200 hover:bg-white/10'
                          : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span>{preset.label}</span>
                    {cameraView === preset.id && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                  </button>
                ))}
                <div className={`my-1 h-px ${isDark ? 'bg-white/10' : 'bg-slate-200'}`} />
                <div className="flex items-center gap-1 px-1 py-0.5">
                  <button
                    type="button"
                    onClick={() => onStepRotate(-Math.PI / 2)}
                    title="Rotate 90° left (Q)"
                    className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium ${
                      isDark ? 'bg-white/5 text-slate-200 hover:bg-white/10' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>-90°</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onStepRotate(Math.PI / 2)}
                    title="Rotate 90° right (E)"
                    className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium ${
                      isDark ? 'bg-white/5 text-slate-200 hover:bg-white/10' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    <RotateCw className="h-3 w-3" />
                    <span>+90°</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={onToggleAutoOrbit}
                  className={`mt-1 flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[12px] font-medium transition-colors ${
                    autoOrbit
                      ? isDark
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'bg-blue-600 text-white'
                      : isDark
                        ? 'text-slate-200 hover:bg-white/10'
                        : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Orbit className="h-3.5 w-3.5" />
                    <span>360° Auto-Orbit</span>
                  </span>
                  <span className="text-[10px] font-semibold uppercase">{autoOrbit ? 'On' : 'Off'}</span>
                </button>
              </div>
            )}
          </div>

          <div className={`flex flex-wrap items-center gap-0.5 p-0.5 ${pillSurface}`}>
            <button
              type="button"
              className={`flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] font-medium transition-colors ${isDark
                ? 'text-cyan-400 hover:bg-white/10 hover:text-cyan-200'
                : 'text-blue-700 hover:bg-blue-50 hover:text-blue-900'
                }`}
              onClick={() => void startSimulation()}
              title="Simulate an employee workflow across the office"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>Simulate</span>
            </button>
            <button
              type="button"
              className={iconBtn}
              onClick={onZoomIn}
              title="Zoom in (+)"
              aria-label="Zoom in"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={iconBtn}
              onClick={onZoomOut}
              title="Zoom out (-)"
              aria-label="Zoom out"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={iconBtn}
              onClick={onFocus}
              disabled={!hasFocus}
              title={hasFocus ? 'Focus camera on selected employee or workstation' : 'Select an employee or workstation to focus'}
              aria-label="Focus on selection"
            >
              <LocateFixed className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className={iconBtn}
              onClick={onReset}
              title="Reset camera and clear selection"
              aria-label="Reset camera"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            className={`${pillSurface} ${pillBtn} h-8`}
            onClick={onFit}
            title="Frame the entire 3D office and external campus"
          >
            <Focus className={`h-3.5 w-3.5 shrink-0 ${isDark ? 'text-cyan-400' : 'text-blue-600'}`} />
            <span>Fit</span>
          </button>

          <button
            type="button"
            className={`${pillSurface} ${pillBtn} h-8`}
            onClick={toggleLabels}
            title={showLabels ? 'Show employee tags only on hover or active tasks' : 'Always show all employee tags'}
          >
            {showLabels ? (
              <Eye className={`h-3.5 w-3.5 shrink-0 ${isDark ? 'text-cyan-400' : 'text-blue-600'}`} />
            ) : (
              <EyeOff className={`h-3.5 w-3.5 shrink-0 ${isDark ? 'text-slate-400' : 'text-slate-500'}`} />
            )}
            <span className="whitespace-nowrap">Labels: {showLabels ? 'always' : 'on hover'}</span>
          </button>
        </div>
      </div>

      {/* Bottom Human Workflow Status Legend (auto-wraps cleanly inside container width) */}
      <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 sm:inset-x-3 sm:bottom-3 z-10 flex items-end justify-start">
        <div
          className={`flex max-w-full flex-wrap items-center gap-x-2.5 sm:gap-x-3.5 gap-y-1 px-2.5 sm:px-3.5 py-1 sm:py-1.5 text-[10.5px] sm:text-[11.5px] ${isDark ? 'text-slate-200' : 'text-slate-700'
            } ${pillSurface}`}
        >
          {[
            { label: 'Thinking', color: '#EAB308' },
            { label: 'Calling tool', color: '#2563EB' },
            { label: 'Ready', color: '#10B981' },
            { label: 'Error', color: '#EF4444' },
          ].map(({ label, color }) => (
            <span key={label} className="flex items-center gap-1.5 whitespace-nowrap font-medium">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
              {label}
            </span>
          ))}
          <span className="flex items-center gap-1.5 whitespace-nowrap font-medium">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#38BDF8' }} />
            Courier - delegation
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap font-medium">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#A855F7' }} />
            Courier - module call
          </span>
        </div>
      </div>
    </>
  );
}

function Stat({ value, of, label, color, isDark }: { value: number; of: number; label: string; color: string; isDark: boolean }) {
  return (
    <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
      <span className="font-mono text-[14px] font-bold tabular-nums" style={{ color: value > 0 ? color : (isDark ? '#F8FAFC' : '#0F172A') }}>
        {value}
      </span>
      <span className={`text-[12.5px] font-medium ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
        / {of} {label}
      </span>
    </span>
  );
}

function EmptyOffice({ isDark }: { isDark: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
      <div
        className={`pointer-events-auto max-w-xs rounded-2xl border p-5 text-center shadow-2xl backdrop-blur-md ${isDark
          ? 'border-white/10 bg-slate-950/92 text-white'
          : 'border-stone-300/90 bg-white/94 text-slate-900'
          }`}
      >
        <Building2 className={`mx-auto mb-2 h-6 w-6 ${isDark ? 'text-amber-500' : 'text-amber-600'}`} />
        <h3 className={`typo-panel-heading ${isDark ? 'text-white' : 'text-slate-900'}`}>The office is ready for the team</h3>
        <p className={`typo-secondary mt-1 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
          Employees take their desks as agents come online and walk to specialized workstations as tasks execute.
        </p>
        <button
          type="button"
          onClick={() => void startTourSimulation()}
          className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-sm hover:bg-blue-700"
        >
          <Play className="h-3.5 w-3.5" /> Watch 15s Office Tour
        </button>
      </div>
    </div>
  );
}

function LiveDeliverablesOverlay({ isDark }: { isDark: boolean }) {
  const toolCalls = useTelemetryStore((s) => s.toolCalls);
  const moduleCalls = useTelemetryStore((s) => s.moduleCalls);
  const [dismissed, setDismissed] = useState<string[]>([]);

  const deliverables = useMemo(
    () => extractLiveDeliverables(toolCalls, moduleCalls).filter((d) => !dismissed.includes(d.id)),
    [toolCalls, moduleCalls, dismissed],
  );

  if (deliverables.length === 0) return null;

  const openDeliverable = async (item: LiveDeliverable) => {
    if (item.kind === 'code') {
      const studio = useAgentStudioStore.getState();
      await studio.refreshCreatedAgents();
      const match = useAgentStudioStore.getState().createdAgents.find((a) => a.name === item.projectName);
      if (match) studio.setSelectedAgent(match);
      useWorkspaceStore.getState().reveal('inspector');
    } else {
      useWorkspaceStore.getState().reveal('images');
    }
  };

  return (
    <div className="pointer-events-none absolute left-2.5 right-2.5 bottom-[68px] sm:left-auto sm:right-3 sm:bottom-14 z-20 flex sm:w-[272px] flex-col gap-2">
      {deliverables.map((item) => (
        <div
          key={item.id}
          className={`pointer-events-auto rounded-xl border p-2.5 shadow-xl backdrop-blur-xl transition-all ${
            isDark
              ? 'border-white/15 bg-slate-950/92 text-slate-100 shadow-black/60'
              : 'border-slate-300/90 bg-white/95 text-slate-900 shadow-slate-900/15'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                  item.kind === 'code'
                    ? 'bg-sky-500/15 text-sky-500 dark:text-sky-400'
                    : 'bg-fuchsia-500/15 text-fuchsia-500 dark:text-fuchsia-400'
                }`}
              >
                {item.kind === 'code' ? <Code2 className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[12px] font-semibold">{item.title}</span>
                  {item.kind === 'code' && item.verified && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.2 text-[9.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      AST
                    </span>
                  )}
                </div>
                <p className={`truncate text-[10.5px] ${isDark ? 'text-slate-400' : 'text-slate-600'}`} title={item.subtitle}>
                  {item.subtitle}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDismissed((prev) => [...prev, item.id])}
              className={`rounded p-0.5 transition-colors ${isDark ? 'text-slate-500 hover:bg-white/10 hover:text-slate-200' : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'}`}
              title="Dismiss deliverable"
              aria-label="Dismiss deliverable"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {item.kind === 'code' && item.files.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {item.files.slice(0, 4).map((f) => (
                <span
                  key={f}
                  className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                    isDark ? 'bg-white/[0.06] text-slate-300' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {f}
                </span>
              ))}
            </div>
          )}

          {item.kind === 'image' && item.urls[0] && (
            <img
              src={item.urls[0]}
              alt={item.prompt}
              className="mt-2 h-20 w-full rounded-lg object-cover border border-white/10"
            />
          )}

          <div className="mt-2 flex items-center justify-between gap-2">
            <span className={`text-[10px] font-mono ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
              {item.kind === 'code' ? 'code_generator' : item.model}
            </span>
            <button
              type="button"
              onClick={() => void openDeliverable(item)}
              className="rounded-md bg-sky-500/15 hover:bg-sky-500/25 px-2 py-0.5 text-[10.5px] font-semibold text-sky-700 dark:text-sky-300 transition-colors"
            >
              {item.kind === 'code' ? 'Inspect Code' : 'Open Images'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Living 3D AI Office view mirroring live Tectonic telemetry with articulated human employees. */
export function Office3D() {
  const isDark = useIsDarkMode();

  const [showLabels, setShowLabels] = useState(() => {
    try {
      return localStorage.getItem(LABELS_KEY) === 'always';
    } catch {
      return false;
    }
  });
  const toggleLabels = () =>
    setShowLabels((v) => {
      try {
        localStorage.setItem(LABELS_KEY, v ? 'hover' : 'always');
      } catch {
        /* not persisted */
      }
      return !v;
    });
  const [fitNonce, setFitNonce] = useState(0);
  const [resetNonce, setResetNonce] = useState(0);
  const [focusNonce, setFocusNonce] = useState(0);
  const [centerNonce, setCenterNonce] = useState(0);
  const [zoomDelta, setZoomDelta] = useState<{ step: number; nonce: number }>({ step: 0, nonce: 0 });
  const [navMode, setNavMode] = useState<NavInteractionMode>('hand');
  const [cameraView, setCameraView] = useState<CameraViewId>('iso');
  const [viewNonce, setViewNonce] = useState(0);
  const [rotateDelta, setRotateDelta] = useState<{ angle: number; nonce: number }>({ angle: 0, nonce: 0 });
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [tourBanner, setTourBanner] = useState(false);

  const empty = useTelemetryStore((s) => s.agentOrder.length === 0 && s.moduleOrder.length === 0);
  const isSimulating = useTelemetryStore((s) => s.isSimulating);
  const selectedAgentId = useTelemetryStore((s) => s.selectedAgentId);
  const selectedModuleId = useTelemetryStore((s) => s.selectedModuleId);
  const hasFocus = !!(selectedAgentId || selectedModuleId);
  const selectAgent = useTelemetryStore((s) => s.selectAgent);
  const selectModule = useTelemetryStore((s) => s.selectModule);

  useEffect(() => () => {
    document.body.style.cursor = '';
  }, []);

  // Keyboard shortcuts: H = Hand Pan, O = 360° Orbit (office-centered), Q/E = Rotate 45°, V = Cycle Camera View
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'h' || e.key === 'H') {
        setNavMode('hand');
      } else if (e.key === 'o' || e.key === 'O') {
        setNavMode('orbit');
        setCenterNonce((n) => n + 1);
      } else if (e.key === 'q' || e.key === 'Q') {
        setAutoOrbit(false);
        setRotateDelta((r) => ({ angle: -Math.PI / 4, nonce: r.nonce + 1 }));
      } else if (e.key === 'e' || e.key === 'E') {
        setAutoOrbit(false);
        setRotateDelta((r) => ({ angle: Math.PI / 4, nonce: r.nonce + 1 }));
      } else if (e.key === 'v' || e.key === 'V') {
        setAutoOrbit(false);
        setCameraView((curr) => {
          const idx = CAMERA_VIEW_PRESETS.findIndex((p) => p.id === curr);
          return CAMERA_VIEW_PRESETS[(idx + 1) % CAMERA_VIEW_PRESETS.length].id;
        });
        setViewNonce((n) => n + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Native hardware-composited hand cursor state + pointer capture for dragging outside canvas bounds
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const hasCapturedRef = useRef(false);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const captureElRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.button !== 0) return;
      isDraggingRef.current = true;
      hasCapturedRef.current = false;
      activePointerIdRef.current = e.pointerId;
      dragOriginRef.current = { x: e.clientX, y: e.clientY };
      captureElRef.current = (e.target as HTMLElement | null) ?? host;
      host.classList.add('office-hand-grabbing');
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!isDraggingRef.current || hasCapturedRef.current || !dragOriginRef.current) return;
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
      if (Math.hypot(e.clientX - dragOriginRef.current.x, e.clientY - dragOriginRef.current.y) > 3) {
        hasCapturedRef.current = true;
        try {
          captureElRef.current?.setPointerCapture(e.pointerId);
        } catch {
          /* ignore if element cannot capture pointer */
        }
      }
    };

    const endDrag = (e: PointerEvent) => {
      if (!isDraggingRef.current) return;
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
      const targetEl = captureElRef.current ?? host;
      const wasCaptured = hasCapturedRef.current;
      isDraggingRef.current = false;
      hasCapturedRef.current = false;
      dragOriginRef.current = null;
      activePointerIdRef.current = null;
      captureElRef.current = null;
      host.classList.remove('office-hand-grabbing');

      if (wasCaptured) {
        try {
          if (targetEl.hasPointerCapture?.(e.pointerId)) {
            targetEl.releasePointerCapture(e.pointerId);
          }
        } catch {
          /* ignore */
        }
      }
    };

    const onBlur = () => {
      isDraggingRef.current = false;
      hasCapturedRef.current = false;
      dragOriginRef.current = null;
      activePointerIdRef.current = null;
      captureElRef.current = null;
      host.classList.remove('office-hand-grabbing');
    };

    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('blur', onBlur);

    return () => {
      host.removeEventListener('pointerdown', onPointerDown);
      host.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
      window.removeEventListener('blur', onBlur);
      host.classList.remove('office-hand-grabbing');
    };
  }, []);

  // First-login live Office Activity Tour: runs once automatically when a new user lands in an empty office
  useEffect(() => {
    if (!empty || isSimulating) return;
    let seen = false;
    try {
      seen = localStorage.getItem(tourStorageKey()) === '1';
    } catch {
      seen = true;
    }
    if (seen) return;

    const timer = window.setTimeout(() => {
      const s = useTelemetryStore.getState();
      if (s.agentOrder.length > 0 || s.moduleOrder.length > 0 || s.isSimulating) return;
      try {
        localStorage.setItem(tourStorageKey(), '1');
      } catch {
        /* ignore */
      }
      setTourBanner(true);
      void startTourSimulation();
    }, 550);

    return () => window.clearTimeout(timer);
  }, [empty, isSimulating]);

  useEffect(() => {
    if (!isSimulating && tourBanner) {
      const doneTimer = window.setTimeout(() => setTourBanner(false), 3500);
      return () => window.clearTimeout(doneTimer);
    }
  }, [isSimulating, tourBanner]);

  const studioBackdrop = isDark
    ? 'radial-gradient(ellipse at 50% 35%, #071536 0%, #040B1D 60%, #020614 100%)'
    : 'radial-gradient(ellipse at 50% 40%, #FAF7F2 0%, #EFE8DD 55%, #E2D7C5 100%)';

  return (
    <div
      className="relative h-full w-full overflow-hidden select-none transition-colors duration-500"
      style={{ background: studioBackdrop }}
      onDragStart={(e) => e.preventDefault()}
    >
      <div
        ref={canvasHostRef}
        className={`${navMode === 'hand' ? 'office-hand-cursor' : 'cursor-grab active:cursor-grabbing'} relative h-full w-full touch-none select-none`}
      >
        <Canvas
          shadows
          dpr={[1, 2]}
          camera={{ fov: 26, position: [28, 22, 28], near: 0.2, far: 450 }}
          gl={{
            antialias: true,
            alpha: true,
            powerPreference: 'high-performance',
            toneMapping: ACESFilmicToneMapping,
            toneMappingExposure: isDark ? 1.04 : 1.08,
          }}
          onPointerMissed={() => {
            const s = useTelemetryStore.getState();
            if (s.selectionOrigin === 'office') {
              selectAgent(null);
              selectModule(null);
            }
          }}
        >
          <Suspense fallback={null}>
            <Scene
              showLabels={showLabels}
              fitNonce={fitNonce}
              resetNonce={resetNonce}
              focusNonce={focusNonce}
              centerNonce={centerNonce}
              zoomDelta={zoomDelta}
              navMode={navMode}
              cameraView={cameraView}
              viewNonce={viewNonce}
              rotateDelta={rotateDelta}
              autoOrbit={autoOrbit}
              isDark={isDark}
            />
          </Suspense>
        </Canvas>
      </div>
      <Hud
        onFit={() => {
          setAutoOrbit(false);
          setCameraView('iso');
          setFitNonce((n) => n + 1);
        }}
        onReset={() => {
          selectAgent(null);
          selectModule(null);
          setAutoOrbit(false);
          setCameraView('iso');
          setResetNonce((n) => n + 1);
        }}
        onFocus={() => {
          if (hasFocus) setFocusNonce((n) => n + 1);
        }}
        onZoomIn={() => setZoomDelta((z) => ({ step: 1, nonce: z.nonce + 1 }))}
        onZoomOut={() => setZoomDelta((z) => ({ step: -1, nonce: z.nonce + 1 }))}
        hasFocus={hasFocus}
        navMode={navMode}
        onSetNavMode={(mode) => {
          setNavMode(mode);
          if (mode === 'orbit') {
            setCenterNonce((n) => n + 1);
          }
        }}
        cameraView={cameraView}
        onSelectCameraView={(id) => {
          setAutoOrbit(false);
          setCameraView(id);
          setViewNonce((n) => n + 1);
        }}
        onStepRotate={(angle) => {
          setAutoOrbit(false);
          setRotateDelta((r) => ({ angle, nonce: r.nonce + 1 }));
        }}
        autoOrbit={autoOrbit}
        onToggleAutoOrbit={() =>
          setAutoOrbit((v) => {
            if (!v) setCenterNonce((n) => n + 1);
            return !v;
          })
        }
        showLabels={showLabels}
        toggleLabels={toggleLabels}
        isDark={isDark}
      />
      {tourBanner && (
        <div className="pointer-events-none absolute inset-x-0 top-14 z-20 flex justify-center px-3">
          <div
            className={`pointer-events-auto flex items-center gap-2.5 rounded-full border px-3.5 py-1.5 text-[11.5px] font-medium shadow-xl backdrop-blur-xl ${
              isDark
                ? 'border-cyan-400/40 bg-slate-950/92 text-cyan-200'
                : 'border-blue-300 bg-white/95 text-slate-800'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-cyan-500 shrink-0" />
            <span>
              {isSimulating
                ? 'Live Office Activity Tour · Watching agents collaborate across Guardrails, Memory & Codegen'
                : 'Office Tour Complete · Pick a Launchpad card to start'}
            </span>
            {isSimulating ? (
              <button
                type="button"
                onClick={() => {
                  cancelSimulation();
                  setTourBanner(false);
                }}
                className="rounded-full bg-rose-500/15 hover:bg-rose-500/25 px-2 py-0.5 text-[10.5px] font-semibold text-rose-500 dark:text-rose-300"
              >
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setTourBanner(false)}
                className="rounded-full p-0.5 hover:bg-white/10"
                aria-label="Dismiss tour banner"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}
      {empty && <EmptyOffice isDark={isDark} />}
      <LiveDeliverablesOverlay isDark={isDark} />
      <AgentTelemetryPanel host="office" />
      <ModuleTelemetryPanel host="office" />
    </div>
  );
}

export default Office3D;
