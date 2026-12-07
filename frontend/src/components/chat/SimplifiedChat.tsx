import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  Send,
  Zap,
  Sparkles,
  Paperclip,
  Copy,
  Check,
  Play,
  Wand2,
  MessageSquare,
  Hammer,
  Plus,
  Square,
  History,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useAgentStudioStore } from '../../store/useAgentStudioStore';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import { cancelSimulation, startTourSimulation } from '../../services/telemetrySimulator';
import { MarkdownContent } from './MarkdownContent';
import { ChatbotAvatar } from './ArchitectChat';
import { ConversationHistoryPanel } from './ConversationHistoryPanel';
import { useAttachments, AttachmentChips, AttachButton } from './Attachments';
import { AgentTargetPicker, MentionSuggestions } from './AgentTargetPicker';
import { SearchProviderPicker } from './SearchProviderPicker';
import { DecisionCardGroup } from './DecisionCardGroup';
import { CallTrace } from './CallTrace';
import { GeneratedImages } from './GeneratedImages';
import { SpecCard } from './SpecCard';
import { StreamingAgentDisplay } from './StreamingAgentDisplay';
import { StreamingCodePanel } from '../StreamingCodePanel';
import { AutopilotAnswerCard, IdeasCard, ReviewCard } from './ReviewCards';
import { ConnectorNoticeCard } from '../connectors/ConnectorNoticeCard';
import { WebSearchResultsCard } from './WebSearchResultsCard';
import type { ChatMessage } from '../../types/agent';

const AUTOPILOT_KEY = 'tectonic-autopilot';
const HISTORY_OPEN_KEY = 'tectonic-history-open';
const ATTACHED_ONLY = 'Please look at the attached file(s).';

const readAutopilot = (): boolean => {
  try {
    return localStorage.getItem(AUTOPILOT_KEY) !== 'off';
  } catch {
    return true;
  }
};

const readHistoryOpen = (): boolean => {
  try {
    return localStorage.getItem(HISTORY_OPEN_KEY) !== 'closed';
  } catch {
    return true;
  }
};

const LAUNCHPAD_CARDS = [
  {
    id: 'social-team',
    badge: 'Pre-built',
    title: 'Social Ideation Team',
    desc: 'Competitor scout, trend analyst & content strategist ready to run.',
    cta: 'Load team',
    icon: Sparkles,
    color: 'from-emerald-500/20 to-teal-500/20 text-emerald-500 dark:text-emerald-400 border-emerald-500/30',
  },
  {
    id: 'build-goal',
    badge: '7-Step Build',
    title: 'Build a New Agent',
    desc: 'Describe a workflow in plain English — designs cards, Python & AST.',
    cta: 'Start goal',
    icon: Hammer,
    color: 'from-sky-500/20 to-blue-500/20 text-sky-500 dark:text-sky-400 border-sky-500/30',
  },
  {
    id: 'live-tour',
    badge: '15s Tour',
    title: '3D Office Simulation',
    desc: 'Watch agents collaborate across Guardrails, Memory & Codegen live.',
    cta: 'Play tour',
    icon: Play,
    color: 'from-violet-500/20 to-indigo-500/20 text-violet-500 dark:text-violet-400 border-violet-500/30',
  },
] as const;

const QUICK_ONE_LINERS = [
  'Create an attendance manager agent that logs employee check-ins with SQLite',
  'Build an expense tracker that enforces PII sanitization and budget alerts',
  'Design a multi-agent RAG research assistant with cited summaries',
];

const CopyButton: React.FC<{ text: string }> = React.memo(({ text }) => {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        }).catch(() => {});
      }}
      className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--studio-text-muted)] hover:text-[var(--studio-text)] hover:bg-[var(--pill-hover)] transition-colors"
      title="Copy response"
    >
      {done ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
      <span>{done ? 'Copied' : 'Copy'}</span>
    </button>
  );
});

