import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  Globe,
  KeyRound,
  Landmark,
  Layers,
  Loader2,
  Lock,
  QrCode,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  Wallet,
  X,
} from 'lucide-react';
import {
  cancelBillingCheckout,
  confirmBilling3ds,
  detectCardBrand,
  failBillingCheckout,
  fmtDateShort,
  fmtMoney,
  formatCardNumberInput,
  formatTransactionMethodLabel,
  getBillingConfig,
  getBillingPreview,
  getBillingTransaction,
  isValidUpiVpa,
  loadRazorpayCheckoutScript,
  submitBillingCheckout,
  submitEnterpriseInquiry,
  tokenizeDemoCardInBrowser,
  verifyRazorpayPayment,
  type BillingConfig,
  type BillingCycle,
  type BillingMode,
  type BillingTransaction,
  type CheckoutQuote,
  type CheckoutResponse,
  type CurrencyCode,
  type PaymentGatewayId,
  type PaymentMethodId,
  type PlanSummary,
} from '../../services/plans';
import { getUser } from '../../services/auth';
import { InvoiceModal } from './InvoiceModal';

interface CheckoutModalProps {
  plan: PlanSummary;
  initialCycle?: BillingCycle;
  initialCurrency?: CurrencyCode;
  onClose: () => void;
  onSuccess: () => void;
}

const TEST_CARD_NUMBERS: Record<string, string> = {
  tok_demo_visa_4242: '4242 4242 4242 4242',
  tok_demo_3ds_3155: '5555 0000 0500 3155',
  tok_demo_decline_0002: '4000 0000 0000 0002',
};

const METHOD_META: Record<PaymentMethodId, { label: string; icon: React.ReactNode }> = {
  all: { label: 'All Razorpay', icon: <Layers className="h-3.5 w-3.5" /> },
  card: { label: 'Cards', icon: <CreditCard className="h-3.5 w-3.5" /> },
  upi: { label: 'UPI / QR', icon: <QrCode className="h-3.5 w-3.5" /> },
  netbanking: { label: 'Netbanking', icon: <Landmark className="h-3.5 w-3.5" /> },
  wallet: { label: 'Wallets', icon: <Wallet className="h-3.5 w-3.5" /> },
  emi: { label: 'EMI', icon: <CalendarClock className="h-3.5 w-3.5" /> },
  paylater: { label: 'Pay Later', icon: <Clock className="h-3.5 w-3.5" /> },
};

