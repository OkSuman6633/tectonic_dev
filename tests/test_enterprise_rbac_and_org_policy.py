"""End-to-end tests for multi-tenant Enterprise RBAC, per-org tone, and policy enforcement."""

from __future__ import annotations

import asyncio
import types as py_types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from google.adk.agents import LlmAgent
from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse
from google.genai import types


class _RecordingLlm(BaseLlm):
    seen_instructions: list = []
    seen_models: list = []

    async def generate_content_async(self, llm_request, stream=False):
        si = str(getattr(getattr(llm_request, "config", None), "system_instruction", "") or "")
        self.seen_instructions.append(si)
        self.seen_models.append(llm_request.model)
        yield LlmResponse(content=types.Content(role="model", parts=[types.Part(text=f"reply:{self.model}")]))


@pytest.fixture
def enterprise_app(tmp_path, monkeypatch):
    from agent_builder import auth, db, model_router, model_settings, studio_api

    monkeypatch.setenv("TECTONIC_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "enterprise-rbac-test-secret")
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_EMAIL_OTP_REQUIRED", "off")
    monkeypatch.setenv("TECTONIC_SUPER_ADMINS", "platform_root")
    monkeypatch.delenv("TECTONIC_ALLOWED_MODELS", raising=False)
    monkeypatch.delenv("TECTONIC_DEFAULT_MODEL", raising=False)
    monkeypatch.setattr(auth, "_secret_cache", None)

    db.close_connections()
    db.init_db()
    model_settings._choices.clear()
    model_settings._key_source.clear()
    model_settings._errors.clear()
    with model_router._delegate_cache_lock:
        model_router._delegate_cache.clear()
    with model_router._logs_lock:
        model_router._routing_logs.clear()

    app = FastAPI()
    studio_api.install(app)
    app.add_middleware(auth.AuthMiddleware, list_apps=lambda: [])

    yield TestClient(app)

    db.close_connections()


def test_multi_tenant_rbac_and_cross_org_isolation(enterprise_app: TestClient):
    # 1. Create two isolated organizations via enterprise registration
    r_acme = enterprise_app.post(
        "/auth/register/enterprise",
        json={
            "username": "alice_acme",
            "email": "alice@acme.test",
            "password": "password-1234",
            "org_name": "Acme Corp",
        },
    )
    assert r_acme.status_code == 200, r_acme.text
    acme_token = r_acme.json()["token"]
    acme_user = r_acme.json()["user"]
    acme_org = acme_user["org_id"]
    assert acme_org == "org_acme-corp"
    assert acme_user["rbac_role"] == "org_admin"

    r_globex = enterprise_app.post(
        "/auth/register/enterprise",
        json={
            "username": "bob_globex",
            "email": "bob@globex.test",
            "password": "password-1234",
            "org_name": "Globex Inc",
        },
    )
    assert r_globex.status_code == 200, r_globex.text
    globex_token = r_globex.json()["token"]
    globex_user = r_globex.json()["user"]
    globex_org = globex_user["org_id"]
    assert globex_org == "org_globex-inc"
    assert globex_user["rbac_role"] == "org_admin"

    acme_headers = {"Authorization": f"Bearer {acme_token}"}
    globex_headers = {"Authorization": f"Bearer {globex_token}"}

    # 2. Cross-tenant boundary: Org Admin of Acme CANNOT read/write Globex's registry, settings, or members
    assert enterprise_app.get(f"/studio/models/registry?org_id={globex_org}", headers=acme_headers).status_code == 403
    assert enterprise_app.put(
        "/studio/models/registry",
        headers=acme_headers,
        json={"org_id": globex_org, "allowed_models": [{"model_id": "gemini-4-carbon", "provider": "google", "description": "x"}]},
    ).status_code == 403
    assert enterprise_app.get(f"/studio/org/settings?org_id={globex_org}", headers=acme_headers).status_code == 403
    assert enterprise_app.put(
        "/studio/org/settings",
        headers=acme_headers,
        json={"org_id": globex_org, "tone_preset": "concise", "enforce_tone": True},
    ).status_code == 403
    assert enterprise_app.get(f"/studio/org/members?org_id={globex_org}", headers=acme_headers).status_code == 403

    # Neither org_admin may list platform-wide organizations (super_admin only)
    assert enterprise_app.get("/studio/organizations", headers=acme_headers).status_code == 403

    # 3. Acme Org Admin adds an employee and a second org_admin strictly inside Acme
    r_emp = enterprise_app.post(
        "/studio/org/members",
        headers=acme_headers,
        json={
            "username": "emma_acme",
            "email": "emma@acme.test",
            "password": "password-1234",
            "role": "employee",
        },
    )
    assert r_emp.status_code == 200, r_emp.text
    emp_rec = r_emp.json()["member"]
    assert emp_rec["org_id"] == acme_org
    assert emp_rec["rbac_role"] == "employee"

    # Org Admin cannot escalate a member to super_admin
    r_escalate = enterprise_app.post(
        "/studio/org/members",
        headers=acme_headers,
        json={"username": "evil_root", "password": "password-1234", "role": "super_admin"},
    )
    assert r_escalate.status_code == 403

    # Globex admin CANNOT modify Acme's employee
    assert enterprise_app.patch(
        f"/studio/org/members/{emp_rec['id']}",
        headers=globex_headers,
        json={"status": "disabled"},
    ).status_code == 403

    # Acme admin CANNOT demote/disable themselves if they are the last active admin
    assert enterprise_app.patch(
        f"/studio/org/members/{acme_user['id']}",
        headers=acme_headers,
        json={"role": "employee"},
    ).status_code == 400

    # 4. Sign in as Acme employee and confirm employee permissions
    r_emp_login = enterprise_app.post("/auth/login", json={"username": "emma_acme", "password": "password-1234"})
    assert r_emp_login.status_code == 200
    emp_token = r_emp_login.json()["token"]
    emp_headers = {"Authorization": f"Bearer {emp_token}"}

    assert enterprise_app.get("/studio/org/settings", headers=emp_headers).status_code == 200
    assert enterprise_app.put(
        "/studio/org/settings",
        headers=emp_headers,
        json={"tone_preset": "friendly", "enforce_tone": True},
    ).status_code == 403
    assert enterprise_app.get("/studio/org/members", headers=emp_headers).status_code == 403
    assert enterprise_app.get(f"/studio/org/settings?org_id={globex_org}", headers=emp_headers).status_code == 403

    # 5. Disable Acme employee -> both login and existing token are immediately rejected with 403
    r_disable = enterprise_app.patch(
        f"/studio/org/members/{emp_rec['id']}",
        headers=acme_headers,
        json={"status": "disabled"},
    )
    assert r_disable.status_code == 200
    assert r_disable.json()["member"]["status"] == "disabled"

    r_blocked_me = enterprise_app.get("/auth/me", headers=emp_headers)
    assert r_blocked_me.status_code == 403
    assert enterprise_app.post("/auth/login", json={"username": "emma_acme", "password": "password-1234"}).status_code == 401


def test_super_admin_can_inspect_and_manage_across_orgs(enterprise_app: TestClient):
    from agent_builder import auth

    sa = auth.register("platform_root", "password-1234", role="super_admin")
    sa_token = auth.issue_token(sa)
    sa_headers = {"Authorization": f"Bearer {sa_token}"}

    enterprise_app.post(
        "/auth/register/enterprise",
        json={"username": "cfo_alpha", "password": "password-1234", "org_name": "Alpha Holdings"},
    )
    r_orgs = enterprise_app.get("/studio/organizations", headers=sa_headers)
    assert r_orgs.status_code == 200
    org_ids = {o["id"] for o in r_orgs.json()["organizations"]}
    assert "org_alpha-holdings" in org_ids

    r_set = enterprise_app.put(
        "/studio/org/settings",
        headers=sa_headers,
        json={"org_id": "org_alpha-holdings", "tone_preset": "compliance", "enforce_tone": True},
    )
    assert r_set.status_code == 200
    assert r_set.json()["policy"]["tone_preset"] == "compliance"


def test_per_org_tone_injection_and_model_lock_at_runtime(enterprise_app: TestClient, monkeypatch):
    from agent_builder import auth, org_policy, model_settings
    from agent_builder.shared_libraries.constants import MODEL
    from agent_builder.workflow_model import WorkflowModelPlugin
    from agent_builder.workspace import as_user

    # Register two org admins + one employee in Org A and one in Org B
    acme_admin = auth.register_enterprise("acme_admin", "password-1234", "Acme Analytics")
    globex_admin = auth.register_enterprise("globex_admin", "password-1234", "Globex Studio")
    acme_emp = auth.create_org_member(
        acme_admin, username="acme_dev", password="password-1234", role="employee"
    )
    globex_emp = auth.create_org_member(
        globex_admin, username="globex_dev", password="password-1234", role="employee"
    )

    # Admin configures distinct tones & policies per organization
    org_policy.update_org_policy(
        acme_admin,
        tone_preset="executive",
        tone_instructions="Always lead with ROI bullets and mention Acme Compliance Team.",
        enforce_tone=True,
        default_model_mode="tectonic_chosen",
        allow_user_model_override=False,
    )
    org_policy.update_org_policy(
        globex_admin,
        tone_preset="friendly",
        tone_instructions="Greet customers as Globex Partners with an upbeat signoff.",
        enforce_tone=True,
        default_model_mode="default",
        allow_user_model_override=True,
    )

    from agent_builder.shared_libraries.studio_model import StudioModel

    fake_llm = _RecordingLlm(model="gemini-3.5-flash-lite")
    monkeypatch.setattr(StudioModel, "current", lambda self: (fake_llm, fake_llm.model))
    monkeypatch.setattr(model_settings, "_check_key", lambda *a, **kw: asyncio.sleep(0))

    async def _run_for(user_rec: dict, inv_id: str) -> str:
        fake_llm.seen_instructions.clear()
        plugin = WorkflowModelPlugin()
        inv = py_types.SimpleNamespace(
            invocation_id=inv_id,
            app_name="agent_builder",
            agent=LlmAgent(name="assistant", model=MODEL, instruction="Base agent."),
            user_content=types.Content(role="user", parts=[types.Part(text="Summarize quarterly metrics")]),
            session=py_types.SimpleNamespace(id=f"s_{inv_id}", state={}),
        )
        with as_user(user_rec["id"]):
            await plugin.before_run_callback(invocation_context=inv)
            try:
                req = LlmRequest(
                    model="studio",
                    contents=[types.Content(role="user", parts=[types.Part(text="Summarize")])],
                    config=types.GenerateContentConfig(system_instruction="Base system."),
                )
                async for _ in MODEL.generate_content_async(req):
                    pass
                # Caller's request object must remain untouched
                assert org_policy.TONE_MARKER not in str(req.config.system_instruction)
            finally:
                await plugin.after_run_callback(invocation_context=inv)
        return fake_llm.seen_instructions[-1]

    si_acme = asyncio.run(_run_for(acme_emp, "inv-acme"))
    assert "Acme Analytics" in si_acme
    assert "Executive Briefing" in si_acme
    assert "Acme Compliance Team" in si_acme
    assert "Globex" not in si_acme

    si_globex = asyncio.run(_run_for(globex_emp, "inv-globex"))
    assert "Globex Studio" in si_globex
    assert "Friendly" in si_globex
    assert "Globex Partners" in si_globex
    assert "Acme" not in si_globex

    # Verify Acme's model override lock applies to Acme employee while Globex allows personal mode
    with as_user(acme_emp["id"]):
        assert model_settings.effective_mode() == "tectonic_chosen"
        with pytest.raises(model_settings.SettingsError, match="locked"):
            asyncio.run(model_settings.set_mode("custom", admin=False))

    with as_user(globex_emp["id"]):
        assert model_settings.effective_mode() == "default"
        st = model_settings.status(admin=False)
        assert st["can_customize"] is True


def test_otp_signup_preserves_org_name(tmp_path, monkeypatch):
    from agent_builder import auth, db, email_otp

    monkeypatch.setenv("TECTONIC_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "otp-org-test-secret")
    monkeypatch.setattr(auth, "_secret_cache", None)
    db.close_connections()
    db.init_db()

    captured = {}
    monkeypatch.setattr(email_otp, "validate_deliverable_email", lambda email: email.strip().lower())
    monkeypatch.setattr(
        email_otp,
        "send_otp_email",
        lambda *, recipient_email, username, otp_code: captured.update({"email": recipient_email, "otp": otp_code}),
    )

    res = auth.request_signup_otp("founder_z", "password-1234", "founder@zenith.io", org_name="Zenith Labs")
    assert res["status"] == "otp_sent"
    created = auth.verify_signup_otp("founder@zenith.io", captured["otp"])
    assert created["org_id"] == "org_zenith-labs"
    assert created["org_name"] == "Zenith Labs"
    assert created["rbac_role"] == "org_admin"
    assert created["admin"] is True
    db.close_connections()



def test_session_authenticated_api_keys_and_enterprise_admin_inventory(enterprise_app: TestClient):
    from agent_builder import auth

    # Setup two orgs (Acme and Globex), employees, and a platform super_admin
    acme_admin = enterprise_app.post(
        "/auth/register/enterprise",
        json={"username": "admin_acme", "email": "admin@acme.test", "password": "password-1234", "org_name": "Acme Corp"},
    ).json()
    globex_admin = enterprise_app.post(
        "/auth/register/enterprise",
        json={"username": "admin_globex", "email": "admin@globex.test", "password": "password-1234", "org_name": "Globex Inc"},
    ).json()

    acme_admin_hdr = {"Authorization": f"Bearer {acme_admin['token']}"}
    globex_admin_hdr = {"Authorization": f"Bearer {globex_admin['token']}"}

    enterprise_app.post(
        "/studio/org/members",
        headers=acme_admin_hdr,
        json={"username": "dev_acme", "email": "dev@acme.test", "password": "password-1234", "role": "employee"},
    )
    emp_login = enterprise_app.post("/auth/login", json={"username": "dev_acme", "password": "password-1234"}).json()
    emp_hdr = {"Authorization": f"Bearer {emp_login['token']}"}

    # 1. Signed-in user generates key with ONLY a name (no username, password, scopes, RPM, or expiration required)
    r_emp_key = enterprise_app.post("/api/keys", headers=emp_hdr, json={"name": "Portal SDK"})
    assert r_emp_key.status_code == 200, r_emp_key.text
    emp_key_data = r_emp_key.json()
    assert emp_key_data["key"].startswith("tec_live_")
    assert emp_key_data["api_key"]["scopes"] == ["*"]
    assert emp_key_data["api_key"]["rate_limit_rpm"] is None
    assert emp_key_data["api_key"]["expires_at"] is None
    assert emp_key_data["api_key"]["created_by_username"] == "dev_acme"

    # Also test passwordless rotation for signed-in user
    r_rot = enterprise_app.post(
        f"/api/keys/{emp_key_data['api_key']['id']}/rotate",
        headers=emp_hdr,
        json={"grace_seconds": 0},
    )
    assert r_rot.status_code == 200, r_rot.text
    rotated_id = r_rot.json()["api_key"]["id"]

    # Create one key by Acme Admin and one by Globex Admin
    assert enterprise_app.post("/api/keys", headers=acme_admin_hdr, json={"name": "Acme CI"}).status_code == 200
    assert enterprise_app.post("/api/keys", headers=globex_admin_hdr, json={"name": "Globex CI"}).status_code == 200

    # 2. Employee CANNOT view enterprise inventory or enterprise usage
    assert enterprise_app.get("/api/keys/enterprise", headers=emp_hdr).status_code == 403
    assert enterprise_app.get("/api/usage?scope=enterprise", headers=emp_hdr).status_code == 403
    emp_list = enterprise_app.get("/api/keys", headers=emp_hdr).json()
    assert emp_list["is_admin"] is False
    assert emp_list["enterprise_keys"] == []

    # 3. Acme Org Admin sees ALL Acme keys (including dev_acme's created & rotated keys + Acme CI), never Globex's
    ent_acme = enterprise_app.get("/api/keys/enterprise", headers=acme_admin_hdr)
    assert ent_acme.status_code == 200
    acme_keys = ent_acme.json()["keys"]
    names_seen = {k["name"] for k in acme_keys}
    creators_seen = {k["created_by_username"] for k in acme_keys}
    assert "Portal SDK" in names_seen and "Acme CI" in names_seen
    assert "Globex CI" not in names_seen
    assert {"dev_acme", "admin_acme"}.issubset(creators_seen)

    # Globex Admin CANNOT revoke Acme's employee key; Acme Admin CAN revoke it cleanly
    assert enterprise_app.delete(f"/api/keys/{rotated_id}", headers=globex_admin_hdr).status_code == 403
    rev = enterprise_app.delete(f"/api/keys/{rotated_id}", headers=acme_admin_hdr)
    assert rev.status_code == 200
    assert rev.json()["api_key"]["status"] == "revoked"
    assert rev.json()["api_key"]["revoked_by"] == "admin_acme"

    # 4. Super Admin sees ALL enterprise keys across Acme and Globex
    sa = auth.register("platform_root", "password-1234", role="super_admin")
    sa_hdr = {"Authorization": f"Bearer {auth.issue_token(sa)}"}
    ent_all = enterprise_app.get("/api/keys/enterprise", headers=sa_hdr)
    assert ent_all.status_code == 200
    all_names = {k["name"] for k in ent_all.json()["keys"]}
    assert {"Portal SDK", "Acme CI", "Globex CI"}.issubset(all_names)
