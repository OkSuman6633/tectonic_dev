"""Subscription billing & multi-method checkout engine (Demo Simulator + Razorpay / PCI-SAQ-A Live Gateway).

Security invariant:
  Raw card numbers (PAN) and CVV/CVC values MUST NEVER reach or be stored by Tectonic's backend.
  Both Demo mode (browser-masked token/preset) and Live mode (Razorpay Standard Checkout / PSP Hosted
  Elements) transmit only masked metadata (``brand``, ``last4``, masked VPA, bank/wallet code) and an
  opaque token/order/payment reference.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import time
import uuid
from dataclasses import dataclass
from typing import Any

import httpx

from . import entitlements
from .db import BillingRepository

RAZORPAY_API_BASE = "https://api.razorpay.com/v1"
STRIPE_API_BASE = "https://api.stripe.com/v1"
SUPPORTED_GATEWAYS = ("razorpay", "stripe")
SUPPORTED_CURRENCIES = ("INR", "USD", "GBP")

PAYMENT_METHODS: list[dict[str, Any]] = [
    {
        "id": "all",
        "label": "All Razorpay Methods",
        "short_label": "All Methods",
        "description": "Cards, UPI / QR, Netbanking, Wallets, EMI & Pay Later inside Razorpay Checkout",
        "supports_demo": False,
        "supports_live": True,
        "currencies": ["INR", "USD"],
    },
    {
        "id": "card",
        "label": "Credit / Debit Card",
        "short_label": "Cards",
        "description": "Visa, Mastercard, RuPay, Amex, UK Debit & Apple/Google Pay",
        "supports_demo": True,
        "supports_live": True,
        "currencies": ["INR", "USD", "GBP"],
    },
    {
        "id": "upi",
        "label": "UPI / QR Code",
        "short_label": "UPI",
        "description": "GPay, PhonePe, Paytm, BHIM & any UPI ID",
        "supports_demo": True,
        "supports_live": True,
        "currencies": ["INR"],
    },
    {
        "id": "netbanking",
        "label": "Netbanking",
        "short_label": "Netbanking",
        "description": "HDFC, ICICI, SBI, Axis, Kotak & 50+ banks",
        "supports_demo": True,
        "supports_live": True,
        "currencies": ["INR"],
    },
    {
        "id": "wallet",
        "label": "Wallets",
        "short_label": "Wallets",
        "description": "Paytm, PhonePe, Amazon Pay, Mobikwik & Freecharge",
        "supports_demo": True,
        "supports_live": True,
        "currencies": ["INR"],
    },
    {
        "id": "emi",
        "label": "EMI (Card & Cardless)",
        "short_label": "EMI",
        "description": "3, 6, 9 or 12 monthly installments",
        "supports_demo": True,
        "supports_live": True,
        "currencies": ["INR"],
    },
    {
        "id": "paylater",
        "label": "Pay Later",
        "short_label": "Pay Later",
        "description": "Simpl, LazyPay, ICICI PayLater & HDFC FlexiPay",
        "supports_demo": True,
        "supports_live": True,
        "currencies": ["INR"],
    },
]

PAYMENT_METHOD_IDS = frozenset(m["id"] for m in PAYMENT_METHODS)
INR_ONLY_METHODS = frozenset({"upi", "netbanking", "wallet", "emi", "paylater"})

NETBANKING_BANKS: list[dict[str, str]] = [
    {"code": "HDFC", "name": "HDFC Bank"},
    {"code": "ICIC", "name": "ICICI Bank"},
    {"code": "SBIN", "name": "State Bank of India"},
    {"code": "UTIB", "name": "Axis Bank"},
    {"code": "KKBK", "name": "Kotak Mahindra Bank"},
    {"code": "YESB", "name": "Yes Bank"},
]

WALLET_PROVIDERS: list[dict[str, str]] = [
    {"id": "paytm", "name": "Paytm"},
    {"id": "phonepe", "name": "PhonePe"},
    {"id": "amazonpay", "name": "Amazon Pay"},
    {"id": "mobikwik", "name": "MobiKwik"},
    {"id": "freecharge", "name": "Freecharge"},
]

PAYLATER_PROVIDERS: list[dict[str, str]] = [
    {"id": "simpl", "name": "Simpl"},
    {"id": "lazypay", "name": "LazyPay"},
    {"id": "icic", "name": "ICICI PayLater"},
    {"id": "hdfc", "name": "HDFC FlexiPay"},
]

EMI_TENURES: list[dict[str, Any]] = [
    {"months": 3, "label": "3 months (No-Cost Demo)", "annual_rate_pct": 0.0},
    {"months": 6, "label": "6 months (12% p.a.)", "annual_rate_pct": 12.0},
    {"months": 9, "label": "9 months (14% p.a.)", "annual_rate_pct": 14.0},
    {"months": 12, "label": "12 months (15% p.a.)", "annual_rate_pct": 15.0},
]


def _env_int(name: str, default: int) -> int:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
        return val if val > 0 else default
    except ValueError:
        return default


def get_plan_pricing() -> dict[str, dict[str, Any]]:
    """Server-authoritative plan pricing in USD cents, INR paise, and UK GBP pence."""
    pro_inr_m = _env_int("TECTONIC_PRO_INR_MONTHLY_PAISE", 249900)
    pro_inr_a = _env_int("TECTONIC_PRO_INR_ANNUAL_PAISE", 2399900)
    biz_inr_m = _env_int("TECTONIC_BUSINESS_INR_MONTHLY_PAISE", 849900)
    biz_inr_a = _env_int("TECTONIC_BUSINESS_INR_ANNUAL_PAISE", 8159900)

    pro_gbp_m = _env_int("TECTONIC_PRO_GBP_MONTHLY_PENCE", 2500)
    pro_gbp_a = _env_int("TECTONIC_PRO_GBP_ANNUAL_PENCE", 24000)
    biz_gbp_m = _env_int("TECTONIC_BUSINESS_GBP_MONTHLY_PENCE", 7900)
    biz_gbp_a = _env_int("TECTONIC_BUSINESS_GBP_ANNUAL_PENCE", 75800)
    return {
        "starter": {
            "plan_id": "starter",
            "currency": "INR",
            "supported_currencies": ["INR", "USD", "GBP"],
            "trial_days": 7,
            "verification_fee_cents": 100,  # 1 INR / 1 USD / 1 GBP refundable tokenization verification
            "monthly_cents": 100,
            "annual_cents": 100,
            "inr_monthly_cents": 100,
            "inr_annual_cents": 100,
            "gbp_monthly_cents": 100,
            "gbp_annual_cents": 100,
            "monthly_display": "₹0 / 7 days",
            "annual_display": "₹0 / 7 days",
            "inr_monthly_display": "₹0 / 7 days",
            "inr_annual_display": "₹0 / 7 days",
            "gbp_monthly_display": "£0 / 7 days",
            "gbp_annual_display": "£0 / 7 days",
            "verification_display": "1 unit verify (refunded)",
            "billing_supported": True,
            "contact_sales": False,
        },
        "pro": {
            "plan_id": "pro",
            "currency": "USD",
            "supported_currencies": ["INR", "USD", "GBP"],
            "monthly_cents": 2900,
            "annual_cents": 27600,  # $23/mo billed annually
            "inr_monthly_cents": pro_inr_m,
            "inr_annual_cents": pro_inr_a,
            "gbp_monthly_cents": pro_gbp_m,
            "gbp_annual_cents": pro_gbp_a,
            "monthly_display": "$29/mo",
            "annual_display": "$23/mo",
            "inr_monthly_display": f"₹{pro_inr_m // 100:,}/mo",
            "inr_annual_display": f"₹{round(pro_inr_a / 1200):,}/mo",
            "gbp_monthly_display": f"£{pro_gbp_m // 100:,}/mo",
            "gbp_annual_display": f"£{round(pro_gbp_a / 1200):,}/mo",
            "billing_supported": True,
            "contact_sales": False,
        },
        "business": {
            "plan_id": "business",
            "currency": "USD",
            "supported_currencies": ["INR", "USD", "GBP"],
            "monthly_cents": 9900,
            "annual_cents": 94800,  # $79/mo billed annually
            "inr_monthly_cents": biz_inr_m,
            "inr_annual_cents": biz_inr_a,
            "gbp_monthly_cents": biz_gbp_m,
            "gbp_annual_cents": biz_gbp_a,
            "monthly_display": "$99/mo",
            "annual_display": "$79/mo",
            "inr_monthly_display": f"₹{biz_inr_m // 100:,}/mo",
            "inr_annual_display": f"₹{round(biz_inr_a / 1200):,}/mo",
            "gbp_monthly_display": f"£{biz_gbp_m // 100:,}/mo",
            "gbp_annual_display": f"£{round(biz_gbp_a / 1200):,}/mo",
            "billing_supported": True,
            "contact_sales": False,
        },
        "enterprise": {
            "plan_id": "enterprise",
            "currency": "USD",
            "supported_currencies": ["INR", "USD", "GBP"],
            "monthly_cents": 0,
            "annual_cents": 0,
            "inr_monthly_cents": 0,
            "inr_annual_cents": 0,
            "gbp_monthly_cents": 0,
            "gbp_annual_cents": 0,
            "monthly_display": "Custom",
            "annual_display": "Custom",
            "inr_monthly_display": "Custom",
            "inr_annual_display": "Custom",
            "gbp_monthly_display": "Custom",
            "gbp_annual_display": "Custom",
            "billing_supported": False,
            "contact_sales": True,
        },
    }


# Kept for backwards compatibility with callers/tests reading PLAN_PRICING directly.
PLAN_PRICING: dict[str, dict[str, Any]] = get_plan_pricing()

DEMO_CARD_PRESETS: list[dict[str, Any]] = [
    {
        "id": "tok_demo_visa_4242",
        "label": "Visa •••• 4242 (Instant Approval)",
        "brand": "Visa",
        "last4": "4242",
        "exp_month": 12,
        "exp_year": 2029,
        "outcome": "succeeded",
        "description": "Simulates an approved subscription payment and immediate plan unlock.",
    },
    {
        "id": "tok_demo_3ds_3155",
        "label": "Mastercard •••• 3155 (3DS / OTP Challenge)",
        "brand": "Mastercard",
        "last4": "3155",
        "exp_month": 8,
        "exp_year": 2029,
        "outcome": "requires_action",
        "description": "Simulates bank 3D-Secure OTP verification (OTP: 123456) before activation.",
    },
    {
        "id": "tok_demo_decline_0002",
        "label": "Visa •••• 0002 (Insufficient Funds Decline)",
        "brand": "Visa",
        "last4": "0002",
        "exp_month": 4,
        "exp_year": 2029,
        "outcome": "declined",
        "description": "Simulates an issuer decline without altering the user's current subscription.",
    },
]

DEMO_UPI_PRESETS: list[dict[str, str]] = [
    {
        "id": "upi_demo_success",
        "vpa": "success@razorpay",
        "label": "success@razorpay · Instant",
        "outcome": "succeeded",
        "description": "Simulates instant UPI intent / VPA approval.",
    },
    {
        "id": "upi_demo_collect",
        "vpa": "collect@razorpay",
        "label": "collect@razorpay · App Approve",
        "outcome": "requires_action",
        "description": "Simulates a UPI collect prompt on your UPI app (OTP/Approve).",
    },
    {
        "id": "upi_demo_fail",
        "vpa": "fail@razorpay",
        "label": "fail@razorpay · Decline",
        "outcome": "declined",
        "description": "Simulates a declined/timed-out UPI collect request.",
    },
]

_FORBIDDEN_RAW_CARD_KEYS = frozenset({
    "card_number",
    "cardnumber",
    "pan",
    "cvv",
    "cvc",
    "cvv2",
    "security_code",
    "securitycode",
    "upi_pin",
    "mpin",
})
_LONG_DIGIT_RUN = re.compile(r"\b(?:\d[ -]?){13,19}\b")
_UPI_VPA_RE = re.compile(r"^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$")


class BillingError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400, extra: dict[str, Any] | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.extra = extra or {}


def default_billing_mode() -> str:
    raw = (os.getenv("TECTONIC_BILLING_MODE") or "demo").strip().lower()
    return "live" if raw == "live" else "demo"


def is_production_env() -> bool:
    return (os.getenv("TECTONIC_ENV") or os.getenv("ENV") or "").strip().lower() in ("prod", "production")


def allow_mode_switch() -> bool:
    """Allow Demo ↔ Live mode switching in dev/staging demos; lock down in production."""
    if is_production_env():
        return False
    override = (os.getenv("TECTONIC_ALLOW_BILLING_SWITCH") or "true").strip().lower()
    return override not in ("0", "false", "no", "off")


def razorpay_key_id() -> str:
    return (os.getenv("RAZORPAY_KEY_ID") or "").strip()


def razorpay_key_secret() -> str:
    return (os.getenv("RAZORPAY_KEY_SECRET") or "").strip()


def razorpay_plan_id(plan_id: str, billing_cycle: str) -> str:
    key = f"RAZORPAY_PLAN_ID_{plan_id.strip().upper()}_{billing_cycle.strip().upper()}"
    return (os.getenv(key) or "").strip()


def stripe_secret_key() -> str:
    return (os.getenv("STRIPE_SECRET_KEY") or os.getenv("TECTONIC_PSP_SECRET_KEY") or "").strip()


def stripe_publishable_key() -> str:
    return (os.getenv("STRIPE_PUBLISHABLE_KEY") or "").strip()


def stripe_webhook_secret() -> str:
    return (os.getenv("STRIPE_WEBHOOK_SECRET") or os.getenv("TECTONIC_BILLING_WEBHOOK_SECRET") or "").strip()


def razorpay_webhook_secret() -> str:
    return (os.getenv("RAZORPAY_WEBHOOK_SECRET") or os.getenv("TECTONIC_BILLING_WEBHOOK_SECRET") or "").strip()


def psp_provider_name() -> str:
    explicit = (os.getenv("TECTONIC_PSP_PROVIDER") or "").strip().lower()
    if explicit in SUPPORTED_GATEWAYS:
        return explicit
    if razorpay_key_id() or razorpay_key_secret():
        return "razorpay"
    if stripe_secret_key():
        return "stripe"
    return "razorpay"


def psp_configured(provider: str | None = None) -> bool:
    target = (provider or psp_provider_name()).strip().lower()
    if target == "razorpay":
        return bool(razorpay_key_id() and razorpay_key_secret())
    if target == "stripe":
        return bool(stripe_secret_key())
    return False


def available_gateways() -> dict[str, dict[str, Any]]:
    rzp_id = razorpay_key_id()
    str_sk = stripe_secret_key()
    return {
        "razorpay": {
            "id": "razorpay",
            "label": "Razorpay",
            "regions": "India & Global",
            "currencies": ["INR", "USD"],
            "methods": ["all", "card", "upi", "netbanking", "wallet", "emi", "paylater"],
            "configured": psp_configured("razorpay"),
            "mode": ("live" if rzp_id.startswith("rzp_live_") else "test") if rzp_id else "unconfigured",
            "webhook_configured": bool(razorpay_webhook_secret()),
        },
        "stripe": {
            "id": "stripe",
            "label": "Stripe",
            "regions": "UK, US, EU & Global",
            "currencies": ["GBP", "USD", "INR"],
            "methods": ["card"],
            "configured": psp_configured("stripe"),
            "mode": ("live" if str_sk.startswith("sk_live_") else "test") if str_sk else "unconfigured",
            "publishable_key": stripe_publishable_key(),
            "webhook_configured": bool(stripe_webhook_secret()),
        },
    }


def webhook_secret(provider: str | None = None) -> str:
    target = (provider or "").strip().lower()
    if target == "stripe":
        return stripe_webhook_secret()
    if target == "razorpay":
        return razorpay_webhook_secret()
    return (razorpay_webhook_secret() or stripe_webhook_secret()).strip()


def redirect_live_to_demo() -> bool:
    """When gateway keys aren't set yet, redirect Live checkout attempts to Demo cleanly."""
    override = (os.getenv("TECTONIC_REDIRECT_LIVE_TO_DEMO") or "").strip().lower()
    if override in ("0", "false", "no", "off"):
        return False
    if override in ("1", "true", "yes", "on"):
        return True
    return not is_production_env()


