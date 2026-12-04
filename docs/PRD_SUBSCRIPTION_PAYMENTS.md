# PRD: Subscription Payments & Card Checkout (Tectonic Agent Studio)

**Status:** Draft for Review  
**Scope:** Replace free plan switching (`PUT /api/plan`) with a **two-phase subscription checkout** — starting with a **zero-risk Dummy/Demo flow** for immediate demos, and a **PCI-compliant Production flow** for real card collection.

---

## 1. Requirements to Gather From Lead / Business (Simple Checklist)

Before writing production payment code, confirm these **7 business decisions**:

| # | Question for Lead | Why Needed |
|---|---|---|
| 1 | **Payment Gateway (PSP):** Stripe, Razorpay, or another? | Determines hosted card form SDK, supported countries, UPI/cards, and webhook format. |
| 2 | **Plan Prices & Currency:** Monthly/annual USD (or INR/EUR) prices for `Starter`, `Pro`, `Business`, `Enterprise`? | Currently `plans/*.json` only defines token/feature limits, not prices. |
| 3 | **Billing Cycle & Renewals:** Monthly only, or monthly + annual discount? Auto-renew or manual renew? | Controls subscription period (`30d`/`365d`) and cancel-at-period-end logic. |
| 4 | **Taxes / Invoices:** Do we need GST/VAT tax calculation and PDF invoices? | PSP Tax/Invoicing can automate this if enabled early. |
| 5 | **Trial Rules:** Keep 7-day free `Starter` trial without a card, or require a card upfront? | Determines if registration still calls `create_starter()` or redirects to Checkout. |
| 6 | **Upgrades / Downgrades / Refunds:** Immediate proration or apply at next cycle? | Controls `Pro -> Business` mid-month upgrade billing and downgrade behavior. |
| 7 | **Enterprise / Failed Payments:** Keep `Enterprise` as "Contact Sales"? How many grace days after a card fails? | Avoids locking paying customers on a temporary bank decline. |

---

## 2. Current State vs. Target Architecture

- **Today:** `PlanPicker.tsx` calls `PUT /api/plan`, which immediately calls `entitlements.set_plan_id()` -> `SubscriptionRepository.set_plan()` in `agent_builder/db.py` with **zero payment check** (and blocks non-admin usernames from paid plans).
- **Target:** Decouple **Plan Selection** from **Plan Activation** behind one unified `BillingProvider` interface:
  - **Phase 1 (`DemoBillingProvider`):** Mimics full card checkout safely with synthetic test cards (for Lead demos right now).
  - **Phase 2 (`PSPBillingProvider`):** Uses hosted PSP Elements/Checkout + verified webhooks (for actual customer cards).

---

## 3. Phase 1 — Dummy / Demo Card Flow (Safe Replica for Now)

### Goal
Replicate the **exact user experience** of card checkout, declines, 3DS verification, receipts, and upgrades **without ever accepting real credit card numbers**.

### User Flow (Demo Mode)
1. User clicks **Choose Pro / Business** in `PlanPicker.tsx` -> opens **Checkout Sheet/Modal** (replaces instant `PUT /api/plan`).
2. Checkout shows **Plan Summary** (plan name, mock price, billing cycle, limits) + **visible `"DEMO MODE — Do not enter real card details"` banner**.
3. User either:
   - Picks a **1-click Test Card Preset** (*Success Visa `•••• 4242`*, *Insufficient Funds Decline `•••• 0002`*, *3DS/OTP Prompt `•••• 3155`*), OR
   - Enters dummy/masked values (cardholder name, test number format validation only in browser — **browser discards raw PAN/CVV and sends ONLY `{ preset_or_token, brand, last4, exp_month, exp_year }` to FastAPI**).
4. Backend (`POST /api/billing/checkout`):
   - Never receives or stores real PAN/CVV.
   - Simulates gateway outcomes (`approved`, `declined`, `requires_action`), records a `payment_transactions` row (`mode='demo'`) + masked `payment_methods` row (`brand`, `last4`, `exp`), and only on `approved` calls `SubscriptionRepository.set_plan(...)`.
5. `PlanReportPanel.tsx` displays the **Billing History & Masked Payment Method** (`Visa •••• 4242 · Demo`).

### Phase 1 Security Guardrails (Even in Dummy Mode)
- Never log card form inputs or send CVV over HTTP.
- Reject/scrub 13–19 digit sequences if accidentally typed in non-card fields (`tectonic_runtime` redaction pattern).
- Clearly label every demo transaction & receipt with `DEMO / NO CHARGE`.

---

## 4. Phase 2 — Standardized Secure Production Flow (Actual Cards)

### Golden Security Rule (PCI-DSS SAQ-A)
> **Tectonic's frontend JS and FastAPI server MUST NEVER touch, read, log, or store raw card numbers (PAN) or CVV.**  
> Card inputs must live inside a **PSP-hosted iframe or hosted Checkout page** (e.g., Stripe Elements / Checkout, Razorpay Checkout), so card data travels directly from the user's browser to the PCI Level-1 PSP.

