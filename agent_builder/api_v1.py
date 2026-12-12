"""Developer-grade OpenAI-compatible and full-Tectonic REST/SSE API (``/v1/*``) + Key Management routes.

Exposes every Tectonic capability behind ``tec_live_`` API keys (or Studio session tokens):
* Key management (``/v1/keys``, ``/api/keys``) with mandatory user ID/username + password checks on create/rotate
* OpenAI-SDK-compatible ``GET /v1/models`` & ``POST /v1/chat/completions`` (JSON + SSE streaming)
* Full agent directory, run, build, file R/W, env, AI code editing, undo, delete, and abort
* Direct invocation & inspection of every ``tectonic_runtime`` module
* External connectors, image generation & media downloads, web search
* Conversations & 3D telemetry snapshots, plans, model settings, and interactive ``/v1/docs``
"""

from __future__ import annotations

import asyncio
import json
import secrets
import time
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.openapi.docs import get_redoc_html, get_swagger_ui_html
from fastapi.responses import JSONResponse, StreamingResponse

from . import api_keys, directory, editor, entitlements, rbac, studio_api
from .db import ApiUsageRepository, ConversationRepository, RunRepository
from .workspace import adk_user, as_user, current_user, output_dir

v1_router = APIRouter(prefix="/v1", tags=["v1"])
keys_compat_router = APIRouter(prefix="/api", tags=["api-keys"])
_active_run_tasks: dict[str, asyncio.Task[Any]] = {}


def _actor_user_id() -> str | None:
    return current_user() if studio_api.auth_enabled() else None


def _require_key_owner() -> str:
    uid = _actor_user_id()
    if uid:
        return uid
    if not studio_api.auth_enabled():
        return "local"
    raise HTTPException(401, "Sign in or API key required")


def _run_owner_id() -> str:
    return _actor_user_id() or "local"


def _extract_message(body: dict[str, Any]) -> str:
    return str(
        body.get("message")
        or body.get("task")
        or body.get("prompt")
        or body.get("input")
        or ""
    ).strip()


def _parse_attachments(raw: Any):
    if not raw:
        return None
    from .attachments import parts_from_upload

    try:
        return parts_from_upload(raw)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _extract_prompt_and_history(messages: Any) -> str:
    """Turn OpenAI-style ``messages`` into a clear prompt for Tectonic agents."""
    if not isinstance(messages, list) or not messages:
        raise HTTPException(400, "messages must be a non-empty list")

    system_notes: list[str] = []
    turns: list[str] = []
    latest_user = ""
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "user").strip().lower()
        raw_content = msg.get("content")
        if isinstance(raw_content, list):
            text = "\n".join(
                str(part.get("text") or "")
                for part in raw_content
                if isinstance(part, dict) and part.get("type") == "text"
            ).strip()
        else:
            text = str(raw_content or "").strip()
        if not text:
            continue
        if role == "system":
            system_notes.append(text)
        elif role == "user":
            latest_user = text
            turns.append(f"User: {text}")
        else:
            turns.append(f"{role.capitalize()}: {text}")

    if not latest_user and not turns:
        raise HTTPException(400, "No text message found in messages")

    # Single-turn user prompt passes directly so downstream agents handle natural commands cleanly.
    if len(turns) == 1 and not system_notes:
        return latest_user

    parts: list[str] = []
    if system_notes:
        parts.append("System instructions:\n" + "\n".join(system_notes))
    if len(turns) > 1:
        parts.append("Conversation context:\n" + "\n".join(turns[:-1]))
    parts.append(latest_user or turns[-1])
    return "\n\n".join(parts)


def _normalize_target(model_or_target: str | None) -> str:
    raw = str(model_or_target or directory.BUILDER).strip()
    if raw.startswith("tectonic/"):
        raw = raw[len("tectonic/"):]
    return raw or directory.BUILDER


def _ensure_defaults_for_caller() -> None:
    try:
        from . import builtin_agents

        uid = _actor_user_id()
        if not studio_api.auth_enabled() or uid:
            builtin_agents.ensure_default_agents(uid)
    except Exception:
        pass


def _enforce_agent_allowlist(target: str) -> None:
    key = api_keys.current_api_key()
    if key is not None and not api_keys.is_agent_allowed(key, target):
        raise HTTPException(403, f"API key is not permitted to access agent '{target}'.")


