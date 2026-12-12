import hashlib
import hmac
import json
import sys
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from agent_builder import auth, billing, db, entitlements, studio_api
from agent_builder.db import BillingRepository, SubscriptionRepository


@pytest.fixture()
def isolated_billing_env(tmp_path, monkeypatch):
    monkeypatch.setenv("TECTONIC_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "test-billing-secret-32-bytes-minimum!!")
    monkeypatch.setenv("TECTONIC_BILLING_MODE", "demo")
    monkeypatch.setenv("TECTONIC_ALLOW_BILLING_SWITCH", "true")
    monkeypatch.setattr(auth, "_secret_cache", None)
    monkeypatch.setattr(auth, "_failures", {})
    monkeypatch.delenv("TECTONIC_ENV", raising=False)
    monkeypatch.delenv("TECTONIC_PSP_PROVIDER", raising=False)
    monkeypatch.delenv("RAZORPAY_KEY_ID", raising=False)
    monkeypatch.delenv("RAZORPAY_KEY_SECRET", raising=False)
    monkeypatch.delenv("RAZORPAY_WEBHOOK_SECRET", raising=False)
    monkeypatch.delenv("STRIPE_SECRET_KEY", raising=False)
    monkeypatch.delenv("TECTONIC_PSP_SECRET_KEY", raising=False)
    monkeypatch.delenv("STRIPE_WEBHOOK_SECRET", raising=False)
    monkeypatch.delenv("TECTONIC_BILLING_WEBHOOK_SECRET", raising=False)

    db.init_db()
    yield tmp_path


def test_billing_config_and_production_lockdown(isolated_billing_env, monkeypatch):
    cfg = billing.get_billing_config()
    assert cfg["default_mode"] == "demo"
    assert cfg["allow_mode_switch"] is True
    assert cfg["plan_pricing"]["pro"]["monthly_cents"] == 2900
    assert cfg["plan_pricing"]["business"]["annual_cents"] == 94800

    monkeypatch.setenv("TECTONIC_ENV", "production")
    monkeypatch.setenv("TECTONIC_BILLING_MODE", "live")
    prod_cfg = billing.get_billing_config()
    assert prod_cfg["default_mode"] == "live"
    assert prod_cfg["allow_mode_switch"] is False


def test_rejects_raw_pan_and_cvv_fields(isolated_billing_env):
    u = auth.register("regular_user", "StrongPass123!", email="reg@example.com")
    uid = u["id"]

    with pytest.raises(billing.BillingError) as exc_info:
        billing.process_checkout(
            uid,
            {
                "plan_id": "pro",
                "billing_cycle": "monthly",
                "card_number": "4242424242424242",
                "cvv": "424",
                "card_last4": "4242",
                "exp_month": 12,
                "exp_year": 2029,
            },
        )
    assert exc_info.value.code == "RAW_CARD_DATA_FORBIDDEN"
    assert exc_info.value.status_code == 400


def test_demo_checkout_decline_3ds_and_activation(isolated_billing_env):
    reg = auth.register("normal_builder", "StrongPass123!", email="builder@example.com")
    uid = reg["id"]
    assert entitlements.get_plan_id(uid) == "starter"

    # 1. Decline card leaves plan unchanged
    with pytest.raises(billing.BillingError) as declined_exc:
        billing.process_checkout(
            uid,
            {
                "plan_id": "pro",
                "billing_cycle": "monthly",
                "billing_mode": "demo",
                "card_token": "tok_demo_decline_0002",
                "card_brand": "Visa",
                "card_last4": "0002",
                "exp_month": 4,
                "exp_year": 2029,
            },
        )
    assert declined_exc.value.code == "CARD_DECLINED"
    assert entitlements.get_plan_id(uid) == "starter"

    # 2. 3DS card creates challenge and activates only after valid OTP
    step = billing.process_checkout(
        uid,
        {
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "demo",
            "card_token": "tok_demo_3ds_3155",
            "card_brand": "Mastercard",
            "card_last4": "3155",
            "exp_month": 8,
            "exp_year": 2029,
        },
    )
    assert step["status"] == "requires_action"
    assert entitlements.get_plan_id(uid) == "starter"

    # Wrong OTP fails
    with pytest.raises(billing.BillingError) as otp_exc:
        billing.confirm_demo_3ds(uid, {"challenge_id": step["challenge_id"], "action": "approve", "otp": "999999"})
    assert otp_exc.value.code == "3DS_FAILED"

    # Instant approval card upgrades non-admin user to Business annual
    done = billing.process_checkout(
        uid,
        {
            "plan_id": "business",
            "billing_cycle": "annual",
            "billing_mode": "demo",
            "card_token": "tok_demo_visa_4242",
            "card_brand": "Visa",
            "card_last4": "4242",
            "exp_month": 12,
            "exp_year": 2029,
            "cardholder_name": "Test Builder",
        },
    )
    assert done["status"] == "succeeded"
    assert entitlements.get_plan_id(uid) == "business"

    history = BillingRepository.list_transactions(uid)
    assert len(history) == 3
    # Business Annual USD ($948 subtotal + 10% tax = $1,042.80)
    assert history[0]["amount_cents"] == 94800 + round(94800 * 0.10)
    assert history[0]["card_last4"] == "4242"
    methods = BillingRepository.list_payment_methods(uid)
    assert len(methods) >= 1
    assert methods[0]["last4"] == "4242"
    assert "pan" not in methods[0]


def test_webhook_hmac_verification_and_idempotency(isolated_billing_env, monkeypatch):
    monkeypatch.setenv("TECTONIC_BILLING_MODE", "live")
    monkeypatch.setenv("STRIPE_SECRET_KEY", "sk_test_dummy_configured")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_test_secret_123")

    monkeypatch.setattr(
        billing,
        "_stripe_request",
        lambda method, path, form_body=None, params=None: {
            "id": "cs_test_webhook001",
            "url": "https://checkout.stripe.com/c/pay/cs_test_webhook001",
            "payment_status": "unpaid",
        },
    )

    reg = auth.register("live_customer", "StrongPass123!", email="live@example.com")
    uid = reg["id"]

    session_res = billing.process_checkout(
        uid,
        {
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "live",
            "provider": "stripe",
            "card_token": "psp_hosted_session_init",
            "card_brand": "PSP",
            "card_last4": "0000",
            "exp_month": 12,
            "exp_year": 2029,
        },
    )
    assert session_res["status"] == "pending"
    tx_id = session_res["transaction"]["id"]
    assert entitlements.get_plan_id(uid) == "starter"

    payload = json.dumps(
        {
            "id": "evt_test_001",
            "type": "checkout.session.completed",
            "data": {"object": {"metadata": {"tx_id": tx_id, "user_id": uid, "plan_id": "pro"}}},
        }
    ).encode("utf-8")

    # Bad signature rejected
    with pytest.raises(billing.BillingError) as sig_exc:
        billing.handle_webhook(payload, f"t={int(time.time())},v1=deadbeef")
    assert sig_exc.value.status_code == 401

    # Valid signature activates subscription once and deduplicates replay
    ts = int(time.time())
    sig_hex = hmac.new(b"whsec_test_secret_123", f"{ts}.".encode("utf-8") + payload, hashlib.sha256).hexdigest()
    sig_header = f"t={ts},v1={sig_hex}"

    first = billing.handle_webhook(payload, sig_header)
    assert first["activated"] is True
    assert first["duplicate"] is False
    assert entitlements.get_plan_id(uid) == "pro"

    replay = billing.handle_webhook(payload, sig_header)
    assert replay["duplicate"] is True


def test_new_user_requires_onboarding_and_starter_rs1_verify_unlocks(isolated_billing_env):
    reg = auth.register("fresh_user", "StrongPass123!", email="fresh@example.com")
    uid = reg["id"]

    # New user starts with an unverified 7-day Starter trial -> onboarding picker + card verify required
    status_before = entitlements.plan_status(uid)
    assert status_before["plan_id"] == "starter"
    assert status_before["billing_verified"] is False
    assert status_before["requires_onboarding_checkout"] is True

    # Completing Starter Rs 1 (100 paise INR) demo card verification unlocks Studio onboarding
    res = billing.process_checkout(
        uid,
        {
            "plan_id": "starter",
            "billing_cycle": "trial_7d",
            "billing_mode": "demo",
            "card_token": "tok_demo_visa_4242",
            "card_brand": "Visa",
            "card_last4": "4242",
            "exp_month": 12,
            "exp_year": 2029,
        },
    )
    assert res["status"] == "succeeded"
    assert res["transaction"]["currency"] == "INR"
    assert res["transaction"]["amount_cents"] == 100
    assert res["plan_status"]["plan_id"] == "starter"
    assert res["plan_status"]["billing_verified"] is True
    assert res["plan_status"]["requires_onboarding_checkout"] is False
    inv = (res["transaction"].get("method_details") or {}).get("invoice") or {}
    assert inv["refund_status"] == "refunded"
    assert inv["refunded_cents"] == 100
    assert inv["tax_cents"] == 0


def test_tax_annual_discount_proration_and_enterprise_db(isolated_billing_env):
    reg = auth.register("pro_builder", "StrongPass123!", email="pro@example.com")
    uid = reg["id"]

    # 1. Preview Pro Annual USD -> includes 20%+ annual discount & 10% US tax + renewal date
    pro_annual_q = billing.calculate_checkout_quote(
        user_id=uid, plan_id="pro", billing_cycle="annual", currency="USD", auto_renew=True
    )
    assert pro_annual_q["base_cents"] == 34800
    assert pro_annual_q["annual_discount_cents"] == 7200
    assert pro_annual_q["plan_subtotal_cents"] == 27600
    assert pro_annual_q["tax_cents"] == 2760
    assert pro_annual_q["total_cents"] == 30360
    assert pro_annual_q["duration_days"] == 365

    # 2. Preview Pro Monthly INR -> includes 18% GST
    pro_inr_q = billing.calculate_checkout_quote(
        user_id=uid, plan_id="pro", billing_cycle="monthly", currency="INR", auto_renew=True
    )
    assert pro_inr_q["plan_subtotal_cents"] == 249900
    assert pro_inr_q["tax_cents"] == round(249900 * 0.18)
    assert pro_inr_q["total_cents"] == 249900 + round(249900 * 0.18)

    # 3. Activate Pro Monthly USD, then preview upgrade -> Business applies proration credit
    billing.process_checkout(
        uid,
        {
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "demo",
            "currency": "USD",
            "card_token": "tok_demo_visa_4242",
            "card_brand": "Visa",
            "card_last4": "4242",
            "exp_month": 12,
            "exp_year": 2029,
        },
    )
    up_q = billing.calculate_checkout_quote(
        user_id=uid, plan_id="business", billing_cycle="monthly", currency="USD", auto_renew=True
    )
    assert up_q["change_type"] == "upgrade"
    assert up_q["previous_plan_id"] == "pro"
    assert up_q["proration_credit_cents"] > 0
    assert up_q["total_cents"] < 9900 + 990

    # Upgrade to Business, then toggle auto-renew OFF, then test Downgrade -> Pro credit
    billing.process_checkout(
        uid,
        {
            "plan_id": "business",
            "billing_cycle": "monthly",
            "billing_mode": "demo",
            "currency": "USD",
            "card_token": "tok_demo_visa_4242",
            "card_brand": "Visa",
            "card_last4": "4242",
            "exp_month": 12,
            "exp_year": 2029,
        },
    )
    toggled = billing.toggle_auto_renew(uid, False)
    assert toggled["auto_renew"] is False
    assert toggled["plan_status"]["auto_renew"] is False

    down_q = billing.calculate_checkout_quote(
        user_id=uid, plan_id="pro", billing_cycle="monthly", currency="USD", auto_renew=True
    )
    assert down_q["change_type"] == "downgrade"
    assert down_q["proration_credit_cents"] == 2900
    assert down_q["total_cents"] == 0

    # 4. Starter USD tokenization ($1 refundable) also supported
    fresh = auth.register("usd_trial_user", "StrongPass123!", email="usd@example.com")
    starter_usd = billing.process_checkout(
        fresh["id"],
        {
            "plan_id": "starter",
            "billing_cycle": "trial_7d",
            "billing_mode": "demo",
            "currency": "USD",
            "card_token": "tok_demo_visa_4242",
            "card_brand": "Visa",
            "card_last4": "4242",
            "exp_month": 12,
            "exp_year": 2029,
        },
    )
    assert starter_usd["transaction"]["currency"] == "USD"
    assert starter_usd["transaction"]["amount_cents"] == 100

    # 5. Live Razorpay checkout without merchant keys redirects cleanly to Demo
    redir = billing.process_checkout(
        uid,
        {
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "live",
            "currency": "INR",
        },
    )
    assert redir["status"] == "redirect_demo"
    assert redir["redirect_to_demo"] is True

    # 6. Enterprise Contact Sales saves inquiry to DB with 48-hr confirmation
    inq_res = billing.submit_enterprise_inquiry(
        uid,
        {
            "full_name": "Priya Nair",
            "work_email": "priya@acme.io",
            "company_name": "Acme AI",
            "phone": "+919876543210",
            "team_size": "50-200",
            "notes": "Need SAML SSO and VPC deploy",
        },
    )
    assert inq_res["status"] == "submitted"
    assert "48 hours" in inq_res["message"]
    rows = BillingRepository.list_enterprise_inquiries(uid)
    assert len(rows) == 1
    assert rows[0]["company_name"] == "Acme AI"


def test_expired_starter_user_can_checkout_via_http(isolated_billing_env):
    app = FastAPI()
    app.include_router(studio_api.router)
    app.add_middleware(auth.AuthMiddleware, list_apps=lambda: [])
    client = TestClient(app)

    reg = auth.register("expired_user", "StrongPass123!", email="exp@example.com")
    uid = reg["id"]
    token = auth.issue_token(reg)
    headers = {"Authorization": f"Bearer {token}"}

    # Force expiration of Starter trial
    with db._db_lock:
        conn = db.get_connection()
        with conn:
            conn.execute("UPDATE subscriptions SET expires_at = ? WHERE user_id = ?", (time.time() - 100, uid))
    sub = SubscriptionRepository.get_by_user_id(uid)
    assert sub and sub["status"] == "expired"

    # Protected studio endpoints still allowlist billing
    cfg_res = client.get("/api/billing/config", headers=headers)
    assert cfg_res.status_code == 200

    checkout_res = client.post(
        "/api/billing/checkout",
        headers=headers,
        json={
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "demo",
            "card_token": "tok_demo_visa_4242",
            "card_brand": "Visa",
            "card_last4": "4242",
            "exp_month": 12,
            "exp_year": 2029,
        },
    )
    assert checkout_res.status_code == 200
    body = checkout_res.json()
    assert body["status"] == "succeeded"
    assert body["plan_status"]["effective_plan_id"] == "pro"
    assert body["plan_status"]["is_expired"] is False


def test_demo_all_payment_methods_upi_netbanking_wallet_emi_paylater(isolated_billing_env):
    reg = auth.register("multi_method_user", "StrongPass123!", email="multi@example.com")
    uid = reg["id"]

    # 1. UPI Collect Challenge -> Approve
    upi_step = billing.process_checkout(
        uid,
        {
            "plan_id": "starter",
            "billing_cycle": "trial_7d",
            "billing_mode": "demo",
            "payment_method": "upi",
            "upi_vpa": "collect@razorpay",
        },
    )
    assert upi_step["status"] == "requires_action"
    assert upi_step["challenge_type"] == "upi_collect"
    assert upi_step["transaction"]["currency"] == "INR"
    assert upi_step["transaction"]["amount_cents"] == 100
    upi_done = billing.confirm_demo_3ds(uid, {"challenge_id": upi_step["challenge_id"], "action": "approve", "otp": "123456"})
    assert upi_done["status"] == "succeeded"
    assert upi_done["plan_status"]["billing_verified"] is True

    # 2. UPI Decline
    with pytest.raises(billing.BillingError) as upi_fail:
        billing.process_checkout(
            uid,
            {
                "plan_id": "pro",
                "billing_cycle": "monthly",
                "billing_mode": "demo",
                "payment_method": "upi",
                "currency": "INR",
                "upi_vpa": "fail@razorpay",
            },
        )
    assert upi_fail.value.code == "CARD_DECLINED"

    # 3. Netbanking Pass (INR)
    nb_done = billing.process_checkout(
        uid,
        {
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "demo",
            "payment_method": "netbanking",
            "currency": "INR",
            "bank_code": "HDFC",
            "demo_outcome": "succeeded",
        },
    )
    assert nb_done["status"] == "succeeded"
    assert nb_done["transaction"]["payment_method_type"] == "netbanking"
    assert nb_done["transaction"]["currency"] == "INR"
    assert entitlements.get_plan_id(uid) == "pro"

    # 4. Wallet Pass (INR)
    wal_done = billing.process_checkout(
        uid,
        {
            "plan_id": "business",
            "billing_cycle": "monthly",
            "billing_mode": "demo",
            "payment_method": "wallet",
            "currency": "INR",
            "wallet_id": "paytm",
            "demo_outcome": "succeeded",
        },
    )
    assert wal_done["status"] == "succeeded"
    assert wal_done["transaction"]["payment_method_type"] == "wallet"
    assert entitlements.get_plan_id(uid) == "business"

    # 5. EMI Pass (INR)
    emi_done = billing.process_checkout(
        uid,
        {
            "plan_id": "business",
            "billing_cycle": "annual",
            "billing_mode": "demo",
            "payment_method": "emi",
            "currency": "INR",
            "emi_months": 6,
            "demo_outcome": "succeeded",
        },
    )
    assert emi_done["status"] == "succeeded"
    assert emi_done["transaction"]["payment_method_type"] == "emi"
    assert emi_done["transaction"]["method_details"]["months"] == 6

    # 6. Pay Later Pass (INR)
    pl_done = billing.process_checkout(
        uid,
        {
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "demo",
            "payment_method": "paylater",
            "currency": "INR",
            "paylater_id": "simpl",
            "demo_outcome": "succeeded",
        },
    )
    assert pl_done["status"] == "succeeded"
    assert pl_done["transaction"]["payment_method_type"] == "paylater"

    # INR-only methods reject USD
    with pytest.raises(billing.BillingError) as curr_exc:
        billing.process_checkout(
            uid,
            {
                "plan_id": "pro",
                "billing_cycle": "monthly",
                "billing_mode": "demo",
                "payment_method": "upi",
                "currency": "USD",
                "upi_vpa": "success@razorpay",
            },
        )
    assert curr_exc.value.code == "INR_REQUIRED_FOR_METHOD"


def test_razorpay_full_order_verify_capture_and_idempotent_webhook(isolated_billing_env, monkeypatch):
    monkeypatch.setenv("TECTONIC_BILLING_MODE", "live")
    monkeypatch.setenv("TECTONIC_PSP_PROVIDER", "razorpay")
    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_1234567890")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "rzp_secret_abcdef123456")
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "rzp_whsec_987654321")

    reg = auth.register("rzp_customer", "StrongPass123!", email="rzp@example.com")
    uid = reg["id"]

    rzp_calls: list[tuple[str, str, dict | None]] = []
    expected_amount = round(249900 * 1.18)  # 249900 + 18% GST = 294882

    def fake_razorpay_request(method: str, path: str, json_body: dict | None = None):
        rzp_calls.append((method, path, json_body))
        if method == "POST" and path == "/orders":
            return {
                "id": "order_RzpTest001",
                "amount": json_body["amount"],
                "currency": json_body["currency"],
                "status": "created",
            }
        if method == "GET" and path == "/payments/pay_RzpTest001":
            return {
                "id": "pay_RzpTest001",
                "order_id": "order_RzpTest001",
                "amount": expected_amount,
                "currency": "INR",
                "status": "authorized",
                "method": "upi",
                "vpa": "partha@okaxis",
            }
        if method == "POST" and path == "/payments/pay_RzpTest001/capture":
            return {
                "id": "pay_RzpTest001",
                "order_id": "order_RzpTest001",
                "amount": expected_amount,
                "currency": "INR",
                "status": "captured",
                "method": "upi",
                "vpa": "partha@okaxis",
            }
        raise AssertionError(f"Unexpected Razorpay call: {method} {path}")

    monkeypatch.setattr(billing, "_razorpay_request", fake_razorpay_request)

    app = FastAPI()
    app.include_router(studio_api.router)
    app.add_middleware(auth.AuthMiddleware, list_apps=lambda: [])
    client = TestClient(app)
    headers = {"Authorization": f"Bearer {auth.issue_token(reg)}"}

    # 1. Initialize Razorpay Order via HTTP
    init_res = client.post(
        "/api/billing/checkout",
        headers=headers,
        json={
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "live",
            "payment_method": "upi",
            "currency": "INR",
            "customer_email": "rzp@example.com",
        },
    )
    assert init_res.status_code == 200
    init_body = init_res.json()
    assert init_body["status"] == "pending"
    assert init_body["provider"] == "razorpay"
    assert init_body["razorpay"]["order_id"] == "order_RzpTest001"
    assert init_body["razorpay"]["amount"] == expected_amount
    assert init_body["razorpay"]["currency"] == "INR"
    tx_id = init_body["tx_id"]

    # 2. Tampered signature is rejected
    bad_sig_res = client.post(
        "/api/billing/razorpay/verify",
        headers=headers,
        json={
            "tx_id": tx_id,
            "razorpay_order_id": "order_RzpTest001",
            "razorpay_payment_id": "pay_RzpTest001",
            "razorpay_signature": "bad_signature",
        },
    )
    assert bad_sig_res.status_code == 401
    assert entitlements.get_plan_id(uid) == "starter"

    # 3. Valid Razorpay HMAC signature captures payment and activates plan
    valid_sig = hmac.new(
        b"rzp_secret_abcdef123456",
        b"order_RzpTest001|pay_RzpTest001",
        hashlib.sha256,
    ).hexdigest()

    verify_res = client.post(
        "/api/billing/razorpay/verify",
        headers=headers,
        json={
            "tx_id": tx_id,
            "razorpay_order_id": "order_RzpTest001",
            "razorpay_payment_id": "pay_RzpTest001",
            "razorpay_signature": valid_sig,
        },
    )
    assert verify_res.status_code == 200
    verify_body = verify_res.json()
    assert verify_body["status"] == "succeeded"
    assert verify_body["payment_method"]["method_type"] == "upi"
    assert "okaxis" in verify_body["payment_method"]["display_label"]
    assert entitlements.get_plan_id(uid) == "pro"
    sub_after_verify = SubscriptionRepository.get_by_user_id(uid)

    # 4. Concurrent/subsequent Razorpay webhook is idempotent and does not double-extend expiry
    wh_payload = json.dumps(
        {
            "entity": "event",
            "event": "payment.captured",
            "payload": {
                "payment": {
                    "entity": {
                        "id": "pay_RzpTest001",
                        "order_id": "order_RzpTest001",
                        "amount": expected_amount,
                        "currency": "INR",
                        "status": "captured",
                        "method": "upi",
                        "vpa": "partha@okaxis",
                        "notes": {"tx_id": tx_id, "user_id": uid, "plan_id": "pro"},
                    }
                }
            },
        }
    ).encode("utf-8")
    wh_sig = hmac.new(b"rzp_whsec_987654321", wh_payload, hashlib.sha256).hexdigest()
    wh_res = client.post(
        "/api/billing/webhook",
        content=wh_payload,
        headers={
            "X-Razorpay-Signature": wh_sig,
            "X-Razorpay-Event-Id": "evt_rzp_001",
            "Content-Type": "application/json",
        },
    )
    assert wh_res.status_code == 200
    assert wh_res.json()["activated"] is False  # already activated by /verify
    sub_after_wh = SubscriptionRepository.get_by_user_id(uid)
    assert sub_after_wh["expires_at"] == sub_after_verify["expires_at"]

    # Replay with same X-Razorpay-Event-Id is deduplicated
    replay_res = client.post(
        "/api/billing/webhook",
        content=wh_payload,
        headers={
            "X-Razorpay-Signature": wh_sig,
            "X-Razorpay-Event-Id": "evt_rzp_001",
            "Content-Type": "application/json",
        },
    )
    assert replay_res.status_code == 200
    assert replay_res.json()["duplicate"] is True

    # Cancel cannot overwrite an already-succeeded transaction
    cancel_res = client.post("/api/billing/cancel", headers=headers, json={"tx_id": tx_id})
    assert cancel_res.status_code == 200
    assert cancel_res.json()["status"] == "succeeded"


