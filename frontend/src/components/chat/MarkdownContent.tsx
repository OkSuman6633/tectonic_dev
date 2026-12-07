import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, Terminal } from 'lucide-react';

interface MarkdownContentProps {
  content: string;
  className?: string;
  isUser?: boolean;
}

function extractText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return extractText(node.props.children);
  return '';
}

const CodeBlock: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [copied, setCopied] = useState(false);
  const childEl = React.isValidElement<{ className?: string }>(children) ? children : null;
  const match = /language-([\w+-]+)/.exec(childEl?.props?.className ?? '');
  const lang = match?.[1] ?? 'code';
  const raw = extractText(children).replace(/\n$/, '');

  const copy = () => {
    navigator.clipboard?.writeText(raw).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }).catch(() => {});
  };

  return (
    <div className="my-2.5 max-w-full overflow-hidden rounded-2xl border border-slate-300/75 dark:border-white/12 bg-slate-900 dark:bg-[#080B14] shadow-[0_6px_20px_-10px_rgba(15,23,42,0.35)]">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] font-mono text-slate-300">
        <span className="flex items-center gap-1.5 truncate uppercase tracking-wider text-slate-400">
          <Terminal className="h-3 w-3 shrink-0 text-sky-400" />
          <span>{lang}</span>
        </span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-sans font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          title="Copy code"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="font-mono max-w-full overflow-x-auto p-3 text-[12px] leading-relaxed text-sky-100/95">
        {children}
      </pre>
    </div>
  );
};

export const MarkdownContent: React.FC<MarkdownContentProps> = React.memo(({ 
  content, 
  className = '', 
  isUser = false 
}) => {
  return (
    <div className={`markdown-content min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-[14px] leading-[1.68] space-y-2.5 ${isUser ? 'text-white dark:text-[var(--studio-text)]' : 'text-[var(--studio-text)]'} ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="text-[16px] font-semibold text-[var(--studio-text)] mt-3 mb-1.5 flex flex-wrap items-center gap-1.5 border-b border-studio-border pb-1.5">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-[15px] font-semibold text-[var(--studio-text)] mt-2.5 mb-1 flex flex-wrap items-center gap-1.5">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-[14px] font-semibold text-[var(--studio-text-secondary)] mt-2 mb-1">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="text-[12.5px] font-semibold text-[var(--studio-text-muted)] uppercase tracking-wider mt-2 mb-1">
              {children}
            </h4>
          ),
          p: ({ children }) => (
            <p className="my-1 leading-relaxed">
              {children}
            </p>
          ),
          ul: ({ children }) => (
            <ul className="list-disc pl-4 space-y-1 my-1.5 marker:text-sky-500 dark:marker:text-sky-400">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-4 space-y-1 my-1.5 marker:text-sky-500 dark:marker:text-sky-400">
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li className="leading-relaxed">
              {children}
            </li>
          ),
          strong: ({ children }) => (
            <strong className={`font-semibold ${isUser ? 'text-white font-bold' : 'text-slate-900 dark:text-slate-100'}`}>
              {children}
            </strong>
          ),
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          code: ({ inline, className: codeClass, children, ...props }: any) => {
            const isBlock = inline === false || Boolean(codeClass) || String(children).includes('\n');
            if (!isBlock) {
              return (
                <code
                  className={`font-mono px-1.5 py-0.5 rounded-md text-[13px] break-words [overflow-wrap:anywhere] ${
                    isUser
                      ? 'bg-white/15 text-white border border-white/20'
                      : 'bg-slate-200/70 text-sky-800 border border-slate-300/60 dark:bg-white/[0.08] dark:text-sky-300 dark:border-white/10'
                  }`}
                  {...props}
                >
                  {children}
                </code>
              );
            }
            return (
              <code className={codeClass} {...props}>
                {children}
              </code>
            );
          },
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-sky-500 dark:border-sky-400 pl-3 py-0.5 my-2 italic text-slate-700 dark:text-slate-300 bg-sky-500/10 dark:bg-sky-500/5 rounded-r">
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            <div className="max-w-full overflow-x-auto my-2.5 rounded-lg border border-slate-200 dark:border-white/10 shadow-sm">
              <table className="min-w-full divide-y divide-slate-200 dark:divide-white/10 text-left text-[13px]">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-slate-100 dark:bg-white/5 font-semibold text-slate-800 dark:text-slate-200">
              {children}
            </thead>
          ),
          tbody: ({ children }) => (
            <tbody className="divide-y divide-slate-200/60 dark:divide-white/5 bg-slate-50/50 dark:bg-slate-900/40">
              {children}
            </tbody>
          ),
          tr: ({ children }) => (
            <tr className="hover:bg-slate-100/60 dark:hover:bg-white/[0.02] transition-colors">
              {children}
            </tr>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 text-[11px] font-mono uppercase text-sky-700 dark:text-sky-300">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 text-slate-700 dark:text-slate-300">
              {children}
            </td>
          ),
          a: ({ href, children }) => (
            <a 
              href={href} 
              target="_blank" 
              rel="noopener noreferrer" 
              className="break-words [overflow-wrap:anywhere] text-sky-600 dark:text-sky-400 hover:text-sky-700 dark:hover:text-sky-300 underline underline-offset-2 transition-colors"
            >
              {children}
            </a>
          ),
          hr: () => (
            <hr className="border-t border-slate-200 dark:border-white/10 my-2.5" />
          ),
          input: ({ type, checked, ...props }) => {
            if (type === 'checkbox') {
              return (
                <span className="inline-flex items-center mr-1.5 align-middle">
                  <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center text-[10px] ${
                    checked 
                      ? 'bg-sky-500 border-sky-400 text-white' 
                      : 'border-slate-300 dark:border-white/30 bg-slate-100 dark:bg-white/5 text-transparent'
                  }`}>
                    ✓
                  </span>
                </span>
              );
            }
            return <input type={type} {...props} />;
          }
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