def tax_rate_for_currency(currency: str) -> tuple[float, str]:
    cur = (currency or "USD").upper()
    if cur == "INR":
        raw = os.getenv("TECTONIC_INR_TAX_RATE") or "0.18"
        try:
            rate = max(0.0, min(0.5, float(raw)))
        except ValueError:
            rate = 0.18
        pct = round(rate * 100, 2)
        return rate, f"GST ({int(pct) if pct == int(pct) else pct}%)"
    if cur == "GBP":
        raw = os.getenv("TECTONIC_GBP_TAX_RATE") or "0.20"
        try:
            rate = max(0.0, min(0.5, float(raw)))
        except ValueError:
            rate = 0.20
        pct = round(rate * 100, 2)
        return rate, f"VAT ({int(pct) if pct == int(pct) else pct}%)"
    raw = os.getenv("TECTONIC_USD_TAX_RATE") or "0.10"
    try:
        rate = max(0.0, min(0.5, float(raw)))
    except ValueError:
        rate = 0.10
    pct = round(rate * 100, 2)
    return rate, f"Sales Tax ({int(pct) if pct == int(pct) else pct}%)"


_TIER_RANK: dict[str, int] = {"starter": 0, "pro": 1, "business": 2, "enterprise": 3}


def reject_raw_card_fields(payload: dict[str, Any]) -> None:
    """Enforce PCI-SAQ-A zero-PAN invariant: reject raw card numbers, CVV, or UPI PIN on the API boundary."""
    for k, v in payload.items():
        if k.strip().lower() in _FORBIDDEN_RAW_CARD_KEYS:
            raise BillingError(
                "RAW_CARD_DATA_FORBIDDEN",
                f"Field '{k}' is forbidden by PCI-SAQ-A policy. Tokenize card inputs in the browser or PSP iframe first.",
                400,
            )
        if (
            isinstance(v, str)
            and k not in (
                "psp_session_id",
                "card_token",
                "preset_id",
                "stripe_session_id",
                "razorpay_payment_id",
                "razorpay_order_id",
                "razorpay_signature",
            )
            and _LONG_DIGIT_RUN.search(v)
        ):
            raise BillingError(
                "RAW_CARD_DATA_FORBIDDEN",
                "Raw card numbers (PAN) must not be transmitted to the Tectonic API.",
                400,
            )


def _invoice_number(mode: str, provider: str = "razorpay") -> str:
    prefix = "INV-DEMO" if mode == "demo" else ("INV-STR" if provider == "stripe" else "INV-RZP")
    stamp = time.strftime("%Y%m%d", time.gmtime())
    suffix = uuid.uuid4().hex[:6].upper()
    return f"{prefix}-{stamp}-{suffix}"


def _mask_vpa(vpa: str) -> str:
    clean = (vpa or "").strip()
    if "@" not in clean:
        return clean[:24] or "upi@bank"
    user, domain = clean.split("@", 1)
    if len(user) <= 2:
        masked_user = user[0] + "*" * max(1, len(user) - 1)
    elif len(user) <= 4:
        masked_user = user[0] + "*" * (len(user) - 2) + user[-1]
    else:
        masked_user = user[:2] + "*" * (len(user) - 4) + user[-2:]
    return f"{masked_user}@{domain}"


def _audit_billing_event(event_type: str, user_id: str, details: dict[str, Any]) -> None:
    """Best-effort emission into the platform audit trail without blocking billing."""
    try:
        from tectonic_runtime import CallContext, get_runtime

        rt = get_runtime()
        if hasattr(rt, "audit"):
            rt.audit.append(
                event_type=event_type,
                source="billing",
                ctx=CallContext(agent_id="billing_checkout", tenant_id=user_id, session_id="billing", role="operator"),
                payload={k: v for k, v in details.items() if k not in _FORBIDDEN_RAW_CARD_KEYS},
            )
    except Exception:
        pass


def get_billing_config() -> dict[str, Any]:
    provider = psp_provider_name()
    rzp_id = razorpay_key_id()
    pricing = get_plan_pricing()
    gateways = available_gateways()
    return {
        "default_mode": default_billing_mode(),
        "allow_mode_switch": allow_mode_switch(),
        "redirect_live_to_demo": redirect_live_to_demo(),
        "psp_provider": provider,
        "gateway_name": "Stripe" if provider == "stripe" else "Razorpay",
        "psp_configured": any(g["configured"] for g in gateways.values()),
        "gateways": gateways,
        "razorpay_key_id": rzp_id,
        "razorpay_mode": gateways["razorpay"]["mode"],
        "stripe_publishable_key": stripe_publishable_key(),
        "stripe_mode": gateways["stripe"]["mode"],
        "razorpay_subscriptions_configured": bool(
            razorpay_plan_id("pro", "monthly")
            or razorpay_plan_id("pro", "annual")
            or razorpay_plan_id("business", "monthly")
            or razorpay_plan_id("business", "annual")
        ),
        "webhook_secret_configured": bool(razorpay_webhook_secret() or stripe_webhook_secret()),
        "pci_scope": "SAQ-A (Zero-PAN backend; Razorpay Standard Checkout & Stripe Hosted Checkout)",
        "tax_rates": {
            "INR": {"rate": tax_rate_for_currency("INR")[0], "label": tax_rate_for_currency("INR")[1]},
            "USD": {"rate": tax_rate_for_currency("USD")[0], "label": tax_rate_for_currency("USD")[1]},
            "GBP": {"rate": tax_rate_for_currency("GBP")[0], "label": tax_rate_for_currency("GBP")[1]},
        },
        "payment_methods": PAYMENT_METHODS,
        "netbanking_banks": NETBANKING_BANKS,
        "wallet_providers": WALLET_PROVIDERS,
        "paylater_providers": PAYLATER_PROVIDERS,
        "emi_tenures": EMI_TENURES,
        "demo_cards": DEMO_CARD_PRESETS,
        "demo_upi_presets": DEMO_UPI_PRESETS,
        "plan_pricing": pricing,
    }


def get_billing_history(user_id: str) -> dict[str, Any]:
    return {
        "payment_methods": BillingRepository.list_payment_methods(user_id),
        "transactions": BillingRepository.list_transactions(user_id),
    }


def get_transaction_status(user_id: str, tx_id: str) -> dict[str, Any]:
    tx = BillingRepository.get_transaction(tx_id, user_id=user_id)
    if not tx:
        raise BillingError("TRANSACTION_NOT_FOUND", "Billing transaction not found.", 404)
    return {
        "transaction": tx,
        "plan_status": entitlements.plan_status(user_id),
    }


@dataclass(frozen=True)
class CheckoutRequest:
    user_id: str
    plan_id: str
    billing_cycle: str
    mode: str
    provider: str
    payment_method: str
    requested_currency: str | None
    card_token: str
    card_brand: str
    card_last4: str
    exp_month: int
    exp_year: int
    cardholder_name: str
    upi_vpa: str
    bank_code: str
    wallet_id: str
    emi_months: int
    paylater_id: str
    demo_outcome: str
    customer_email: str
    customer_phone: str
    auto_renew: bool
    return_origin: str


