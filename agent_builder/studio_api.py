"""Studio HTTP API shared by both servers (server.py locally, server_full.py on Cloud Run).

* ``/auth/*``: sign-in (see auth.py). Sign-in is on by default; ``TECTONIC_AUTH=off`` runs a single-user
  Studio without accounts (the frontend then skips the login screen).
* ``/api/system/agents/*``: the signed-in user's generated agents, their files and their ``.env``.

``install(app)`` adds both routers and, with sign-in on, the request gate that confines every call to the
caller's own workspace.
"""

from __future__ import annotations

import datetime
import os
import re
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Request

from . import auth, billing, entitlements, org_policy, rbac
from .db import OrganizationRepository
from .tools.file_manager import resolve_safe_path
from .workspace import current_user, module_prefix, output_dir

router = APIRouter()
_AGENT_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,80}$")
_LOCAL_USER = {
    "id": None,
    "username": "local",
    "admin": True,
    "role": "admin",
    "rbac_role": "org_admin",
    "org_id": "default",
    "status": "active",
}


def auth_enabled() -> bool:
    return os.getenv("TECTONIC_AUTH", "on").strip().lower() not in ("off", "0", "false", "no")


def install(app) -> None:
    from . import model_settings  # noqa: F401  (registers each user's own Builder model)
    from .api_v1 import keys_compat_router, v1_router
    from .connectors_api import router as connectors_router
    from .media_api import router as media_router

    app.include_router(router)
    app.include_router(v1_router)
    app.include_router(keys_compat_router)
    # Images generated in the chat, served to their owner only.
    app.include_router(media_router)
    # The chat's secure "connect a data source" form (credentials never pass through the agents).
    app.include_router(connectors_router)
    if auth_enabled():
        app.add_middleware(auth.AuthMiddleware,
                           list_apps=lambda: [f"{module_prefix()}.{d.name}.{d.name}" for d in own_projects()])


def current_user_info() -> dict:
    """The signed-in user (with sign-in off: a local admin)."""
    if not auth_enabled():
        return _LOCAL_USER
    user = auth.get_user(current_user() or "")
    if user is None:
        raise HTTPException(401, "Sign in required")
    return user


def _ensure_default_agents() -> None:
    """Seed built-in starter agents into the active workspace if not yet provisioned."""
    try:
        from . import builtin_agents

        uid = current_user() if auth_enabled() else None
        if not auth_enabled() or uid:
            builtin_agents.ensure_default_agents(uid)
    except Exception:
        pass


def own_projects() -> list[Path]:
    """The signed-in user's generated projects, newest first."""
    _ensure_default_agents()
    root = output_dir()
    if not root.exists():
        return []
    found = [d for d in root.iterdir()
             if d.is_dir() and not d.name.startswith((".", "_")) and (d / d.name / "agent.py").exists()]
    return sorted(found, key=lambda p: p.stat().st_mtime, reverse=True)


def own_project(name: str) -> Path:
    """A project folder of the signed-in user (never a path outside their workspace)."""
    if not _AGENT_NAME.match(name or ""):
        raise HTTPException(400, "Invalid agent name")
    d = output_dir() / name
    if not d.is_dir():
        raise HTTPException(404, f"Agent '{name}' not found")
    return d


