"""Full production server — agent-building + frontend serving.

Startup order:
  1. ADK app  →  /run  /apps/*  /list-apps
  2. /ws/telemetry WebSocket  (BEFORE any catch-all so ADK can't intercept it)
  3. Custom API routes
  4. Static-file catch-all  (LAST)

Fixes in this version:
  * WebSocket 403 – route registered first, returns HELLO even when hub absent
  * build_pipeline crash – _admin_ctx wrapped (see build_pipeline.py fix too)
  * Model defaulted to gemini-3.6-flash everywhere
  * tectonic_runtime absent – every import wrapped in try/except
"""

import json
import os
from pathlib import Path

import uvicorn
from fastapi import Body, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

# ── Config ─────────────────────────────────────────────────────────────────────
PROJECT_ROOT = Path(__file__).resolve().parent
HOST = os.getenv("AGENT_BUILDER_HOST", "0.0.0.0")
# Cloud Run injects PORT and expects the container to listen on it.
PORT = int(os.getenv("PORT") or os.getenv("AGENT_BUILDER_PORT", "8080"))
FRONTEND_DIR = PROJECT_ROOT / "frontend" / "dist"
GENERATED_AGENTS_DIR = PROJECT_ROOT / os.getenv("AGENT_BUILDER_OUTPUT_DIR", "generated_agents")

GENERATED_AGENTS_DIR.mkdir(parents=True, exist_ok=True)
(PROJECT_ROOT / "logs").mkdir(parents=True, exist_ok=True)

# Restore SQLite DB, user configs, generated agents, and platform stores from GCS (no-op locally).
try:
    from agent_builder import cloud_storage as _cloud_storage
    _cloud_storage.restore_state()
except Exception as _exc:
    _cloud_storage = None
    print(f"[STARTUP] Cloud Storage restore skipped: {_exc}")

origins = ["*"] if os.getenv("K_SERVICE") else os.getenv("ALLOWED_ORIGINS", "*").split(",")
print(f"[STARTUP] root={PROJECT_ROOT}  frontend={FRONTEND_DIR.exists()}")

ADK_AVAILABLE = TELEMETRY_AVAILABLE = RUNTIME_AVAILABLE = False

# ── Sanitize API keys: strip whitespace/newlines that cause header injection ───
# Secret Manager sometimes stores the secret with a trailing newline.
# aiohttp rejects HTTP headers containing control characters → 500 on every call.
def _clean_env_key(name: str) -> None:
    val = os.environ.get(name, "")
    cleaned = val.strip().replace("\n", "").replace("\r", "").replace("\t", "")
    if cleaned != val:
        print(f"[STARTUP] WARNING: {name} contained whitespace/control chars — stripped.")
    if cleaned:
        os.environ[name] = cleaned