def _parse_checkout(user_id: str, body: dict[str, Any]) -> CheckoutRequest:
    reject_raw_card_fields(body)
    pricing = get_plan_pricing()

    plan_id = str(body.get("plan_id") or "").strip().lower()
    if plan_id not in pricing or not pricing[plan_id]["billing_supported"]:
        raise BillingError("INVALID_PLAN", f"Plan '{plan_id}' does not support checkout.", 400)

    if plan_id == "starter":
        from .db import SubscriptionRepository

        existing_sub = SubscriptionRepository.get_by_user_id(user_id)
        if existing_sub and existing_sub.get("status") == "expired":
            raise BillingError(
                "TRIAL_EXPIRED",
                "Your 7-day Starter trial has already expired. Please choose Pro or Business.",
                400,
            )

    cycle = str(body.get("billing_cycle") or "monthly").strip().lower()
    if plan_id == "starter":
        cycle = "trial_7d"
    elif cycle not in ("monthly", "annual"):
        raise BillingError("INVALID_CYCLE", "billing_cycle must be 'monthly' or 'annual'.", 400)

    requested_mode = str(body.get("billing_mode") or default_billing_mode()).strip().lower()
    if requested_mode not in ("demo", "live"):
        requested_mode = default_billing_mode()
    # In production (allow_mode_switch == False), the server never lets clients downgrade to demo mode.
    effective_mode = requested_mode if allow_mode_switch() else default_billing_mode()

    payment_method = str(body.get("payment_method") or "card").strip().lower()
    if payment_method not in PAYMENT_METHOD_IDS:
        raise BillingError("INVALID_PAYMENT_METHOD", f"Unsupported payment method '{payment_method}'.", 400)
    if effective_mode == "demo" and payment_method == "all":
        payment_method = "card"

    raw_currency = body.get("currency")
    requested_currency: str | None = None
    if raw_currency is not None and str(raw_currency).strip():
        requested_currency = str(raw_currency).strip().upper()
        if requested_currency not in SUPPORTED_CURRENCIES:
            raise BillingError("INVALID_CURRENCY", "currency must be 'INR', 'USD', or 'GBP'.", 400)

    raw_provider = str(body.get("provider") or "").strip().lower()
    if raw_provider and raw_provider not in SUPPORTED_GATEWAYS:
        raise BillingError("INVALID_GATEWAY", "provider must be 'razorpay' or 'stripe'.", 400)
    if raw_provider:
        provider = raw_provider
    elif requested_currency == "GBP":
        provider = "stripe"
    else:
        provider = psp_provider_name()

    if provider == "razorpay" and requested_currency == "GBP":
        raise BillingError(
            "STRIPE_REQUIRED_FOR_GBP",
            "UK GBP (£) payments are processed via Stripe. Select Stripe as your gateway or switch currency to USD/INR.",
            400,
        )
    if provider == "stripe" and payment_method in INR_ONLY_METHODS:
        raise BillingError(
            "RAZORPAY_REQUIRED_FOR_METHOD",
            f"Payment method '{payment_method}' is available on Razorpay (INR). Switch gateway to Razorpay or choose Cards.",
            400,
        )
    if provider == "stripe" and payment_method == "all":
        payment_method = "card"

    card_token = str(body.get("card_token") or body.get("preset_id") or "").strip()
    cardholder_name = str(body.get("cardholder_name") or "").strip()[:80]
    card_brand = str(body.get("card_brand") or "Visa").strip()[:24] or "Card"
    card_last4 = str(body.get("card_last4") or "4242").strip()
    if payment_method == "card" and effective_mode == "demo":
        if not re.fullmatch(r"\d{4}", card_last4):
            raise BillingError("INVALID_LAST4", "card_last4 must be exactly 4 digits.", 400)
    elif not re.fullmatch(r"\d{4}", card_last4):
        card_last4 = "0000"

    try:
        exp_month = int(body.get("exp_month") or 12)
        exp_year = int(body.get("exp_year") or 2029)
    except (TypeError, ValueError) as exc:
        raise BillingError("INVALID_EXPIRY", "Expiry month and year must be valid integers.", 400) from exc
    if exp_month < 1 or exp_month > 12:
        raise BillingError("INVALID_EXPIRY", "exp_month must be between 1 and 12.", 400)
    if exp_year < 100:
        exp_year += 2000

    upi_vpa = str(body.get("upi_vpa") or "").strip()[:80]
    bank_code = str(body.get("bank_code") or "").strip().upper()[:16]
    wallet_id = str(body.get("wallet_id") or "").strip().lower()[:32]
    paylater_id = str(body.get("paylater_id") or "").strip().lower()[:32]
    try:
        emi_months = int(body.get("emi_months") or 6)
    except (TypeError, ValueError) as exc:
        raise BillingError("INVALID_EMI_TENURE", "emi_months must be an integer.", 400) from exc

    demo_outcome = str(body.get("demo_outcome") or "succeeded").strip().lower()
    if demo_outcome not in ("succeeded", "requires_action", "declined"):
        demo_outcome = "succeeded"

    customer_email = str(body.get("customer_email") or "").strip()[:120]
    customer_phone = re.sub(r"[^+\d]", "", str(body.get("customer_phone") or "").strip())[:16]
    auto_renew = bool(body.get("auto_renew", False))
    raw_origin = str(body.get("return_origin") or "").strip().rstrip("/")
    return_origin = (
        raw_origin
        if re.match(r"^https?://[A-Za-z0-9.\-:]+$", raw_origin)
        else (os.getenv("TECTONIC_PUBLIC_URL") or "http://localhost:5173").strip().rstrip("/")
    )

    return CheckoutRequest(
        user_id=user_id,
        plan_id=plan_id,
        billing_cycle=cycle,
        mode=effective_mode,
        provider=provider,
        payment_method=payment_method,
        requested_currency=requested_currency,
        card_token=card_token,
        card_brand=card_brand,
        card_last4=card_last4,
        exp_month=exp_month,
        exp_year=exp_year,
        cardholder_name=cardholder_name,
        upi_vpa=upi_vpa,
        bank_code=bank_code,
        wallet_id=wallet_id,
        emi_months=emi_months,
        paylater_id=paylater_id,
        demo_outcome=demo_outcome,
        customer_email=customer_email,
        customer_phone=customer_phone,
        auto_renew=auto_renew,
        return_origin=return_origin,
    )


def _resolve_amount_and_currency(req: CheckoutRequest, pricing: dict[str, Any]) -> tuple[int, str, int]:
    """Compute authoritative minor-unit total amount (including discount, proration, tax), currency, and duration."""
    quote = calculate_checkout_quote(
        user_id=req.user_id,
        plan_id=req.plan_id,
        billing_cycle=req.billing_cycle,
        currency=req.requested_currency or ("INR" if req.payment_method in INR_ONLY_METHODS else ""),
        payment_method=req.payment_method,
        auto_renew=req.auto_renew,
    )
    return int(quote["total_cents"]), str(quote["currency"]), int(quote["duration_days"])


def calculate_checkout_quote(
    *,
    user_id: str | None,
    plan_id: str,
    billing_cycle: str = "monthly",
    currency: str = "",
    payment_method: str = "card",
    auto_renew: bool = True,
) -> dict[str, Any]:
    """Server-authoritative pricing calculation: annual 20% discount, proration credit, tax & renewal date."""
    pid = (plan_id or "").strip().lower()
    pricing = get_plan_pricing().get(pid)
    if not pricing or not pricing.get("billing_supported"):
        raise BillingError("INVALID_PLAN", f"Plan '{pid}' does not support checkout calculation.", 400)

    cycle = (billing_cycle or "monthly").strip().lower()
    if pid == "starter":
        cycle = "trial_7d"
    elif cycle not in ("monthly", "annual"):
        cycle = "monthly"

    cur = (currency or "").strip().upper()
    if not cur:
        cur = "INR" if (payment_method in INR_ONLY_METHODS or pid == "starter") else str(pricing.get("currency") or "USD").upper()
    if cur not in SUPPORTED_CURRENCIES:
        cur = "USD"
    if payment_method in INR_ONLY_METHODS and cur != "INR":
        raise BillingError(
            "INR_REQUIRED_FOR_METHOD",
            f"Payment method '{payment_method}' supports INR only. Switch currency to INR or choose Cards.",
            400,
        )

    now = time.time()
    if pid == "starter":
        duration_days = int(pricing.get("trial_days") or 7)
        trial_ends_at = now + duration_days * 86400
        unit_label = "₹1" if cur == "INR" else ("£1" if cur == "GBP" else "$1")
        return {
            "plan_id": "starter",
            "billing_cycle": "trial_7d",
            "currency": cur,
            "duration_days": duration_days,
            "change_type": "trial_verification",
            "previous_plan_id": None,
            "base_cents": 0,
            "annual_discount_cents": 0,
            "annual_discount_pct": 0,
            "plan_subtotal_cents": 0,
            "proration_credit_cents": 0,
            "credit_remaining_cents": 0,
            "taxable_subtotal_cents": 0,
            "tax_rate_pct": 0.0,
            "tax_label": "Verification Hold (0% Tax)",
            "tax_cents": 0,
            "verification_fee_cents": 100,
            "total_cents": 100,
            "refunded_cents": 100,
            "refund_status": "refunded",
            "refund_note": f"{unit_label} card tokenization charge — auto-refunded after verification.",
            "auto_renew": bool(auto_renew),
            "period_start": now,
            "next_renewal_at": trial_ends_at,
        }

    duration_days = 365 if cycle == "annual" else 30
    cur_prefix = "inr_" if cur == "INR" else ("gbp_" if cur == "GBP" else "")
    monthly_rate = int(pricing[f"{cur_prefix}monthly_cents"])
    annual_rate = int(pricing[f"{cur_prefix}annual_cents"])

    if cycle == "annual":
        base_cents = monthly_rate * 12
        plan_subtotal_cents = annual_rate
        annual_discount_cents = max(0, base_cents - plan_subtotal_cents)
        annual_discount_pct = round((annual_discount_cents / base_cents) * 100) if base_cents > 0 else 20
    else:
        base_cents = monthly_rate
        plan_subtotal_cents = monthly_rate
        annual_discount_cents = 0
        annual_discount_pct = 0

    change_type = "new"
    previous_plan_id: str | None = None
    proration_credit_cents = 0
    credit_remaining_cents = 0

    if user_id:
        from .db import SubscriptionRepository

        sub = SubscriptionRepository.get_by_user_id(user_id)
        if sub:
            previous_plan_id = str(sub.get("plan_id") or "").lower() or None
            if previous_plan_id == "starter":
                change_type = "trial_upgrade"
            elif previous_plan_id in ("pro", "business"):
                old_rank = _TIER_RANK.get(previous_plan_id, 0)
                new_rank = _TIER_RANK.get(pid, 0)
                if new_rank > old_rank:
                    change_type = "upgrade"
                elif new_rank < old_rank:
                    change_type = "downgrade"
                else:
                    change_type = "renewal"

                # Prorate unused remaining period value on active paid plan switches (upgrade or downgrade)
                sub_expires = float(sub.get("expires_at") or 0)
                sub_started = float(sub.get("started_at") or now)
                if sub.get("status") == "active" and sub_expires > now and change_type in ("upgrade", "downgrade"):
                    total_period = max(86400.0, sub_expires - sub_started)
                    remaining_ratio = max(0.0, min(1.0, (sub_expires - now) / total_period))
                    prev_pricing = get_plan_pricing().get(previous_plan_id, {})
                    prev_cycle = str(sub.get("billing_cycle") or "monthly").lower()
                    prev_prefix = "inr_" if cur == "INR" else ("gbp_" if cur == "GBP" else "")
                    prev_value = int(
                        prev_pricing.get(f"{prev_prefix}{'annual' if prev_cycle == 'annual' else 'monthly'}_cents", 0)
                    )
                    unused_credit = int(round(prev_value * remaining_ratio))
                    proration_credit_cents = min(plan_subtotal_cents, unused_credit)
                    credit_remaining_cents = max(0, unused_credit - proration_credit_cents)

    taxable_subtotal_cents = max(0, plan_subtotal_cents - proration_credit_cents)
    tax_rate, tax_label = tax_rate_for_currency(cur)
    tax_cents = int(round(taxable_subtotal_cents * tax_rate))
    total_cents = taxable_subtotal_cents + tax_cents

    return {
        "plan_id": pid,
        "billing_cycle": cycle,
        "currency": cur,
        "duration_days": duration_days,
        "change_type": change_type,
        "previous_plan_id": previous_plan_id,
        "base_cents": base_cents,
        "annual_discount_cents": annual_discount_cents,
        "annual_discount_pct": annual_discount_pct,
        "plan_subtotal_cents": plan_subtotal_cents,
        "proration_credit_cents": proration_credit_cents,
        "credit_remaining_cents": credit_remaining_cents,
        "taxable_subtotal_cents": taxable_subtotal_cents,
        "tax_rate_pct": round(tax_rate * 100, 2),
        "tax_label": tax_label,
        "tax_cents": tax_cents,
        "verification_fee_cents": 0,
        "total_cents": total_cents,
        "refunded_cents": 0,
        "refund_status": None,
        "refund_note": None,
        "auto_renew": bool(auto_renew),
        "period_start": now,
        "next_renewal_at": now + duration_days * 86400,
    }