def _server_key() -> bool:
    return bool(os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY"))


# --- execution control: immediate stop of active agent runs --------------------------------------
@router.post("/api/run/stop")
@router.post("/run/abort")
async def stop_run(body: dict = Body(default_factory=dict)):
    """Immediately stop all in-flight execution flows (LLM calls, tool runs, sub-agents)."""
    from .execution_manager import manager

    session_id = body.get("sessionId") or body.get("session_id")
    app_name = body.get("appName") or body.get("app_name") or "agent_builder"
    count = await manager.abort_execution(session_id=session_id, app_name=app_name)
    return {"status": "stopped", "cancelled": count}


# --- accounts ------------------------------------------------------------------------------------
@router.get("/auth/config")
async def auth_config():
    return {
        "auth": auth_enabled(),
        "email_otp_required": auth.email_otp_required(),
    }


@router.post("/auth/register/request-otp")
async def auth_register_request_otp(body: dict = Body(...)):
    try:
        return auth.request_signup_otp(
            str(body.get("username", "")),
            str(body.get("password", "")),
            str(body.get("email") or ""),
            org_name=body.get("org_name"),
        )
    except auth.AuthError as exc:
        raise HTTPException(400, str(exc))


@router.post("/auth/register/resend-otp")
async def auth_register_resend_otp(body: dict = Body(...)):
    try:
        return auth.resend_signup_otp(str(body.get("email") or ""))
    except auth.AuthError as exc:
        raise HTTPException(400, str(exc))


@router.post("/auth/register/verify-otp")
async def auth_register_verify_otp(body: dict = Body(...)):
    try:
        user = auth.verify_signup_otp(
            str(body.get("email") or ""),
            str(body.get("otp") or ""),
        )
    except auth.AuthError as exc:
        raise HTTPException(400, str(exc))
    return {"token": auth.issue_token(user), "user": user}


@router.post("/auth/register")
async def auth_register(body: dict = Body(...)):
    if auth.email_otp_required():
        raise HTTPException(
            400,
            "Email OTP verification is required. Start signup via /auth/register/request-otp.",
        )
    try:
        user = auth.register(
            str(body.get("username", "")),
            str(body.get("password", "")),
            email=body.get("email"),
            org_name=body.get("org_name"),
        )
    except auth.AuthError as exc:
        raise HTTPException(400, str(exc))
    return {"token": auth.issue_token(user), "user": user}


@router.post("/auth/register/enterprise")
async def auth_register_enterprise(body: dict = Body(...)):
    """Provision a new isolated Enterprise organization along with its founding org_admin."""
    if auth.email_otp_required():
        raise HTTPException(
            400,
            "Email OTP verification is required. Pass org_name to /auth/register/request-otp.",
        )
    try:
        user = auth.register_enterprise(
            str(body.get("username", "")),
            str(body.get("password", "")),
            org_name=str(body.get("org_name") or ""),
            email=body.get("email"),
        )
    except auth.AuthError as exc:
        raise HTTPException(400, str(exc))
    org = OrganizationRepository.get_by_id(user.get("org_id"))
    return {"token": auth.issue_token(user), "user": user, "organization": org}


@router.post("/auth/login")
async def auth_login(body: dict = Body(...)):
    try:
        ident = str(body.get("username") or body.get("email") or body.get("identifier") or "")
        user = auth.login(ident, str(body.get("password", "")))
    except auth.AuthError as exc:
        raise HTTPException(401, str(exc))
    return {"token": auth.issue_token(user), "user": user}


@router.get("/auth/me")
async def auth_me():
    user = current_user_info()
    _ensure_default_agents()
    plan_id = entitlements.get_plan_id(current_user())
    sub = None
    if current_user():
        from .db import SubscriptionRepository

        sub = SubscriptionRepository.get_by_user_id(current_user())
    return {"user": user, "plan_id": plan_id, "subscription": sub}


# --- subscription plans (no payment yet: choosing/switching is free) -----------------------------
@router.get("/api/plans")
async def list_plans():
    """Every plan for the picker/compare UI, with the user's current choice flagged."""
    return {"plans": entitlements.public_plans(current_user())}


@router.get("/api/plan")
async def current_plan():
    """The signed-in user's plan and what it entitles them to (models, modules, usage)."""
    return entitlements.plan_status(current_user())


@router.put("/api/plan")
async def choose_plan(body: dict = Body(...)):
    """Choose or switch plan: {plan_id}."""
    uid = current_user()
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    plan_id = str(body.get("plan_id", "")).strip()
    try:
        entitlements.set_plan_id(uid, plan_id)
    except ValueError as exc:
        msg = str(exc)
        status_code = 403 if "admin" in msg.lower() else 400
        raise HTTPException(status_code, msg) from exc
    return entitlements.plan_status(uid)


@router.get("/api/plan/report")
async def plan_report():
    """Account-wide plan-compliance report: live usage vs. limits, plus one report per project."""
    return entitlements.account_report(current_user())


# --- subscription card checkout & billing history (demo simulator + PCI-SAQ-A live adapter) ----
@router.get("/api/billing/config")
async def billing_config():
    """Authoritative billing pricing, Demo/Live mode config, and test card presets."""
    return billing.get_billing_config()


@router.get("/api/billing/history")
async def billing_history():
    """Saved masked payment methods (brand + last4 only) and recent subscription invoices."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    return billing.get_billing_history(uid)


@router.get("/api/billing/preview")
async def billing_preview(
    plan_id: str,
    billing_cycle: str = "monthly",
    currency: str = "",
    payment_method: str = "card",
    auto_renew: bool = True,
):
    """Server-calculated pricing breakdown: annual 20% discount, upgrade/downgrade proration, tax & renewal date."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.calculate_checkout_quote(
            user_id=uid,
            plan_id=plan_id,
            billing_cycle=billing_cycle,
            currency=currency,
            payment_method=payment_method,
            auto_renew=auto_renew,
        )
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.post("/api/billing/auto-renew")
async def billing_auto_renew(body: dict = Body(...)):
    """Toggle subscription auto-renewal flag cleanly."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    return billing.toggle_auto_renew(uid, bool(body.get("auto_renew", True)))


@router.post("/api/billing/enterprise-inquiry")
async def billing_enterprise_inquiry(body: dict = Body(...)):
    """Submit Enterprise Contact Sales form and store details in SQLite."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.submit_enterprise_inquiry(uid, body)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.get("/api/billing/enterprise-inquiry")
