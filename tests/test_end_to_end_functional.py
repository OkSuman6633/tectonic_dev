"""End-to-end functional and unit tests covering:
- Multi-user account lifecycle, GCS persistence + cold-restart recovery, and HMAC token hydration
- Automatic per-user provisioning of built-in starter agent (social_media_content_ideation)
- Conversation history + per-conversation 3D telemetry snapshot CRUD, isolation, and validation
- Apify secret sanitization and social_media_content_ideation Apify client integration
"""

from __future__ import annotations

import importlib
import io
import json
import os
import shutil
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from agent_builder import auth, builtin_agents, cloud_storage, db, directory, entitlements, studio_api, workspace


class _InMemoryBlob:
    def __init__(self, objects: dict[str, bytes], name: str) -> None:
        self._objects = objects
        self.name = name

    def upload_from_filename(self, filename: str) -> None:
        self._objects[self.name] = Path(filename).read_bytes()

    def download_to_filename(self, filename: str) -> None:
        Path(filename).write_bytes(self._objects[self.name])

    def exists(self) -> bool:
        return self.name in self._objects

    def delete(self) -> None:
        self._objects.pop(self.name, None)


class _InMemoryBucket:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    def blob(self, name: str) -> _InMemoryBlob:
        return _InMemoryBlob(self.objects, name)

    def list_blobs(self, prefix: str = ""):
        return [_InMemoryBlob(self.objects, k) for k in sorted(self.objects) if k.startswith(prefix)]


def _build_functional_app() -> FastAPI:
    app = FastAPI()
    studio_api.install(app)

    @app.get("/directory/agents")
    async def directory_agents():
        uid = workspace.current_user() if studio_api.auth_enabled() else None
        if not studio_api.auth_enabled() or uid:
            builtin_agents.ensure_default_agents(uid)
        return {"agents": directory.list_entries()}

    @app.middleware("http")
    async def _sync_after_mutation(request: Request, call_next):
        res = await call_next(request)
        if cloud_storage.is_enabled() and request.method in ("POST", "PUT", "PATCH", "DELETE") and res.status_code < 500:
            cloud_storage.sync_files_now(include_db=True)
        return res

    return app