def _enrich_method_details_with_quote(
    base_details: dict[str, Any],
    quote: dict[str, Any],
    *,
    gateway_label: str,
    user_id: str,
    customer_name: str = "",
    customer_email: str = "",
) -> dict[str, Any]:
    """Embed itemized tax, discount, proration, refund & renewal breakdown onto transaction metadata."""
    merged = dict(base_details or {})
    merged["invoice"] = {
        "base_cents": quote["base_cents"],
        "annual_discount_cents": quote["annual_discount_cents"],
        "annual_discount_pct": quote["annual_discount_pct"],
        "plan_subtotal_cents": quote["plan_subtotal_cents"],
        "proration_credit_cents": quote["proration_credit_cents"],
        "credit_remaining_cents": quote["credit_remaining_cents"],
        "taxable_subtotal_cents": quote["taxable_subtotal_cents"],
        "tax_rate_pct": quote["tax_rate_pct"],
        "tax_label": quote["tax_label"],
        "tax_cents": quote["tax_cents"],
        "verification_fee_cents": quote["verification_fee_cents"],
        "total_cents": quote["total_cents"],
        "refunded_cents": quote["refunded_cents"],
        "refund_status": quote["refund_status"],
        "refund_note": quote["refund_note"],
        "change_type": quote["change_type"],
        "previous_plan_id": quote["previous_plan_id"],
        "auto_renew": quote["auto_renew"],
        "period_start": quote["period_start"],
        "next_renewal_at": quote["next_renewal_at"],
        "gateway_label": gateway_label,
        "customer_name": customer_name or "Tectonic Subscriber",
        "customer_email": customer_email or "",
        "user_id": user_id,
    }
    return merged


def process_checkout(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """Execute Demo multi-method checkout or create a Live Razorpay checkout session."""
    req = _parse_checkout(user_id, body)
    quote = calculate_checkout_quote(
        user_id=user_id,
        plan_id=req.plan_id,
        billing_cycle=req.billing_cycle,
        currency=req.requested_currency or ("INR" if req.payment_method in INR_ONLY_METHODS else ""),
        payment_method=req.payment_method,
        auto_renew=req.auto_renew,
    )
    amount_cents = int(quote["total_cents"])
    currency = str(quote["currency"])
    duration_days = int(quote["duration_days"])

    if req.mode == "live":
        return _process_live_checkout(req, amount_cents, currency, quote=quote)
    return _process_demo_checkout(req, amount_cents, currency, duration_days, quote=quote)


def _demo_method_descriptor(req: CheckoutRequest, amount_cents: int, currency: str) -> dict[str, Any]:
    """Validate method-specific Demo inputs and resolve outcome + masked metadata."""
    method = req.payment_method
    if method == "card":
        now_tm = time.gmtime()
        is_card_expired = req.exp_year < now_tm.tm_year or (
            req.exp_year == now_tm.tm_year and req.exp_month < now_tm.tm_mon
        )
        if req.card_token == "tok_demo_decline_0002" or req.card_last4 == "0002":
            return {
                "outcome": "declined",
                "failure_code": "insufficient_funds",
                "failure_message": f"Test card •••• {req.card_last4} declined: Insufficient funds (no charge made).",
                "brand": req.card_brand,
                "last4": req.card_last4,
                "display_label": f"{req.card_brand} •••• {req.card_last4}",
                "challenge_type": "3ds_otp",
                "details": {"method": "card", "network": req.card_brand, "last4": req.card_last4},
            }
        if req.card_token == "tok_demo_expired_0069" or req.card_last4 == "0069" or is_card_expired:
            return {
                "outcome": "declined",
                "failure_code": "expired_card",
                "failure_message": f"Card •••• {req.card_last4} is expired. Try a future expiry date.",
                "brand": req.card_brand,
                "last4": req.card_last4,
                "display_label": f"{req.card_brand} •••• {req.card_last4}",
                "challenge_type": "3ds_otp",
                "details": {"method": "card", "network": req.card_brand, "last4": req.card_last4},
            }
        outcome = "requires_action" if (req.card_token == "tok_demo_3ds_3155" or req.card_last4 == "3155") else "succeeded"
        return {
            "outcome": outcome,
            "brand": req.card_brand,
            "last4": req.card_last4,
            "display_label": f"{req.card_brand} •••• {req.card_last4}",
            "challenge_type": "3ds_otp",
            "details": {"method": "card", "network": req.card_brand, "last4": req.card_last4},
        }

    if method == "upi":
        vpa = req.upi_vpa or "success@razorpay"
        if not _UPI_VPA_RE.match(vpa):
            raise BillingError("INVALID_UPI_VPA", "Enter a valid UPI ID (e.g. name@okaxis or success@razorpay).", 400)
        masked = _mask_vpa(vpa)
        lower_vpa = vpa.lower()
        outcome = req.demo_outcome
        if lower_vpa.startswith("fail@"):
            outcome = "declined"
        elif lower_vpa.startswith(("collect@", "otp@")):
            outcome = "requires_action"
        elif lower_vpa.startswith("success@"):
            outcome = "succeeded"
        return {
            "outcome": outcome,
            "failure_code": "upi_declined",
            "failure_message": f"UPI collect request to {masked} was declined or timed out.",
            "brand": "UPI",
            "last4": "0000",
            "display_label": f"UPI · {masked}",
            "challenge_type": "upi_collect",
            "details": {"method": "upi", "vpa_masked": masked},
        }

    if method == "netbanking":
        valid_banks = {b["code"]: b["name"] for b in NETBANKING_BANKS}
        bank_code = req.bank_code or "HDFC"
        if bank_code not in valid_banks:
            raise BillingError("INVALID_BANK", f"Select a supported bank ({', '.join(sorted(valid_banks))}).", 400)
        bank_name = valid_banks[bank_code]
        return {
            "outcome": req.demo_outcome,
            "failure_code": "bank_auth_failed",
            "failure_message": f"{bank_name} Netbanking authorization failed in Demo mode.",
            "brand": f"Netbanking ({bank_code})",
            "last4": "0000",
            "display_label": f"Netbanking · {bank_name}",
            "challenge_type": "netbanking_otp",
            "details": {"method": "netbanking", "bank_code": bank_code, "bank_name": bank_name},
        }

    if method == "wallet":
        valid_wallets = {w["id"]: w["name"] for w in WALLET_PROVIDERS}
        wallet_id = req.wallet_id or "paytm"
        if wallet_id not in valid_wallets:
            raise BillingError("INVALID_WALLET", "Select a supported wallet provider.", 400)
        wallet_name = valid_wallets[wallet_id]
        return {
            "outcome": req.demo_outcome,
            "failure_code": "wallet_insufficient_balance",
            "failure_message": f"{wallet_name} wallet balance insufficient or authorization declined.",
            "brand": f"Wallet ({wallet_name})",
            "last4": "0000",
            "display_label": f"Wallet · {wallet_name}",
            "challenge_type": "wallet_otp",
            "details": {"method": "wallet", "wallet": wallet_id, "wallet_name": wallet_name},
        }

    if method == "emi":
        tenure = next((t for t in EMI_TENURES if t["months"] == req.emi_months), None)
        if not tenure:
            raise BillingError("INVALID_EMI_TENURE", "Select a valid EMI tenure (3, 6, 9, or 12 months).", 400)
        rate = float(tenure["annual_rate_pct"]) / 100.0
        total_with_interest = round(amount_cents * (1.0 + rate * (req.emi_months / 12.0)))
        per_month = round(total_with_interest / req.emi_months)
        return {
            "outcome": req.demo_outcome,
            "failure_code": "emi_ineligible",
            "failure_message": f"{req.emi_months}-month EMI plan was declined by issuer in Demo mode.",
            "brand": f"EMI ({req.emi_months}m)",
            "last4": req.card_last4 if re.fullmatch(r"\d{4}", req.card_last4) else "4242",
            "display_label": f"EMI {req.emi_months}m · {req.card_brand} •••• {req.card_last4}",
            "challenge_type": "emi_otp",
            "details": {
                "method": "emi",
                "months": req.emi_months,
                "monthly_installment_cents": per_month,
                "currency": currency,
            },
        }

    if method == "paylater":
        valid_pl = {p["id"]: p["name"] for p in PAYLATER_PROVIDERS}
        pl_id = req.paylater_id or "simpl"
        if pl_id not in valid_pl:
            raise BillingError("INVALID_PAYLATER", "Select a supported Pay Later provider.", 400)
        pl_name = valid_pl[pl_id]
        return {
            "outcome": req.demo_outcome,
            "failure_code": "paylater_limit_exceeded",
            "failure_message": f"{pl_name} Pay Later credit limit check declined in Demo mode.",
            "brand": f"Pay Later ({pl_name})",
            "last4": "0000",
            "display_label": f"Pay Later · {pl_name}",
            "challenge_type": "paylater_otp",
            "details": {"method": "paylater", "provider": pl_id, "provider_name": pl_name},
        }

    raise BillingError("INVALID_PAYMENT_METHOD", f"Unsupported demo method '{method}'.", 400)


def _process_demo_checkout(
    req: CheckoutRequest,
    amount_cents: int,
    currency: str,
    duration_days: int,
    quote: dict[str, Any] | None = None,
) -> dict[str, Any]:
    tx_id = f"tx_demo_{uuid.uuid4().hex[:12]}"
    invoice = _invoice_number("demo")
    desc = _demo_method_descriptor(req, amount_cents, currency)
    outcome = desc["outcome"]
    if quote is None:
        quote = calculate_checkout_quote(
            user_id=req.user_id,
            plan_id=req.plan_id,
            billing_cycle=req.billing_cycle,
            currency=currency,
            payment_method=req.payment_method,
            auto_renew=req.auto_renew,
        )
    gateway_label = "Stripe Demo Simulator" if req.provider == "stripe" else "Razorpay Demo Simulator"
    enriched_details = _enrich_method_details_with_quote(
        desc["details"],
        quote,
        gateway_label=gateway_label,
        user_id=req.user_id,
        customer_name=req.cardholder_name or "Demo Subscriber",
        customer_email=req.customer_email,
    )

    if outcome == "declined":
        tx = BillingRepository.create_transaction(
            tx_id=tx_id,
            user_id=req.user_id,
            plan_id=req.plan_id,
            billing_cycle=req.billing_cycle,
            amount_cents=amount_cents,
            currency=currency,
            mode="demo",
            provider="demo_simulator",
            status="declined",
            invoice_number=invoice,
            card_brand=desc["brand"],
            card_last4=desc["last4"],
            payment_method_type=req.payment_method,
            method_details=desc["details"],
            failure_code=desc["failure_code"],
            failure_message=desc["failure_message"],
        )
        _audit_billing_event(
            "BILLING_DEMO_DECLINED",
            req.user_id,
            {"plan_id": req.plan_id, "method": req.payment_method, "last4": desc["last4"]},
        )
        err_code = "CARD_EXPIRED" if desc["failure_code"] == "expired_card" else "CARD_DECLINED"
        raise BillingError(
            err_code,
            tx["failure_message"],
            402,
            {"status": "declined", "transaction": tx},
        )

    pm_id = f"pm_demo_{uuid.uuid4().hex[:10]}"
    pm = BillingRepository.save_payment_method(
        method_id=pm_id,
        user_id=req.user_id,
        provider="demo_simulator",
        mode="demo",
        brand=desc["brand"],
        last4=desc["last4"],
        exp_month=req.exp_month,
        exp_year=req.exp_year,
        cardholder_name=req.cardholder_name or "Demo Subscriber",
        psp_payment_method_id=req.card_token or f"tok_demo_{req.payment_method}_{desc['last4']}",
        method_type=req.payment_method,
        display_label=desc["display_label"],
        details=desc["details"],
    )

    if outcome == "requires_action":
        tx = BillingRepository.create_transaction(
            tx_id=tx_id,
            user_id=req.user_id,
            plan_id=req.plan_id,
            billing_cycle=req.billing_cycle,
            amount_cents=amount_cents,
            currency=currency,
            mode="demo",
            provider="demo_simulator",
            status="requires_action",
            invoice_number=invoice,
            payment_method_id=pm_id,
            card_brand=desc["brand"],
            card_last4=desc["last4"],
            payment_method_type=req.payment_method,
            method_details=enriched_details,
            psp_session_id=f"3ds_{tx_id}",
        )
        return {
            "status": "requires_action",
            "mode": "demo",
            "payment_method_type": req.payment_method,
            "challenge_type": desc["challenge_type"],
            "challenge_id": tx_id,
            "demo_otp_hint": "123456",
            "transaction": tx,
            "payment_method": pm,
        }

    tx = BillingRepository.create_transaction(
        tx_id=tx_id,
        user_id=req.user_id,
        plan_id=req.plan_id,
        billing_cycle=req.billing_cycle,
        amount_cents=amount_cents,
        currency=currency,
        mode="demo",
        provider="demo_simulator",
        status="succeeded",
        invoice_number=invoice,
        payment_method_id=pm_id,
        card_brand=desc["brand"],
        card_last4=desc["last4"],
        payment_method_type=req.payment_method,
        method_details=enriched_details,
        psp_session_id=f"sim_{tx_id}",
    )
    entitlements.activate_paid_subscription(
        req.user_id,
        req.plan_id,
        duration_days=duration_days,
        auto_renew=req.auto_renew,
        billing_cycle=req.billing_cycle,
        currency=currency,
    )
    _audit_billing_event(
        "BILLING_DEMO_SUCCEEDED",
        req.user_id,
        {"plan_id": req.plan_id, "tx_id": tx_id, "method": req.payment_method, "last4": desc["last4"]},
    )
    return {
        "status": "succeeded",
        "mode": "demo",
        "transaction": tx,
        "payment_method": pm,
        "plan_status": entitlements.plan_status(req.user_id),
    }


def confirm_demo_3ds(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """Complete a simulated 3DS / UPI Collect / Bank / Wallet / EMI / PayLater challenge."""
    tx_id = str(body.get("challenge_id") or body.get("tx_id") or "").strip()
    action = str(body.get("action") or "approve").strip().lower()
    otp = str(body.get("otp") or "").strip()

    if not tx_id:
        raise BillingError("MISSING_CHALLENGE", "challenge_id is required.", 400)
    tx = BillingRepository.get_transaction(tx_id, user_id=user_id)
    if not tx:
        raise BillingError("CHALLENGE_NOT_FOUND", "Verification challenge transaction not found.", 404)
    if tx["status"] != "requires_action":
        raise BillingError("INVALID_CHALLENGE_STATE", f"Transaction is already {tx['status']}.", 409)

    if action == "fail" or (otp and otp != "123456"):
        updated = BillingRepository.update_transaction(
            tx_id,
            status="declined",
            failure_code="3ds_authentication_failed",
            failure_message="Payment authentication failed or was cancelled (demo OTP is 123456).",
        )
        raise BillingError(
            "3DS_FAILED",
            updated["failure_message"] if updated else "Payment authentication failed.",
            402,
            {"status": "declined", "transaction": updated},
        )

    duration_days = 7 if tx["plan_id"] == "starter" else (365 if tx["billing_cycle"] == "annual" else 30)
    updated, newly_completed = BillingRepository.complete_transaction_once(tx_id)
    if newly_completed:
        tx_inv = (updated.get("method_details") or {}).get("invoice") if updated else None
        entitlements.activate_paid_subscription(
            user_id,
            tx["plan_id"],
            duration_days=duration_days,
            auto_renew=bool(tx_inv.get("auto_renew", True)) if isinstance(tx_inv, dict) else True,
            billing_cycle=tx.get("billing_cycle"),
            currency=tx.get("currency"),
        )
    _audit_billing_event("BILLING_DEMO_3DS_SUCCEEDED", user_id, {"plan_id": tx["plan_id"], "tx_id": tx_id})
    return {
        "status": "succeeded",
        "mode": "demo",
        "transaction": updated,
        "plan_status": entitlements.plan_status(user_id),
    }


# --- Razorpay HTTP & Crypto Helpers ---------------------------------------------------------------
def _razorpay_request(method: str, path: str, json_body: dict[str, Any] | None = None) -> dict[str, Any]:
    key_id = razorpay_key_id()
    key_secret = razorpay_key_secret()
    if not key_id or not key_secret:
        raise BillingError(
            "RAZORPAY_NOT_CONFIGURED",
            "Razorpay API keys (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured on the server.",
            503,
        )
    url = f"{RAZORPAY_API_BASE}{path}"
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.request(
                method.upper(),
                url,
                auth=(key_id, key_secret),
                json=json_body,
                headers={"Accept": "application/json"},
            )
    except httpx.HTTPError as exc:
        raise BillingError(
            "RAZORPAY_NETWORK_ERROR",
            f"Could not reach Razorpay API: {exc}",
            502,
        ) from exc

    data: dict[str, Any] = {}
    try:
        parsed = resp.json()
        if isinstance(parsed, dict):
            data = parsed
    except Exception:
        data = {}

    if resp.status_code >= 400:
        err = data.get("error") if isinstance(data.get("error"), dict) else {}
        desc = err.get("description") or data.get("message") or f"Razorpay API error ({resp.status_code})"
        code = err.get("code") or "RAZORPAY_API_ERROR"
        raise BillingError(str(code), str(desc), 502 if resp.status_code >= 500 else 400)

    return data


def _verify_razorpay_order_signature(order_id: str, payment_id: str, signature: str, secret: str) -> bool:
    payload = f"{order_id}|{payment_id}".encode("utf-8")
    expected = hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature.strip())


def _verify_razorpay_subscription_signature(payment_id: str, subscription_id: str, signature: str, secret: str) -> bool:
    payload = f"{payment_id}|{subscription_id}".encode("utf-8")
    expected = hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature.strip())