async def billing_enterprise_inquiries():
    """List Enterprise inquiries submitted by this account."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    from .db import BillingRepository

    return {"inquiries": BillingRepository.list_enterprise_inquiries(user_id=uid)}


@router.post("/api/billing/checkout")
async def billing_checkout(body: dict = Body(...)):
    """Execute Demo card checkout or create a Live PSP checkout session (rejects raw PAN/CVV)."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.process_checkout(uid, body)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.post("/api/billing/confirm-3ds")
async def billing_confirm_3ds(body: dict = Body(...)):
    """Complete a simulated 3D-Secure / UPI Collect / Bank OTP authentication step."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.confirm_demo_3ds(uid, body)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.post("/api/billing/razorpay/verify")
async def billing_razorpay_verify(body: dict = Body(...)):
    """Verify Razorpay Checkout HMAC signature + server-side payment status and activate subscription."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.verify_razorpay_payment(uid, body)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.post("/api/billing/stripe/verify")
async def billing_stripe_verify(body: dict = Body(...)):
    """Retrieve Stripe Checkout Session server-side, confirm payment_status == paid, and unlock plan."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.verify_stripe_session(uid, body)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.post("/api/billing/cancel")
async def billing_cancel(body: dict = Body(...)):
    """Mark a pending checkout transaction as cancelled when the user dismisses Razorpay Checkout."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.cancel_pending_checkout(uid, body)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.post("/api/billing/fail")
