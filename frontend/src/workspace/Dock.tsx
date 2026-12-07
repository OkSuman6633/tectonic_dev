import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useMotionValue, useSpring, useTransform, type MotionValue } from 'framer-motion';
import { WINDOWS } from './windows';
import { ALL_WINDOWS, useWorkspaceStore, type WindowId } from './useWorkspaceStore';

/** App-icon style tiles (macOS dock look): gradient squircle + white glyph. */
const TILES: Record<WindowId, string> = {
  chat: 'linear-gradient(160deg, #5AC8FA 0%, #3B82F6 55%, #6366F1 100%)',
  studio_chat: 'linear-gradient(160deg, #38BDF8 0%, #818CF8 50%, #C084FC 100%)',
  command: 'linear-gradient(160deg, #67E8F9 0%, #06B6D4 50%, #0E7490 100%)',
  blueprint: 'linear-gradient(160deg, #C4B5FD 0%, #8B5CF6 55%, #6D28D9 100%)',
  roster: 'linear-gradient(160deg, #6EE7B7 0%, #10B981 55%, #047857 100%)',
  events: 'linear-gradient(160deg, #FDE68A 0%, #F59E0B 55%, #EA580C 100%)',
  sandbox: 'linear-gradient(160deg, #3F3F46 0%, #18181B 100%)',
  inspector: 'linear-gradient(160deg, #93C5FD 0%, #3B82F6 55%, #1D4ED8 100%)',
  knowledge: 'linear-gradient(160deg, #A5F3FC 0%, #22D3EE 45%, #0E7490 100%)',
  finops: 'linear-gradient(160deg, #BBF7D0 0%, #22C55E 50%, #15803D 100%)',
  promptops: 'linear-gradient(160deg, #F5D0FE 0%, #C084FC 50%, #7E22CE 100%)',
  audit: 'linear-gradient(160deg, #FEF3C7 0%, #F59E0B 50%, #B45309 100%)',
  connectors: 'linear-gradient(160deg, #FBCFE8 0%, #EC4899 50%, #BE185D 100%)',
  images: 'linear-gradient(160deg, #F5D0FE 0%, #D946EF 50%, #A21CAF 100%)',
};

const RANGE = 130;

