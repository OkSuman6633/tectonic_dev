import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Columns2,
  Maximize2,
  Minimize2,
  PanelLeft,
  Rows2,
  X,
} from 'lucide-react';
import { WINDOWS } from './windows';
import { useWorkspaceStore, type PresetId, type WindowId } from './useWorkspaceStore';
import { useTelemetryStore } from '../store/useTelemetryStore';

function useLiveWindowBadge(id: WindowId): { busy: boolean; countText?: string } {
  const activeAgentCount = useTelemetryStore((s) =>
    s.agentOrder.filter((aid) => ['thinking', 'tool_execution', 'running'].includes(s.agents[aid]?.state ?? '')).length,
  );
  const eventsCount = useTelemetryStore((s) => s.logs.length);
  const modState = useTelemetryStore((s) => {
    if (id === 'knowledge') return s.modules.agentic_rag?.state ?? s.modules.vector_db?.state;
    if (id === 'finops') return s.modules.finops?.state;
    if (id === 'promptops') return s.modules.promptops?.state;
    if (id === 'audit') return s.modules.auditability?.state;
    if (id === 'connectors') return s.modules.mcp?.state ?? s.modules.external_connectors?.state;
    return undefined;
  });

  if (id === 'command' || id === 'blueprint' || id === 'roster') {
    return {
      busy: activeAgentCount > 0,
      countText: activeAgentCount > 0 ? `${activeAgentCount}` : undefined,
    };
  }
  if (id === 'events') {
    return {
      busy: false,
      countText: eventsCount > 0 ? `${eventsCount > 99 ? '99+' : eventsCount}` : undefined,
    };
  }
  return { busy: modState === 'busy' || modState === 'booting' };
}