def _extract_razorpay_payment_metadata(payment: dict[str, Any]) -> dict[str, Any]:
    """Build masked payment method metadata from a verified Razorpay payment entity (never raw PAN)."""
    method = str(payment.get("method") or "card").strip().lower()
    if method == "card":
        card = payment.get("card") if isinstance(payment.get("card"), dict) else {}
        network = str(card.get("network") or "Card").strip() or "Card"
        card_type = str(card.get("type") or "").strip().lower()
        last4 = str(card.get("last4") or "0000").strip()
        if not re.fullmatch(r"\d{4}", last4):
            last4 = "0000"
        name = str(card.get("name") or "").strip()[:80]
        label = f"{network} •••• {last4}"
        return {
            "method_type": "card",
            "brand": network,
            "last4": last4,
            "exp_month": 12,
            "exp_year": 2029,
            "cardholder_name": name,
            "display_label": label,
            "psp_payment_method_id": str(payment.get("token_id") or payment.get("id") or ""),
            "details": {
                "method": "card",
                "network": network,
                "card_type": card_type,
                "issuer": card.get("issuer"),
                "last4": last4,
            },
        }

    if method == "upi":
        vpa_raw = str(payment.get("vpa") or (payment.get("upi") or {}).get("vpa") or "upi@bank")
        masked = _mask_vpa(vpa_raw)
        return {
            "method_type": "upi",
            "brand": "UPI",
            "last4": "0000",
            "exp_month": 12,
            "exp_year": 2029,
            "cardholder_name": "",
            "display_label": f"UPI · {masked}",
            "psp_payment_method_id": str(payment.get("token_id") or payment.get("id") or ""),
            "details": {"method": "upi", "vpa_masked": masked},
        }

    if method == "netbanking":
        bank = str(payment.get("bank") or "Netbanking").strip()
        return {
            "method_type": "netbanking",
            "brand": f"Netbanking ({bank})",
            "last4": "0000",
            "exp_month": 12,
            "exp_year": 2029,
            "cardholder_name": "",
            "display_label": f"Netbanking · {bank}",
            "psp_payment_method_id": str(payment.get("id") or ""),
            "details": {"method": "netbanking", "bank_code": bank},
        }

    if method == "wallet":
        wallet = str(payment.get("wallet") or "Wallet").strip()
        return {
            "method_type": "wallet",
            "brand": f"Wallet ({wallet.title()})",
            "last4": "0000",
            "exp_month": 12,
            "exp_year": 2029,
            "cardholder_name": "",
            "display_label": f"Wallet · {wallet.title()}",
            "psp_payment_method_id": str(payment.get("id") or ""),
            "details": {"method": "wallet", "wallet": wallet},
        }

    if method == "emi":
        card = payment.get("card") if isinstance(payment.get("card"), dict) else {}
        network = str(card.get("network") or "EMI").strip()
        last4 = str(card.get("last4") or "0000").strip()
        if not re.fullmatch(r"\d{4}", last4):
            last4 = "0000"
        return {
            "method_type": "emi",
            "brand": f"EMI ({network})",
            "last4": last4,
            "exp_month": 12,
            "exp_year": 2029,
            "cardholder_name": "",
            "display_label": f"EMI · {network} •••• {last4}" if last4 != "0000" else f"EMI · {network}",
            "psp_payment_method_id": str(payment.get("id") or ""),
            "details": {"method": "emi", "network": network, "last4": last4},
        }

    if method == "paylater":
        provider = str(payment.get("wallet") or "Pay Later").strip()
        return {
            "method_type": "paylater",
            "brand": f"Pay Later ({provider.title()})",
            "last4": "0000",
            "exp_month": 12,
            "exp_year": 2029,
            "cardholder_name": "",
            "display_label": f"Pay Later · {provider.title()}",
            "psp_payment_method_id": str(payment.get("id") or ""),
            "details": {"method": "paylater", "provider": provider},
        }

    return {
        "method_type": method or "other",
        "brand": method.title() or "Razorpay",
        "last4": "0000",
        "exp_month": 12,
        "exp_year": 2029,
        "cardholder_name": "",
        "display_label": method.title() or "Razorpay",
        "psp_payment_method_id": str(payment.get("id") or ""),
        "details": {"method": method},
    }


def _finalize_live_payment_record(
    *,
    tx: dict[str, Any],
    provider: str,
    meta: dict[str, Any],
    payment_id: str | None = None,
    order_id: str | None = None,
    subscription_id: str | None = None,
    source: str,
) -> dict[str, Any]:
    """Atomically settle a verified Razorpay or Stripe payment, save masked method, and unlock plan once."""
    pm_prefix = "pm_str_" if provider == "stripe" else "pm_rzp_"
    pm_id = f"{pm_prefix}{uuid.uuid4().hex[:10]}"
    existing_details = dict(tx.get("method_details") or {})
    merged_tx_details = {**existing_details, **meta["details"]}

    updated_tx, newly_completed = BillingRepository.complete_transaction_once(
        tx["id"],
        payment_method_id=pm_id if not tx.get("payment_method_id") else None,
        payment_method_type=meta["method_type"],
        card_brand=meta["brand"],
        card_last4=meta["last4"],
        psp_order_id=order_id or tx.get("psp_order_id"),
        psp_payment_id=payment_id or tx.get("psp_payment_id"),
        psp_subscription_id=subscription_id or tx.get("psp_subscription_id"),
        method_details=merged_tx_details,
    )

    pm = None
    if newly_completed:
        pm = BillingRepository.save_payment_method(
            method_id=pm_id,
            user_id=tx["user_id"],
            provider=provider,
            mode="live",
            brand=meta["brand"],
            last4=meta["last4"],
            exp_month=meta["exp_month"],
            exp_year=meta["exp_year"],
            cardholder_name=meta["cardholder_name"],
            psp_payment_method_id=meta["psp_payment_method_id"] or payment_id or tx["id"],
            method_type=meta["method_type"],
            display_label=meta["display_label"],
            details=meta["details"],
        )
        duration_days = 7 if tx["plan_id"] == "starter" else (365 if tx["billing_cycle"] == "annual" else 30)
        inv = merged_tx_details.get("invoice") if isinstance(merged_tx_details.get("invoice"), dict) else {}
        entitlements.activate_paid_subscription(
            tx["user_id"],
            tx["plan_id"],
            duration_days=duration_days,
            auto_renew=bool(inv.get("auto_renew", True)),
            billing_cycle=tx.get("billing_cycle"),
            currency=tx.get("currency"),
        )
        _audit_billing_event(
            f"BILLING_{provider.upper()}_{source.upper()}_ACTIVATED",
            tx["user_id"],
            {
                "plan_id": tx["plan_id"],
                "tx_id": tx["id"],
                "payment_id": payment_id,
                "method": meta["method_type"],
            },
        )
    else:
        existing_pms = BillingRepository.list_payment_methods(tx["user_id"])
        pm = existing_pms[0] if existing_pms else None

    return {
        "status": "succeeded",
        "mode": "live",
        "provider": provider,
        "already_processed": not newly_completed,
        "transaction": updated_tx,
        "payment_method": pm,
        "plan_status": entitlements.plan_status(tx["user_id"]),
    }