async def _execute_target(
    target: str,
    message: str,
    *,
    session_key: str,
    attachments: list[Any] | None = None,
) -> dict[str, Any]:
    _ensure_defaults_for_caller()
    clean_target = _normalize_target(target)
    _enforce_agent_allowlist(clean_target)

    if not (message or "").strip() and not attachments:
        raise HTTPException(400, "message must not be empty")

    if clean_target in (directory.BUILDER, "builder"):
        from google.adk.runners import Runner
        from .agent import root_agent

        started = time.perf_counter()
        trace: list[dict[str, Any]] = [
            {"type": "agent", "agent": root_agent.name, "detail": "builder · agent_builder"}
        ]
        images: list[dict[str, Any]] = []
        session_id = directory.session_id_for(session_key, directory.BUILDER)
        try:
            from .execution_manager import manager

            manager.register_task(session_id)
            manager.register_task(session_key)
        except Exception:
            pass
        runner = Runner(
            app_name=directory.BUILDER,
            agent=root_agent,
            session_service=directory._SESSIONS,
            plugins=directory._plugins(),
            auto_create_session=True,
        )
        reply = await directory.drive(runner, session_id, message, trace, attachments, images)
        return {
            "status": "success",
            "target": directory.BUILDER,
            "agent": root_agent.name,
            "kind": "builder",
            "project": None,
            "reply": reply or ("(no text reply)" if not images else ""),
            "trace": trace,
            "images": images,
            "session_id": session_id,
            "duration_ms": round((time.perf_counter() - started) * 1000),
        }

    try:
        res = await directory.run_agent(clean_target, message, session_key=session_key, attachments=attachments)
        res["session_id"] = directory.session_id_for(session_key, res.get("target", clean_target))
        return res
    except directory.DirectoryError as exc:
        raise HTTPException(404, str(exc)) from exc


async def _execute_tracked(
    target: str,
    message: str,
    *,
    session_key: str,
    attachments: list[Any] | None = None,
    kind: str = "agent",
) -> dict[str, Any]:
    run_id = f"run_{secrets.token_hex(8)}"
    owner = _run_owner_id()
    clean_target = _normalize_target(target)
    RunRepository.create(
        run_id=run_id,
        user_id=owner,
        target=clean_target,
        kind=kind,
        session_id=session_key,
        status="running",
        input_preview=message,
    )
    started = time.perf_counter()
    try:
        result = await _execute_target(clean_target, message, session_key=session_key, attachments=attachments)
        RunRepository.mark_completed(
            run_id,
            reply=str(result.get("reply") or ""),
            trace=result.get("trace") or [],
            images=result.get("images") or [],
            duration_ms=int(result.get("duration_ms") or round((time.perf_counter() - started) * 1000)),
            session_id=result.get("session_id") or session_key,
        )
        return {**result, "run_id": run_id}
    except asyncio.CancelledError:
        RunRepository.mark_cancelled(run_id, duration_ms=round((time.perf_counter() - started) * 1000))
        raise
    except Exception as exc:
        detail = getattr(exc, "detail", str(exc))
        RunRepository.mark_failed(run_id, error=str(detail), duration_ms=round((time.perf_counter() - started) * 1000))
        raise


def _spawn_background_run(
    target: str,
    message: str,
    *,
    session_key: str,
    attachments: list[Any] | None = None,
    kind: str = "agent",
) -> dict[str, Any]:
    _ensure_defaults_for_caller()
    clean_target = _normalize_target(target)
    _enforce_agent_allowlist(clean_target)
    if not (message or "").strip() and not attachments:
        raise HTTPException(400, "message or prompt is required")

    run_id = f"run_{secrets.token_hex(8)}"
    owner = _run_owner_id()
    uid_ctx = _actor_user_id()
    key_record = api_keys.current_api_key()
    rec = RunRepository.create(
        run_id=run_id,
        user_id=owner,
        target=clean_target,
        kind=kind,
        session_id=session_key,
        status="queued",
        input_preview=message,
    )

    async def _worker() -> None:
        started = time.perf_counter()
        with as_user(uid_ctx), api_keys.as_api_key(key_record):
            try:
                from .execution_manager import manager

                manager.register_task(run_id)
                manager.register_task(session_key)
            except Exception:
                pass
            RunRepository.mark_running(run_id)
            try:
                result = await _execute_target(clean_target, message, session_key=session_key, attachments=attachments)
                RunRepository.mark_completed(
                    run_id,
                    reply=str(result.get("reply") or ""),
                    trace=result.get("trace") or [],
                    images=result.get("images") or [],
                    duration_ms=int(result.get("duration_ms") or round((time.perf_counter() - started) * 1000)),
                    session_id=result.get("session_id") or session_key,
                )
            except asyncio.CancelledError:
                RunRepository.mark_cancelled(run_id, duration_ms=round((time.perf_counter() - started) * 1000))
            except Exception as exc:
                detail = getattr(exc, "detail", str(exc))
                RunRepository.mark_failed(
                    run_id,
                    error=str(detail),
                    duration_ms=round((time.perf_counter() - started) * 1000),
                )
            finally:
                _active_run_tasks.pop(run_id, None)

    task = asyncio.create_task(_worker(), name=f"tectonic-run-{run_id}")
    _active_run_tasks[run_id] = task
    return rec


# --- API Key Management (/v1/keys & /api/keys) ----------------------------------------------------
def _actor_user_info() -> dict[str, Any] | None:
    uid = _actor_user_id()
    if uid:
        return studio_api.current_user_info()
    if not studio_api.auth_enabled():
        return dict(studio_api._LOCAL_USER, id="local")
    return None