const SimplifiedMessageRow = React.memo<{
  msg: ChatMessage;
  isChatLoading: boolean;
  onContinueConnect: (channel: 'chat', messageId: string) => void;
}>(({ msg, isChatLoading, onContinueConnect }) => {
  const isUser = msg.sender === 'user';
  const isSystem = msg.sender === 'system';

  if (isSystem) {
    return (
      <div className="animate-msg-in flex justify-center py-0.5">
        <div className="studio-pill rounded-full px-3.5 py-1 text-xs text-[var(--studio-text-secondary)] max-w-lg text-center">
          <MarkdownContent content={msg.content} isUser={false} />
        </div>
      </div>
    );
  }

  if (isUser) {
    return (
      <div className="animate-msg-in flex justify-end">
        <div className="flex flex-col items-end min-w-0 max-w-[88%] md:max-w-[78%] space-y-1">
          {msg.agentTarget && (
            <span className="rounded-full bg-emerald-500/12 border border-emerald-500/25 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
              → @{msg.agentTarget}
            </span>
          )}
          <div className="max-w-full overflow-hidden rounded-2xl rounded-tr-[5px] bg-gradient-to-br from-sky-500 via-blue-600 to-indigo-600 dark:from-sky-500/22 dark:via-indigo-500/22 dark:to-violet-500/20 px-3.5 py-2.5 text-white dark:text-[var(--studio-text)] border border-white/20 dark:border-sky-400/25 shadow-[0_8px_22px_-10px_rgba(14,165,233,0.45)] break-words [overflow-wrap:anywhere]">
            {msg.content && <MarkdownContent content={msg.content} isUser />}
            {msg.attachments && msg.attachments.length > 0 && (
              <div className="mt-2">
                <AttachmentChips files={msg.attachments} onDark />
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="animate-msg-in group flex items-start gap-2.5">
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-studio-border bg-[var(--glass-card-bg)] shadow-sm">
        <ChatbotAvatar className="h-5 w-5" />
      </div>

      <div className="min-w-0 flex-1 space-y-2.5 pt-0.5">
        {msg.content && (
          <div className="max-w-full overflow-hidden break-words [overflow-wrap:anywhere]">
            <MarkdownContent content={msg.content} isUser={false} />
          </div>
        )}

        {msg.attachments && msg.attachments.length > 0 && (
          <AttachmentChips files={msg.attachments} onDark={false} />
        )}

        <GeneratedImages images={msg.images} />
        {msg.webSearchResults && <WebSearchResultsCard data={msg.webSearchResults} />}
        {msg.autopilot && <AutopilotAnswerCard run={msg.autopilot} />}
        {msg.designIdeas && <IdeasCard ideas={msg.designIdeas} />}
        {msg.designReview && <ReviewCard review={msg.designReview} />}
        {msg.codeReview && <ReviewCard review={msg.codeReview} />}
        {msg.architectureSpec && <SpecCard spec={msg.architectureSpec} />}

        {msg.trace && msg.trace.length > 0 && (
          <CallTrace steps={msg.trace} />
        )}

        {msg.connectorNotice && (
          <ConnectorNoticeCard
            view={msg.connectorNotice}
            busy={isChatLoading}
            onContinue={() => onContinueConnect('chat', msg.id)}
          />
        )}

        {msg.decisionGroup && (
          <DecisionCardGroup decisionGroup={msg.decisionGroup} />
        )}

        <div className="flex flex-wrap items-center gap-2.5 pt-1 text-[12px] font-mono text-[var(--studio-text-muted)]">
          {msg.agentTarget && (
            <span className="rounded-md bg-emerald-500/12 border border-emerald-500/25 px-2 py-0.5 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300">
              @{msg.agentTarget}
            </span>
          )}
          {msg.content && <CopyButton text={msg.content} />}
          <span className="opacity-75">{msg.timestamp}</span>
        </div>
      </div>
    </div>
  );
});

export const SimplifiedChat: React.FC = () => {
  const chatMessages = useAgentStudioStore((s) => s.chatMessages);
  const isChatLoading = useAgentStudioStore((s) => s.isChatLoading);
  const isGeneratingAgent = useAgentStudioStore((s) => s.isGeneratingAgent);
  const pendingFiles = useAgentStudioStore((s) => s.pendingFiles);
  const chatTarget = useAgentStudioStore((s) => s.chatTarget);
  const conversations = useAgentStudioStore((s) => s.conversations);
  const activeConversationId = useAgentStudioStore((s) => s.activeConversationId);
  const agentDirectory = useAgentStudioStore((s) => s.agentDirectory);
  const {
    sendArchitectMessage,
    stopExecution,
    setCurrentAgentPhase,
    refreshDirectory,
    setChatTarget,
    refreshCreatedAgents,
    setSelectedAgent,
    setActiveTab,
    continueAfterConnect,
    startNewBuilderSession,
  } = useAgentStudioStore.getState();

  const [inputVal, setInputVal] = useState('');
  const [autopilot, setAutopilot] = useState(readAutopilot);
  const [historyOpen, setHistoryOpen] = useState(readHistoryOpen);
  const [isWide, setIsWide] = useState(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const isSimulating = useTelemetryStore((s) => s.isSimulating);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const attach = useAttachments();

  const toggleHistory = () => {
    setHistoryOpen((open) => {
      const next = !open;
      try { localStorage.setItem(HISTORY_OPEN_KEY, next ? 'open' : 'closed'); } catch {}
      return next;
    });
  };

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      setIsWide(entry.contentRect.width >= 580);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load agent directory once
  useEffect(() => {
    refreshDirectory();
  }, [refreshDirectory]);

  // Auto-resize textarea
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [inputVal]);

  // Scroll to bottom smoothly when messages settle, instant during rapid stream ticks
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: isChatLoading ? 'auto' : 'smooth',
      });
    }
  }, [chatMessages, isChatLoading, isGeneratingAgent]);

  const toggleAutopilot = () => {
    setAutopilot((on) => {
      try { localStorage.setItem(AUTOPILOT_KEY, on ? 'off' : 'on'); } catch {}
      return !on;
    });
  };

  const lastAssistant = [...chatMessages].reverse().find((m) => m.sender === 'assistant');
  const cardPending = !!lastAssistant?.decisionGroup && !lastAssistant.decisionGroup.isSubmitted;
  const isWelcome = chatMessages.length <= 1 && !isChatLoading;

  const send = (text: string, files = attach.files, opts?: { guided?: boolean }) => {
    const typed = text.trim() ? text : files.length ? ATTACHED_ONLY : '';
    if (!typed || isChatLoading) return;
    const asTyped = !!chatTarget || /^\s*@/.test(typed) || typed.includes('DECISIONS_JSON:') || cardPending;
    if (autopilot && !opts?.guided && !asTyped) sendArchitectMessage(`AUTOPILOT: ${typed}`, typed, files);
    else sendArchitectMessage(typed, undefined, files);
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if ((!inputVal.trim() && attach.files.length === 0) || isChatLoading) return;
    const msg = inputVal;
    const files = attach.files;
    setInputVal('');
    attach.clear();
    send(msg, files);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && (isChatLoading || isGeneratingAgent)) {
      e.preventDefault();
      stopExecution();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const openAgent = async (project: string, tab: 'sandbox' | 'inspector') => {
    await refreshCreatedAgents();
    const agent = useAgentStudioStore.getState().createdAgents.find((a) => a.name === project);
    if (agent) setSelectedAgent(agent);
    setActiveTab(tab);
  };

  const followUps = (m: ChatMessage | undefined): { label: string; icon: React.ElementType; run: () => void }[] => {
    if (cardPending) {
      return [{ label: 'Use AI recommendations', icon: Wand2, run: () => sendArchitectMessage('use defaults') }];
    }
    const agentId = m?.autopilot?.project ?? m?.agentTarget;
    if (agentId) {
      const project = agentId.split('/')[0];
      return [
        { label: `Ask @${agentId} a follow-up`, icon: MessageSquare, run: () => { setChatTarget(agentId); inputRef.current?.focus(); } },
        { label: 'Open in Sandbox', icon: Play, run: () => { void openAgent(project, 'sandbox'); } },
        { label: 'Improve this agent', icon: Wand2, run: () => { setInputVal(`Improve ${project}: `); inputRef.current?.focus(); } },
      ];
    }
    return [
      { label: 'Create Another Agent', icon: Plus, run: () => startNewBuilderSession() },
      { label: 'Analyze architecture', icon: Sparkles, run: () => send('Review the agent architecture and suggest improvements', []) },
    ];
  };

  const mentionQuery = inputVal.match(/^@([\w./-]*)$/)?.[1];
  const activeConversation = conversations.find((c) => c.id === activeConversationId);

  const handleLaunchpadClick = (id: (typeof LAUNCHPAD_CARDS)[number]['id']) => {
    if (id === 'social-team') {
      const target =
        agentDirectory.find((a) => a.id === 'social_media_content_ideation')?.id ?? 'social_media_content_ideation';
      setChatTarget(target);
      setInputVal('Analyze competitor Instagram & YouTube hooks for a SaaS launch and suggest 5 post ideas');
      inputRef.current?.focus();
      return;
    }
    if (id === 'build-goal') {
      setChatTarget(null);
      setInputVal('Build an invoice desk assistant with SQLite storage and VAT checks');
      inputRef.current?.focus();
      return;
    }
    if (id === 'live-tour') {
      window.dispatchEvent(new CustomEvent('tectonic:open-office'));
      if (isSimulating) cancelSimulation();
      else void startTourSimulation();
    }
  };

  return (
    <div
      ref={rootRef}
      className="relative flex h-full flex-col overflow-hidden bg-gradient-to-br from-[#eaf2ff] via-[#f4edff] to-[#dff3ff] dark:from-[#060913] dark:via-[#0b1121] dark:to-[#070b17] text-[var(--studio-text)] transition-colors"
    >
      {/* Ambient refractive glow layers + dot-matrix grid (twinkles like stars while processing) */}
      <div
        aria-hidden="true"
        className={`studio-dot-grid pointer-events-none absolute inset-0 z-0 ${
          isChatLoading || isGeneratingAgent ? 'is-processing' : ''
        }`}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-28 -left-24 z-0 h-80 w-80 rounded-full"
        style={{ background: 'radial-gradient(circle, rgba(56, 189, 248, 0.16) 0%, transparent 70%)' }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/3 -right-24 z-0 h-80 w-80 rounded-full"
        style={{ background: 'radial-gradient(circle, rgba(99, 102, 241, 0.16) 0%, transparent 70%)' }}
      />

      {/* Top Conversation Bar (aligned with right 3D HUD height/clearance) */}
      <div className="relative z-20 flex h-11 shrink-0 items-center justify-between gap-2 bg-[var(--studio-surface)]/70 backdrop-blur-md px-3 sm:px-4">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={toggleHistory}
            className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors shrink-0 ${
              historyOpen
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                : 'studio-pill text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]'
            }`}
            title={historyOpen ? 'Hide conversation history' : 'Show conversation history'}
          >
            {historyOpen ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}
            <History className="h-3 w-3 hidden sm:inline" />
            <span>History</span>
            {conversations.length > 0 && (
              <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-slate-900/10 dark:bg-white/15 px-1 font-mono text-[10.5px]">
                {conversations.length}
              </span>
            )}
          </button>

          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--studio-text-secondary)]" title={activeConversation?.title}>
            {activeConversation?.title ?? 'New Conversation'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => void startNewBuilderSession()}
          className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/15 hover:bg-sky-500/25 px-2.5 text-[11.5px] font-semibold text-sky-800 dark:text-sky-200 transition-colors"
          title="Start a new conversation (empties 3D view)"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>New Chat</span>
        </button>
      </div>

      {/* Main Split: Collapsible Conversation History + Chat Stream */}
      <div className="relative z-10 flex flex-1 min-h-0 overflow-hidden">
        {historyOpen && isWide && (
          <ConversationHistoryPanel onClose={toggleHistory} />
        )}

        {historyOpen && !isWide && (
          <div className="absolute inset-0 z-30 flex">
            <ConversationHistoryPanel isOverlay onClose={toggleHistory} />
            <div
              className="flex-1 bg-slate-950/35 backdrop-blur-xs"
              onClick={toggleHistory}
              aria-hidden="true"
            />
          </div>
        )}

        <div className="relative flex flex-1 flex-col min-w-0 overflow-hidden">
          {/* Main Conversation Stream */}
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              setShowScrollBottom(el.scrollHeight - el.scrollTop - el.clientHeight > 120);
            }}
            className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-3 sm:px-5 sm:py-4 no-scrollbar scroll-smooth"
          >
        <div className="mx-auto max-w-3xl space-y-4 pb-2">
          {isWelcome ? (
              <div className="animate-msg-in flex flex-col items-center pt-2 md:pt-5 text-center">
                {/* Gemini-style Compact Hero Header with 3D Robot */}
                <div className="relative mb-3">
                  <div
                    className="pointer-events-none absolute -inset-4 rounded-full opacity-75"
                    style={{ background: 'radial-gradient(circle, rgba(56, 189, 248, 0.35) 0%, rgba(99, 102, 241, 0.22) 45%, transparent 75%)' }}
                  />
                  <div className="relative mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--glass-card-bg)] border border-studio-border shadow-[0_10px_28px_-10px_rgba(99,102,241,0.45),inset_0_1px_0_var(--glass-highlight)]">
                    <ChatbotAvatar className="h-8 w-8" />
                  </div>
                </div>

                <h1 className="text-2xl md:text-[30px] font-semibold tracking-tight leading-[1.15] bg-gradient-to-r from-sky-500 via-indigo-500 to-fuchsia-500 dark:from-sky-300 dark:via-indigo-300 dark:to-fuchsia-300 bg-clip-text text-transparent mb-1">
                  Hello, Architect
                </h1>
                <p className="text-sm md:text-[15px] font-medium text-[var(--studio-text-secondary)] max-w-md mx-auto leading-relaxed mb-4">
                  What would you like to build or run today?
                </p>

                {/* 3-Card Bento Launchpad */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 w-full text-left">
                  {LAUNCHPAD_CARDS.map((card) => {
                    const activeTour = card.id === 'live-tour' && isSimulating;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => handleLaunchpadClick(card.id)}
                        className={`group relative flex cursor-pointer flex-col justify-between overflow-hidden p-3 rounded-2xl border shadow-[inset_0_1px_0_var(--glass-highlight),0_8px_22px_-12px_rgba(15,23,42,0.16)] transition-[transform,colors,border-color] duration-150 ease-out hover:-translate-y-0.5 active:scale-[0.985] text-left ${
                          activeTour
                            ? 'bg-violet-500/15 border-violet-500/50'
                            : 'bg-[var(--glass-card-bg)] hover:bg-[var(--glass-card-hover)] border-studio-border hover:border-sky-400/50'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-1.5 mb-2">
                            <div className={`p-1.5 rounded-lg bg-gradient-to-br border ${card.color} shrink-0`}>
                              <card.icon className="w-3.5 h-3.5" />
                            </div>
                            <span className="rounded-full bg-[var(--pill-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--studio-text-muted)] truncate">
                              {activeTour ? 'Playing…' : card.badge}
                            </span>
                          </div>
                          <h2 className="text-[13px] font-semibold text-[var(--studio-text)] group-hover:text-sky-600 dark:group-hover:text-sky-300 transition-colors leading-snug">
                            {card.title}
                          </h2>
                          <p className="text-[11.5px] text-[var(--studio-text-muted)] mt-1 leading-snug">
                            {card.desc}
                          </p>
                        </div>

                        <div className="mt-2.5 flex items-center justify-between gap-1.5 pt-1">
                          <span className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 truncate">
                            {activeTour ? 'Stop simulation' : card.cta}
                          </span>
                          <ArrowUpRight className="w-3.5 h-3.5 shrink-0 text-sky-500 dark:text-sky-400 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Secondary quick actions (single compact row) */}
                <div className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void openAgent('social_media_content_ideation', 'inspector')}
                    className="cursor-pointer rounded-full border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 transition-colors"
                  >
                    Inspect Social Ideation Code
                  </button>
                  {QUICK_ONE_LINERS.slice(0, 2).map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setChatTarget(null);
                        setInputVal(prompt);
                        inputRef.current?.focus();
                      }}
                      className="studio-pill max-w-[210px] cursor-pointer truncate rounded-full px-2.5 py-1 text-[11px] text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]"
                      title={prompt}
                    >
                      “{prompt}”
                    </button>
                  ))}
                </div>
              </div>
          ) : (
            chatMessages.map((msg, idx) => (
              <SimplifiedMessageRow
                key={msg.id || idx}
                msg={msg}
                isChatLoading={isChatLoading}
                onContinueConnect={continueAfterConnect}
              />
            ))
          )}

          {/* AI Generation and Streaming Phase */}
          {(isChatLoading || isGeneratingAgent) && (
            <div className="animate-msg-in flex items-start gap-3 sm:gap-3.5 pt-1">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-sky-400/40 bg-sky-500/15 shadow-[0_0_16px_rgba(45,212,255,0.25)] animate-pulse">
                <ChatbotAvatar className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1 space-y-2.5">
                <div className="flex items-center justify-between gap-3 pt-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-sky-600 dark:text-sky-300 tracking-wide">
                      Architect is thinking…
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={stopExecution}
                    className="flex cursor-pointer items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/35 hover:border-rose-500/60 transition-colors active:scale-95 shrink-0"
                    title="Stop execution and free chat (Esc)"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>Stop</span>
                  </button>
                </div>

                <div className="rounded-2xl border border-studio-border bg-[var(--glass-card-bg)] p-3.5 shadow-[inset_0_1px_0_var(--glass-highlight)]">
                  <StreamingAgentDisplay
                    isActive={isChatLoading || isGeneratingAgent}
                    onPhaseChange={setCurrentAgentPhase}
                  />
                  {isGeneratingAgent && pendingFiles.length > 0 && (
                    <div className="mt-3">
                      <StreamingCodePanel
                        isActive={true}
                        files={pendingFiles}
                        currentAgent="code_generator"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scroll-to-latest pill when scrolled up */}
      <AnimatePresence>
        {showScrollBottom && !isWelcome && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            onClick={() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })}
            className="studio-popover absolute bottom-36 right-5 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]"
            title="Scroll to latest message"
            aria-label="Scroll to latest message"
          >
            <ArrowDown className="h-4 w-4" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Docked Bottom Section: Follow-ups + Compact Gemini Halo Composer */}
      <div className="relative z-20 shrink-0 bg-gradient-to-t from-[var(--studio-bg)] via-[var(--studio-bg)]/85 to-transparent pb-2 pt-1 px-2.5 sm:px-5">
        <div className="mx-auto max-w-3xl">
          {/* Follow-up suggestions */}
          {!isWelcome && !isChatLoading && (
            <div className="mb-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              <span className="text-[10.5px] font-mono uppercase font-semibold text-[var(--studio-text-muted)] shrink-0">Next:</span>
              {followUps(lastAssistant).map((f, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={f.run}
                  className="studio-pill flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]"
                >
                  <f.icon className="h-3 w-3 text-sky-500 dark:text-sky-400" />
                  <span className="truncate">{f.label}</span>
                </button>
              ))}
            </div>
          )}

          {/* Mention Suggestions Popup */}
          {mentionQuery !== undefined && (
            <div className="mb-1.5">
              <MentionSuggestions
                query={mentionQuery}
                onSelect={(agent) => {
                  setChatTarget(agent.id);
                  setInputVal('');
                  inputRef.current?.focus();
                }}
              />
            </div>
          )}

          {/* Compact Gemini-Style Halo Input Bar (no internal barrier lines) */}
          <form
            onSubmit={handleSubmit}
            onDrop={attach.onDrop}
            onDragOver={(e) => e.preventDefault()}
            className="group relative rounded-2xl border border-studio-border bg-[var(--glass-card-bg)] hover:border-[var(--studio-border-strong)] focus-within:border-sky-400/65 focus-within:shadow-[0_0_0_1px_rgba(45,212,255,0.28),0_12px_32px_-12px_rgba(45,212,255,0.2)] shadow-[inset_0_1px_0_var(--glass-highlight),0_10px_28px_-10px_rgba(0,0,0,0.4)] backdrop-blur-md transition-[border-color,box-shadow] duration-150"
          >
            {/* Single-row Toolbar Inside Bar (no divider line below) */}
            <div className="flex flex-nowrap items-center justify-between gap-1.5 px-2.5 sm:px-3 pt-1.5 pb-0.5 text-[11.5px]">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                <AgentTargetPicker />
                <SearchProviderPicker />
              </div>

              <button
                type="button"
                onClick={toggleAutopilot}
                className={`flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider backdrop-blur-md transition-all ${
                  autopilot
                    ? 'border border-sky-500/40 bg-sky-500/15 dark:bg-sky-500/20 text-sky-800 dark:text-sky-200 shadow-[0_0_10px_-4px_rgba(14,165,233,0.6)]'
                    : 'studio-pill text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]'
                }`}
                title="Autopilot automatically routes or constructs the needed agent"
              >
                <Zap className={`h-2.5 w-2.5 ${autopilot ? 'fill-sky-500 text-sky-500 dark:fill-sky-400 dark:text-sky-400' : ''}`} />
                <span className="hidden sm:inline">Autopilot</span>
                <span>{autopilot ? 'On' : 'Off'}</span>
              </button>
            </div>

            {/* Attached file chips & errors */}
            {(attach.files.length > 0 || attach.error) && (
              <div className="px-3 pt-1.5 space-y-1">
                <AttachmentChips files={attach.files} onRemove={attach.remove} />
                {attach.error && (
                  <div className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    {attach.error}
                  </div>
                )}
              </div>
            )}

            {/* Input Row */}
            <div className="flex items-end gap-1.5 px-2 pb-1.5 pt-0.5">
              <AttachButton
                onFiles={attach.add}
                disabled={isChatLoading}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-600 hover:text-slate-950 hover:bg-slate-900/10 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10 transition-colors"
                title="Attach images or documents (PDF, Word, Excel, PowerPoint, text, code, etc.)"
              >
                <Paperclip className="h-4 w-4" />
              </AttachButton>

              <textarea
                ref={inputRef}
                rows={1}
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={attach.onPaste}
                placeholder={
                  chatTarget
                    ? `Message @${chatTarget}...`
                    : autopilot
                    ? 'Ask anything or describe an agent to build...'
                    : 'Message the Architect...'
                }
                className="flex-1 resize-none overflow-y-auto no-scrollbar bg-transparent py-1 text-[13.5px] text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none max-h-[120px] leading-snug"
              />

              {isChatLoading || isGeneratingAgent ? (
                <button
                  type="button"
                  onClick={stopExecution}
                  className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-rose-500 hover:bg-rose-600 active:scale-95 text-white shadow-md shadow-rose-500/35 transition-all group"
                  title="Stop execution and free chat (Esc)"
                >
                  <Square className="h-3.5 w-3.5 fill-current group-hover:scale-90 transition-transform" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!inputVal.trim() && attach.files.length === 0}
                  className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-gradient-to-br from-sky-400 to-blue-600 hover:from-sky-300 hover:to-blue-500 text-white shadow-[0_4px_12px_-3px_rgba(14,165,233,0.55),inset_0_1px_0_rgba(255,255,255,0.4)] active:scale-95 transition-all disabled:cursor-not-allowed disabled:opacity-30 disabled:shadow-none"
                  title="Send message (Enter)"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
        </div>
      </div>
    </div>
  );
};