/** Smooth frosted iOS glass surface card hosting one Tectonic window without bulky chrome. */
function StagePane({
  id,
  onSelectAgent,
  viewNonce,
  headerExtra,
  compact = false,
  allowExpand = true,
  hideHeader = false,
}: {
  id: WindowId;
  onSelectAgent: (id: string) => void;
  viewNonce: number;
  headerExtra?: ReactNode;
  compact?: boolean;
  allowExpand?: boolean;
  hideHeader?: boolean;
}) {
  const def = WINDOWS[id];
  const Icon = def.icon;
  const Status = def.Status;
  const focused = useWorkspaceStore((s) => s.focused === id);
  const maximized = useWorkspaceStore((s) => s.maximized === id);
  const attentionNonce = useWorkspaceStore((s) => (s.attention?.id === id ? s.attention.nonce : 0));
  const { focus, toggleMaximize } = useWorkspaceStore.getState();
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (!attentionNonce) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 1600);
    return () => clearTimeout(t);
  }, [attentionNonce]);

  return (
    <motion.section
      layout="position"
      initial={{ opacity: 0, y: 6, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 34, mass: 0.7 }}
      onPointerDownCapture={() => focus(id)}
      aria-label={def.title}
      className={`studio-window flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] sm:rounded-[20px] ${
        focused ? 'is-focused' : ''
      } ${flash ? 'attention' : ''}`}
    >
      {!hideHeader && (
        <header
          onDoubleClick={() => allowExpand && toggleMaximize(id)}
          className={`studio-window-header relative flex shrink-0 items-center justify-between gap-2 border-b px-3 select-none ${
            compact ? 'h-9' : 'h-10'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-white/10"
              style={{ background: `${def.accent}1A` }}
            >
              <Icon className="h-3.5 w-3.5" style={{ color: def.accent }} />
            </span>
            <h2 className="truncate text-[12.5px] font-semibold tracking-tight text-[var(--studio-text)]">
              {def.title}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {Status && <div className="flex items-center">{<Status />}</div>}
            {headerExtra}
            {allowExpand && (
              <button
                type="button"
                onClick={() => toggleMaximize(id)}
                title={maximized ? 'Exit full view (Esc)' : `Expand ${def.title}`}
                aria-label={maximized ? `Restore ${def.title}` : `Expand ${def.title}`}
                className="hidden sm:flex h-6 w-6 items-center justify-center rounded-lg text-[var(--studio-text-muted)] transition-colors hover:bg-white/[0.09] hover:text-[var(--studio-text)]"
              >
                {maximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </header>
      )}
      <div className="window-body relative min-h-0 flex-1 overflow-hidden">
        <Fragment key={viewNonce}>{def.render({ onSelectAgent })}</Fragment>
      </div>
    </motion.section>
  );
}

/** iOS Segmented Pill Tab Strip with animated spring indicator and live activity badges. */
function SegmentedPills({
  items,
  active,
  onSelect,
  layoutKey,
}: {
  items: WindowId[];
  active: WindowId | string;
  onSelect: (id: any) => void;
  layoutKey: string;
}) {
  return (
    <div className="isolate flex items-center gap-1 overflow-x-auto no-scrollbar rounded-xl border border-[var(--studio-border)] bg-[var(--studio-card)]/85 p-1 backdrop-blur-md">
      {items.map((id) => (
        <SegmentButton
          key={id}
          id={id}
          isActive={active === id}
          onClick={() => onSelect(id)}
          layoutKey={layoutKey}
        />
      ))}
    </div>
  );
}

function SegmentButton({
  id,
  isActive,
  onClick,
  layoutKey,
}: {
  id: WindowId;
  isActive: boolean;
  onClick: () => void;
  layoutKey: string;
}) {
  const def = WINDOWS[id];
  const Icon = def.icon;
  const { busy, countText } = useLiveWindowBadge(id);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] px-2.5 text-[11.5px] font-medium transition-colors ${
        isActive ? 'text-[var(--studio-text)]' : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text-secondary)]'
      }`}
    >
      {isActive && (
        <motion.span
          layoutId={`seg-pill-${layoutKey}`}
          className="pointer-events-none absolute inset-0 z-0 rounded-[9px] bg-[var(--studio-surface)] shadow-sm ring-1 ring-[var(--studio-border)]"
          transition={{ type: 'spring', stiffness: 480, damping: 36 }}
        />
      )}
      <Icon className="relative z-10 h-3.5 w-3.5 shrink-0" style={{ color: def.accent }} />
      <span className="relative z-10">{def.title}</span>
      {busy && (
        <span className="relative z-10 h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
      )}
      {countText && (
        <span className="relative z-10 rounded-full border border-[var(--studio-border)] bg-[var(--studio-hover)] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[var(--studio-text-secondary)]">
          {countText}
        </span>
      )}
    </button>
  );
}

/** Interactive iOS-style draggable divider handle (horizontal or vertical). */
function DragHandle({
  direction,
  onDrag,
}: {
  direction: 'vertical' | 'horizontal';
  onDrag: (deltaOrPos: { clientX: number; clientY: number }) => void;
}) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => onDrag({ clientX: e.clientX, clientY: e.clientY });
    const onUp = () => setDragging(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging, onDrag]);

  if (direction === 'vertical') {
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        className="group flex w-3 shrink-0 cursor-col-resize items-center justify-center touch-none select-none"
        title="Drag to resize panels"
      >
        <div
          className={`h-10 w-1 rounded-full transition-all ${
            dragging ? 'h-16 bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.7)]' : 'bg-white/15 group-hover:h-14 group-hover:bg-sky-300/70'
          }`}
        />
      </div>
    );
  }

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      onPointerDown={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      className="group flex h-3 shrink-0 cursor-row-resize items-center justify-center touch-none select-none"
      title="Drag to resize height"
    >
      <div
        className={`h-1 w-12 rounded-full transition-all ${
          dragging ? 'w-20 bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.7)]' : 'bg-white/15 group-hover:w-16 group-hover:bg-sky-300/70'
        }`}
      />
    </div>
  );
}

function readRatio(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = parseFloat(localStorage.getItem(key) || '');
    return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  } catch {
    return fallback;
  }
}

function writeRatio(key: string, val: number) {
  try {
    localStorage.setItem(key, val.toFixed(1));
  } catch {
    /* ignore */
  }
}

const MODE_WINDOWS: Record<Exclude<PresetId, 'studio'>, WindowId[]> = {
  build: ['chat', 'command', 'blueprint', 'roster', 'events'],
  monitor: ['command', 'blueprint', 'events', 'roster', 'chat'],
  debug: ['sandbox', 'inspector', 'events', 'command', 'chat'],
  platform: ['knowledge', 'connectors', 'finops', 'promptops', 'audit', 'images', 'command'],
};

