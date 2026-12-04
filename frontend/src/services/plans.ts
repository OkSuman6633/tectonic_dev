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

// --- Subscription billing & card checkout (Demo simulator + PCI-SAQ-A Live PSP) -----------------
export type BillingMode = 'demo' | 'live';
export type BillingCycle = 'monthly' | 'annual' | 'trial_7d';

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

export interface PlanPriceSpec {
  plan_id: string;
  currency: string;
  trial_days?: number;
  verification_fee_cents?: number;
  monthly_cents: number;
  annual_cents: number;
  monthly_display: string;
  annual_display: string;
  verification_display?: string;
  billing_supported: boolean;
  contact_sales: boolean;
}

export interface BillingConfig {
  default_mode: BillingMode;
  allow_mode_switch: boolean;
  psp_provider: string;
  psp_configured: boolean;
  webhook_secret_configured: boolean;
  pci_scope: string;
  demo_cards: DemoCardPreset[];
  plan_pricing: Record<string, PlanPriceSpec>;
}

export interface SavedPaymentMethod {
  id: string;
  provider: string;
  mode: BillingMode;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  cardholder_name: string;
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
  status: 'pending' | 'requires_action' | 'succeeded' | 'declined' | 'cancelled';
  failure_code?: string | null;
  failure_message?: string | null;
  card_brand?: string | null;
  card_last4?: string | null;
  invoice_number: string;
  created_at: number;
}

export interface BillingHistory {
  payment_methods: SavedPaymentMethod[];
  transactions: BillingTransaction[];
}

export interface CheckoutResponse {
  status: 'succeeded' | 'requires_action' | 'declined' | 'pending' | 'psp_unconfigured';
  mode: BillingMode;
  provider?: string;
  challenge_id?: string;
  demo_otp_hint?: string;
  session_id?: string;
  message?: string;
  transaction?: BillingTransaction;
  payment_method?: SavedPaymentMethod;
  plan_status?: PlanStatus;
  checkout_session_preview?: Record<string, unknown>;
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
  const sym = code === 'INR' ? '₹' : '$';
  if (!cents) return `${sym}0`;
  const major = cents / 100;
  return Number.isInteger(major) ? `${sym}${major}` : `${sym}${major.toFixed(2)}`;
}

export function fmtUsdCents(cents: number): string {
  return fmtMoney(cents, 'USD');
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
  card_token: string;
  card_brand: string;
  card_last4: string;
  exp_month: number;
  exp_year: number;
  cardholder_name: string;
}): Promise<CheckoutResponse> {
  const res = await fetch('/api/billing/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      typeof data.detail === 'string'
        ? data.detail
        : data.detail?.detail || data.message || `Checkout failed (${res.status})`;
    throw new Error(msg);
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
    const msg =
      typeof data.detail === 'string'
        ? data.detail
        : data.detail?.detail || data.message || `Verification failed (${res.status})`;
    throw new Error(msg);
  }
  return data as CheckoutResponse;
}
