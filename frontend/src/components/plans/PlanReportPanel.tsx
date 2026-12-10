import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, CalendarClock, CreditCard, FileText, Loader2, Gauge, Receipt } from 'lucide-react';
import {
  fmtBytes,
  fmtDateShort,
  fmtMoney,
  fmtTokens,
  formatSavedMethodLabel,
  formatTransactionMethodLabel,
  getBillingHistory,
  getPlan,
  getPlanReport,
  toggleAutoRenew,
  type AccountReport,
  type BillingHistory,
  type BillingTransaction,
  type PlanStatus,
  type ProjectReport,
} from '../../services/plans';
import { InvoiceModal } from './InvoiceModal';

/**
 * The single place where the current plan's live consumption is shown: monthly tokens and agent
 * count against the plan's limits, plus one compliance card per generated project (what was built
 * vs. what the plan allows). Rendered inside the "Plan" modal.
 */

const Meter: React.FC<{ label: string; used: string; cap: string; pct: number }> = ({ label, used, cap, pct }) => (
  <div>
    <div className="mb-1 flex items-center justify-between text-[11px]">
      <span className="text-slate-400">{label}</span>
      <span className="font-medium text-slate-200">
        {used} <span className="text-slate-500">/ {cap}</span>
      </span>
    </div>
    <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
      <div
        className={`h-full rounded-full transition-all ${pct >= 100 ? 'bg-rose-400' : pct >= 80 ? 'bg-amber-400' : 'bg-emerald-400'}`}
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </div>
  </div>
);

