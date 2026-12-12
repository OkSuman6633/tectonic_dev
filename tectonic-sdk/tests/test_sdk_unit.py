"""Isolated unit tests for tectonic-sdk (no backend imports, MockTransport only)."""

from __future__ import annotations

import json
import httpx
import pytest

from tectonic import (
    AsyncTectonic,
    AuthenticationError,
    ConfigurationError,
    ModuleInvocationError,
    NotFoundError,
    PermissionError,
    PlanLockedError,
    RateLimitError,
    ServerError,
    Tectonic,
    ValidationError,
    __version__,
)
from tectonic.exceptions import mask_api_key, scrub_secrets


def test_version_and_secret_redaction():
    assert __version__ == "0.1.0"
    secret = "tec_live_supersecret1234567890"
    assert secret not in scrub_secrets(f"Authorization: Bearer {secret} x-api-key={secret}")
    assert mask_api_key(secret).startswith("tec_live_supe")
    assert secret not in mask_api_key(secret)


def test_configuration_validation_and_tls_enforcement(monkeypatch):
    monkeypatch.delenv("TECTONIC_API_KEY", raising=False)
    with pytest.raises(ConfigurationError):
        Tectonic()

    with pytest.raises(ConfigurationError):
        Tectonic(api_key="tec_live_abc12345", base_url="http://api.tectonic.example.com")

    # Localhost HTTP and explicit HTTPS both succeed
    local = Tectonic(api_key="tec_live_secret_token_12345", base_url="http://127.0.0.1:8000/v1")
    assert "secret_token" not in repr(local)
    assert local._transport.base_url == "http://127.0.0.1:8000"
    local.close()

    remote = Tectonic(api_key="tec_live_secret_token_12345", base_url="https://api.tectonic.example.com")
    assert remote._transport.base_url == "https://api.tectonic.example.com"
    remote.close()


def test_auth_headers_and_exception_mapping():
    captured_headers: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_headers.append(dict(request.headers))
        path = request.url.path
        if path == "/v1/me":
            return httpx.Response(200, json={"user": {"username": "dev"}, "auth_method": "api_key"})
        if path == "/v1/agents/inspect/missing":
            return httpx.Response(
                404,
                headers={"x-request-id": "req_404"},
                json={"error": {"message": "Agent not found", "code": "http_404"}},
            )
        if path in ("/v1/agents/run", "/v1/agents/agent_builder/run"):
            return httpx.Response(
                429,
                headers={"retry-after": "2", "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0"},
                json={"error": {"message": "Rate limit exceeded", "code": "rate_limit_exceeded"}},
            )
        if path == "/v1/modules/finops/report":
            return httpx.Response(
                403,
                json={"code": "MODULE_LOCKED", "detail": "FinOps requires Pro"},
            )
        if path == "/v1/modules/guardrails/check_input":
            return httpx.Response(
                200,
                json={"status": "error", "module": "guardrails", "operation": "check_input", "call_id": "c1", "duration_ms": 1.0, "error": "bad payload"},
            )
        if path == "/v1/agents/build":
            return httpx.Response(401, json={"detail": "Invalid tec_live_mysecretkey123"})
        if path == "/v1/workflows/bad":
            return httpx.Response(403, json={"error": {"message": "Forbidden", "code": "insufficient_scope"}})
        if path == "/v1/runs":
            return httpx.Response(422, json={"detail": "Validation failed"})
        return httpx.Response(503, json={"detail": "Upstream down"})

    transport = httpx.MockTransport(handler)
    http_client = httpx.Client(base_url="https://api.tectonic.example.com", transport=transport)

    with Tectonic(
        api_key="tec_live_mysecretkey123",
        base_url="https://api.tectonic.example.com",
        auth_header="x-api-key",
        max_retries=0,
        http_client=http_client,
    ) as client:
        assert client.account.me()["user"]["username"] == "dev"
        assert captured_headers[-1]["x-api-key"] == "tec_live_mysecretkey123"

        with pytest.raises(NotFoundError) as exc_404:
            client.agents.get("missing")
        assert exc_404.value.request_id == "req_404"

        with pytest.raises(RateLimitError) as exc_429:
            client.agents.run(task="hi")
        assert exc_429.value.retry_after == 2.0
        assert exc_429.value.limit == 60

        with pytest.raises(PlanLockedError):
            client.finops.report()

        with pytest.raises(ModuleInvocationError) as exc_mod:
            client.guardrails.check_input("hello")
        assert exc_mod.value.module == "guardrails"

        with pytest.raises(AuthenticationError) as exc_401:
            client.agents.build("Build something")
        assert "tec_live_mysecretkey123" not in str(exc_401.value)

        with pytest.raises(PermissionError):
            client.workflows.get("bad")

        with pytest.raises(ValidationError):
            client.runs.create("agent_builder", "task")

        with pytest.raises(ServerError):
            client.agents.list()


def test_sse_streaming_and_runs_polling():
    poll_count = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/agents/social_media_content_ideation/run":
            body = json.loads(request.content.decode("utf-8"))
            if body.get("stream"):
                sse = (
                    'event: trace\ndata: {"type":"agent","agent":"social_media_content_ideation"}\n\n'
                    'event: final\ndata: {"status":"success","target":"social_media_content_ideation","reply":"Streamed reply"}\n\n'
                    "data: [DONE]\n\n"
                )
                return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
            return httpx.Response(200, json={"status": "success", "target": "social_media_content_ideation", "reply": "Sync reply"})
        if request.url.path == "/v1/runs/run_123":
            poll_count["n"] += 1
            if poll_count["n"] < 2:
                return httpx.Response(200, json={"id": "run_123", "run_id": "run_123", "target": "a", "status": "running"})
            return httpx.Response(200, json={"id": "run_123", "run_id": "run_123", "target": "a", "status": "completed", "reply": "Done!"})
        return httpx.Response(200, json={"status": "healthy"})

    client = Tectonic(
        api_key="tec_live_test_12345",
        base_url="http://127.0.0.1:8000",
        http_client=httpx.Client(base_url="http://127.0.0.1:8000", transport=httpx.MockTransport(handler)),
    )
    events = list(client.agents.stream("social_media_content_ideation", "Idea please"))
    assert [e.event for e in events] == ["trace", "final", "done"]
    assert events[1].data["reply"] == "Streamed reply"

    rec = client.runs.wait("run_123", poll_interval=0.05, timeout=2.0)
    assert rec.status == "completed"
    assert rec.reply == "Done!"
    client.close()


@pytest.mark.asyncio
async def test_async_client_and_module_context_headers():
    seen_headers: list[dict[str, str]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(dict(request.headers))
        if request.url.path == "/v1/modules/long_term_memory/remember":
            return httpx.Response(
                200,
                json={
                    "status": "success",
                    "module": "long_term_memory",
                    "operation": "remember",
                    "call_id": "c2",
                    "duration_ms": 2.1,
                    "data": {"item_id": "ltm_1", "scope": "agent_a", "memory_type": "fact"},
                },
            )
        return httpx.Response(200, json={"status": "healthy", "api_version": "v1"})

    async with AsyncTectonic(
        api_key="tec_live_async_12345",
        base_url="http://127.0.0.1:8000",
        http_client=httpx.AsyncClient(base_url="http://127.0.0.1:8000", transport=httpx.MockTransport(handler)),
    ) as client:
        h = await client.health()
        assert h.status == "healthy"
        stored = await client.memory.long_term.remember("Remember X", agent_id="agent_a")
        assert stored["item_id"] == "ltm_1"
        assert seen_headers[-1]["x-tectonic-agent-id"] == "agent_a"