function DockIcon({
  id,
  mouseX,
  baseSize,
  maxSize,
  magnify,
}: {
  id: WindowId;
  mouseX: MotionValue<number>;
  baseSize: number;
  maxSize: number;
  magnify: boolean;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const def = WINDOWS[id];
  const Icon = def.icon;
  const [hover, setHover] = useState(false);
  const minimized = useWorkspaceStore((s) => s.minimized.includes(id));
  const closed = useWorkspaceStore((s) => s.closed.includes(id));
  const focused = useWorkspaceStore((s) => s.focused === id);
  const solo = useWorkspaceStore((s) => s.maximized === id);
  const { spotlight, exitMaximize, reveal } = useWorkspaceStore.getState();

  // Distance from the cursor to this icon's centre drives its size (macOS magnification on desktop).
  const distance = useTransform(mouseX, (x) => {
    if (!magnify) return Infinity;
    const r = ref.current?.getBoundingClientRect();
    return r ? x - (r.left + r.width / 2) : Infinity;
  });
  const sizeTarget = useTransform(distance, [-RANGE, 0, RANGE], [baseSize, maxSize, baseSize], { clamp: true });
  const size = useSpring(sizeTarget, { mass: 0.1, stiffness: 170, damping: 14 });
  const glyph = useTransform(size, (s) => s * 0.46);

  const running = !closed;
  const label = solo ? `${def.title} · click to go back to all windows` : def.title;

  return (
    <div className="relative flex shrink-0 flex-col items-center">
      <AnimatePresence>
        {magnify && hover && (
          <motion.span
            initial={{ opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.96 }}
            transition={{ duration: 0.12 }}
            className="studio-popover pointer-events-none absolute -top-9 hidden md:inline-flex h-6 items-center whitespace-nowrap rounded-lg px-2.5 text-[12px] font-medium leading-none text-[var(--studio-text)]"
          >
            {label}
          </motion.span>
        )}
      </AnimatePresence>
      <motion.button
        ref={ref}
        type="button"
        style={magnify ? { width: size, height: size, background: TILES[id] } : { width: baseSize, height: baseSize, background: TILES[id] }}
        whileTap={{ scale: 0.88 }}
        onHoverStart={() => magnify && setHover(true)}
        onHoverEnd={() => setHover(false)}
        onClick={() => {
          if (!magnify) {
            reveal(id);
          } else {
            solo ? exitMaximize() : spotlight(id);
          }
        }}
        aria-label={!magnify ? `Switch to ${def.title}` : solo ? `Back to all windows from ${def.title}` : `Open ${def.title} full size`}
        aria-pressed={magnify ? solo : focused}
        title={def.title}
        className={`relative flex cursor-pointer items-center justify-center rounded-[24%] shadow-[0_6px_14px_-6px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.35)] ${minimized ? 'opacity-80' : ''} ${(magnify ? solo : focused && running) ? 'ring-2 ring-sky-300/80 ring-offset-1 ring-offset-transparent' : ''}`}
      >
        <motion.span
          style={magnify ? { width: glyph, height: glyph } : { width: baseSize * 0.46, height: baseSize * 0.46 }}
          className="flex items-center justify-center"
        >
          <Icon className="h-full w-full text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]" strokeWidth={2} style={id === 'sandbox' ? { color: '#4ADE80' } : undefined} />
        </motion.span>
        {def.DockBadge && (
          <span className="absolute -right-1 -top-1">
            <def.DockBadge />
          </span>
        )}
      </motion.button>
      {/* Running indicator */}
      <span
        className={`mt-1 h-1 rounded-full transition-all duration-200 ${
          solo
            ? 'w-3 bg-sky-400 shadow-[0_0_8px_rgba(45,212,255,0.85)]'
            : running
              ? 'w-1 bg-[var(--studio-text)] opacity-75'
              : 'w-1 opacity-0'
        }`}
      />
    </div>
  );
}

const DOCK_DIVIDERS_AFTER = new Set<WindowId>(['events', 'inspector']);

/** macOS-style floating dock: every window has an icon; open/minimized windows show a dot. */
import { getDockGeometry } from './mobileWorkspaceLayout';

function useViewportWidth(): number {
  const [w, setW] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return w;
}

export function Dock({ onSelectAgent: _onSelectAgent }: { onSelectAgent?: (id: string) => void }) {
  const mouseX = useMotionValue(Infinity);
  const viewportWidth = useViewportWidth();
  const { isMobile, baseSize, maxSize, magnify } = getDockGeometry(viewportWidth);

  return (
    <footer className="pointer-events-none fixed bottom-1.5 sm:bottom-2 inset-x-2 z-30 flex justify-center">
      <motion.nav
        onMouseMove={(e) => { if (magnify) mouseX.set(e.clientX); }}
        onMouseLeave={() => mouseX.set(Infinity)}
        aria-label="Dock"
        style={{ height: isMobile ? 54 : 62 }}
        className={`dock-shelf pointer-events-auto flex max-w-full items-end overflow-x-auto no-scrollbar rounded-[18px] sm:rounded-[20px] pb-1 ${
          isMobile ? 'gap-1.5 px-2' : 'gap-2.5 px-2.5'
        }`}
      >
        {ALL_WINDOWS.map((id) => (
          <div key={id} className="flex shrink-0 items-end gap-1.5 sm:gap-2.5">
            <DockIcon id={id} mouseX={mouseX} baseSize={baseSize} maxSize={maxSize} magnify={magnify} />
            {DOCK_DIVIDERS_AFTER.has(id) && (
              <span aria-hidden="true" className="mb-3 h-6 w-px shrink-0 bg-[var(--studio-border)]" />
            )}
          </div>
        ))}
      </motion.nav>
    </footer>
  );
}
