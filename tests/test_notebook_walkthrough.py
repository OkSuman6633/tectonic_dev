"""Validates and executes every cell of notebooks/tectonic_full_api_walkthrough.ipynb end-to-end."""

from __future__ import annotations

import ast
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi import Body, FastAPI
from fastapi.testclient import TestClient

from agent_builder import api_keys, auth, builtin_agents, db, directory, studio_api, workspace


def test_notebook_schema_syntax_and_full_execution(tmp_path, monkeypatch):
    nb_path = Path(__file__).resolve().parent.parent / "notebooks" / "tectonic_full_api_walkthrough.ipynb"
    assert nb_path.is_file()
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    code_cells = [c for c in nb["cells"] if c.get("cell_type") == "code"]
    assert len(code_cells) == 11

    for cell in code_cells:
        ast.parse("".join(cell["source"]))

    data_dir = tmp_path / "data"
    out_dir = tmp_path / "generated_agents"
    monkeypatch.setenv("TECTONIC_DATA_DIR", str(data_dir))
    monkeypatch.setenv("AGENT_BUILDER_OUTPUT_DIR", str(out_dir))
    monkeypatch.setenv("TECTONIC_AUTH", "on")
    monkeypatch.setenv("TECTONIC_AUTH_SECRET", "notebook-test-secret")
    monkeypatch.setenv("TECTONIC_BASE_URL", "http://testserver")
    monkeypatch.delenv("TECTONIC_USERNAME", raising=False)
    monkeypatch.delenv("TECTONIC_PASSWORD", raising=False)
    monkeypatch.setattr(workspace, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(directory, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(auth, "_secret_cache", None)
    monkeypatch.setattr(auth, "_failures", {})
    api_keys.reset_rate_limiter_for_tests()
    db.close_connections()
    db.init_db()

    app = FastAPI()
    studio_api.install(app)

    @app.get("/health")
    async def health():
        return {"status": "healthy"}

    @app.get("/directory/agents")
    async def directory_agents():
        uid = workspace.current_user() if studio_api.auth_enabled() else None
        if not studio_api.auth_enabled() or uid:
            builtin_agents.ensure_default_agents(uid)
        return {"agents": directory.list_entries()}

    @app.post("/modules/{module}/{operation}")
    async def invoke_mod(module: str, operation: str, payload: dict = Body(default_factory=dict)):
        from agent_builder.api_v1 import v1_invoke_module

        return await v1_invoke_module(module, operation, payload)

    async def _fake_execute(target: str, message: str, *, session_key: str, attachments=None):
        return {
            "status": "success",
            "target": target,
            "agent": target,
            "kind": "project",
            "project": target,
            "reply": f"[{target}] handled: {message}",
            "trace": [{"type": "agent", "agent": target, "detail": "ok"}],
            "images": [],
            "session_id": f"{session_key}:{target}",
            "duration_ms": 5,
        }

    from agent_builder import api_v1

    monkeypatch.setattr(api_v1, "_execute_target", _fake_execute)
    monkeypatch.setattr(
        "agent_builder.tools.web_search.web_search",
        lambda query, max_results=5, provider=None: {"provider": "duckduckgo", "results": [{"title": query}]},
    )

    client = TestClient(app)

    class _CompatResponse:
        def __init__(self, inner) -> None:
            self._inner = inner
            self.status_code = inner.status_code
            self.headers = inner.headers
            self.text = inner.text

        def json(self):
            return self._inner.json()

        def raise_for_status(self):
            self._inner.raise_for_status()

        def iter_lines(self):
            for line in self._inner.text.splitlines():
                yield line.encode("utf-8")

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _dispatch(method: str, url: str, **kwargs):
        kwargs.pop("timeout", None)
        kwargs.pop("stream", None)
        path = url.replace("http://testserver", "")
        return _CompatResponse(client.request(method, path, **kwargs))

    import requests

    for m in ("get", "post", "put", "patch", "delete"):
        monkeypatch.setattr(requests, m, lambda url, _m=m.upper(), **kw: _dispatch(_m, url, **kw))

    # Avoid slow/offline OpenAI SDK network attempt during unit validation by pretending openai is optional.
    monkeypatch.setitem(__import__("sys").modules, "openai", None)

    env: dict = {}
    for cell in code_cells:
        exec("".join(cell["source"]), env, env)

    assert "API_KEY" in env and "MAIN_KEY_ID" in env
    client.close()
    db.close_connections()
