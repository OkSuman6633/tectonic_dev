"""End-to-end integration tests running tectonic-sdk against the real Tectonic FastAPI app."""

from __future__ import annotations

import sys
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

# Locate workspace root solely in test harness to mount the real FastAPI app via ASGITransport.
_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from agent_builder import api_keys, auth, builtin_agents, db, directory, studio_api, workspace
from tectonic import AsyncTectonic, AuthenticationError, PermissionError, PlanLockedError, Tectonic


@pytest.fixture()
def tectonic_app(tmp_path: Path, monkeypatch):
    data_dir = tmp_path / "data"
    out_dir = tmp_path / "generated_agents"
    monkeypatch.setenv("TECTONIC_OFFLINE", "1")
    monkeypatch.setenv("TECTONIC_DATA_DIR", str(data_dir))
    monkeypatch.setenv("AGENT_BUILDER_OUTPUT_DIR", str(out_dir))
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "sdk-integration-secret")
    monkeypatch.setenv("TECTONIC_LTM_PATH", str(tmp_path / "ltm.json"))
    monkeypatch.setenv("TECTONIC_VECTOR_PATH", ":memory:")
    monkeypatch.setenv("TECTONIC_VECTOR_NS_PATH", str(tmp_path / "vec_ns.json"))
    monkeypatch.setenv("TECTONIC_RAG_DOCS_PATH", str(tmp_path / "rag.json"))
    monkeypatch.setenv("TECTONIC_FINOPS_PATH", str(tmp_path / "finops.json"))
    monkeypatch.setenv("TECTONIC_PROMPTOPS_PATH", str(tmp_path / "promptops.json"))
    monkeypatch.setenv("TECTONIC_AUDIT_PATH", str(tmp_path / "audit.jsonl"))
    monkeypatch.setattr(workspace, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(directory, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(auth, "_secret_cache", None)
    monkeypatch.setattr(auth, "_failures", {})
    api_keys.reset_rate_limiter_for_tests()
    db.close_connections()
    db.init_db()

    app = FastAPI(title="Tectonic SDK Integration")
    studio_api.install(app)

    async def _fake_run(agent, message, session_key="default", attachments=None):
        return {
            "status": "success",
            "target": agent,
            "agent": agent,
            "kind": "project",
            "project": "social_media_content_ideation",
            "reply": f"[{agent}] handled: {message}",
            "trace": [
                {"type": "agent", "agent": agent, "detail": "orchestrated"},
                {"type": "tool", "agent": agent, "name": "core_knowledge_search", "status": "success"},
            ],
            "images": [],
            "duration_ms": 14,
        }

    monkeypatch.setattr(directory, "run_agent", _fake_run)
    auth.register("sdk_admin_user", "Password123!")
    yield app
    db.close_connections()


@pytest.mark.asyncio
async def test_sdk_end_to_end_against_backend(tectonic_app):
    transport = httpx.ASGITransport(app=tectonic_app)
    async with httpx.AsyncClient(base_url="http://testserver", transport=transport) as http:
        # 1. Mint API key via SDK helper
        minted = await AsyncTectonic.create_api_key(
            username="sdk_admin_user",
            password="Password123!",
            name="E2E Integration Key",
            base_url="http://testserver",
            http_client=http,
        )
        assert minted.key.startswith("tec_live_")

        async with AsyncTectonic(
            api_key=minted.key,
            base_url="http://testserver",
            http_client=http,
        ) as client:
            # 2. Health & identity
            health = await client.health()
            assert health.status == "healthy"
            me = await client.account.me()
            assert me["user"]["username"] == "sdk_admin_user"

            # 3. Agents: list, inspect, discover, run, stream, files
            catalog = await client.agents.list()
            assert any(a.name == "social_media_content_ideation" for a in catalog.agents)

            insp = await client.agents.get("social_media_content_ideation")
            assert insp.agent.id == "social_media_content_ideation"

            disc = await client.agents.discover("social media reels ideas")
            assert disc.route == "existing"

            run_res = await client.agents.run(
                agent_id="social_media_content_ideation",
                task="Research AI hooks",
                session_id="e2e-sess-1",
            )
            assert run_res.reply == "[social_media_content_ideation] handled: Research AI hooks"
            assert run_res.run_id and run_res.run_id.startswith("run_")

            stream_events = [
                ev
                async for ev in client.agents.stream(
                    "social_media_content_ideation",
                    "Stream AI hooks",
                )
            ]
            assert any(e.event == "trace" for e in stream_events)
            assert any(e.event == "final" for e in stream_events)

            files = await client.agents.get_files("social_media_content_ideation")
            assert "README.md" in files

            # 4. Multi-agent workflows
            workflows = await client.workflows.list()
            assert len(workflows) >= 1
            wf = await client.workflows.get("social_media_content_ideation")
            assert wf.agent_count >= 2
            wf_res = await client.workflows.run_step(
                "social_media_content_ideation",
                step="competitor_scout",
                task="Audit competitor angles",
            )
            assert wf_res.target == "social_media_content_ideation/competitor_scout"

            # 5. Async background runs + wait() + list()
            bg = await client.runs.create(
                target="social_media_content_ideation",
                task="Background research task",
            )
            done = await client.runs.wait(bg.id, poll_interval=0.05, timeout=5.0)
            assert done.status == "completed"
            assert done.reply == "[social_media_content_ideation] handled: Background research task"
            assert any(r.id == bg.id for r in await client.runs.list())

            # 6. Tools, Memory, Knowledge, Guardrails, Auditability
            tools = await client.tools.list()
            assert any(t["tool"] == "calculate" for t in tools)
            calc = await client.tools.call("calculate", {"expression": "6*7"})
            assert calc["output"]["value"] == 42

            await client.memory.short_term.append("User likes concise outputs", role="user", session_id="s-mem")
            ctx = await client.memory.short_term.get_context(session_id="s-mem")
            assert len(ctx["messages"]) == 1

            # Starter locks long_term_memory -> PlanLockedError; upgrading to Pro unlocks it
            with pytest.raises(PlanLockedError):
                await client.memory.long_term.remember("Locked on starter")

            await client.account.choose_plan("pro")
            await client.memory.long_term.remember(
                "Prefers technical tone",
                memory_type="semantic",
                scope="social_media_content_ideation",
                agent_id="social_media_content_ideation",
            )
            recalled = await client.memory.long_term.recall(
                "technical tone",
                scope="social_media_content_ideation",
                agent_id="social_media_content_ideation",
            )
            assert len(recalled["items"]) >= 1

            guard = await client.guardrails.check_input("Email me at dev@example.com")
            assert "[EMAIL]" in guard["text"] or "REDACTED" in guard["text"] or guard["allowed"]

            # 7. Conversations & API key usage + revocation
            await client.conversations.save("conv-sdk-1", {"title": "SDK Conv", "messages": []})
            convs = await client.conversations.list()
            assert any(c.id == "conv-sdk-1" for c in convs)

            usage = await client.keys.usage()
            assert usage.total_requests >= 5

            # Restricted key scope failure
            ro = await client.keys.create(
                username="sdk_admin_user",
                password="Password123!",
                name="Readonly Key",
                preset="readonly",
            )
            async with AsyncTectonic(api_key=ro.key, base_url="http://testserver", http_client=http) as ro_client:
                with pytest.raises(PermissionError):
                    await ro_client.agents.run("social_media_content_ideation", "Should be denied")

            # Revoke key blocks further calls
            await client.keys.revoke(minted.api_key.id)
            with pytest.raises(AuthenticationError):
                await client.agents.list()
