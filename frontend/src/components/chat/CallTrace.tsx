import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Bot, ChevronDown, ChevronRight, Sparkles, Wrench } from 'lucide-react';
import type { TraceStep } from '../../types/agent';

/** Builder pipeline tools that are really specialist agents (AgentTool): show them as agents. */
const AGENT_TOOLS = new Set(['intent_detection', 'requirement_understanding', 'agent_card_manager', 'code_generator', 'ask_agent']);

const statusTone = (status?: string) =>
  !status ? 'text-[var(--studio-text-muted)]' : status === 'error' ? 'text-rose-400' : status === 'success' || status === 'done' ? 'text-emerald-400' : 'text-amber-300';

/** Which agents and tools ran for one chat turn: a Gemini-style collapsible execution timeline. */
export const CallTrace: React.FC<{ steps: TraceStep[] }> = ({ steps }) => {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;

  // Route summary: every agent that took part, in order (agent hops + specialist tools + nested agents).
  const route: string[] = [];
  for (const s of steps) {
    const who = s.type === 'agent' ? s.agent : s.name && AGENT_TOOLS.has(s.name) && s.name !== 'ask_agent' ? s.name : null;
    if (who && route[route.length - 1] !== who) route.push(who);
  }
  const toolCount = steps.filter((s) => s.type === 'tool').length;

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-studio-border bg-[var(--pill-bg)]/60 text-[13px] transition-colors">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-left text-[var(--studio-text-secondary)] transition-colors hover:bg-[var(--studio-hover)] hover:text-[var(--studio-text)]"
      >
        <Sparkles className="h-4 w-4 shrink-0 text-sky-500" />
        <span className="shrink-0 font-semibold text-[var(--studio-text)]">Trace</span>
        <span className="font-mono text-[12.5px] min-w-0 flex-1 truncate text-sky-600 dark:text-sky-300 font-medium">
          {route.length > 0 ? route.join(' → ') : 'Execution steps'}
        </span>
        <span className="shrink-0 rounded-md border border-studio-border bg-[var(--studio-card)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--studio-text-muted)]">
          {toolCount} call{toolCount === 1 ? '' : 's'}
        </span>
        {open ? <ChevronDown className="h-4 w-4 shrink-0 text-[var(--studio-text-muted)]" /> : <ChevronRight className="h-4 w-4 shrink-0 text-[var(--studio-text-muted)]" />}
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden border-t border-studio-border"
          >
            <ol className="typo-code relative max-h-64 space-y-1.5 overflow-auto px-3 py-2.5">
              {steps.map((s, i) => (
                <li key={i} className={`flex items-start gap-2 ${s.nested ? 'ml-2 border-l border-sky-500/25 pl-3.5' : ''}`}>
                  {s.type === 'agent' || (s.name && AGENT_TOOLS.has(s.name)) ? (
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-indigo-500/15 text-indigo-400">
                      <Bot className="h-2.5 w-2.5" />
                    </span>
                  ) : (
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-sky-500/10 text-sky-400">
                      <Wrench className="h-2.5 w-2.5" />
                    </span>
                  )}
                  {s.type === 'agent' ? (
                    <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-[var(--studio-text)]">
                      <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-300">{s.agent}</span>
                      {s.detail && <span className="font-sans text-[var(--studio-text-muted)]"> · {s.detail}</span>}
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                      <span className="font-mono text-[var(--studio-text)]">{s.name}</span>
                      {s.args && s.args !== '{}' && <span className="font-mono text-[var(--studio-text-muted)] break-all"> {s.args}</span>}
                    </span>
                  )}
                  {s.type === 'tool' && <span className={`shrink-0 font-mono text-[11px] ${statusTone(s.status)}`}>{s.status ?? '…'}</span>}
                </li>
              ))}
            </ol>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