const CHALLENGE_TITLES: Record<string, { title: string; subtitle: string }> = {
  '3ds_otp': {
    title: '3D-Secure Bank Verification (Demo)',
    subtitle: 'Enter the demo OTP below to authorize your card transaction.',
  },
  upi_collect: {
    title: 'UPI App Collect Approval (Demo)',
    subtitle: 'Simulating a UPI collect notification sent to your UPI app.',
  },
  netbanking_otp: {
    title: 'Netbanking Two-Factor Auth (Demo)',
    subtitle: 'Confirm your netbanking transaction with the demo bank OTP.',
  },
  wallet_otp: {
    title: 'Wallet Authorization OTP (Demo)',
    subtitle: 'Confirm wallet debit with the demo one-time passcode.',
  },
  emi_otp: {
    title: 'EMI Plan Authorization (Demo)',
    subtitle: 'Authorize your monthly installment plan with the demo OTP.',
  },
  paylater_otp: {
    title: 'Pay Later Credit Verification (Demo)',
    subtitle: 'Approve Pay Later debit with the demo one-time passcode.',
  },
};

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  plan,
  initialCycle = 'monthly',
  initialCurrency = 'INR',
  onClose,
  onSuccess,
}) => {
  const signedIn = getUser();
  const [config, setConfig] = useState<BillingConfig | null>(null);
  const [mode, setMode] = useState<BillingMode>('demo');
  const [gateway, setGateway] = useState<PaymentGatewayId>(initialCurrency === 'GBP' ? 'stripe' : 'razorpay');
  const [cycle, setCycle] = useState<BillingCycle>(initialCycle);
  const [currency, setCurrency] = useState<CurrencyCode>(initialCurrency);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodId>('card');
  const [quote, setQuote] = useState<CheckoutQuote | null>(null);
  const [showInvoice, setShowInvoice] = useState(false);

  // Card demo fields
  const [selectedPreset, setSelectedPreset] = useState<string>('tok_demo_visa_4242');
  const [cardholderName, setCardholderName] = useState(signedIn?.username || 'Avery Sharma');
  const [cardNumber, setCardNumber] = useState('4242 4242 4242 4242');
  const [expiry, setExpiry] = useState('12/29');
  const [cvc, setCvc] = useState('424');

  // UPI / Netbanking / Wallet / EMI / PayLater demo fields
  const [upiVpa, setUpiVpa] = useState('success@razorpay');
  const [bankCode, setBankCode] = useState('HDFC');
  const [walletId, setWalletId] = useState('paytm');
  const [emiMonths, setEmiMonths] = useState(6);
  const [paylaterId, setPaylaterId] = useState('simpl');
  const [demoOutcome, setDemoOutcome] = useState<'succeeded' | 'requires_action' | 'declined'>('succeeded');

  // Live Razorpay prefill & options
  const [customerEmail, setCustomerEmail] = useState(signedIn?.email || '');
  const [customerPhone, setCustomerPhone] = useState('');
  const [autoRenew, setAutoRenew] = useState(true);

  // Enterprise Contact Sales form fields
  const [entName, setEntName] = useState(signedIn?.username || '');
  const [entEmail, setEntEmail] = useState(signedIn?.email || '');
  const [entCompany, setEntCompany] = useState('');
  const [entPhone, setEntPhone] = useState('');
  const [entTeamSize, setEntTeamSize] = useState('10-50');
  const [entNotes, setEntNotes] = useState('');
  const [entId, setEntId] = useState('');

  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [redirectNotice, setRedirectNotice] = useState('');
  const [error, setError] = useState('');
  const [challenge, setChallenge] = useState<{
    id: string;
    type: string;
    otpHint: string;
    label: string;
  } | null>(null);
  const [otpInput, setOtpInput] = useState('123456');
  const [completedTx, setCompletedTx] = useState<BillingTransaction | null>(null);
  const [pendingLiveTx, setPendingLiveTx] = useState<BillingTransaction | null>(null);
  const [livePreview, setLivePreview] = useState<CheckoutResponse | null>(null);
  const [enterpriseSent, setEnterpriseSent] = useState(false);

  useEffect(() => {
    getBillingConfig().then((cfg) => {
      if (cfg) {
        setConfig(cfg);
        setMode(cfg.default_mode);
        const preferredGateway: PaymentGatewayId =
          initialCurrency === 'GBP'
            ? 'stripe'
            : cfg.psp_provider === 'stripe'
              ? 'stripe'
              : 'razorpay';
        setGateway(preferredGateway);
        if (cfg.default_mode === 'live' && preferredGateway === 'razorpay') {
          setPaymentMethod('all');
        }
      }
    });
  }, []);

  const isStarterTrial = plan.id === 'starter';
  const effectiveCurrency: CurrencyCode = currency;

  const handleSelectGateway = (nextGateway: PaymentGatewayId) => {
    setGateway(nextGateway);
    setError('');
    setRedirectNotice('');
    setLivePreview(null);
    if (nextGateway === 'stripe') {
      setPaymentMethod('card');
    } else {
      if (currency === 'GBP') {
        setCurrency('USD');
      }
      if (mode === 'live') {
        setPaymentMethod('all');
      }
    }
  };

  const handleSelectCurrency = (nextCur: CurrencyCode) => {
    setCurrency(nextCur);
    setError('');
    setRedirectNotice('');
    if (nextCur === 'GBP') {
      setGateway('stripe');
      setPaymentMethod('card');
    }
  };

  useEffect(() => {
    if (plan.id === 'enterprise') return;
    getBillingPreview({
      plan_id: plan.id,
      billing_cycle: isStarterTrial ? 'trial_7d' : cycle,
      currency: effectiveCurrency,
      payment_method: paymentMethod === 'all' ? 'card' : paymentMethod,
      auto_renew: autoRenew,
    }).then((q) => {
      if (q) setQuote(q);
    });
  }, [plan.id, isStarterTrial, cycle, effectiveCurrency, paymentMethod, autoRenew]);

  const priceSpec = config?.plan_pricing?.[plan.id];

  const monthlyCents =
    effectiveCurrency === 'INR'
      ? (priceSpec?.inr_monthly_cents ?? (isStarterTrial ? 100 : plan.id === 'business' ? 849900 : 249900))
      : effectiveCurrency === 'GBP'
        ? (priceSpec?.gbp_monthly_cents ?? (isStarterTrial ? 100 : plan.id === 'business' ? 7900 : 2500))
        : (priceSpec?.monthly_cents ?? plan.monthly_price_cents ?? (isStarterTrial ? 100 : plan.id === 'business' ? 9900 : 2900));
  const annualCents =
    effectiveCurrency === 'INR'
      ? (priceSpec?.inr_annual_cents ?? (isStarterTrial ? 100 : plan.id === 'business' ? 8159900 : 2399900))
      : effectiveCurrency === 'GBP'
        ? (priceSpec?.gbp_annual_cents ?? (isStarterTrial ? 100 : plan.id === 'business' ? 75800 : 24000))
        : (priceSpec?.annual_cents ?? plan.annual_price_cents ?? (isStarterTrial ? 100 : plan.id === 'business' ? 94800 : 27600));
  const subtotalFallback = isStarterTrial ? 100 : cycle === 'annual' ? annualCents : monthlyCents;
  const amountCents = quote ? quote.total_cents : subtotalFallback;
  const brand = detectCardBrand(cardNumber);

  const availableMethods: PaymentMethodId[] =
    gateway === 'stripe'
      ? ['card']
      : mode === 'live'
        ? effectiveCurrency === 'INR'
          ? ['all', 'card', 'upi', 'netbanking', 'wallet', 'emi', 'paylater']
          : ['all', 'card']
        : effectiveCurrency === 'INR'
          ? ['card', 'upi', 'netbanking', 'wallet', 'emi', 'paylater']
          : ['card'];

  useEffect(() => {
    if (!availableMethods.includes(paymentMethod)) {
      setPaymentMethod(availableMethods[0]);
    }
  }, [mode, gateway, effectiveCurrency]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleModeToggle = () => {
    setError('');
    setStatusNote('');
    setRedirectNotice('');
    setLivePreview(null);
    setPendingLiveTx(null);
    setMode((m) => {
      const next = m === 'demo' ? 'live' : 'demo';
      if (next === 'live' && gateway === 'razorpay') {
        setPaymentMethod('all');
      } else if (paymentMethod === 'all' || gateway === 'stripe') {
        setPaymentMethod('card');
      }
      return next;
    });
  };

  const applyCardPreset = (presetId: string) => {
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

  const handleCheckPendingStatus = async () => {
    if (!pendingLiveTx) return;
    setBusy(true);
    setError('');
    try {
      const res = await getBillingTransaction(pendingLiveTx.id);
      if (res?.transaction?.status === 'succeeded') {
        setPendingLiveTx(null);
        setCompletedTx(res.transaction);
        window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
      } else if (res?.transaction?.status === 'declined') {
        setPendingLiveTx(null);
        setError(res.transaction.failure_message || 'Payment failed or was declined.');
      } else {
        setStatusNote('Payment is still awaiting confirmation from Razorpay. Try again in a few seconds.');
      }
    } finally {
      setBusy(false);
    }
  };

  const launchRazorpayModal = async (res: CheckoutResponse) => {
    const rzp = res.razorpay;
    if (!rzp || !res.tx_id) return;

    setStatusNote('Loading Razorpay Secure Checkout…');
    await loadRazorpayCheckoutScript();
    const RazorpayCtor = (window as any).Razorpay;
    if (!RazorpayCtor) {
      throw new Error('Razorpay Checkout SDK could not be initialized.');
    }

    const txId = res.tx_id;
    let settled = false;

    const options: Record<string, any> = {
      key: rzp.key_id,
      amount: rzp.amount,
      currency: rzp.currency,
      name: rzp.name,
      description: rzp.description,
      prefill: rzp.prefill,
      notes: rzp.notes,
      theme: { color: '#38bdf8' },
      handler: async (response: {
        razorpay_payment_id: string;
        razorpay_order_id?: string;
        razorpay_subscription_id?: string;
        razorpay_signature: string;
      }) => {
        settled = true;
        setBusy(true);
        setStatusNote('Verifying Razorpay payment signature on server…');
        setError('');
        try {
          const verified = await verifyRazorpayPayment({
            tx_id: txId,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_subscription_id: response.razorpay_subscription_id,
            razorpay_signature: response.razorpay_signature,
          });
          setStatusNote('');
          setPendingLiveTx(null);
          if (verified.transaction) {
            setCompletedTx(verified.transaction);
          }
          window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
        } catch (err: any) {
          setStatusNote('');
          setError(err?.message || 'Could not verify payment. Click "Check Payment Status" below.');
        } finally {
          setBusy(false);
        }
      },
      modal: {
        ondismiss: async () => {
          if (settled) return;
          setBusy(false);
          setStatusNote('');
          await cancelBillingCheckout(txId, 'User closed Razorpay checkout window.');
          setError('Razorpay checkout was closed before payment completed. You can retry anytime.');
          window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
        },
      },
    };

    if (rzp.subscription_id) {
      options.subscription_id = rzp.subscription_id;
    } else if (rzp.order_id) {
      options.order_id = rzp.order_id;
    }

    const instance = new RazorpayCtor(options);
    instance.on('payment.failed', async (resp: any) => {
      settled = true;
      const errObj = resp?.error ?? {};
      await failBillingCheckout(txId, {
        code: errObj.code,
        description: errObj.description,
        reason: errObj.reason,
        razorpay_payment_id: errObj?.metadata?.payment_id,
      });
      setBusy(false);
      setStatusNote('');
      setError(errObj.description || errObj.reason || 'Razorpay payment failed.');
      window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
    });

    setStatusNote('');
    instance.open();
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setStatusNote('');
    setLivePreview(null);
    setPendingLiveTx(null);

    if (mode === 'live') {
      setBusy(true);
      try {
        const res = await submitBillingCheckout({
          plan_id: plan.id,
          billing_cycle: isStarterTrial ? 'trial_7d' : cycle,
          billing_mode: 'live',
          provider: gateway,
          payment_method: paymentMethod,
          currency: effectiveCurrency,
          cardholder_name: cardholderName.trim() || signedIn?.username || 'Subscriber',
          customer_email: customerEmail.trim(),
          customer_phone: customerPhone.trim(),
          auto_renew: autoRenew,
          return_origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        });

        if (res.status === 'redirect_demo' || res.redirect_to_demo) {
          setMode('demo');
          setPaymentMethod((m) => (m === 'all' ? 'card' : m));
          setRedirectNotice(
            res.message ||
              `${gateway === 'stripe' ? 'Stripe' : 'Razorpay'} API keys are not set yet — redirected to Demo payment check so you can preview tax, proration, tokenization & invoice.`,
          );
          setBusy(false);
          return;
        }

        if (res.status === 'psp_unconfigured') {
          setLivePreview(res);
          setBusy(false);
          return;
        }

        if (res.provider === 'razorpay' && res.razorpay) {
          if (res.transaction) setPendingLiveTx(res.transaction);
          await launchRazorpayModal(res);
          setBusy(false);
          return;
        }

        if (res.provider === 'stripe' && res.stripe) {
          if (res.transaction) setPendingLiveTx(res.transaction);
          if (res.stripe.checkout_url && typeof window !== 'undefined') {
            setStatusNote('Redirecting to Stripe Secure Checkout…');
            window.location.assign(res.stripe.checkout_url);
            return;
          }
          setLivePreview(res);
          setBusy(false);
          return;
        }

        setLivePreview(res);
        window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
      } catch (err: any) {
        setError(err?.message || `Could not initialize live ${gateway === 'stripe' ? 'Stripe' : 'Razorpay'} checkout.`);
      } finally {
        setBusy(false);
      }
      return;
    }

    // Demo mode across all payment methods
    let extraPayload: Record<string, any> = {
      provider: gateway,
      payment_method: paymentMethod,
      currency: effectiveCurrency,
      cardholder_name: cardholderName.trim() || 'Demo Subscriber',
      demo_outcome: demoOutcome,
    };

    if (paymentMethod === 'card') {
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
      extraPayload = { ...extraPayload, ...tokenized.payload };
    } else if (paymentMethod === 'upi') {
      if (!isValidUpiVpa(upiVpa)) {
        setError('Enter a valid UPI ID (for example: success@razorpay or name@okaxis).');
        return;
      }
      extraPayload.upi_vpa = upiVpa.trim();
    } else if (paymentMethod === 'netbanking') {
      extraPayload.bank_code = bankCode;
    } else if (paymentMethod === 'wallet') {
      extraPayload.wallet_id = walletId;
    } else if (paymentMethod === 'emi') {
      extraPayload.emi_months = emiMonths;
      extraPayload.card_brand = 'Visa';
      extraPayload.card_last4 = '4242';
    } else if (paymentMethod === 'paylater') {
      extraPayload.paylater_id = paylaterId;
    }

    setBusy(true);
    try {
      const res = await submitBillingCheckout({
        plan_id: plan.id,
        billing_cycle: isStarterTrial ? 'trial_7d' : cycle,
        billing_mode: 'demo',
        customer_email: customerEmail.trim(),
        auto_renew: autoRenew,
        ...extraPayload,
      });

      if (res.status === 'requires_action' && res.challenge_id) {
        setChallenge({
          id: res.challenge_id,
          type: res.challenge_type || '3ds_otp',
          otpHint: res.demo_otp_hint || '123456',
          label: res.transaction ? formatTransactionMethodLabel(res.transaction) : paymentMethod.toUpperCase(),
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
      setError(err?.message || 'Demo payment failed.');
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
      setError(err?.message || 'Verification failed.');
      window.dispatchEvent(new CustomEvent('tectonic:billing-updated'));
    } finally {
      setBusy(false);
    }
  };

  const selectedEmiSpec = (config?.emi_tenures ?? [
    { months: 3, label: '3 months (No-Cost Demo)', annual_rate_pct: 0 },
    { months: 6, label: '6 months (12% p.a.)', annual_rate_pct: 12 },
    { months: 9, label: '9 months (14% p.a.)', annual_rate_pct: 14 },
    { months: 12, label: '12 months (15% p.a.)', annual_rate_pct: 15 },
  ]).find((t) => t.months === emiMonths);
  const emiMonthlyCents = selectedEmiSpec
    ? Math.round(
        (amountCents * (1 + (selectedEmiSpec.annual_rate_pct / 100) * (emiMonths / 12))) / emiMonths,
      )
    : Math.round(amountCents / emiMonths);

  const challengeCopy = CHALLENGE_TITLES[challenge?.type ?? '3ds_otp'] ?? CHALLENGE_TITLES['3ds_otp'];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-2.5 sm:p-4 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="relative max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-2xl border border-studio-border bg-studio-card p-4 sm:p-6 shadow-2xl">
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
                  {mode === 'demo'
                    ? 'Demo Mode'
                    : gateway === 'stripe'
                      ? `Stripe ${config?.stripe_mode === 'live' ? 'Live' : 'Gateway'}`
                      : `Razorpay ${config?.razorpay_mode === 'live' ? 'Live' : 'Gateway'}`}
                </span>
              )}
            </div>
            <h3 className="mt-1.5 text-base sm:text-lg font-semibold text-slate-100">
              {plan.id === 'enterprise'
                ? 'Enterprise Custom Plan'
                : completedTx
                  ? 'Subscription Activated'
                  : isStarterTrial
                    ? `${plan.name} (7-Day Trial) — ${fmtMoney(amountCents, effectiveCurrency)} verify`
                    : `${plan.name} — ${fmtMoney(amountCents, effectiveCurrency)} / ${cycle === 'annual' ? 'year' : 'month'}`}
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

        {/* Enterprise Contact Form (stored in SQLite enterprise_inquiries) */}
        {plan.id === 'enterprise' ? (
          <div className="mt-4 space-y-4">
            {enterpriseSent ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-200 space-y-2">
                <div className="flex items-center gap-2 font-semibold text-sm text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  Inquiry Submitted
                </div>
                <p>
                  Thank you! Your request has been saved{entId ? ` (Ref: ${entId})` : ''}. Someone from our team will reach out to you within <strong>48 hours</strong>.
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
              <form
                onSubmit={async (ev) => {
                  ev.preventDefault();
                  setError('');
                  setBusy(true);
                  try {
                    const out = await submitEnterpriseInquiry({
                      full_name: entName.trim(),
                      work_email: entEmail.trim(),
                      company_name: entCompany.trim(),
                      phone: entPhone.trim(),
                      team_size: entTeamSize,
                      notes: entNotes.trim(),
                    });
                    setEntId(out.inquiry?.id || '');
                    setEnterpriseSent(true);
                  } catch (err: any) {
                    setError(err?.message || 'Could not submit inquiry.');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="space-y-3 text-xs text-slate-300"
              >
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-1">
                  <div className="flex items-center gap-2 font-semibold text-slate-100">
                    <Building2 className="h-4 w-4 text-fuchsia-300" />
                    Contact Enterprise Sales
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Unlimited agents &amp; seats, SAML SSO/SCIM, private VPC deployment, custom SLA &amp; invoice/PO billing.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-slate-300">Full Name *</span>
                    <input
                      required
                      value={entName}
                      onChange={(e) => setEntName(e.target.value)}
                      placeholder="Alex Verma"
                      className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-2.5 text-xs text-slate-100 focus:border-fuchsia-400 focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-slate-300">Work Email *</span>
                    <input
                      type="email"
                      required
                      value={entEmail}
                      onChange={(e) => setEntEmail(e.target.value)}
                      placeholder="alex@company.com"
                      className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-2.5 text-xs text-slate-100 focus:border-fuchsia-400 focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-slate-300">Company Name *</span>
                    <input
                      required
                      value={entCompany}
                      onChange={(e) => setEntCompany(e.target.value)}
                      placeholder="Acme Labs"
                      className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-2.5 text-xs text-slate-100 focus:border-fuchsia-400 focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-slate-300">Team Size / Phone</span>
                    <div className="flex gap-1.5">
                      <select
                        value={entTeamSize}
                        onChange={(e) => setEntTeamSize(e.target.value)}
                        className="h-9 w-24 rounded-lg border border-white/10 bg-studio-surface px-2 text-xs text-slate-100"
                      >
                        {['10-50', '50-200', '200-1000', '1000+'].map((sz) => (
                          <option key={sz} value={sz}>{sz}</option>
                        ))}
                      </select>
                      <input
                        value={entPhone}
                        onChange={(e) => setEntPhone(e.target.value)}
                        placeholder="+91 / Phone"
                        className="h-9 flex-1 min-w-0 rounded-lg border border-white/10 bg-studio-surface px-2.5 text-xs text-slate-100 focus:border-fuchsia-400 focus:outline-none"
                      />
                    </div>
                  </label>
                </div>

                <label className="block">
                  <span className="mb-1 block text-[11px] text-slate-300">Requirements (optional)</span>
                  <textarea
                    rows={2}
                    value={entNotes}
                    onChange={(e) => setEntNotes(e.target.value)}
                    placeholder="Private VPC, SSO/SCIM, compliance, estimated monthly volume…"
                    className="w-full resize-none rounded-lg border border-white/10 bg-studio-surface p-2.5 text-xs text-slate-100 focus:border-fuchsia-400 focus:outline-none"
                  />
                </label>

                {error && (
                  <div role="alert" className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    {error}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-xl border border-white/10 px-3.5 py-2 text-xs text-slate-300 hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 rounded-xl bg-fuchsia-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-fuchsia-300 disabled:opacity-50"
                  >
                    {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Submit Request
                  </button>
                </div>
              </form>
            )}
          </div>
        ) : completedTx ? (
          /* Payment Receipt View */
          <div className="mt-4 space-y-4">
            <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 space-y-3">
              <div className="flex items-center gap-2.5 text-emerald-300">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <div>
                  <div className="text-sm font-semibold">{plan.name} plan is now active</div>
                  <div className="text-[11px] text-emerald-200/80">
                    {isStarterTrial
                      ? `Tokenization verify (${fmtMoney(completedTx.amount_cents, completedTx.currency)}) completed & auto-refunded.`
                      : completedTx.mode === 'demo'
                        ? 'Simulated Demo Payment — no real charge occurred.'
                        : completedTx.provider === 'stripe'
                          ? 'Verified via Stripe Checkout & HMAC.'
                          : 'Cryptographically verified via Razorpay & HMAC.'}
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
                  <dd className="text-slate-100">{formatTransactionMethodLabel(completedTx)}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">
                    {isStarterTrial ? 'Trial Ends' : 'Next Renewal'}
                  </dt>
                  <dd className="text-slate-100">
                    {fmtDateShort(
                      ((completedTx.method_details as any)?.invoice?.next_renewal_at as number | undefined) ??
                        completedTx.created_at + (isStarterTrial ? 7 : completedTx.billing_cycle === 'annual' ? 365 : 30) * 86400,
                    )}
                  </dd>
                </div>
                {completedTx.psp_payment_id && (
                  <div className="col-span-2">
                    <dt className="text-slate-400">Razorpay Payment ID</dt>
                    <dd className="font-mono text-slate-200">{completedTx.psp_payment_id}</dd>
                  </div>
                )}
              </dl>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={() => setShowInvoice(true)}
                className="flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-100 hover:bg-white/[0.12] transition-colors"
              >
                <FileText className="h-4 w-4 text-sky-400" />
                View Full Tax Invoice
              </button>
              <button
                type="button"
                onClick={onSuccess}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-sky-400 py-2.5 text-xs sm:text-sm font-semibold text-[#05222E] hover:bg-sky-300 transition-colors"
              >
                <Receipt className="h-4 w-4" />
                Continue with {plan.name}
              </button>
            </div>
          </div>
        ) : challenge ? (
          /* Demo Challenge / OTP / UPI Collect Approval View */
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-indigo-400/35 bg-indigo-500/10 p-4 space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-indigo-200">
                <ShieldCheck className="h-4 w-4 text-indigo-400" />
                {challengeCopy.title}
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Confirming charge of <strong>{fmtMoney(amountCents, effectiveCurrency)}</strong> via{' '}
                <strong>{challenge.label}</strong>. {challengeCopy.subtitle}
              </p>
              <div className="rounded-lg bg-black/30 px-2.5 py-1.5 font-mono text-[11px] text-indigo-300">
                Demo OTP / Approval Code: <strong>{challenge.otpHint}</strong>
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
                Simulate Decline / Cancel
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
          /* Main Checkout Form */
          <form onSubmit={handlePaySubmit} className="mt-4 space-y-4">
            {/* Demo ↔ Live Razorpay Mode Switcher */}
            {config?.allow_mode_switch && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
                <div className="text-[11px]">
                  <div className="font-semibold text-slate-200">Gateway Mode Switch (Dev/Demo)</div>
                  <div className="text-slate-400">
                    {mode === 'demo'
                      ? `Safe Dummy Simulator for ${gateway === 'stripe' ? 'Stripe' : 'Razorpay'} (no real charges)`
                      : gateway === 'stripe'
                        ? 'Actual Stripe Checkout (UK GBP £, Global USD/INR Cards)'
                        : 'Actual Razorpay Checkout (Cards, UPI, Netbanking, Wallets, EMI, Pay Later)'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleModeToggle}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                    mode === 'demo'
                      ? 'border-amber-400/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                      : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                  }`}
                >
                  {mode === 'demo' ? <ToggleLeft className="h-4 w-4" /> : <ToggleRight className="h-4 w-4" />}
                  <span>{mode === 'demo' ? `Switch to Live ${gateway === 'stripe' ? 'Stripe' : 'Razorpay'}` : 'Switch to Demo'}</span>
                </button>
              </div>
            )}

            {/* Starter Banner OR Billing Cycle + Currency Selector */}
            {isStarterTrial ? (
              <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-sky-300">
                    First 7 Days Free ({effectiveCurrency === 'INR' ? '₹0' : effectiveCurrency === 'GBP' ? '£0' : '$0'} Plan Fee)
                  </div>
                  <div className="flex items-center gap-1 rounded-lg bg-black/30 p-0.5">
                    {(['INR', 'USD', 'GBP'] as CurrencyCode[]).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => handleSelectCurrency(c)}
                        className={`rounded-md px-2 py-0.5 font-mono text-[10.5px] font-semibold transition-colors ${
                          effectiveCurrency === c ? 'bg-sky-400 text-[#05222E]' : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {c === 'INR' ? '₹ INR' : c === 'GBP' ? '£ GBP' : '$ USD'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="text-[11px] text-slate-300">
                  A <strong>{fmtMoney(amountCents, effectiveCurrency)}</strong> card/UPI tokenization hold is charged &amp;{' '}
                  <strong className="text-emerald-300">auto-refunded immediately</strong> after verification.
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-white/[0.04] p-1 border border-white/10">
                  <button
                    type="button"
                    onClick={() => setCycle('monthly')}
                    className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                      cycle === 'monthly' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Monthly · {fmtMoney(monthlyCents, effectiveCurrency)}/mo
                  </button>
                  <button
                    type="button"
                    onClick={() => setCycle('annual')}
                    className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                      cycle === 'annual' ? 'bg-sky-400 text-[#05222E] font-semibold' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Annual · {fmtMoney(Math.round(annualCents / 12), effectiveCurrency)}/mo (-20%)
                  </button>
                </div>

                {/* Currency Toggle */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-1.5 text-[11px]">
                  <span className="text-slate-400">
                    Currency{' '}
                    <span className="text-slate-500">
                      (UK £ GBP via Stripe · ₹ INR for UPI/Netbanking)
                    </span>
                  </span>
                  <div className="flex items-center gap-1 rounded-lg bg-black/30 p-0.5">
                    {(['INR', 'USD', 'GBP'] as CurrencyCode[]).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => handleSelectCurrency(c)}
                        className={`rounded-md px-2 py-0.5 font-mono text-[10.5px] font-semibold transition-colors ${
                          effectiveCurrency === c
                            ? 'bg-sky-400 text-[#05222E]'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {c === 'INR' ? '₹ INR' : c === 'GBP' ? '£ GBP' : '$ USD'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Payment Gateway Selector: Razorpay vs Stripe */}
            <div>
              <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                Choose Payment Gateway
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(['razorpay', 'stripe'] as PaymentGatewayId[]).map((gw) => {
                  const active = gateway === gw;
                  const gwSpec = config?.gateways?.[gw];
                  const isStripe = gw === 'stripe';
                  return (
                    <button
                      key={gw}
                      type="button"
                      onClick={() => handleSelectGateway(gw)}
                      className={`rounded-xl border p-2.5 text-left transition-colors ${
                        active
                          ? 'border-sky-400/70 bg-sky-400/15 text-slate-100'
                          : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                          {isStripe ? <Globe className="h-3.5 w-3.5 text-indigo-300" /> : <CreditCard className="h-3.5 w-3.5 text-sky-300" />}
                          {isStripe ? 'Stripe (UK & Global)' : 'Razorpay (India & USD)'}
                        </span>
                        <span className={`rounded-full px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                          gwSpec?.configured ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-slate-400'
                        }`}>
                          {gwSpec?.configured ? (gwSpec.mode === 'live' ? 'Live' : 'Test ✓') : 'Demo Ready'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-slate-400">
                        {isStripe
                          ? 'GBP (£), USD ($), INR (₹) · UK/Global Cards & Stripe Checkout'
                          : 'INR (₹), USD ($) · Cards, UPI, Netbanking, Wallets & EMI'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Redirect notice if Live Razorpay fell back to Demo */}
            {redirectNotice && (
              <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                {redirectNotice}
              </div>
            )}

            {/* Itemized Quote Breakdown: Annual Discount, Upgrade/Downgrade Proration, Tax & Auto-Renewal */}
            {quote && (
              <div className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between text-slate-300">
                  <span>
                    {isStarterTrial
                      ? '7-Day Starter Trial Fee'
                      : `${plan.name} (${cycle === 'annual' ? '12 months' : '1 month'})`}
                  </span>
                  <span className="font-mono">{fmtMoney(quote.base_cents, effectiveCurrency)}</span>
                </div>
                {quote.annual_discount_cents > 0 && (
                  <div className="flex items-center justify-between text-emerald-300">
                    <span>Annual Discount (-{quote.annual_discount_pct}%)</span>
                    <span className="font-mono">−{fmtMoney(quote.annual_discount_cents, effectiveCurrency)}</span>
                  </div>
                )}
                {quote.proration_credit_cents > 0 && (
                  <div className="flex items-center justify-between text-emerald-300 capitalize">
                    <span>{quote.change_type} Proration Credit ({quote.previous_plan_id})</span>
                    <span className="font-mono">−{fmtMoney(quote.proration_credit_cents, effectiveCurrency)}</span>
                  </div>
                )}
                {quote.verification_fee_cents > 0 && (
                  <div className="flex items-center justify-between text-amber-200">
                    <span>Card Tokenization Hold (Auto-Refunded)</span>
                    <span className="font-mono">{fmtMoney(quote.verification_fee_cents, effectiveCurrency)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-slate-400">
                  <span>{quote.tax_label}</span>
                  <span className="font-mono">{fmtMoney(quote.tax_cents, effectiveCurrency)}</span>
                </div>
                <div className="flex items-center justify-between border-t border-white/10 pt-1.5 font-semibold text-slate-100">
                  <span>{isStarterTrial ? 'Due Today (Refundable Verify)' : 'Total Due Today'}</span>
                  <span className="font-mono text-xs">{fmtMoney(quote.total_cents, effectiveCurrency)}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10.5px] text-slate-400">
                  <span>
                    {isStarterTrial
                      ? `Trial ends ${fmtDateShort(quote.next_renewal_at)}`
                      : autoRenew
                        ? `Auto-renews on ${fmtDateShort(quote.next_renewal_at)}`
                        : `Active until ${fmtDateShort(quote.next_renewal_at)} (no auto-renew)`}
                  </span>
                  {!isStarterTrial && (
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                      <input
                        type="checkbox"
                        checked={autoRenew}
                        onChange={(e) => setAutoRenew(e.target.checked)}
                        className="rounded border-white/20 bg-studio-surface text-sky-400"
                      />
                      <span>Auto-renew</span>
                    </label>
                  )}
                </div>
              </div>
            )}

                {/* Payment Method Tabs */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                <span>Payment Method</span>
                {gateway === 'stripe' ? (
                  <span className="text-[10px] font-normal normal-case text-indigo-300/90">
                    UK &amp; Global Cards / Apple &amp; Google Pay via Stripe
                  </span>
                ) : effectiveCurrency === 'USD' ? (
                  <span className="text-[10px] font-normal normal-case text-amber-300/90">
                    Switch to INR for UPI, Netbanking, Wallets, EMI &amp; Pay Later
                  </span>
                ) : null}
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
                {availableMethods.map((mId) => {
                  const meta = METHOD_META[mId];
                  const active = paymentMethod === mId;
                  return (
                    <button
                      key={mId}
                      type="button"
                      onClick={() => {
                        setPaymentMethod(mId);
                        setError('');
                      }}
                      className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11px] font-medium transition-colors ${
                        active
                          ? 'border-sky-400/70 bg-sky-400/15 text-sky-200'
                          : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.08]'
                      }`}
                    >
                      {meta.icon}
                      <span className="truncate">{meta.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {mode === 'demo' ? (
              <>
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    <strong>Demo Billing Simulator:</strong> Safe synthetic simulation for{' '}
                    <strong>{METHOD_META[paymentMethod].label}</strong>. No real charges or credentials leave your browser.
                  </span>
                </div>

                {paymentMethod === 'card' && (
                  <>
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
                              onClick={() => applyCardPreset(preset.id)}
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
                )}

                {paymentMethod === 'upi' && (
                  <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
                    <div>
                      <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                        Test UPI Scenarios
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(config?.demo_upi_presets ?? [
                          { id: 'upi_demo_success', vpa: 'success@razorpay', label: 'success@razorpay · Instant', outcome: 'succeeded', description: '' },
                          { id: 'upi_demo_collect', vpa: 'collect@razorpay', label: 'collect@razorpay · Approve', outcome: 'requires_action', description: '' },
                          { id: 'upi_demo_fail', vpa: 'fail@razorpay', label: 'fail@razorpay · Decline', outcome: 'declined', description: '' },
                        ]).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => {
                              setUpiVpa(p.vpa);
                              setDemoOutcome(p.outcome);
                              setError('');
                            }}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              upiVpa === p.vpa
                                ? 'border-sky-400/60 bg-sky-400/15 text-sky-200'
                                : 'border-white/10 bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                            }`}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="block text-xs">
                      <span className="mb-1 block text-[11px] font-medium text-slate-300">UPI ID / VPA</span>
                      <input
                        value={upiVpa}
                        onChange={(e) => setUpiVpa(e.target.value)}
                        required
                        placeholder="yourname@okaxis"
                        className="h-9 w-full rounded-lg border border-white/10 bg-studio-surface px-3 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                      />
                    </label>
                    <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] text-slate-300">
                      <Smartphone className="h-4 w-4 text-sky-400 shrink-0" />
                      <span>Works with GPay, PhonePe, Paytm &amp; BHIM. Masked VPA only is recorded.</span>
                    </div>
                  </div>
                )}

                {paymentMethod === 'netbanking' && (
                  <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
                    <label className="block text-xs">
                      <span className="mb-1 block text-[11px] font-medium text-slate-300">Select Bank</span>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                        {(config?.netbanking_banks ?? [
                          { code: 'HDFC', name: 'HDFC Bank' },
                          { code: 'ICIC', name: 'ICICI Bank' },
                          { code: 'SBIN', name: 'State Bank of India' },
                          { code: 'UTIB', name: 'Axis Bank' },
                          { code: 'KKBK', name: 'Kotak Mahindra Bank' },
                          { code: 'YESB', name: 'Yes Bank' },
                        ]).map((b) => (
                          <button
                            key={b.code}
                            type="button"
                            onClick={() => setBankCode(b.code)}
                            className={`rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors ${
                              bankCode === b.code
                                ? 'border-sky-400/60 bg-sky-400/15 text-sky-200 font-semibold'
                                : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                            }`}
                          >
                            <div className="font-mono text-[10px] text-slate-400">{b.code}</div>
                            <div className="truncate">{b.name}</div>
                          </button>
                        ))}
                      </div>
                    </label>
                  </div>
                )}

                {paymentMethod === 'wallet' && (
                  <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
                    <div className="text-[11px] font-medium text-slate-300">Select Wallet Provider</div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                      {(config?.wallet_providers ?? [
                        { id: 'paytm', name: 'Paytm' },
                        { id: 'phonepe', name: 'PhonePe' },
                        { id: 'amazonpay', name: 'Amazon Pay' },
                        { id: 'mobikwik', name: 'MobiKwik' },
                        { id: 'freecharge', name: 'Freecharge' },
                      ]).map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => setWalletId(w.id)}
                          className={`rounded-lg border px-3 py-2 text-left text-[11px] font-medium transition-colors ${
                            walletId === w.id
                              ? 'border-sky-400/60 bg-sky-400/15 text-sky-200'
                              : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                          }`}
                        >
                          {w.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {paymentMethod === 'emi' && (
                  <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
                    <div className="text-[11px] font-medium text-slate-300">Select EMI Tenure</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(config?.emi_tenures ?? [
                        { months: 3, label: '3 months (No-Cost Demo)', annual_rate_pct: 0 },
                        { months: 6, label: '6 months (12% p.a.)', annual_rate_pct: 12 },
                        { months: 9, label: '9 months (14% p.a.)', annual_rate_pct: 14 },
                        { months: 12, label: '12 months (15% p.a.)', annual_rate_pct: 15 },
                      ]).map((t) => (
                        <button
                          key={t.months}
                          type="button"
                          onClick={() => setEmiMonths(t.months)}
                          className={`rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors ${
                            emiMonths === t.months
                              ? 'border-sky-400/60 bg-sky-400/15 text-sky-200 font-semibold'
                              : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                    <div className="rounded-lg bg-white/[0.04] px-3 py-2 text-[11px] text-slate-300">
                      Estimated installment: <strong className="text-sky-300">{fmtMoney(emiMonthlyCents, effectiveCurrency)}/mo</strong> for {emiMonths} months
                    </div>
                  </div>
                )}

                {paymentMethod === 'paylater' && (
                  <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
                    <div className="text-[11px] font-medium text-slate-300">Select Pay Later Provider</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(config?.paylater_providers ?? [
                        { id: 'simpl', name: 'Simpl' },
                        { id: 'lazypay', name: 'LazyPay' },
                        { id: 'icic', name: 'ICICI PayLater' },
                        { id: 'hdfc', name: 'HDFC FlexiPay' },
                      ]).map((pl) => (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => setPaylaterId(pl.id)}
                          className={`rounded-lg border px-3 py-2 text-left text-[11px] font-medium transition-colors ${
                            paylaterId === pl.id
                              ? 'border-sky-400/60 bg-sky-400/15 text-sky-200'
                              : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                          }`}
                        >
                          {pl.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {paymentMethod !== 'card' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2 text-[11px]">
                    <span className="text-slate-400">Simulated Gateway Outcome</span>
                    <div className="flex gap-1">
                      {([
                        ['succeeded', 'Pass'],
                        ['requires_action', 'OTP / Approve'],
                        ['declined', 'Decline'],
                      ] as const).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setDemoOutcome(val)}
                          className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium ${
                            demoOutcome === val
                              ? 'bg-sky-400 text-[#05222E] font-semibold'
                              : 'bg-white/[0.05] text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              /* Live Gateway View (Stripe or Razorpay) */
              <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-emerald-300">
                  <Lock className="h-4 w-4 shrink-0" />
                  {gateway === 'stripe'
                    ? 'Stripe Hosted Checkout (UK, US & Global · PCI-SAQ-A)'
                    : 'Razorpay Standard Checkout (PCI-SAQ-A)'}
                </div>
                <p className="text-slate-300 leading-relaxed">
                  {gateway === 'stripe' ? (
                    <>
                      Tectonic creates a server-signed Stripe Checkout Session for{' '}
                      <strong>{fmtMoney(amountCents, effectiveCurrency)}</strong> supporting{' '}
                      <strong>UK Debit/Credit Cards, Global Cards &amp; Wallets</strong>. Payment unlocks after server session +{' '}
                      <code className="font-mono">Stripe-Signature</code> webhook verification.
                    </>
                  ) : (
                    <>
                      Tectonic creates a server-signed Razorpay Order for{' '}
                      <strong>{fmtMoney(amountCents, effectiveCurrency)}</strong> and opens Razorpay&apos;s official checkout window supporting{' '}
                      <strong>Cards, UPI, Netbanking, Wallets, EMI &amp; Pay Later</strong>. Payment activates only after HMAC signature + Razorpay API capture verification.
                    </>
                  )}
                </p>

                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                    <div className="text-slate-400">{gateway === 'stripe' ? 'Stripe Keys' : 'Razorpay Keys'}</div>
                    <div className={`font-semibold ${config?.gateways?.[gateway]?.configured ? 'text-emerald-300' : 'text-amber-300'}`}>
                      {config?.gateways?.[gateway]?.configured
                        ? `Configured (${config.gateways[gateway].mode === 'live' ? 'Live' : 'Test'}) ✓`
                        : 'Pending (.env)'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                    <div className="text-slate-400">Webhook HMAC</div>
                    <div className={`font-semibold ${config?.gateways?.[gateway]?.webhook_configured ? 'text-emerald-300' : 'text-amber-300'}`}>
                      {config?.gateways?.[gateway]?.webhook_configured ? 'Active ✓' : 'Pending (.env)'}
                    </div>
                  </div>
                </div>

                {/* Customer Prefill (helps UPI/Cards/Wallets auto-fill in Razorpay modal) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <label className="block text-[11px]">
                    <span className="mb-1 block text-slate-300">Receipt Email</span>
                    <input
                      type="email"
                      value={customerEmail}
                      onChange={(e) => setCustomerEmail(e.target.value)}
                      placeholder="you@company.com"
                      className="h-8 w-full rounded-lg border border-white/10 bg-studio-surface px-2.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                    />
                  </label>
                  <label className="block text-[11px]">
                    <span className="mb-1 block text-slate-300">Phone (optional, for UPI/OTP)</span>
                    <input
                      type="tel"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="+919876543210"
                      className="h-8 w-full rounded-lg border border-white/10 bg-studio-surface px-2.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                    />
                  </label>
                </div>

                {!isStarterTrial && gateway === 'razorpay' && config?.razorpay_subscriptions_configured && (
                  <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoRenew}
                      onChange={(e) => setAutoRenew(e.target.checked)}
                      className="rounded border-white/20 bg-studio-surface text-sky-400"
                    />
                    <span>Enable recurring auto-renewal via Razorpay Subscriptions</span>
                  </label>
                )}

                {pendingLiveTx && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/30 bg-sky-500/10 p-2.5 text-[11px]">
                    <span className="text-sky-200">
                      {gateway === 'stripe' ? 'Stripe Session' : 'Order'}{' '}
                      <code className="font-mono">{pendingLiveTx.psp_order_id || pendingLiveTx.id}</code> created. Completed payment in another window?
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleCheckPendingStatus}
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-400 px-2.5 py-1 text-[11px] font-semibold text-[#05222E] hover:bg-sky-300"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Check Payment Status
                    </button>
                  </div>
                )}

                {livePreview && (
                  <div className="rounded-xl border border-sky-400/30 bg-slate-950/80 p-3 space-y-1.5 text-[11px]">
                    <div className="flex items-center gap-1.5 font-semibold text-sky-300">
                      <KeyRound className="h-3.5 w-3.5" />
                      {livePreview.status === 'psp_unconfigured'
                        ? `${gateway === 'stripe' ? 'Stripe' : 'Razorpay'} Gateway Ready — Add Keys in .env`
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

            {statusNote && (
              <div className="flex items-center gap-2 rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>{statusNote}</span>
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
                  ? config?.gateways?.[gateway]?.configured
                    ? `Pay ${fmtMoney(amountCents, effectiveCurrency)} with ${gateway === 'stripe' ? 'Stripe' : 'Razorpay'}`
                    : `Continue via ${gateway === 'stripe' ? 'Stripe' : 'Razorpay'} (${fmtMoney(amountCents, effectiveCurrency)})`
                  : isStarterTrial
                    ? `Verify & Pay ${fmtMoney(amountCents, effectiveCurrency)} (Demo)`
                    : `Pay ${fmtMoney(amountCents, effectiveCurrency)} (Demo)`}
              </button>
            </div>
          </form>
        )}
      </div>
      {showInvoice && completedTx && (
        <InvoiceModal transaction={completedTx} onClose={() => setShowInvoice(false)} />
      )}
    </div>
  );
};
