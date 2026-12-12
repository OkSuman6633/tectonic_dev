"""Unit and integration tests for admin-controlled model registry, RBAC, and dynamic routing."""

from __future__ import annotations

import asyncio
import json
import types as py_types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from google.adk.agents import LlmAgent
from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse
from google.genai import types


class _FakeLlm(BaseLlm):
    seen: list = []

    async def generate_content_async(self, llm_request, stream=False):
        self.seen.append(llm_request.model)
        yield LlmResponse(content=types.Content(role="model", parts=[types.Part(text=f"ok:{self.model}")]))


@pytest.fixture
def isolated_env(tmp_path, monkeypatch):
    from agent_builder import auth, db, model_router

    monkeypatch.setenv("TECTONIC_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "test-routing-secret-xyz")
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_DYNAMIC_ROUTING", "on")
    monkeypatch.delenv("TECTONIC_ALLOWED_MODELS", raising=False)
    monkeypatch.delenv("TECTONIC_DEFAULT_MODEL", raising=False)
    monkeypatch.setattr(auth, "_secret_cache", None)

    db.close_connections()
    db.init_db()
    with model_router._delegate_cache_lock:
        model_router._delegate_cache.clear()
    with model_router._logs_lock:
        model_router._routing_logs.clear()

    yield tmp_path

    db.close_connections()


def test_registry_env_and_validation(isolated_env, monkeypatch):
    from agent_builder import model_registry

    monkeypatch.setenv(
        "TECTONIC_ALLOWED_MODELS",
        json.dumps([
            {"model_id": "gemini-3.5-flash-lite", "provider": "google", "description": "Fast & cheap"},
            {"model_id": "gemini-4-carbon", "provider": "google", "description": "Complex reasoning & coding"},
        ]),
    )
    monkeypatch.setenv("TECTONIC_DEFAULT_MODEL", "gemini-3.5-flash-lite")

    reg = model_registry.get_registry("org_alpha")
    assert reg["default_model"] == "gemini-3.5-flash-lite"
    assert len(reg["allowed_models"]) == 2

    # Valid choice passes
    chosen, fb, _ = model_registry.validate_or_fallback(
        "gemini-4-carbon", allowed_models=reg["allowed_models"], default_model=reg["default_model"]
    )
    assert chosen["model_id"] == "gemini-4-carbon" and fb is False

    # Unauthorized model falls back cleanly to default_model
    chosen, fb, reason = model_registry.validate_or_fallback(
        "gpt-5-unauthorized", allowed_models=reg["allowed_models"], default_model=reg["default_model"]
    )
    assert chosen["model_id"] == "gemini-3.5-flash-lite" and fb is True and "not in allowed_models" in reason


def test_admin_rbac_enforced_across_org_registry_endpoints(isolated_env):
    from agent_builder import auth, db, studio_api

    app = FastAPI()
    studio_api.install(app)
    client = TestClient(app)

    admin_user = auth.register("org_admin", "pass-word-123", org_id="org_acme", role="admin")
    member_user = auth.register("regular_alice", "pass-word-123", org_id="org_acme", role="user")
    other_org_user = auth.register("bob_other", "pass-word-123", org_id="org_other", role="user")

    # Verify DB fields persisted accurately
    assert db.UserRepository.get_by_id(admin_user["id"])["role"] == "admin"
    assert db.UserRepository.get_by_id(member_user["id"])["role"] == "user"

    as_admin = {"Authorization": f"Bearer {auth.issue_token(admin_user)}"}
    as_member = {"Authorization": f"Bearer {auth.issue_token(member_user)}"}
    as_other = {"Authorization": f"Bearer {auth.issue_token(other_org_user)}"}

    # Regular user cannot mutate allowed_models -> 403
    payload = {
        "default_model": "gemini-3.5-flash-lite",
        "allowed_models": [
            {"model_id": "gemini-3.5-flash-lite", "provider": "google", "description": "Fast triage"},
            {"model_id": "gemini-4-carbon", "provider": "google", "description": "Deep coding"},
        ],
    }
    r_forbidden = client.put("/studio/models/registry", json=payload, headers=as_member)
    assert r_forbidden.status_code == 403
    assert client.post("/v1/admin/models/registry", json={"model_id": "gemini-4-neon"}, headers=as_member).status_code == 403

    # Admin updates allowed_models cleanly -> 200
    r_ok = client.put("/studio/models/registry", json=payload, headers=as_admin)
    assert r_ok.status_code == 200
    assert [m["model_id"] for m in r_ok.json()["allowed_models"]] == ["gemini-3.5-flash-lite", "gemini-4-carbon"]
    assert r_ok.json()["can_edit"] is True

    # Member in the same org can read updated list, with can_edit=False
    r_read = client.get("/studio/models/registry", headers=as_member)
    assert r_read.status_code == 200
    assert len(r_read.json()["allowed_models"]) == 2
    assert r_read.json()["can_edit"] is False

    # Cross-org non-admin isolation -> 403
    assert client.get("/studio/models/registry?org_id=org_acme", headers=as_other).status_code == 403


async def test_single_model_skips_router_and_invalid_router_falls_back(isolated_env):
    from agent_builder import model_router

    called = 0

    async def failing_router(prompt, models, default_model, agent_name):
        nonlocal called
        called += 1
        return json.dumps({"model_id": "nonexistent-model", "reason": "bad choice"})

    # 1. Single allowed model -> router call skipped completely
    single = [{"model_id": "gemini-3.6-flash", "provider": "google", "description": "Only option"}]
    dec1 = await model_router.select_model_for_task(
        "Build a CRM agent", allowed_models=single, default_model="gemini-3.6-flash", router_fn=failing_router
    )
    assert called == 0 and dec1.used_router_llm is False and dec1.model_id == "gemini-3.6-flash"

    # 2. Multiple allowed models, invalid router reply -> falls back strictly to default_model
    multi = [
        {"model_id": "gemini-3.5-flash-lite", "provider": "google", "description": "Cheap fast model"},
        {"model_id": "gemini-4-carbon", "provider": "google", "description": "Heavy reasoning"},
    ]
    dec2 = await model_router.select_model_for_task(
        "Design architecture", allowed_models=multi, default_model="gemini-3.5-flash-lite", router_fn=failing_router
    )
    assert called == 1 and dec2.fallback is True and dec2.model_id == "gemini-3.5-flash-lite"

    # 3. Valid router reply -> selects requested allowed model + logs reason
    async def smart_router(prompt, models, default_model, agent_name):
        return json.dumps({"model_id": "gemini-4-carbon", "reason": "Architecture task benefits from flagship reasoning"})

    dec3 = await model_router.select_model_for_task(
        "Design distributed multi-agent architecture",
        allowed_models=multi,
        default_model="gemini-3.5-flash-lite",
        agent_name="agent_builder",
        router_fn=smart_router,
    )
    assert dec3.used_router_llm is True and dec3.fallback is False and dec3.model_id == "gemini-4-carbon"
    assert "flagship reasoning" in dec3.reason


async def test_workflow_model_plugin_wires_routed_model_per_invocation(isolated_env, monkeypatch):
    from agent_builder import model_registry, workflow_model
    from agent_builder.shared_libraries import constants

    model_registry.update_registry(
        allowed_models=[
            {"model_id": "gemini-3.5-flash-lite", "provider": "google", "description": "Simple Q&A"},
            {"model_id": "gemini-4-carbon", "provider": "google", "description": "Complex code generation"},
        ],
        default_model="gemini-3.5-flash-lite",
        org_id="default",
        admin=True,
    )

    built_fakes: dict[str, _FakeLlm] = {}
    monkeypatch.setattr(
        constants,
        "build_model",
        lambda name=None, api_key=None: built_fakes.setdefault(name, _FakeLlm(model=name, seen=[])),
    )

    async def router(prompt, models, default_model, agent_name):
        chosen = "gemini-4-carbon" if "code" in prompt.lower() else "gemini-3.5-flash-lite"
        return json.dumps({"model_id": chosen, "reason": f"Picked {chosen} for task"})

    plugin = workflow_model.WorkflowModelPlugin(router_fn=router)
    generated_agent = LlmAgent(name="worker", model="gemini-3.6-flash", instruction="help")
    inv = py_types.SimpleNamespace(
        invocation_id="inv_1",
        app_name="generated_agents.demo.demo",
        agent=generated_agent,
        user_content=types.Content(role="user", parts=[types.Part(text="Write complex Python code")]),
        session=py_types.SimpleNamespace(id="sess_1", state={}),
    )

    await plugin.before_run_callback(invocation_context=inv)
    assert generated_agent.model is constants.MODEL
    assert constants.MODEL.current()[1] == "gemini-4-carbon"
    assert inv.session.state["_routed_model"]["model_id"] == "gemini-4-carbon"

    # Execution routes cleanly to selected delegate, then resets after run
    req = LlmRequest(model="studio", contents=[types.Content(role="user", parts=[types.Part(text="hi")])], config=types.GenerateContentConfig())
    replies = [r async for r in constants.MODEL.generate_content_async(req)]
    assert replies[0].content.parts[0].text == "ok:gemini-4-carbon"

    await plugin.after_run_callback(invocation_context=inv)
    assert constants.MODEL.current()[1] == constants.MODEL.model


def test_three_model_modes_tectonic_default_tectonic_chosen_user_chosen(isolated_env, monkeypatch):
    from agent_builder import auth, entitlements, model_registry, model_settings, studio_api

    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-platform-shared-test-key")
    app = FastAPI()
    studio_api.install(app)
    client = TestClient(app)

    user = auth.register("admin_mode_tester", "pass-word-123", org_id="org_modes", role="admin")
    entitlements.set_plan_id(user["id"], "pro")
    headers = {"Authorization": f"Bearer {auth.issue_token(user)}"}

    model_registry.update_registry(
        allowed_models=[
            {"model_id": "gemini-3.5-flash-lite", "provider": "google", "description": "Fast triage"},
            {"model_id": "gemini-4-carbon", "provider": "google", "description": "Deep reasoning"},
        ],
        default_model="gemini-3.5-flash-lite",
        org_id="org_modes",
        admin=True,
    )

    # 1. Default mode starts as 'default' (Tectonic default) with allowed_models exposed
    s0 = client.get("/studio/settings", headers=headers)
    assert s0.status_code == 200 and s0.json()["mode"] == "default"
    assert s0.json()["registry_default_model"] == "gemini-3.5-flash-lite"
    assert len(s0.json()["allowed_models"]) == 2

    # 2. Switch to 'tectonic_chosen' (works cleanly even before any user-chosen model is saved)
    s1 = client.post("/studio/settings/mode", json={"mode": "tectonic_chosen"}, headers=headers)
    assert s1.status_code == 200 and s1.json()["mode"] == "tectonic_chosen"
    assert client.get("/studio/settings", headers=headers).json()["mode"] == "tectonic_chosen"

    # 3. Switch back to 'default' (Tectonic default)
    s2 = client.post("/studio/settings/mode", json={"mode": "default"}, headers=headers)
    assert s2.status_code == 200 and s2.json()["mode"] == "default"

    # 4. Save user-chosen model ('custom') and verify toggling among all 3 modes preserves the saved custom slot
    async def fake_check(*_a, **_kw):
        return None

    monkeypatch.setattr(model_settings, "_check_claude", fake_check)
    s3 = client.put("/studio/settings/custom", json={"model": "claude-sonnet-5-5"}, headers=headers)
    assert s3.status_code == 200 and s3.json()["mode"] == "custom"

    s4 = client.post("/studio/settings/mode", json={"mode": "tectonic_chosen"}, headers=headers)
    assert s4.status_code == 200 and s4.json()["mode"] == "tectonic_chosen"
    assert s4.json()["custom"]["model"] == "claude-sonnet-5-5"

    s5 = client.post("/studio/settings/mode", json={"mode": "custom"}, headers=headers)
    assert s5.status_code == 200 and s5.json()["mode"] == "custom"


def test_task_complexity_routes_easy_to_small_and_heavy_to_high_end(isolated_env):
    from agent_builder import model_router

    allowed = [
        {"model_id": "gemini-4-carbon", "provider": "google", "description": "Flagship coding and reasoning"},
        {"model_id": "gemini-4-hydrogen", "provider": "google", "description": "Balanced everyday execution"},
        {"model_id": "gemini-3.5-flash-lite", "provider": "google", "description": "Lowest cost & fastest triage"},
    ]

    assert model_router.classify_task_complexity("Hi, what can you do?", agent_name="assistant")[0] == "easy"
    assert model_router.classify_task_complexity("classify user query", agent_name="intent_detection")[0] == "easy"
    assert model_router.classify_task_complexity(
        "Implement a multi-agent SQLite repository with AST verification and refactor the API",
        agent_name="code_generator",
    )[0] == "heavy"

    assert model_router.pick_model_for_complexity(allowed, "easy")["model_id"] == "gemini-3.5-flash-lite"
    assert model_router.pick_model_for_complexity(allowed, "medium")["model_id"] == "gemini-4-hydrogen"
    assert model_router.pick_model_for_complexity(allowed, "heavy")["model_id"] == "gemini-4-carbon"

    # Prompt sent to the router LLM includes explicit tier tags & policy for small vs high-end models
    prompt = model_router._build_router_prompt("hi", allowed, "gemini-4-hydrogen", "agent_builder", complexity="easy")
    assert '"tier": "small"' in prompt and '"tier": "high_end"' in prompt and "gemini-3.5-flash-lite" in prompt


async def test_subagent_tier_routing_uses_small_for_easy_and_high_end_for_heavy(isolated_env, monkeypatch):
    from agent_builder import auth, model_registry, model_settings, workflow_model
    from agent_builder.shared_libraries import constants
    from agent_builder.workspace import as_user

    monkeypatch.setattr(auth, "_secret_cache", None)
    user = auth.register("admin_subagent", "pass-word-123", org_id="org_sub", role="admin")
    with as_user(user["id"]):
        await model_settings.set_mode("tectonic_chosen")

    model_registry.update_registry(
        allowed_models=[
            {"model_id": "gemini-3.5-flash-lite", "provider": "google", "description": "Fastest low-cost model"},
            {"model_id": "gemini-4-carbon", "provider": "google", "description": "Most capable reasoning model"},
        ],
        default_model="gemini-3.5-flash-lite",
        org_id="org_sub",
        admin=True,
    )

    built_fakes: dict[str, _FakeLlm] = {}
    monkeypatch.setattr(
        constants,
        "build_model",
        lambda name=None, api_key=None: built_fakes.setdefault(name, _FakeLlm(model=name, seen=[])),
    )

    root = LlmAgent(name="agent_builder", model=constants.MODEL, instruction="orchestrate")
    easy_sub = LlmAgent(name="intent_detection", model=constants.MODEL, instruction="classify intent")
    heavy_sub = LlmAgent(name="code_generator", model=constants.MODEL, instruction="write python code")

    plugin = workflow_model.WorkflowModelPlugin()
    inv = py_types.SimpleNamespace(
        invocation_id="inv_sub_1",
        app_name="agent_builder",
        agent=root,
        user_content=types.Content(role="user", parts=[types.Part(text="Build an analytics agent")]),
        session=py_types.SimpleNamespace(id="sess_sub", state={}),
    )
    cb_ctx = py_types.SimpleNamespace(
        invocation_id="inv_sub_1",
        _invocation_context=inv,
        user_content=inv.user_content,
    )

    with as_user(user["id"]):
        await plugin.before_run_callback(invocation_context=inv)

        # Easy specialist routes to the very small model
        await plugin.before_agent_callback(agent=easy_sub, callback_context=cb_ctx)
        assert constants.MODEL.current()[1] == "gemini-3.5-flash-lite"
        await plugin.after_agent_callback(agent=easy_sub, callback_context=cb_ctx)

        # Heavyweight specialist routes to the higher-end flagship model
        await plugin.before_agent_callback(agent=heavy_sub, callback_context=cb_ctx)
        assert constants.MODEL.current()[1] == "gemini-4-carbon"
        await plugin.after_agent_callback(agent=heavy_sub, callback_context=cb_ctx)

        await plugin.after_run_callback(invocation_context=inv)
