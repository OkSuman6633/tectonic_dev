import type { OfficeLayout, Vec3 } from './officeLayout';

type OfficeFocusLayout = {
  desks: Record<string, [number, number, number]>;
  stations: Record<string, [number, number, number]>;
};

export function getOfficeFocusTarget(
  layout: OfficeFocusLayout,
  agentId: string | null,
  moduleId: string | null,
): [number, number, number] | null {
  if (agentId) return layout.desks[agentId] ?? null;
  if (moduleId) return layout.stations[moduleId] ?? null;
  return null;
}

/**
 * Returns the architectural center of the central Human AI Office (`command` zone)
 * so 360-degree orbit rotation and camera views pivot symmetrically around the office itself.
 */
export function getOfficeRotationCenter(
  layout: Pick<OfficeLayout, 'zones' | 'center'>,
): Vec3 {
  const officeZone = layout.zones.find((z) => z.kind === 'command');
  if (officeZone) {
    return [officeZone.center[0], 0.9, officeZone.center[2]];
  }
  return [layout.center[0], 0.9, layout.center[2]];
}

export interface CampusPanBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  minDistance: number;
  maxDistance: number;
}

export type CameraViewId = 'iso' | 'top' | 'front' | 'right' | 'back' | 'left';

export interface CameraViewPreset {
  id: CameraViewId;
  label: string;
  shortLabel: string;
  dir: Vec3;
}

export const CAMERA_VIEW_PRESETS: readonly CameraViewPreset[] = [
  { id: 'iso', label: 'Isometric 3/4', shortLabel: 'Iso', dir: [0.76, 0.64, 0.78] },
  { id: 'top', label: 'Top-Down Plan', shortLabel: 'Top', dir: [0.001, 1.0, 0.045] },
  { id: 'front', label: 'Front View', shortLabel: 'Front', dir: [0.0, 0.44, 1.0] },
  { id: 'right', label: 'Right View', shortLabel: 'Right', dir: [1.0, 0.44, 0.0] },
  { id: 'back', label: 'Rear 180° View', shortLabel: 'Back', dir: [0.0, 0.46, -1.0] },
  { id: 'left', label: 'Left View', shortLabel: 'Left', dir: [-1.0, 0.44, 0.0] },
];

/**
 * Computes pan boundaries from actual campus dimensions (central office + all 5 external centers)
 * with generous perimeter padding so every edge module can be explored without clipping.
 */
export function computeCampusPanBounds(
  layout: Pick<OfficeLayout, 'campusBounds' | 'radius'>,
): CampusPanBounds {
  const { campusBounds, radius } = layout;
  const padX = Math.max(8, (campusBounds.maxX - campusBounds.minX) * 0.14);
  const padZ = Math.max(8, (campusBounds.maxZ - campusBounds.minZ) * 0.18);
  return {
    minX: campusBounds.minX - padX,
    maxX: campusBounds.maxX + padX,
    minY: 0,
    maxY: 6.5,
    minZ: campusBounds.minZ - padZ,
    maxZ: campusBounds.maxZ + padZ,
    minDistance: 4.2,
    maxDistance: Math.max(120, radius * 4.0),
  };
}

/** Clamps an orbit/pan target cleanly within the explorable campus perimeter. */
export function clampPanTarget(
  target: readonly [number, number, number],
  bounds: CampusPanBounds,
): Vec3 {
  return [
    Math.max(bounds.minX, Math.min(bounds.maxX, target[0])),
    Math.max(bounds.minY, Math.min(bounds.maxY, target[1])),
    Math.max(bounds.minZ, Math.min(bounds.maxZ, target[2])),
  ];
}

/**
 * Computes a new camera position for a selected Camera View preset while preserving the
 * user's current target and zoom distance.
 */
export function computeCameraViewPosition(
  currentPos: readonly [number, number, number],
  currentTarget: readonly [number, number, number],
  viewDir: readonly [number, number, number],
  bounds: Pick<CampusPanBounds, 'minDistance' | 'maxDistance'>,
): Vec3 {
  const dx = currentPos[0] - currentTarget[0];
  const dy = currentPos[1] - currentTarget[1];
  const dz = currentPos[2] - currentTarget[2];
  const dist = Math.max(bounds.minDistance, Math.min(bounds.maxDistance, Math.hypot(dx, dy, dz) || 28));

  const len = Math.hypot(viewDir[0], viewDir[1], viewDir[2]) || 1;
  return [
    currentTarget[0] + (viewDir[0] / len) * dist,
    currentTarget[1] + (viewDir[1] / len) * dist,
    currentTarget[2] + (viewDir[2] / len) * dist,
  ];
}

/** Rotates the camera horizontally (yaw) around the current target for smooth 360° stepping. */
export function stepOrbitAzimuth(
  currentPos: readonly [number, number, number],
  currentTarget: readonly [number, number, number],
  angleRad: number,
): Vec3 {
  const ox = currentPos[0] - currentTarget[0];
  const oy = currentPos[1] - currentTarget[1];
  const oz = currentPos[2] - currentTarget[2];
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return [
    currentTarget[0] + ox * cos + oz * sin,
    currentTarget[1] + oy,
    currentTarget[2] - ox * sin + oz * cos,
  ];
}