async def billing_fail(body: dict = Body(...)):
    """Record a failed payment attempt returned by Razorpay Checkout."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.record_checkout_failure(uid, body)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.get("/api/billing/transaction/{tx_id}")
async def billing_transaction_status(tx_id: str):
    """Poll status of a pending checkout transaction (e.g. settled via async Razorpay webhook)."""
    uid = current_user() or ("local" if not auth_enabled() else None)
    if not uid:
        raise HTTPException(401, "Signed-in user context required")
    try:
        return billing.get_transaction_status(uid, tx_id)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


@router.post("/api/billing/webhook")
async def billing_webhook(request: Request):
    """HMAC-SHA256 verified, replay-safe Razorpay / PSP webhook handler."""
    raw_body = await request.body()
    sig = (
        request.headers.get("x-razorpay-signature")
        or request.headers.get("stripe-signature")
        or request.headers.get("x-tectonic-signature")
    )
    event_id_header = request.headers.get("x-razorpay-event-id")
    try:
        return billing.handle_webhook(raw_body, sig, event_id_header=event_id_header)
    except billing.BillingError as exc:
        raise HTTPException(exc.status_code, {"code": exc.code, "detail": exc.message, **exc.extra}) from exc


# --- image generation for the Studio's Image window (owner-scoped, plan-gated) -------------------
def _image_ctx() -> "tectonic_runtime.CallContext":  # type: ignore[name-defined]
    from tectonic_runtime import CallContext

    return CallContext(agent_id="studio_user", tenant_id=current_user() or "default",
                       session_id="studio-images", role="worker")


@router.get("/api/images/recent")
async def recent_images():
    """Images this account has generated, newest first (rendered by the Image window)."""
    from tectonic_runtime import get_runtime

    result = await get_runtime().module("image_generation").invoke("recent", {"whole_account": True}, _image_ctx())
    if not result.ok:
        raise HTTPException(400, result.error)
    return result.data


@router.post("/api/images/generate")
async def generate_image(body: dict = Body(...)):
    """Generate images from a prompt for this account: {prompt, aspect_ratio?, count?, style?}."""
    from tectonic_runtime import get_runtime

    if not entitlements.module_allowed(entitlements.effective_plan_id(current_user()), "image_generation"):
        raise HTTPException(403, {"code": "MODULE_LOCKED", "detail": "Image generation is not included in your plan."})
    prompt = str(body.get("prompt", "")).strip()
    if not prompt:
        raise HTTPException(400, "prompt is required")
    result = await get_runtime().module("image_generation").invoke("generate", {
        "prompt": prompt,
        "aspect_ratio": str(body.get("aspect_ratio", "1:1")),
        "count": max(1, min(4, int(body.get("count", 1)))),
        "style": str(body.get("style", "auto")),
    }, _image_ctx())
    if not result.ok:
        raise HTTPException(400, result.error)
    return result.data


# --- web search provider choice (DuckDuckGo / Tavily / Apify) -------------------------------------
@router.get("/api/web-search")
async def web_search_status():
    from .tools import web_search

    return web_search.providers_status(current_user())


@router.put("/api/web-search")
async def web_search_choose(body: dict = Body(...)):
    from .tools import web_search

    try:
        web_search.set_provider(current_user(), str(body.get("provider", "")).strip().lower())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return web_search.providers_status(current_user())


@router.post("/api/web-search")
async def web_search_execute(body: dict = Body(...)):
    """Directly execute a web search with graceful fallback across providers."""
    from .tools import web_search

    query = str(body.get("query", "")).strip()
    if not query:
        raise HTTPException(400, "query must not be empty")
    max_results = int(body.get("max_results", 5))
    provider = body.get("provider")
    return web_search.web_search(query=query, max_results=max_results, provider=provider)


# --- the Builder's model ------------------------------------------------------------------------
@router.get("/studio/settings")
async def studio_settings():
    """This user's mode (default | custom), the model and key actually in use (masked), their saved override
    (masked) and the platform default."""
    from . import model_settings

    return model_settings.status(admin=current_user_info()["admin"])


async def _settings_call(call):
    from . import model_settings

    try:
        return await call(model_settings, current_user_info()["admin"])
    except model_settings.SettingsError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/studio/settings")
async def studio_settings_update(body: dict = Body(...)):
    """{model, anthropic_api_key?, google_api_key?}: the platform default, for every user (admin; not on Cloud Run)."""
    return await _settings_call(lambda ms, admin: ms.apply_default(
        str(body.get("model", "")), body.get("anthropic_api_key"), body.get("google_api_key"), admin=admin))


@router.put("/studio/settings/custom")
async def studio_custom_save(body: dict = Body(...)):
    """{model, api_key?}: overwrite this user's one custom override and switch to it."""
    return await _settings_call(lambda ms, admin: ms.save_custom(str(body.get("model", "")), body.get("api_key"), admin=admin))


@router.delete("/studio/settings/custom")
async def studio_custom_clear():
    """Delete this user's override (model and key) and return to the platform default."""
    return await _settings_call(lambda ms, admin: ms.clear_custom(admin=admin))


@router.post("/studio/settings/mode")
async def studio_mode(body: dict = Body(...)):
    """{mode: "default" | "custom"}: toggle without losing the saved override."""
    return await _settings_call(lambda ms, admin: ms.set_mode(str(body.get("mode", "")), admin=admin))


# --- the user's generated agents -----------------------------------------------------------------
@router.get("/api/system/agents")
async def list_system_agents():
    """CreatedAgent[]: { name, appName, path, files, promptPreview, hasAgentPy, lastModified }."""
    agents = []
    for d in own_projects():
        ap = d / d.name / "agent.py"
        agents.append({
            "name": d.name,
            "appName": f"{module_prefix()}.{d.name}.{d.name}",  # ADK dotted path
            "path": f"generated_agents/{d.name}",  # never expose the server's folder layout
            "files": [str(f.relative_to(d)).replace("\\", "/") for f in d.rglob("*.py") if f.is_file()],
            "promptPreview": "",
            "hasAgentPy": True,
            "lastModified": datetime.datetime.fromtimestamp(ap.stat().st_mtime).isoformat(),
        })
    return {"agents": agents}