def _complete_razorpay_payment_record(
    *,
    tx: dict[str, Any],
    payment: dict[str, Any],
    order_id: str | None = None,
    subscription_id: str | None = None,
    source: str,
) -> dict[str, Any]:
    """Validate Razorpay payment amount/currency, save masked method, and activate plan idempotently."""
    payment_id = str(payment.get("id") or "").strip()
    rzp_amount = payment.get("amount")
    rzp_currency = str(payment.get("currency") or "").strip().upper()
    if rzp_amount is not None and int(rzp_amount) != int(tx["amount_cents"]):
        raise BillingError(
            "AMOUNT_MISMATCH",
            f"Razorpay payment amount ({rzp_amount}) does not match order amount ({tx['amount_cents']}).",
            400,
        )
    if rzp_currency and rzp_currency != str(tx["currency"]).upper():
        raise BillingError(
            "CURRENCY_MISMATCH",
            f"Razorpay payment currency ({rzp_currency}) does not match order currency ({tx['currency']}).",
            400,
        )

    meta = _extract_razorpay_payment_metadata(payment)
    return _finalize_live_payment_record(
        tx=tx,
        provider="razorpay",
        meta=meta,
        payment_id=payment_id,
        order_id=order_id,
        subscription_id=subscription_id,
        source=source,
    )


def _stripe_request(
    method: str,
    path: str,
    form_body: dict[str, str] | None = None,
    params: list[tuple[str, str]] | None = None,
) -> dict[str, Any]:
    """Call Stripe REST API v1 using form-urlencoded payloads and Secret Key."""
    secret = stripe_secret_key()
    if not secret:
        raise BillingError("STRIPE_NOT_CONFIGURED", "Stripe secret key is not configured.", 503)

    url = f"{STRIPE_API_BASE}{path}"
    try:
        with httpx.Client(timeout=20.0) as client:
            resp = client.request(
                method.upper(),
                url,
                headers={"Authorization": f"Bearer {secret}", "Accept": "application/json"},
                data=form_body,
                params=params,
            )
    except httpx.HTTPError as exc:
        raise BillingError("STRIPE_NETWORK_ERROR", f"Could not reach Stripe API: {exc}", 502) from exc

    data: dict[str, Any] = {}
    try:
        parsed = resp.json()
        if isinstance(parsed, dict):
            data = parsed
    except Exception:
        data = {}

    if resp.status_code >= 400:
        err = data.get("error") if isinstance(data.get("error"), dict) else {}
        desc = err.get("message") or data.get("message") or f"Stripe API error ({resp.status_code})"
        code = err.get("code") or "STRIPE_API_ERROR"
        raise BillingError(str(code), str(desc), 502 if resp.status_code >= 500 else 400)

    return data


def _extract_stripe_payment_metadata(session_obj: dict[str, Any]) -> dict[str, Any]:
    """Build masked payment method metadata from a paid Stripe Checkout Session or PaymentIntent."""
    pi = session_obj.get("payment_intent")
    pm = pi.get("payment_method") if isinstance(pi, dict) else {}
    card = pm.get("card") if isinstance(pm, dict) and isinstance(pm.get("card"), dict) else {}
    brand = str(card.get("brand") or "Card").strip().title() or "Card"
    last4 = str(card.get("last4") or "0000").strip()
    if not re.fullmatch(r"\d{4}", last4):
        last4 = "0000"
    exp_month = int(card.get("exp_month") or 12)
    exp_year = int(card.get("exp_year") or 2029)
    pm_id = str(pm.get("id") or (pi.get("id") if isinstance(pi, dict) else "") or session_obj.get("id") or "")
    label = f"{brand} •••• {last4}" if last4 != "0000" else f"Stripe · {brand}"
    return {
        "method_type": "card",
        "brand": brand,
        "last4": last4,
        "exp_month": exp_month,
        "exp_year": exp_year,
        "cardholder_name": str((session_obj.get("customer_details") or {}).get("name") or "").strip()[:80],
        "display_label": label,
        "psp_payment_method_id": pm_id,
        "details": {"method": "card", "provider": "stripe", "network": brand, "last4": last4},
    }


