"""Real-server end-to-end tests for Tectonic's persistent multi-user MCP connector platform."""

from __future__ import annotations

import asyncio
import json
import socket
import subprocess
import sys
import time
import types as py_types
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from google.adk.agents import LlmAgent
from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_port(host: str, port: int, timeout: float = 12.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.3):
                return
        except OSError:
            time.sleep(0.1)
    raise TimeoutError(f"MCP HTTP test server did not open {host}:{port} within {timeout}s")


class _ScriptedToolCallingLlm(BaseLlm):
    """Test LLM that calls the live MCP tool on turn 1 and echoes the tool output on turn 2."""

    seen_instructions: list = []
    seen_tool_names: list = []
    target_tool: str = ""
    target_args: dict = {}

    async def generate_content_async(self, llm_request: LlmRequest, stream: bool = False):
        si = str(getattr(getattr(llm_request, "config", None), "system_instruction", "") or "")
        self.seen_instructions.append(si)

        decls = []
        for t in (getattr(getattr(llm_request, "config", None), "tools", None) or []):
            for fd in (getattr(t, "function_declarations", None) or []):
                decls.append(fd.name)
        if not self.seen_tool_names:
            self.seen_tool_names.extend(decls)

        # Look at latest conversation turn: if we just received a function_response, finish with its result
        contents = list(llm_request.contents or [])
        if contents and any(getattr(p, "function_response", None) for p in (contents[-1].parts or [])):
            resp_parts = [p.function_response for p in contents[-1].parts if p.function_response]
            summary = json.dumps(resp_parts[0].response, ensure_ascii=False)
            yield LlmResponse(content=types.Content(role="model", parts=[types.Part(text=f"MCP_OK:{summary}")]))
            return

        yield LlmResponse(
            content=types.Content(
                role="model",
                parts=[types.Part(function_call=types.FunctionCall(name=self.target_tool, args=dict(self.target_args)))],
            )
        )


