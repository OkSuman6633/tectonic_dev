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
  Sparkles,
  Hammer,
  Activity,
  Bug,
  Cpu,
} from 'lucide-react';
import { motion } from 'framer-motion';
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
import { cancelBillingCheckout, getPlan, verifyStripeSession } from './services/plans';

// Store code still asks for a "tab" (e.g. after a build: 'sandbox'); in the workspace that means "reveal this window".
const TAB_TO_WINDOW: Record<StudioTab, WindowId> = { command: 'command', visualizer: 'blueprint', sandbox: 'sandbox', inspector: 'inspector' };

const PRESET_ICONS: Record<PresetId, { icon: React.ComponentType<{ className?: string }>; color: string }> = {
  studio: { icon: Sparkles, color: '#2DD4FF' },
  build: { icon: Hammer, color: '#60A5FA' },
  monitor: { icon: Activity, color: '#A78BFA' },
  debug: { icon: Bug, color: '#34D399' },
  platform: { icon: Cpu, color: '#FBBF24' },
};

function PresetSwitcher({ idSuffix = 'desktop', compact = false }: { idSuffix?: string; compact?: boolean }) {
  const preset = useWorkspaceStore((s) => s.preset);
  const { applyPreset, resetLayout } = useWorkspaceStore.getState();
  return (
    <div className="flex h-7 max-w-full items-center gap-1 overflow-x-auto no-scrollbar">
      <div className="relative isolate flex h-full shrink-0 items-center rounded-[10px] border border-[var(--studio-border)] bg-[var(--studio-card)]/80 p-[2px]">
        {(Object.keys(PRESETS) as PresetId[]).map((id) => {
          const meta = PRESET_ICONS[id];
          const Icon = meta.icon;
          const active = preset === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => applyPreset(id)}
              title={PRESETS[id].description}
              className={`relative flex h-full shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] ${
                compact ? 'px-2 text-[11px]' : 'px-2.5 text-[11.5px]'
              } font-medium leading-none transition-colors ${
                active ? 'text-[var(--studio-text)]' : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text)]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId={`preset-pill-${idSuffix}`}
                  className="pointer-events-none absolute inset-0 z-0 rounded-[7px] bg-[var(--studio-surface)] shadow-sm ring-1 ring-[var(--studio-border)]"
                  transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                />
              )}
              <span className="relative z-10 flex items-center gap-1">
                <span style={{ color: active ? meta.color : 'currentColor' }} className="flex items-center">
                  <Icon className="h-3 w-3 shrink-0" />
                </span>
                <span>{PRESETS[id].label}</span>
              </span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        onClick={resetLayout}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--studio-text-muted)] transition-colors hover:bg-[var(--studio-hover)] hover:text-[var(--studio-text)]"
        title="Reset this layout"
      >
        <RotateCcw className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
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
    ? studioSettings.mode === 'tectonic_chosen'
      ? 'Tectonic chosen (Auto)'
      : (studioSettings.catalogue.find((m) => m.id === studioSettings.model)?.label ?? studioSettings.model)
        + (studioSettings.mode === 'custom' && !studioSettings.custom_error ? ' · User chosen' : ' · Tectonic default')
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

    // Handle Stripe Hosted Checkout return (?billing_stripe_status=success&session_id=...)
    const params = new URLSearchParams(window.location.search);
    const stripeStatus = params.get('billing_stripe_status');
    const stripeSessionId = params.get('session_id') || '';
    const stripeTxId = params.get('tx_id') || '';
    if (stripeStatus) {
      window.history.replaceState({}, '', window.location.pathname);
      if (stripeStatus === 'success' && stripeSessionId) {
        verifyStripeSession({ tx_id: stripeTxId || undefined, session_id: stripeSessionId })
          .then(() => {
            window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
            return getPlan();
          })
          .then((s) => {
            if (s) setPlanName(s.plan.name);
            loadStudioSettings();
          })
          .catch(() => {});
      } else if (stripeStatus === 'cancelled' && stripeTxId) {
        cancelBillingCheckout(stripeTxId, 'User cancelled Stripe Hosted Checkout.');
      }
    }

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
      <header className="menu-bar relative z-30 flex h-11 shrink-0 items-center justify-between gap-2 px-2.5 sm:px-4">
        <div className="flex min-w-0 shrink items-center gap-1.5 sm:gap-2.5">
          {/* Logo */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-[7px] bg-gradient-to-br from-sky-300 via-sky-400 to-indigo-500 shadow-[0_2px_8px_-2px_rgba(45,212,255,0.6),inset_0_1px_0_rgba(255,255,255,0.4)]">
              <Box className="h-3.5 w-3.5 text-white" strokeWidth={2.4} />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="typo-panel-heading text-[var(--studio-text)]">Tectonic</span>
              <span className="hidden text-[12px] font-normal text-[var(--studio-text-muted)] 2xl:inline">Agent Studio</span>
            </div>
          </div>

          {/* Create Another Agent Button */}
          <button
            onClick={handleStartNewAgent}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-sky-400 px-2.5 text-[12px] font-medium leading-none text-[#05222E] shadow-[0_2px_10px_-3px_rgba(45,212,255,0.7)] transition-colors hover:bg-sky-300"
            title="Start fresh session to create another agent"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline lg:hidden xl:inline">New Chat</span>
          </button>

          {/* Created Agents Selector Dropdown */}
          <div ref={agentDropdownRef} className="relative min-w-0">
            <button
              onClick={() => setAgentDropdownOpen(!agentDropdownOpen)}
              className="flex h-7 max-w-[125px] sm:max-w-[180px] lg:max-w-[145px] xl:max-w-[190px] items-center gap-1.5 rounded-full bg-white/[0.08] px-2 sm:px-2.5 text-[12px] font-medium leading-none text-[var(--studio-text-secondary)] shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.08)] transition-colors hover:bg-white/[0.13] hover:text-[var(--studio-text)]"
              title="Switch active agent in sandbox"
            >
              <Layers className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
              <span className="min-w-0 truncate">
                {selectedAgent ? selectedAgent.name : 'Agents'}
              </span>
              <span className="inline-flex h-[18px] shrink-0 items-center rounded-full bg-indigo-500/20 px-1.5 font-mono text-[11px] leading-none text-indigo-300">
                {createdAgents.length}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
            </button>

            {agentDropdownOpen && (
              <div className="fixed sm:absolute top-[48px] sm:top-full left-2 right-2 sm:left-0 sm:right-auto sm:mt-1 sm:w-64 rounded-xl bg-studio-card border border-white/10 shadow-2xl p-1.5 space-y-1 z-50 animate-in fade-in zoom-in-95 duration-150">
                <div className="px-2 py-1 text-[12px] uppercase tracking-wider text-slate-400 border-b border-white/5 flex items-center justify-between">
                  <span>Created Agents</span>
                  <button
                    onClick={() => refreshCreatedAgents()}
                    className="text-[12px] font-medium normal-case text-sky-400 hover:underline"
                  >
                    Refresh
                  </button>
                </div>
                {createdAgents.length === 0 ? (
                  <div className="p-2 text-[12px] text-slate-400">
                    No agents found in <code className="font-mono">generated_agents/</code>
                  </div>
                ) : (
                  <div className="max-h-60 overflow-y-auto space-y-1">
                    {createdAgents.map((ag) => (
                      <button
                        key={ag.name}
                        onClick={() => {
                          setSelectedAgent(ag);
                          setAgentDropdownOpen(false);
                        }}
                        className={`w-full text-left p-2 rounded-lg transition-colors flex items-center justify-between gap-2 ${selectedAgent?.name === ag.name
                          ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                          : 'hover:bg-white/5 text-slate-300'
                          }`}
                      >
                        <span className="typo-agent-name truncate">{ag.name}</span>
                        <span className="font-mono text-[12px] text-slate-500 shrink-0">{ag.files.length} files</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Center: workspace layout presets on lg+, cleanly bounded so pills never collide */}
        <div className="hidden lg:flex min-w-0 flex-1 items-center justify-center px-1">
          <PresetSwitcher idSuffix="desktop" />
        </div>

        {/* Right: Desktop controls + Mobile compact controls */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            onClick={() => setShowEnvModal(true)}
            className="hidden h-7 shrink-0 items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 text-[12px] font-medium leading-none text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)] 2xl:flex"
            title="The model the Builder runs on (click to change it or add an API key)"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="max-w-[160px] truncate">Builder · {builderModelLabel}</span>
          </button>

          {/* Current plan + change plan */}
          <button
            onClick={() => setShowPlanModal(true)}
            className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-white/[0.06] px-2 sm:px-2.5 text-[11.5px] sm:text-[12px] font-medium text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)]"
            title="View or change your plan"
          >
            <Gem className="h-3.5 w-3.5 shrink-0 text-fuchsia-300" />
            <span className="max-w-[68px] sm:max-w-[100px] truncate">{planName ?? 'Plan'}</span>
          </button>

          {/* Desktop utility icons */}
          <div className="hidden lg:flex items-center gap-1.5">
            {/* Developer API Keys & Docs Portal */}
            <button
              onClick={() => setShowApiKeysModal(true)}
              className="flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 text-[12px] font-medium leading-none text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)]"
              title="Manage API Keys, Python SDK Docs & Tectonic /v1 Developer API"
            >
              <KeyRound className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span className="hidden xl:inline">API Keys</span>
            </button>

            <button
              onClick={() => refreshAllViews()}
              disabled={isRefreshing}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)] disabled:opacity-60"
              title="Refresh all views: sandbox, Command Center, Blueprint, code, platform windows and history (keeps your conversations)"
            >
              <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>

            <button
              onClick={toggleTheme}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)]"
              title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              onClick={() => setShowEnvModal(true)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)]"
              title="System & Google Gemini Environment Settings"
            >
              <Settings className="h-4 w-4" />
            </button>

            {signedIn && (
              <div className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-white/[0.06] pl-2.5 pr-1 text-[12px] leading-none text-[var(--studio-text-secondary)]">
                <UserCircle2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span className="max-w-[110px] truncate font-medium" title={signedIn.admin ? 'Admin' : undefined}>
                  {signedIn.username}
                </span>
                <button
                  onClick={signOut}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)]"
                  title="Sign out"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Mobile / tablet quick controls */}
          <div ref={mobileMenuRef} className="relative flex lg:hidden items-center gap-1">
            <button
              onClick={toggleTheme}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--studio-text)]"
              title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label="Toggle theme"
            >
              {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[var(--studio-text-secondary)] transition-colors hover:bg-white/[0.14] hover:text-[var(--studio-text)]"
              aria-label="Workspace actions menu"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>

            {mobileMenuOpen && (
              <div className="fixed right-2 top-[48px] z-50 w-[min(290px,calc(100vw-16px))] rounded-2xl border border-studio-border bg-[var(--popover-bg)] p-2 shadow-2xl backdrop-blur-2xl space-y-1">
                {signedIn && (
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.05] px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <UserCircle2 className="h-4 w-4 shrink-0 text-sky-400" />
                      <span className="truncate text-xs font-semibold text-[var(--studio-text)]">{signedIn.username}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setMobileMenuOpen(false); signOut(); }}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25"
                    >
                      <LogOut className="h-3 w-3" /> Sign out
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => { setMobileMenuOpen(false); setShowEnvModal(true); }}
                  className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-white/[0.07]"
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
                  className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-white/[0.07]"
                >
                  <Gem className="h-3.5 w-3.5 shrink-0 text-fuchsia-300" />
                  <span>Plan &amp; Usage ({planName ?? 'Plan'})</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setMobileMenuOpen(false); setShowApiKeysModal(true); }}
                  className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-white/[0.07]"
                >
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>API Keys &amp; /v1 Docs</span>
                </button>
                <button
                  type="button"
                  disabled={isRefreshing}
                  onClick={() => { setMobileMenuOpen(false); refreshAllViews(); }}
                  className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[var(--studio-text)] hover:bg-white/[0.07] disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>Refresh all views</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Mobile / Tablet Preset Sub-bar: keeps all 5 workspaces 1-tap accessible below lg without clipping */}
      <div className="menu-bar relative z-20 flex lg:hidden w-full shrink-0 items-center justify-start sm:justify-center overflow-x-auto no-scrollbar border-t border-[var(--studio-border)] px-2 py-1.5">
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
      {showPlanModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 sm:p-4 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="max-h-[92dvh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-studio-border bg-studio-card p-3.5 sm:p-6 shadow-2xl">
            <PlanPicker
              embedded
              expired={planExpired}
              onClose={() => {
                if (!planExpired) setShowPlanModal(false);
              }}
              onSelected={handlePlanSelected}
            />
            <div className="mt-6 border-t border-white/10 pt-5">
              <PlanReportPanel />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
