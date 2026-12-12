import React, { useEffect, useState } from 'react';
import { AlertTriangle, Building2, Check, CreditCard, Crown, Loader2, LogOut, Rocket, UserPlus, X, Zap } from 'lucide-react';
import {
  choosePlan,
  fmtTokens,
  getPlans,
  type BillingCycle,
  type CurrencyCode,
  type PlanSummary,
} from '../../services/plans';
import { getUser, signOut } from '../../services/auth';
import { ThemeToggle } from '../ThemeToggle';
import { CheckoutModal } from './CheckoutModal';

/**
 * The plan picker, used in three ways:
 *  * fullscreen right after sign-in (embedded=false);
 *  * when a 7-day Starter plan expires (expired=true) to mandate selecting a plan;
 *  * inside the Studio as a "Change plan" modal (embedded=true).
 */

const TIER_ICON: Record<string, React.ReactNode> = {
  starter: <Zap className="h-5 w-5 text-amber-300" />,
  pro: <Rocket className="h-5 w-5 text-sky-300" />,
  business: <Building2 className="h-5 w-5 text-indigo-300" />,
  enterprise: <Crown className="h-5 w-5 text-fuchsia-300" />,
};

const FEATURE_CELL = (v: string | number | boolean) => (typeof v === 'boolean' ? (v ? 'Yes' : '—') : String(v));

