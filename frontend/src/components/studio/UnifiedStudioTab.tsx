import React, { useState, useRef, useCallback, useEffect } from 'react';
import {
  Sparkles,
  Columns,
  Maximize2,
  Minimize2,
  RotateCcw,
  PanelLeftClose,
  PanelRightClose,
} from 'lucide-react';
import { SimplifiedChat } from '../chat/SimplifiedChat';
import { Office3D } from '../office/Office3D';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import { useAgentStudioStore } from '../../store/useAgentStudioStore';
import { resolveStudioProgress } from './studioStorytelling';
import { isMobileViewport } from '../../workspace/mobileWorkspaceLayout';
import {
  computePanelDimensions,
  presetFromRatio,
  selectStudioPreset,
  toggleStudioMaximize,
  type StudioLayoutState,
  type StudioPreset,
} from './studioLayout';

interface UnifiedStudioTabProps {
  onSelectAgent?: (id: string) => void;
}

export const UnifiedStudioTab: React.FC<UnifiedStudioTabProps> = ({ onSelectAgent: _onSelectAgent }) => {
  // Layout state: preset ('chat' | 'split' | 'office'), splitRatio (left panel %), and maximize state
  const [layoutState, setLayoutState] = useState<StudioLayoutState>(() => {
    try {
      const saved = localStorage.getItem('tectonic.studio.split');
      const parsed = saved ? parseFloat(saved) : 50;
      const validRatio = Number.isFinite(parsed) ? Math.max(25, Math.min(75, parsed)) : 50;
      return {
        preset: presetFromRatio(validRatio),
        splitRatio: validRatio,
        isMaximized: false,
      };
    } catch {
      return selectStudioPreset('split');
    }
  });

  const [isDragging, setIsDragging] = useState(false);
  const [mobileTab, setMobileTab] = useState<'chat' | 'office'>('chat');
  const [isMobile, setIsMobile] = useState(() => (typeof window !== 'undefined' ? isMobileViewport(window.innerWidth) : false));
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setIsMobile(isMobileViewport(window.innerWidth));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Telemetry counts for live executive header
  const workingCount = useTelemetryStore((s) =>
    s.agentOrder.filter((id) => ['thinking', 'tool_execution'].includes(s.agents[id]?.state ?? '')).length,
  );
  const totalAgents = useTelemetryStore((s) => s.agentOrder.length);
  const isSimulating = useTelemetryStore((s) => s.isSimulating);
  const agentOrder = useTelemetryStore((s) => s.agentOrder);
  const agents = useTelemetryStore((s) => s.agents);
  const toolCalls = useTelemetryStore((s) => s.toolCalls);
  const moduleCalls = useTelemetryStore((s) => s.moduleCalls);
  const activeRuns = useTelemetryStore((s) => s.activeRuns);
  const builderJourney = useAgentStudioStore((s) => s.builderJourney);
  const currentAgentPhase = useAgentStudioStore((s) => s.currentAgentPhase);

  const progressRibbon = resolveStudioProgress(builderJourney, currentAgentPhase, {
    agentOrder,
    agents,
    toolCalls,
    moduleCalls,
    activeRuns,
    isSimulating,
  });

  useEffect(() => {
    const onOpenOffice = () => setMobileTab('office');
    window.addEventListener('tectonic:open-office', onOpenOffice);
    return () => window.removeEventListener('tectonic:open-office', onOpenOffice);
  }, []);

  // Handle divider drag
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      if (!isDragging || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const rawPercent = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(25, Math.min(75, rawPercent));
      setLayoutState({
        preset: presetFromRatio(clamped),
        splitRatio: clamped,
        isMaximized: false,
      });
      try {
        localStorage.setItem('tectonic.studio.split', clamped.toFixed(1));
      } catch {}
    },
    [isDragging],
  );

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    } else {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, handleMouseMove, handleMouseUp]);

  const handleSelectPreset = (preset: StudioPreset) => {
    const next = selectStudioPreset(preset);
    setLayoutState(next);
    try {
      localStorage.setItem('tectonic.studio.split', String(next.splitRatio));
    } catch {}
  };

  const handleToggleMaximize = () => {
    setLayoutState((prev) => toggleStudioMaximize(prev));
  };

  const resetSplit = () => {
    handleSelectPreset('split');
  };

  const dims = computePanelDimensions(layoutState);
  const maxBtnTitle =
    layoutState.preset === 'split'
      ? 'Balanced Split always stays 50% / 50%'
      : layoutState.preset === 'chat'
        ? layoutState.isMaximized
          ? 'Restore Chat split (65% / 35%)'
          : 'Maximize Chat view'
        : layoutState.isMaximized
          ? 'Restore 3D Office split (35% / 65%)'
          : 'Maximize 3D Office view';

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full flex-col overflow-hidden bg-transparent select-none transition-colors"
    >
      {/* Sub-Header: Studio Context & Split Controls */}
      <div className="z-20 flex h-11 shrink-0 items-center justify-between gap-2 border-b border-studio-border/60 bg-[var(--studio-surface)]/85 px-3 sm:px-4 transition-colors">
        {/* Left: Branding & Status */}
        <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-md bg-gradient-to-tr from-sky-400 to-indigo-500 shadow-sm">
              <Sparkles className="h-3.5 w-3.5 text-white" />
            </div>
            <span className="hidden sm:inline text-[13px] font-semibold tracking-tight text-[var(--studio-text)]">
              Studio Workspace
            </span>
          </div>

          <span className="hidden sm:inline h-3.5 w-px bg-[var(--studio-border)]" />

          {/* Real-time Status Badge */}
          <div className="flex h-7 min-w-0 items-center gap-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-2.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            <span className="hidden sm:inline">3D Sync</span>
            <span className="truncate font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
              <span className="hidden sm:inline">· </span>{workingCount > 0 ? `${workingCount} working` : totalAgents > 0 ? `${totalAgents} ready` : 'Live'}
            </span>
          </div>

          {/* Subtle Build / Simulation Progress Ribbon */}
          {progressRibbon && (
            <div
              className={`hidden md:flex h-7 items-center gap-2 rounded-full border px-2.5 text-[11px] font-medium transition-colors ${
                progressRibbon.verified
                  ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300'
              }`}
              title={`${progressRibbon.label} (${progressRibbon.percent}%)`}
            >
              <span className="whitespace-nowrap">{progressRibbon.label}</span>
              <span className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-900/10 dark:bg-white/15">
                <span
                  className={`block h-full rounded-full transition-all duration-500 ${
                    progressRibbon.verified ? 'bg-emerald-500' : 'bg-sky-500'
                  }`}
                  style={{ width: `${progressRibbon.percent}%` }}
                />
              </span>
              {progressRibbon.badge && (
                <span className="font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                  → {progressRibbon.badge}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Center/Right: Layout Controls */}
        <div className="flex items-center gap-1.5">
          {/* Mobile Tab Switcher */}
          <div className="flex md:hidden rounded-lg bg-slate-200/80 dark:bg-white/[0.08] p-0.5 text-[11px]">
            <button
              onClick={() => setMobileTab('chat')}
              className={`rounded-md px-2.5 py-1 font-medium transition-all ${
                mobileTab === 'chat' ? 'bg-sky-500 text-white shadow' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              Architect
            </button>
            <button
              onClick={() => setMobileTab('office')}
              className={`rounded-md px-2.5 py-1 font-medium transition-all ${
                mobileTab === 'office' ? 'bg-indigo-500 text-white shadow' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              3D Office
            </button>
          </div>

          {/* Desktop Split Presets */}
          <div className="studio-pill hidden md:flex items-center gap-0.5 rounded-[10px] p-[2px]">
            <button
              type="button"
              onClick={() => handleSelectPreset('chat')}
              title="Expand Chat (65% / 35%)"
              className={`flex h-6 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors ${
                layoutState.preset === 'chat'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-white/[0.14] dark:text-white'
                  : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text)] hover:bg-[var(--studio-hover)]'
              }`}
            >
              <PanelLeftClose className="h-3.5 w-3.5 text-sky-500" />
              <span>Chat</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectPreset('split')}
              title="Balanced Split (50% / 50%)"
              className={`flex h-6 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors ${
                layoutState.preset === 'split'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-white/[0.14] dark:text-white'
                  : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text)] hover:bg-[var(--studio-hover)]'
              }`}
            >
              <Columns className="h-3.5 w-3.5 text-emerald-500" />
              <span>Split</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectPreset('office')}
              title="Expand 3D Office (35% / 65%)"
              className={`flex h-6 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors ${
                layoutState.preset === 'office'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-white/[0.14] dark:text-white'
                  : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text)] hover:bg-[var(--studio-hover)]'
              }`}
            >
              <PanelRightClose className="h-3.5 w-3.5 text-purple-400" />
              <span>3D Office</span>
            </button>
          </div>

          {/* Context-aware Maximize / Minimize Toggle Button */}
          <div className="hidden md:flex items-center gap-1">
            <button
              type="button"
              onClick={handleToggleMaximize}
              className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--studio-text-muted)] hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)] transition-colors ${
                layoutState.isMaximized
                  ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border border-sky-500/35'
                  : ''
              }`}
              title={maxBtnTitle}
              aria-label={maxBtnTitle}
            >
              {layoutState.isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={resetSplit}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--studio-text-muted)] hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)] transition-colors"
              title="Reset layout to 50% / 50% default"
              aria-label="Reset layout to 50% / 50% default"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Progress Ribbon strip */}
      {progressRibbon && (
        <div
          className={`flex md:hidden shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-[11px] font-medium ${
            progressRibbon.verified
              ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300'
          }`}
        >
          <span className="truncate">{progressRibbon.label}</span>
          <div className="flex shrink-0 items-center gap-2">
            <span className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-900/10 dark:bg-white/15">
              <span
                className={`block h-full rounded-full transition-all duration-500 ${
                  progressRibbon.verified ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
                style={{ width: `${progressRibbon.percent}%` }}
              />
            </span>
            {progressRibbon.badge && (
              <span className="font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                → {progressRibbon.badge}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Split-Screen Content Viewport */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* Left Side: Simplified Architect Chat (Gemini Style) */}
        <div
          style={
            isMobile
              ? undefined
              : {
                  width: dims.chatWidth,
                  display: dims.showChat ? 'flex' : 'none',
                }
          }
          className={`relative h-full flex-col overflow-hidden ${
            isDragging ? 'transition-none will-change-[width]' : 'transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'
          } ${
            isMobile
              ? mobileTab === 'office'
                ? 'hidden'
                : 'flex w-full flex-1'
              : 'w-full md:w-auto'
          }`}
        >
          <SimplifiedChat />
        </div>

        {/* Seamless Draggable Resizer Handle (Desktop only, zero dark gap stripe) */}
        {dims.showDivider && (
          <div
            onMouseDown={handleMouseDown}
            onDoubleClick={resetSplit}
            title="Drag to resize split view · Double click to reset"
            className={`group relative z-30 -mx-1 hidden md:flex w-2 shrink-0 cursor-col-resize items-center justify-center transition-colors ${
              isDragging ? 'bg-sky-400/20' : 'bg-transparent hover:bg-sky-400/15'
            }`}
          >
            {/* Subtle hairline + visual grip on hover */}
            <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/[0.08]" />
            <div
              className={`h-10 w-1 rounded-full transition-all ${
                isDragging
                  ? 'h-16 bg-sky-400 shadow-[0_0_12px_rgba(45,212,255,0.85)]'
                  : 'opacity-0 group-hover:opacity-100 group-hover:h-14 group-hover:bg-sky-400'
              }`}
            />
          </div>
        )}

        {/* Right Side: Blueprint 3D Office Campus */}
        <div
          style={
            isMobile
              ? undefined
              : {
                  width: dims.officeWidth,
                  display: dims.showOffice ? 'flex' : 'none',
                }
          }
          className={`relative h-full flex-1 flex-col overflow-hidden bg-slate-900 dark:bg-slate-950 ${
            isDragging ? 'transition-none will-change-[width]' : 'transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'
          } ${
            isMobile
              ? mobileTab === 'chat'
                ? 'hidden'
                : 'flex w-full flex-1'
              : 'w-full md:w-auto'
          }`}
        >
          {/* Simulation indicator positioned so it never collides with HUD or bottom legend */}
          {isSimulating && (
            <div className="pointer-events-none absolute right-2.5 bottom-[74px] sm:right-3 sm:bottom-16 z-10 flex items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-[#040E26]/95 px-2.5 sm:px-3 py-1 text-[11px] font-mono text-cyan-300 shadow-[0_0_18px_rgba(0,180,255,0.22)]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400" />
              <span>Simulation Active</span>
            </div>
          )}

          <div className="h-full w-full">
            <Office3D />
          </div>
        </div>
      </div>
    </div>
  );
};
