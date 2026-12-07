import React, { useState } from 'react';
import { Braces, Check, Copy, FileText, Layers } from 'lucide-react';
import type { ArchitectureSpec } from '../../types/agent';
import { MarkdownContent } from './MarkdownContent';

type Tab = 'spec' | 'prompt' | 'json';

/** Phase 4: the compiled Agent Architecture Specification (spec, lead system prompt, JSON config). */
export const SpecCard: React.FC<{ spec: ArchitectureSpec }> = ({ spec }) => {
  const [tab, setTab] = useState<Tab>('spec');
  const [copied, setCopied] = useState(false);
  const json = JSON.stringify(spec.config, null, 2);
  const copyText = tab === 'json' ? json : tab === 'prompt' ? spec.leadSystemPrompt : spec.markdown;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'spec', label: 'Specification', icon: <Layers className="w-3 h-3" /> },
    { id: 'prompt', label: 'Lead system prompt', icon: <FileText className="w-3 h-3" /> },
    { id: 'json', label: 'JSON config', icon: <Braces className="w-3 h-3" /> },
  ];

  return (
    <div className="mt-3 rounded-xl border border-indigo-300/70 dark:border-indigo-400/30 bg-[var(--glass-card-bg)] shadow-[inset_0_1px_0_var(--glass-highlight),0_8px_24px_-12px_rgba(15,23,42,0.16)] overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-studio-border bg-indigo-500/[0.08] min-w-0">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 flex-1" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`flex cursor-pointer items-center gap-1 text-[12px] font-medium px-2.5 py-1 rounded-md transition-colors ${
                tab === t.id
                  ? 'bg-indigo-500/15 text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-200 shadow-sm'
                  : 'text-[var(--studio-text-muted)] hover:text-[var(--studio-text)] hover:bg-[var(--studio-hover)]'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={copy}
          className="flex cursor-pointer items-center gap-1 text-[12px] font-medium px-2 py-1 rounded-md text-[var(--studio-text-muted)] hover:text-[var(--studio-text)] hover:bg-[var(--studio-hover)] transition-colors"
          title="Copy"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-500 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {spec.enabledModules.length > 0 && (
        <div className="flex flex-wrap gap-1 px-3 pt-2">
          {spec.enabledModules.map((m) => (
            <span key={m} className="typo-code px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/20">
              {m}
            </span>
          ))}
        </div>
      )}
      <div className="p-3 max-h-[420px] overflow-auto">
        {tab === 'spec' && <MarkdownContent content={spec.markdown} />}
        {tab === 'prompt' && <pre className="typo-code whitespace-pre-wrap text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-transparent p-2 rounded-lg">{spec.leadSystemPrompt}</pre>}
        {tab === 'json' && <pre className="typo-code text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-transparent p-2 rounded-lg">{json}</pre>}
      </div>
    </div>
  );
};
