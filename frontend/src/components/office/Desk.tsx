import { memo, useMemo, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { RoundedBox } from '@react-three/drei';
import { useReducedMotion } from 'framer-motion';
import { Color, CanvasTexture, SRGBColorSpace, type MeshBasicMaterial, type MeshStandardMaterial } from 'three';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import { STATE_STYLES, agentRole } from '../command/agentStateStyles';
import type { Vec3 } from './officeLayout';
import { ACTIVE_YELLOW, ACTIVE_YELLOW_BRIGHT } from './officeActivity';

export interface OfficePalette {
  floor: string;
  deskTop: string;
  deskLeg: string;
  chair: string;
  wall: string;
  monitor: string;
}

export const LIGHT_PALETTE: OfficePalette = {
  floor: '#D8BA92',
  deskTop: '#C99E72',
  deskLeg: '#374151',
  chair: '#475569',
  wall: '#F4EFE7',
  monitor: '#1E293B',
};

export const DARK_PALETTE: OfficePalette = LIGHT_PALETTE;

const ACTIVE = new Set(['thinking', 'tool_execution', 'running', 'waiting']);

const workScreenCache = new Map<string, CanvasTexture>();

function makeWorkScreenTexture(variant: 'code' | 'analytics', accent: string): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const key = `${variant}|${accent}`;
  const cached = workScreenCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  if (variant === 'code') {
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, 44, 160);
    ctx.fillStyle = '#334155';
    ctx.fillRect(0, 0, 256, 20);
    const lineColors = ['#38BDF8', '#A78BFA', '#34D399', '#FBBF24', '#E2E8F0'];
    for (let i = 0; i < 9; i++) {
      ctx.fillStyle = lineColors[i % lineColors.length];
      const indent = (i % 3) * 14;
      const w = 64 + ((i * 37) % 110);
      ctx.fillRect(54 + indent, 30 + i * 13, w, 6);
    }
  } else {
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 256, 22);
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(14, 34, 108, 48);
    ctx.fillRect(132, 34, 110, 48);
    ctx.fillStyle = '#3B82F6';
    [32, 48, 38, 54, 46].forEach((h, i) => {
      ctx.fillRect(22 + i * 18, 146 - h, 12, h);
    });
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(136, 134);
    ctx.lineTo(162, 116);
    ctx.lineTo(192, 124);
    ctx.lineTo(222, 98);
    ctx.lineTo(240, 104);
    ctx.stroke();
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  workScreenCache.set(key, tex);
  return tex;
}

function OfficeMonitor({
  x,
  z = -0.24,
  rotY = 0,
  width,
  variant,
  accent,
  screenMatRef,
}: {
  x: number;
  z?: number;
  rotY?: number;
  width: number;
  variant: 'code' | 'analytics';
  accent: string;
  screenMatRef?: React.Ref<MeshStandardMaterial>;
}) {
  const tex = useMemo(() => makeWorkScreenTexture(variant, accent), [variant, accent]);
  return (
    <group position={[x, 0.754, z]} rotation={[0, rotY, 0]}>
      {/* Slim Display Bezel Body */}
      <mesh position={[0, 0.295, 0]} castShadow>
        <boxGeometry args={[width, 0.39, 0.026]} />
        <meshStandardMaterial color="#1F2937" roughness={0.36} metalness={0.42} />
      </mesh>
      {/* Active Display Screen */}
      <mesh position={[0, 0.295, 0.015]}>
        <planeGeometry args={[width - 0.032, 0.35]} />
        {tex ? (
          <meshStandardMaterial
            ref={screenMatRef}
            map={tex}
            emissive="#FFFFFF"
            emissiveMap={tex}
            emissiveIntensity={0.35}
            roughness={0.25}
          />
        ) : (
          <meshStandardMaterial ref={screenMatRef} color="#E2E8F0" emissive={accent} emissiveIntensity={0.25} />
        )}
      </mesh>
      {/* Brushed Steel Riser Neck */}
      <mesh position={[0, 0.145, -0.022]} castShadow>
        <boxGeometry args={[0.042, 0.26, 0.032]} />
        <meshStandardMaterial color="#4B5563" metalness={0.58} roughness={0.34} />
      </mesh>
      {/* Weighted Monitor Base Plate flush on Desktop */}
      <mesh position={[0, 0.008, 0.005]} castShadow receiveShadow>
        <boxGeometry args={[0.18, 0.016, 0.13]} />
        <meshStandardMaterial color="#374151" metalness={0.52} roughness={0.36} />
      </mesh>
    </group>
  );
}

