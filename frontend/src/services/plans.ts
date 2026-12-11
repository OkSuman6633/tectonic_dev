/**
 * Subscription plans client. There is no payment yet: choosing/switching a plan is a free,
 * immediate `PUT /api/plan`. The server enforces the chosen plan's limits the same way it will
 * once billing exists.
 */

export interface PlanSummary {
  id: string;
  name: string;
  tagline: string;
  description: string;
  bullets: string[];
  monthly_tokens: number;      // 0 = unlimited
  max_tokens_per_run: number;  // 0 = unlimited
  max_agents: number;          // 0 = unlimited
  max_seats: number;           // 0 = unlimited
  models: string;
  byok: boolean;
  persistent_memory: boolean;
  rbac: boolean;
  human_in_the_loop: boolean;
  sso_saml: boolean;
  audit_export: boolean;
  private_deployment: boolean;
  sla: string;
  chosen: boolean;
  available?: boolean;
  unavailable_reason?: string | null;
  currency?: string;
  verification_fee_cents?: number;
  monthly_price_cents?: number;
  annual_price_cents?: number;
  monthly_price_display?: string;
  annual_price_display?: string;
  billing_checkout_available?: boolean;
}

export interface PlanUsage {
  monthly_tokens: number;
  monthly_quota: number;   // 0 = unlimited
  agents: number;
  max_agents: number | null;
}

export interface PlanStatus {
  plan_id: string | null;   // null until the user has picked one (the picker then shows)
  effective_plan_id: string;
  plan: PlanSummary;
  allowed_models: string[];
  allowed_modules: string[];
  allowed_connectors: string[];
  allow_byok: boolean;
  usage: PlanUsage;
  subscription_status?: 'active' | 'expired' | 'cancelled';
  plan_started_at?: number;
  plan_expires_at?: number;
  is_expired?: boolean;
  auto_renew?: boolean;
  billing_cycle?: BillingCycle;
  billing_currency?: CurrencyCode;
  billing_verified?: boolean;
  requires_onboarding_checkout?: boolean;
}

export async function getPlans(): Promise<PlanSummary[]> {
  const res = await fetch('/api/plans');
  if (!res.ok) throw new Error(`Could not load plans (${res.status})`);
  const data = await res.json().catch(() => {
    throw new Error('The plans API returned an invalid response. Is the backend running?');
  });
  return (data.plans ?? []) as PlanSummary[];
}

export async function getPlan(): Promise<PlanStatus | null> {
  try {
    const res = await fetch('/api/plan');
    return res.ok ? ((await res.json()) as PlanStatus) : null;
  } catch {
    return null;
  }
}