@router.get("/api/system/agents/{name}/files")
async def get_agent_files(name: str):
    d = own_project(name)
    files = {}
    for f in d.rglob("*"):
        if f.is_file() and not f.name.startswith(".") and "__pycache__" not in f.parts:
            try:
                files[str(f.relative_to(d)).replace("\\", "/")] = f.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                pass  # binary files
    return {"files": files}


@router.post("/api/system/agents/{name}/files")
async def save_agent_file(name: str, body: dict = Body(...)):
    d = own_project(name)
    fp, content = body.get("filePath"), body.get("content")
    if not fp or content is None:
        raise HTTPException(400, "filePath and content required")
    try:
        full = resolve_safe_path(str(fp), base=d)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    full.parent.mkdir(parents=True, exist_ok=True)
    full.write_text(content, encoding="utf-8")
    return {"success": True, "message": f"Saved {fp}"}


@router.get("/api/system/agents/{name}/env")
async def get_agent_env(name: str):
    """AgentEnvConfig: { agentName, hasKey, apiKey, model, agentEnvExists, envPath }.
    Without its own key an agent runs on the server's key, which is never sent to the browser."""
    env_path = own_project(name) / ".env"
    key, model = "", "gemini-3.6-flash"
    if env_path.exists():
        txt = env_path.read_text(encoding="utf-8")
        gk = re.search(r"^(?:GOOGLE|GEMINI)_API_KEY=(.*)$", txt, re.MULTILINE)
        mk = re.search(r"^GEMINI_MODEL=(.*)$", txt, re.MULTILINE)
        key = gk.group(1).strip() if gk else ""
        model = mk.group(1).strip() if mk else model
    if key and key == (os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY")):
        key = ""  # projects generated before this fix carry the server's own key: never hand it out
    return {"agentName": name, "hasKey": bool(key) or _server_key(), "apiKey": key, "model": model,
            "agentEnvExists": env_path.exists(), "envPath": f"generated_agents/{name}/.env"}


@router.post("/api/system/agents/{name}/env")
async def save_agent_env(name: str, body: dict = Body(...)):
    d = own_project(name)
    key = (body.get("apiKey") or "").strip()
    model = (body.get("model") or "gemini-3.6-flash").strip()
    if not key:
        raise HTTPException(400, "apiKey required")
    (d / ".env").write_text(f"GOOGLE_API_KEY={key}\nGEMINI_API_KEY={key}\nGEMINI_MODEL={model}\n", encoding="utf-8")
    return {"success": True, "message": f"Saved .env for {name}", "envPath": f"generated_agents/{name}/.env"}


# --- conversation history & per-conversation 3D telemetry snapshots -----------------------------
def _conversation_owner() -> str:
    if not auth_enabled():
        return current_user() or "local"
    uid = current_user()
    if not uid:
        raise HTTPException(401, "Sign in required")
    return uid


@router.get("/api/conversations")
async def list_conversations():
    from .db import ConversationRepository

    return {"conversations": ConversationRepository.list_by_user(_conversation_owner())}


@router.get("/api/conversations/{conv_id}")
async def get_conversation(conv_id: str):
    from .db import ConversationRepository

    rec = ConversationRepository.get(_conversation_owner(), conv_id)
    if rec is None:
        raise HTTPException(404, "Conversation not found")
    return rec


@router.put("/api/conversations/{conv_id}")
async def save_conversation(conv_id: str, body: dict = Body(...)):
    from .db import ConversationRepository

    if not conv_id or len(conv_id) > 128:
        raise HTTPException(400, "Invalid conversation id")
    try:
        summary = ConversationRepository.upsert(_conversation_owner(), conv_id, body)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    return summary


@router.patch("/api/conversations/{conv_id}")
async def rename_conversation(conv_id: str, body: dict = Body(...)):
    from .db import ConversationRepository

    try:
        summary = ConversationRepository.rename(_conversation_owner(), conv_id, str(body.get("title", "")))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if summary is None:
        raise HTTPException(404, "Conversation not found")
    return summary


@router.delete("/api/conversations/{conv_id}")
async def delete_conversation(conv_id: str):
    from .db import ConversationRepository

    deleted = ConversationRepository.delete(_conversation_owner(), conv_id)
    if not deleted:
        raise HTTPException(404, "Conversation not found")
    return {"deleted": True, "id": conv_id}


# --- Admin-controlled allowed_models registry, dynamic routing logs & enterprise Org RBAC ------
def _registry_org(user: dict, requested_org_id: str | None = None, *, permission: str = rbac.PERM_ORG_MODELS_READ) -> str:
    try:
        return rbac.authorize(user, permission, requested_org_id)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc


@router.get("/studio/models/registry")
async def get_model_registry(org_id: str | None = None):
    """View the organization's allowed_models list, default_model, and RBAC edit permissions."""
    from . import model_registry

    user = current_user_info()
    target_org = _registry_org(user, org_id, permission=rbac.PERM_ORG_MODELS_READ)
    reg = model_registry.get_registry(target_org)
    return {
        **reg,
        "can_edit": rbac.has_permission(user, rbac.PERM_ORG_MODELS_WRITE),
        "role": user.get("role") or ("admin" if user.get("admin") else "user"),
        "rbac_role": rbac.normalize_role(user),
    }


@router.put("/studio/models/registry")
async def replace_model_registry(body: dict = Body(...)):
    """Admin-only: replace allowed_models and default_model for an organization."""
    from . import model_registry

    user = current_user_info()
    target_org = _registry_org(user, body.get("org_id"), permission=rbac.PERM_ORG_MODELS_WRITE)
    try:
        reg = model_registry.update_registry(
            allowed_models=body.get("allowed_models"),
            default_model=body.get("default_model"),
            org_id=target_org,
            admin=True,
            actor=user,
        )
        return {**reg, "can_edit": True, "role": user.get("role") or "admin", "rbac_role": rbac.normalize_role(user)}
    except model_registry.RegistryPermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except model_registry.RegistryError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/studio/models/registry")
async def upsert_model_registry_entry(body: dict = Body(...)):
    """Admin-only: add or update a single model entry in allowed_models."""
    from . import model_registry

    user = current_user_info()
    target_org = _registry_org(user, body.get("org_id"), permission=rbac.PERM_ORG_MODELS_WRITE)
    try:
        entry = {
            "model_id": body.get("model_id") or body.get("id"),
            "provider": body.get("provider"),
            "description": body.get("description"),
        }
        reg = model_registry.upsert_allowed_model(
            entry,
            set_default=bool(body.get("set_default", False)),
            org_id=target_org,
            admin=True,
            actor=user,
        )
        return {**reg, "can_edit": True, "role": user.get("role") or "admin", "rbac_role": rbac.normalize_role(user)}
    except model_registry.RegistryPermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except model_registry.RegistryError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.delete("/studio/models/registry/{model_id:path}")
async def delete_model_registry_entry(model_id: str, org_id: str | None = None):
    """Admin-only: remove a model_id from allowed_models."""
    from . import model_registry

    user = current_user_info()
    target_org = _registry_org(user, org_id, permission=rbac.PERM_ORG_MODELS_WRITE)
    try:
        reg = model_registry.remove_allowed_model(model_id, org_id=target_org, admin=True, actor=user)
        return {**reg, "can_edit": True, "role": user.get("role") or "admin", "rbac_role": rbac.normalize_role(user)}
    except model_registry.RegistryPermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except model_registry.RegistryError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/studio/models/registry/reset")
async def reset_model_registry(body: dict = Body(default_factory=dict)):
    """Admin-only: reset organization's allowed_models store back to environment/default configuration."""
    from . import model_registry

    user = current_user_info()
    target_org = _registry_org(user, body.get("org_id"), permission=rbac.PERM_ORG_MODELS_WRITE)
    reg = model_registry.reset_registry(org_id=target_org, admin=True, actor=user)
    return {**reg, "can_edit": True, "role": user.get("role") or "admin", "rbac_role": rbac.normalize_role(user)}


@router.get("/studio/models/routing-logs")
async def get_model_routing_logs(org_id: str | None = None, limit: int = 50):
    """Inspect recent dynamic model selection decisions (model_id + reason) for the organization."""
    from . import model_router

    user = current_user_info()
    target_org = _registry_org(user, org_id, permission=rbac.PERM_ORG_MODELS_READ)
    return {"org_id": target_org, "logs": model_router.get_routing_logs(org_id=target_org, limit=limit)}


@router.get("/studio/org/settings")
async def get_org_settings(org_id: str | None = None):
    """Read the organization's tone & AI governance policy (scoped to caller's org)."""
    user = current_user_info()
    try:
        policy = org_policy.get_org_policy_for_user(user, org_id)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    return {
        "policy": policy,
        "presets": org_policy.list_presets(),
        "can_edit": rbac.has_permission(user, rbac.PERM_ORG_POLICY_WRITE),
        "role": rbac.normalize_role(user),
    }


@router.put("/studio/org/settings")
async def update_org_settings(body: dict = Body(...)):
    """Admin-only: update organization-wide communication tone and model lock settings."""
    user = current_user_info()
    try:
        policy = org_policy.update_org_policy(
            user,
            tone_preset=body.get("tone_preset"),
            tone_instructions=body.get("tone_instructions"),
            enforce_tone=body.get("enforce_tone"),
            default_model_mode=body.get("default_model_mode"),
            allow_user_model_override=body.get("allow_user_model_override"),
            target_org_id=body.get("org_id"),
        )
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "policy": policy,
        "presets": org_policy.list_presets(),
        "can_edit": True,
        "role": rbac.normalize_role(user),
    }