def _create_key_handler(body: dict[str, Any]) -> dict[str, Any]:
    identifier = str(body.get("username") or body.get("user_id") or body.get("email") or body.get("identifier") or "")
    password = str(body.get("password") or "")
    name = str(body.get("name") or f"API Key {time.strftime('%Y-%m-%d')}")
    scopes = body.get("scopes")
    if isinstance(body.get("preset"), str) and not scopes:
        scopes = api_keys.SCOPE_PRESETS.get(body["preset"].strip().lower())
    allowed_agents = body.get("allowed_agents")
    rate_limit_rpm = body.get("rate_limit_rpm")
    expires_in_days = body.get("expires_in_days")

    expected_uid = _actor_user_id() or (None if studio_api.auth_enabled() else "local")
    session_authed = bool(expected_uid)
    try:
        return api_keys.create_key(
            identifier=identifier,
            password=password,
            name=name,
            scopes=scopes,
            allowed_agents=allowed_agents,
            rate_limit_rpm=rate_limit_rpm,
            expires_in_days=expires_in_days,
            expected_user_id=expected_uid,
            allow_session_bypass=session_authed,
        )
    except api_keys.ApiKeyAuthError as exc:
        raise HTTPException(401, str(exc)) from exc
    except api_keys.ApiKeyError as exc:
        raise HTTPException(400, str(exc)) from exc


def _rotate_key_handler(key_id: str, body: dict[str, Any]) -> dict[str, Any]:
    identifier = str(body.get("username") or body.get("user_id") or body.get("email") or body.get("identifier") or "")
    password = str(body.get("password") or "")
    grace_seconds = int(body.get("grace_seconds") or 0)
    expected_uid = _actor_user_id() or (None if studio_api.auth_enabled() else "local")
    session_authed = bool(expected_uid)
    try:
        return api_keys.rotate_key(
            key_id=key_id,
            identifier=identifier,
            password=password,
            grace_seconds=grace_seconds,
            expected_user_id=expected_uid,
            allow_session_bypass=session_authed,
        )
    except api_keys.ApiKeyAuthError as exc:
        raise HTTPException(401, str(exc)) from exc
    except api_keys.ApiKeyError as exc:
        status = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status, str(exc)) from exc


@v1_router.post("/keys")
@keys_compat_router.post("/keys")
async def create_api_key(body: dict = Body(...)) -> dict[str, Any]:
    """Create a ``tec_live_`` API key (session-authenticated in portal, password-gated headlessly)."""
    return _create_key_handler(body)


@v1_router.get("/keys")
@keys_compat_router.get("/keys")
async def list_api_keys(org_id: str | None = None) -> dict[str, Any]:
    uid = _require_key_owner()
    actor = _actor_user_info()
    admin_view = bool(actor and rbac.is_org_admin(actor))
    enterprise_keys: list[dict[str, Any]] = []
    if admin_view:
        try:
            enterprise_keys = api_keys.list_enterprise_keys(actor, org_id=org_id)
        except PermissionError:
            enterprise_keys = []
    return {
        "keys": api_keys.list_keys(uid),
        "enterprise_keys": enterprise_keys,
        "is_admin": admin_view,
        "rbac_role": rbac.normalize_role(actor) if actor else "employee",
        "org_id": rbac.effective_org_id(actor) if actor else "default",
        "scopes": list(api_keys.ALL_SCOPES),
        "presets": api_keys.SCOPE_PRESETS,
        "plan_default_rpm": api_keys.PLAN_DEFAULT_RPM.get(entitlements.effective_plan_id(uid if uid != "local" else None), 20),
    }


@v1_router.get("/admin/keys")
@keys_compat_router.get("/keys/enterprise")
async def list_enterprise_api_keys(org_id: str | None = None) -> dict[str, Any]:
    """Admin-only: inspect every API key across the organization (or all orgs for super_admin)."""
    _require_key_owner()
    actor = _actor_user_info()
    try:
        items = api_keys.list_enterprise_keys(actor, org_id=org_id)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    return {
        "keys": items,
        "rbac_role": rbac.normalize_role(actor),
        "org_id": rbac.effective_org_id(actor) if not (rbac.is_super_admin(actor) and not org_id) else "all",
    }


@v1_router.patch("/keys/{key_id}")
@keys_compat_router.patch("/keys/{key_id}")
async def update_api_key(key_id: str, body: dict = Body(...)) -> dict[str, Any]:
    uid = _require_key_owner()
    try:
        updated = api_keys.update_key(
            uid,
            key_id,
            name=body.get("name") if "name" in body else None,
            scopes=body.get("scopes") if "scopes" in body else None,
            allowed_agents=body.get("allowed_agents") if "allowed_agents" in body else None,
            rate_limit_rpm=body["rate_limit_rpm"] if "rate_limit_rpm" in body else ...,  # type: ignore[arg-type]
            expires_in_days=body["expires_in_days"] if "expires_in_days" in body else ...,  # type: ignore[arg-type]
        )
    except api_keys.ApiKeyError as exc:
        raise HTTPException(400, str(exc)) from exc
    if updated is None:
        raise HTTPException(404, "API key not found")
    return {"api_key": updated}


@v1_router.post("/keys/{key_id}/rotate")
@keys_compat_router.post("/keys/{key_id}/rotate")
async def rotate_api_key(key_id: str, body: dict = Body(...)) -> dict[str, Any]:
    """Rotate an API key (strictly verifies user ID / username + password)."""
    return _rotate_key_handler(key_id, body)