const ProjectCard: React.FC<{ report: ProjectReport }> = ({ report }) => {
  const ok =
    report.compliance.agents_within_limit &&
    report.compliance.sub_agents_within_limit &&
    report.compliance.tokens_within_quota;
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate font-mono text-xs font-semibold text-slate-100">{report.project}</span>
        <span className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
          ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'
        }`}>
          {ok ? <CheckCircle2 className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
          {ok ? 'Within plan' : 'Limit exceeded'}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <div className="flex justify-between"><dt className="text-slate-400">Agents</dt><dd className="text-slate-200">{report.built.agents} <span className="text-slate-500">/ {fmtTokens(report.limits.max_agents)}</span></dd></div>
        <div className="flex justify-between"><dt className="text-slate-400">Sub-agents</dt><dd className="text-slate-200">{report.built.sub_agents} <span className="text-slate-500">/ {fmtTokens(report.limits.max_sub_agents)}</span></dd></div>
        <div className="flex justify-between"><dt className="text-slate-400">Tools</dt><dd className="text-slate-200">{report.built.tools.length}</dd></div>
        <div className="flex justify-between"><dt className="text-slate-400">Files</dt><dd className="text-slate-200">{report.built.files}</dd></div>
      </dl>
    </div>
  );
};

export const PlanReportPanel: React.FC = () => {
  const [report, setReport] = useState<AccountReport | null>(null);
  const [planStatus, setPlanStatus] = useState<PlanStatus | null>(null);
  const [history, setHistory] = useState<BillingHistory | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<BillingTransaction | null>(null);
  const [renewBusy, setRenewBusy] = useState(false);
  const [error, setError] = useState('');

  const loadAll = () => {
    getPlanReport()
      .then((r) => (r ? setReport(r) : setError('Could not load the usage report.')))
      .catch(() => setError('Could not load the usage report.'));
    getPlan().then((s) => s && setPlanStatus(s));
    getBillingHistory().then((h) => h && setHistory(h));
  };

  useEffect(() => {
    loadAll();
    const onBillingUpdated = () => loadAll();
    window.addEventListener('tectonic:billing-updated', onBillingUpdated);
    return () => window.removeEventListener('tectonic:billing-updated', onBillingUpdated);
  }, []);

  if (error) {
    return <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>;
  }
  if (!report) {
    return (
      <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading usage…
      </div>
    );
  }

  const tokenPct = report.usage.monthly_quota > 0 ? (report.usage.monthly_tokens / report.usage.monthly_quota) * 100 : 0;
  const agentPct = report.usage.max_agents ? (report.usage.agents / report.usage.max_agents) * 100 : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-slate-100">Plan usage — {report.plan_name}</h3>
        </div>
        {planStatus && (
          <div className="flex flex-wrap items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px]">
            <CalendarClock className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span className="text-slate-300">
              {planStatus.effective_plan_id === 'starter'
                ? `Trial ends ${fmtDateShort(planStatus.plan_expires_at)}`
                : planStatus.auto_renew !== false
                  ? `Auto-renews ${fmtDateShort(planStatus.plan_expires_at)}`
                  : `Ends ${fmtDateShort(planStatus.plan_expires_at)}`}
            </span>
            {planStatus.effective_plan_id !== 'starter' && (
              <button
                type="button"
                disabled={renewBusy}
                onClick={async () => {
                  setRenewBusy(true);
                  try {
                    const updated = await toggleAutoRenew(!(planStatus.auto_renew !== false));
                    setPlanStatus(updated.plan_status);
                  } finally {
                    setRenewBusy(false);
                  }
                }}
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                  planStatus.auto_renew !== false
                    ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                    : 'bg-slate-700/60 text-slate-300 hover:bg-slate-700'
                }`}
              >
                Auto-Renew: {planStatus.auto_renew !== false ? 'ON' : 'OFF'}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="space-y-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <Meter
          label="Monthly tokens"
          used={fmtTokens(report.usage.monthly_tokens)}
          cap={report.usage.monthly_quota > 0 ? fmtTokens(report.usage.monthly_quota) : 'Unlimited'}
          pct={tokenPct}
        />
        <Meter
          label="AI assistants (agents)"
          used={String(report.usage.agents)}
          cap={report.usage.max_agents ? String(report.usage.max_agents) : 'Unlimited'}
          pct={agentPct}
        />
      </div>

      <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-3">
        {[
          ['Model tier', report.limits.model_tier],
          ['Tokens per run', fmtTokens(report.limits.max_tokens_per_run)],
          ['Iterations per run', fmtTokens(report.limits.max_iterations)],
          ['Context window', fmtTokens(report.limits.context_window_tokens)],
          ['Memory', report.limits.persistent_memory ? 'Persistent' : 'Session only'],
          ['Knowledge store', fmtBytes(report.limits.vector_store_bytes)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-white/5 bg-white/[0.02] px-2.5 py-2">
            <div className="text-slate-500">{k}</div>
            <div className="font-medium text-slate-200">{v}</div>
          </div>
        ))}
      </div>

      {report.projects.length > 0 && (
        <div>
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-500">
            Generated projects ({report.projects.length})
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {report.projects.map((p) => (
              <ProjectCard key={p.project} report={p} />
            ))}
          </div>
        </div>
      )}

      {history && (history.payment_methods.length > 0 || history.transactions.length > 0) && (
        <div className="space-y-2.5 border-t border-white/10 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Receipt className="h-4 w-4 text-sky-400" />
              <h4 className="text-sm font-semibold text-slate-100">Subscription Billing &amp; Invoices</h4>
            </div>
            {history.payment_methods[0] && (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-slate-200">
                <CreditCard className="h-3.5 w-3.5 text-sky-400" />
                <span>{formatSavedMethodLabel(history.payment_methods[0])}</span>
                {(!history.payment_methods[0].method_type || history.payment_methods[0].method_type === 'card') && (
                  <span className="text-slate-400">
                    Exp {String(history.payment_methods[0].exp_month).padStart(2, '0')}/
                    {String(history.payment_methods[0].exp_year).slice(-2)}
                  </span>
                )}
                <span
                  className={`rounded px-1.5 py-0.2 font-mono text-[9.5px] uppercase ${
                    history.payment_methods[0].mode === 'live'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {history.payment_methods[0].mode}
                </span>
              </div>
            )}
          </div>

          {history.transactions.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-white/[0.02]">
              <table className="w-full min-w-[460px] text-left text-[11px]">
                <thead className="border-b border-white/10 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Invoice</th>
                    <th className="px-3 py-2">Plan</th>
                    <th className="px-3 py-2">Method</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {history.transactions.slice(0, 8).map((tx) => {
                    const inv = (tx.method_details as Record<string, any> | undefined)?.invoice;
                    const refunded = tx.plan_id === 'starter' && tx.status === 'succeeded' && (inv?.refunded_cents ?? 100) > 0;
                    return (
                      <tr key={tx.id} className="border-t border-white/[0.05] text-slate-300">
                        <td className="px-3 py-2 font-mono text-slate-200">{tx.invoice_number}</td>
                        <td className="px-3 py-2 capitalize">
                          {tx.plan_id} · <span className="text-slate-400">{tx.billing_cycle}</span>
                        </td>
                        <td className="px-3 py-2">{formatTransactionMethodLabel(tx)}</td>
                        <td className="px-3 py-2 text-right font-mono">{fmtMoney(tx.amount_cents, tx.currency)}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              tx.status === 'succeeded'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : tx.status === 'declined'
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {refunded ? 'Verified · Refunded' : tx.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedInvoice(tx)}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[10.5px] font-medium text-sky-300 hover:bg-white/[0.1]"
                          >
                            <FileText className="h-3 w-3" />
                            Invoice
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {selectedInvoice && (
        <InvoiceModal transaction={selectedInvoice} onClose={() => setSelectedInvoice(null)} />
      )}
    </div>
  );
};