@router.get("/studio/org/members")
async def list_org_members(org_id: str | None = None):
    """Admin-only: list employees and admins in this organization."""
    user = current_user_info()
    try:
        members = auth.list_org_members(user, org_id=org_id)
        resolved_org = rbac.authorize(user, rbac.PERM_ORG_MEMBERS_READ, org_id)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    return {"org_id": resolved_org, "members": members}


@router.post("/studio/org/members")
async def create_org_member(body: dict = Body(...)):
    """Admin-only: create/invite an employee or co-admin inside this organization."""
    user = current_user_info()
    try:
        member = auth.create_org_member(
            user,
            username=str(body.get("username") or ""),
            password=str(body.get("password") or ""),
            email=body.get("email"),
            role=str(body.get("role") or "employee"),
            org_id=body.get("org_id"),
        )
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except (auth.AuthError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"member": member}


@router.patch("/studio/org/members/{user_id}")
async def update_org_member(user_id: str, body: dict = Body(...)):
    """Admin-only: change a member's role or status ('active' | 'disabled') inside this organization."""
    user = current_user_info()
    try:
        member = auth.update_org_member(
            user,
            member_user_id=user_id,
            role=body.get("role"),
            status=body.get("status"),
            target_org_id=body.get("org_id"),
        )
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except (auth.AuthError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"member": member}