```mermaid
sequenceDiagram
    participant U as User Browser (React + PSP iframe)
    participant API as Tectonic FastAPI
    participant PSP as Payment Gateway (Stripe/Razorpay)
    participant DB as DB (subscriptions + billing)

    U->>API: 1. POST /api/billing/checkout-session {plan_id, cycle}
    API->>DB: 2. Look up authoritative price from server plans/*.json
    API->>PSP: 3. Create Checkout / PaymentIntent (metadata: user_id, plan_id)
    PSP-->>U: 4. Render Hosted Card Form / Tokenize Card (TLS -> PSP only)
    PSP-->>U: 5. Confirm payment (3DS/OTP handled by PSP)
    PSP->>API: 6. POST /api/billing/webhook (Signed Event: payment_succeeded)
    API->>API: 7. Verify HMAC signature + timestamp + idempotency key
    API->>DB: 8. Record transaction + activate SubscriptionRepository.set_plan()
    U->>API: 9. Poll/refresh GET /api/plan -> Unlocked
```

### Mandatory Security Controls for Tectonic
1. **Hosted Tokenization Only:** Store **only** `psp_customer_id`, `psp_subscription_id`, `psp_payment_method_id`, `brand`, `last4`, and `exp_month/year`.
2. **Server-Authoritative Pricing:** Client sends only `plan_id` + `billing_cycle`. Server calculates amount from `plans/*.json` / PSP Price IDs — **never trust client-sent amounts**.
3. **Webhook-Verified Activation:** Browser redirect (`/success`) must **never** unlock a plan by itself. Plan upgrades happen **only** inside `POST /api/billing/webhook` after:
   - Verifying the PSP webhook HMAC signature (`Stripe-Signature` / `X-Razorpay-Signature`) using raw request body + secret from Secret Manager (`BILLING_WEBHOOK_SECRET`).
   - Checking timestamp tolerance (prevent replay attacks).
   - Deduplicating via `processed_webhook_events(event_id PRIMARY KEY)` inside a DB transaction (idempotency).
4. **Fix Existing Entitlement & Auth Gaps First:**
   - Remove the existing `"admin"` username rule in `auth.py`/`db.py` so regular users can subscribe cleanly via checkout while true admin overrides require an explicit DB `role` column (not username substring).
   - Remove free direct plan-switching in `PUT /api/plan` once paid billing is live (keep `PUT /api/plan` for free `starter` only, or return `402 Payment Required` redirecting to checkout).
5. **Auditability & Data Persistence:**
   - Log every checkout start, webhook success/fail, and plan transition to Tectonic's `auditability` module (zero PII/PAN in payload).
   - Move `subscriptions`, `billing_transactions`, and `processed_webhook_events` to durable Cloud SQL / persistent DB (not ephemeral container disk) for multi-instance Cloud Run.
   - Rate-limit `/api/billing/checkout*` and require authenticated session (`AuthMiddleware`).

---

## 5. Should We Build a Demo ↔ Actual Switch?

**Yes — build a server-enforced switch, NOT an open frontend toggle in production.**

### Recommended Design
1. **Backend Config Flag (`TECTONIC_BILLING_MODE`):**
   - `demo` -> loads `DemoBillingProvider` (test card presets, fake 3DS, zero external API calls).
   - `live` -> loads `PSPBillingProvider` (real Stripe/Razorpay test/live keys).
   - **Rule:** Both modes share the exact same React checkout modal (`PlanPicker` -> `CheckoutModal`) and DB schema, only swapping the card input widget (Test Card Presets vs. PSP Hosted Element) and backend provider adapter.
2. **Demo Presentation Mode for Your Lead:**
   - In **non-production environments** (`TECTONIC_ALLOW_BILLING_SWITCH=true`, disabled automatically in prod), show a compact **Mode Badge (`Demo Card Simulator` ↔ `PSP Gateway`)** inside the Checkout header (or Admin panel) so you can demonstrate both flows side-by-side to your lead in one session.
   - In **production**, `TECTONIC_ALLOW_BILLING_SWITCH` is `false` and `TECTONIC_BILLING_MODE=live` — **users can never switch themselves into `demo` mode to bypass payment**.

---

## 6. Phased Delivery Plan

| Phase | Deliverables | Security / Dependency |
|---|---|---|
| **M1 — Demo Checkout (Now)** | `CheckoutModal.tsx`, test card presets (`4242` pass, `0002` decline, `3155` 3DS), `DemoBillingProvider`, `payment_transactions` & `invoices` tables, Billing History in `PlanReportPanel.tsx`, `TECTONIC_BILLING_MODE` flag. | Zero real PAN/CVV enters backend; marked `DEMO`. |
| **M2 — Entitlement Cleanup** | Replace `"admin"` username check with real RBAC `role`; restrict `PUT /api/plan` from granting paid tiers without verified transaction. | Prerequisite before accepting any real money. |
| **M3 — Live PSP Sandbox** | Integrate chosen PSP SDK (`PSPBillingProvider`), Hosted Elements iframe, server `checkout-session`, signed `/api/billing/webhook` + idempotency table, test with PSP sandbox cards. | Requires Lead answers from Section 1 + PSP Sandbox keys. |
| **M4 — Production Hardening** | Secret Manager keys, Cloud SQL durability, rate limiting, tax/invoice PDF, end-to-end webhook replay & failure tests. | Go-live gate sign-off. |