@v1_router.delete("/keys/{key_id}")
@keys_compat_router.delete("/keys/{key_id}")
async def revoke_api_key(key_id: str) -> dict[str, Any]:
    uid = _require_key_owner()
    actor = _actor_user_info()
    actor_name = str((actor or {}).get("username") or uid)
    revoked = api_keys.revoke_key(uid, key_id, revoked_by=actor_name)
    if revoked is None and actor and rbac.is_org_admin(actor):
        try:
            revoked = api_keys.revoke_key_as_admin(actor, key_id)
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
    if revoked is None:
        raise HTTPException(404, "API key not found")
    return {"revoked": True, "api_key": revoked}


@v1_router.get("/keys/{key_id}/usage")
@keys_compat_router.get("/keys/{key_id}/usage")
async def get_single_key_usage(key_id: str, limit: int = 50) -> dict[str, Any]:
    uid = _require_key_owner()
    if not any(k["id"] == key_id for k in api_keys.list_keys(uid)):
        raise HTTPException(404, "API key not found")
    return ApiUsageRepository.summary_for_user(uid, key_id=key_id, limit=limit)


@v1_router.get("/usage")
@keys_compat_router.get("/usage")
async def get_account_api_usage(limit: int = 50, scope: str = "personal", org_id: str | None = None) -> dict[str, Any]:
    uid = _require_key_owner()
    if scope == "enterprise":
        actor = _actor_user_info()
        try:
            resolved_org = rbac.authorize(actor, rbac.PERM_ORG_MEMBERS_READ, org_id)
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        target_org = None if (rbac.is_super_admin(actor) and not (org_id and org_id.strip())) else resolved_org
        return ApiUsageRepository.summary_for_org(target_org, limit=limit)
    return ApiUsageRepository.summary_for_user(uid, limit=limit)


# --- Health & Interactive OpenAPI Docs under /v1 --------------------------------------------------
@v1_router.get("/health")
async def v1_health() -> dict[str, Any]:
    runtime_ok = False
    module_count = 0
    try:
        from tectonic_runtime import get_runtime

        rt = get_runtime()
        runtime_ok = True
        module_count = len(rt.modules)
    except Exception:
        pass
    return {
        "status": "healthy",
        "api_version": "v1",
        "auth_enabled": studio_api.auth_enabled(),
        "runtime": runtime_ok,
        "modules": module_count,
    }


@v1_router.get("/openapi.json", include_in_schema=False)
async def v1_openapi(request: Request):
    return JSONResponse(request.app.openapi())


@v1_router.get("/docs", include_in_schema=False)
async def v1_swagger_docs():
    return get_swagger_ui_html(openapi_url="/v1/openapi.json", title="Tectonic Developer API")


@v1_router.get("/redoc", include_in_schema=False)
async def v1_redoc_docs():
    return get_redoc_html(openapi_url="/v1/openapi.json", title="Tectonic Developer API — ReDoc")


# --- OpenAI-Compatible Models & Chat Completions --------------------------------------------------
@v1_router.get("/models")
async def list_v1_models() -> dict[str, Any]:
    """OpenAI-compatible ``/v1/models`` listing all Tectonic agents reachable by this API key."""
    _ensure_defaults_for_caller()
    entries = directory.list_entries()
    key = api_keys.current_api_key()
    now = int(time.time())
    data = []
    for e in entries:
        eid = e["id"]
        if key is not None and not api_keys.is_agent_allowed(key, eid):
            continue
        data.append(
            {
                "id": eid,
                "object": "model",
                "created": now,
                "owned_by": f"tectonic:{e.get('kind', 'agent')}",
                "description": e.get("description") or "",
                "app_name": e.get("app_name"),
                "tools": e.get("tools") or [],
            }
        )
    return {"object": "list", "data": data}


@v1_router.post("/chat/completions")
async def v1_chat_completions(body: dict = Body(...)):
    """OpenAI-compatible chat completions running any Tectonic agent (builder, default, generated, or sub-agent)."""
    target = _normalize_target(body.get("model") or body.get("agent") or directory.BUILDER)
    _enforce_agent_allowlist(target)
    prompt = _extract_prompt_and_history(body.get("messages"))
    session_key = str(body.get("session_id") or body.get("conversation_id") or body.get("user") or f"api_{secrets.token_hex(6)}")
    stream = bool(body.get("stream", False))

    result = await _execute_target(target, prompt, session_key=session_key)
    completion_id = f"chatcmpl_{secrets.token_hex(12)}"
    created = int(time.time())
    reply_text = str(result.get("reply") or "")

    if not stream:
        return {
            "id": completion_id,
            "object": "chat.completion",
            "created": created,
            "model": target,
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": reply_text},
                    "finish_reason": "stop",
                }
            ],
            "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
            "tectonic": {
                "target": result.get("target"),
                "agent": result.get("agent"),
                "kind": result.get("kind"),
                "project": result.get("project"),
                "session_id": result.get("session_id"),
                "trace": result.get("trace") or [],
                "images": result.get("images") or [],
                "duration_ms": result.get("duration_ms", 0),
            },
        }

    async def _sse():
        first_chunk = {
            "id": completion_id,
            "object": "chat.completion.chunk",
            "created": created,
            "model": target,
            "choices": [{"index": 0, "delta": {"role": "assistant", "content": reply_text}, "finish_reason": None}],
        }
        yield f"data: {json.dumps(first_chunk)}\n\n"
        final_chunk = {
            "id": completion_id,
            "object": "chat.completion.chunk",
            "created": created,
            "model": target,
            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
            "tectonic": {
                "target": result.get("target"),
                "agent": result.get("agent"),
                "session_id": result.get("session_id"),
                "trace": result.get("trace") or [],
                "images": result.get("images") or [],
                "duration_ms": result.get("duration_ms", 0),
            },
        }
        yield f"data: {json.dumps(final_chunk)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(_sse(), media_type="text/event-stream")