export function ModeStageWorkspace({
  preset,
  mobile,
  onSelectAgent,
}: {
  preset: Exclude<PresetId, 'studio'>;
  mobile: boolean;
  onSelectAgent: (id: string) => void;
}) {
  const focused = useWorkspaceStore((s) => s.focused);
  const maximized = useWorkspaceStore((s) => s.maximized);
  const attention = useWorkspaceStore((s) => s.attention);
  const viewNonce = useWorkspaceStore((s) => s.viewNonce);
  const { exitMaximize, minimize } = useWorkspaceStore.getState();

  // Per-mode active stage selections
  const [mobileWindow, setMobileWindow] = useState<WindowId>(MODE_WINDOWS[preset][0]);
  const [buildRightTab, setBuildRightTab] = useState<'split' | WindowId>('split');
  const [monitorLayout, setMonitorLayout] = useState<'split' | 'command' | 'blueprint'>('split');
  const [monitorDrawerTab, setMonitorDrawerTab] = useState<WindowId>('events');
  const [monitorDrawerOpen, setMonitorDrawerOpen] = useState(true);
  const [debugLayout, setDebugLayout] = useState<'split' | 'sandbox' | 'inspector'>('split');
  const [debugDrawerTab, setDebugDrawerTab] = useState<WindowId>('events');
  const [debugDrawerOpen, setDebugDrawerOpen] = useState(true);
  const [platformPrimary, setPlatformPrimary] = useState<WindowId>('knowledge');
  const [platformSecondary, setPlatformSecondary] = useState<WindowId | null>(null);

  // Resizable ratios
  const [buildLeftPct, setBuildLeftPct] = useState(() => readRatio('tectonic.stage.buildLeft', 38, 26, 58));
  const [monitorTopPct, setMonitorTopPct] = useState(() => readRatio('tectonic.stage.monitorTop', 62, 42, 80));
  const [debugLeftPct, setDebugLeftPct] = useState(() => readRatio('tectonic.stage.debugLeft', 50, 30, 72));
  const [debugTopPct, setDebugTopPct] = useState(() => readRatio('tectonic.stage.debugTop', 65, 42, 82));

  const stageRef = useRef<HTMLDivElement>(null);

  // Live telemetry counts for Monitor banner & Platform sidebar
  const workingCount = useTelemetryStore((s) =>
    s.agentOrder.filter((aid) => ['thinking', 'tool_execution', 'running'].includes(s.agents[aid]?.state ?? '')).length,
  );
  const totalAgents = useTelemetryStore((s) => s.agentOrder.length);
  const eventsCount = useTelemetryStore((s) => s.logs.length);

  // Reset mobile active tab when preset changes
  useEffect(() => {
    setMobileWindow(MODE_WINDOWS[preset][0]);
  }, [preset]);

  // Listen for Reset Layout action to restore default split ratios and tabs
  useEffect(() => {
    const onReset = () => {
      try {
        localStorage.removeItem('tectonic.stage.buildLeft');
        localStorage.removeItem('tectonic.stage.monitorTop');
        localStorage.removeItem('tectonic.stage.debugLeft');
        localStorage.removeItem('tectonic.stage.debugTop');
      } catch {
        /* ignore */
      }
      setBuildLeftPct(38);
      setBuildRightTab('split');
      setMonitorTopPct(62);
      setMonitorLayout('split');
      setMonitorDrawerOpen(true);
      setMonitorDrawerTab('events');
      setDebugLeftPct(50);
      setDebugTopPct(65);
      setDebugLayout('split');
      setDebugDrawerOpen(true);
      setDebugDrawerTab('events');
      setPlatformPrimary('knowledge');
      setPlatformSecondary(null);
      setMobileWindow(MODE_WINDOWS[preset][0]);
    };
    window.addEventListener('tectonic:reset-stage', onReset);
    return () => window.removeEventListener('tectonic:reset-stage', onReset);
  }, [preset]);

  // Follow programmatic `reveal(id)` or `focus(id)` smoothly into the right pane/tab, or spotlight if outside preset
  useEffect(() => {
    const target = attention?.id ?? focused;
    if (!target) return;
    if (MODE_WINDOWS[preset].includes(target)) {
      setMobileWindow(target);
      if (preset === 'build' && target !== 'chat') setBuildRightTab(target);
      if (preset === 'monitor') {
        if (target === 'command' || target === 'blueprint') setMonitorLayout(target);
        else {
          setMonitorDrawerTab(target);
          setMonitorDrawerOpen(true);
        }
      }
      if (preset === 'debug') {
        if (target === 'sandbox' || target === 'inspector') setDebugLayout('split');
        else {
          setDebugDrawerTab(target);
          setDebugDrawerOpen(true);
        }
      }
      if (preset === 'platform') {
        setPlatformPrimary(target);
      }
    } else if (attention?.id) {
      useWorkspaceStore.getState().spotlight(attention.id);
    }
  }, [attention?.nonce, focused, preset]);

  const handleHorizontalDrag = useCallback(
    (setter: (v: number) => void, storageKey: string, min: number, max: number) =>
      (pt: { clientX: number }) => {
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return;
        const pct = Math.max(min, Math.min(max, ((pt.clientX - rect.left) / rect.width) * 100));
        setter(pct);
        writeRatio(storageKey, pct);
      },
    [],
  );

  const handleVerticalDrag = useCallback(
    (setter: (v: number) => void, storageKey: string, min: number, max: number) =>
      (pt: { clientY: number }) => {
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect || rect.height <= 0) return;
        const pct = Math.max(min, Math.min(max, ((pt.clientY - rect.top) / rect.height) * 100));
        setter(pct);
        writeRatio(storageKey, pct);
      },
    [],
  );

  // =========================================================================
  // MOBILE VIEW (< 768px): Ultra-clean single-stage iOS App Switcher
  // =========================================================================
  if (mobile) {
    const items = MODE_WINDOWS[preset];
    const activeId = items.includes(mobileWindow) ? mobileWindow : items[0];
    const shownId = maximized ?? activeId;
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col gap-1.5 px-2 pt-1.5">
        <div className="shrink-0">
          <SegmentedPills
            items={items}
            active={shownId}
            onSelect={(id: WindowId) => {
              if (maximized) exitMaximize();
              setMobileWindow(id);
            }}
            layoutKey={`mobile-${preset}`}
          />
        </div>
        <div className="min-h-0 flex-1">
          <StagePane
            id={shownId}
            onSelectAgent={onSelectAgent}
            viewNonce={viewNonce}
            compact
            allowExpand={false}
            hideHeader={shownId === 'chat'}
          />
        </div>
      </div>
    );
  }

  // =========================================================================
  // DESKTOP & TABLET STAGE VIEWS (Interactive, iOS Glass, Page-Fitted)
  // =========================================================================
  const renderPresetStage = () => {
    if (preset === 'build') {
      return (
        <div ref={stageRef} className="flex h-full min-h-0 flex-1 items-stretch gap-0 px-3 pt-2.5">
          {/* Left Stage: Anchored Architect Chat */}
          <div style={{ width: `${buildLeftPct}%` }} className="flex min-w-[280px] min-h-0 flex-col">
            <StagePane id="chat" onSelectAgent={onSelectAgent} viewNonce={viewNonce} />
          </div>

          <DragHandle
            direction="vertical"
            onDrag={handleHorizontalDrag(setBuildLeftPct, 'tectonic.stage.buildLeft', 26, 58)}
          />

          {/* Right Stage: Interactive Live Canvas with iOS Segmented Switcher */}
          <div className="flex min-w-0 flex-1 flex-col gap-2 min-h-0">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] px-2.5 py-1.5 backdrop-blur-xl">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setBuildRightTab('split')}
                  className={`relative flex h-7 shrink-0 items-center gap-1.5 rounded-[9px] px-2.5 text-[11.5px] font-medium transition-colors ${
                    buildRightTab === 'split'
                      ? 'bg-sky-500/15 text-[var(--studio-text)] ring-1 ring-sky-500/45'
                      : 'text-[var(--studio-text-muted)] hover:bg-[var(--studio-hover)] hover:text-[var(--studio-text)]'
                  }`}
                >
                  <Rows2 className="h-3.5 w-3.5 text-sky-400" />
                  <span>Live Canvas Split</span>
                </button>
                <span className="h-4 w-px bg-[var(--studio-border)]" />
                <SegmentedPills
                  items={['command', 'blueprint', 'roster', 'events']}
                  active={buildRightTab}
                  onSelect={(id: WindowId) => setBuildRightTab(id)}
                  layoutKey="build-right"
                />
              </div>
              <div className="hidden xl:flex items-center gap-2 pr-1 text-[11px] text-[var(--studio-text-muted)]">
                <span className={`h-1.5 w-1.5 rounded-full ${workingCount > 0 ? 'animate-pulse bg-emerald-400' : 'bg-slate-500'}`} />
                <span>{workingCount}/{totalAgents} active</span>
              </div>
            </div>

            {buildRightTab === 'split' ? (
              <div className="flex min-h-0 flex-1 flex-col gap-2.5">
                <div className="min-h-0 flex-[54]">
                  <StagePane id="command" onSelectAgent={onSelectAgent} viewNonce={viewNonce} compact />
                </div>
                <div className="min-h-0 flex-[46]">
                  <StagePane id="blueprint" onSelectAgent={onSelectAgent} viewNonce={viewNonce} compact />
                </div>
              </div>
            ) : (
              <div className="min-h-0 flex-1">
                <StagePane id={buildRightTab} onSelectAgent={onSelectAgent} viewNonce={viewNonce} />
              </div>
            )}
          </div>
        </div>
      );
    }

    if (preset === 'monitor') {
      return (
        <div ref={stageRef} className="flex h-full min-h-0 flex-1 flex-col px-3 pt-2.5">
          {/* Compact iOS Operations Toolbar */}
          <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] px-3 py-1.5 backdrop-blur-xl">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'split', label: 'Split View', icon: Columns2 },
                  { id: 'command', label: 'Topology Only', icon: Maximize2 },
                  { id: 'blueprint', label: '3D Office Only', icon: PanelLeft },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMonitorLayout(id)}
                  className={`flex h-7 items-center gap-1.5 rounded-[9px] px-2.5 text-[11.5px] font-medium transition-colors ${
                    monitorLayout === id
                      ? 'bg-sky-500/15 text-[var(--studio-text)] ring-1 ring-sky-500/45'
                      : 'text-[var(--studio-text-muted)] hover:bg-[var(--studio-hover)] hover:text-[var(--studio-text)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 text-sky-400" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[var(--studio-text-secondary)]">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--studio-border)] bg-[var(--studio-card)] px-2.5 py-1 font-mono">
                <span className={`h-1.5 w-1.5 rounded-full ${workingCount > 0 ? 'animate-pulse bg-emerald-400' : 'bg-slate-400'}`} />
                {workingCount} active · {totalAgents} agents
              </span>
              <span className="hidden sm:inline-flex items-center rounded-full border border-[var(--studio-border)] bg-[var(--studio-card)] px-2.5 py-1 font-mono">
                {eventsCount} events
              </span>
              <button
                type="button"
                onClick={() => setMonitorDrawerOpen((v) => !v)}
                className="flex h-7 items-center gap-1 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-card)] px-2.5 text-[11px] font-medium text-[var(--studio-text)] hover:bg-[var(--studio-hover)]"
              >
                {monitorDrawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                Telemetry Deck
              </button>
            </div>
          </div>

          {/* Primary Canvas */}
          <div
            style={monitorDrawerOpen ? { height: `${monitorTopPct}%` } : undefined}
            className={`flex min-h-[220px] gap-2.5 ${monitorDrawerOpen ? 'shrink-0' : 'flex-1 min-h-0'}`}
          >
            {(monitorLayout === 'split' || monitorLayout === 'command') && (
              <div className="min-w-0 flex-1 min-h-0">
                <StagePane id="command" onSelectAgent={onSelectAgent} viewNonce={viewNonce} compact />
              </div>
            )}
            {(monitorLayout === 'split' || monitorLayout === 'blueprint') && (
              <div className="min-w-0 flex-1 min-h-0">
                <StagePane id="blueprint" onSelectAgent={onSelectAgent} viewNonce={viewNonce} compact />
              </div>
            )}
          </div>

          {monitorDrawerOpen && (
            <>
              <DragHandle
                direction="horizontal"
                onDrag={handleVerticalDrag(setMonitorTopPct, 'tectonic.stage.monitorTop', 42, 80)}
              />
              <div className="flex min-h-0 flex-1 flex-col gap-1.5">
                <StagePane
                  id={monitorDrawerTab}
                  onSelectAgent={onSelectAgent}
                  viewNonce={viewNonce}
                  compact
                  headerExtra={
                    <SegmentedPills
                      items={['events', 'roster', 'chat']}
                      active={monitorDrawerTab}
                      onSelect={(id: WindowId) => setMonitorDrawerTab(id)}
                      layoutKey="monitor-drawer"
                    />
                  }
                />
              </div>
            </>
          )}
        </div>
      );
    }

    if (preset === 'debug') {
      return (
        <div ref={stageRef} className="flex h-full min-h-0 flex-1 flex-col px-3 pt-2.5">
          {/* Workbench Bar */}
          <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] px-3 py-1.5 backdrop-blur-xl">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'split', label: 'Sandbox + Code Split' },
                  { id: 'sandbox', label: 'Live Sandbox Focus' },
                  { id: 'inspector', label: 'ADK Code Focus' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setDebugLayout(item.id)}
                  className={`flex h-7 items-center rounded-[9px] px-2.5 text-[11.5px] font-medium transition-colors ${
                    debugLayout === item.id
                      ? 'bg-emerald-500/15 text-[var(--studio-text)] ring-1 ring-emerald-500/45'
                      : 'text-[var(--studio-text-muted)] hover:bg-[var(--studio-hover)] hover:text-[var(--studio-text)]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setDebugDrawerOpen((v) => !v)}
              className="flex h-7 items-center gap-1 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-card)] px-2.5 text-[11px] font-medium text-[var(--studio-text)] hover:bg-[var(--studio-hover)]"
            >
              {debugDrawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
              Diagnostics Deck
            </button>
          </div>

          {/* Primary Sandbox + Code Stage */}
          <div
            style={debugDrawerOpen ? { height: `${debugTopPct}%` } : undefined}
            className={`flex min-h-[220px] items-stretch ${debugDrawerOpen ? 'shrink-0' : 'flex-1 min-h-0'}`}
          >
            {(debugLayout === 'split' || debugLayout === 'sandbox') && (
              <div
                style={debugLayout === 'split' ? { width: `${debugLeftPct}%` } : undefined}
                className={debugLayout === 'split' ? 'min-w-[260px] min-h-0' : 'flex-1 min-w-0 min-h-0'}
              >
                <StagePane id="sandbox" onSelectAgent={onSelectAgent} viewNonce={viewNonce} compact />
              </div>
            )}
            {debugLayout === 'split' && (
              <DragHandle
                direction="vertical"
                onDrag={handleHorizontalDrag(setDebugLeftPct, 'tectonic.stage.debugLeft', 30, 72)}
              />
            )}
            {(debugLayout === 'split' || debugLayout === 'inspector') && (
              <div className="min-w-0 flex-1 min-h-0">
                <StagePane id="inspector" onSelectAgent={onSelectAgent} viewNonce={viewNonce} compact />
              </div>
            )}
          </div>

          {debugDrawerOpen && (
            <>
              <DragHandle
                direction="horizontal"
                onDrag={handleVerticalDrag(setDebugTopPct, 'tectonic.stage.debugTop', 42, 82)}
              />
              <div className="flex min-h-0 flex-1 flex-col">
                <StagePane
                  id={debugDrawerTab}
                  onSelectAgent={onSelectAgent}
                  viewNonce={viewNonce}
                  compact
                  headerExtra={
                    <SegmentedPills
                      items={['events', 'command', 'chat']}
                      active={debugDrawerTab}
                      onSelect={(id: WindowId) => setDebugDrawerTab(id)}
                      layoutKey="debug-drawer"
                    />
                  }
                />
              </div>
            </>
          )}
        </div>
      );
    }

    // PLATFORM Mode: Master-Detail iOS / iPadOS Settings Sidebar + Generous Workspace
    const platformGroups: Array<{ title: string; items: WindowId[] }> = [
      { title: 'AI Capabilities', items: ['knowledge', 'promptops', 'images'] },
      { title: 'Integrations', items: ['connectors'] },
      { title: 'Governance & Live', items: ['finops', 'audit', 'command'] },
    ];

    return (
      <div className="flex h-full min-h-0 flex-1 gap-3 px-3 pt-2.5">
        {/* Left iOS Master Navigation List */}
        <aside className="studio-window flex w-[235px] lg:w-[260px] shrink-0 flex-col overflow-hidden rounded-[20px]">
          <div className="studio-window-header flex h-10 shrink-0 items-center justify-between border-b px-3.5">
            <span className="text-[12px] font-semibold tracking-tight text-[var(--studio-text)]">
              Platform Modules
            </span>
            {platformSecondary && (
              <button
                type="button"
                onClick={() => setPlatformSecondary(null)}
                className="text-[10.5px] font-medium text-sky-400 hover:underline"
              >
                Single view
              </button>
            )}
          </div>
          <div className="flex-1 space-y-4 overflow-y-auto p-2.5">
            {platformGroups.map((group) => (
              <div key={group.title} className="space-y-1">
                <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--studio-text-muted)]">
                  {group.title}
                </div>
                <div className="space-y-0.5 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-card)]/80 p-1">
                  {group.items.map((id) => {
                    const def = WINDOWS[id];
                    const Icon = def.icon;
                    const active = platformPrimary === id;
                    const pinned = platformSecondary === id;
                    return (
                      <div key={id} className="group flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setPlatformPrimary(id)}
                          className={`relative flex flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12px] font-medium transition-all ${
                            active
                              ? 'bg-[var(--studio-surface)] text-[var(--studio-text)] shadow-sm ring-1 ring-[var(--studio-border)]'
                              : 'text-[var(--studio-text-secondary)] hover:bg-[var(--studio-hover)] hover:text-[var(--studio-text)]'
                          }`}
                        >
                          <span
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
                            style={{ background: `${def.accent}22` }}
                          >
                            <Icon className="h-3.5 w-3.5" style={{ color: def.accent }} />
                          </span>
                          <span className="min-w-0 flex-1 truncate">{def.title}</span>
                          {active && <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />}
                        </button>
                        {!active && (
                          <button
                            type="button"
                            onClick={() => setPlatformSecondary(pinned ? null : id)}
                            title={pinned ? 'Unpin side-by-side' : `Pin ${def.title} side-by-side`}
                            className={`hidden xl:flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[10px] transition-opacity ${
                              pinned
                                ? 'bg-sky-400/20 text-sky-300 opacity-100'
                                : 'text-slate-400 opacity-0 hover:bg-white/10 group-hover:opacity-100'
                            }`}
                          >
                            <Columns2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* Right Detail Stage */}
        <div className="flex min-w-0 flex-1 gap-2.5 min-h-0">
          <div className="min-w-0 flex-1 min-h-0">
            <StagePane id={platformPrimary} onSelectAgent={onSelectAgent} viewNonce={viewNonce} />
          </div>
          {platformSecondary && (
            <div className="hidden xl:block min-w-0 flex-1 min-h-0">
              <StagePane
                id={platformSecondary}
                onSelectAgent={onSelectAgent}
                viewNonce={viewNonce}
                headerExtra={
                  <button
                    type="button"
                    onClick={() => setPlatformSecondary(null)}
                    className="flex h-6 w-6 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"
                    title="Close split pane"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                }
              />
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {renderPresetStage()}

      {/* Spotlight Overlay: triggered when clicking an external Dock window or Expand button */}
      <AnimatePresence>
        {maximized && (
          <motion.div
            key="ios-spotlight"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-[36] flex items-center justify-center bg-black/50 p-3 pb-[84px] pt-14 backdrop-blur-md sm:p-5 sm:pb-[88px] sm:pt-14"
            onClick={exitMaximize}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 400, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className="flex h-full w-full max-w-[1440px] flex-col"
            >
              <StagePane
                id={maximized}
                onSelectAgent={onSelectAgent}
                viewNonce={viewNonce}
                allowExpand={false}
                headerExtra={
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => minimize(maximized)}
                      className="rounded-lg border border-[var(--studio-border)] bg-[var(--studio-card)] px-2 py-1 text-[11px] font-medium text-[var(--studio-text-secondary)] hover:bg-[var(--studio-hover)] hover:text-[var(--studio-text)]"
                    >
                      Minimize
                    </button>
                    <button
                      type="button"
                      onClick={exitMaximize}
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1 text-[11px] font-semibold text-[var(--studio-text)] ring-1 ring-sky-500/45 hover:bg-sky-500/30"
                    >
                      <ArrowLeft className="h-3 w-3" /> Back
                    </button>
                  </div>
                }
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
