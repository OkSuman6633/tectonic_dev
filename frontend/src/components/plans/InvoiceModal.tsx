import React from 'react';
import { Box, CheckCircle2, Download, Printer, RefreshCw, ShieldCheck, X } from 'lucide-react';
import {
  fmtDateShort,
  fmtMoney,
  formatTransactionMethodLabel,
  type BillingTransaction,
  type InvoiceBreakdown,
} from '../../services/plans';
import { getUser } from '../../services/auth';

interface InvoiceModalProps {
  transaction: BillingTransaction;
  onClose: () => void;
}

export const InvoiceModal: React.FC<InvoiceModalProps> = ({ transaction: tx, onClose }) => {
  const user = getUser();
  const details = (tx.method_details ?? {}) as Record<string, unknown>;
  const inv = (details.invoice as InvoiceBreakdown | undefined) ?? undefined;

  const isStarter = tx.plan_id === 'starter';
  const currency = tx.currency || 'USD';
  const baseCents = inv?.base_cents ?? (isStarter ? 0 : tx.amount_cents);
  const annualDiscountCents = inv?.annual_discount_cents ?? 0;
  const prorationCreditCents = inv?.proration_credit_cents ?? 0;
  const taxCents = inv?.tax_cents ?? 0;
  const taxLabel = inv?.tax_label || (currency === 'INR' ? 'GST (18%)' : currency === 'GBP' ? 'VAT (20%)' : 'Sales Tax (10%)');
  const gatewayTitle =
    inv?.gateway_label ||
    (tx.provider === 'stripe'
      ? tx.mode === 'demo'
        ? 'Stripe Demo Simulator'
        : 'Stripe Checkout'
      : tx.mode === 'demo'
        ? 'Razorpay Demo Simulator'
        : 'Razorpay Checkout');
  const verificationCents = inv?.verification_fee_cents ?? (isStarter ? tx.amount_cents : 0);
  const refundedCents = inv?.refunded_cents ?? (isStarter && tx.status === 'succeeded' ? tx.amount_cents : 0);
  const netChargedCents = Math.max(0, tx.amount_cents - refundedCents);
  const startSec = inv?.period_start ?? tx.created_at;
  const defaultEndDays = isStarter ? 7 : tx.billing_cycle === 'annual' ? 365 : 30;
  const endSec = inv?.next_renewal_at ?? tx.created_at + defaultEndDays * 86400;

  const downloadReceipt = () => {
    const payload = {
      invoice_number: tx.invoice_number,
      issued_at: new Date(tx.created_at * 1000).toISOString(),
      plan_id: tx.plan_id,
      billing_cycle: tx.billing_cycle,
      currency,
      status: tx.status,
      mode: tx.mode,
      gateway: gatewayTitle,
      payment_method: formatTransactionMethodLabel(tx),
      breakdown: {
        base_cents: baseCents,
        annual_discount_cents: annualDiscountCents,
        proration_credit_cents: prorationCreditCents,
        tax_label: taxLabel,
        tax_cents: taxCents,
        verification_fee_cents: verificationCents,
        total_charged_cents: tx.amount_cents,
        refunded_cents: refundedCents,
        net_paid_cents: netChargedCents,
      },
      period: {
        start: new Date(startSec * 1000).toISOString(),
        next_renewal_or_trial_end: new Date(endSec * 1000).toISOString(),
        auto_renew: inv?.auto_renew ?? true,
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${tx.invoice_number}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-2.5 sm:p-4 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-studio-border bg-studio-card p-4 sm:p-6 shadow-2xl">
        {/* Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-300 via-sky-400 to-indigo-500">
              <Box className="h-4 w-4 text-white" strokeWidth={2.4} />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-100">Tectonic Agent Studio · Tax Invoice</div>
              <div className="font-mono text-[11px] text-slate-400">{tx.invoice_number}</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={downloadReceipt}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 text-[11px] font-medium text-slate-200 hover:bg-white/[0.1]"
            >
              <Download className="h-3.5 w-3.5" />
              Receipt
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 text-[11px] font-medium text-slate-200 hover:bg-white/[0.1]"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
              aria-label="Close invoice"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Invoice Meta Grid */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3.5 text-xs">
          <div className="space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Billed To</div>
            <div className="font-semibold text-slate-100">{inv?.customer_name || user?.username || 'Subscriber'}</div>
            {(inv?.customer_email || user?.email) && (
              <div className="text-slate-400">{inv?.customer_email || user?.email}</div>
            )}
            <div className="text-[11px] text-slate-500">
              Gateway: {gatewayTitle}
            </div>
          </div>
          <div className="space-y-1 sm:text-right">
            <div className="flex sm:justify-end items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                  tx.status === 'succeeded'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : tx.status === 'declined'
                      ? 'bg-rose-500/15 text-rose-300'
                      : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                <CheckCircle2 className="h-3 w-3" />
                {isStarter && refundedCents > 0 ? 'Token Verified · Refunded' : tx.status}
              </span>
              <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                {tx.mode}
              </span>
            </div>
            <div className="text-slate-300">Issued: {fmtDateShort(tx.created_at)}</div>
            <div className="text-slate-400">Method: {formatTransactionMethodLabel(tx)}</div>
            {tx.psp_payment_id && (
              <div className="font-mono text-[10.5px] text-slate-400">Payment ID: {tx.psp_payment_id}</div>
            )}
          </div>
        </div>

        {/* Itemized Line Items Table */}
        <div className="mt-4 overflow-x-auto rounded-xl border border-white/10">
          <table className="w-full min-w-[420px] text-left text-xs">
            <thead className="border-b border-white/10 bg-white/[0.03] text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5">Description</th>
                <th className="px-3.5 py-2.5">Period / Type</th>
                <th className="px-3.5 py-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] text-slate-200">
              <tr>
                <td className="px-3.5 py-2.5 font-medium capitalize">
                  Tectonic {tx.plan_id} Subscription
                  {inv?.change_type && inv.change_type !== 'new' && (
                    <span className="ml-2 rounded bg-sky-500/15 px-1.5 py-0.2 text-[10px] text-sky-300">
                      {inv.change_type.replace('_', ' ')}
                    </span>
                  )}
                </td>
                <td className="px-3.5 py-2.5 text-slate-400">
                  {fmtDateShort(startSec)} – {fmtDateShort(endSec)}
                </td>
                <td className="px-3.5 py-2.5 text-right font-mono">{fmtMoney(baseCents, currency)}</td>
              </tr>

              {annualDiscountCents > 0 && (
                <tr className="text-emerald-300">
                  <td className="px-3.5 py-2">Annual Plan Discount ({inv?.annual_discount_pct ?? 20}% off)</td>
                  <td className="px-3.5 py-2 text-emerald-400/75">Billed annually</td>
                  <td className="px-3.5 py-2 text-right font-mono">−{fmtMoney(annualDiscountCents, currency)}</td>
                </tr>
              )}

              {prorationCreditCents > 0 && (
                <tr className="text-emerald-300">
                  <td className="px-3.5 py-2 capitalize">
                    Proration Credit ({inv?.previous_plan_id || 'previous'} unused days)
                  </td>
                  <td className="px-3.5 py-2 text-emerald-400/75">Auto-adjusted</td>
                  <td className="px-3.5 py-2 text-right font-mono">−{fmtMoney(prorationCreditCents, currency)}</td>
                </tr>
              )}

              {verificationCents > 0 && (
                <tr>
                  <td className="px-3.5 py-2">Card Tokenization Verification Hold</td>
                  <td className="px-3.5 py-2 text-slate-400">7-day Starter trial verification</td>
                  <td className="px-3.5 py-2 text-right font-mono">{fmtMoney(verificationCents, currency)}</td>
                </tr>
              )}

              <tr>
                <td className="px-3.5 py-2">{taxLabel}</td>
                <td className="px-3.5 py-2 text-slate-400">Tax rate {inv?.tax_rate_pct ?? 0}%</td>
                <td className="px-3.5 py-2 text-right font-mono">{fmtMoney(taxCents, currency)}</td>
              </tr>

              {refundedCents > 0 && (
                <tr className="bg-emerald-500/[0.06] text-emerald-300">
                  <td className="px-3.5 py-2 font-medium">Tokenization Verification Reversal / Refund</td>
                  <td className="px-3.5 py-2 text-emerald-400/80">Auto-refunded to source</td>
                  <td className="px-3.5 py-2 text-right font-mono">−{fmtMoney(refundedCents, currency)}</td>
                </tr>
              )}
            </tbody>
            <tfoot className="border-t border-white/15 bg-white/[0.04] font-semibold text-slate-100">
              <tr>
                <td colSpan={2} className="px-3.5 py-2.5 text-right">
                  {refundedCents > 0 ? 'Net Paid After Verification Refund' : 'Total Paid'}
                </td>
                <td className="px-3.5 py-2.5 text-right font-mono text-sm">
                  {fmtMoney(refundedCents > 0 ? netChargedCents : tx.amount_cents, currency)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Auto-Renewal & Compliance Footer */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-2.5 text-[11px] text-slate-400">
          <div className="flex items-center gap-1.5">
            <RefreshCw className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span>
              {isStarter
                ? `7-Day Free Trial ends on ${fmtDateShort(endSec)}.`
                : inv?.auto_renew !== false
                  ? `Auto-renews on ${fmtDateShort(endSec)} (${tx.billing_cycle}).`
                  : `Auto-renewal OFF · Active until ${fmtDateShort(endSec)}.`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-emerald-300/90">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>PCI-SAQ-A · Zero PAN stored</span>
          </div>
        </div>
      </div>
    </div>
  );
};