export const PlanPicker: React.FC<{
  embedded?: boolean;
  current?: string | null;
  expired?: boolean;
  onboarding?: boolean;
  onClose?: () => void;
  onSelected?: () => void;
}> = ({ embedded = false, current, expired = false, onboarding = false, onClose, onSelected }) => {
  const [plans, setPlans] = useState<PlanSummary[] | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [displayCurrency, setDisplayCurrency] = useState<CurrencyCode>('USD');
  const [checkoutPlan, setCheckoutPlan] = useState<PlanSummary | null>(null);

  const currentUser = getUser();
  const hasAdmin = Boolean(currentUser?.username && currentUser.username.toLowerCase().includes('admin'));

  const reloadPlans = () =>
    getPlans()
      .then(setPlans)
      .catch((err) => setError(err.message || 'Could not load plans.'));

  useEffect(() => {
    reloadPlans();
  }, []);

  const select = async (p: PlanSummary) => {
    if ((p.id === 'starter' && onboarding && !expired) || p.id === 'pro' || p.id === 'business' || p.id === 'enterprise') {
      setError('');
      setCheckoutPlan(p);
      return;
    }
    setBusyId(p.id);
    setError('');
    try {
      await choosePlan(p.id);
      if (embedded) onSelected?.();
      else window.location.reload(); // load the Studio with this plan
    } catch (err: any) {
      setError(err.message || 'Could not switch plan.');
      setBusyId(null);
    }
  };

  const chosenId = current !== undefined ? current : plans?.find((p) => p.chosen)?.id;
  const tierRank: Record<string, number> = { starter: 0, pro: 1, business: 2, enterprise: 3 };
  const currentRank = chosenId && chosenId in tierRank ? tierRank[chosenId] : 0;

  const card = (p: PlanSummary) => {
    const chosen = onboarding ? false : p.id === chosenId;
    const isCheckoutPlan = p.id === 'pro' || p.id === 'business' || p.id === 'enterprise' || (p.id === 'starter' && onboarding && !expired);
    const isAvailable = isCheckoutPlan ? true : p.available !== false;
    const isDowngrade = !onboarding && !chosen && (tierRank[p.id] ?? 0) < currentRank && p.id !== 'starter';
    const verifyLabel = displayCurrency === 'INR' ? '₹1 verify' : displayCurrency === 'GBP' ? '£1 verify' : '$1 verify';
    const priceLabel =
      p.id === 'starter'
        ? displayCurrency === 'INR'
          ? '₹0 / 7d'
          : displayCurrency === 'GBP'
            ? '£0 / 7d'
            : '$0 / 7d'
        : p.id === 'enterprise'
          ? 'Custom'
          : displayCurrency === 'INR'
            ? cycle === 'annual'
              ? (p.id === 'business' ? '₹6,800/mo' : '₹2,000/mo')
              : (p.id === 'business' ? '₹8,499/mo' : '₹2,499/mo')
            : displayCurrency === 'GBP'
              ? cycle === 'annual'
                ? (p.id === 'business' ? '£63/mo' : '£20/mo')
                : (p.id === 'business' ? '£79/mo' : '£25/mo')
              : cycle === 'annual'
                ? p.annual_price_display ?? (p.id === 'business' ? '$79/mo' : '$23/mo')
                : p.monthly_price_display ?? (p.id === 'business' ? '$99/mo' : '$29/mo');

    const unitHold = displayCurrency === 'INR' ? '₹1' : displayCurrency === 'GBP' ? '£1' : '$1';
    let buttonText = chosen
      ? 'Your plan'
      : p.id === 'enterprise'
        ? 'Contact sales'
        : p.id === 'starter'
          ? onboarding
            ? `Start 7-Day Trial (${unitHold})`
            : `Choose ${p.name}`
          : isDowngrade
            ? `Downgrade to ${p.name}`
            : `Upgrade to ${p.name}`;
    if (!chosen && !isAvailable) {
      buttonText = p.id === 'starter' ? 'Trial Expired' : 'Unavailable';
    }

    return (
      <div
        key={p.id}
        className={`relative flex flex-col rounded-2xl border p-5 transition-colors ${
          chosen
            ? 'border-sky-400/70 bg-sky-400/[0.07] ring-1 ring-sky-400/50'
            : !isAvailable
            ? 'border-white/5 bg-studio-card/60 opacity-80'
            : 'border-white/10 bg-studio-card'
        }`}
      >
        {chosen && (
          <span className="absolute -top-2.5 left-4 rounded-full bg-sky-400 px-2 py-0.5 text-[10px] font-semibold text-[#05222E]">
            Current plan
          </span>
        )}
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06]">
              {TIER_ICON[p.id]}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100">{p.name}</div>
              <div className="truncate text-[11px] text-slate-400">{p.tagline}</div>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className="text-sm font-bold text-slate-100">{priceLabel}</div>
            {p.id === 'starter' && (
              <div className="text-[9.5px] text-amber-300">{verifyLabel} · auto-refunded</div>
            )}
            {cycle === 'annual' && (p.id === 'pro' || p.id === 'business') && (
              <div className="text-[9.5px] text-emerald-400">billed yearly · -20%</div>
            )}
          </div>
        </div>

        <ul className="mb-4 flex-1 space-y-1.5">
          {p.bullets.map((b) => (
            <li key={b} className="flex items-start gap-2 text-[12px] text-slate-300">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{b}</span>
            </li>
          ))}
          <li className="flex items-start gap-2 text-[12px] text-slate-400">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400/60" />
            <span>
              {fmtTokens(p.monthly_tokens)} tokens/month · {fmtTokens(p.max_tokens_per_run)} per run
            </span>
          </li>
        </ul>

        <button
          type="button"
          disabled={chosen || busyId !== null || !isAvailable}
          onClick={() => select(p)}
          title={!isAvailable ? (p.unavailable_reason || 'Not available') : undefined}
          className={`flex w-full items-center justify-center gap-2 rounded-xl py-2 text-sm font-semibold transition-colors disabled:opacity-60 ${
            chosen
              ? 'cursor-default bg-white/10 text-slate-300'
              : !isAvailable
              ? 'cursor-not-allowed bg-white/5 text-slate-400 border border-white/5'
              : 'bg-sky-400 text-[#05222E] hover:bg-sky-300'
          }`}
        >
          {busyId === p.id ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : isCheckoutPlan && p.id !== 'enterprise' && !chosen ? (
            <CreditCard className="h-3.5 w-3.5" />
          ) : null}
          {buttonText}
        </button>
        {!isAvailable && p.unavailable_reason && (
          <p className="mt-2 text-center text-[10px] text-amber-300/80 leading-tight">
            {p.unavailable_reason}
          </p>
        )}
      </div>
    );
  };

  const compare = (label: string, row: (p: PlanSummary) => string | number | boolean) => (
    <tr className="border-b border-white/5">
      <td className="px-3 py-1.5 text-left text-[11px] font-medium text-slate-400">{label}</td>
      {(plans ?? []).map((p) => (
        <td key={p.id} className="px-3 py-1.5 text-center text-[11px] text-slate-300">
          {FEATURE_CELL(row(p))}
        </td>
      ))}
    </tr>
  );

  const content = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">
            {expired
              ? 'Renew or Upgrade Your Plan'
              : onboarding
                ? 'Choose Your Plan & Complete Payment Verification'
                : embedded
                  ? 'Change your plan'
                  : 'Choose your plan'}
          </h2>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-slate-400">
            {expired
              ? 'Your Starter trial period has concluded. Upgrade via Stripe (UK/Global GBP/USD) or Razorpay (India INR/USD & UPI) below.'
              : onboarding
                ? 'Select Starter (7 days free + refundable ₹1/$1/£1 card verify) or upgrade to Pro/Business via Stripe or Razorpay.'
                : 'Pick a plan below. Pro and Business support Stripe (UK £ GBP, US $ USD, Global Cards) and Razorpay (INR, UPI, Netbanking, Cards).'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden sm:flex items-center rounded-xl border border-white/10 bg-white/[0.04] p-0.5 text-[11px]">
            {(['USD', 'GBP', 'INR'] as CurrencyCode[]).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setDisplayCurrency(c)}
                className={`rounded-lg px-2 py-1 font-mono font-medium transition-colors ${
                  displayCurrency === c ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300'
                }`}
              >
                {c === 'INR' ? '₹ INR' : c === 'GBP' ? '£ GBP' : '$ USD'}
              </button>
            ))}
          </div>
          <div className="hidden sm:flex items-center rounded-xl border border-white/10 bg-white/[0.04] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setCycle('monthly')}
              className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                cycle === 'monthly' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setCycle('annual')}
              className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                cycle === 'annual' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300'
              }`}
            >
              Annual (-20%)
            </button>
          </div>
          {embedded && !expired ? (
            <button onClick={onClose} className="rounded p-1 text-slate-400 hover:text-white" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <ThemeToggle />
              <button
                type="button"
                onClick={signOut}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 text-[11px] font-medium text-slate-300 hover:bg-white/[0.1] hover:text-white"
                title="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Mobile currency + billing cycle toggle */}
      <div className="flex sm:hidden items-center gap-2">
        <div className="flex items-center rounded-xl border border-white/10 bg-white/[0.04] p-0.5 text-[11px]">
          {(['USD', 'GBP', 'INR'] as CurrencyCode[]).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setDisplayCurrency(c)}
              className={`rounded-lg px-2 py-1 font-mono font-medium transition-colors ${
                displayCurrency === c ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300'
              }`}
            >
              {c === 'INR' ? '₹' : c === 'GBP' ? '£' : '$'}
            </button>
          ))}
        </div>
        <div className="flex flex-1 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setCycle('monthly')}
            className={`flex-1 rounded-lg py-1 font-medium transition-colors ${
              cycle === 'monthly' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300'
            }`}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => setCycle('annual')}
            className={`flex-1 rounded-lg py-1 font-medium transition-colors ${
              cycle === 'annual' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300'
            }`}
          >
            Annual (-20%)
          </button>
        </div>
      </div>

      {expired && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-amber-200 animate-in fade-in">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-semibold text-sm text-amber-300">
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0" />
              <span>7-Day Starter Trial Expired</span>
            </div>
            <button
              type="button"
              onClick={signOut}
              className="flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/20 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-400/30 transition-colors"
              title="Sign out and create another account for a fresh 7-day Starter plan"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>Create Another Account</span>
            </button>
          </div>
          <p className="mt-2 text-xs text-amber-200/90 leading-relaxed">
            {hasAdmin
              ? 'Your initial 7-day Starter plan has expired. As an admin account, you can select an upgraded plan below to continue building, or register another account for a fresh Starter plan.'
              : 'Your initial 7-day Starter plan has expired. To create one more Starter plan, please register another account using the button above. Other plans are available for administrative accounts whose username contains "admin" (e.g., "data admin", "admin portal", "admin account").'}
          </p>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      {!plans && !error ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading plans…
        </div>
      ) : plans ? (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{plans.map(card)}</div>

          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full min-w-[560px] border-collapse bg-studio-surface/60">
              <thead>
                <tr className="border-b border-white/10">
                  <th className="px-3 py-2 text-left text-[10px] uppercase tracking-wide text-slate-500">Compare</th>
                  {plans.map((p) => (
                    <th key={p.id} className="px-3 py-2 text-center text-[11px] font-semibold text-slate-200">
                      {p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {compare('Monthly allowance', (p) => (p.monthly_tokens ? `${fmtTokens(p.monthly_tokens)} tokens` : 'Negotiated'))}
                {compare('AI models', (p) => p.models)}
                {compare('AI assistants', (p) => (p.max_agents ? String(p.max_agents) : 'Unlimited'))}
                {compare('Team seats', (p) => (p.max_seats ? String(p.max_seats) : 'Negotiated'))}
                {compare('Use your own AI key', (p) => p.byok)}
                {compare('Long-term memory', (p) => p.persistent_memory)}
                {compare('Roles & permissions', (p) => p.rbac)}
                {compare('Human approvals', (p) => p.human_in_the_loop)}
                {compare('SSO / private deployment', (p) => p.sso_saml || p.private_deployment)}
                {compare('Audit export', (p) => p.audit_export)}
                {compare('SLA', (p) => p.sla)}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {checkoutPlan && (
        <CheckoutModal
          plan={checkoutPlan}
          initialCycle={cycle}
          initialCurrency={displayCurrency}
          onClose={() => setCheckoutPlan(null)}
          onSuccess={() => {
            setCheckoutPlan(null);
            reloadPlans();
            if (embedded) onSelected?.();
            else window.location.reload();
          }}
        />
      )}
    </>
  );

  if (embedded) return content;

  return (
    <div className="min-h-[100dvh] h-[100dvh] w-full overflow-y-auto overflow-x-hidden bg-studio-bg font-sans text-[var(--studio-text)]">
      <div className="mx-auto w-full max-w-5xl space-y-5 sm:space-y-6 px-3 py-6 sm:px-4 sm:py-10">{content}</div>
    </div>
  );
};
