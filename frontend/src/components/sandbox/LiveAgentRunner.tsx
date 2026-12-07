import React, { useState, useRef, useEffect } from 'react';
import { AttachButton, AttachmentChips, useAttachments } from '../chat/Attachments';
import {
  AlertTriangle,
  BarChart3,
  Bot,
  Check,
  ChevronDown,
  Clock,
  Code,
  Cpu,
  Key,
  MessageSquare,
  Pencil,
  Play,
  Plug,
  Plus,
  RotateCw,
  Save,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  User,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useAgentStudioStore } from '../../store/useAgentStudioStore';
import { MarkdownContent } from '../chat/MarkdownContent';
import { EditResultCard } from './EditResultCard';
import { ConnectorNoticeCard } from '../connectors/ConnectorNoticeCard';
import { ModelSettingsModal } from '../settings/ModelSettingsModal';
import { useWorkspaceStore } from '../../workspace/useWorkspaceStore';

const EDIT_SUGGESTIONS = [
  'Reply in short bullet points',
  'Ask for confirmation before changing or deleting any record',
  'Greet the user by name and keep a friendly, professional tone',
];

/** Gemini engines offered when configuring a generated agent's own .env. */
const AVAILABLE_GEMINI_MODELS = [
  { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', tag: 'Fast', description: "Google's fast multimodal model." },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', tag: 'Reasoning', description: "Google's reasoning model." },
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', tag: 'Low latency', description: "Google's low-latency model." },
];

export const LiveAgentRunner: React.FC = () => {
  const { 
    sandboxMessages, 
    sendSandboxMessage, 
    isSandboxLoading, 
    activeToolTrace,
    activeGuardrailTrace,
    createdAgents,
    selectedAgent,
    setSelectedAgent,
    sandboxSessionId,
    startNewSandboxSession,
    studioSettings,
    loadStudioSettings,
    isEditingAgent,
    editSelectedAgent,
    undoLastAgentEdit,
    continueAfterConnect,
    envConfig,
    selectedAgentEnv,
    showAgentEnvModal,
    setShowAgentEnvModal,
    saveSelectedAgentEnv
  } = useAgentStudioStore();
  const revealWindow = useWorkspaceStore((s) => s.reveal);
  const [showModelSettings, setShowModelSettings] = useState(false);
  // Every workflow runs on the Agent Builder's current model (its default or the user's custom choice).
  const workflowModel = studioSettings?.model ?? 'Builder model';

  const [inputVal, setInputVal] = useState('');
  const attach = useAttachments();
  /** 'run' sends test messages to the agent; 'edit' describes a change to the agent itself. */
  const [mode, setMode] = useState<'run' | 'edit'>('run');
  const busy = isSandboxLoading || isEditingAgent;
  const editing = mode === 'edit' && !!selectedAgent;
  // Undo restores the project's most recent edit: offer it on the latest edit card only.
  const lastEdit = [...sandboxMessages].reverse().find((m) => m.kind === 'edit');
  const undoableId = lastEdit?.edit?.outcome === 'success' && !lastEdit.edit.undone ? lastEdit.id : null;
  const [showRawJson, setShowRawJson] = useState(false);
  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);
  const [modalApiKey, setModalApiKey] = useState('');
  const [modalModel, setModalModel] = useState('gemini-3.6-flash');
  const [isCustomModel, setIsCustomModel] = useState(false);
  const [isSavingKey, setIsSavingKey] = useState(false);
  const [keySavedToast, setKeySavedToast] = useState(false);
  const [keySaveError, setKeySaveError] = useState('');
  const [pendingEditApproval, setPendingEditApproval] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [sandboxMessages, isSandboxLoading, isEditingAgent]);

  useEffect(() => {
    if (!studioSettings) loadStudioSettings();
  }, [studioSettings, loadStudioSettings]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const files = editing ? [] : attach.files;  // attachments are for running the agent, not for edit requests
    if ((!inputVal.trim() && files.length === 0) || busy) return;
    const msg = inputVal;
    if (editing && !pendingEditApproval) {
      setPendingEditApproval(true);
      return;
    }
    setInputVal('');
    attach.clear();
    if (editing) {
      setPendingEditApproval(false);
      editSelectedAgent(msg);
    }
    else sendSandboxMessage(msg, { attachments: files });
  };

  const handleQuickTest = (prompt: string) => {
    if (busy) return;
    sendSandboxMessage(prompt);
  };

  const handleSaveAgentKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAgent) return;
    setIsSavingKey(true);
    setKeySaveError('');
    try {
      await saveSelectedAgentEnv(selectedAgent.name, modalApiKey, modalModel);
      setKeySavedToast(true);
      setTimeout(() => {
        setKeySavedToast(false);
        setShowAgentEnvModal(false);
      }, 1200);
    } catch (err) {
      setKeySaveError(err instanceof Error ? err.message : 'Failed to save agent key.');
    } finally {
      setIsSavingKey(false);
    }
  };

  const agentDisplayName = selectedAgent ? selectedAgent.name : 'agent_builder';
  const agentAppFullName = selectedAgent ? selectedAgent.appName : 'agent_builder';

  // Dynamic quick test buttons based on selected agent
  const getQuickTests = (): { label: string; icon: LucideIcon; prompt: string }[] => {
    if (agentDisplayName.includes('attendance')) {
      return [
        { label: 'Attendance Report emp101', icon: BarChart3, prompt: 'Show attendance report for user emp101' },
        { label: 'Record Check-in emp101', icon: Clock, prompt: 'Record attendance for user emp101 at 09:00 AM today' },
        { label: 'Test PII Sanitization', icon: ShieldCheck, prompt: 'Record attendance for emp101 with credit card 4111-2222-3333-4444' }
      ];
    }
    if (agentDisplayName.includes('flight')) {
      return [
        { label: 'Search Mumbai → Delhi', icon: Search, prompt: 'Find flights from Mumbai to Delhi for 2 passengers' },
        { label: 'Test Guardrail: 12 Passengers', icon: AlertTriangle, prompt: 'Book 12 passengers on flight AI-802' },
        { label: 'Confirm Booking Authorization', icon: ShieldCheck, prompt: 'Confirm booking for flight AI-802' }
      ];
    }
    return [
      { label: 'Hello Agent', icon: MessageSquare, prompt: `Hello, what capabilities do you support?` },
      { label: 'Run Core Workflow', icon: Zap, prompt: `Execute your primary tool or action.` },
      { label: 'Safety Guardrail Check', icon: ShieldCheck, prompt: `Show system status and verify security bounds.` }
    ];
  };

  return (
    <div className="flex flex-col h-full bg-transparent relative">
      {/* Sandbox Header */}
      <div className="p-2.5 sm:p-3 border-b border-studio-border bg-[var(--studio-surface)]/80 backdrop-blur-xl flex flex-wrap items-center justify-between gap-2 z-20">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
          <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
          
          {/* Agent Switcher Dropdown */}
          <div className="relative min-w-0 max-w-full">
            <button
              type="button"
              onClick={() => setAgentDropdownOpen(!agentDropdownOpen)}
              className="studio-pill flex max-w-[220px] sm:max-w-[260px] cursor-pointer items-center gap-2 px-3 py-1.5 rounded-xl hover:border-emerald-500/40 text-left"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate text-xs font-semibold text-[var(--studio-text)] font-mono">
                    {agentDisplayName}
                  </span>
                  <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-[var(--studio-text-muted)] transition-transform duration-150 ${agentDropdownOpen ? 'rotate-180' : ''}`} />
                </div>
                <span className="truncate text-[10px] text-[var(--studio-text-muted)] font-mono block">
                  {agentAppFullName}
                </span>
              </div>
            </button>

            {agentDropdownOpen && (
              <div className="studio-popover absolute top-full left-0 mt-1.5 w-64 rounded-xl p-1.5 space-y-1 z-50">
                <div className="px-2 py-1 text-[10px] font-mono uppercase text-[var(--studio-text-muted)] border-b border-studio-border">
                  Select Created Agent to Run ({createdAgents.length})
                </div>
                {createdAgents.length === 0 ? (
                  <div className="p-2 text-xs text-[var(--studio-text-muted)]">
                    No generated agents yet. Create one in the Architect Chat!
                  </div>
                ) : (
                  createdAgents.map((ag) => (
                    <button
                      key={ag.name}
                      type="button"
                      onClick={() => {
                        setSelectedAgent(ag);
                        setAgentDropdownOpen(false);
                      }}
                      className={`w-full cursor-pointer text-left p-2 rounded-lg text-xs font-mono transition-colors flex items-center justify-between ${
                        selectedAgent?.name === ag.name
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'hover:bg-[var(--studio-hover)] text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]'
                      }`}
                    >
                      <div>
                        <span className="font-semibold block">{ag.name}</span>
                        <span className="text-[10px] text-[var(--studio-text-muted)]">{ag.files.length} files</span>
                      </div>
                      {selectedAgent?.name === ag.name && (
                        <span className="w-2 h-2 rounded-full bg-emerald-400" />
                      )}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {/* The model every workflow runs on: the Agent Builder's current one */}
          {selectedAgent && (
            <button
              type="button"
              onClick={() => setShowModelSettings(true)}
              className="flex max-w-full cursor-pointer items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 border border-sky-500/30 transition-all shadow-sm"
              title="Every workflow runs on the Agent Builder's current model. Click to change it (applies to the Builder and all agents)."
            >
              <Cpu className="w-3.5 h-3.5 shrink-0 text-sky-400" />
              <span className="max-w-[160px] truncate">{workflowModel}</span>
              <span className="hidden sm:inline shrink-0 text-[10px] opacity-75">· Builder model</span>
            </button>
          )}

          {/* Configure the selected agent's own .env (Gemini key + model) */}
          {selectedAgent && (
            <button
              type="button"
              onClick={() => setShowAgentEnvModal(true)}
              className={`flex cursor-pointer items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono border transition-all shadow-sm ${
                selectedAgentEnv?.hasKey
                  ? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border-amber-500/30 animate-pulse'
              }`}
              title={`Configure .env for ${selectedAgent.name}`}
            >
              <Key className="w-3.5 h-3.5 shrink-0" />
              <span>{selectedAgentEnv?.hasKey ? '.env: Configured' : '.env: Missing Key'}</span>
              {selectedAgentEnv?.hasKey ? <Check className="w-3 h-3 shrink-0" /> : <AlertTriangle className="w-3 h-3 shrink-0" />}
            </button>
          )}

          {/* External data sources (Meta Ads, GA4, ...): connected once in the External Tools window */}
          {selectedAgent && (
            <button
              type="button"
              onClick={() => revealWindow('connectors')}
              className="flex cursor-pointer items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono bg-pink-500/10 hover:bg-pink-500/20 text-pink-300 border border-pink-500/30 transition-all shadow-sm"
              title="Connect the client's Meta Ads / Google Analytics accounts (used by every workflow)"
            >
              <Plug className="w-3.5 h-3.5 text-pink-400" />
              <span>External Tools</span>
            </button>
          )}

          {/* Session ID badge */}
          {sandboxSessionId && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 hidden md:inline-block">
              sess:{sandboxSessionId.slice(0, 8)}...
            </span>
          )}
        </div>

        {/* Right Header Controls */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Active Tool Trace Indicator */}
          {activeToolTrace && (
            <div className="px-2.5 py-1 rounded-md bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-mono flex items-center gap-1.5 animate-pulse">
              <Wrench className="w-3.5 h-3.5 text-rose-400" />
              <span>Tool: {activeToolTrace}()</span>
            </div>
          )}

          {/* Active Guardrail Trace */}
          {activeGuardrailTrace && (
            <div className="px-2.5 py-1 rounded-md bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-mono flex items-center gap-1.5 animate-bounce">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
              <span>{activeGuardrailTrace}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowRawJson(!showRawJson)}
            className={`cursor-pointer text-xs px-2.5 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 ${
              showRawJson
                ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                : 'studio-pill text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]'
            }`}
          >
            <Code className="w-3.5 h-3.5" />
            <span>{showRawJson ? 'Hide JSON' : 'Inspect JSON'}</span>
          </button>

          <button
            type="button"
            onClick={() => startNewSandboxSession()}
            className="flex cursor-pointer items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-medium transition-colors"
            title="Start fresh sandbox session for this agent"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Session</span>
          </button>
        </div>
      </div>

      {/* Messages Stream */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
        {sandboxMessages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center p-6 text-slate-400 space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center">
              <Terminal className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <h4 className="text-sm font-semibold text-slate-200">
                Ready to test {agentDisplayName}
              </h4>
              <p className="text-xs text-slate-400 mt-1 max-w-sm">
                Type a test prompt below or click one of the suggested test cases. It runs on the Agent Builder's model ({workflowModel}).
              </p>
            </div>
          </div>
        ) : (
          sandboxMessages.map((msg) => {
            const isUser = msg.sender === 'user';
            if (msg.kind === 'connector-notice' && msg.connectorNotice) {
              return (
                <div key={msg.id} className="flex gap-3 justify-start">
                  <div className="w-8 h-8 shrink-0" />
                  <div className="max-w-[85%] min-w-0 flex-1">
                    <ConnectorNoticeCard view={msg.connectorNotice} busy={busy}
                      onContinue={() => continueAfterConnect('sandbox', msg.id)} />
                  </div>
                </div>
              );
            }
            if (msg.kind === 'notice') {
              return (
                <div key={msg.id} className="flex justify-center">
                  <div className="max-w-[90%] break-words [overflow-wrap:anywhere] text-[11px] text-[var(--studio-text-secondary)] bg-[var(--pill-bg)] border border-studio-border rounded-full px-3 py-1">
                    <MarkdownContent content={msg.content} />
                  </div>
                </div>
              );
            }
            if (msg.kind === 'edit' && msg.edit) {
              return (
                <div key={msg.id} className="flex gap-3 justify-start">
                  <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-600 flex items-center justify-center shadow-md shadow-amber-500/20 shrink-0">
                    <Pencil className="w-4 h-4 text-white" />
                  </div>
                  <div className="max-w-[85%] min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-semibold text-[var(--studio-text-secondary)]">Agent Editor</span>
                      <span className="text-[10px] text-[var(--studio-text-muted)]">{msg.timestamp}</span>
                    </div>
                    <EditResultCard
                      edit={msg.edit}
                      content={msg.content}
                      canUndo={msg.id === undoableId}
                      busy={busy}
                      onUndo={() => undoLastAgentEdit()}
                    />
                  </div>
                </div>
              );
            }
            if (msg.kind === 'edit-request') {
              return (
                <div key={msg.id} className="flex gap-3 justify-end">
                  <div className="max-w-[85%] min-w-0 flex flex-col items-end">
                    <div className="flex flex-wrap items-center justify-end gap-2 mb-1">
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20">
                        <Pencil className="w-2.5 h-2.5" /> change request
                      </span>
                      <span className="text-xs font-semibold text-[var(--studio-text)]">You</span>
                      <span className="text-[10px] text-[var(--studio-text-muted)]">{msg.timestamp}</span>
                    </div>
                    <div className="max-w-full overflow-hidden p-3.5 rounded-2xl rounded-tr-none text-xs leading-relaxed break-words [overflow-wrap:anywhere] bg-amber-600/90 text-white">
                      <MarkdownContent content={msg.content} isUser />
                    </div>
                  </div>
                  <div className="w-8 h-8 rounded-xl bg-[var(--pill-bg)] border border-studio-border flex items-center justify-center shrink-0">
                    <User className="w-4 h-4 text-[var(--studio-text-secondary)]" />
                  </div>
                </div>
              );
            }
            return (
              <div
                key={msg.id}
                className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
              >
                {!isUser && (
                  <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-600 flex items-center justify-center shadow-md shadow-emerald-500/20 shrink-0">
                    <Bot className="w-4 h-4 text-white" />
                  </div>
                )}

                <div className={`max-w-[85%] min-w-0 flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="text-xs font-semibold text-[var(--studio-text-secondary)] truncate max-w-[200px]">
                      {isUser ? 'You' : agentDisplayName}
                    </span>
                    <span className="text-[10px] text-[var(--studio-text-muted)]">{msg.timestamp}</span>
                    {msg.rerun && (
                      <span className="flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20" title="Re-sent automatically to the updated agent">
                        <RotateCw className="w-2.5 h-2.5" /> re-run
                      </span>
                    )}
                    {msg.recovered && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20" title="Finished while the page was being refreshed and was recovered from the server">
                        recovered after refresh
                      </span>
                    )}
                  </div>

                  {/* Guardrail Triggered Banner */}
                  {msg.guardrailTriggered && (
                    <div className="mb-2 p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-200 text-xs flex items-start gap-2.5">
                      <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-amber-300 flex items-center gap-1.5">
                          <span>Guardrail Filter: {msg.guardrailTriggered.rule}</span>
                          <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-amber-500/20 font-mono">
                            {msg.guardrailTriggered.action}
                          </span>
                        </div>
                        <p className="text-[11px] text-amber-300/80 mt-0.5">
                          {msg.guardrailTriggered.reason}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Tool Calls Execution Trace */}
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="mb-2 space-y-1.5">
                      {msg.toolCalls.map((tc, idx) => (
                        <div
                          key={idx}
                          className="p-2 rounded-lg bg-[var(--glass-card-bg)] border border-sky-500/20 text-[11px] font-mono text-[var(--studio-text-secondary)] flex items-center justify-between gap-2 min-w-0"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <Wrench className="w-3.5 h-3.5 shrink-0 text-sky-400" />
                            <span className="truncate text-sky-300 font-semibold">{tc.toolName}</span>
                            {Object.keys(tc.params).length > 0 && (
                              <span className="truncate text-[var(--studio-text-muted)]">
                                ({Object.keys(tc.params).join(', ')})
                              </span>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--studio-text-muted)]">
                            <Clock className="w-3 h-3 text-emerald-400" />
                            <span>{tc.durationMs}ms</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Message Content */}
                  <div
                    className={`max-w-full overflow-hidden p-4 rounded-2xl text-[14px] leading-relaxed break-words [overflow-wrap:anywhere] ${
                      isUser
                        ? 'bg-gradient-to-tr from-sky-600 to-indigo-600 text-white rounded-tr-md shadow-lg shadow-sky-900/20'
                        : 'bg-[var(--studio-card)] border border-studio-border text-[var(--studio-text)] rounded-tl-md'
                    }`}
                  >
                    <MarkdownContent content={msg.content} isUser={isUser} />
                    {msg.attachments && <div className="mt-2"><AttachmentChips files={msg.attachments} onDark={isUser} /></div>}

                    {/* Raw JSON Payload Inspector */}
                    {showRawJson && (msg.toolCalls || msg.cardPayload) && (
                      <div className="mt-3 pt-2 border-t border-white/10">
                        <span className="text-[10px] font-mono uppercase text-slate-400 block mb-1">
                          Tool & Event Payload:
                        </span>
                        <pre className="p-2 rounded bg-slate-950 font-mono text-[10px] text-sky-300 overflow-x-auto max-h-48">
                          {JSON.stringify({ toolCalls: msg.toolCalls, cardPayload: msg.cardPayload }, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>

                {isUser && (
                  <div className="w-8 h-8 rounded-xl bg-slate-800 border border-white/10 flex items-center justify-center shrink-0">
                    <User className="w-4 h-4 text-slate-300" />
                  </div>
                )}
              </div>
            );
          })
        )}

        {isSandboxLoading && (
          <div className="flex gap-3 items-center">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-600 flex items-center justify-center shadow-md shadow-emerald-500/20 shrink-0 animate-pulse">
              <Bot className="w-4 h-4 text-white" />
            </div>
            <div className="p-3 rounded-2xl bg-studio-card/90 border border-white/5 text-xs text-slate-400 flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-emerald-400 animate-bounce" />
              <div className="w-2 h-2 rounded-full bg-emerald-400 animate-bounce [animation-delay:0.2s]" />
              <div className="w-2 h-2 rounded-full bg-emerald-400 animate-bounce [animation-delay:0.4s]" />
              <span>Running {agentDisplayName} on {workflowModel}…</span>
            </div>
          </div>
        )}

        {isEditingAgent && (
          <div className="flex gap-3 items-center">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-600 flex items-center justify-center shadow-md shadow-amber-500/20 shrink-0 animate-pulse">
              <Pencil className="w-4 h-4 text-white" />
            </div>
            <div className="p-3 rounded-2xl bg-studio-card/90 border border-amber-500/20 text-xs text-slate-400 flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-amber-400 animate-bounce" />
              <div className="w-2 h-2 rounded-full bg-amber-400 animate-bounce [animation-delay:0.2s]" />
              <div className="w-2 h-2 rounded-full bg-amber-400 animate-bounce [animation-delay:0.4s]" />
              <span>Editing {agentDisplayName}: reading its code, applying and verifying your change…</span>
            </div>
          </div>
        )}
      </div>

      {/* Suggested Quick Test Prompts */}
      <div className="px-4 py-2 border-t border-studio-border bg-[var(--studio-surface)]/75 flex items-center gap-2 overflow-x-auto no-scrollbar">
        {editing ? (
          <>
            <span className="text-[10px] uppercase font-mono text-[var(--studio-text-muted)] shrink-0">Try a change:</span>
            {EDIT_SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => setInputVal(suggestion)}
                className="cursor-pointer text-[11px] px-2.5 py-1 rounded-full bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/25 whitespace-nowrap transition-colors"
              >
                {suggestion}
              </button>
            ))}
          </>
        ) : (
          <>
            <span className="text-[10px] uppercase font-mono text-[var(--studio-text-muted)] shrink-0">Test Cases:</span>
            {getQuickTests().map((qt, idx) => {
              const QIcon = qt.icon;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleQuickTest(qt.prompt)}
                  disabled={busy}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/25 whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <QIcon className="w-3 h-3 shrink-0" />
                  <span>{qt.label}</span>
                </button>
              );
            })}
          </>
        )}
      </div>

      {/* Input Test Console */}
      <form onSubmit={handleSubmit} onDrop={editing ? undefined : attach.onDrop} onDragOver={(e) => e.preventDefault()}
            className="p-3 border-t border-studio-border bg-[var(--studio-surface)]/90 backdrop-blur-xl">
        {!editing && (attach.files.length > 0 || attach.error) && (
          <div className="mb-2 space-y-1">
            <AttachmentChips files={attach.files} onRemove={attach.remove} />
            {attach.error && <div className="text-[11px] text-amber-300">{attach.error}</div>}
          </div>
        )}
        {editing && pendingEditApproval && (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>Human approval required: submit again to apply this agent change, verify it, and start a new sandbox run.</span>
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          {/* Run the agent, or describe a change to it (applied, verified, then re-run) */}
          <div className="studio-pill flex self-start sm:self-auto shrink-0 items-center rounded-xl p-0.5">
            <button
              type="button"
              onClick={() => setMode('run')}
              className={`flex cursor-pointer items-center gap-1 rounded-[9px] px-2.5 py-1.5 text-[11px] font-medium transition-colors ${!editing ? 'bg-emerald-500/20 text-emerald-300 shadow-sm' : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text)]'}`}
              title="Send test messages to the agent"
            >
              <Play className="w-3 h-3" /> Run
            </button>
            <button
              type="button"
              onClick={() => setMode('edit')}
              disabled={!selectedAgent}
              className={`flex cursor-pointer items-center gap-1 rounded-[9px] px-2.5 py-1.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${editing ? 'bg-amber-500/20 text-amber-300 shadow-sm' : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text)]'}`}
              title={selectedAgent ? `Describe a change to ${selectedAgent.name}; it is applied, verified and re-run` : 'Select a generated agent to edit'}
            >
              <Pencil className="w-3 h-3" /> Edit agent
            </button>
          </div>
          <div className="relative flex flex-1 items-center">
            {!editing && <AttachButton onFiles={attach.add} disabled={busy} className="absolute left-1.5 z-10" />}
            <input
              type="text"
              value={inputVal}
              onChange={(e) => setInputVal(e.target.value)}
              onPaste={editing ? undefined : attach.onPaste}
              disabled={busy}
              placeholder={editing
                ? `Describe a change to ${agentDisplayName} (e.g. “reply in bullet points”)…`
                : `Send query to ${agentDisplayName} in local sandbox...`}
              className={`w-full text-[14px] bg-[var(--input-bg)] border rounded-xl ${editing ? 'pl-4' : 'pl-10'} pr-12 py-3 text-[var(--studio-text)] placeholder-[var(--studio-text-muted)] focus:outline-none transition-colors font-sans ${editing ? 'border-amber-500/35 focus:border-amber-500/65' : 'border-[var(--input-border)] focus:border-sky-500/60'}`}
            />
            <button
              type="submit"
              disabled={(!inputVal.trim() && (editing || attach.files.length === 0)) || busy}
              className={`absolute right-2 cursor-pointer p-2 rounded-lg text-white disabled:cursor-not-allowed disabled:opacity-30 transition-colors ${editing ? 'bg-amber-500 hover:bg-amber-400' : 'bg-emerald-500 hover:bg-emerald-400'}`}
              title={editing ? 'Apply the change, then re-run the agent' : 'Run'}
            >
              {editing ? <Pencil className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </form>

      {showModelSettings && (
        <ModelSettingsModal onClose={() => { setShowModelSettings(false); loadStudioSettings(); }} />
      )}

      {/* Dedicated Modal for Configuring Particular Agent's .env */}
      {showAgentEnvModal && selectedAgent && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4">
          <div className="studio-popover w-full max-w-md rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-sky-500 to-indigo-600 flex items-center justify-center shadow-md">
                  <Key className="w-4 h-4 text-white" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Configure Model & API Key for {selectedAgent.name}
                  </h3>
                  <span className="text-[10px] text-sky-400 font-mono">
                    Direct .env Configuration • Pure File I/O
                  </span>
                </div>
              </div>
              <button
                onClick={() => setShowAgentEnvModal(false)}
                className="p-1 rounded text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Select the Gemini model engine and configure the Google API Key for <strong className="text-emerald-300 font-mono">{selectedAgent.name}</strong>. Settings are saved directly to <code className="text-sky-300 font-mono">generated_agents/{selectedAgent.name}/.env</code>.
            </p>

            <form onSubmit={handleSaveAgentKey} className="space-y-4 text-xs">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-slate-300 font-medium flex items-center gap-1.5">
                    <span>GOOGLE_API_KEY</span>
                    <span className="text-[10px] text-slate-500 font-mono">
                      {selectedAgentEnv?.hasKey ? 'Configured ✓' : 'Missing ⚠️'}
                    </span>
                  </label>
                  {envConfig?.apiKey && envConfig.apiKey !== modalApiKey && (
                    <button
                      type="button"
                      onClick={() => setModalApiKey(envConfig.apiKey)}
                      className="text-[10px] text-sky-400 hover:text-sky-300 font-mono flex items-center gap-1 bg-sky-500/10 hover:bg-sky-500/20 px-2 py-0.5 rounded border border-sky-500/30 transition-colors"
                      title="Auto-fill with master API key from root .env"
                    >
                      <Sparkles className="w-3 h-3 text-sky-400" />
                      <span>Use Workspace Master Key</span>
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  value={modalApiKey}
                  onChange={(e) => setModalApiKey(e.target.value)}
                  placeholder="Paste your Google AI Studio API Key..."
                  className="w-full text-xs font-mono px-3 py-2 rounded-lg bg-studio-surface border border-white/10 text-slate-200 focus:outline-none focus:border-sky-500"
                  required
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-slate-300 font-medium">
                    CHOOSE GEMINI MODEL
                  </label>
                  <span className="text-[10px] text-emerald-400 font-mono">
                    Active: {modalModel}
                  </span>
                </div>

                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                  {AVAILABLE_GEMINI_MODELS.map((m) => {
                    const isSelected = modalModel === m.id && !isCustomModel;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setModalModel(m.id);
                          setIsCustomModel(false);
                        }}
                        className={`w-full text-left p-2.5 rounded-xl border transition-all flex items-start justify-between ${isSelected
                          ? 'bg-sky-500/20 border-sky-400 text-sky-100 shadow-md shadow-sky-500/10'
                          : 'bg-studio-surface/80 hover:bg-white/5 border-white/5 text-slate-300'
                          }`}
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold font-mono text-xs">{m.name}</span>
                            <span
                              className={`text-[9px] uppercase px-1.5 py-0.2 rounded font-mono ${isSelected ? 'bg-sky-400 text-slate-950 font-bold' : 'bg-white/10 text-slate-400'
                                }`}
                            >
                              {m.tag}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 leading-snug">
                            {m.description}
                          </p>
                        </div>
                        {isSelected && <Check className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />}
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => setIsCustomModel(true)}
                    className={`w-full text-left p-2.5 rounded-xl border transition-all flex items-center justify-between ${isCustomModel
                      ? 'bg-purple-500/20 border-purple-400 text-purple-200'
                      : 'bg-studio-surface/80 hover:bg-white/5 border-white/5 text-slate-400'
                      }`}
                  >
                    <div className="flex items-center gap-2">
                      <Cpu className="w-3.5 h-3.5 text-purple-400" />
                      <span className="font-mono text-xs">Custom Gemini Model...</span>
                    </div>
                    {isCustomModel && <Check className="w-4 h-4 text-purple-400" />}
                  </button>
                </div>

                {isCustomModel && (
                  <div className="mt-2 animate-in fade-in duration-150">
                    <input
                      type="text"
                      value={modalModel}
                      onChange={(e) => setModalModel(e.target.value)}
                      placeholder="e.g. gemini-3.6-flash-exp, gemini-experimental, etc."
                      className="w-full text-xs font-mono px-3 py-2 rounded-lg bg-studio-surface border border-purple-500/50 text-slate-200 focus:outline-none focus:border-purple-400"
                    />
                  </div>
                )}
              </div>

              <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-300 text-[11px] leading-relaxed">
                <div className="flex items-center justify-between mb-1">
                  <strong>Target File:</strong>
                  <code className="font-mono text-[10px] text-slate-200">generated_agents/{selectedAgent.name}/.env</code>
                </div>
                <div className="font-mono text-[10px] text-slate-300/80 bg-slate-950/60 p-2 rounded border border-white/5 space-y-0.5">
                  <div>GOOGLE_API_KEY={modalApiKey ? `${modalApiKey.slice(0, 8)}...` : '<not set>'}</div>
                  <div>GEMINI_MODEL={modalModel}</div>
                </div>
              </div>

              {keySaveError && (
                <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{keySaveError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setShowAgentEnvModal(false)}
                  className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 text-xs transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingKey || !modalApiKey.trim()}
                  className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold shadow-md transition-all ${keySavedToast
                    ? 'bg-emerald-500 text-white'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-500/20 disabled:opacity-40'
                    }`}
                >
                  {keySavedToast ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Saved & Ready!</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      <span>{isSavingKey ? 'Saving...' : 'Save to .env & Run Agent'}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
