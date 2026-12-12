import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Info,
  Package,
  Search,
  Terminal,
} from 'lucide-react';
import { useIsLightTheme } from '../../hooks/useIsLightTheme';
import { buildSdkDocSections, SDK_VERSION, type SdkDocSectionItem } from './sdkDocsContent';

interface SdkDocsSectionProps {
  origin: string;
  demoKey: string;
}

function renderInlineCode(text: string, isLight: boolean): React.ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${
            isLight
              ? 'border border-slate-200 bg-slate-100 text-sky-900'
              : 'bg-white/10 text-sky-300'
          }`}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className={isLight ? 'font-semibold text-slate-900' : 'font-semibold text-white'}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const SdkDocsSection: React.FC<SdkDocsSectionProps> = ({ origin, demoKey }) => {
  const isLight = useIsLightTheme();
  const sections = useMemo(() => buildSdkDocSections(origin, demoKey), [origin, demoKey]);
  const [activeId, setActiveId] = useState<string>(sections[0].id);
  const [query, setQuery] = useState('');
  const [copiedTag, setCopiedTag] = useState<string | null>(null);

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections;
    return sections.filter((s) => {
      const hay = [
        s.title,
        s.summary,
        ...s.paragraphs,
        ...(s.bullets ?? []),
        ...(s.codeBlocks ?? []).map((b) => `${b.title ?? ''} ${b.code}`),
        ...(s.tables ?? []).flatMap((t) => [...t.headers, ...t.rows.flat()]),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [sections, query]);

  const activeSection: SdkDocSectionItem | undefined =
    filteredSections.find((s) => s.id === activeId) ?? filteredSections[0];

  const copyCode = (code: string, tag: string) => {
    navigator.clipboard?.writeText(code);
    setCopiedTag(tag);
    setTimeout(() => setCopiedTag((prev) => (prev === tag ? null : prev)), 1800);
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
      {/* Left Navigation Sidebar */}
      <aside
        className={`flex flex-col gap-3 rounded-xl border p-3 ${
          isLight ? 'border-slate-200 bg-slate-50/90' : 'border-studio-border bg-white/[0.02]'
        }`}
      >
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--studio-text)]">
            <Package className={`h-3.5 w-3.5 ${isLight ? 'text-sky-700' : 'text-sky-400'}`} />
            <span>tectonic-sdk</span>
          </div>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
              isLight ? 'border border-sky-200 bg-sky-100 text-sky-800' : 'bg-sky-500/15 text-sky-400'
            }`}
          >
            v{SDK_VERSION}
          </span>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search methods, errors, guides..."
            className={`w-full rounded-lg border py-1.5 pl-8 pr-2.5 text-xs focus:border-sky-500 focus:outline-none ${
              isLight
                ? 'border-slate-300 bg-white text-slate-800 placeholder:text-slate-400'
                : 'border-white/10 bg-studio-surface text-slate-200 placeholder:text-slate-500'
            }`}
          />
        </div>

        <nav className="max-h-[54vh] space-y-0.5 overflow-y-auto pr-1">
          {filteredSections.length === 0 ? (
            <div className="px-2 py-4 text-center text-[11px] text-slate-400">
              No matching documentation sections.
            </div>
          ) : (
            filteredSections.map((sec) => {
              const selected = activeSection?.id === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => setActiveId(sec.id)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                    selected
                      ? isLight
                        ? 'bg-sky-500/15 font-semibold text-sky-800 border border-sky-300'
                        : 'bg-sky-500/15 font-semibold text-sky-300 border border-sky-400/30'
                      : isLight
                      ? 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                      : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                  }`}
                >
                  <span className="font-mono text-[10px] opacity-70">{sec.number}</span>
                  <span className="truncate">{sec.title}</span>
                </button>
              );
            })
          )}
        </nav>

        <div
          className={`rounded-lg border p-2.5 text-[11px] ${
            isLight ? 'border-slate-200 bg-white text-slate-700' : 'border-white/10 bg-black/30 text-slate-400'
          }`}
        >
          <div className="mb-1 font-medium text-[var(--studio-text)]">Quick Install</div>
          <div
            className={`flex items-center justify-between gap-1.5 rounded-md border px-2 py-1 ${
              isLight ? 'border-slate-200 bg-slate-50' : 'border-white/10 bg-black/30'
            }`}
          >
            <code
              className={`truncate font-mono text-[11px] font-medium ${
                isLight ? 'text-sky-900' : 'text-sky-400'
              }`}
            >
              pip install tectonic-sdk
            </code>
            <button
              type="button"
              onClick={() => copyCode('pip install tectonic-sdk', 'sidebar-pip')}
              className={`shrink-0 rounded p-1 transition-colors ${
                isLight
                  ? 'text-slate-600 hover:bg-slate-200/80 hover:text-slate-900'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
              title="Copy install command"
            >
              {copiedTag === 'sidebar-pip' ? (
                <Check className={`h-3 w-3 ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`} />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="min-w-0 space-y-5">
        {!activeSection ? (
          <div className="rounded-xl border border-dashed border-studio-border p-10 text-center text-xs text-slate-400">
            No SDK documentation matches &ldquo;{query}&rdquo;.
          </div>
        ) : (
          <article className="space-y-5">
            <header className="border-b border-studio-border pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                    isLight ? 'border border-sky-200 bg-sky-100 text-sky-800' : 'bg-sky-500/15 text-sky-400'
                  }`}
                >
                  Section {activeSection.number}
                </span>
                {activeSection.badge && (
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                      isLight
                        ? 'border border-emerald-200 bg-emerald-100 text-emerald-800'
                        : 'bg-emerald-500/15 text-emerald-400'
                    }`}
                  >
                    {activeSection.badge}
                  </span>
                )}
              </div>
              <h3 className="mt-2 flex items-center gap-2 text-lg font-semibold text-[var(--studio-text)]">
                <BookOpen className={`h-4 w-4 ${isLight ? 'text-sky-700' : 'text-sky-400'}`} />
                {activeSection.title}
              </h3>
              <p className="mt-1 text-xs text-[var(--studio-text-secondary)]">{activeSection.summary}</p>
            </header>

            <div className="space-y-3 text-xs leading-relaxed text-[var(--studio-text-secondary)]">
              {activeSection.paragraphs.map((p, idx) => (
                <p key={idx}>{renderInlineCode(p, isLight)}</p>
              ))}
            </div>

            {activeSection.bullets && activeSection.bullets.length > 0 && (
              <ul
                className={`space-y-1.5 rounded-xl border p-4 text-xs ${
                  isLight ? 'border-slate-200 bg-slate-50 text-slate-700' : 'border-studio-border bg-white/[0.02] text-slate-300'
                }`}
              >
                {activeSection.bullets.map((b, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${isLight ? 'bg-sky-600' : 'bg-sky-400'}`} />
                    <span>{renderInlineCode(b, isLight)}</span>
                  </li>
                ))}
              </ul>
            )}

            {activeSection.callout && (
              <div
                className={`flex items-start gap-3 rounded-xl border p-4 text-xs ${
                  activeSection.callout.tone === 'warning'
                    ? isLight
                      ? 'border-amber-300 bg-amber-50 text-amber-900'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                    : isLight
                    ? 'border-sky-300 bg-sky-50 text-sky-900'
                    : 'border-sky-500/30 bg-sky-500/10 text-sky-200'
                }`}
              >
                {activeSection.callout.tone === 'warning' ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                ) : (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                )}
                <div>
                  <div className="font-semibold">{activeSection.callout.title}</div>
                  <p className="mt-0.5 leading-relaxed opacity-90">
                    {renderInlineCode(activeSection.callout.text, isLight)}
                  </p>
                </div>
              </div>
            )}

            {activeSection.tables?.map((tbl, tIdx) => (
              <div key={tIdx} className="overflow-x-auto rounded-xl border border-studio-border">
                <table className="w-full text-left text-xs">
                  <thead
                    className={`border-b border-studio-border text-[11px] uppercase tracking-wider ${
                      isLight ? 'bg-slate-100 text-slate-600' : 'bg-white/[0.04] text-slate-400'
                    }`}
                  >
                    <tr>
                      {tbl.headers.map((h, hIdx) => (
                        <th key={hIdx} className="px-3.5 py-2.5 font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-studio-border">
                    {tbl.rows.map((row, rIdx) => (
                      <tr key={rIdx} className={isLight ? 'hover:bg-slate-50' : 'hover:bg-white/[0.02]'}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-3.5 py-2.5 align-top text-[var(--studio-text-secondary)]">
                            {renderInlineCode(cell, isLight)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}

            {activeSection.codeBlocks?.map((block, bIdx) => {
              const tag = `${activeSection.id}-${bIdx}`;
              return (
                <div
                  key={tag}
                  className={`overflow-hidden rounded-xl border ${
                    isLight ? 'border-slate-200 shadow-sm' : 'border-studio-border'
                  }`}
                >
                  <div
                    className={`flex items-center justify-between border-b px-3.5 py-2 text-[11px] ${
                      isLight
                        ? 'border-slate-200 bg-slate-100 text-slate-800'
                        : 'border-studio-border bg-white/[0.04] text-slate-300'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 font-medium">
                      <Terminal className={`h-3.5 w-3.5 ${isLight ? 'text-sky-700' : 'text-sky-400'}`} />
                      {block.title ?? block.language}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyCode(block.code, tag)}
                      className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        isLight
                          ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-200/70 hover:text-slate-950'
                          : 'border-transparent hover:bg-white/10 text-slate-300'
                      }`}
                    >
                      {copiedTag === tag ? (
                        <>
                          <Check className={`h-3 w-3 ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`} />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <pre
                    className={`overflow-x-auto p-4 font-mono text-xs leading-relaxed ${
                      isLight ? 'bg-white text-slate-900' : 'bg-black/60 text-slate-200'
                    }`}
                  >
                    <code>{block.code}</code>
                  </pre>
                </div>
              );
            })}

            {/* Section Prev / Next Footer */}
            <div className="flex items-center justify-between border-t border-studio-border pt-4">
              {(() => {
                const idx = filteredSections.findIndex((s) => s.id === activeSection.id);
                const prev = idx > 0 ? filteredSections[idx - 1] : null;
                const next = idx >= 0 && idx + 1 < filteredSections.length ? filteredSections[idx + 1] : null;
                return (
                  <>
                    <div>
                      {prev && (
                        <button
                          type="button"
                          onClick={() => setActiveId(prev.id)}
                          className={`rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                            isLight
                              ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                              : 'border-studio-border text-[var(--studio-text-secondary)] hover:bg-white/5 hover:text-[var(--studio-text)]'
                          }`}
                        >
                          ← {prev.number}. {prev.title}
                        </button>
                      )}
                    </div>
                    <div>
                      {next && (
                        <button
                          type="button"
                          onClick={() => setActiveId(next.id)}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                            isLight
                              ? 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100'
                              : 'border-sky-500/40 bg-sky-500/10 text-sky-400 hover:bg-sky-500/20'
                          }`}
                        >
                          {next.number}. {next.title} →
                        </button>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          </article>
        )}
      </div>
    </div>
  );
};