# --- Full Native Tectonic Agent Endpoints ---------------------------------------------------------
@v1_router.get("/agents")
async def v1_list_agents() -> dict[str, Any]:
    _ensure_defaults_for_caller()
    key = api_keys.current_api_key()
    system_agents = (await studio_api.list_system_agents())["agents"]
    directory_entries = directory.list_entries()
    if key is not None:
        system_agents = [a for a in system_agents if api_keys.is_agent_allowed(key, a["name"])]
        directory_entries = [e for e in directory_entries if api_keys.is_agent_allowed(key, e["id"])]
    return {"agents": system_agents, "directory": directory_entries}


@v1_router.post("/agents/discover")
async def v1_discover_agents(body: dict = Body(...)) -> dict[str, Any]:
    """Semantically match generated agents & sub-agents against a natural-language task query."""
    from . import discovery

    _ensure_defaults_for_caller()
    query = str(body.get("query") or body.get("task") or body.get("message") or "").strip()
    if not query:
        raise HTTPException(400, "query is required")
    min_score = float(body.get("min_score", discovery.DEFAULT_MIN_SCORE))
    entries = directory.list_entries()
    key = api_keys.current_api_key()
    if key is not None:
        entries = [e for e in entries if api_keys.is_agent_allowed(key, e["id"])]
    return discovery.discover(query, entries=entries, min_score=min_score)


@v1_router.get("/agents/inspect/{target:path}")
async def v1_inspect_agent(target: str) -> dict[str, Any]:
    """Inspect metadata and topology of a single agent, sub-agent, or Builder specialist."""
    _ensure_defaults_for_caller()
    clean = _normalize_target(target)
    entry = directory.resolve(clean)
    if entry is None:
        raise HTTPException(404, f"Agent '{target}' not found")
    _enforce_agent_allowlist(entry["id"])
    sub_agents = []
    if entry.get("kind") == "project" and entry.get("project"):
        sub_agents = [e for e in directory.project_tree(entry["project"]) if e["id"] != entry["id"]]
    return {"agent": entry, "sub_agents": sub_agents}


@v1_router.post("/agents/build")
async def v1_build_agent(body: dict = Body(...)) -> dict[str, Any]:
    _enforce_agent_allowlist(directory.BUILDER)
    message = _extract_message(body)
    if not message:
        raise HTTPException(400, "message or prompt is required")
    session_key = str(body.get("session_id") or f"build_{secrets.token_hex(6)}")
    attachments = _parse_attachments(body.get("attachments"))
    return await _execute_tracked(directory.BUILDER, message, session_key=session_key, attachments=attachments, kind="build")


def _sse_run_response(result: dict[str, Any]) -> StreamingResponse:
    async def _sse():
        for step in result.get("trace") or []:
            yield f"event: trace\ndata: {json.dumps(step)}\n\n"
        yield f"event: final\ndata: {json.dumps(result)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(_sse(), media_type="text/event-stream")


@v1_router.post("/agents/run")
@v1_router.post("/agents/{target:path}/run")
async def v1_run_agent(target: str = directory.BUILDER, body: dict = Body(...)):
    resolved_target = target
    if target == directory.BUILDER:
        body_target = body.get("target") or body.get("agent_id") or body.get("agent")
        if body_target:
            resolved_target = str(body_target)
    _enforce_agent_allowlist(_normalize_target(resolved_target))
    message = _extract_message(body)
    attachments = _parse_attachments(body.get("attachments"))
    if not message and not attachments:
        raise HTTPException(400, "message or prompt is required")
    session_key = str(body.get("session_id") or f"run_{secrets.token_hex(6)}")
    if body.get("background"):
        return _spawn_background_run(resolved_target, message, session_key=session_key, attachments=attachments, kind="agent")
    result = await _execute_tracked(resolved_target, message, session_key=session_key, attachments=attachments, kind="agent")
    if not body.get("stream"):
        return result
    return _sse_run_response(result)