export type DeskEquipment = 'laptop' | 'monitor' | 'hybrid';

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** Deterministic distribution of workplace computing equipment per agent desk. */
export function getDeskEquipment(agentId: string): DeskEquipment {
  if (agentId === 'agent_builder') return 'hybrid';
  const mod = hashString(agentId) % 4;
  if (mod === 0 || mod === 2) return 'laptop';
  if (mod === 1) return 'monitor';
  return 'hybrid';
}

const laptopScreenCache = new Map<string, CanvasTexture>();

function makeLaptopScreenTexture(variant: 'code' | 'terminal' | 'analytics', accent: string): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const key = `${variant}|${accent}`;
  const cached = laptopScreenCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Modern dark IDE / terminal background
  ctx.fillStyle = '#080E1E';
  ctx.fillRect(0, 0, 256, 160);

  // Top window titlebar with macOS-style window dots
  ctx.fillStyle = '#111C33';
  ctx.fillRect(0, 0, 256, 18);
  ctx.fillStyle = '#EF4444';
  ctx.beginPath(); ctx.arc(10, 9, 3.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#F59E0B';
  ctx.beginPath(); ctx.arc(20, 9, 3.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#10B981';
  ctx.beginPath(); ctx.arc(30, 9, 3.5, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = '#94A3B8';
  ctx.font = 'bold 8px monospace';
  ctx.fillText('zsh — worker@tectonic-node', 42, 12);

  if (variant === 'terminal') {
    ctx.fillStyle = '#38BDF8';
    ctx.font = '8px monospace';
    ctx.fillText('~/tectonic $ node worker.js --live', 10, 32);
    ctx.fillStyle = '#10B981';
    ctx.fillText('[OK] connected to cluster pipeline', 10, 46);
    ctx.fillStyle = '#CBD5E1';
    ctx.fillText('> token stream: 3,420 tok/sec', 10, 60);
    ctx.fillText('> AST generation: IN PROGRESS', 10, 74);
    ctx.fillStyle = '#F59E0B';
    ctx.fillText('> memory buffer: 94% sync', 10, 88);
    ctx.fillStyle = '#00F0FF';
    ctx.fillText('> worker task: ACTIVE SIMULATION', 10, 102);

    // Mini activity bars at bottom
    ctx.fillStyle = '#111C33';
    ctx.fillRect(10, 116, 236, 32);
    for (let i = 0; i < 18; i++) {
      const bh = 8 + ((i * 17) % 22);
      ctx.fillStyle = i % 2 === 0 ? accent : '#00E5FF';
      ctx.fillRect(14 + i * 12, 144 - bh, 8, bh);
    }
  } else if (variant === 'code') {
    // Line numbers gutter
    ctx.fillStyle = '#060B18';
    ctx.fillRect(0, 18, 28, 142);
    ctx.fillStyle = '#475569';
    ctx.font = '8px monospace';
    for (let l = 1; l <= 9; l++) {
      ctx.fillText(String(l), 8, 20 + l * 14);
    }
    // Syntax highlighted code lines
    const colors = ['#F472B6', '#38BDF8', '#34D399', '#FBBF24', '#A78BFA', '#E2E8F0'];
    for (let i = 0; i < 9; i++) {
      const y = 30 + i * 14;
      const indent = (i % 3) * 12;
      const col = colors[i % colors.length];
      ctx.fillStyle = col;
      ctx.fillRect(36 + indent, y - 6, 45 + ((i * 31) % 95), 5);
      if (i % 2 === 0) {
        ctx.fillStyle = colors[(i + 2) % colors.length];
        ctx.fillRect(36 + indent + 55 + ((i * 31) % 95), y - 6, 28, 5);
      }
    }
  } else {
    // Analytics dashboard
    ctx.fillStyle = '#111C33';
    ctx.fillRect(10, 26, 110, 48);
    ctx.fillRect(134, 26, 110, 48);
    ctx.fillStyle = accent;
    ctx.font = 'bold 9px sans-serif';
    ctx.fillText('THROUGHPUT', 16, 40);
    ctx.fillText('LATENCY', 140, 40);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 14px monospace';
    ctx.fillText('99.4%', 16, 62);
    ctx.fillText('18 ms', 140, 62);

    // Waveform chart
    ctx.strokeStyle = '#00F0FF';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x < 230; x += 6) {
      const cy = 118 + Math.sin(x * 0.12) * 16 + Math.cos(x * 0.05) * 8;
      if (x === 0) ctx.moveTo(12 + x, cy);
      else ctx.lineTo(12 + x, cy);
    }
    ctx.stroke();
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  laptopScreenCache.set(key, tex);
  return tex;
}

/** Realistic stylized 3D open laptop with anodized aluminum chassis, keyboard deck, trackpad & glowing active screen. */
function OfficeLaptop({
  position,
  rotation = [0, 0, 0],
  variant = 'code',
  accent = '#38BDF8',
  screenMatRef,
}: {
  position: Vec3;
  rotation?: [number, number, number];
  variant?: 'code' | 'terminal' | 'analytics';
  accent?: string;
  screenMatRef?: React.Ref<MeshStandardMaterial>;
}) {
  const screenTex = useMemo(() => makeLaptopScreenTexture(variant, accent), [variant, accent]);

  return (
    <group position={position} rotation={rotation}>
      {/* Lower Anodized Aluminum Base Chassis */}
      <RoundedBox args={[0.38, 0.014, 0.25]} radius={0.004} smoothness={1} position={[0, 0.007, 0]} castShadow>
        <meshStandardMaterial color="#475569" metalness={0.62} roughness={0.32} />
      </RoundedBox>

      {/* Recessed Dark Keyboard Well & Crisp Keycap Rows */}
      <mesh position={[0, 0.0145, -0.032]}>
        <boxGeometry args={[0.33, 0.002, 0.13]} />
        <meshStandardMaterial color="#0F172A" roughness={0.68} />
      </mesh>
      {[-0.072, -0.046, -0.02, 0.006].map((kz) => (
        <mesh key={kz} position={[0, 0.0162, kz]}>
          <boxGeometry args={[0.31, 0.0025, 0.018]} />
          <meshStandardMaterial color="#1E293B" roughness={0.52} />
        </mesh>
      ))}

      {/* Glass-Smooth Precision Trackpad */}
      <mesh position={[0, 0.0148, 0.068]}>
        <boxGeometry args={[0.125, 0.0018, 0.074]} />
        <meshStandardMaterial color="#334155" metalness={0.52} roughness={0.26} />
      </mesh>

      {/* Sleek Cylindrical Hinge Barrel */}
      <mesh position={[0, 0.014, -0.122]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.0065, 0.0065, 0.30, 12]} />
        <meshStandardMaterial color="#1E293B" metalness={0.65} roughness={0.32} />
      </mesh>

      {/* Open Angled Display Lid (Tilted cleanly back ~104° facing seated employee) */}
      <group position={[0, 0.015, -0.124]} rotation={[-0.24, 0, 0]}>
        {/* Brushed Space-Gray Aluminum Lid Backing */}
        <mesh position={[0, 0.122, 0]} castShadow>
          <boxGeometry args={[0.38, 0.245, 0.008]} />
          <meshStandardMaterial color="#475569" metalness={0.65} roughness={0.3} />
        </mesh>
        {/* Subtle Metallic Emblem on Outer Lid Back */}
        <mesh position={[0, 0.128, -0.0046]}>
          <circleGeometry args={[0.016, 16]} />
          <meshStandardMaterial color="#CBD5E1" metalness={0.85} roughness={0.22} />
        </mesh>
        {/* Thin Dark Screen Bezel */}
        <mesh position={[0, 0.122, 0.0042]}>
          <planeGeometry args={[0.372, 0.236]} />
          <meshStandardMaterial color="#0F172A" roughness={0.4} />
        </mesh>

        {/* Display Surface Face */}
        <mesh position={[0, 0.122, 0.0052]}>
          <planeGeometry args={[0.354, 0.218]} />
          {screenTex ? (
            <meshStandardMaterial
              ref={screenMatRef}
              map={screenTex}
              emissive="#FFFFFF"
              emissiveMap={screenTex}
              emissiveIntensity={0.65}
              roughness={0.15}
            />
          ) : (
            <meshStandardMaterial ref={screenMatRef} color="#00E5FF" emissive={accent} emissiveIntensity={0.55} />
          )}
        </mesh>
      </group>
    </group>
  );
}

/** Articulated architect task lamp with nested joints so base, arms, elbow, and shade align cleanly. */
function DeskLamp({ position, rotationY = 0 }: { position: Vec3; rotationY?: number }) {
  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      {/* Weighted Matte Slate Circular Base */}
      <mesh position={[0, 0.011, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.078, 0.086, 0.022, 24]} />
        <meshStandardMaterial color="#334155" metalness={0.45} roughness={0.42} />
      </mesh>
      {/* Brass Swivel Collar */}
      <mesh position={[0, 0.027, 0]} castShadow>
        <cylinderGeometry args={[0.022, 0.026, 0.014, 16]} />
        <meshStandardMaterial color="#B88E56" metalness={0.68} roughness={0.3} />
      </mesh>
      {/* Lower Articulated Brass Arm */}
      <group position={[0, 0.032, 0]} rotation={[0, 0, 0.28]}>
        <mesh position={[0, 0.115, 0]} castShadow>
          <cylinderGeometry args={[0.01, 0.012, 0.23, 12]} />
          <meshStandardMaterial color="#B88E56" metalness={0.65} roughness={0.32} />
        </mesh>
        {/* Machined Brass Elbow Knuckle */}
        <mesh position={[0, 0.23, 0]} castShadow>
          <sphereGeometry args={[0.016, 12, 12]} />
          <meshStandardMaterial color="#9A7240" metalness={0.7} roughness={0.28} />
        </mesh>
        {/* Upper Articulated Arm angling forward toward desk work surface */}
        <group position={[0, 0.23, 0]} rotation={[0, 0, -0.88]}>
          <mesh position={[0, 0.105, 0]} castShadow>
            <cylinderGeometry args={[0.009, 0.01, 0.21, 12]} />
            <meshStandardMaterial color="#B88E56" metalness={0.65} roughness={0.32} />
          </mesh>
          {/* Swivel Head Joint & Lamp Shade */}
          <group position={[0, 0.21, 0]} rotation={[0, 0, 0.24]}>
            <mesh position={[0, 0.008, 0]} castShadow>
              <cylinderGeometry args={[0.016, 0.02, 0.024, 16]} />
              <meshStandardMaterial color="#9A7240" metalness={0.7} roughness={0.28} />
            </mesh>
            {/* Spun Matte-Charcoal Flared Shade */}
            <mesh position={[0, -0.052, 0]} castShadow>
              <cylinderGeometry args={[0.026, 0.082, 0.112, 24]} />
              <meshStandardMaterial color="#273244" metalness={0.42} roughness={0.44} />
            </mesh>
            {/* Warm Inner Diffuser & Glowing LED Bulb */}
            <mesh position={[0, -0.105, 0]} rotation={[Math.PI / 2, 0, 0]}>
              <circleGeometry args={[0.077, 24]} />
              <meshStandardMaterial color="#FFFBEB" emissive="#FDE68A" emissiveIntensity={1.4} roughness={0.4} />
            </mesh>
            <mesh position={[0, -0.095, 0]}>
              <sphereGeometry args={[0.022, 12, 10]} />
              <meshStandardMaterial color="#FFFFFF" emissive="#FEF3C7" emissiveIntensity={2.0} />
            </mesh>
          </group>
        </group>
      </group>
    </group>
  );
}