def test_e2e_user_journey_builtin_agent_conversations_and_cold_restart(tmp_path, monkeypatch):
    """Simulate full Cloud Run lifecycle: signup -> builtin agent + 3D chat -> container wipe -> login recovery."""
    data_dir = tmp_path / "data"
    out_dir = tmp_path / "generated_agents"
    monkeypatch.setenv("TECTONIC_DATA_DIR", str(data_dir))
    monkeypatch.setenv("AGENT_BUILDER_OUTPUT_DIR", str(out_dir))
    monkeypatch.setenv("TECTONIC_GCS_PREFIX", "tectonic-e2e")
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "e2e-stable-secret")
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_EMAIL_OTP_REQUIRED", "off")
    monkeypatch.setenv("GOOGLE_API_KEY", "test-platform-key-should-not-leak")
    monkeypatch.setattr(workspace, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(directory, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(auth, "_secret_cache", None)
    monkeypatch.setattr(auth, "_failures", {})

    bucket = _InMemoryBucket()
    cloud_storage.set_bucket_for_tests(bucket)
    try:
        db.close_connections()
        db.init_db()
        client = TestClient(_build_functional_app())

        # 1. Two users register; Alice is first (admin) and Bob is a standard Starter user.
        reg_alice = client.post("/auth/register", json={"username": "alice_e2e", "password": "Password123!"})
        assert reg_alice.status_code == 200
        alice = reg_alice.json()["user"]
        alice_headers = {"Authorization": f"Bearer {reg_alice.json()['token']}"}

        reg_bob = client.post("/auth/register", json={"username": "bob_e2e", "password": "Password123!"})
        assert reg_bob.status_code == 200
        bob = reg_bob.json()["user"]
        bob_headers = {"Authorization": f"Bearer {reg_bob.json()['token']}"}

        # 2. Both users see social_media_content_ideation by default in /api/system/agents & /directory/agents.
        for uid, hdrs in ((alice["id"], alice_headers), (bob["id"], bob_headers)):
            agents = client.get("/api/system/agents", headers=hdrs).json()["agents"]
            assert [a["name"] for a in agents] == ["social_media_content_ideation"]
            assert agents[0]["appName"] == f"generated_agents.{uid}.social_media_content_ideation.social_media_content_ideation"

            dir_entries = client.get("/directory/agents", headers=hdrs).json()["agents"]
            assert any(e["id"] == "social_media_content_ideation" for e in dir_entries)

            # Platform key is server-side only (hasKey=True, apiKey="" for non-admin Bob).
            env_info = client.get("/api/system/agents/social_media_content_ideation/env", headers=hdrs).json()
            assert env_info["hasKey"] is True
            assert env_info["apiKey"] == ""

        # 3. Alice creates two conversations: one with a populated 3D scene and one empty new conversation.
        snap_populated = {
            "agentOrder": ["agent_builder", "competitor_scout"],
            "agents": {
                "agent_builder": {"id": "agent_builder", "role": "agent_builder", "parentId": None, "state": "idle"},
                "competitor_scout": {"id": "competitor_scout", "role": "competitor_scout", "parentId": "agent_builder", "state": "idle"},
            },
            "moduleOrder": ["guardrails"],
            "modules": {"guardrails": {"id": "guardrails", "label": "Guardrails", "state": "idle"}},
        }
        assert client.put(
            "/api/conversations/conv-3d",
            headers=alice_headers,
            json={
                "title": "Social Media Launch",
                "builderSessionId": "sess-3d",
                "messages": [{"id": "m1", "sender": "user", "content": "Analyze competitors", "timestamp": "09:00"}],
                "telemetry": snap_populated,
                "updatedAt": 100.0,
            },
        ).status_code == 200

        assert client.put(
            "/api/conversations/conv-empty",
            headers=alice_headers,
            json={
                "title": "New Chat",
                "builderSessionId": "sess-empty",
                "messages": [],
                "telemetry": {"agentOrder": [], "agents": {}, "moduleOrder": [], "modules": {}},
                "updatedAt": 200.0,
            },
        ).status_code == 200

        # Bob cannot view, overwrite, or rename Alice's conversation.
        assert client.get("/api/conversations/conv-3d", headers=bob_headers).status_code == 404
        assert client.put("/api/conversations/conv-3d", headers=bob_headers, json={"title": "Hijack"}).status_code == 403
        assert client.patch("/api/conversations/conv-3d", headers=bob_headers, json={"title": "Hijack"}).status_code == 404

        cloud_storage.flush()
        assert "tectonic-e2e/data/tectonic.db" in bucket.objects
        assert f"tectonic-e2e/generated_agents/{alice['id']}/_builtin/seeded.json" in bucket.objects

        # 4. Simulate complete Cloud Run ephemeral container wipe (scale-to-zero after idle timeout).
        client.close()
        db.close_connections()
        shutil.rmtree(data_dir)
        shutil.rmtree(out_dir)
        assert not data_dir.exists()
        assert not out_dir.exists()

        # 5. Simulate fresh container boot restoring from GCS + returning user login.
        assert cloud_storage.restore_state(force=True) is True
        client_after_boot = TestClient(_build_functional_app())

        login_alice = client_after_boot.post("/auth/login", json={"username": "alice_e2e", "password": "Password123!"})
        assert login_alice.status_code == 200
        new_headers = {"Authorization": f"Bearer {login_alice.json()['token']}"}

        # Verify built-in agent, conversation history, and 3D telemetry snapshot survived restart.
        agents_after = client_after_boot.get("/api/system/agents", headers=new_headers).json()["agents"]
        assert [a["name"] for a in agents_after] == ["social_media_content_ideation"]

        convs_after = client_after_boot.get("/api/conversations", headers=new_headers).json()["conversations"]
        assert [c["id"] for c in convs_after] == ["conv-empty", "conv-3d"]

        loaded_3d = client_after_boot.get("/api/conversations/conv-3d", headers=new_headers).json()
        assert loaded_3d["telemetry"]["agentOrder"] == ["agent_builder", "competitor_scout"]
        assert loaded_3d["telemetry"]["moduleOrder"] == ["guardrails"]
    finally:
        db.close_connections()
        cloud_storage.set_bucket_for_tests(None)


def test_conversation_validation_edges_and_builtin_marker_recovery(tmp_path, monkeypatch):
    """Unit checks for conversation API error paths and resilient builtin marker recovery."""
    data_dir = tmp_path / "data"
    out_dir = tmp_path / "generated_agents"
    monkeypatch.setenv("TECTONIC_DATA_DIR", str(data_dir))
    monkeypatch.setenv("AGENT_BUILDER_OUTPUT_DIR", str(out_dir))
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "edge-secret")
    monkeypatch.setattr(workspace, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(directory, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(auth, "_secret_cache", None)
    db.close_connections()
    db.init_db()

    client = TestClient(_build_functional_app())
    u = auth.register("eve_edge", "Password123!")
    headers = {"Authorization": f"Bearer {auth.issue_token(u)}"}

    # Corrupt _builtin/seeded.json + remove agent -> next lookup safely re-provisions cleanly.
    marker = out_dir / u["id"] / "_builtin" / "seeded.json"
    marker.write_text("{corrupt-json", encoding="utf-8")
    shutil.rmtree(out_dir / u["id"] / "social_media_content_ideation")
    agents = client.get("/api/system/agents", headers=headers).json()["agents"]
    assert [a["name"] for a in agents] == ["social_media_content_ideation"]

    # Preserve custom modifications if user already edited social_media_content_ideation without marker.
    marker.unlink(missing_ok=True)
    custom_note = out_dir / u["id"] / "social_media_content_ideation" / "README.md"
    custom_note.write_text("# Custom user note\n", encoding="utf-8")
    builtin_agents.ensure_default_agents(u["id"])
    assert custom_note.read_text(encoding="utf-8") == "# Custom user note\n"

    # Conversation API validation edge cases
    assert client.put(f"/api/conversations/{'x' * 129}", headers=headers, json={}).status_code == 400
    client.put("/api/conversations/c1", headers=headers, json={"title": "Ok", "messages": []})
    assert client.patch("/api/conversations/c1", headers=headers, json={"title": "   "}).status_code == 400
    assert client.patch("/api/conversations/missing", headers=headers, json={"title": "New"}).status_code == 404
    assert client.delete("/api/conversations/missing", headers=headers).status_code == 404


def test_apify_token_sanitization_and_client_status(monkeypatch):
    """Verify server_full strips Secret Manager newlines on APIFY_TOKEN and apify_status reads it."""
    import server_full

    monkeypatch.setenv("APIFY_TOKEN", "  apify_api_demo_token\r\n\t ")
    server_full._clean_env_key("APIFY_TOKEN")
    assert os.environ["APIFY_TOKEN"] == "apify_api_demo_token"

    mod = importlib.import_module(
        "builtin_agents.social_media_content_ideation.social_media_content_ideation.tools.apify_client"
    )

    class _FakeResp:
        def __init__(self, payload: dict) -> None:
            self._buf = json.dumps(payload).encode("utf-8")

        def read(self) -> bytes:
            return self._buf

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    seen_auth: list[str] = []

    def _fake_urlopen(req, timeout=60):
        seen_auth.append(req.headers.get("Authorization", ""))
        return _FakeResp({"data": {"username": "tectonic_apify", "plan": {"id": "STARTER"}}})

    with patch("urllib.request.urlopen", side_effect=_fake_urlopen):
        res = mod.apify_status()
    assert res["status"] == "success"
    assert res["account"] == "tectonic_apify"
    assert res["plan"] == "STARTER"
    assert seen_auth == ["Bearer apify_api_demo_token"]

    # When APIFY_TOKEN is unset, apify_status returns a clear user-facing error instead of crashing.
    for env_name in ("APIFY_TOKEN", "APIFY_API_TOKEN", "APIFY_API_KEY"):
        monkeypatch.delenv(env_name, raising=False)
    err = mod.apify_status()
    assert err["status"] == "error"
    assert "Apify is not configured" in err["message"]