# --- Multi-Agent Workflows & Execution Run Monitoring ---------------------------------------------
def _workflow_summary(project: str) -> dict[str, Any]:
    tree = directory.project_tree(project)
    root = tree[0] if tree else None
    sub_agents = tree[1:] if len(tree) > 1 else []
    return {
        "id": project,
        "name": root["name"] if root else project,
        "agent_type": root.get("agent_type", "LlmAgent") if root else "LlmAgent",
        "description": root.get("description", "") if root else "",
        "app_name": root.get("app_name") if root else directory.app_name(project),
        "tools": root.get("tools", []) if root else [],
        "agent_count": len(tree),
        "agents": tree,
        "sub_agents": sub_agents,
    }


@v1_router.get("/workflows")
async def v1_list_workflows() -> dict[str, Any]:
    """List generated and built-in multi-agent workflows and their ADK orchestration trees."""
    _ensure_defaults_for_caller()
    key = api_keys.current_api_key()
    workflows = []
    for proj in directory.projects():
        if key is not None and not api_keys.is_agent_allowed(key, proj):
            continue
        workflows.append(_workflow_summary(proj))
    return {"workflows": workflows}


@v1_router.get("/workflows/{project}")
async def v1_get_workflow(project: str) -> dict[str, Any]:
    """Inspect a specific multi-agent workflow topology."""
    _ensure_defaults_for_caller()
    if project not in directory.projects():
        raise HTTPException(404, f"Workflow '{project}' not found")
    _enforce_agent_allowlist(project)
    return {"workflow": _workflow_summary(project)}


@v1_router.post("/workflows/{project}/run")
async def v1_run_workflow(project: str, body: dict = Body(...)):
    """Execute a multi-agent workflow (or a specific sub-agent step inside it)."""
    _ensure_defaults_for_caller()
    if project not in directory.projects():
        raise HTTPException(404, f"Workflow '{project}' not found")
    step = str(body.get("step") or body.get("sub_agent") or "").strip()
    target = step if step.startswith(f"{project}/") else (f"{project}/{step}" if step else project)
    _enforce_agent_allowlist(target)
    message = _extract_message(body)
    attachments = _parse_attachments(body.get("attachments"))
    if not message and not attachments:
        raise HTTPException(400, "message or task is required")
    session_key = str(body.get("session_id") or f"wf_{secrets.token_hex(6)}")
    if body.get("background"):
        return _spawn_background_run(target, message, session_key=session_key, attachments=attachments, kind="workflow")
    result = await _execute_tracked(target, message, session_key=session_key, attachments=attachments, kind="workflow")
    if not body.get("stream"):
        return result
    return _sse_run_response(result)


@v1_router.post("/runs")
async def v1_create_run(body: dict = Body(...)) -> dict[str, Any]:
    """Start an agent or workflow execution (asynchronous by default, or set wait=true)."""
    target = str(body.get("target") or body.get("agent_id") or body.get("workflow_id") or directory.BUILDER)
    message = _extract_message(body)
    attachments = _parse_attachments(body.get("attachments"))
    if not message and not attachments:
        raise HTTPException(400, "message or task is required")
    session_key = str(body.get("session_id") or f"run_{secrets.token_hex(6)}")
    kind = str(body.get("kind") or ("workflow" if body.get("workflow_id") else "agent"))
    if body.get("wait"):
        return await _execute_tracked(target, message, session_key=session_key, attachments=attachments, kind=kind)
    return _spawn_background_run(target, message, session_key=session_key, attachments=attachments, kind=kind)


@v1_router.get("/runs")
async def v1_list_runs(status: str | None = None, target: str | None = None, limit: int = 50) -> dict[str, Any]:
    """List execution runs for the authenticated account."""
    runs = RunRepository.list_by_user(_run_owner_id(), status=status, target=target, limit=limit)
    key = api_keys.current_api_key()
    if key is not None:
        runs = [r for r in runs if api_keys.is_agent_allowed(key, r.get("target"))]
    return {"runs": runs}


@v1_router.get("/runs/{run_id}")
async def v1_get_run(run_id: str) -> dict[str, Any]:
    """Retrieve status, trace, and result of an execution run by run_id."""
    rec = RunRepository.get(_run_owner_id(), run_id)
    if rec is None:
        raise HTTPException(404, f"Run '{run_id}' not found")
    _enforce_agent_allowlist(rec["target"])
    return rec


@v1_router.post("/runs/{run_id}/stop")
async def v1_stop_run_by_id(run_id: str) -> dict[str, Any]:
    """Cancel an active execution run by run_id."""
    from .execution_manager import manager

    rec = RunRepository.get(_run_owner_id(), run_id)
    if rec is None:
        raise HTTPException(404, f"Run '{run_id}' not found")
    _enforce_agent_allowlist(rec["target"])
    task = _active_run_tasks.get(run_id)
    if task is not None and not task.done():
        task.cancel()
    await manager.abort_execution(session_id=rec.get("session_id") or run_id)
    updated = RunRepository.mark_cancelled(run_id) or rec
    return {"status": "stopped", "run": updated}


@v1_router.post("/runs/stop")
async def v1_stop_run(body: dict = Body(default_factory=dict)) -> dict[str, Any]:
    return await studio_api.stop_run(body)


@v1_router.get("/agents/{name}/files")
async def v1_get_agent_files(name: str) -> dict[str, Any]:
    _enforce_agent_allowlist(name)
    return await studio_api.get_agent_files(name)