/** Realistic succulent desk planter in a smooth ceramic pot with dark soil and layered leaves. */
function DeskSucculent({ position }: { position: Vec3 }) {
  return (
    <group position={position}>
      <mesh position={[0, 0.042, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.056, 0.045, 0.084, 20]} />
        <meshStandardMaterial color="#EFE9DF" roughness={0.62} />
      </mesh>
      <mesh position={[0, 0.0845, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.051, 18]} />
        <meshStandardMaterial color="#4A3525" roughness={0.95} />
      </mesh>
      {[0, 1.05, 2.1, 3.15, 4.2, 5.25].map((ang, i) => (
        <group key={i} rotation={[0, ang, 0]}>
          <mesh position={[0.026, 0.102, 0]} rotation={[0, 0, -0.58]} castShadow>
            <boxGeometry args={[0.016, 0.048, 0.024]} />
            <meshStandardMaterial color={i % 2 === 0 ? '#3E825B' : '#4E946B'} roughness={0.7} />
          </mesh>
        </group>
      ))}
      {[0.52, 2.1, 3.67, 5.24].map((ang, i) => (
        <group key={`inner-${i}`} rotation={[0, ang, 0]}>
          <mesh position={[0.013, 0.115, 0]} rotation={[0, 0, -0.25]} castShadow>
            <boxGeometry args={[0.014, 0.042, 0.02]} />
            <meshStandardMaterial color="#58A276" roughness={0.68} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/**
 * Modern ergonomic employee desk with warm oak top, dual realistic monitors, keyboard, mouse,
 * warm brass desk lamp, ceramic coffee mug, and ergonomic swivel chair.
 * The human employee who owns this desk is rendered and animated by the unified EmployeeWorkforce
 * so they can seamlessly sit at this desk, stand up, walk to resources, and sit back down.
 */
function DeskImpl({ id, position, palette }: { id: string; position: Vec3; palette: OfficePalette; showLabel: boolean }) {
  const reducedMotion = useReducedMotion();
  const agent = useTelemetryStore((s) => s.agents[id]);
  const selected = useTelemetryStore((s) => s.selectedAgentId === id);
  const selectAgent = useTelemetryStore((s) => s.selectAgent);
  const ringMat = useRef<MeshBasicMaterial>(null);
  const screenMat = useRef<MeshStandardMaterial>(null);
  const laptopScreenMat = useRef<MeshStandardMaterial>(null);
  const hoveredRef = useRef(false);
  const [hovered, setHovered] = useState(false);

  const role = agentRole(id);
  const isBuilder = role === 'builder';
  const equipment = useMemo(() => getDeskEquipment(id), [id]);

  const whiteColor = useMemo(() => new Color('#FFFFFF'), []);
  const yellowScreenColor = useMemo(() => new Color(ACTIVE_YELLOW_BRIGHT), []);

  useFrame(({ clock }) => {
    const store = useTelemetryStore.getState();
    const live = store.agents[id];
    if (!live) return;
    const active = ACTIVE.has(live.state);
    const t = reducedMotion ? 0 : clock.elapsedTime;
    if (ringMat.current) {
      ringMat.current.opacity = selected ? 0.78 : active ? 0.56 + 0.18 * Math.sin(t * 4.5) : hoveredRef.current ? 0.4 : 0;
    }
    if (screenMat.current) {
      screenMat.current.emissive.lerpColors(whiteColor, yellowScreenColor, active ? 0.75 : 0);
      screenMat.current.emissiveIntensity = active ? 1.15 + 0.25 * Math.sin(t * 6) : 0.24;
    }
    if (laptopScreenMat.current) {
      laptopScreenMat.current.emissive.lerpColors(whiteColor, yellowScreenColor, active ? 0.75 : 0);
      laptopScreenMat.current.emissiveIntensity = active ? 1.3 + 0.28 * Math.sin(t * 7) : 0.3;
    }
  });

  if (!agent) return null;
  const style = STATE_STYLES[agent.state];
  const isDeskActive = ACTIVE.has(agent.state);
  const accentColor = selected ? '#2563EB' : isDeskActive ? ACTIVE_YELLOW : style.color;

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    selectAgent(id, 'office');
  };
  const hover = (on: boolean) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = on ? 'pointer' : '';
    hoveredRef.current = on;
    setHovered(on);
  };

  const deskW = isBuilder ? 2.02 : 1.72;
  const deskD = isBuilder ? 1.02 : 0.92;

  return (
    <group position={position} onClick={onClick} onDoubleClick={onClick} onPointerOver={hover(true)} onPointerOut={hover(false)}>
      {/* Subtle floor highlight ring only when selected, hovered, or actively executing */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.015, 0.14]}>
        <ringGeometry args={[isBuilder ? 1.24 : 1.05, isBuilder ? 1.32 : 1.12, 24]} />
        <meshBasicMaterial ref={ringMat} color={accentColor} transparent opacity={hovered || selected ? 0.5 : 0} depthWrite={false} />
      </mesh>

      {/* Warm Oak Desktop */}
      <RoundedBox args={[deskW, 0.068, deskD]} radius={0.02} smoothness={1} position={[0, 0.72, -0.05]} castShadow receiveShadow>
        <meshStandardMaterial color={isBuilder ? '#BD8F62' : palette.deskTop} roughness={0.56} />
      </RoundedBox>

      {/* Steel A-Frame Desk Legs + Rear Modesty Crossbar */}
      {[-deskW / 2 + 0.12, deskW / 2 - 0.12].map((lx) => (
        <group key={lx} position={[lx, 0, -0.05]}>
          <mesh position={[0, 0.35, -deskD / 2 + 0.12]} castShadow>
            <boxGeometry args={[0.05, 0.7, 0.05]} />
            <meshStandardMaterial color={palette.deskLeg} metalness={0.42} roughness={0.45} />
          </mesh>
          <mesh position={[0, 0.35, deskD / 2 - 0.12]} castShadow>
            <boxGeometry args={[0.05, 0.7, 0.05]} />
            <meshStandardMaterial color={palette.deskLeg} metalness={0.42} roughness={0.45} />
          </mesh>
          <mesh position={[0, 0.02, 0]} castShadow>
            <boxGeometry args={[0.055, 0.04, deskD - 0.2]} />
            <meshStandardMaterial color={palette.deskLeg} metalness={0.42} roughness={0.45} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, 0.64, -0.05 - deskD / 2 + 0.12]} castShadow>
        <boxGeometry args={[deskW - 0.24, 0.045, 0.036]} />
        <meshStandardMaterial color={palette.deskLeg} metalness={0.42} roughness={0.45} />
      </mesh>

      {/* Organized Under-Desk 3-Drawer Pedestal (clear of steel legs) */}
      <group position={[deskW / 2 - 0.37, 0, -0.06]}>
        {/* Recessed Dark Plinth Base */}
        <mesh position={[0, 0.015, 0]} castShadow>
          <boxGeometry args={[0.31, 0.03, 0.50]} />
          <meshStandardMaterial color="#334155" metalness={0.45} roughness={0.45} />
        </mesh>
        {/* Cabinet Carcass */}
        <RoundedBox args={[0.34, 0.56, 0.54]} radius={0.016} smoothness={1} position={[0, 0.31, 0]} castShadow receiveShadow>
          <meshStandardMaterial color="#EFECE5" roughness={0.68} />
        </RoundedBox>
        {/* 3 Drawer Fronts & Brushed Aluminum Pulls */}
        {[0.14, 0.32, 0.49].map((dy, idx) => (
          <group key={idx} position={[0, dy, 0.273]}>
            <mesh>
              <boxGeometry args={[0.30, 0.145, 0.012]} />
              <meshStandardMaterial color="#FAF8F4" roughness={0.62} />
            </mesh>
            <mesh position={[0, 0.035, 0.01]}>
              <boxGeometry args={[0.10, 0.012, 0.012]} />
              <meshStandardMaterial color="#64748B" metalness={0.65} roughness={0.3} />
            </mesh>
          </group>
        ))}
      </group>

      {/* ================================================================================= */}
      {/* COMPUTING EQUIPMENT HARDWARE (Laptop Workstation vs Desktop Monitor vs Hybrid) */}
      {/* ================================================================================= */}
      {equipment === 'laptop' && (
        <group>
          {/* Centered Soft Felt Desk Mat */}
          <RoundedBox args={[0.84, 0.008, 0.38]} radius={0.003} smoothness={1} position={[0, 0.758, 0.13]} receiveShadow>
            <meshStandardMaterial color="#475569" roughness={0.92} />
          </RoundedBox>

          {/* Sleek Aluminum Laptop Open in Center of Mat directly in front of employee */}
          <OfficeLaptop
            position={[-0.02, 0.762, 0.13]}
            variant={hashString(id) % 2 === 0 ? 'terminal' : 'code'}
            accent={accentColor}
            screenMatRef={laptopScreenMat}
          />

          {/* Sculpted Wireless Mouse on the right side of the Desk Mat */}
          <group position={[0.28, 0.762, 0.15]}>
            <RoundedBox args={[0.068, 0.024, 0.108]} radius={0.01} smoothness={1} position={[0, 0.012, 0]} castShadow>
              <meshStandardMaterial color="#334155" roughness={0.42} />
            </RoundedBox>
            <mesh position={[0, 0.023, -0.024]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.005, 0.005, 0.01, 10]} />
              <meshStandardMaterial color="#0F172A" roughness={0.5} />
            </mesh>
          </group>

          {/* Hardcover Technical Notebook & Pen neatly on the left of the Desk Mat */}
          <group position={[-deskW / 2 + 0.24, 0.754, 0.11]} rotation={[0, 0.06, 0]}>
            <mesh position={[0, 0.005, 0]} castShadow>
              <boxGeometry args={[0.17, 0.01, 0.23]} />
              <meshStandardMaterial color="#334155" roughness={0.7} />
            </mesh>
            <mesh position={[0, 0.011, 0]}>
              <boxGeometry args={[0.158, 0.007, 0.218]} />
              <meshStandardMaterial color="#F8FAFC" roughness={0.82} />
            </mesh>
            {/* Pen resting cleanly on top of notebook */}
            <mesh position={[0.03, 0.019, 0]} rotation={[Math.PI / 2, 0, -0.14]} castShadow>
              <cylinderGeometry args={[0.0045, 0.0045, 0.155, 8]} />
              <meshStandardMaterial color="#2563EB" metalness={0.68} roughness={0.28} />
            </mesh>
          </group>
        </group>
      )}

      {equipment === 'monitor' && (
        <group>
          {/* Soft Felt Desk Mat, Mechanical Keyboard & Sculpted Wireless Mouse */}
          <RoundedBox args={[0.82, 0.008, 0.34]} radius={0.003} smoothness={1} position={[0, 0.758, 0.13]} receiveShadow>
            <meshStandardMaterial color="#475569" roughness={0.92} />
          </RoundedBox>
          <group position={[-0.08, 0.762, 0.14]}>
            <RoundedBox args={[0.42, 0.014, 0.142]} radius={0.004} smoothness={1} position={[0, 0.007, 0]} castShadow>
              <meshStandardMaterial color="#E2E8F0" metalness={0.35} roughness={0.42} />
            </RoundedBox>
            <mesh position={[0, 0.016, 0]}>
              <boxGeometry args={[0.39, 0.008, 0.118]} />
              <meshStandardMaterial color="#1E293B" roughness={0.58} />
            </mesh>
          </group>
          <group position={[0.25, 0.762, 0.15]}>
            <RoundedBox args={[0.068, 0.024, 0.108]} radius={0.01} smoothness={1} position={[0, 0.012, 0]} castShadow>
              <meshStandardMaterial color="#334155" roughness={0.42} />
            </RoundedBox>
            <mesh position={[0, 0.023, -0.024]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.005, 0.005, 0.01, 10]} />
              <meshStandardMaterial color="#0F172A" roughness={0.5} />
            </mesh>
          </group>

          {/* Dual Office Monitors (spaced cleanly clear of DeskLamp & Plant) */}
          <OfficeMonitor
            x={isBuilder ? -0.38 : -0.31}
            z={-0.25}
            rotY={0.14}
            width={isBuilder ? 0.66 : 0.54}
            variant="code"
            accent={accentColor}
            screenMatRef={screenMat}
          />
          <OfficeMonitor
            x={isBuilder ? 0.38 : 0.31}
            z={-0.25}
            rotY={-0.14}
            width={isBuilder ? 0.66 : 0.54}
            variant="analytics"
            accent={accentColor}
          />
        </group>
      )}

      {equipment === 'hybrid' && (
        <group>
          {/* Desk Mat */}
          <RoundedBox args={[0.84, 0.008, 0.34]} radius={0.003} smoothness={1} position={[0.04, 0.758, 0.13]} receiveShadow>
            <meshStandardMaterial color="#475569" roughness={0.92} />
          </RoundedBox>
          <group position={[-0.02, 0.762, 0.14]}>
            <RoundedBox args={[0.42, 0.014, 0.142]} radius={0.004} smoothness={1} position={[0, 0.007, 0]} castShadow>
              <meshStandardMaterial color="#E2E8F0" metalness={0.35} roughness={0.42} />
            </RoundedBox>
            <mesh position={[0, 0.016, 0]}>
              <boxGeometry args={[0.39, 0.008, 0.118]} />
              <meshStandardMaterial color="#1E293B" roughness={0.58} />
            </mesh>
          </group>
          <group position={[0.31, 0.762, 0.15]}>
            <RoundedBox args={[0.068, 0.024, 0.108]} radius={0.01} smoothness={1} position={[0, 0.012, 0]} castShadow>
              <meshStandardMaterial color="#334155" roughness={0.42} />
            </RoundedBox>
            <mesh position={[0, 0.023, -0.024]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.005, 0.005, 0.01, 10]} />
              <meshStandardMaterial color="#0F172A" roughness={0.5} />
            </mesh>
          </group>

          {/* Main Large Desktop Monitor */}
          <OfficeMonitor
            x={0.20}
            z={-0.25}
            rotY={-0.08}
            width={0.68}
            variant="analytics"
            accent={accentColor}
            screenMatRef={screenMat}
          />

          {/* Docked Open Laptop on Raised Ergonomic Aluminum Stand on the left (clear of corner lamp) */}
          <group position={[-0.41, 0.754, -0.04]} rotation={[0, 0.24, 0]}>
            <RoundedBox args={[0.26, 0.046, 0.2]} radius={0.008} smoothness={1} position={[0, 0.023, 0]} castShadow>
              <meshStandardMaterial color="#64748B" metalness={0.78} roughness={0.26} />
            </RoundedBox>
            <OfficeLaptop
              position={[0, 0.046, 0]}
              variant="terminal"
              accent={accentColor}
              screenMatRef={laptopScreenMat}
            />
          </group>
        </group>
      )}

      {/* Organized Articulated Brass & Charcoal Task Lamp at Back-Left Corner */}
      <DeskLamp position={[-deskW / 2 + 0.15, 0.754, -deskD / 2 + 0.12]} rotationY={0.45} />

      {/* Ceramic Coffee Mug with Handle & Espresso on Cork Coaster */}
      <group position={[deskW / 2 - 0.21, 0.754, 0.17]}>
        <mesh position={[0, 0.003, 0]} receiveShadow>
          <cylinderGeometry args={[0.056, 0.058, 0.006, 20]} />
          <meshStandardMaterial color="#A87C52" roughness={0.85} />
        </mesh>
        <mesh position={[0, 0.049, 0]} castShadow>
          <cylinderGeometry args={[0.042, 0.037, 0.086, 24]} />
          <meshStandardMaterial color={isBuilder ? '#2563EB' : '#D97757'} roughness={0.38} />
        </mesh>
        <mesh position={[0, 0.0925, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.035, 20]} />
          <meshStandardMaterial color="#3E2723" roughness={0.25} />
        </mesh>
        <mesh position={[0.04, 0.05, 0]} rotation={[0, 0, -Math.PI / 2]} castShadow>
          <torusGeometry args={[0.021, 0.0055, 8, 16, Math.PI]} />
          <meshStandardMaterial color={isBuilder ? '#2563EB' : '#D97757'} roughness={0.38} />
        </mesh>
      </group>

      {/* Realistic Mini Succulent Planter at Back-Right Corner */}
      <DeskSucculent position={[deskW / 2 - 0.18, 0.754, -deskD / 2 + 0.12]} />

      {/* Ergonomic Swivel Office Chair positioned in front of the desk */}
      <group position={[0, 0, 0.56]}>
        {[0, 1.25, 2.5, 3.75, 5.0].map((ang, i) => (
          <group key={i}>
            <mesh position={[Math.cos(ang) * 0.16, 0.042, Math.sin(ang) * 0.16]} rotation={[0, -ang, 0]} castShadow>
              <boxGeometry args={[0.3, 0.026, 0.036]} />
              <meshStandardMaterial color="#334155" metalness={0.5} roughness={0.38} />
            </mesh>
            {/* Floor caster wheel */}
            <mesh position={[Math.cos(ang) * 0.28, 0.016, Math.sin(ang) * 0.28]} rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.016, 0.016, 0.02, 10]} />
              <meshStandardMaterial color="#1E293B" roughness={0.6} />
            </mesh>
          </group>
        ))}
        <mesh position={[0, 0.22, 0]}>
          <cylinderGeometry args={[0.034, 0.04, 0.36, 8]} />
          <meshStandardMaterial color="#1F2937" metalness={0.55} roughness={0.32} />
        </mesh>
        <RoundedBox args={[0.48, 0.075, 0.46]} radius={0.03} smoothness={1} position={[0, 0.42, 0]} castShadow receiveShadow>
          <meshStandardMaterial color={isBuilder ? '#3B556E' : palette.chair} roughness={0.82} />
        </RoundedBox>
        <RoundedBox args={[0.45, 0.5, 0.065]} radius={0.03} smoothness={1} position={[0, 0.72, 0.22]} castShadow>
          <meshStandardMaterial color={isBuilder ? '#3B556E' : palette.chair} roughness={0.82} />
        </RoundedBox>
        {[-0.25, 0.25].map((ax) => (
          <group key={ax} position={[ax, 0.53, 0.02]}>
            <mesh>
              <boxGeometry args={[0.035, 0.18, 0.035]} />
              <meshStandardMaterial color="#334155" metalness={0.45} roughness={0.4} />
            </mesh>
            <mesh position={[0, 0.095, -0.02]}>
              <boxGeometry args={[0.055, 0.03, 0.26]} />
              <meshStandardMaterial color="#1E293B" roughness={0.65} />
            </mesh>
          </group>
        ))}
      </group>
    </group>
  );
}

export const Desk = memo(DeskImpl);
