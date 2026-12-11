import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ModeStageWorkspace } from './ModeStageWorkspace';
import { useWorkspaceStore } from './useWorkspaceStore';
import { isMobileViewport } from './mobileWorkspaceLayout';

/** Observes the exact rendered container width/height for responsive mobile vs desktop stage switching. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight);
      setSize((p) => (p.width === w && p.height === h ? p : { width: w, height: h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

export function Workspace({ onSelectAgent }: { onSelectAgent: (id: string) => void }) {
  const [containerRef, { width }] = useSize<HTMLDivElement>();
  const preset = useWorkspaceStore((s) => s.preset);
  const maximized = useWorkspaceStore((s) => s.maximized);
  const exitMaximize = useWorkspaceStore((s) => s.exitMaximize);

  const mobile = isMobileViewport(width);

  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent) => {
      // Esc restores a spotlight/maximized window unless a drawer/modal inside it handles Esc first.
      if (e.key === 'Escape' && !document.querySelector('aside[class*="z-20"]')) exitMaximize();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximized, exitMaximize]);

  return (
    <div
      ref={containerRef}
      className={`relative flex min-h-0 flex-1 flex-col overflow-hidden ${mobile ? 'pb-[66px]' : 'pb-[74px]'}`}
    >
      {width > 0 && (
        <ModeStageWorkspace
          preset={preset === 'studio' ? 'build' : preset}
          mobile={mobile}
          onSelectAgent={onSelectAgent}
        />
      )}
    </div>
  );
}