export async function choosePlan(planId: string): Promise<PlanStatus> {
  const res = await fetch('/api/plan', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan_id: planId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Could not switch plan (${res.status})`);
  return data as PlanStatus;
}

// --- plan-compliance report (lead-presentable: what was built vs. what the plan allows) ----------
export interface PlanLimits {
  max_agents: number | null;
  max_sub_agents: number | null;
  max_iterations: number | null;
  monthly_tokens: number | null;
  max_tokens_per_run: number | null;
  context_window_tokens: number | null;
  vector_store_bytes: number | null;
  persistent_memory: boolean;
  model_tier: string;
}

export interface ProjectReport {
  project: string;
  plan_id: string;
  plan_name: string;
  built: { agents: number; sub_agents: number; tools: string[]; files: number };
  limits: PlanLimits;
  compliance: {
    agents_within_limit: boolean;
    sub_agents_within_limit: boolean;
    tokens_within_quota: boolean;
  };
  usage: { monthly_tokens: number; monthly_quota: number; total_agents: number };
  allowed_models: string[];
  allowed_modules: string[];
  allowed_connectors: string[];
}

export interface AccountReport {
  plan_id: string | null;
  effective_plan_id: string;
  plan_name: string;
  usage: { monthly_tokens: number; monthly_quota: number; agents: number; max_agents: number | null };
  limits: PlanLimits;
  allowed_models: string[];
  allowed_modules: string[];
  allowed_connectors: string[];
  projects: ProjectReport[];
}

export async function getPlanReport(): Promise<AccountReport | null> {
  try {
    const res = await fetch('/api/plan/report');
    return res.ok ? ((await res.json()) as AccountReport) : null;
  } catch {
    return null;
  }
}

/** "500000" → "500k", "5000000" → "5M", 0/null → "Unlimited". */
export function fmtTokens(n: number | null | undefined): string {
  if (n == null || n <= 0) return 'Unlimited';
  if (n >= 1_000_000_000) return `${trimZero(n / 1_000_000_000)}B`;
  if (n >= 1_000_000) return `${trimZero(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trimZero(n / 1_000)}k`;
  return String(n);
}

/** Bytes → "10 MB" / "1 GB" / "50 GB"; 0/null → "Unlimited". */
export function fmtBytes(n: number | null | undefined): string {
  if (n == null || n <= 0) return 'Unlimited';
  if (n >= 1024 ** 3) return `${trimZero(n / 1024 ** 3)} GB`;
  if (n >= 1024 ** 2) return `${trimZero(n / 1024 ** 2)} MB`;
  if (n >= 1024) return `${trimZero(n / 1024)} KB`;
  return `${n} B`;
}

function trimZero(v: number): string {
  return v % 1 === 0 ? String(v) : v.toFixed(1).replace(/\.0$/, '');
}

/** A compact markdown plan-compliance summary for the chat "ready" note. */
export function formatProjectReport(r: ProjectReport): string {
  const ok =
    r.compliance.agents_within_limit &&
    r.compliance.sub_agents_within_limit &&
    r.compliance.tokens_within_quota;
  const tools = r.built.tools.length
    ? r.built.tools.slice(0, 6).map((t) => `\`${t}\``).join(', ') + (r.built.tools.length > 6 ? ', …' : '')
    : 'none';
  return [
    `### 📊 Plan compliance — ${r.plan_name}`,
    `- **Agents**: ${r.built.agents} built (${r.built.sub_agents} sub-agents) · plan allows ${fmtTokens(r.limits.max_agents)}`,
    `- **Tools**: ${r.built.tools.length} — ${tools}`,
    `- **Model tier**: ${r.limits.model_tier} · **memory**: ${r.limits.persistent_memory ? 'persistent' : 'session only'}`,
    `- **Allowance**: ${fmtTokens(r.usage.monthly_quota)} tokens/month (${fmtTokens(r.usage.monthly_tokens)} used)`,
    ok ? '- ✅ **Within plan limits**' : '- ⚠️ **A limit is exceeded — see the plan panel**',
  ].join('\n');
}

// --- Subscription billing & multi-method checkout (Demo simulator + Razorpay + Stripe) -----------
export type BillingMode = 'demo' | 'live';
export type BillingCycle = 'monthly' | 'annual' | 'trial_7d';
export type PaymentGatewayId = 'razorpay' | 'stripe';
export type CurrencyCode = 'INR' | 'USD' | 'GBP';
export type PaymentMethodId = 'all' | 'card' | 'upi' | 'netbanking' | 'wallet' | 'emi' | 'paylater';

export interface GatewaySpec {
  id: PaymentGatewayId;
  label: string;
  regions: string;
  currencies: CurrencyCode[];
  methods: PaymentMethodId[];
  configured: boolean;
  mode: 'test' | 'live' | 'unconfigured';
  publishable_key?: string;
  webhook_configured: boolean;
}

export interface PaymentMethodSpec {
  id: PaymentMethodId;
  label: string;
  short_label: string;
  description: string;
  supports_demo: boolean;
  supports_live: boolean;
  currencies: CurrencyCode[];
}

export interface DemoCardPreset {
  id: string;
  label: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  outcome: 'succeeded' | 'requires_action' | 'declined';
  description: string;
}

export interface DemoUpiPreset {
  id: string;
  vpa: string;
  label: string;
  outcome: 'succeeded' | 'requires_action' | 'declined';
  description: string;
}

export interface BankSpec {
  code: string;
  name: string;
}

export interface WalletSpec {
  id: string;
  name: string;
}

export interface PayLaterSpec {
  id: string;
  name: string;
}

export interface EmiTenureSpec {
  months: number;
  label: string;
  annual_rate_pct: number;
}

export interface PlanPriceSpec {
  plan_id: string;
  currency: string;
  supported_currencies?: CurrencyCode[];
  trial_days?: number;
  verification_fee_cents?: number;
  monthly_cents: number;
  annual_cents: number;
  inr_monthly_cents?: number;
  inr_annual_cents?: number;
  gbp_monthly_cents?: number;
  gbp_annual_cents?: number;
  monthly_display: string;
  annual_display: string;
  inr_monthly_display?: string;
  inr_annual_display?: string;
  gbp_monthly_display?: string;
  gbp_annual_display?: string;
  verification_display?: string;
  billing_supported: boolean;
  contact_sales: boolean;
}

export interface InvoiceBreakdown {
  base_cents: number;
  annual_discount_cents: number;
  annual_discount_pct: number;
  plan_subtotal_cents: number;
  proration_credit_cents: number;
  credit_remaining_cents: number;
  taxable_subtotal_cents: number;
  tax_rate_pct: number;
  tax_label: string;
  tax_cents: number;
  verification_fee_cents: number;
  total_cents: number;
  refunded_cents: number;
  refund_status?: string | null;
  refund_note?: string | null;
  change_type?: string;
  previous_plan_id?: string | null;
  auto_renew?: boolean;
  period_start?: number;
  next_renewal_at?: number;
  gateway_label?: string;
  customer_name?: string;
  customer_email?: string;
  user_id?: string;
}

export interface CheckoutQuote {
  plan_id: string;
  billing_cycle: BillingCycle;
  currency: CurrencyCode;
  duration_days: number;
  change_type: 'new' | 'trial_verification' | 'trial_upgrade' | 'upgrade' | 'downgrade' | 'renewal';
  previous_plan_id?: string | null;
  base_cents: number;
  annual_discount_cents: number;
  annual_discount_pct: number;
  plan_subtotal_cents: number;
  proration_credit_cents: number;
  credit_remaining_cents: number;
  taxable_subtotal_cents: number;
  tax_rate_pct: number;
  tax_label: string;
  tax_cents: number;
  verification_fee_cents: number;
  total_cents: number;
  refunded_cents: number;
  refund_status?: string | null;
  refund_note?: string | null;
  auto_renew: boolean;
  period_start: number;
  next_renewal_at: number;
}

export interface EnterpriseInquiry {
  id: string;
  full_name: string;
  work_email: string;
  company_name: string;
  phone: string;
  team_size: string;
  notes: string;
  status: string;
  created_at: number;
}

export interface BillingConfig {
  default_mode: BillingMode;
  allow_mode_switch: boolean;
  redirect_live_to_demo?: boolean;
  psp_provider: string;
  gateway_name?: string;
  psp_configured: boolean;
  gateways?: Record<PaymentGatewayId, GatewaySpec>;
  razorpay_key_id?: string;
  razorpay_mode?: 'test' | 'live' | 'unconfigured';
  stripe_publishable_key?: string;
  stripe_mode?: 'test' | 'live' | 'unconfigured';
  razorpay_subscriptions_configured?: boolean;
  webhook_secret_configured: boolean;
  pci_scope: string;
  tax_rates?: Record<CurrencyCode, { rate: number; label: string }>;
  payment_methods?: PaymentMethodSpec[];
  netbanking_banks?: BankSpec[];
  wallet_providers?: WalletSpec[];
  paylater_providers?: PayLaterSpec[];
  emi_tenures?: EmiTenureSpec[];
  demo_cards: DemoCardPreset[];
  demo_upi_presets?: DemoUpiPreset[];
  plan_pricing: Record<string, PlanPriceSpec>;
}

export interface SavedPaymentMethod {
  id: string;
  provider: string;
  mode: BillingMode;
  method_type?: PaymentMethodId;
  display_label?: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  cardholder_name: string;
  details?: Record<string, unknown>;
  is_default: number;
  created_at: number;
}

export interface BillingTransaction {
  id: string;
  plan_id: string;
  billing_cycle: BillingCycle;
  amount_cents: number;
  currency: string;
  mode: BillingMode;
  provider: string;
  payment_method_type?: PaymentMethodId;
  status: 'pending' | 'requires_action' | 'succeeded' | 'declined' | 'cancelled' | 'refunded';
  failure_code?: string | null;
  failure_message?: string | null;
  card_brand?: string | null;
  card_last4?: string | null;
  psp_order_id?: string | null;
  psp_payment_id?: string | null;
  psp_subscription_id?: string | null;
  method_details?: Record<string, unknown>;
  invoice_number: string;
  created_at: number;
}

export interface BillingHistory {
  payment_methods: SavedPaymentMethod[];
  transactions: BillingTransaction[];
}

export interface RazorpayCheckoutPayload {
  key_id: string;
  order_id?: string | null;
  subscription_id?: string | null;
  amount: number;
  currency: CurrencyCode;
  name: string;
  description: string;
  preferred_method: PaymentMethodId;
  prefill: {
    name?: string;
    email?: string;
    contact?: string;
    method?: string;
  };
  notes: Record<string, string>;
}

export interface StripeCheckoutPayload {
  session_id: string;
  checkout_url?: string;
  publishable_key?: string;
  amount: number;
  currency: CurrencyCode;
}

export interface CheckoutResponse {
  status: 'succeeded' | 'requires_action' | 'declined' | 'pending' | 'psp_unconfigured' | 'redirect_demo';
  redirect_to_demo?: boolean;
  mode: BillingMode;
  provider?: string;
  payment_method_type?: PaymentMethodId;
  challenge_type?: string;
  challenge_id?: string;
  demo_otp_hint?: string;
  session_id?: string;
  tx_id?: string;
  already_processed?: boolean;
  message?: string;
  quote?: CheckoutQuote;
  razorpay?: RazorpayCheckoutPayload;
  stripe?: StripeCheckoutPayload;
  transaction?: BillingTransaction;
  payment_method?: SavedPaymentMethod;
  plan_status?: PlanStatus;
  checkout_session_preview?: Record<string, unknown>;
}

export function isValidUpiVpa(vpa: string): boolean {
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(vpa.trim());
}

export function formatTransactionMethodLabel(tx: BillingTransaction): string {
  const details = (tx.method_details ?? {}) as Record<string, unknown>;
  const type = tx.payment_method_type ?? (details.method as string | undefined) ?? 'card';
  if (type === 'upi' && typeof details.vpa_masked === 'string') {
    return `UPI · ${details.vpa_masked}`;
  }
  if (type === 'netbanking') {
    return `Netbanking · ${(details.bank_name as string) || (details.bank_code as string) || tx.card_brand || 'Bank'}`;
  }
  if (type === 'wallet') {
    return `Wallet · ${(details.wallet_name as string) || (details.wallet as string) || tx.card_brand || 'Wallet'}`;
  }
  if (type === 'paylater') {
    return `Pay Later · ${(details.provider_name as string) || (details.provider as string) || tx.card_brand || 'Pay Later'}`;
  }
  if (type === 'emi') {
    const months = details.months ? ` ${details.months}m` : '';
    const last4 = tx.card_last4 && tx.card_last4 !== '0000' ? ` •••• ${tx.card_last4}` : '';
    return `EMI${months}${last4}`;
  }
  if (tx.card_last4 && tx.card_last4 !== '0000') {
    return `${tx.card_brand || 'Card'} •••• ${tx.card_last4}`;
  }
  return tx.card_brand || type.toUpperCase();
}

export function formatSavedMethodLabel(pm: SavedPaymentMethod): string {
  if (pm.display_label) return pm.display_label;
  if (pm.last4 && pm.last4 !== '0000') return `${pm.brand} •••• ${pm.last4}`;
  return pm.brand;
}

export function detectCardBrand(digits: string): string {
  const clean = digits.replace(/\D/g, '');
  if (/^4/.test(clean)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(clean)) return 'Mastercard';
  if (/^3[47]/.test(clean)) return 'Amex';
  if (/^6(?:011|5)/.test(clean)) return 'Discover';
  return 'Card';
}

export function formatCardNumberInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 16);
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function passesLuhn(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function parseExpiry(raw: string): { month: number; year: number } | null {
  const m = raw.trim().match(/^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/);
  if (!m) return null;
  const month = Number(m[1]);
  let year = Number(m[2]);
  if (month < 1 || month > 12) return null;
  if (year < 100) year += 2000;
  return { month, year };
}

/**
 * Browser-side synthetic tokenization for Demo mode.
 * Discards raw PAN and CVV locally — NEVER transmits full digits or CVV over HTTP.
 */
export function tokenizeDemoCardInBrowser(params: {
  cardNumber: string;
  expiry: string;
  cvc: string;
  cardholderName: string;
  presetId?: string | null;
}):
  | {
      ok: true;
      payload: {
        card_token: string;
        card_brand: string;
        card_last4: string;
        exp_month: number;
        exp_year: number;
        cardholder_name: string;
      };
    }
  | { ok: false; error: string } {
  const digits = params.cardNumber.replace(/\D/g, '');
  if (digits.length < 13 || !passesLuhn(digits)) {
    return {
      ok: false,
      error: 'Enter a Luhn-valid test card number (e.g. 4242 4242 4242 4242) or select a preset.',
    };
  }
  const exp = parseExpiry(params.expiry);
  if (!exp) {
    return { ok: false, error: 'Enter a valid expiry date (MM/YY).' };
  }
  const cvcDigits = params.cvc.replace(/\D/g, '');
  if (cvcDigits.length < 3 || cvcDigits.length > 4) {
    return { ok: false, error: 'Enter a 3- or 4-digit test CVC (never stored or sent).' };
  }
  const last4 = digits.slice(-4);
  const brand = detectCardBrand(digits);
  const presetMap: Record<string, string> = {
    '4242': 'tok_demo_visa_4242',
    '3155': 'tok_demo_3ds_3155',
    '0002': 'tok_demo_decline_0002',
    '0069': 'tok_demo_expired_0069',
  };
  return {
    ok: true,
    payload: {
      card_token: params.presetId || presetMap[last4] || `tok_demo_${brand.toLowerCase()}_${last4}`,
      card_brand: brand,
      card_last4: last4,
      exp_month: exp.month,
      exp_year: exp.year,
      cardholder_name: params.cardholderName.trim() || 'Demo Subscriber',
    },
  };
}

export function fmtMoney(cents: number, currency = 'USD'): string {
  const code = (currency || 'USD').toUpperCase();
  const sym = code === 'INR' ? '₹' : code === 'GBP' ? '£' : '$';
  if (!cents) return `${sym}0`;
  const major = cents / 100;
  if (code === 'INR') {
    return Number.isInteger(major)
      ? `${sym}${major.toLocaleString('en-IN')}`
      : `${sym}${major.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return Number.isInteger(major) ? `${sym}${major}` : `${sym}${major.toFixed(2)}`;
}

export function fmtUsdCents(cents: number): string {
  return fmtMoney(cents, 'USD');
}

function extractBillingError(data: any, fallback: string): string {
  if (!data) return fallback;
  if (typeof data.detail === 'string') return data.detail;
  if (data.detail && typeof data.detail.detail === 'string') return data.detail.detail;
  if (typeof data.message === 'string') return data.message;
  return fallback;
}

export async function getBillingConfig(): Promise<BillingConfig | null> {
  try {
    const res = await fetch('/api/billing/config');
    return res.ok ? ((await res.json()) as BillingConfig) : null;
  } catch {
    return null;
  }
}

export async function getBillingHistory(): Promise<BillingHistory | null> {
  try {
    const res = await fetch('/api/billing/history');
    return res.ok ? ((await res.json()) as BillingHistory) : null;
  } catch {
    return null;
  }
}

export async function submitBillingCheckout(body: {
  plan_id: string;
  billing_cycle: BillingCycle;
  billing_mode: BillingMode;
  provider?: PaymentGatewayId;
  payment_method?: PaymentMethodId;
  currency?: CurrencyCode;
  card_token?: string;
  card_brand?: string;
  card_last4?: string;
  exp_month?: number;
  exp_year?: number;
  cardholder_name?: string;
  upi_vpa?: string;
  bank_code?: string;
  wallet_id?: string;
  emi_months?: number;
  paylater_id?: string;
  demo_outcome?: 'succeeded' | 'requires_action' | 'declined';
  customer_email?: string;
  customer_phone?: string;
  auto_renew?: boolean;
  return_origin?: string;
}): Promise<CheckoutResponse> {
  const res = await fetch('/api/billing/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractBillingError(data, `Checkout failed (${res.status})`));
  }
  return data as CheckoutResponse;
}

export async function confirmBilling3ds(
  challengeId: string,
  action: 'approve' | 'fail',
  otp = '',
): Promise<CheckoutResponse> {
  const res = await fetch('/api/billing/confirm-3ds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challenge_id: challengeId, action, otp }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractBillingError(data, `Verification failed (${res.status})`));
  }
  return data as CheckoutResponse;
}

export async function verifyRazorpayPayment(body: {
  tx_id: string;
  razorpay_payment_id: string;
  razorpay_order_id?: string;
  razorpay_subscription_id?: string;
  razorpay_signature: string;
}): Promise<CheckoutResponse> {
  const res = await fetch('/api/billing/razorpay/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractBillingError(data, `Razorpay payment verification failed (${res.status})`));
  }
  return data as CheckoutResponse;
}

export async function verifyStripeSession(body: {
  tx_id?: string;
  session_id: string;
}): Promise<CheckoutResponse> {
  const res = await fetch('/api/billing/stripe/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractBillingError(data, `Stripe payment verification failed (${res.status})`));
  }
  return data as CheckoutResponse;
}

export async function cancelBillingCheckout(txId: string, reason = 'Checkout dismissed'): Promise<void> {
  try {
    await fetch('/api/billing/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_id: txId, reason }),
    });
  } catch {
    /* non-blocking */
  }
}

export async function failBillingCheckout(
  txId: string,
  payload: { code?: string; description?: string; reason?: string; razorpay_payment_id?: string },
): Promise<void> {
  try {
    await fetch('/api/billing/fail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_id: txId, ...payload }),
    });
  } catch {
    /* non-blocking */
  }
}

export async function getBillingTransaction(
  txId: string,
): Promise<{ transaction: BillingTransaction; plan_status: PlanStatus } | null> {
  try {
    const res = await fetch(`/api/billing/transaction/${encodeURIComponent(txId)}`);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

let razorpayScriptPromise: Promise<void> | null = null;

export function fmtDateShort(epochSec?: number | null): string {
  if (!epochSec || !Number.isFinite(epochSec)) return '—';
  return new Date(epochSec * 1000).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export async function getBillingPreview(params: {
  plan_id: string;
  billing_cycle: BillingCycle;
  currency: CurrencyCode;
  payment_method?: PaymentMethodId;
  auto_renew?: boolean;
}): Promise<CheckoutQuote | null> {
  try {
    const q = new URLSearchParams({
      plan_id: params.plan_id,
      billing_cycle: params.billing_cycle,
      currency: params.currency,
      payment_method: params.payment_method || 'card',
      auto_renew: String(params.auto_renew ?? true),
    });
    const res = await fetch(`/api/billing/preview?${q.toString()}`);
    return res.ok ? ((await res.json()) as CheckoutQuote) : null;
  } catch {
    return null;
  }
}

export async function toggleAutoRenew(
  autoRenew: boolean,
): Promise<{ auto_renew: boolean; plan_status: PlanStatus }> {
  const res = await fetch('/api/billing/auto-renew', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ auto_renew: autoRenew }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractBillingError(data, `Could not update auto-renewal (${res.status})`));
  }
  return data;
}

export async function submitEnterpriseInquiry(body: {
  full_name: string;
  work_email: string;
  company_name: string;
  phone?: string;
  team_size?: string;
  notes?: string;
}): Promise<{ status: string; inquiry: EnterpriseInquiry; message: string }> {
  const res = await fetch('/api/billing/enterprise-inquiry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractBillingError(data, `Could not submit inquiry (${res.status})`));
  }
  return data;
}

export function loadRazorpayCheckoutScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout requires a browser environment.'));
  }
  if ((window as any).Razorpay) return Promise.resolve();
  if (razorpayScriptPromise) return razorpayScriptPromise;

  razorpayScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => {
      if ((window as any).Razorpay) resolve();
      else {
        razorpayScriptPromise = null;
        reject(new Error('Razorpay SDK loaded without global Razorpay constructor.'));
      }
    };
    script.onerror = () => {
      razorpayScriptPromise = null;
      reject(new Error('Could not load Razorpay Checkout SDK (check internet / CSP / ad-blocker).'));
    };
    document.head.appendChild(script);
  });
  return razorpayScriptPromise;
}
