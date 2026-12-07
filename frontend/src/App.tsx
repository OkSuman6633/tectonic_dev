import React, { useState, useEffect, useRef } from 'react';
import {
  Box,
  Settings,
  CheckCircle2,
  ChevronDown,
  Plus,
  Layers,
  Sun,
  Moon,
  RotateCcw,
  RefreshCw,
  LogOut,
  UserCircle2,
  Gem,
  KeyRound,
  Menu,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { useAgentStudioStore, type StudioTab } from './store/useAgentStudioStore';
import { useTelemetryStore } from './store/useTelemetryStore';
import { Workspace } from './workspace/Workspace';
import { Dock } from './workspace/Dock';
import { UnifiedStudioTab } from './components/studio/UnifiedStudioTab';
import { PRESETS, useWorkspaceStore, type PresetId, type WindowId } from './workspace/useWorkspaceStore';
import { refreshAllViews } from './workspace/refreshAllViews';
import { ApiKeysModal } from './components/settings/ApiKeysModal';
import { ModelSettingsModal } from './components/settings/ModelSettingsModal';
import { PlanPicker } from './components/plans/PlanPicker';
import { PlanReportPanel } from './components/plans/PlanReportPanel';
import { getUser, signOut } from './services/auth';
import { getPlan } from './services/plans';

// Store code still asks for a "tab" (e.g. after a build: 'sandbox'); in the workspace that means "reveal this window".
const TAB_TO_WINDOW: Record<StudioTab, WindowId> = { command: 'command', visualizer: 'blueprint', sandbox: 'sandbox', inspector: 'inspector' };

function PresetSwitcher({ idSuffix = 'desktop', compact = false }: { idSuffix?: string; compact?: boolean }) {
  const preset = useWorkspaceStore((s) => s.preset);
  const { applyPreset, resetLayout } = useWorkspaceStore.getState();
  return (
    <div className="flex h-8 shrink-0 items-center gap-1.5">
      <div className="studio-pill relative flex h-full items-center rounded-[10px] p-[3px]">
        {(Object.keys(PRESETS) as PresetId[]).map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => applyPreset(id)}
            title={PRESETS[id].description}
            className={`relative z-10 flex h-full cursor-pointer items-center whitespace-nowrap rounded-[7px] ${compact ? 'px-2.5 text-[12px]' : 'px-3.5 text-[13px]'} font-medium leading-none transition-colors ${
              preset === id
                ? 'text-[var(--studio-text)]'
                : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text-secondary)]'
            }`}
          >
            {preset === id && (
              <motion.span
                layoutId={`preset-pill-${idSuffix}`}
                className="absolute inset-0 -z-10 rounded-[7px] bg-white shadow-sm dark:bg-white/[0.14]"
                transition={{ type: 'spring', stiffness: 500, damping: 38 }}
              />
            )}
            {PRESETS[id].label}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={resetLayout}
        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--studio-text-muted)] transition-colors hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)]"
        title="Reset this layout"
        aria-label="Reset this layout"
      >
        <RotateCcw className="h-4 w-4" />
      </button>
    </div>
  );
}