@v1_router.put("/agents/{name}/files")
@v1_router.post("/agents/{name}/files")
async def v1_save_agent_file(name: str, body: dict = Body(...)) -> dict[str, Any]:
    _enforce_agent_allowlist(name)
    return await studio_api.save_agent_file(name, body)


@v1_router.get("/agents/{name}/env")
async def v1_get_agent_env(name: str) -> dict[str, Any]:
    _enforce_agent_allowlist(name)
    return await studio_api.get_agent_env(name)


@v1_router.put("/agents/{name}/env")
@v1_router.post("/agents/{name}/env")
async def v1_save_agent_env(name: str, body: dict = Body(...)) -> dict[str, Any]:
    _enforce_agent_allowlist(name)
    return await studio_api.save_agent_env(name, body)


@v1_router.post("/agents/{target:path}/edit")
async def v1_edit_agent(target: str, body: dict = Body(...)) -> dict[str, Any]:
    _enforce_agent_allowlist(target)
    request = str(body.get("request") or body.get("message") or "").strip()
    if not request:
        raise HTTPException(400, "request is required")
    session_key = str(body.get("session_id") or adk_user())
    try:
        return await editor.edit_agent(target, request, session_key=session_key)
    except directory.DirectoryError as exc:
        raise HTTPException(400, str(exc)) from exc


@v1_router.post("/agents/{target:path}/edit/undo")
async def v1_undo_agent_edit(target: str) -> dict[str, Any]:
    _enforce_agent_allowlist(target)
    try:
        return await editor.undo_last_edit(target)
    except directory.DirectoryError as exc:
        raise HTTPException(400, str(exc)) from exc


@v1_router.get("/agents/{target:path}/edits")
async def v1_list_agent_edits(target: str) -> dict[str, Any]:
    _enforce_agent_allowlist(target)
    try:
        return editor.list_edits(target)
    except directory.DirectoryError as exc:
        raise HTTPException(404, str(exc)) from exc


@v1_router.delete("/agents/{target:path}")
async def v1_delete_agent(target: str) -> dict[str, Any]:
    _enforce_agent_allowlist(target)
    try:
        return await directory.delete_agent(target)
    except directory.DirectoryError as exc:
        raise HTTPException(400, str(exc)) from exc


# --- Platform Modules -----------------------------------------------------------------------------
@v1_router.get("/modules")
async def v1_list_modules() -> dict[str, Any]:
    from tectonic_runtime import get_runtime

    rt = get_runtime()
    try:
        allowed = entitlements.allowed_modules(entitlements.effective_plan_id(current_user()))
        modules = [m for m in rt.describe() if m["module"] in allowed]
    except Exception:
        modules = rt.describe()
    return {"modules": modules}


@v1_router.post("/modules/{module}/{operation}")
async def v1_invoke_module(module: str, operation: str, payload: dict = Body(default_factory=dict)) -> dict[str, Any]:
    from tectonic_runtime import CallContext, get_runtime

    rt = get_runtime()
    if module not in rt.modules:
        raise HTTPException(404, f"Unknown module '{module}'")
    try:
        allowed = entitlements.allowed_modules(entitlements.effective_plan_id(current_user()))
    except Exception:
        allowed = set(rt.modules)
    if module not in allowed:
        plan_id = entitlements.effective_plan_id(current_user())
        detail = entitlements.module_lock_hint(plan_id, module) or f"Module '{module}' is not included in your plan."
        raise HTTPException(403, {"code": "MODULE_LOCKED", "detail": detail})
    ctx_overrides = api_keys.module_call_context() or {}
    ctx = CallContext(
        agent_id=ctx_overrides.get("agent_id") or "api_client",
        tenant_id=current_user() or "default",
        role="operator",
        session_id=ctx_overrides.get("session_id") or "v1-api",
        team=ctx_overrides.get("team"),
    )
    return (await rt.invoke(module, operation, payload, ctx)).to_dict()


# --- Connectors, Images, Media & Web Search -------------------------------------------------------
@v1_router.get("/connectors/catalog")
async def v1_connectors_catalog() -> dict[str, Any]:
    from . import connectors_api

    return await connectors_api.catalog()


@v1_router.get("/connectors/connections")
async def v1_connectors_connections() -> dict[str, Any]:
    from . import connectors_api

    return await connectors_api.connections()


@v1_router.post("/connectors/connect")
async def v1_connectors_connect(body: dict = Body(...)) -> dict[str, Any]:
    from . import connectors_api

    return await connectors_api.connect(body)


@v1_router.delete("/connectors/connections/{connector}")
async def v1_connectors_disconnect(connector: str, connection: str = "default") -> dict[str, Any]:
    from . import connectors_api

    return await connectors_api.disconnect(connector, connection=connection)


@v1_router.get("/connectors/notices")
async def v1_connectors_notices(after: int = 0, project: str | None = None) -> dict[str, Any]:
    from . import connectors_api

    return await connectors_api.notices(after=after, project=project)


@v1_router.get("/images/recent")
async def v1_recent_images() -> dict[str, Any]:
    return await studio_api.recent_images()