def test_razorpay_async_webhook_activates_when_browser_closed(isolated_billing_env, monkeypatch):
    monkeypatch.setenv("TECTONIC_BILLING_MODE", "live")
    monkeypatch.setenv("TECTONIC_PSP_PROVIDER", "razorpay")
    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_async")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "rzp_secret_async")
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "rzp_whsec_async")

    reg = auth.register("async_rzp_user", "StrongPass123!", email="async@example.com")
    uid = reg["id"]

    monkeypatch.setattr(
        billing,
        "_razorpay_request",
        lambda method, path, json_body=None: {
            "id": "order_Async001",
            "amount": json_body["amount"],
            "currency": json_body["currency"],
            "status": "created",
        },
    )

    init_res = billing.process_checkout(
        uid,
        {
            "plan_id": "business",
            "billing_cycle": "annual",
            "billing_mode": "live",
            "payment_method": "netbanking",
            "currency": "INR",
        },
    )
    tx_id = init_res["tx_id"]
    assert entitlements.get_plan_id(uid) == "starter"

    wh_payload = json.dumps(
        {
            "event": "order.paid",
            "payload": {
                "order": {
                    "entity": {
                        "id": "order_Async001",
                        "notes": {"tx_id": tx_id, "user_id": uid, "plan_id": "business"},
                    }
                },
                "payment": {
                    "entity": {
                        "id": "pay_Async001",
                        "order_id": "order_Async001",
                        "amount": init_res["razorpay"]["amount"],
                        "currency": "INR",
                        "status": "captured",
                        "method": "netbanking",
                        "bank": "ICIC",
                    }
                },
            },
        }
    ).encode("utf-8")
    wh_sig = hmac.new(b"rzp_whsec_async", wh_payload, hashlib.sha256).hexdigest()

    wh_out = billing.handle_webhook(wh_payload, wh_sig, event_id_header="evt_async_001")
    assert wh_out["activated"] is True
    assert entitlements.get_plan_id(uid) == "business"
    status_out = billing.get_transaction_status(uid, tx_id)
    assert status_out["transaction"]["status"] == "succeeded"
    assert status_out["transaction"]["payment_method_type"] == "netbanking"