@router.get("/studio/organizations")
async def list_organizations():
    """Super-admin only: list all organizations registered on the platform."""
    user = current_user_info()
    try:
        rbac.authorize(user, rbac.PERM_ORG_LIST_ALL, "default")
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    return {"organizations": OrganizationRepository.list_all()}


@router.post("/studio/organizations")
async def create_organization(body: dict = Body(...)):
    """Super-admin only: provision a new organization tenant."""
    user = current_user_info()
    try:
        rbac.authorize(user, rbac.PERM_ORG_CREATE, "default")
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    name = " ".join(str(body.get("name") or "").strip().split())
    if len(name) < 2 or len(name) > 80:
        raise HTTPException(400, "Organization name must be 2-80 characters.")
    slug = auth._slugify_org_name(str(body.get("slug") or name))
    org_id = str(body.get("org_id") or f"org_{slug}").strip()
    if OrganizationRepository.get_by_id(org_id) or OrganizationRepository.get_by_slug(slug):
        raise HTTPException(400, "An organization with that id or slug already exists.")
    org = OrganizationRepository.create(
        org_id=org_id,
        name=name,
        slug=slug,
        plan_tier=str(body.get("plan_tier") or "enterprise"),
        status="active",
        owner_user_id=user.get("id"),
    )
    return {"organization": org}