def _create_stripe_checkout_session(
    req: CheckoutRequest,
    tx_id: str,
    invoice: str,
    amount_cents: int,
    currency: str,
    quote: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from .db import UserRepository

    user = UserRepository.get_by_id(req.user_id) or {}
    plan_label = get_plan_pricing()[req.plan_id]["plan_id"].title()
    cycle_label = "7-Day Trial Verification (Auto-Refunded)" if req.plan_id == "starter" else f"{req.billing_cycle.title()} Plan"

    origin = req.return_origin or "http://localhost:5173"
    success_url = f"{origin}/?billing_stripe_status=success&tx_id={tx_id}&session_id={{CHECKOUT_SESSION_ID}}"
    cancel_url = f"{origin}/?billing_stripe_status=cancelled&tx_id={tx_id}"

    form_data: dict[str, str] = {
        "mode": "payment",
        "payment_method_types[0]": "card",
        "line_items[0][price_data][currency]": currency.lower(),
        "line_items[0][price_data][unit_amount]": str(amount_cents),
        "line_items[0][price_data][product_data][name]": f"Tectonic {plan_label} ({cycle_label})",
        "line_items[0][quantity]": "1",
        "client_reference_id": tx_id,
        "success_url": success_url,
        "cancel_url": cancel_url,
        "metadata[tx_id]": tx_id,
        "metadata[user_id]": req.user_id,
        "metadata[plan_id]": req.plan_id,
        "metadata[billing_cycle]": req.billing_cycle,
        "metadata[currency]": currency,
        "metadata[invoice_number]": invoice,
        "metadata[auto_renew]": "true" if req.auto_renew else "false",
    }
    cust_email = req.customer_email or str(user.get("email") or "").strip()
    if cust_email and "@" in cust_email:
        form_data["customer_email"] = cust_email

    session_res = _stripe_request("POST", "/checkout/sessions", form_body=form_data)
    stripe_session_id = str(session_res.get("id") or "").strip()
    checkout_url = str(session_res.get("url") or "").strip()
    if not stripe_session_id:
        raise BillingError("STRIPE_SESSION_ERROR", "Stripe did not return a Checkout Session id.", 502)

    if quote is None:
        quote = calculate_checkout_quote(
            user_id=req.user_id,
            plan_id=req.plan_id,
            billing_cycle=req.billing_cycle,
            currency=currency,
            payment_method="card",
            auto_renew=req.auto_renew,
        )
    str_details = _enrich_method_details_with_quote(
        {"preferred_method": "card", "provider": "stripe", "auto_renew": bool(req.auto_renew)},
        quote,
        gateway_label="Stripe Checkout",
        user_id=req.user_id,
        customer_name=req.cardholder_name or str(user.get("username") or "Tectonic User"),
        customer_email=cust_email,
    )

    tx = BillingRepository.create_transaction(
        tx_id=tx_id,
        user_id=req.user_id,
        plan_id=req.plan_id,
        billing_cycle=req.billing_cycle,
        amount_cents=amount_cents,
        currency=currency,
        mode="live",
        provider="stripe",
        status="pending",
        invoice_number=invoice,
        card_brand="STRIPE",
        card_last4="0000",
        payment_method_type="card",
        psp_session_id=stripe_session_id,
        method_details=str_details,
    )
    _audit_billing_event(
        "BILLING_STRIPE_SESSION_CREATED",
        req.user_id,
        {"plan_id": req.plan_id, "tx_id": tx_id, "session_id": stripe_session_id, "currency": currency},
    )
    return {
        "status": "pending",
        "mode": "live",
        "provider": "stripe",
        "session_id": stripe_session_id,
        "tx_id": tx_id,
        "transaction": tx,
        "stripe": {
            "session_id": stripe_session_id,
            "checkout_url": checkout_url,
            "publishable_key": stripe_publishable_key(),
            "amount": amount_cents,
            "currency": currency,
        },
        "message": "Stripe Checkout Session created. Complete card payment on Stripe's hosted page.",
    }


def verify_stripe_session(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """Retrieve a Stripe Checkout Session server-side, verify payment_status == 'paid', and activate plan."""
    reject_raw_card_fields(body)
    if not stripe_secret_key():
        raise BillingError("STRIPE_NOT_CONFIGURED", "Stripe secret key is not configured.", 503)

    tx_id = str(body.get("tx_id") or "").strip()
    session_id = str(body.get("session_id") or body.get("stripe_session_id") or "").strip()
    if not session_id and not tx_id:
        raise BillingError("MISSING_STRIPE_SESSION", "session_id or tx_id is required.", 400)

    tx = BillingRepository.get_transaction(tx_id, user_id=user_id) if tx_id else None
    if tx is None and session_id:
        tx = BillingRepository.get_transaction_by_psp_ref(session_id=session_id)
        if tx and tx["user_id"] != user_id:
            tx = None
    if tx is None:
        raise BillingError("TRANSACTION_NOT_FOUND", "Matching Stripe transaction not found for this account.", 404)

    target_session_id = session_id or str(tx.get("psp_session_id") or "")
    if not target_session_id:
        raise BillingError("MISSING_STRIPE_SESSION", "No Stripe Checkout Session ID associated with transaction.", 400)

    if tx["status"] == "succeeded":
        existing_pms = BillingRepository.list_payment_methods(user_id)
        return {
            "status": "succeeded",
            "mode": "live",
            "provider": "stripe",
            "already_processed": True,
            "transaction": tx,
            "payment_method": existing_pms[0] if existing_pms else None,
            "plan_status": entitlements.plan_status(user_id),
        }

    session_obj = _stripe_request(
        "GET",
        f"/checkout/sessions/{target_session_id}",
        params=[("expand[]", "payment_intent.payment_method")],
    )
    payment_status = str(session_obj.get("payment_status") or "").strip().lower()
    if payment_status != "paid":
        raise BillingError(
            "PAYMENT_NOT_PAID",
            f"Stripe session status is '{payment_status or 'unpaid'}', expected 'paid'.",
            402,
        )

    amt = session_obj.get("amount_total")
    cur = str(session_obj.get("currency") or "").strip().upper()
    if amt is not None and int(amt) != int(tx["amount_cents"]):
        raise BillingError(
            "AMOUNT_MISMATCH",
            f"Stripe paid amount ({amt}) does not match order amount ({tx['amount_cents']}).",
            400,
        )
    if cur and cur != str(tx["currency"]).upper():
        raise BillingError(
            "CURRENCY_MISMATCH",
            f"Stripe currency ({cur}) does not match order currency ({tx['currency']}).",
            400,
        )

    meta = _extract_stripe_payment_metadata(session_obj)
    pi = session_obj.get("payment_intent")
    pi_id = str(pi.get("id") if isinstance(pi, dict) else pi or target_session_id)
    return _finalize_live_payment_record(
        tx=tx,
        provider="stripe",
        meta=meta,
        payment_id=pi_id,
        source="verify",
    )


def _process_live_checkout(
    req: CheckoutRequest,
    amount_cents: int,
    currency: str,
    quote: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Create a pending server-authoritative Razorpay or Stripe checkout session (or redirect to Demo)."""
    provider = req.provider if req.provider in SUPPORTED_GATEWAYS else psp_provider_name()
    tx_id = f"tx_live_{uuid.uuid4().hex[:12]}"
    invoice = _invoice_number("live", provider=provider)

    if not psp_configured(provider):
        session_id = f"cs_{provider}_{uuid.uuid4().hex[:14]}"
        gateway_title = "Stripe" if provider == "stripe" else "Razorpay"
        required_keys = (
            "STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY, STRIPE_WEBHOOK_SECRET"
            if provider == "stripe"
            else "RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET"
        )
        should_redirect = redirect_live_to_demo()
        return {
            "status": "redirect_demo" if should_redirect else "psp_unconfigured",
            "redirect_to_demo": should_redirect,
            "mode": "live",
            "provider": provider,
            "quote": quote,
            "message": (
                f"{gateway_title} API keys are not configured yet — redirecting payment authorization to Demo Simulator "
                "(tax, proration, tokenization refund & invoice are computed live)."
                if should_redirect
                else f"{gateway_title} Gateway requires server keys ({required_keys}) before collecting real payments."
            ),
            "checkout_session_preview": {
                "session_id": session_id,
                "provider": provider,
                "plan_id": req.plan_id,
                "billing_cycle": req.billing_cycle,
                "payment_method": req.payment_method,
                "amount_cents": amount_cents,
                "currency": currency,
                "metadata": {"tx_id": tx_id, "user_id": req.user_id, "plan_id": req.plan_id},
                "verify_endpoint": "/api/billing/stripe/verify" if provider == "stripe" else "/api/billing/razorpay/verify",
                "webhook_activation": (
                    "/api/billing/webhook (Stripe-Signature verified)"
                    if provider == "stripe"
                    else "/api/billing/webhook (X-Razorpay-Signature verified)"
                ),
            },
        }

    if provider == "razorpay":
        return _create_razorpay_checkout_session(req, tx_id, invoice, amount_cents, currency, quote=quote)
    return _create_stripe_checkout_session(req, tx_id, invoice, amount_cents, currency, quote=quote)


def _create_razorpay_checkout_session(
    req: CheckoutRequest,
    tx_id: str,
    invoice: str,
    amount_cents: int,
    currency: str,
    quote: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from .db import UserRepository

    user = UserRepository.get_by_id(req.user_id) or {}
    notes = {
        "tx_id": tx_id,
        "user_id": req.user_id,
        "plan_id": req.plan_id,
        "billing_cycle": req.billing_cycle,
        "preferred_method": req.payment_method,
        "invoice_number": invoice,
    }

    rzp_sub_id: str | None = None
    rzp_order_id: str | None = None
    configured_plan_id = razorpay_plan_id(req.plan_id, req.billing_cycle) if req.auto_renew and req.plan_id != "starter" else ""

    if configured_plan_id:
        sub_res = _razorpay_request(
            "POST",
            "/subscriptions",
            {
                "plan_id": configured_plan_id,
                "total_count": 10 if req.billing_cycle == "annual" else 120,
                "quantity": 1,
                "customer_notify": 1,
                "notes": notes,
            },
        )
        rzp_sub_id = str(sub_res.get("id") or "").strip()
        if not rzp_sub_id:
            raise BillingError("RAZORPAY_SUBSCRIPTION_ERROR", "Razorpay did not return a subscription id.", 502)
        session_id = rzp_sub_id
    else:
        order_res = _razorpay_request(
            "POST",
            "/orders",
            {
                "amount": amount_cents,
                "currency": currency,
                "receipt": invoice[:40],
                "notes": notes,
            },
        )
        rzp_order_id = str(order_res.get("id") or "").strip()
        if not rzp_order_id:
            raise BillingError("RAZORPAY_ORDER_ERROR", "Razorpay did not return an order id.", 502)
        session_id = rzp_order_id

    if quote is None:
        quote = calculate_checkout_quote(
            user_id=req.user_id,
            plan_id=req.plan_id,
            billing_cycle=req.billing_cycle,
            currency=currency,
            payment_method=req.payment_method,
            auto_renew=req.auto_renew,
        )
    rzp_details = _enrich_method_details_with_quote(
        {"preferred_method": req.payment_method, "auto_renew": bool(rzp_sub_id or req.auto_renew)},
        quote,
        gateway_label="Razorpay Standard Checkout",
        user_id=req.user_id,
        customer_name=req.cardholder_name or str(user.get("username") or "Tectonic User"),
        customer_email=req.customer_email or str(user.get("email") or ""),
    )

    tx = BillingRepository.create_transaction(
        tx_id=tx_id,
        user_id=req.user_id,
        plan_id=req.plan_id,
        billing_cycle=req.billing_cycle,
        amount_cents=amount_cents,
        currency=currency,
        mode="live",
        provider="razorpay",
        status="pending",
        invoice_number=invoice,
        card_brand=req.payment_method.upper(),
        card_last4="0000",
        payment_method_type=req.payment_method,
        psp_session_id=session_id,
        psp_order_id=rzp_order_id,
        psp_subscription_id=rzp_sub_id,
        method_details=rzp_details,
    )
    _audit_billing_event(
        "BILLING_RAZORPAY_ORDER_CREATED",
        req.user_id,
        {"plan_id": req.plan_id, "tx_id": tx_id, "order_id": rzp_order_id, "subscription_id": rzp_sub_id},
    )

    plan_label = get_plan_pricing()[req.plan_id]["plan_id"].title()
    cycle_label = "7-Day Trial Verification" if req.plan_id == "starter" else f"{req.billing_cycle.title()} Plan"
    prefill: dict[str, Any] = {
        "name": req.cardholder_name or user.get("username") or "Tectonic Builder",
        "email": req.customer_email or user.get("email") or "",
    }
    if req.customer_phone:
        prefill["contact"] = req.customer_phone
    if req.payment_method in ("card", "upi", "netbanking", "wallet", "emi"):
        prefill["method"] = req.payment_method

    return {
        "status": "pending",
        "mode": "live",
        "provider": "razorpay",
        "session_id": session_id,
        "tx_id": tx_id,
        "transaction": tx,
        "razorpay": {
            "key_id": razorpay_key_id(),
            "order_id": rzp_order_id,
            "subscription_id": rzp_sub_id,
            "amount": amount_cents,
            "currency": currency,
            "name": "Tectonic Agent Studio",
            "description": f"{plan_label} · {cycle_label}",
            "preferred_method": req.payment_method,
            "prefill": prefill,
            "notes": notes,
        },
        "message": "Razorpay checkout initialized. Complete payment in the Razorpay window.",
    }


def verify_razorpay_payment(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """Cryptographically verify Razorpay Checkout callback + confirm payment status via Razorpay REST API."""
    reject_raw_card_fields(body)
    secret = razorpay_key_secret()
    if not secret or not razorpay_key_id():
        raise BillingError("RAZORPAY_NOT_CONFIGURED", "Razorpay server keys are not configured.", 503)

    tx_id = str(body.get("tx_id") or "").strip()
    payment_id = str(body.get("razorpay_payment_id") or "").strip()
    order_id = str(body.get("razorpay_order_id") or "").strip()
    subscription_id = str(body.get("razorpay_subscription_id") or "").strip()
    signature = str(body.get("razorpay_signature") or "").strip()

    if not payment_id or not signature or (not order_id and not subscription_id):
        raise BillingError(
            "MISSING_RAZORPAY_FIELDS",
            "razorpay_payment_id, razorpay_signature, and razorpay_order_id (or razorpay_subscription_id) are required.",
            400,
        )

    tx = BillingRepository.get_transaction(tx_id, user_id=user_id) if tx_id else None
    if tx is None:
        tx = BillingRepository.get_transaction_by_psp_ref(order_id=order_id or None, subscription_id=subscription_id or None)
        if tx and tx["user_id"] != user_id:
            tx = None
    if tx is None:
        raise BillingError("TRANSACTION_NOT_FOUND", "Matching pending transaction not found for this account.", 404)

    if order_id and tx.get("psp_order_id") and tx["psp_order_id"] != order_id:
        raise BillingError("ORDER_MISMATCH", "Razorpay order_id does not match this transaction.", 400)
    if subscription_id and tx.get("psp_subscription_id") and tx["psp_subscription_id"] != subscription_id:
        raise BillingError("SUBSCRIPTION_MISMATCH", "Razorpay subscription_id does not match this transaction.", 400)

    sig_ok = (
        _verify_razorpay_subscription_signature(payment_id, subscription_id, signature, secret)
        if subscription_id
        else _verify_razorpay_order_signature(order_id, payment_id, signature, secret)
    )
    if not sig_ok:
        BillingRepository.update_transaction(
            tx["id"],
            status="declined",
            psp_payment_id=payment_id,
            failure_code="invalid_signature",
            failure_message="Razorpay payment signature verification failed.",
        )
        raise BillingError("INVALID_RAZORPAY_SIGNATURE", "Razorpay payment signature verification failed.", 401)

    # If webhook already settled this transaction, return idempotently without duplicate activation.
    if tx["status"] == "succeeded":
        existing_pms = BillingRepository.list_payment_methods(user_id)
        return {
            "status": "succeeded",
            "mode": "live",
            "provider": "razorpay",
            "already_processed": True,
            "transaction": tx,
            "payment_method": existing_pms[0] if existing_pms else None,
            "plan_status": entitlements.plan_status(user_id),
        }

    # Authoritative server-to-server payment check via Razorpay API
    payment = _razorpay_request("GET", f"/payments/{payment_id}")
    if order_id and payment.get("order_id") and str(payment.get("order_id")) != order_id:
        raise BillingError("ORDER_MISMATCH", "Verified Razorpay payment belongs to a different order.", 400)

    pay_status = str(payment.get("status") or "").strip().lower()
    if pay_status == "authorized":
        payment = _razorpay_request(
            "POST",
            f"/payments/{payment_id}/capture",
            {"amount": int(tx["amount_cents"]), "currency": str(tx["currency"]).upper()},
        )
        pay_status = str(payment.get("status") or "").strip().lower()

    if pay_status != "captured":
        err_code = str(payment.get("error_code") or f"payment_{pay_status or 'not_captured'}")
        err_desc = str(payment.get("error_description") or f"Payment status is '{pay_status}', expected 'captured'.")
        BillingRepository.update_transaction(
            tx["id"],
            status="declined",
            psp_payment_id=payment_id,
            failure_code=err_code,
            failure_message=err_desc,
        )
        raise BillingError("PAYMENT_NOT_CAPTURED", err_desc, 402)

    return _complete_razorpay_payment_record(
        tx=tx,
        payment=payment,
        order_id=order_id or payment.get("order_id"),
        subscription_id=subscription_id or None,
        source="verify",
    )


def cancel_pending_checkout(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    tx_id = str(body.get("tx_id") or "").strip()
    if not tx_id:
        raise BillingError("MISSING_TX_ID", "tx_id is required.", 400)
    tx = BillingRepository.get_transaction(tx_id, user_id=user_id)
    if not tx:
        raise BillingError("TRANSACTION_NOT_FOUND", "Transaction not found.", 404)
    if tx["status"] in ("succeeded",):
        return {"status": "succeeded", "transaction": tx, "plan_status": entitlements.plan_status(user_id)}
    if tx["status"] in ("pending", "requires_action"):
        tx = BillingRepository.update_transaction(
            tx_id,
            status="cancelled",
            failure_code="user_cancelled",
            failure_message=str(body.get("reason") or "Checkout closed before completion."),
        ) or tx
    return {"status": tx["status"], "transaction": tx}


def record_checkout_failure(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    tx_id = str(body.get("tx_id") or "").strip()
    if not tx_id:
        raise BillingError("MISSING_TX_ID", "tx_id is required.", 400)
    tx = BillingRepository.get_transaction(tx_id, user_id=user_id)
    if not tx:
        raise BillingError("TRANSACTION_NOT_FOUND", "Transaction not found.", 404)
    if tx["status"] == "succeeded":
        return {"status": "succeeded", "transaction": tx, "plan_status": entitlements.plan_status(user_id)}
    tx = BillingRepository.update_transaction(
        tx_id,
        status="declined",
        psp_payment_id=str(body.get("razorpay_payment_id") or "").strip() or None,
        failure_code=str(body.get("code") or "payment_failed")[:64],
        failure_message=str(body.get("description") or body.get("reason") or "Payment failed at Razorpay.")[:240],
    ) or tx
    _audit_billing_event("BILLING_RAZORPAY_FAILED", user_id, {"tx_id": tx_id, "code": tx.get("failure_code")})
    return {"status": "declined", "transaction": tx}


def _verify_webhook_hmac(raw_body: bytes, sig_header: str | None, secret: str) -> None:
    if not sig_header:
        raise BillingError("MISSING_WEBHOOK_SIGNATURE", "Missing webhook signature header.", 401)

    # Supports both `t=<ts>,v1=<hex>` (Stripe style) and raw `<hex>` HMAC-SHA256 (Razorpay X-Razorpay-Signature).
    parts: dict[str, str] = {}
    if "=" in sig_header and "," in sig_header:
        for chunk in sig_header.split(","):
            if "=" in chunk:
                k, v = chunk.strip().split("=", 1)
                parts[k.strip()] = v.strip()
        ts_str = parts.get("t", "")
        sig_hex = parts.get("v1", "")
        if not ts_str or not sig_hex:
            raise BillingError("INVALID_WEBHOOK_SIGNATURE", "Malformed webhook signature header.", 401)
        try:
            ts = int(ts_str)
        except ValueError as exc:
            raise BillingError("INVALID_WEBHOOK_SIGNATURE", "Invalid webhook timestamp.", 401) from exc
        if abs(time.time() - ts) > 300:
            raise BillingError("EXPIRED_WEBHOOK_TIMESTAMP", "Webhook timestamp outside 5-minute tolerance.", 401)
        signed_payload = f"{ts}.".encode("utf-8") + raw_body
    else:
        sig_hex = sig_header.strip()
        signed_payload = raw_body

    expected = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sig_hex):
        raise BillingError("INVALID_WEBHOOK_SIGNATURE", "Webhook signature verification failed.", 401)


def _handle_razorpay_webhook_event(event: dict[str, Any], event_id: str) -> dict[str, Any]:
    event_name = str(event.get("event") or "").strip()
    payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
    payment_entity = (
        payload.get("payment", {}).get("entity")
        if isinstance(payload.get("payment"), dict)
        else {}
    )
    order_entity = (
        payload.get("order", {}).get("entity")
        if isinstance(payload.get("order"), dict)
        else {}
    )
    sub_entity = (
        payload.get("subscription", {}).get("entity")
        if isinstance(payload.get("subscription"), dict)
        else {}
    )
    if not isinstance(payment_entity, dict):
        payment_entity = {}
    if not isinstance(order_entity, dict):
        order_entity = {}
    if not isinstance(sub_entity, dict):
        sub_entity = {}

    notes: dict[str, Any] = {}
    for src in (sub_entity.get("notes"), order_entity.get("notes"), payment_entity.get("notes")):
        if isinstance(src, dict):
            notes.update(src)

    order_id = str(payment_entity.get("order_id") or order_entity.get("id") or "").strip() or None
    subscription_id = str(sub_entity.get("id") or notes.get("subscription_id") or "").strip() or None
    payment_id = str(payment_entity.get("id") or "").strip() or None
    tx_id = str(notes.get("tx_id") or "").strip() or None

    tx = BillingRepository.get_transaction(tx_id) if tx_id else None
    if tx is None:
        tx = BillingRepository.get_transaction_by_psp_ref(
            order_id=order_id,
            subscription_id=subscription_id,
            payment_id=payment_id,
        )

    if event_name in ("payment.captured", "order.paid", "subscription.charged", "subscription.activated"):
        if tx is not None:
            res = _complete_razorpay_payment_record(
                tx=tx,
                payment=payment_entity or {
                    "id": payment_id or f"pay_{event_id}",
                    "amount": tx["amount_cents"],
                    "currency": tx["currency"],
                    "method": payment_entity.get("method") or tx.get("payment_method_type") or "card",
                },
                order_id=order_id,
                subscription_id=subscription_id,
                source="webhook",
            )
            return {
                "received": True,
                "duplicate": False,
                "event_id": event_id,
                "activated": not res.get("already_processed", False),
            }

        user_id = str(notes.get("user_id") or "").strip()
        plan_id = str(notes.get("plan_id") or "").strip().lower()
        billing_cycle = str(notes.get("billing_cycle") or "monthly").strip().lower()
        pricing = get_plan_pricing()
        if user_id and plan_id in pricing and pricing[plan_id]["billing_supported"]:
            duration_days = 7 if plan_id == "starter" else (365 if billing_cycle == "annual" else 30)
            entitlements.activate_paid_subscription(user_id, plan_id, duration_days=duration_days)
            _audit_billing_event("BILLING_WEBHOOK_ACTIVATED", user_id, {"event_id": event_id, "plan_id": plan_id})
            return {"received": True, "duplicate": False, "event_id": event_id, "activated": True}
        return {"received": True, "duplicate": False, "event_id": event_id, "activated": False}

    if event_name in ("payment.failed", "subscription.halted") and tx is not None and tx["status"] != "succeeded":
        BillingRepository.update_transaction(
            tx["id"],
            status="declined",
            psp_payment_id=payment_id,
            failure_code=str(payment_entity.get("error_code") or event_name),
            failure_message=str(payment_entity.get("error_description") or "Payment failed at Razorpay."),
        )
        return {"received": True, "duplicate": False, "event_id": event_id, "activated": False}

    if event_name in ("refund.processed", "refund.created") and tx is not None:
        BillingRepository.update_transaction(
            tx["id"],
            status="refunded",
            failure_code="refunded",
            failure_message="Payment refunded at Razorpay.",
        )

    return {"received": True, "duplicate": False, "event_id": event_id, "activated": False}


def handle_webhook(raw_body: bytes, sig_header: str | None, event_id_header: str | None = None) -> dict[str, Any]:
    """Verify signed Razorpay or Stripe webhook event, deduplicate replays, and activate paid subscription."""
    is_stripe_sig = bool(sig_header and "=" in sig_header and "," in sig_header)
    secret = webhook_secret("stripe" if is_stripe_sig else "razorpay")
    if not secret:
        raise BillingError("WEBHOOK_SECRET_NOT_CONFIGURED", "Webhook secret is not configured on server.", 503)

    _verify_webhook_hmac(raw_body, sig_header, secret)

    try:
        event = json.loads(raw_body.decode("utf-8"))
    except Exception as exc:
        raise BillingError("INVALID_WEBHOOK_JSON", "Malformed webhook JSON body.", 400) from exc

    if not isinstance(event, dict):
        raise BillingError("INVALID_WEBHOOK_EVENT", "Webhook payload must be a JSON object.", 400)

    # Razorpay webhook schema: {"event": "payment.captured", "payload": {...}} + X-Razorpay-Event-Id
    if "event" in event and "payload" in event:
        event_id = (
            (event_id_header or "").strip()
            or str(event.get("id") or "").strip()
            or f"rzp_evt_{hashlib.sha256(raw_body).hexdigest()[:24]}"
        )
        is_new = BillingRepository.record_webhook_event_if_new(event_id, "razorpay")
        if not is_new:
            return {"received": True, "duplicate": True, "event_id": event_id}
        return _handle_razorpay_webhook_event(event, event_id)

    # Stripe webhook schema: {"id": "evt_...", "type": "...", "data": {...}}
    event_id = str(event.get("id") or "").strip()
    event_type = str(event.get("type") or "").strip()
    if not event_id or not event_type:
        raise BillingError("INVALID_WEBHOOK_EVENT", "Webhook payload missing event id or type.", 400)

    is_new = BillingRepository.record_webhook_event_if_new(event_id, "stripe")
    if not is_new:
        return {"received": True, "duplicate": True, "event_id": event_id}

    data = event.get("data") or {}
    obj = data.get("object") if isinstance(data.get("object"), dict) else data
    metadata = obj.get("metadata") if isinstance(obj, dict) else {}
    session_id = str(obj.get("id") or "").strip() or None
    tx_id = str((metadata or {}).get("tx_id") or obj.get("client_reference_id") or obj.get("tx_id") or "").strip()
    user_id = str((metadata or {}).get("user_id") or "").strip()
    plan_id = str((metadata or {}).get("plan_id") or "").strip().lower()
    billing_cycle = str((metadata or {}).get("billing_cycle") or "monthly").strip().lower()
    pricing = get_plan_pricing()

    tx = BillingRepository.get_transaction(tx_id) if tx_id else None
    if tx is None and session_id:
        tx = BillingRepository.get_transaction_by_psp_ref(session_id=session_id)

    if event_type in ("checkout.session.completed", "payment_intent.succeeded", "invoice.paid"):
        if tx is not None:
            meta = _extract_stripe_payment_metadata(obj) if isinstance(obj, dict) else {
                "method_type": "card",
                "brand": "Stripe",
                "last4": "0000",
                "exp_month": 12,
                "exp_year": 2029,
                "cardholder_name": "",
                "display_label": "Stripe Card",
                "psp_payment_method_id": session_id or tx["id"],
                "details": {"method": "card", "provider": "stripe"},
            }
            pi = obj.get("payment_intent") if isinstance(obj, dict) else None
            pi_id = str(pi.get("id") if isinstance(pi, dict) else pi or obj.get("id") or tx["id"])
            res = _finalize_live_payment_record(
                tx=tx,
                provider="stripe",
                meta=meta,
                payment_id=pi_id,
                source="webhook",
            )
            return {
                "received": True,
                "duplicate": False,
                "event_id": event_id,
                "activated": not res.get("already_processed", False),
            }

        if user_id and plan_id in pricing and pricing[plan_id]["billing_supported"]:
            duration_days = 7 if plan_id == "starter" else (365 if billing_cycle == "annual" else 30)
            entitlements.activate_paid_subscription(user_id, plan_id, duration_days=duration_days, billing_cycle=billing_cycle)
            _audit_billing_event("BILLING_WEBHOOK_ACTIVATED", user_id, {"event_id": event_id, "plan_id": plan_id})
            return {"received": True, "duplicate": False, "event_id": event_id, "activated": True}
        return {"received": True, "duplicate": False, "event_id": event_id, "activated": False}

    if event_type in ("payment_intent.payment_failed", "charge.failed") and tx is not None and tx["status"] != "succeeded":
        BillingRepository.update_transaction(
            tx["id"],
            status="declined",
            failure_code=str(obj.get("failure_code") or "payment_failed"),
            failure_message=str(obj.get("failure_message") or "Payment failed at Stripe."),
        )

    if event_type in ("charge.refunded",) and tx is not None:
        BillingRepository.update_transaction(
            tx["id"],
            status="refunded",
            failure_code="refunded",
            failure_message="Payment refunded at Stripe.",
        )

    return {"received": True, "duplicate": False, "event_id": event_id, "activated": False}


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def toggle_auto_renew(user_id: str, auto_renew: bool) -> dict[str, Any]:
    from .db import SubscriptionRepository

    sub = SubscriptionRepository.set_auto_renew(user_id, bool(auto_renew))
    _audit_billing_event("BILLING_AUTO_RENEW_TOGGLED", user_id, {"auto_renew": bool(auto_renew)})
    return {
        "auto_renew": bool(sub.get("auto_renew", 1)) if sub else bool(auto_renew),
        "plan_status": entitlements.plan_status(user_id),
    }


def submit_enterprise_inquiry(user_id: str | None, body: dict[str, Any]) -> dict[str, Any]:
    """Validate and persist an Enterprise Contact Sales request in SQLite."""
    full_name = str(body.get("full_name") or "").strip()[:120]
    work_email = str(body.get("work_email") or "").strip()[:160]
    company_name = str(body.get("company_name") or "").strip()[:160]
    phone = str(body.get("phone") or "").strip()[:40]
    team_size = str(body.get("team_size") or "").strip()[:40]
    notes = str(body.get("notes") or "").strip()[:1000]

    if len(full_name) < 2:
        raise BillingError("INVALID_NAME", "Please enter your full name.", 400)
    if not _EMAIL_RE.match(work_email):
        raise BillingError("INVALID_EMAIL", "Please enter a valid work email address.", 400)
    if len(company_name) < 2:
        raise BillingError("INVALID_COMPANY", "Please enter your company or organization name.", 400)

    inquiry_id = f"inq_{uuid.uuid4().hex[:12]}"
    record = BillingRepository.create_enterprise_inquiry(
        inquiry_id=inquiry_id,
        user_id=user_id,
        full_name=full_name,
        work_email=work_email,
        company_name=company_name,
        phone=phone,
        team_size=team_size,
        notes=notes,
    )
    if user_id:
        _audit_billing_event(
            "BILLING_ENTERPRISE_INQUIRY",
            user_id,
            {"inquiry_id": inquiry_id, "company_name": company_name, "team_size": team_size},
        )
    return {
        "status": "submitted",
        "inquiry": record,
        "message": "Your request has been submitted. Someone from our team will reach out to you within 48 hours.",
    }