export const App: React.FC = () => {
  const {
    activeTab,
    tabNonce,
    checkEnvConfig,
    showEnvModal,
    setShowEnvModal,
    studioSettings,
    createdAgents,
    selectedAgent,
    setSelectedAgent,
    refreshCreatedAgents,
    startNewBuilderSession,
    restoreStudio,
    loadStudioSettings,
    isRefreshing,
  } = useAgentStudioStore();
  const connectTelemetry = useTelemetryStore((s) => s.connect);
  const selectTelemetryAgent = useTelemetryStore((s) => s.selectAgent);

  const reveal = useWorkspaceStore((s) => s.reveal);
  const currentPreset = useWorkspaceStore((s) => s.preset);

  const focusAgent = (id: string) => {
    selectTelemetryAgent(id);
    reveal('command');
  };

  useEffect(() => {
    if (tabNonce) reveal(TAB_TO_WINDOW[activeTab]);
  }, [tabNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);
  const agentDropdownRef = useRef<HTMLDivElement>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!agentDropdownOpen && !mobileMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (agentDropdownRef.current && !agentDropdownRef.current.contains(event.target as Node)) {
        setAgentDropdownOpen(false);
      }
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(event.target as Node)) {
        setMobileMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [agentDropdownOpen, mobileMenuOpen]);
  const [planName, setPlanName] = useState<string | null>(null);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [showApiKeysModal, setShowApiKeysModal] = useState(false);
  const [planExpired, setPlanExpired] = useState(false);
  const signedIn = getUser();
  const builderModelLabel = studioSettings
    ? (studioSettings.catalogue.find((m) => m.id === studioSettings.model)?.label ?? studioSettings.model)
      + (studioSettings.mode === 'custom' && !studioSettings.custom_error ? ' · custom' : '')
    : '…';
  const [isDarkMode, setIsDarkMode] = useState(() => {
    // Check localStorage or default to dark
    try {
      const saved = localStorage.getItem('theme');
      return saved ? saved === 'dark' : true;
    } catch {
      return true;
    }
  });

  // Apply theme to document
  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.remove('light');
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
    }
    try { localStorage.setItem('theme', isDarkMode ? 'dark' : 'light'); } catch { /* not persisted */ }
  }, [isDarkMode]);

  const toggleTheme = () => {
    setIsDarkMode(prev => !prev);
  };

  // Initialize on mount
  useEffect(() => {
    checkEnvConfig();
    // Reopen the conversations, sessions and agent from before the page refresh (or start fresh).
    restoreStudio();
    connectTelemetry();

    const onPlanExpired = () => {
      setPlanExpired(true);
      setShowPlanModal(true);
    };
    window.addEventListener('tectonic:plan-expired', onPlanExpired);

    // Current plan (for the nav badge, expiration check, and modal).
    getPlan()
      .then((s) => {
        if (s) {
          setPlanName(s.plan.name);
          if (s.is_expired || s.subscription_status === 'expired') {
            setPlanExpired(true);
            setShowPlanModal(true);
          }
        }
      })
      .catch(() => {});

    return () => {
      window.removeEventListener('tectonic:plan-expired', onPlanExpired);
    };
  }, []);

  const handlePlanSelected = () => {
    setPlanExpired(false);
    setShowPlanModal(false);
    getPlan().then((s) => { if (s) setPlanName(s.plan.name); }).catch(() => {});
    loadStudioSettings(); // the model picker catalogue changes with the plan
  };

  const handleStartNewAgent = () => {
    startNewBuilderSession();
    reveal('chat');
  };

  return (
    <div className="flex min-h-[100dvh] h-[100dvh] w-full max-w-[100vw] flex-col overflow-hidden font-sans text-[var(--studio-text)] transition-colors duration-300">
      {/* Top Navbar */}
      <header className="menu-bar relative z-30 flex h-[52px] shrink-0 items-center justify-between gap-3 px-3 sm:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3 lg:flex-initial">
          {/* Logo */}
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-sky-300 via-sky-400 to-indigo-500 shadow-[0_2px_8px_-2px_rgba(45,212,255,0.6),inset_0_1px_0_rgba(255,255,255,0.4)]">
              <Box className="h-4 w-4 text-white" strokeWidth={2.3} />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-[15px] font-semibold tracking-tight text-[var(--studio-text)]">Tectonic</span>
              <span className="hidden text-[12.5px] font-normal text-[var(--studio-text-muted)] xl:inline">Agent Studio</span>
            </div>
          </div>

          {/* Create Another Agent Button */}
          <button
            type="button"
            onClick={handleStartNewAgent}
            className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-sky-400 px-3 text-[13px] font-semibold leading-none text-[#05222E] shadow-sm transition-colors hover:bg-sky-300 active:scale-[0.98]"
            title="Start fresh session to create another agent"
          >
            <Plus className="h-4 w-4 shrink-0" strokeWidth={2.2} />
            <span className="hidden sm:inline">New Chat</span>
          </button>

          {/* Created Agents Selector Dropdown */}
          <div ref={agentDropdownRef} className="relative min-w-0">
            <button
              type="button"
              onClick={() => setAgentDropdownOpen(!agentDropdownOpen)}
              className="studio-pill flex h-8 max-w-[160px] sm:max-w-[230px] cursor-pointer items-center gap-2 rounded-lg px-2.5 sm:px-3 text-[13px] font-medium leading-none text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]"
              title="Switch active agent in sandbox"
            >
              <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--studio-text-muted)]" />
              <span className="min-w-0 truncate">
                {selectedAgent ? selectedAgent.name : 'Agents'}
              </span>
              <span className="inline-flex h-[19px] shrink-0 items-center rounded-md bg-black/10 dark:bg-white/10 px-1.5 font-mono text-[11.5px] leading-none text-[var(--studio-text-secondary)]">
                {createdAgents.length}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[var(--studio-text-muted)] transition-transform duration-150 ${agentDropdownOpen ? 'rotate-180' : ''}`} />
            </button>

            <AnimatePresence>
              {agentDropdownOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                  className="studio-popover fixed sm:absolute top-[48px] sm:top-full left-2 right-2 sm:left-0 sm:right-auto sm:mt-1.5 sm:w-64 rounded-xl p-1.5 space-y-1 z-50"
                >
                  <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--studio-text-muted)] border-b border-studio-border flex items-center justify-between">
                    <span>Created Agents</span>
                    <button
                      type="button"
                      onClick={() => refreshCreatedAgents()}
                      className="cursor-pointer text-[11px] font-medium normal-case text-sky-400 hover:underline"
                    >
                      Refresh
                    </button>
                  </div>
                  {createdAgents.length === 0 ? (
                    <div className="p-2.5 text-[12px] text-[var(--studio-text-muted)]">
                      No agents found in <code className="font-mono">generated_agents/</code>
                    </div>
                  ) : (
                    <div className="max-h-60 overflow-y-auto space-y-0.5">
                      {createdAgents.map((ag) => (
                        <button
                          key={ag.name}
                          type="button"
                          onClick={() => {
                            setSelectedAgent(ag);
                            setAgentDropdownOpen(false);
                          }}
                          className={`w-full cursor-pointer text-left px-2.5 py-2 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                            selectedAgent?.name === ag.name
                              ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                              : 'hover:bg-[var(--studio-hover)] text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]'
                          }`}
                        >
                          <span className="typo-agent-name truncate">{ag.name}</span>
                          <span className="font-mono text-[11px] text-[var(--studio-text-muted)] shrink-0">{ag.files.length} files</span>
                        </button>
                      ))}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Center: workspace layout presets on lg+ */}
        <div className="hidden lg:flex">
          <PresetSwitcher idSuffix="desktop" />
        </div>

        {/* Right: Desktop controls + Mobile compact controls */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setShowEnvModal(true)}
            className="studio-pill hidden h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium leading-none text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)] xl:flex"
            title="The model the Builder runs on (click to change it or add an API key)"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            <span className="truncate">{builderModelLabel}</span>
          </button>

          {/* Current plan + change plan */}
          <button
            type="button"
            onClick={() => setShowPlanModal(true)}
            className="studio-pill flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 sm:px-3 text-[12.5px] sm:text-[13px] font-medium text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]"
            title="View or change your plan"
          >
            <Gem className="h-3.5 w-3.5 shrink-0 text-sky-500" />
            <span className="max-w-[80px] sm:max-w-none truncate">{planName ?? 'Plan'}</span>
          </button>

          {/* Desktop utility icons */}
          <div className="hidden lg:flex items-center gap-1.5">
            {/* Developer API Keys & Docs Portal */}
            <button
              type="button"
              onClick={() => setShowApiKeysModal(true)}
              className="studio-pill flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium leading-none text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]"
              title="Manage API Keys & access Tectonic /v1 Developer API"
            >
              <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--studio-text-muted)]" />
              <span>API Keys</span>
            </button>

            <button
              type="button"
              onClick={() => refreshAllViews()}
              disabled={isRefreshing}
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--studio-text-secondary)] transition-colors hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)] disabled:opacity-60"
              title="Refresh all views: sandbox, Command Center, Blueprint, code, platform windows and history (keeps your conversations)"
              aria-label="Refresh all views"
            >
              <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--studio-text-secondary)] transition-colors hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)]"
              title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => setShowEnvModal(true)}
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--studio-text-secondary)] transition-colors hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)]"
              title="System & Google Gemini Environment Settings"
              aria-label="Environment settings"
            >
              <Settings className="h-4 w-4" />
            </button>

            {signedIn && (
              <div className="studio-pill flex h-8 shrink-0 items-center gap-1.5 rounded-lg pl-2.5 pr-1 text-[13px] leading-none text-[var(--studio-text-secondary)]">
                <UserCircle2 className="h-4 w-4 shrink-0 text-[var(--studio-text-muted)]" />
                <span className="max-w-[110px] truncate font-medium" title={signedIn.admin ? 'Admin' : undefined}>
                  {signedIn.username}
                </span>
                <button
                  type="button"
                  onClick={signOut}
                  className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)]"
                  title="Sign out"
                  aria-label="Sign out"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Mobile / tablet quick controls */}
          <div ref={mobileMenuRef} className="relative flex lg:hidden items-center gap-1">
            <button
              type="button"
              onClick={toggleTheme}
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--studio-text-secondary)] transition-colors hover:bg-[var(--pill-hover)] hover:text-[var(--studio-text)]"
              title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label="Toggle theme"
            >
              {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="studio-pill flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]"
              aria-label="Workspace actions menu"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>

            <AnimatePresence>
              {mobileMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{ duration: 0.14 }}
                  className="studio-popover fixed right-2 top-[48px] z-50 w-[min(290px,calc(100vw-16px))] rounded-2xl p-2 space-y-1"
                >
                  {signedIn && (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--pill-bg)] px-3 py-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <UserCircle2 className="h-4 w-4 shrink-0 text-sky-400" />
                        <span className="truncate text-xs font-semibold text-[var(--studio-text)]">{signedIn.username}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setMobileMenuOpen(false); signOut(); }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25"
                      >
                        <LogOut className="h-3 w-3" /> Sign out
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => { setMobileMenuOpen(false); setShowEnvModal(true); }}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-[var(--studio-hover)]"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span className="truncate">Builder · {builderModelLabel}</span>
                    </span>
                    <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--studio-text-muted)]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => { setMobileMenuOpen(false); setShowPlanModal(true); }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-[var(--studio-hover)]"
                  >
                    <Gem className="h-3.5 w-3.5 shrink-0 text-fuchsia-400" />
                    <span>Plan &amp; Usage ({planName ?? 'Plan'})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { setMobileMenuOpen(false); setShowApiKeysModal(true); }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-[var(--studio-hover)]"
                  >
                    <KeyRound className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    <span>API Keys &amp; /v1 Docs</span>
                  </button>
                  <button
                    type="button"
                    disabled={isRefreshing}
                    onClick={() => { setMobileMenuOpen(false); refreshAllViews(); }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-[var(--studio-hover)] disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${isRefreshing ? 'animate-spin' : ''}`} />
                    <span>Refresh all views</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </header>

      {/* Mobile / Tablet Preset Sub-bar: keeps all 5 workspaces 1-tap accessible below lg */}
      <div className="menu-bar flex lg:hidden shrink-0 items-center justify-between overflow-x-auto no-scrollbar border-t border-white/[0.06] px-2.5 py-1.5">
        <PresetSwitcher idSuffix="mobile" compact />
      </div>

      {/* Either dedicated Unified Studio tab or draggable multi-window workspace */}
      {currentPreset === 'studio' ? (
        <UnifiedStudioTab onSelectAgent={focusAgent} />
      ) : (
        <>
          <Workspace onSelectAgent={focusAgent} />
          <Dock onSelectAgent={focusAgent} />
        </>
      )}

      {/* Builder model (Claude or Gemini) and provider API keys */}
      {showEnvModal && <ModelSettingsModal onClose={() => setShowEnvModal(false)} />}

      {/* Developer API Keys Portal */}
      {showApiKeysModal && <ApiKeysModal onClose={() => setShowApiKeysModal(false)} />}

      {/* Change plan + live plan usage */}
      <AnimatePresence>
        {showPlanModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-2 sm:p-4 backdrop-blur-md"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ type: 'spring', stiffness: 420, damping: 34 }}
              className="studio-popover max-h-[92dvh] w-full max-w-5xl overflow-y-auto rounded-2xl p-3.5 sm:p-6"
            >
              <PlanPicker
                embedded
                expired={planExpired}
                onClose={() => {
                  if (!planExpired) setShowPlanModal(false);
                }}
                onSelected={handlePlanSelected}
              />
              <div className="mt-6 border-t border-studio-border pt-5">
                <PlanReportPanel />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default App;