def test_stripe_uk_gbp_checkout_verify_vat_and_gateway_choice(isolated_billing_env, monkeypatch):
    """Stripe supports UK GBP (20% VAT), Hosted Checkout verify, and Demo fallback alongside Razorpay."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from agent_builder import studio_api

    monkeypatch.setenv("TECTONIC_BILLING_MODE", "live")
    monkeypatch.delenv("STRIPE_SECRET_KEY", raising=False)
    monkeypatch.delenv("RAZORPAY_KEY_ID", raising=False)
    monkeypatch.delenv("RAZORPAY_KEY_SECRET", raising=False)

    reg = auth.register("uk_founder", "StrongPass123!", email="uk@example.co.uk")
    uid = reg["id"]

    app = FastAPI()
    studio_api.install(app)
    app.add_middleware(auth.AuthMiddleware, list_apps=lambda: [])
    client = TestClient(app)
    headers = {"Authorization": f"Bearer {auth.issue_token(reg)}"}

    # 1. Config exposes both Razorpay & Stripe plus 20% UK VAT
    cfg = client.get("/api/billing/config", headers=headers).json()
    assert "razorpay" in cfg["gateways"]
    assert "stripe" in cfg["gateways"]
    assert cfg["tax_rates"]["GBP"]["rate"] == pytest.approx(0.20)
    assert "VAT" in cfg["tax_rates"]["GBP"]["label"]

    # 2. Gateway validation rules: GBP cannot use Razorpay; UPI cannot use Stripe
    bad_gbp = client.post(
        "/api/billing/checkout",
        headers=headers,
        json={"plan_id": "pro", "billing_cycle": "monthly", "billing_mode": "live", "provider": "razorpay", "currency": "GBP"},
    )
    assert bad_gbp.status_code == 400
    assert bad_gbp.json()["detail"]["code"] == "STRIPE_REQUIRED_FOR_GBP"

    bad_upi = client.post(
        "/api/billing/checkout",
        headers=headers,
        json={"plan_id": "pro", "billing_cycle": "monthly", "billing_mode": "live", "provider": "stripe", "payment_method": "upi", "currency": "INR"},
    )
    assert bad_upi.status_code == 400
    assert bad_upi.json()["detail"]["code"] == "RAZORPAY_REQUIRED_FOR_METHOD"

    # 3. Live Stripe without STRIPE_SECRET_KEY redirects cleanly to Stripe Demo flow with UK VAT calculated
    redir = client.post(
        "/api/billing/checkout",
        headers=headers,
        json={
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "live",
            "provider": "stripe",
            "currency": "GBP",
        },
    )
    assert redir.status_code == 200
    redir_body = redir.json()
    assert redir_body["status"] == "redirect_demo"
    assert redir_body["redirect_to_demo"] is True
    assert redir_body["provider"] == "stripe"
    # Pro UK £25/mo (2500p) + 20% VAT (500p) = 3000p (£30.00)
    assert redir_body["quote"]["currency"] == "GBP"
    assert redir_body["quote"]["tax_cents"] == 500
    assert redir_body["quote"]["total_cents"] == 3000

    # 4. Real Stripe Checkout Session creation + server verify with mocked Stripe API
    monkeypatch.setenv("STRIPE_SECRET_KEY", "sk_test_uk_12345")
    monkeypatch.setenv("STRIPE_PUBLISHABLE_KEY", "pk_test_uk_12345")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_uk_12345")

    stripe_calls: list[tuple[str, str, dict | None]] = []

    def fake_stripe_request(method: str, path: str, form_body=None, params=None):
        stripe_calls.append((method, path, form_body))
        if method == "POST" and path == "/checkout/sessions":
            return {
                "id": "cs_test_uk_001",
                "url": "https://checkout.stripe.com/c/pay/cs_test_uk_001",
                "payment_status": "unpaid",
            }
        if method == "GET" and path == "/checkout/sessions/cs_test_uk_001":
            return {
                "id": "cs_test_uk_001",
                "payment_status": "paid",
                "amount_total": 3000,
                "currency": "gbp",
                "customer_details": {"name": "UK Founder"},
                "payment_intent": {
                    "id": "pi_uk_001",
                    "payment_method": {
                        "id": "pm_uk_001",
                        "card": {"brand": "visa", "last4": "4242", "exp_month": 12, "exp_year": 2030},
                    },
                },
            }
        raise AssertionError(f"Unexpected Stripe call: {method} {path}")

    monkeypatch.setattr(billing, "_stripe_request", fake_stripe_request)

    init_res = client.post(
        "/api/billing/checkout",
        headers=headers,
        json={
            "plan_id": "pro",
            "billing_cycle": "monthly",
            "billing_mode": "live",
            "provider": "stripe",
            "currency": "GBP",
            "return_origin": "https://tectonic.example.co.uk",
        },
    )
    assert init_res.status_code == 200
    init_body = init_res.json()
    assert init_body["status"] == "pending"
    assert init_body["provider"] == "stripe"
    assert init_body["stripe"]["checkout_url"] == "https://checkout.stripe.com/c/pay/cs_test_uk_001"
    assert init_body["stripe"]["amount"] == 3000
    assert init_body["stripe"]["currency"] == "GBP"
    tx_id = init_body["tx_id"]
    assert stripe_calls[0][2]["line_items[0][price_data][currency]"] == "gbp"
    assert stripe_calls[0][2]["line_items[0][price_data][unit_amount]"] == "3000"
    assert "https://tectonic.example.co.uk/?billing_stripe_status=success" in stripe_calls[0][2]["success_url"]

    # Plan remains starter until /stripe/verify confirms paid
    assert entitlements.get_plan_id(uid) == "starter"

    verify_res = client.post(
        "/api/billing/stripe/verify",
        headers=headers,
        json={"tx_id": tx_id, "session_id": "cs_test_uk_001"},
    )
    assert verify_res.status_code == 200
    v_body = verify_res.json()
    assert v_body["status"] == "succeeded"
    assert v_body["provider"] == "stripe"
    assert v_body["payment_method"]["provider"] == "stripe"
    assert v_body["payment_method"]["last4"] == "4242"
    assert entitlements.get_plan_id(uid) == "pro"
    assert entitlements.plan_status(uid)["billing_currency"] == "GBP"

    # Re-verifying same session is idempotent
    verify_again = client.post(
        "/api/billing/stripe/verify",
        headers=headers,
        json={"tx_id": tx_id, "session_id": "cs_test_uk_001"},
    )
    assert verify_again.status_code == 200
    assert verify_again.json()["already_processed"] is True