for _k in ("GOOGLE_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "APIFY_TOKEN"):
    _clean_env_key(_k)

# Ensure GOOGLE_API_KEY and GEMINI_API_KEY stay in sync
if not os.environ.get("GOOGLE_API_KEY") and os.environ.get("GEMINI_API_KEY"):
    os.environ["GOOGLE_API_KEY"] = os.environ["GEMINI_API_KEY"]
elif not os.environ.get("GEMINI_API_KEY") and os.environ.get("GOOGLE_API_KEY"):
    os.environ["GEMINI_API_KEY"] = os.environ["GOOGLE_API_KEY"]

_key = os.environ.get("GOOGLE_API_KEY", "")
print(f"[STARTUP] GOOGLE_API_KEY present={bool(_key)} length={len(_key)} first6={_key[:6] if _key else 'N/A'}")

# ── 1. ADK app ─────────────────────────────────────────────────────────────────
try:
    from google.adk.cli.fast_api import get_fast_api_app
    try:
        from google.adk.cli.utils._nested_agent_loader import NestedAgentLoader
    except ImportError:
        from google.adk.cli.utils import NestedAgentLoader
    agent_loader = NestedAgentLoader(str(PROJECT_ROOT))
    app = get_fast_api_app(
        agents_dir=str(PROJECT_ROOT),
        agent_loader=agent_loader,
        web=False,
        host=HOST,
        port=PORT,
        allow_origins=origins,
        # workspace first: it binds the signed-in user that telemetry and the Builder's tools rely on
        extra_plugins=["agent_builder.workspace.workspace_plugin", "agent_builder.attachments.attachment_plugin",
                       "agent_builder.telemetry.telemetry_plugin",
                       # Credentials pasted into a chat message are removed before any model sees them.
                       "tectonic_runtime.connectors.plugin.connector_secrets_plugin",
                       # Generated workflows run on the Builder's current model (default or the user's custom one).
                       "agent_builder.workflow_model.workflow_model_plugin"],
    )
    ADK_AVAILABLE = True
    print("[STARTUP] ADK ready  →  /run  /apps/*")
except Exception as exc:
    print(f"[STARTUP] ADK unavailable: {exc}")
    app = FastAPI(title="Tectonic Agent Builder")
    app.add_middleware(CORSMiddleware, allow_origins=origins,
                       allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

# ── 1b. Accounts: every API call runs as a signed-in user in their own workspace ──
from agent_builder import entitlements, studio_api
from agent_builder.studio_api import current_user_info as _me
from agent_builder.workspace import current_user

studio_api.install(app)

if _cloud_storage is not None and _cloud_storage.is_enabled():
    @app.middleware("http")
    async def _gcs_mutation_sync(request: Request, call_next):
        response = await call_next(request)
        if request.method in ("POST", "PUT", "PATCH", "DELETE") and response.status_code < 500:
            _cloud_storage.schedule_files_sync()
        return response

    @app.on_event("shutdown")
    async def _flush_cloud_storage() -> None:
        _cloud_storage.flush()


# ── 2. Telemetry hub ───────────────────────────────────────────────────────────
hub = None
try:
    from agent_builder.telemetry import hub as _hub
    hub = _hub
    TELEMETRY_AVAILABLE = True
    print("[STARTUP] Telemetry hub ready")
except Exception as exc:
    print(f"[STARTUP] Telemetry unavailable: {exc}")


# ── Module definitions – emitted on every WS connect ──────────────────────────
# tectonic_runtime is not loaded in Cloud Run, so emit these synthetically so
# the Command Center office floor plan always shows every platform module.
import time as _time, uuid as _uuid
_SERVER_ID = _uuid.uuid4().hex
_MODULE_DEFS = [
    ("guardrails",         "Guardrails",         "safety",       "Jailbreak detection, denied topics, PII redaction and groundedness checks."),
    ("intent_detection",   "Intent Detection",   "understanding","Classifies requests against an intent taxonomy with multi-intent decomposition."),
    ("short_term_memory",  "Short-Term Memory",  "memory",       "Session working memory with salience-aware overflow summarisation."),
    ("long_term_memory",   "Long-Term Memory",   "memory",       "Durable memory with private and shared scopes."),
    ("tool_orchestration", "Tool Orchestration", "execution",    "Executes registered tools with retry/circuit-breaker resilience."),
    ("agentic_rag",        "Agentic RAG",        "knowledge",    "Multi-hop retrieval-augmented generation over ingested knowledge bases."),
    ("vector_db",          "Vector DB",          "storage",      "Semantic vector store for embeddings and similarity search."),
    ("finops",             "FinOps",             "governance",   "Token-level cost metering, budget enforcement and spend dashboards."),
    ("promptops",          "PromptOps",          "governance",   "Versioned prompt management with A/B testing and rollback."),
    ("auditability",       "Auditability",       "compliance",   "Immutable audit trail of every agent action and module call."),
    ("external_connectors", "External Connectors", "integration", "Secure bridge to clients' Meta Ads and Google Analytics 4 data."),
]

def _make_module_events() -> list[str]:
    """Build MODULE_REGISTERED + MODULE_STATE events for every platform module.

    Critical rules from the frontend store (useTelemetryStore.ts):
    1. seq must be POSITIVE and > lastSeq (which starts at 0 after HELLO resets).
       Negative seq numbers are filtered by: `if (seq <= get().lastSeq) return;`
    2. MODULE_STATE requires active_calls and total_calls fields (ModuleStateEvent type).
    3. MODULE_REGISTERED must send: module, label, description, category, operations.
    """
    now = _time.time()
    out = []
    for i, (mod, label, cat, desc) in enumerate(_MODULE_DEFS):
        out.append(json.dumps({
            "type": "MODULE_REGISTERED",
            "seq": 0,
            "timestamp": now,
            "module": mod,
            "label": label,
            "category": cat,
            "description": desc,
            "operations": [],           # ModuleOperationSpec[] — empty is valid
        }))
        out.append(json.dumps({
            "type": "MODULE_STATE",
            "seq": 0,
            "timestamp": now,
            "module": mod,
            "state": "idle",
            "active_calls": 0,          # required by ModuleStateEvent
            "total_calls": 0,           # required by ModuleStateEvent
        }))
    return out


# ── 3. WebSocket /ws/telemetry  (BEFORE any catch-all) ────────────────────────
@app.websocket("/ws/telemetry")
async def websocket_telemetry(websocket: WebSocket):
    """Streams live agent/module events to the Command Center UI.

    Event ordering is critical (useTelemetryStore.ts):
      1. ONE HELLO  — uses hub.server_id when hub exists so it matches the
                      hub's own HELLO (which we then discard from the queue).
                      Two different server_ids would cause a double reset that
                      wipes the module events we send in step 2.
      2. MODULE_REGISTERED + MODULE_STATE per module  — populates the office floor plan.
         These are STICKY_TYPES so they bypass the seq-dedup filter and always land.
      3. Hub replay (agent history, recent events) — hub's HELLO is skipped.
      4. Live streaming events as they arrive.

    When hub is None we keep the socket open so the frontend status stays 'open'
    and the "Simulate office" button runs the local scripted replay.
    """
    await websocket.accept()

    # Pick the server_id: use hub's so only ONE identity is ever seen per session.
    server_id = hub.server_id if hub is not None else _SERVER_ID

    # 1. HELLO
    await websocket.send_text(json.dumps({
        "type": "HELLO", "seq": 0, "timestamp": _time.time(), "server_id": server_id,
    }))

    # 2. Module definitions — sent AFTER HELLO so they land after the reset.
    #    STICKY_TYPES bypasses seq-dedup so they're always processed.
    #    With the real runtime, the hub replays the live MODULE_REGISTERED/MODULE_STATE events instead.
    if not (RUNTIME_AVAILABLE and hub is not None):
        for msg in _make_module_events():
            await websocket.send_text(msg)

    if hub is None:
        await websocket.send_text(json.dumps({
            "type": "REPLAY_END", "seq": 0, "timestamp": _time.time(),
        }))
        try:
            while True:
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        return

    # 3 + 4. Hub replay + live stream, but skip the hub's own HELLO (seq 0)
    #         to avoid a second server_id reset that would wipe the modules.
    queue = hub.subscribe(owner=current_user())
    print(f"[WS] connected  ({len(hub._subscribers)} total)")
    try:
        while True:
            event = await queue.get()
            # Skip the hub's HELLO — we already sent one with the same server_id
            if event.get("type") == "HELLO":
                continue
            await websocket.send_text(json.dumps(event, default=str))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        hub.unsubscribe(queue)
        print("[WS] disconnected")

# ── 4. Optional tectonic_runtime ──────────────────────────────────────────────
_runtime = None
_is_running_fn = lambda: False

_run_simulation_fn = None
_background_tasks: set = set()
try:
    import asyncio as _asyncio
    from tectonic_runtime import bus as _module_bus, get_runtime
    from tectonic_runtime.simulation import is_running, run_office_simulation
    if hub is not None:
        _module_bus.subscribe(lambda ev: hub.emit(ev["type"], **{k: v for k, v in ev.items() if k not in ("type", "timestamp")}))

    _runtime = get_runtime()
    if hub is not None and "auditability" in _runtime.modules:
        _audit_mod = _runtime.module("auditability")
        hub.add_listener(lambda ev: None if ev.get("type", "").startswith("MODULE_") else _audit_mod.observe(ev))
    _is_running_fn = is_running

    _run_simulation_fn = run_office_simulation

    RUNTIME_AVAILABLE = True
    print("[STARTUP] tectonic_runtime loaded: %d modules" % len(_runtime.modules))
except Exception as exc:
    # Loud: without the runtime, generated agents lose guardrails, memory, RAG, FinOps and audit.
    print(f"[STARTUP] ERROR tectonic_runtime unavailable — platform modules DISABLED: {exc!r}")

if RUNTIME_AVAILABLE and hub is not None:
    # Same wiring as server.py: module activity reaches the Command Center, and every agent/tool/run event
    # lands in the audit hash chain.
    def _forward_module_event(event: dict) -> None:
        hub.emit(event["type"], **{k: v for k, v in event.items() if k not in ("type", "timestamp")})

    _module_bus.subscribe(_forward_module_event)
    _runtime.announce()  # re-emit registrations now that the hub is listening
    _audit = _runtime.module("auditability")
    hub.add_listener(lambda event: None if event.get("type", "").startswith("MODULE_") else _audit.observe(event))

    @app.on_event("shutdown")
    async def _flush_platform_state() -> None:
        await _audit.flush()
        finops = _runtime.module("finops")
        if getattr(finops, "repository", None) is not None:
            finops.repository.flush()

# After a conversational edit, drop the generated app's cached agent so its next run loads the new code.
if ADK_AVAILABLE:
    try:
        import gc as _gc

        from agent_builder import directory as _directory
        from google.adk.cli.api_server import ApiServer as _ApiServer

        def _evict_app(app_name: str) -> None:
            agent_loader.remove_agent_from_cache(app_name)
            for server in (o for o in _gc.get_objects() if isinstance(o, _ApiServer)):
                server.runners_to_clean.add(app_name)

        _directory.on_evict(_evict_app)
    except Exception as exc:
        print(f"[STARTUP] agent cache eviction unavailable: {exc}")

# ── 5. Custom API routes ───────────────────────────────────────────────────────

@app.get("/health")
@app.get("/healthz")  # ADK registers its own /health first; /healthz always reaches this one
async def health():
    return {"status": "healthy", "adk": ADK_AVAILABLE,
            "telemetry": TELEMETRY_AVAILABLE, "runtime": RUNTIME_AVAILABLE,
            "modules": len(_runtime.modules) if RUNTIME_AVAILABLE else 0}

@app.get("/api/env")
async def get_env():
    key = os.getenv("GOOGLE_API_KEY", "") or os.getenv("GEMINI_API_KEY", "")
    # The server's key is shared infrastructure: only admins may read it.
    return {"hasKey": bool(key), "apiKey": key if _me()["admin"] else "",
            "model": os.getenv("GEMINI_MODEL", "gemini-3.6-flash"), "envExists": True}

@app.post("/api/env")
async def set_env(body: dict = Body(...)):
    return {"success": True, "message": "Managed via GCP Secret Manager"}

@app.get("/modules")
async def list_modules():
    if RUNTIME_AVAILABLE:
        try:
            allowed = entitlements.allowed_modules(entitlements.effective_plan_id(current_user()))
            modules = [m for m in _runtime.describe() if m["module"] in allowed]
        except Exception:
            modules = _runtime.describe()
        return {"modules": modules, "simulation_running": _is_running_fn()}
    return {"modules": [], "simulation_running": False}

@app.post("/modules/simulate")
async def simulate_office():
    if not RUNTIME_AVAILABLE or _run_simulation_fn is None:
        return {"status": "runtime_unavailable"}
    if _is_running_fn():
        return {"status": "already_running"}
    import asyncio
    task = _asyncio.create_task(_run_simulation_fn(_runtime, agent_events=hub.emit if hub is not None else None))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)

    

    return {"status": "started"}

@app.post("/modules/{module}/{operation}")
async def invoke_module(module: str, operation: str, payload: dict = Body(default_factory=dict)):
    if not RUNTIME_AVAILABLE:
        raise HTTPException(503, "Runtime modules not available")
    if module not in _runtime.modules:
        raise HTTPException(404, f"Unknown module '{module}'")
    try:
        allowed = entitlements.allowed_modules(entitlements.effective_plan_id(current_user()))
    except Exception:
        allowed = set(_runtime.modules)
    if module not in allowed:
        plan_id = entitlements.effective_plan_id(current_user())
        detail = entitlements.module_lock_hint(plan_id, module) or f"Module '{module}' is not included in your plan."
        raise HTTPException(403, {"code": "MODULE_LOCKED", "detail": detail})
    from tectonic_runtime import CallContext
    ctx = CallContext(agent_id="operator", role="operator", session_id="command-center")
    return (await _runtime.invoke(module, operation, payload, ctx)).to_dict()

@app.post("/api/run/stop")
@app.post("/run/abort")
async def server_stop_run(body: dict = Body(default_factory=dict)):
    from agent_builder.execution_manager import manager

    session_id = body.get("sessionId") or body.get("session_id")
    app_name = body.get("appName") or body.get("app_name") or "agent_builder"
    count = await manager.abort_execution(session_id=session_id, app_name=app_name)
    return {"status": "stopped", "cancelled": count}

@app.get("/directory/agents")
async def directory_agents():
    try:
        from agent_builder import builtin_agents, directory, studio_api

        uid = current_user() if studio_api.auth_enabled() else None
        if not studio_api.auth_enabled() or uid:
            builtin_agents.ensure_default_agents(uid)
        return {"agents": directory.list_entries()}
    except Exception as exc:
        print(f"[ERROR] directory_agents: {exc}")
        return {"agents": []}

@app.post("/directory/chat")
async def directory_chat(body: dict = Body(...)):
    try:
        from agent_builder import directory
        from agent_builder.attachments import parts_from_upload
        from agent_builder.execution_manager import manager
        sess_key = str(body.get("session_key") or "studio")
        manager.register_task(sess_key)
        return await directory.run_agent(
            str(body.get("target", "")), str(body.get("message", "")),
            session_key=sess_key,
            attachments=parts_from_upload(body.get("attachments")))
    except directory.DirectoryError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:
        raise HTTPException(500, str(exc))

@app.delete("/directory/agents/{target:path}")
async def directory_delete(target: str):
    try:
        from agent_builder import directory
        return await directory.delete_agent(target)
    except directory.DirectoryError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(400, str(exc))

@app.post("/directory/edit")
async def directory_edit(body: dict = Body(...)):
    try:
        from agent_builder import editor
        return await editor.edit_agent(
            str(body.get("target", "")), str(body.get("request", "")),
            session_key=str(body.get("session_key") or "studio"))
    except directory.DirectoryError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(400, str(exc))

@app.post("/directory/edit/undo")
async def directory_edit_undo(body: dict = Body(...)):
    try:
        from agent_builder import editor
        return await editor.undo_last_edit(str(body.get("target", "")))
    except directory.DirectoryError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(400, str(exc))

@app.get("/directory/edits/{target:path}")
async def directory_edits(target: str):
    try:
        from agent_builder import editor
        return editor.list_edits(target)
    except directory.DirectoryError as exc:
        raise HTTPException(404, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(404, str(exc))


# ── 6. Static files — LAST ─────────────────────────────────────────────────────
if FRONTEND_DIR.exists():
    if (FRONTEND_DIR / "assets").exists():
        app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIR / "assets")), name="assets")

    _API_PREFIXES = ("api", "v1", "auth", "health", "healthz", "modules", "directory", "studio", "connectors", "media",
                     "run", "apps", "list-apps", "ws")

    @app.get("/{path:path}")
    async def serve_spa(request: Request, path: str):
        normalized = path.lstrip("/")
        if any(normalized == p or normalized.startswith(p + "/") for p in _API_PREFIXES):
            raise HTTPException(404, "Not found")
        fp = FRONTEND_DIR / normalized
        if fp.exists() and fp.is_file():
            return FileResponse(fp)
        idx = FRONTEND_DIR / "index.html"
        if idx.exists():
            return FileResponse(idx)
        raise HTTPException(404, "Frontend index.html not found")
else:
    @app.get("/")
    async def root():
        return {"message": "Tectonic backend running – frontend not built"}

if __name__ == "__main__":
    print(f"[STARTUP] Listening on {HOST}:{PORT}")
    uvicorn.run(app, host=HOST, port=PORT)
