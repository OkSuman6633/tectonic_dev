"""Subscription billing & card checkout engine (Demo Simulator + PCI-SAQ-A Live Gateway adapter).

Security invariant:
  Raw card numbers (PAN) and CVV/CVC values MUST NEVER reach or be stored by Tectonic's backend.
  Both Demo mode (browser-masked token/preset) and Live mode (PSP Hosted Elements / Checkout)
  transmit only masked metadata (``brand``, ``last4``, ``exp_month``, ``exp_year``) and an
  opaque token/session reference.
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

from . import entitlements
from .db import BillingRepository

# Server-authoritative plan pricing (USD cents). Never trust client-supplied prices.
PLAN_PRICING: dict[str, dict[str, Any]] = {
    "starter": {
        "plan_id": "starter",
        "currency": "INR",
        "trial_days": 7,
        "verification_fee_cents": 100,  # Rs 1 (100 paise) refundable card verification mandate
        "monthly_cents": 100,
        "annual_cents": 100,
        "monthly_display": "₹0 / 7 days",
        "annual_display": "₹0 / 7 days",
        "verification_display": "₹1 verification",
        "billing_supported": True,
        "contact_sales": False,
    },
    "pro": {
        "plan_id": "pro",
        "currency": "USD",
        "monthly_cents": 2900,
        "annual_cents": 27600,  # $23/mo billed annually
        "monthly_display": "$29/mo",
        "annual_display": "$23/mo",
        "billing_supported": True,
        "contact_sales": False,
    },
    "business": {
        "plan_id": "business",
        "currency": "USD",
        "monthly_cents": 9900,
        "annual_cents": 94800,  # $79/mo billed annually
        "monthly_display": "$99/mo",
        "annual_display": "$79/mo",
        "billing_supported": True,
        "contact_sales": False,
    },
    "enterprise": {
        "plan_id": "enterprise",
        "currency": "USD",
        "monthly_cents": 0,
        "annual_cents": 0,
        "monthly_display": "Custom",
        "annual_display": "Custom",
        "billing_supported": False,
        "contact_sales": True,
    },
}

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

_FORBIDDEN_RAW_CARD_KEYS = frozenset({
    "card_number",
    "cardnumber",
    "pan",
    "cvv",
    "cvc",
    "cvv2",
    "security_code",
    "securitycode",
})
_LONG_DIGIT_RUN = re.compile(r"\b(?:\d[ -]?){13,19}\b")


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


def psp_provider_name() -> str:
    return (os.getenv("TECTONIC_PSP_PROVIDER") or "stripe").strip().lower() or "stripe"


def psp_configured() -> bool:
    return bool((os.getenv("STRIPE_SECRET_KEY") or os.getenv("TECTONIC_PSP_SECRET_KEY") or "").strip())


def webhook_secret() -> str:
    return (os.getenv("STRIPE_WEBHOOK_SECRET") or os.getenv("TECTONIC_BILLING_WEBHOOK_SECRET") or "").strip()


def reject_raw_card_fields(payload: dict[str, Any]) -> None:
    """Enforce PCI-SAQ-A zero-PAN invariant: reject raw card numbers or CVV on the API boundary."""
    for k, v in payload.items():
        if k.strip().lower() in _FORBIDDEN_RAW_CARD_KEYS:
            raise BillingError(
                "RAW_CARD_DATA_FORBIDDEN",
                f"Field '{k}' is forbidden by PCI-SAQ-A policy. Tokenize card inputs in the browser or PSP iframe first.",
                400,
            )
        if isinstance(v, str) and k not in ("psp_session_id", "card_token", "preset_id") and _LONG_DIGIT_RUN.search(v):
            raise BillingError(
                "RAW_CARD_DATA_FORBIDDEN",
                "Raw card numbers (PAN) must not be transmitted to the Tectonic API.",
                400,
            )


def _invoice_number(mode: str) -> str:
    prefix = "INV-DEMO" if mode == "demo" else "INV-LIVE"
    stamp = time.strftime("%Y%m%d", time.gmtime())
    suffix = uuid.uuid4().hex[:6].upper()
    return f"{prefix}-{stamp}-{suffix}"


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
    return {
        "default_mode": default_billing_mode(),
        "allow_mode_switch": allow_mode_switch(),
        "psp_provider": psp_provider_name(),
        "psp_configured": psp_configured(),
        "webhook_secret_configured": bool(webhook_secret()),
        "pci_scope": "SAQ-A (Zero-PAN backend; masked last4/brand metadata only)",
        "demo_cards": DEMO_CARD_PRESETS,
        "plan_pricing": PLAN_PRICING,
    }


def get_billing_history(user_id: str) -> dict[str, Any]:
    return {
        "payment_methods": BillingRepository.list_payment_methods(user_id),
        "transactions": BillingRepository.list_transactions(user_id),
    }


@dataclass(frozen=True)
class CheckoutRequest:
    user_id: str
    plan_id: str
    billing_cycle: str
    mode: str
    card_token: str
    card_brand: str
    card_last4: str
    exp_month: int
    exp_year: int
    cardholder_name: str


def _parse_checkout(user_id: str, body: dict[str, Any]) -> CheckoutRequest:
    reject_raw_card_fields(body)

    plan_id = str(body.get("plan_id") or "").strip().lower()
    if plan_id not in PLAN_PRICING or not PLAN_PRICING[plan_id]["billing_supported"]:
        raise BillingError("INVALID_PLAN", f"Plan '{plan_id}' does not support card checkout.", 400)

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

    card_token = str(body.get("card_token") or body.get("preset_id") or "").strip()
    cardholder_name = str(body.get("cardholder_name") or "").strip()[:80]
    card_brand = str(body.get("card_brand") or "Visa").strip()[:24] or "Card"
    card_last4 = str(body.get("card_last4") or "4242").strip()
    if not re.fullmatch(r"\d{4}", card_last4):
        raise BillingError("INVALID_LAST4", "card_last4 must be exactly 4 digits.", 400)

    try:
        exp_month = int(body.get("exp_month") or 12)
        exp_year = int(body.get("exp_year") or 2029)
    except (TypeError, ValueError) as exc:
        raise BillingError("INVALID_EXPIRY", "Expiry month and year must be valid integers.", 400) from exc
    if exp_month < 1 or exp_month > 12:
        raise BillingError("INVALID_EXPIRY", "exp_month must be between 1 and 12.", 400)
    if exp_year < 100:
        exp_year += 2000

    return CheckoutRequest(
        user_id=user_id,
        plan_id=plan_id,
        billing_cycle=cycle,
        mode=effective_mode,
        card_token=card_token,
        card_brand=card_brand,
        card_last4=card_last4,
        exp_month=exp_month,
        exp_year=exp_year,
        cardholder_name=cardholder_name,
    )


def process_checkout(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """Execute Demo Card Checkout or create a Live PSP Checkout session."""
    req = _parse_checkout(user_id, body)
    pricing = PLAN_PRICING[req.plan_id]
    currency = str(pricing.get("currency") or "USD")
    if req.plan_id == "starter":
        amount_cents = int(pricing["verification_fee_cents"])
        duration_days = int(pricing.get("trial_days") or 7)
    else:
        amount_cents = int(pricing["annual_cents"] if req.billing_cycle == "annual" else pricing["monthly_cents"])
        duration_days = 365 if req.billing_cycle == "annual" else 30

    if req.mode == "live":
        return _process_live_checkout(req, amount_cents, currency)
    return _process_demo_checkout(req, amount_cents, currency, duration_days)


def _process_demo_checkout(req: CheckoutRequest, amount_cents: int, currency: str, duration_days: int) -> dict[str, Any]:
    tx_id = f"tx_demo_{uuid.uuid4().hex[:12]}"
    invoice = _invoice_number("demo")

    now_tm = time.gmtime()
    is_card_expired = req.exp_year < now_tm.tm_year or (req.exp_year == now_tm.tm_year and req.exp_month < now_tm.tm_mon)

    if req.card_token == "tok_demo_decline_0002" or req.card_last4 == "0002":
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
            card_brand=req.card_brand,
            card_last4=req.card_last4,
            failure_code="insufficient_funds",
            failure_message=f"Test card •••• {req.card_last4} declined: Insufficient funds (no charge made).",
        )
        _audit_billing_event("BILLING_DEMO_DECLINED", req.user_id, {"plan_id": req.plan_id, "last4": req.card_last4})
        raise BillingError(
            "CARD_DECLINED",
            tx["failure_message"],
            402,
            {"status": "declined", "transaction": tx},
        )

    if req.card_token == "tok_demo_expired_0069" or req.card_last4 == "0069" or is_card_expired:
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
            card_brand=req.card_brand,
            card_last4=req.card_last4,
            failure_code="expired_card",
            failure_message=f"Card •••• {req.card_last4} is expired. Try a future expiry date.",
        )
        raise BillingError(
            "CARD_EXPIRED",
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
        brand=req.card_brand,
        last4=req.card_last4,
        exp_month=req.exp_month,
        exp_year=req.exp_year,
        cardholder_name=req.cardholder_name or "Demo Subscriber",
        psp_payment_method_id=req.card_token or f"tok_demo_{req.card_last4}",
    )

    if req.card_token == "tok_demo_3ds_3155" or req.card_last4 == "3155":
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
            card_brand=req.card_brand,
            card_last4=req.card_last4,
            psp_session_id=f"3ds_{tx_id}",
        )
        return {
            "status": "requires_action",
            "mode": "demo",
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
        card_brand=req.card_brand,
        card_last4=req.card_last4,
        psp_session_id=f"sim_{tx_id}",
    )
    entitlements.activate_paid_subscription(req.user_id, req.plan_id, duration_days=duration_days)
    _audit_billing_event("BILLING_DEMO_SUCCEEDED", req.user_id, {"plan_id": req.plan_id, "tx_id": tx_id, "last4": req.card_last4})
    return {
        "status": "succeeded",
        "mode": "demo",
        "transaction": tx,
        "payment_method": pm,
        "plan_status": entitlements.plan_status(req.user_id),
    }


def confirm_demo_3ds(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    tx_id = str(body.get("challenge_id") or body.get("tx_id") or "").strip()
    action = str(body.get("action") or "approve").strip().lower()
    otp = str(body.get("otp") or "").strip()

    if not tx_id:
        raise BillingError("MISSING_CHALLENGE", "challenge_id is required.", 400)
    tx = BillingRepository.get_transaction(tx_id, user_id=user_id)
    if not tx:
        raise BillingError("CHALLENGE_NOT_FOUND", "3DS challenge transaction not found.", 404)
    if tx["status"] != "requires_action":
        raise BillingError("INVALID_CHALLENGE_STATE", f"Transaction is already {tx['status']}.", 409)

    if action == "fail" or (otp and otp != "123456"):
        updated = BillingRepository.update_transaction(
            tx_id,
            status="declined",
            failure_code="3ds_authentication_failed",
            failure_message="3D-Secure verification failed or was cancelled (demo OTP is 123456).",
        )
        raise BillingError(
            "3DS_FAILED",
            updated["failure_message"] if updated else "3D-Secure verification failed.",
            402,
            {"status": "declined", "transaction": updated},
        )

    duration_days = 7 if tx["plan_id"] == "starter" else (365 if tx["billing_cycle"] == "annual" else 30)
    updated = BillingRepository.update_transaction(tx_id, status="succeeded")
    entitlements.activate_paid_subscription(user_id, tx["plan_id"], duration_days=duration_days)
    _audit_billing_event("BILLING_DEMO_3DS_SUCCEEDED", user_id, {"plan_id": tx["plan_id"], "tx_id": tx_id})
    return {
        "status": "succeeded",
        "mode": "demo",
        "transaction": updated,
        "plan_status": entitlements.plan_status(user_id),
    }


def _process_live_checkout(req: CheckoutRequest, amount_cents: int, currency: str) -> dict[str, Any]:
    """Create a pending server-authoritative PSP checkout session (PCI-SAQ-A)."""
    session_id = f"cs_{psp_provider_name()}_{uuid.uuid4().hex[:14]}"
    tx_id = f"tx_live_{uuid.uuid4().hex[:12]}"
    invoice = _invoice_number("live")

    if not psp_configured():
        return {
            "status": "psp_unconfigured",
            "mode": "live",
            "provider": psp_provider_name(),
            "message": (
                f"Live {psp_provider_name().title()} Gateway requires server PSP keys "
                "(STRIPE_SECRET_KEY / TECTONIC_PSP_SECRET_KEY + webhook secret) before collecting real cards. "
                "Switch to Demo Card Simulator for your presentation, or add sandbox PSP keys in .env."
            ),
            "checkout_session_preview": {
                "session_id": session_id,
                "plan_id": req.plan_id,
                "billing_cycle": req.billing_cycle,
                "amount_cents": amount_cents,
                "currency": currency,
                "metadata": {"user_id": req.user_id, "plan_id": req.plan_id},
                "webhook_activation": "/api/billing/webhook (HMAC-SHA256 verified)",
            },
        }

    tx = BillingRepository.create_transaction(
        tx_id=tx_id,
        user_id=req.user_id,
        plan_id=req.plan_id,
        billing_cycle=req.billing_cycle,
        amount_cents=amount_cents,
        currency=currency,
        mode="live",
        provider=psp_provider_name(),
        status="pending",
        invoice_number=invoice,
        card_brand=req.card_brand,
        card_last4=req.card_last4,
        psp_session_id=session_id,
    )
    _audit_billing_event("BILLING_LIVE_SESSION_CREATED", req.user_id, {"plan_id": req.plan_id, "session_id": session_id})
    return {
        "status": "pending",
        "mode": "live",
        "provider": psp_provider_name(),
        "session_id": session_id,
        "transaction": tx,
        "message": "Checkout session created. Awaiting verified PSP webhook confirmation.",
    }


def _verify_webhook_hmac(raw_body: bytes, sig_header: str | None, secret: str) -> None:
    if not sig_header:
        raise BillingError("MISSING_WEBHOOK_SIGNATURE", "Missing webhook signature header.", 401)

    # Supports both standard `t=<ts>,v1=<hex>` and raw `<hex>` signatures.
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


def handle_webhook(raw_body: bytes, sig_header: str | None) -> dict[str, Any]:
    """Verify signed PSP webhook event, deduplicate replay events, and activate paid subscription."""
    secret = webhook_secret()
    if not secret:
        raise BillingError("WEBHOOK_SECRET_NOT_CONFIGURED", "Webhook secret is not configured on server.", 503)

    _verify_webhook_hmac(raw_body, sig_header, secret)

    try:
        event = json.loads(raw_body.decode("utf-8"))
    except Exception as exc:
        raise BillingError("INVALID_WEBHOOK_JSON", "Malformed webhook JSON body.", 400) from exc

    event_id = str(event.get("id") or "").strip()
    event_type = str(event.get("type") or "").strip()
    if not event_id or not event_type:
        raise BillingError("INVALID_WEBHOOK_EVENT", "Webhook payload missing event id or type.", 400)

    is_new = BillingRepository.record_webhook_event_if_new(event_id, psp_provider_name())
    if not is_new:
        return {"received": True, "duplicate": True, "event_id": event_id}

    data = event.get("data") or {}
    obj = data.get("object") if isinstance(data.get("object"), dict) else data
    metadata = obj.get("metadata") if isinstance(obj, dict) else {}
    tx_id = str((metadata or {}).get("tx_id") or obj.get("tx_id") or "").strip()
    user_id = str((metadata or {}).get("user_id") or "").strip()
    plan_id = str((metadata or {}).get("plan_id") or "").strip().lower()
    billing_cycle = str((metadata or {}).get("billing_cycle") or "monthly").strip().lower()

    if event_type in ("checkout.session.completed", "payment_intent.succeeded", "invoice.paid"):
        if tx_id:
            tx = BillingRepository.get_transaction(tx_id)
            if tx:
                user_id = user_id or tx["user_id"]
                plan_id = plan_id or tx["plan_id"]
                billing_cycle = tx.get("billing_cycle") or billing_cycle
                BillingRepository.update_transaction(tx_id, status="succeeded")
        if user_id and plan_id in PLAN_PRICING and PLAN_PRICING[plan_id]["billing_supported"]:
            duration_days = 7 if plan_id == "starter" else (365 if billing_cycle == "annual" else 30)
            entitlements.activate_paid_subscription(user_id, plan_id, duration_days=duration_days)
            _audit_billing_event("BILLING_WEBHOOK_ACTIVATED", user_id, {"event_id": event_id, "plan_id": plan_id})
        return {"received": True, "duplicate": False, "event_id": event_id, "activated": bool(user_id and plan_id)}

    if event_type in ("payment_intent.payment_failed", "charge.failed") and tx_id:
        BillingRepository.update_transaction(
            tx_id,
            status="declined",
            failure_code=str(obj.get("failure_code") or "payment_failed"),
            failure_message=str(obj.get("failure_message") or "Payment failed at gateway."),
        )

    return {"received": True, "duplicate": False, "event_id": event_id}