@v1_router.post("/images/generate")
async def v1_generate_image(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.generate_image(body)


@v1_router.get("/media/images/{image_id}")
async def v1_get_image(image_id: str, download: bool = False):
    from . import media_api

    return await media_api.get_image(image_id, download=download)


@v1_router.get("/web-search/status")
async def v1_web_search_status() -> dict[str, Any]:
    return await studio_api.web_search_status()


@v1_router.put("/web-search/provider")
async def v1_web_search_choose(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.web_search_choose(body)


@v1_router.post("/web-search")
async def v1_web_search_execute(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.web_search_execute(body)


# --- Conversations, Account, Plans & Settings -----------------------------------------------------
@v1_router.get("/conversations")
async def v1_list_conversations() -> dict[str, Any]:
    return await studio_api.list_conversations()


@v1_router.get("/conversations/{conv_id}")
async def v1_get_conversation(conv_id: str) -> dict[str, Any]:
    return await studio_api.get_conversation(conv_id)


@v1_router.put("/conversations/{conv_id}")
async def v1_save_conversation(conv_id: str, body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.save_conversation(conv_id, body)


@v1_router.patch("/conversations/{conv_id}")
async def v1_rename_conversation(conv_id: str, body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.rename_conversation(conv_id, body)


@v1_router.delete("/conversations/{conv_id}")
async def v1_delete_conversation(conv_id: str) -> dict[str, Any]:
    return await studio_api.delete_conversation(conv_id)


@v1_router.get("/me")
async def v1_me() -> dict[str, Any]:
    info = await studio_api.auth_me()
    key = api_keys.current_api_key()
    return {
        **info,
        "auth_method": "api_key" if key is not None else "session_token",
        "api_key": (
            {
                "id": key["id"],
                "name": key["name"],
                "key_prefix": key["key_prefix"],
                "scopes": key.get("scopes") or ["*"],
                "allowed_agents": key.get("allowed_agents") or ["*"],
                "effective_rpm": api_keys.effective_rpm_limit(key),
            }
            if key is not None
            else None
        ),
    }


@v1_router.get("/plans")
async def v1_plans() -> dict[str, Any]:
    return await studio_api.list_plans()


@v1_router.get("/plan")
async def v1_plan() -> dict[str, Any]:
    return await studio_api.current_plan()


@v1_router.put("/plan")
async def v1_choose_plan(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.choose_plan(body)


@v1_router.get("/plan/report")
async def v1_plan_report() -> dict[str, Any]:
    return await studio_api.plan_report()


@v1_router.get("/settings")
async def v1_settings() -> dict[str, Any]:
    return await studio_api.studio_settings()


@v1_router.put("/settings/custom")
async def v1_custom_save(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.studio_custom_save(body)


@v1_router.delete("/settings/custom")
async def v1_custom_clear() -> dict[str, Any]:
    return await studio_api.studio_custom_clear()


@v1_router.post("/settings/mode")
async def v1_settings_mode(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.studio_mode(body)


@v1_router.get("/admin/models/registry")
async def v1_get_model_registry(org_id: str | None = None) -> dict[str, Any]:
    return await studio_api.get_model_registry(org_id=org_id)


@v1_router.put("/admin/models/registry")
async def v1_replace_model_registry(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.replace_model_registry(body)


@v1_router.post("/admin/models/registry")
async def v1_upsert_model_registry(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.upsert_model_registry_entry(body)


@v1_router.delete("/admin/models/registry/{model_id:path}")
async def v1_delete_model_registry(model_id: str, org_id: str | None = None) -> dict[str, Any]:
    return await studio_api.delete_model_registry_entry(model_id, org_id=org_id)


@v1_router.post("/admin/models/registry/reset")
async def v1_reset_model_registry(body: dict = Body(default_factory=dict)) -> dict[str, Any]:
    return await studio_api.reset_model_registry(body)


@v1_router.get("/admin/models/routing-logs")
async def v1_model_routing_logs(org_id: str | None = None, limit: int = 50) -> dict[str, Any]:
    return await studio_api.get_model_routing_logs(org_id=org_id, limit=limit)


@v1_router.get("/admin/org/settings")
async def v1_get_org_settings(org_id: str | None = None) -> dict[str, Any]:
    return await studio_api.get_org_settings(org_id=org_id)


@v1_router.put("/admin/org/settings")
async def v1_update_org_settings(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.update_org_settings(body)


@v1_router.get("/admin/org/members")
async def v1_list_org_members(org_id: str | None = None) -> dict[str, Any]:
    return await studio_api.list_org_members(org_id=org_id)


@v1_router.post("/admin/org/members")
async def v1_create_org_member(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.create_org_member(body)


@v1_router.patch("/admin/org/members/{user_id}")
async def v1_update_org_member(user_id: str, body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.update_org_member(user_id, body)


@v1_router.get("/admin/organizations")
async def v1_list_organizations() -> dict[str, Any]:
    return await studio_api.list_organizations()


@v1_router.post("/admin/organizations")
async def v1_create_organization(body: dict = Body(...)) -> dict[str, Any]:
    return await studio_api.create_organization(body)
