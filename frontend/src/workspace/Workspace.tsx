import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import GridLayout, { type Layout } from 'react-grid-layout';
import { AnimatePresence, motion } from 'framer-motion';
import { LayoutDashboard } from 'lucide-react';
import { WindowFrame } from './WindowFrame';
import { WINDOWS } from './windows';
import { ALL_WINDOWS, GRID_COLS, GRID_ROWS, useWorkspaceStore } from './useWorkspaceStore';
import { isMobileViewport, resolveMobileActiveWindow } from './mobileWorkspaceLayout';

const MARGIN: [number, number] = [12, 12];
const PADDING: [number, number] = [14, 12];

/** Measure the container so rows can be sized to fill the viewport exactly. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((s) => (Math.abs(s.width - width) < 1 && Math.abs(s.height - height) < 1 ? s : { width, height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

export function Workspace({ onSelectAgent }: { onSelectAgent: (id: string) => void }) {
  const [containerRef, { width, height }] = useSize<HTMLDivElement>();
  const layouts = useWorkspaceStore((s) => s.layouts);
  const minimized = useWorkspaceStore((s) => s.minimized);
  const closed = useWorkspaceStore((s) => s.closed);
  const maximized = useWorkspaceStore((s) => s.maximized);
  const focused = useWorkspaceStore((s) => s.focused);
  const viewNonce = useWorkspaceStore((s) => s.viewNonce);
  const { commitLayout, exitMaximize, applyPreset, focus } = useWorkspaceStore.getState();
  const [interacting, setInteracting] = useState(false);

  const open = useMemo(() => ALL_WINDOWS.filter((id) => !minimized.includes(id) && !closed.includes(id)), [minimized, closed]);
  const mobile = isMobileViewport(width);
  const mobileActiveId = useMemo(
    () => (mobile ? resolveMobileActiveWindow(open, maximized ?? focused) : null),
    [mobile, open, maximized, focused],
  );
  const layout: Layout[] = useMemo(
    () => open.map((id) => ({ i: id, ...layouts[id], minW: WINDOWS[id].minW, minH: WINDOWS[id].minH })),
    [open, layouts],
  );
  const rowHeight = Math.max(18, (height - PADDING[1] * 2 - MARGIN[1] * (GRID_ROWS - 1)) / GRID_ROWS);

  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent) => {
      // Esc restores a maximized window unless a drawer/modal inside it wants Esc first.
      if (e.key === 'Escape' && !document.querySelector('aside[class*="z-20"]')) exitMaximize();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximized, exitMaximize]);

  return (
    <div ref={containerRef} className={`relative min-h-0 flex-1 ${mobile ? 'flex flex-col overflow-hidden pb-[66px]' : 'overflow-y-auto overflow-x-hidden pb-[74px]'} ${interacting ? 'select-none' : ''}`}>
      <AnimatePresence>
        {!mobile && maximized && (
          <motion.div
            key="max-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-[35] bg-black/40 backdrop-blur-sm"
            onClick={exitMaximize}
          />
        )}
      </AnimatePresence>

      {mobile && open.length > 0 && (
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 pt-2">
          {/* Mobile Window Switcher */}
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5" role="tablist" aria-label="Open windows">
            {open.map((id) => {
              const def = WINDOWS[id];
              const Icon = def.icon;
              const active = id === mobileActiveId;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => focus(id)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 text-[12px] font-medium transition-colors ${
                    active
                      ? 'border-sky-400/50 bg-sky-400/15 text-[var(--studio-text)] shadow-sm'
                      : 'border-studio-border bg-white/[0.04] text-[var(--studio-text-muted)] hover:bg-white/[0.08] hover:text-[var(--studio-text)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" style={{ color: def.accent }} />
                  <span className="whitespace-nowrap">{def.title}</span>
                </button>
              );
            })}
          </div>

          {/* Active Window Fill Viewport */}
          {open.map((id) => {
            const def = WINDOWS[id];
            const Status = def.Status;
            const active = id === mobileActiveId;
            return (
              <div key={id} className={active ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                <WindowFrame id={id} title={def.title} icon={def.icon} accent={def.accent} status={Status ? <Status /> : undefined}>
                  <Fragment key={viewNonce}>{def.render({ onSelectAgent })}</Fragment>
                </WindowFrame>
              </div>
            );
          })}
        </div>
      )}

      {!mobile && width > 0 && open.length > 0 && (
        <GridLayout
          className="workspace-grid"
          width={width}
          cols={GRID_COLS}
          rowHeight={rowHeight}
          margin={MARGIN}
          containerPadding={PADDING}
          layout={layout}
          compactType="vertical"
          draggableHandle=".window-drag"
          draggableCancel=".window-controls"
          resizeHandles={['se']}
          isDraggable={!maximized}
          isResizable={!maximized}
          useCSSTransforms
          onDragStart={() => setInteracting(true)}
          onResizeStart={() => setInteracting(true)}
          onDragStop={(l) => { setInteracting(false); commitLayout(l); }}
          onResizeStop={(l) => { setInteracting(false); commitLayout(l); }}
          // While one module is maximized the grid may re-flow behind it: never save that as the layout.
          onLayoutChange={(l) => { if (!interacting && !maximized) commitLayout(l); }}
        >
          {open.map((id) => {
            const def = WINDOWS[id];
            const Status = def.Status;
            return (
              // A maximized module is shown alone; the others stay mounted (state kept) but hidden.
              <div key={id} className={maximized === id ? 'window-maximized' : maximized ? 'invisible' : ''}>
                <WindowFrame id={id} title={def.title} icon={def.icon} accent={def.accent} status={Status ? <Status /> : undefined}>
                  {/* Keyed by viewNonce: "refresh all views" remounts the content so it reloads its data. */}
                  <Fragment key={viewNonce}>{def.render({ onSelectAgent })}</Fragment>
                </WindowFrame>
              </div>
            );
          })}
        </GridLayout>
      )}

      {width > 0 && open.length === 0 && (
        <div className="flex h-full items-center justify-center px-4">
          <div className="text-center">
            <LayoutDashboard className="mx-auto mb-2 h-6 w-6 text-[var(--studio-text-muted)]" />
            <p className="text-sm text-[var(--studio-text-secondary)]">No open windows. Pick one from the Dock.</p>
            <button type="button" onClick={() => applyPreset('studio')} className="mt-3 inline-flex h-7 items-center justify-center rounded-lg border border-sky-400/40 bg-sky-400/10 px-3 text-[12px] font-medium leading-none text-sky-300 hover:bg-sky-400/20">
              Restore the Studio workspace
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
