import { useEffect, useState, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { Maximize2, Minimize2, Minus, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useWorkspaceStore, type WindowId } from './useWorkspaceStore';

interface WindowFrameProps {
  id: WindowId;
  title: string;
  icon: LucideIcon;
  accent: string;
  status?: ReactNode;
  children: ReactNode;
}

export function WindowFrame({ id, title, icon: Icon, accent, status, children }: WindowFrameProps) {
  const focused = useWorkspaceStore((s) => s.focused === id);
  const maximized = useWorkspaceStore((s) => s.maximized === id);
  const attentionNonce = useWorkspaceStore((s) => (s.attention?.id === id ? s.attention.nonce : 0));
  const { focus, minimize, close, toggleMaximize } = useWorkspaceStore.getState();
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (!attentionNonce) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 1900);
    return () => clearTimeout(t);
  }, [attentionNonce]);

  return (
    <motion.section
      initial={{ opacity: 0, scale: 0.985, y: 4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onPointerDownCapture={() => focus(id)}
      aria-label={title}
      className={`studio-window relative flex h-full flex-col overflow-hidden ${focused ? 'is-focused' : ''} ${flash ? 'attention' : ''}`}
    >
      <header
        className={`window-drag studio-window-header relative flex h-10 shrink-0 items-center gap-2.5 border-b px-3 sm:px-3.5 select-none ${maximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'}`}
        onDoubleClick={() => toggleMaximize(id)}
      >
        {/* macOS traffic lights: close (to dock, no dot) · minimize (to dock) · zoom (desktop) */}
        <div className="window-controls traffic z-10 shrink-0">
          <button type="button" className="tl-close cursor-pointer" onClick={() => close(id)} title="Close" aria-label={`Close ${title}`}>
            <X />
          </button>
          <button type="button" className="tl-min cursor-pointer" onClick={() => minimize(id)} title="Minimize" aria-label={`Minimize ${title}`}>
            <Minus />
          </button>
          <button
            type="button"
            className="tl-zoom hidden md:flex cursor-pointer"
            onClick={() => toggleMaximize(id)}
            title={maximized ? 'Exit full size (Esc)' : 'Zoom'}
            aria-label={maximized ? `Restore ${title}` : `Maximize ${title}`}
          >
            {maximized ? <Minimize2 /> : <Maximize2 />}
          </button>
        </div>

        {/* Non-overlapping 3-slot header: traffic lights · centered title (truncates cleanly) · right status */}
        <div className="pointer-events-none flex min-w-0 flex-1 items-center justify-center gap-1.5 px-1">
          <Icon className="h-3.5 w-3.5 shrink-0" style={{ color: accent }} />
          <h2 className="typo-panel-heading min-w-0 truncate text-[var(--studio-text)]">{title}</h2>
        </div>

        {status && (
          <div className="z-10 flex max-w-[42%] min-w-0 shrink-0 items-center justify-end gap-1.5 overflow-hidden sm:gap-2">
            {status}
          </div>
        )}
      </header>
      <div className="window-body relative flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
    </motion.section>
  );
}