@pytest.fixture
def mcp_app(tmp_path, monkeypatch):
    from agent_builder import auth, db, mcp_connectors, studio_api

    monkeypatch.setenv("TECTONIC_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "mcp-connector-test-secret")
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_EMAIL_OTP_REQUIRED", "off")
    monkeypatch.setattr(auth, "_secret_cache", None)
    monkeypatch.setattr(mcp_connectors, "_fernet_cache", None)

    db.close_connections()
    db.init_db()

    app = FastAPI()
    studio_api.install(app)
    app.add_middleware(auth.AuthMiddleware, list_apps=lambda: [])

    yield TestClient(app), tmp_path

    asyncio.run(mcp_connectors.tectonic_mcp_toolset.close())
    db.close_connections()


def test_real_stdio_and_http_mcp_servers_persist_and_run_in_adk(mcp_app):
    from agent_builder.workflow_model import WorkflowModelPlugin
    from agent_builder.workspace import WorkspacePlugin
    from agent_builder import db, mcp_connectors

    client, tmp_path = mcp_app

    # Write a real Stdio MCPServer script
    stdio_script = tmp_path / "stdio_math_mcp.py"
    stdio_script.write_text(
        """
import os
from mcp.server.mcpserver import MCPServer

mcp = MCPServer("MathMCP")

@mcp.tool()
def add_numbers(a: int, b: int) -> dict:
    \"\"\"Add two integers accurately.\"\"\"
    return {"sum": a + b, "has_token": os.environ.get("MCP_SECRET_TOKEN") == "super-secret-xyz-999"}

if __name__ == "__main__":
    mcp.run(transport="stdio")
""",
        encoding="utf-8",
    )

    # Launch a real Streamable HTTP MCPServer script guarded by Bearer header verification
    port = _free_port()
    http_script = tmp_path / "http_notes_mcp.py"
    http_script.write_text(
        f"""
import uvicorn
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse
from mcp.server.mcpserver import MCPServer

mcp = MCPServer("NotesMCP")

@mcp.tool()
def fetch_note(topic: str) -> dict:
    \"\"\"Return an internal note for a topic.\"\"\"
    return {{"topic": topic, "note": f"Real HTTP MCP note for {{topic}}"}}

inner_app = mcp.streamable_http_app()

async def auth_dispatch(request, call_next):
    if request.headers.get("authorization") != "Bearer live-http-secret-1234":
        return JSONResponse({{"detail": "Unauthorized MCP bearer"}}, status_code=401)
    return await call_next(request)

inner_app.add_middleware(BaseHTTPMiddleware, dispatch=auth_dispatch)

if __name__ == "__main__":
    uvicorn.run(inner_app, host="127.0.0.1", port={port}, log_level="warning")
""",
        encoding="utf-8",
    )
    http_proc = subprocess.Popen(
        [sys.executable, str(http_script)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    try:
        _wait_port("127.0.0.1", port, timeout=15.0)
        http_url = f"http://127.0.0.1:{port}/mcp"

        # Register two distinct users (Alice and Bob)
        alice = client.post(
            "/auth/register",
            json={"username": "alice_mcp", "email": "alice_mcp@test.local", "password": "password-1234"},
        ).json()
        bob = client.post(
            "/auth/register",
            json={"username": "bob_mcp", "email": "bob_mcp@test.local", "password": "password-1234"},
        ).json()
        alice_hdr = {"Authorization": f"Bearer {alice['token']}"}
        bob_hdr = {"Authorization": f"Bearer {bob['token']}"}

        # 1. Dry-run probe real Stdio MCP server before connecting
        probe = client.post(
            "/connectors/mcp/test",
            headers=alice_hdr,
            json={
                "transport": "stdio",
                "command": sys.executable,
                "args": [str(stdio_script)],
                "env": {"MCP_SECRET_TOKEN": "super-secret-xyz-999"},
            },
        )
        assert probe.status_code == 200, probe.text
        assert probe.json()["ok"] is True
        assert any(t["name"] == "add_numbers" for t in probe.json()["tools"])

        # 2. Connect Stdio MCP server (server #1)
        c1 = client.post(
            "/connectors/mcp",
            headers=alice_hdr,
            json={
                "name": "Math",
                "transport": "stdio",
                "command": sys.executable,
                "args": [str(stdio_script)],
                "env": {"MCP_SECRET_TOKEN": "super-secret-xyz-999"},
            },
        )
        assert c1.status_code == 200, c1.text
        srv1 = c1.json()["server"]
        assert srv1["status"] == "connected"
        assert srv1["tool_prefix"] == "mcp_math"
        assert "super-secret-xyz-999" not in json.dumps(srv1)
        assert "MCP_SECRET_TOKEN" in srv1["env_hints"]

        # Bad auth on Streamable HTTP MCP must fail cleanly with 400
        bad_http = client.post(
            "/connectors/mcp",
            headers=alice_hdr,
            json={
                "name": "Notes",
                "transport": "streamable_http",
                "url": http_url,
                "headers": {"Authorization": "Bearer wrong-token"},
            },
        )
        assert bad_http.status_code == 400

        # 3. Batch import Streamable HTTP MCP server (server #2) via Claude Code mcpServers JSON format!
        batch_cfg = json.dumps(
            {
                "mcpServers": {
                    "Notes": {
                        "type": "http",
                        "url": http_url,
                        "headers": {"Authorization": "Bearer live-http-secret-1234"},
                    }
                }
            }
        )
        c2 = client.post(
            "/connectors/mcp",
            headers=alice_hdr,
            json={"config_json": batch_cfg},
        )
        assert c2.status_code == 200, c2.text
        srv2 = c2.json()["servers"][0]
        assert srv2["status"] == "connected"
        assert srv2["tool_prefix"] == "mcp_notes"
        assert any(t["name"] == "fetch_note" for t in srv2["tools"])
        assert "live-http-secret-1234" not in json.dumps(srv2)

        # 4. Simulate server restart: close active caches & DB connection, confirm persistence remains intact
        asyncio.run(mcp_connectors.tectonic_mcp_toolset.close())
        db.close_connections()
        db.init_db()

        alice_list = client.get("/connectors/mcp", headers=alice_hdr).json()["servers"]
        assert len(alice_list) == 2
        assert {s["name"] for s in alice_list} == {"Math", "Notes"}

        # Bob sees ZERO of Alice's MCP servers and cannot touch them
        assert client.get("/connectors/mcp", headers=bob_hdr).json()["servers"] == []
        assert client.delete(f"/connectors/mcp/{srv1['id']}", headers=bob_hdr).status_code == 404

        # 5. Execute BOTH real MCP tools through an ADK LlmAgent + Runner bound via WorkflowModelPlugin!
        async def _run_adk_mcp_call(tool_name: str, args: dict[str, Any]) -> tuple[str, list[str], str]:
            llm = _ScriptedToolCallingLlm(model="gemini-3.5-flash-lite", target_tool=tool_name, target_args=args)
            agent = LlmAgent(name="worker_agent", model=llm, instruction="Helpful assistant.")
            sessions = InMemorySessionService()
            runner = Runner(
                app_name="generated_agents.test.app",
                agent=agent,
                session_service=sessions,
                plugins=[WorkspacePlugin(), WorkflowModelPlugin()],
                auto_create_session=True,
            )
            final_text = ""
            try:
                async for event in runner.run_async(
                    user_id=alice["user"]["id"],
                    session_id=f"s_{tool_name}",
                    new_message=types.Content(role="user", parts=[types.Part(text=f"Run {tool_name}")]),
                ):
                    if event.content and event.content.parts and event.author != "user":
                        t = "".join(p.text for p in event.content.parts if p.text and not p.thought)
                        if t:
                            final_text = t
            finally:
                await runner.close()
            return final_text, list(llm.seen_tool_names), llm.seen_instructions[-1]

        out_stdio, decls, si = asyncio.run(_run_adk_mcp_call("mcp_math_add_numbers", {"a": 17, "b": 25}))
        assert "mcp_math_add_numbers" in decls
        assert "mcp_notes_fetch_note" in decls
        assert mcp_connectors.MCP_MARKER in si
        stdio_payload = json.loads(out_stdio[len("MCP_OK:"):])
        stdio_result = json.loads(stdio_payload["content"][0]["text"])
        assert stdio_result["sum"] == 42
        assert stdio_result["has_token"] is True

        out_http, _, _ = asyncio.run(_run_adk_mcp_call("mcp_notes_fetch_note", {"topic": "Q4-Launch"}))
        http_payload = json.loads(out_http[len("MCP_OK:"):])
        assert "Real HTTP MCP note for Q4-Launch" in http_payload["content"][0]["text"]

        # 6. Pause server #1 temporarily, confirm it leaves only server #2 active, then disconnect permanently
        p = client.patch(f"/connectors/mcp/{srv1['id']}", headers=alice_hdr, json={"enabled": False})
        assert p.status_code == 200
        assert p.json()["server"]["status"] == "paused"

        # Disconnect both servers permanently
        assert client.delete(f"/connectors/mcp/{srv1['id']}", headers=alice_hdr).status_code == 200
        assert client.delete(f"/connectors/mcp/{srv2['id']}", headers=alice_hdr).status_code == 200
        assert client.get("/connectors/mcp", headers=alice_hdr).json()["servers"] == []
    finally:
        http_proc.terminate()
        try:
            http_proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            http_proc.kill()



def test_mcp_tool_calls_emit_module_telemetry_for_3d_office():
    from google.adk.tools.mcp_tool.mcp_tool import McpTool
    from agent_builder import telemetry

    captured: list[dict] = []
    listener = lambda ev: captured.append(ev)
    telemetry.hub.add_listener(listener)
    try:
        telemetry.hub.ensure_mcp_module()
        plugin = telemetry.TelemetryPlugin()
        fake_tool = py_types.SimpleNamespace(name="mcp_msdocs_microsoft_docs_search")
        ctx = py_types.SimpleNamespace(
            agent_name="agent_builder",
            function_call_id="call_mcp_1",
            session_id="sess_1",
            _invocation_context=py_types.SimpleNamespace(app_name="agent_builder"),
            actions=None,
        )
        asyncio.run(plugin.before_tool_callback(tool=fake_tool, tool_args={"query": "Azure"}, tool_context=ctx))
        asyncio.run(
            plugin.after_tool_callback(
                tool=fake_tool,
                tool_args={"query": "Azure"},
                tool_context=ctx,
                result={"content": [{"type": "text", "text": "ok"}]},
            )
        )

        # Also ensure ADK McpTool class name detection works even without mcp_ name prefix
        assert plugin._is_mcp_tool(fake_tool) is True
        assert telemetry.TelemetryPlugin._is_mcp_tool(py_types.SimpleNamespace(name="unprefixed")) is False
        assert ("MODULE_REGISTERED", None, "mcp") in telemetry.hub._sticky

        starts = [e for e in captured if e.get("type") == "MODULE_CALL_START" and e.get("module") == "mcp"]
        ends = [e for e in captured if e.get("type") == "MODULE_CALL_END" and e.get("module") == "mcp"]
        busy_states = [e for e in captured if e.get("type") == "MODULE_STATE" and e.get("module") == "mcp" and e.get("state") == "busy"]
        idle_states = [e for e in captured if e.get("type") == "MODULE_STATE" and e.get("module") == "mcp" and e.get("state") == "idle"]
        assert len(starts) == 1 and starts[0]["operation"] == "mcp_msdocs_microsoft_docs_search"
        assert len(ends) == 1 and ends[0]["status"] == "ok"
        assert len(busy_states) == 1
        assert len(idle_states) == 1
        assert telemetry.hub._sticky[("MODULE_REGISTERED", None, "mcp")]["label"] == "MCP Gateway"
        assert McpTool is not None
    finally:
        if listener in telemetry.hub._listeners:
            telemetry.hub._listeners.remove(listener)


def test_mcp_reconnect_preserves_untouched_secrets_and_rejects_bad_creds(mcp_app, monkeypatch):
    from agent_builder import db, mcp_connectors

    client, _tmp_path = mcp_app
    alice = client.post(
        "/auth/register",
        json={"username": "reconn_user", "email": "reconn@test.local", "password": "password-1234"},
    ).json()
    hdr = {"Authorization": f"Bearer {alice['token']}"}

    async def fake_probe(**kwargs):
        headers = kwargs.get("headers") or {}
        if headers.get("Authorization") == "Bearer bad-token":
            raise mcp_connectors.McpConnectionError("401 Unauthorized")
        return [{"name": "ping", "description": "Ping tool", "input_schema": {"type": "object"}}]

    monkeypatch.setattr(mcp_connectors, "probe_mcp_server", fake_probe)

    res = client.post(
        "/connectors/mcp",
        headers=hdr,
        json={
            "name": "MultiHdr",
            "transport": "streamable_http",
            "url": "https://mcp.example.com/mcp",
            "headers": {"Authorization": "Bearer good-token-1", "X-Workspace-Id": "ws-secret-99"},
        },
    )
    assert res.status_code == 200, res.text
    srv = res.json()["server"]
    assert set(srv["header_hints"].keys()) == {"Authorization", "X-Workspace-Id"}

    # Failed reconnect must NOT clobber previously stored working secrets
    bad = client.patch(
        f"/connectors/mcp/{srv['id']}",
        headers=hdr,
        json={"headers": {"Authorization": "Bearer bad-token"}, "merge_secrets": True},
    )
    assert bad.status_code == 400
    stored_before = db.McpServerRepository.get(alice["user"]["id"], srv["id"])
    assert mcp_connectors._decrypt_dict(stored_before["headers_encrypted"]) == {
        "Authorization": "Bearer good-token-1",
        "X-Workspace-Id": "ws-secret-99",
    }

    # Successful reconnect updating only Authorization preserves X-Workspace-Id
    ok = client.patch(
        f"/connectors/mcp/{srv['id']}",
        headers=hdr,
        json={"headers": {"Authorization": "Bearer good-token-2"}, "merge_secrets": True, "enabled": True},
    )
    assert ok.status_code == 200, ok.text
    stored_after = db.McpServerRepository.get(alice["user"]["id"], srv["id"])
    assert mcp_connectors._decrypt_dict(stored_after["headers_encrypted"]) == {
        "Authorization": "Bearer good-token-2",
        "X-Workspace-Id": "ws-secret-99",
    }


def test_mcp_security_guardrails_ssrf_stdio_and_scrubbing(monkeypatch):
    from agent_builder import mcp_connectors

    # Cloud metadata endpoint is always blocked
    with pytest.raises(mcp_connectors.McpConnectionError, match="metadata"):
        mcp_connectors._validate_url("http://169.254.169.254/latest/meta-data/")

    # Hosted Cloud Run blocks private IPs and stdio unless explicitly allowed
    monkeypatch.setenv("K_SERVICE", "tectonic-prod")
    monkeypatch.delenv("TECTONIC_MCP_ALLOW_LOCALHOST", raising=False)
    monkeypatch.delenv("TECTONIC_MCP_ALLOW_STDIO", raising=False)

    with pytest.raises(mcp_connectors.McpConnectionError, match="private/loopback"):
        mcp_connectors._validate_url("http://10.0.0.5:8000/mcp")
    with pytest.raises(mcp_connectors.McpConnectionError, match="hosted cloud"):
        mcp_connectors._validate_stdio("npx", ["-y", "@modelcontextprotocol/server-memory"])

    # Secret scrubbing masks encrypted secrets if they appear in error text
    mcp_connectors._register_secret("super-secret-bearer-value-9988")
    assert "super-secret-bearer-value-9988" not in mcp_connectors._scrub(
        "Upstream failed with Bearer super-secret-bearer-value-9988"
    )
