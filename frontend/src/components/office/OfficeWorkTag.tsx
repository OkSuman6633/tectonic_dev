import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { Vector3, type Group } from 'three';
import { computeWorkTagScale } from './officeActivity';

const _tagWorldPos = new Vector3();

/**
 * Floating 3D work label anchored above an agent or module.
 * Scales down proportionally as the user zooms out so labels stay compact
 * and every agent/workstation remains clearly visible.
 */
export function OfficeWorkTag({
  position,
  zIndexRange = [28, 0],
  children,
}: {
  position: [number, number, number];
  zIndexRange?: [number, number];
  children: ReactNode;
}) {
  const anchorRef = useRef<Group>(null);
  const scaleRef = useRef<HTMLDivElement>(null);
  const camera = useThree((s) => s.camera);
  const lastScaleRef = useRef(-1);

  const applyScale = () => {
    const group = anchorRef.current;
    const el = scaleRef.current;
    if (!group || !el) return;
    group.getWorldPosition(_tagWorldPos);
    const nextScale = computeWorkTagScale(camera.position.distanceTo(_tagWorldPos));
    if (Math.abs(nextScale - lastScaleRef.current) > 0.008) {
      lastScaleRef.current = nextScale;
      el.style.transform = `scale(${nextScale.toFixed(3)})`;
    }
  };

  useLayoutEffect(() => {
    applyScale();
  });

  useFrame(() => {
    applyScale();
  });

  return (
    <group ref={anchorRef} position={position}>
      <Html center zIndexRange={zIndexRange} style={{ pointerEvents: 'none' }}>
        <div
          ref={scaleRef}
          style={{
            transform: 'scale(0.75)',
            transformOrigin: 'center center',
            willChange: 'transform',
          }}
        >
          {children}
        </div>
      </Html>
    </group>
  );
}
