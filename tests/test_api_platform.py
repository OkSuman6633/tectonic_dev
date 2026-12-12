"""Unit and functional tests for Tectonic Full Developer API (/v1/*), API Key Management, and security controls."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from fastapi import Body, FastAPI, Request
from fastapi.testclient import TestClient

from agent_builder import api_keys, auth, builtin_agents, cloud_storage, db, directory, studio_api, workspace
from tectonic_runtime.connectors import redaction


class _MemBlob:
    def __init__(self, store: dict[str, bytes], name: str) -> None:
        self._store = store
        self.name = name

    def upload_from_filename(self, filename: str) -> None:
        self._store[self.name] = Path(filename).read_bytes()

    def download_to_filename(self, filename: str) -> None:
        Path(filename).write_bytes(self._store[self.name])

    def exists(self) -> bool:
        return self.name in self._store

    def delete(self) -> None:
        self._store.pop(self.name, None)


class _MemBucket:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    def blob(self, name: str) -> _MemBlob:
        return _MemBlob(self.objects, name)

    def list_blobs(self, prefix: str = ""):
        return [_MemBlob(self.objects, k) for k in sorted(self.objects) if k.startswith(prefix)]


def _setup_app(tmp_path: Path, monkeypatch) -> tuple[FastAPI, TestClient, Path, Path]:
    data_dir = tmp_path / "data"
    out_dir = tmp_path / "generated_agents"
    monkeypatch.setenv("TECTONIC_DATA_DIR", str(data_dir))
    monkeypatch.setenv("AGENT_BUILDER_OUTPUT_DIR", str(out_dir))
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "api-platform-test-secret")
    monkeypatch.setattr(workspace, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(directory, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(auth, "_secret_cache", None)
    monkeypatch.setattr(auth, "_failures", {})
    api_keys.reset_rate_limiter_for_tests()
    db.close_connections()
    db.init_db()

    app = FastAPI(title="Tectonic API Test")
    studio_api.install(app)

    @app.get("/directory/agents")
    async def directory_agents():
        uid = workspace.current_user() if studio_api.auth_enabled() else None
        if not studio_api.auth_enabled() or uid:
            builtin_agents.ensure_default_agents(uid)
        return {"agents": directory.list_entries()}

    @app.post("/modules/{module}/{operation}")
    async def legacy_module(module: str, operation: str, payload: dict = Body(default_factory=dict)):
        from agent_builder.api_v1 import v1_invoke_module

        return await v1_invoke_module(module, operation, payload)

    return app, TestClient(app), data_dir, out_dir


def test_password_gated_key_creation_by_username_and_user_id(tmp_path, monkeypatch):
    _, client, _, _ = _setup_app(tmp_path, monkeypatch)
    alice = auth.register("alice_dev", "Password123!", email="alice_dev@example.com")

    # Wrong password rejected
    bad = client.post(
        "/v1/keys",
        json={"username": "alice_dev", "password": "wrong-password", "name": "Bad Key"},
    )
    assert bad.status_code == 401

    # Missing password rejected
    missing = client.post("/v1/keys", json={"username": "alice_dev", "name": "No Pass"})
    assert missing.status_code == 401

    # Create by username + password
    res1 = client.post(
        "/v1/keys",
        json={"username": "alice_dev", "password": "Password123!", "name": "CI Runner"},
    )
    assert res1.status_code == 200
    body1 = res1.json()
    raw1 = body1["key"]
    assert raw1.startswith("tec_live_")
    assert body1["api_key"]["name"] == "CI Runner"
    assert body1["api_key"]["scopes"] == ["*"]
    assert body1["api_key"]["status"] == "active"

    # Create by exact user_id (`u_...`) + password
    res2 = client.post(
        "/v1/keys",
        json={"user_id": alice["id"], "password": "Password123!", "name": "UserId Key", "preset": "readonly"},
    )
    assert res2.status_code == 200
    raw2 = res2.json()["key"]
    assert raw2.startswith("tec_live_") and raw2 != raw1
    assert "agents:read" in res2.json()["api_key"]["scopes"]

    # Listing keys never returns plaintext secrets; DB stores only hash
    listed = client.get("/v1/keys", headers={"Authorization": f"Bearer {raw1}"}).json()
    assert len(listed["keys"]) == 2
    assert raw1 not in json.dumps(listed)
    assert raw2 not in json.dumps(listed)

    # Log/trace secret scrubber masks tec_live_ keys automatically
    assert raw1 not in redaction.scrub(f"Authorization: Bearer {raw1} key={raw2}")


def test_full_tectonic_v1_and_legacy_endpoints_via_multiple_auth_headers(tmp_path, monkeypatch):
    _, client, _, _ = _setup_app(tmp_path, monkeypatch)
    auth.register("builder_api_user", "Password123!")
    key = client.post(
        "/v1/keys",
        json={"username": "builder_api_user", "password": "Password123!", "name": "Full Key"},
    ).json()["key"]

    # Interactive docs reachable
    assert client.get("/v1/docs").status_code == 200
    assert client.get("/v1/openapi.json").status_code == 200

    # 1. OpenAI Bearer header, Anthropic x-api-key, Gemini x-goog-api-key all authenticate cleanly
    for hdrs in (
        {"Authorization": f"Bearer {key}"},
        {"x-api-key": key},
        {"x-goog-api-key": key},
    ):
        me = client.get("/v1/me", headers=hdrs)
        assert me.status_code == 200
        assert me.json()["auth_method"] == "api_key"
        assert me.json()["user"]["username"] == "builder_api_user"
        assert "X-Request-Id" in me.headers
        assert "X-RateLimit-Limit" in me.headers

    # 2. Models & full agent discovery (including default social_media_content_ideation)
    models = client.get("/v1/models", headers={"x-api-key": key}).json()
    model_ids = {m["id"] for m in models["data"]}
    assert "agent_builder" in model_ids
    assert "social_media_content_ideation" in model_ids

    agents_v1 = client.get("/v1/agents", headers={"Authorization": f"Bearer {key}"}).json()
    assert [a["name"] for a in agents_v1["agents"]] == ["social_media_content_ideation"]

    # Legacy Studio routes also authenticate with the API key
    assert client.get("/api/system/agents", headers={"x-api-key": key}).status_code == 200
    assert client.get("/directory/agents", headers={"x-goog-api-key": key}).status_code == 200

    # 3. Direct runtime module invocation on /v1/modules and /modules
    mod_res = client.post(
        "/v1/modules/guardrails/check_input",
        headers={"x-api-key": key},
        json={"text": "Create content ideas for an electric bike brand"},
    )
    assert mod_res.status_code == 200
    assert mod_res.json()["status"] == "success"

    legacy_mod = client.post(
        "/modules/guardrails/check_input",
        headers={"Authorization": f"Bearer {key}"},
        json={"text": "Safe input"},
    )
    assert legacy_mod.status_code == 200
    assert legacy_mod.json()["status"] == "success"

    # 4. Agent code inspection & write via API key + conversation CRUD via /v1/conversations
    files = client.get("/v1/agents/social_media_content_ideation/files", headers={"x-api-key": key})
    assert files.status_code == 200
    assert "README.md" in files.json()["files"]

    save_conv = client.put(
        "/v1/conversations/api-conv-1",
        headers={"Authorization": f"Bearer {key}"},
        json={"title": "API Conversation", "messages": [{"id": "1", "sender": "user", "content": "Hi", "timestamp": "12:00"}]},
    )
    assert save_conv.status_code == 200
    assert len(client.get("/v1/conversations", headers={"x-api-key": key}).json()["conversations"]) == 1

    # 5. OpenAI-compatible /v1/chat/completions (sync JSON + SSE streaming) & /v1/agents/{target}/run
    async def _fake_run(agent, message, session_key="default", attachments=None):
        return {
            "status": "success",
            "target": agent,
            "agent": agent,
            "kind": "project",
            "project": agent,
            "reply": f"[{agent}] handled: {message}",
            "trace": [{"type": "agent", "agent": agent, "detail": "executed"}],
            "images": [],
            "duration_ms": 12,
        }

    monkeypatch.setattr(directory, "run_agent", _fake_run)

    chat_res = client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {key}"},
        json={
            "model": "tectonic/social_media_content_ideation",
            "messages": [{"role": "user", "content": "Generate 5 Instagram Reels ideas"}],
        },
    )
    assert chat_res.status_code == 200
    chat_json = chat_res.json()
    assert chat_json["object"] == "chat.completion"
    assert "[social_media_content_ideation] handled: Generate 5 Instagram Reels ideas" == chat_json["choices"][0]["message"]["content"]
    assert chat_json["tectonic"]["trace"][0]["agent"] == "social_media_content_ideation"

    sse_res = client.post(
        "/v1/chat/completions",
        headers={"x-api-key": key},
        json={
            "model": "social_media_content_ideation",
            "stream": True,
            "messages": [{"role": "user", "content": "Stream test"}],
        },
    )
    assert sse_res.status_code == 200
    assert "chat.completion.chunk" in sse_res.text
    assert "data: [DONE]" in sse_res.text

    native_run = client.post(
        "/v1/agents/social_media_content_ideation/run",
        headers={"Authorization": f"Bearer {key}"},
        json={"message": "Native run"},
    )
    assert native_run.status_code == 200
    assert native_run.json()["reply"] == "[social_media_content_ideation] handled: Native run"

    # Usage log reflects API calls made with this key
    usage = client.get("/v1/usage", headers={"x-api-key": key}).json()
    assert usage["total_requests"] >= 5


def test_scopes_agent_allowlist_rate_limit_rotation_revocation_and_gcs_recovery(tmp_path, monkeypatch):
    _, client, data_dir, _ = _setup_app(tmp_path, monkeypatch)
    bucket = _MemBucket()
    cloud_storage.set_bucket_for_tests(bucket)
    try:
        alice = auth.register("alice_gov", "Password123!")
        bob = auth.register("bob_gov", "Password123!")

        # Mint restricted key: only agents:read & agents:run, allowed ONLY on social_media_content_ideation, 3 RPM
        created = client.post(
            "/v1/keys",
            json={
                "username": "alice_gov",
                "password": "Password123!",
                "name": "Restricted Key",
                "scopes": ["agents:read", "agents:run", "keys:manage"],
                "allowed_agents": ["social_media_content_ideation"],
                "rate_limit_rpm": 3,
            },
        ).json()
        key_id = created["api_key"]["id"]
        restricted_key = created["key"]
        hdrs = {"Authorization": f"Bearer {restricted_key}"}

        # 1. Blocked from modules:invoke because scope lacks modules:invoke
        denied_scope = client.post(
            "/v1/modules/guardrails/check_input", headers=hdrs, json={"text": "hi"}
        )
        assert denied_scope.status_code == 403
        assert denied_scope.json()["error"]["code"] == "insufficient_scope"

        # 2. Blocked from running agent_builder because allowed_agents restricts to social_media_content_ideation
        denied_agent = client.post(
            "/v1/chat/completions",
            headers=hdrs,
            json={"model": "agent_builder", "messages": [{"role": "user", "content": "hi"}]},
        )
        assert denied_agent.status_code == 403

        # 3. Sliding-window rate limit enforces 3 RPM -> 4th authorized call returns 429
        assert client.get("/v1/agents", headers=hdrs).status_code == 200
        assert client.get("/v1/agents", headers=hdrs).status_code == 200
        r_429 = client.get("/v1/agents", headers=hdrs)
        assert r_429.status_code == 429
        assert "Retry-After" in r_429.headers
        api_keys.reset_rate_limiter_for_tests()

        # 4. Cross-user protection: Bob cannot rotate or revoke Alice's key
        bob_key = client.post(
            "/v1/keys",
            json={"username": "bob_gov", "password": "Password123!", "name": "Bob Key"},
        ).json()["key"]
        assert client.delete(f"/v1/keys/{key_id}", headers={"x-api-key": bob_key}).status_code == 404
        assert (
            client.post(
                f"/v1/keys/{key_id}/rotate",
                json={"username": "bob_gov", "password": "Password123!"},
            ).status_code
            == 404
        )

        # 5. Alice rotates key with password -> old key rejected immediately, new key works
        rotated = client.post(
            f"/v1/keys/{key_id}/rotate",
            json={"username": "alice_gov", "password": "Password123!", "grace_seconds": 0},
        )
        assert rotated.status_code == 200
        new_key = rotated.json()["key"]
        new_key_id = rotated.json()["api_key"]["id"]
        assert client.get("/v1/agents", headers={"Authorization": f"Bearer {restricted_key}"}).status_code == 401
        assert client.get("/v1/agents", headers={"Authorization": f"Bearer {new_key}"}).status_code == 200

        # 6. Cloud Storage persistence preserves active API keys across cold container wipe
        cloud_storage.flush()
        client.close()
        db.close_connections()
        shutil.rmtree(data_dir)
        assert not data_dir.exists()

        assert cloud_storage.restore_state(force=True) is True
        _, client_after, _, _ = _setup_app(tmp_path, monkeypatch)
        # Re-open restored DB without re-wiping (setup_app already pointed at data_dir; re-check key survives!)
        assert client_after.get("/v1/agents", headers={"x-api-key": new_key}).status_code == 200

        # 7. Revoking key immediately blocks further calls
        assert client_after.delete(f"/v1/keys/{new_key_id}", headers={"x-api-key": new_key}).status_code == 200
        assert client_after.get("/v1/agents", headers={"x-api-key": new_key}).status_code == 401
    finally:
        db.close_connections()
        cloud_storage.set_bucket_for_tests(None)


def test_v1_health_discovery_workflows_runs_and_module_context_headers(tmp_path, monkeypatch):
    _, client, _, _ = _setup_app(tmp_path, monkeypatch)
    admin_user = auth.register("sdk_admin_user", "Password123!")
    auth.register("sdk_other_user", "Password123!")
    key = client.post(
        "/v1/keys",
        json={"username": "sdk_admin_user", "password": "Password123!", "name": "SDK Dev Key"},
    ).json()["key"]
    bob_key = client.post(
        "/v1/keys",
        json={"username": "sdk_other_user", "password": "Password123!", "name": "Bob Key"},
    ).json()["key"]
    hdrs = {"Authorization": f"Bearer {key}"}

    # 1. Public /v1/health
    health = client.get("/v1/health")
    assert health.status_code == 200
    assert health.json()["status"] == "healthy"
    assert health.json()["api_version"] == "v1"

    # 2. Agent discovery & single-agent inspection
    disc = client.post("/v1/agents/discover", headers=hdrs, json={"query": "social media content ideation reels"})
    assert disc.status_code == 200
    assert disc.json()["route"] == "existing"
    assert any(m["id"] == "social_media_content_ideation" for m in disc.json()["matches"])

    insp = client.get("/v1/agents/inspect/social_media_content_ideation", headers=hdrs)
    assert insp.status_code == 200
    assert insp.json()["agent"]["id"] == "social_media_content_ideation"
    assert len(insp.json()["sub_agents"]) >= 1

    # 3. Workflows listing, topology inspection & execution
    wfs = client.get("/v1/workflows", headers=hdrs)
    assert wfs.status_code == 200
    assert any(w["id"] == "social_media_content_ideation" for w in wfs.json()["workflows"])

    wf = client.get("/v1/workflows/social_media_content_ideation", headers=hdrs)
    assert wf.status_code == 200
    assert wf.json()["workflow"]["agent_count"] >= 2

    async def _fake_run(agent, message, session_key="default", attachments=None):
        return {
            "status": "success",
            "target": agent,
            "agent": agent,
            "kind": "project",
            "project": "social_media_content_ideation",
            "reply": f"[{agent}] {message}",
            "trace": [{"type": "agent", "agent": agent, "detail": "ok"}],
            "images": [],
            "duration_ms": 9,
        }

    monkeypatch.setattr(directory, "run_agent", _fake_run)

    # /v1/agents/run honors body target/agent_id + task and returns run_id
    body_run = client.post(
        "/v1/agents/run",
        headers=hdrs,
        json={"agent_id": "social_media_content_ideation", "task": "Run via body"},
    )
    assert body_run.status_code == 200
    bjson = body_run.json()
    assert bjson["target"] == "social_media_content_ideation"
    assert bjson["reply"] == "[social_media_content_ideation] Run via body"
    assert bjson["run_id"].startswith("run_")

    # /v1/workflows/{project}/run supports step selection
    wf_run = client.post(
        "/v1/workflows/social_media_content_ideation/run",
        headers=hdrs,
        json={"task": "Analyze hooks", "step": "competitor_scout"},
    )
    assert wf_run.status_code == 200
    assert wf_run.json()["target"] == "social_media_content_ideation/competitor_scout"

    # 4. Tracked runs (/v1/runs) + cross-user isolation + cancellation
    async_run = client.post(
        "/v1/runs",
        headers=hdrs,
        json={"target": "social_media_content_ideation", "task": "Background run"},
    )
    assert async_run.status_code == 200
    run_id = async_run.json()["run_id"]
    fetched = client.get(f"/v1/runs/{run_id}", headers=hdrs)
    assert fetched.status_code == 200
    assert fetched.json()["status"] in ("queued", "running", "completed")

    # Bob cannot inspect Alice's run
    assert client.get(f"/v1/runs/{run_id}", headers={"Authorization": f"Bearer {bob_key}"}).status_code == 404

    runs_list = client.get("/v1/runs", headers=hdrs)
    assert runs_list.status_code == 200
    assert any(r["run_id"] == run_id for r in runs_list.json()["runs"])

    # Stop run endpoint works cleanly
    stop_res = client.post(f"/v1/runs/{run_id}/stop", headers=hdrs)
    assert stop_res.status_code == 200
    assert stop_res.json()["status"] == "stopped"

    # 5. Plan gating + X-Tectonic-* headers propagate caller context to memory modules
    mem_hdrs = {
        **hdrs,
        "X-Tectonic-Agent-Id": "social_media_content_ideation",
        "X-Tectonic-Session-Id": "sdk-mem-sess-1",
    }
    # Starter plan unlocks short_term_memory, locks long_term_memory
    stm_add = client.post(
        "/v1/modules/short_term_memory/append",
        headers=mem_hdrs,
        json={"content": "Working note", "role": "user"},
    )
    assert stm_add.status_code == 200
    assert stm_add.json()["data"]["session_id"] == "sdk-mem-sess-1"

    locked_ltm = client.post(
        "/v1/modules/long_term_memory/remember",
        headers=mem_hdrs,
        json={"content": "Brand voice", "memory_type": "semantic"},
    )
    assert locked_ltm.status_code == 403
    assert locked_ltm.json()["detail"]["code"] == "MODULE_LOCKED"

    # Upgrade admin account to Pro to unlock long_term_memory
    assert client.put("/v1/plan", headers=hdrs, json={"plan_id": "pro"}).status_code == 200
    rem = client.post(
        "/v1/modules/long_term_memory/remember",
        headers=mem_hdrs,
        json={"content": "Brand voice is concise and optimistic", "memory_type": "semantic"},
    )
    assert rem.status_code == 200
    assert rem.json()["data"]["scope"] == "social_media_content_ideation"

    rec = client.post(
        "/v1/modules/long_term_memory/recall",
        headers=mem_hdrs,
        json={"query": "brand voice", "scope": "social_media_content_ideation"},
    )
    assert rec.status_code == 200
    assert len(rec.json()["data"]["items"]) >= 1

    # Restricted key rejects mismatched X-Tectonic-Agent-Id
    restricted = client.post(
        "/v1/keys",
        json={
            "username": admin_user["username"],
            "password": "Password123!",
            "name": "Scoped Mem Key",
            "allowed_agents": ["social_media_content_ideation"],
        },
    ).json()["key"]
    denied_ctx = client.post(
        "/v1/modules/long_term_memory/stats",
        headers={"Authorization": f"Bearer {restricted}", "X-Tectonic-Agent-Id": "agent_builder"},
        json={},
    )
    assert denied_ctx.status_code == 403
    db.close_connections()
