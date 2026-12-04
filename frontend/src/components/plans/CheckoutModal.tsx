import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  CreditCard,
  KeyRound,
  Loader2,
  Lock,
  Receipt,
  ShieldCheck,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  X,
} from 'lucide-react';
import {
  confirmBilling3ds,
  detectCardBrand,
  fmtMoney,
  formatCardNumberInput,
  getBillingConfig,
  submitBillingCheckout,
  tokenizeDemoCardInBrowser,
  type BillingConfig,
  type BillingCycle,
  type BillingMode,
  type BillingTransaction,
  type CheckoutResponse,
  type PlanSummary,
} from '../../services/plans';

interface CheckoutModalProps {
  plan: PlanSummary;
  initialCycle?: BillingCycle;
  onClose: () => void;
  onSuccess: () => void;
}

const TEST_CARD_NUMBERS: Record<string, string> = {
  tok_demo_visa_4242: '4242 4242 4242 4242',
  tok_demo_3ds_3155: '5555 0000 0500 3155',
  tok_demo_decline_0002: '4000 0000 0000 0002',
};

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  plan,
  initialCycle = 'monthly',
  onClose,
  onSuccess,
}) => {
  const [config, setConfig] = useState<BillingConfig | null>(null);
  const [mode, setMode] = useState<BillingMode>('demo');
  const [cycle, setCycle] = useState<BillingCycle>(initialCycle);
  const [selectedPreset, setSelectedPreset] = useState<string>('tok_demo_visa_4242');

  const [cardholderName, setCardholderName] = useState('Avery Sharma');
  const [cardNumber, setCardNumber] = useState('4242 4242 4242 4242');
  const [expiry, setExpiry] = useState('12/29');
  const [cvc, setCvc] = useState('424');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [challenge, setChallenge] = useState<{
    id: string;
    otpHint: string;
    brand: string;
    last4: string;
  } | null>(null);
  const [otpInput, setOtpInput] = useState('123456');
  const [completedTx, setCompletedTx] = useState<BillingTransaction | null>(null);
  const [livePreview, setLivePreview] = useState<CheckoutResponse | null>(null);
  const [enterpriseSent, setEnterpriseSent] = useState(false);

  useEffect(() => {
    getBillingConfig().then((cfg) => {
      if (cfg) {
        setConfig(cfg);
        setMode(cfg.default_mode);
      }
    });
  }, []);

  const isStarterTrial = plan.id === 'starter';
  const priceSpec = config?.plan_pricing?.[plan.id];
  const currency = priceSpec?.currency ?? plan.currency ?? (isStarterTrial ? 'INR' : 'USD');
  const monthlyCents =
    priceSpec?.monthly_cents ??
    plan.monthly_price_cents ??
    (isStarterTrial ? 100 : plan.id === 'business' ? 9900 : 2900);
  const annualCents =
    priceSpec?.annual_cents ??
    plan.annual_price_cents ??
    (isStarterTrial ? 100 : plan.id === 'business' ? 94800 : 27600);
  const amountCents = isStarterTrial ? monthlyCents : cycle === 'annual' ? annualCents : monthlyCents;
  const brand = detectCardBrand(cardNumber);

  const applyPreset = (presetId: string) => {
    setSelectedPreset(presetId);
    setError('');
    const num = TEST_CARD_NUMBERS[presetId] ?? '4242 4242 4242 4242';
    setCardNumber(num);
    const p = config?.demo_cards?.find((c) => c.id === presetId);
    if (p) {
      setExpiry(`${String(p.exp_month).padStart(2, '0')}/${String(p.exp_year).slice(-2)}`);
    } else {
      setExpiry('12/29');
    }
    setCvc('424');
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLivePreview(null);

    if (mode === 'live') {
      setBusy(true);
      try {
        const res = await submitBillingCheckout({
          plan_id: plan.id,
          billing_cycle: isStarterTrial ? 'trial_7d' : cycle,
          billing_mode: 'live',
          card_token: 'psp_hosted_session_init',
          card_brand: 'PSP',
          card_last4: '0000',
          exp_month: 12,
          exp_year: 2029,
          cardholder_name: cardholderName.trim() || 'Subscriber',
        });
        setLivePreview(res);
        window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
      } catch (err: any) {
        setError(err?.message || 'Could not initialize live gateway session.');
      } finally {
        setBusy(false);
      }
      return;
    }

    const tokenized = tokenizeDemoCardInBrowser({
      cardNumber,
      expiry,
      cvc,
      cardholderName,
      presetId: selectedPreset || null,
    });
    if (!tokenized.ok) {
      setError(tokenized.error);
      return;
    }

    setBusy(true);
    try {
      const res = await submitBillingCheckout({
        plan_id: plan.id,
        billing_cycle: isStarterTrial ? 'trial_7d' : cycle,
        billing_mode: 'demo',
        ...tokenized.payload,
      });

      if (res.status === 'requires_action' && res.challenge_id) {
        setChallenge({
          id: res.challenge_id,
          otpHint: res.demo_otp_hint || '123456',
          brand: tokenized.payload.card_brand,
          last4: tokenized.payload.card_last4,
        });
        setOtpInput(res.demo_otp_hint || '123456');
        window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
        return;
      }

      if (res.status === 'succeeded' && res.transaction) {
        setCompletedTx(res.transaction);
        window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
      }
    } catch (err: any) {
      setError(err?.message || 'Card payment failed.');
      window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
    } finally {
      setBusy(false);
    }
  };

  const handle3dsAction = async (action: 'approve' | 'fail') => {
    if (!challenge) return;
    setBusy(true);
    setError('');
    try {
      const res = await confirmBilling3ds(challenge.id, action, otpInput);
      if (res.status === 'succeeded' && res.transaction) {
        setChallenge(null);
        setCompletedTx(res.transaction);
        window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
      }
    } catch (err: any) {
      setChallenge(null);
      setError(err?.message || '3D-Secure verification failed.');
      window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-2.5 sm:p-4 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="relative max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-studio-border bg-studio-card p-4 sm:p-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-400/15 border border-sky-400/30 px-2.5 py-0.5 text-[11px] font-semibold text-sky-300">
                <CreditCard className="h-3 w-3" />
                {plan.id === 'enterprise' ? 'Enterprise Inquiry' : `Subscribe · ${plan.name}`}
              </span>
              {plan.id !== 'enterprise' && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-mono font-semibold uppercase ${
                    mode === 'demo'
                      ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                      : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  }`}
                >
                  {mode === 'demo' ? 'Demo Mode' : 'Live PSP Mode'}
                </span>
              )}
            </div>
            <h3 className="mt-1.5 text-base sm:text-lg font-semibold text-slate-100">
              {plan.id === 'enterprise'
                ? 'Enterprise Custom Plan'
                : completedTx
                  ? 'Subscription Activated'
                  : isStarterTrial
                    ? `${plan.name} (7-Day Trial) — ${fmtMoney(amountCents, currency)} card verify`
                    : `${plan.name} — ${fmtMoney(amountCents, currency)} / ${cycle === 'annual' ? 'year' : 'month'}`}
            </h3>
          </div>
          <button
            type="button"
            onClick={completedTx ? onSuccess : onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="Close checkout"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Enterprise Contact Flow */}
        {plan.id === 'enterprise' ? (
          <div className="mt-4 space-y-4">
            {enterpriseSent ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-200 space-y-2">
                <div className="flex items-center gap-2 font-semibold text-sm text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  Enterprise Request Logged
                </div>
                <p>
                  Custom SSO, private VPC deployment, and dedicated capacity contracts are provisioned via invoice/PO.
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="mt-2 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  Back to Plans
                </button>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-slate-300">
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 font-semibold text-slate-100">
                    <Building2 className="h-4 w-4 text-fuchsia-300" />
                    Included in Enterprise
                  </div>
                  <p className="text-slate-400">
                    Unlimited agents & seats, SAML SSO/SCIM, full audit export, custom SLA, and invoice/wire billing.
                  </p>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-xl border border-white/10 px-3.5 py-2 text-xs text-slate-300 hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnterpriseSent(true)}
                    className="rounded-xl bg-fuchsia-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-fuchsia-300"
                  >
                    Request Custom Quote
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : completedTx ? (
          /* Payment Receipt View */
          <div className="mt-4 space-y-4">
            <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 space-y-3">
              <div className="flex items-center gap-2.5 text-emerald-300">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <div>
                  <div className="text-sm font-semibold">
                    {plan.name} plan is now active
                  </div>
                  <div className="text-[11px] text-emerald-200/80">
                    {completedTx.mode === 'demo'
                      ? 'Simulated Demo Payment — no real card charge occurred.'
                      : 'Verified via Live Payment Gateway.'}
                  </div>
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-black/25 p-3 text-[11px]">
                <div>
                  <dt className="text-slate-400">Invoice</dt>
                  <dd className="font-mono font-semibold text-slate-100">{completedTx.invoice_number}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Amount</dt>
                  <dd className="font-semibold text-slate-100">
                    {fmtMoney(completedTx.amount_cents, completedTx.currency)} ({completedTx.billing_cycle})
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Payment Method</dt>
                  <dd className="text-slate-100">
                    {completedTx.card_brand || 'Card'} •••• {completedTx.card_last4 || '4242'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Status</dt>
                  <dd className="font-semibold uppercase text-emerald-300">{completedTx.status}</dd>
                </div>
              </dl>
            </div>
            <button
              type="button"
              onClick={onSuccess}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-400 py-2.5 text-sm font-semibold text-[#05222E] hover:bg-sky-300 transition-colors"
            >
              <Receipt className="h-4 w-4" />
              Continue with {plan.name}
            </button>
          </div>
        ) : challenge ? (
          /* Bank 3D-Secure / OTP Challenge View */
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-indigo-400/35 bg-indigo-500/10 p-4 space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-indigo-200">
                <ShieldCheck className="h-4 w-4 text-indigo-400" />
                3D-Secure Bank Verification (Demo)
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Confirming charge of <strong>{fmtMoney(amountCents, currency)}</strong> on{' '}
                <strong>{challenge.brand} •••• {challenge.last4}</strong>.
              </p>
              <div className="rounded-lg bg-black/30 px-2.5 py-1.5 font-mono text-[11px] text-indigo-300">
                Demo OTP code: <strong>{challenge.otpHint}</strong>
              </div>
            </div>

            <label className="block text-xs">
              <span className="mb-1 block font-medium text-slate-300">One-Time Passcode (OTP)</span>
              <input
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value)}
                maxLength={6}
                placeholder="123456"
                className="h-10 w-full rounded-xl border border-white/15 bg-studio-surface px-3 font-mono text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </label>

            {error && (
              <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handle3dsAction('fail')}
                className="flex-1 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                Simulate Bank Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handle3dsAction('approve')}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-sky-400 py-2.5 text-xs font-semibold text-[#05222E] hover:bg-sky-300 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Authorize Payment
              </button>
            </div>
          </div>
        ) : (
          /* Main Checkout View (Demo Mode OR Live Mode Preview Switch) */
          <form onSubmit={handlePaySubmit} className="mt-4 space-y-4">
            {/* Lead-Demo Mode Switcher (only shown when server permits dev/staging switching) */}
            {config?.allow_mode_switch && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
                <div className="text-[11px]">
                  <div className="font-semibold text-slate-200">Gateway Mode Switch (Dev/Demo)</div>
                  <div className="text-slate-400">
                    {mode === 'demo'
                      ? 'Using Safe Dummy Card Simulator (no real charges)'
                      : 'Using Standardized PCI-SAQ-A Live PSP Flow'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setLivePreview(null);
                    setMode((m) => (m === 'demo' ? 'live' : 'demo'));
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                    mode === 'demo'
                      ? 'border-amber-400/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                      : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                  }`}
                >
                  {mode === 'demo' ? <ToggleLeft className="h-4 w-4" /> : <ToggleRight className="h-4 w-4" />}
                  <span>{mode === 'demo' ? 'Switch to Live PSP' : 'Switch to Demo'}</span>
                </button>
              </div>
            )}

            {/* Starter 7-Day Trial Banner OR Billing Cycle Switch */}
            {isStarterTrial ? (
              <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
                <div className="font-semibold text-sky-300">First 7 Days Free (₹0 Plan Fee)</div>
                <div className="mt-0.5 text-[11px] text-slate-300">
                  A refundable <strong>{fmtMoney(amountCents, currency)}</strong> verification charge confirms your card before launching the 7-day Starter trial.
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-white/[0.04] p-1 border border-white/10">
                <button
                  type="button"
                  onClick={() => setCycle('monthly')}
                  className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                    cycle === 'monthly' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Monthly · {fmtMoney(monthlyCents, currency)}/mo
                </button>
                <button
                  type="button"
                  onClick={() => setCycle('annual')}
                  className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                    cycle === 'annual' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Annual · {fmtMoney(Math.round(annualCents / 12), currency)}/mo (Save 20%)
                </button>
              </div>
            )}

            {mode === 'demo' ? (
              <>
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    <strong>Demo Billing Simulator:</strong> Do not enter real card details. Digits stay in your browser;
                    only a masked test token (<code className="font-mono">brand + last4</code>) reaches the server.
                  </span>
                </div>

                {/* 1-Click Test Card Scenario Chips */}
                <div>
                  <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                    Test Card Scenarios
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(config?.demo_cards ?? []).map((preset) => {
                      const active = selectedPreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyPreset(preset.id)}
                          title={preset.description}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            active
                              ? 'border-sky-400/60 bg-sky-400/15 text-sky-200'
                              : 'border-white/10 bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                          }`}
                        >
                          {preset.brand} •••• {preset.last4} ·{' '}
                          <span className="opacity-75">
                            {preset.outcome === 'succeeded' ? 'Pass' : preset.outcome === 'requires_action' ? '3DS' : 'Decline'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Card Details Form */}
                <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
                  <label className="block text-xs">
                    <span className="mb-1 block text-[11px] font-medium text-slate-300">Cardholder Name</span>
                    <input
                      value={cardholderName}
                      onChange={(e) => setCardholderName(e.target.value)}
                      required
                      placeholder="Avery Sharma"
                      className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-3 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                    />
                  </label>

                  <label className="block text-xs">
                    <div className="mb-1 flex items-center justify-between text-[11px]">
                      <span className="font-medium text-slate-300">Test Card Number</span>
                      <span className="rounded bg-white/10 px-1.5 py-0.2 font-mono text-[10px] text-sky-300">{brand}</span>
                    </div>
                    <input
                      value={cardNumber}
                      onChange={(e) => {
                        setSelectedPreset('');
                        setCardNumber(formatCardNumberInput(e.target.value));
                      }}
                      inputMode="numeric"
                      autoComplete="off"
                      required
                      placeholder="4242 4242 4242 4242"
                      className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-3 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block text-xs">
                      <span className="mb-1 block text-[11px] font-medium text-slate-300">Expiry (MM/YY)</span>
                      <input
                        value={expiry}
                        onChange={(e) => setExpiry(e.target.value)}
                        maxLength={7}
                        autoComplete="off"
                        required
                        placeholder="12/29"
                        className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-3 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                      />
                    </label>
                    <label className="block text-xs">
                      <span className="mb-1 block text-[11px] font-medium text-slate-300">CVC (test only)</span>
                      <input
                        value={cvc}
                        onChange={(e) => setCvc(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        inputMode="numeric"
                        maxLength={4}
                        autoComplete="off"
                        required
                        placeholder="424"
                        className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-3 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                      />
                    </label>
                  </div>
                </div>
              </>
            ) : (
              /* Live PSP Gateway (PCI-SAQ-A Production View) */
              <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-emerald-300">
                  <Lock className="h-4 w-4 shrink-0" />
                  Hosted PSP Checkout ({config?.psp_provider?.toUpperCase() || 'STRIPE'} · PCI-SAQ-A)
                </div>
                <p className="text-slate-300 leading-relaxed">
                  In Live mode, Tectonic never renders raw HTML inputs for real credit cards. Cards are collected directly
                  inside the PSP&apos;s hosted iframe/Checkout page, and plans unlock only on HMAC-verified webhooks.
                </p>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                    <div className="text-slate-400">PSP API Keys</div>
                    <div className={`font-semibold ${config?.psp_configured ? 'text-emerald-300' : 'text-amber-300'}`}>
                      {config?.psp_configured ? 'Configured ✓' : 'Pending (.env)'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                    <div className="text-slate-400">Webhook HMAC</div>
                    <div className={`font-semibold ${config?.webhook_secret_configured ? 'text-emerald-300' : 'text-sky-300'}`}>
                      {config?.webhook_secret_configured ? 'Active ✓' : 'Endpoint Ready'}
                    </div>
                  </div>
                </div>

                {livePreview && (
                  <div className="rounded-xl border border-sky-400/30 bg-slate-950/80 p-3 space-y-1.5 text-[11px]">
                    <div className="flex items-center gap-1.5 font-semibold text-sky-300">
                      <KeyRound className="h-3.5 w-3.5" />
                      {livePreview.status === 'psp_unconfigured'
                        ? 'Gateway Ready — Awaiting Merchant Keys'
                        : `Session Created: ${livePreview.session_id}`}
                    </div>
                    <p className="text-slate-300">{livePreview.message}</p>
                    {livePreview.checkout_session_preview && (
                      <pre className="mt-1 overflow-x-auto rounded bg-black/50 p-2 font-mono text-[10px] text-slate-300">
                        {JSON.stringify(livePreview.checkout_session_preview, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )}

            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 pt-1">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span>Zero-PAN backend · Audit logged</span>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="flex items-center justify-center gap-2 rounded-xl bg-sky-400 px-5 py-2.5 text-xs sm:text-sm font-semibold text-[#05222E] hover:bg-sky-300 disabled:opacity-50 transition-colors"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                {mode === 'live'
                  ? 'Initialize Live Checkout'
                  : isStarterTrial
                    ? `Verify Card & Pay ${fmtMoney(amountCents, currency)} (Demo)`
                    : `Pay ${fmtMoney(amountCents, currency)} (Demo)`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
