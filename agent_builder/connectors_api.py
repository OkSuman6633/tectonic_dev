"""HTTP API behind the Studio's **External Tools** window (and the chat's data notices).

Each data source is connected once per account, in the External Tools window; every agentic workflow of
that account then uses the connection. Credentials reach the server only through
``POST /connectors/connect`` — never through a chat message or an agent tool — are validated live
against the provider, then encrypted in the platform vault. No endpoint ever returns a secret value.

    GET    /connectors/catalog                                every data source and its credential form
    GET    /connectors/connections                            the account's connections (status, account, expiry)
    POST   /connectors/connect                                {connector, scheme, values, connection?}
    DELETE /connectors/connections/{connector}?connection=default
    GET    /connectors/notices?after=<seq>&project=<name>     data problems agents hit (not connected, failed,
                                                              no data), shown as pop-ups in the chat
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Body, HTTPException

from tectonic_runtime import CallContext, get_runtime
from tectonic_runtime.connectors import ConnectorError, all_connectors, owner_of
from tectonic_runtime.connectors.vault import clean_label

from .workspace import current_user

router = APIRouter(prefix="/connectors", tags=["connectors"])
_MAX_VALUES_BYTES = 64_000


def _module():
    return get_runtime().module("external_connectors")


def _owner() -> str:
    return owner_of(current_user())


def _ctx() -> CallContext:
    return CallContext(agent_id="studio_user", tenant_id=current_user() or "local", session_id="external-tools",
                       role="worker")


def _allowed_connectors() -> set[str]:
    """Connector names the signed-in user's plan entitles them to (fail open)."""
    try:
        from agent_builder import entitlements

        return set(entitlements.allowed_connectors(entitlements.effective_plan_id(current_user())))
    except Exception:  # pragma: no cover - entitlements unavailable
        return {cls.name for cls in all_connectors()}


@router.get("/catalog")
async def catalog() -> dict:
    allowed = _allowed_connectors()
    return {"connectors": [cls.describe() for cls in all_connectors() if cls.name in allowed]}


@router.get("/connections")
async def connections() -> dict:
    return {"connections": _module().vault.connections(_owner())}


@router.post("/connect")
async def connect(body: dict = Body(...)) -> dict:
    values = body.get("values")
    if not isinstance(values, dict):
        raise HTTPException(400, "values must be an object of credential fields")
    if len(json.dumps(values)) > _MAX_VALUES_BYTES:
        raise HTTPException(413, "credential payload too large")
    connector = str(body.get("connector") or "")
    if connector not in _allowed_connectors():
        raise HTTPException(403, {"code": "CONNECTOR_LOCKED", "detail": f"Connector '{connector}' is not included in your plan."})
    try:
        connection = clean_label(body.get("connection"))
        result = await _module().connect(owner=_owner(), connector=connector,
                                         scheme=str(body.get("scheme") or ""), values=values, connection=connection)
    except ConnectorError as exc:  # message already scrubbed of secrets
        raise HTTPException(400, {"code": exc.code, "message": str(exc)}) from None
    except ValueError as exc:
        raise HTTPException(400, {"code": "invalid_input", "message": str(exc)}) from None
    return {"status": "connected", "connection": result}


@router.delete("/connections/{connector}")
async def disconnect(connector: str, connection: str = "default") -> dict:
    result = await get_runtime().invoke("external_connectors", "disconnect",
                                        {"connector": connector, "connection": connection}, _ctx())
    if not result.ok:
        raise HTTPException(400, result.error)
    return result.data


@router.get("/notices")
async def notices(after: int = 0, project: str | None = None) -> dict:
    """Data notices newer than ``after`` (``latest`` is the cursor to send next time)."""
    module = _module()
    return {"notices": module.notices(_owner(), after_seq=after, team=project or None),
            "latest": module.latest_notice_seq()}


# --- Persistent User MCP Server Connectors (/connectors/mcp*) --------------------------------------
@router.get("/mcp")
async def list_mcp_servers() -> dict:
    """List every MCP server connected by the active account (persists until disconnected)."""
    from agent_builder import mcp_connectors

    return {"servers": mcp_connectors.list_servers(_owner())}


@router.post("/mcp/test")
async def test_mcp_server(body: dict = Body(...)) -> dict:
    """Live handshake + tool discovery test before saving an MCP server."""
    from agent_builder import mcp_connectors

    try:
        url = str(body.get("url") or "")
        command = str(body.get("command") or "")
        transport = mcp_connectors._normalize_transport(body.get("transport"), url=url, command=command)
        if transport in ("streamable_http", "sse"):
            url = mcp_connectors._validate_url(url)
            args: list[str] = []
        else:
            command, args = mcp_connectors._validate_stdio(command, body.get("args"))
        headers = mcp_connectors._clean_kv_dict(body.get("headers"), "headers")
        env = mcp_connectors._clean_kv_dict(body.get("env"), "env")
        tools = await mcp_connectors.probe_mcp_server(
            transport=transport,
            url=url,
            command=command,
            args=args,
            headers=headers,
            env=env,
        )
        return {"ok": True, "transport": transport, "tools": tools, "tool_count": len(tools)}
    except mcp_connectors.McpConnectionError as exc:
        raise HTTPException(400, {"code": "mcp_connection_failed", "message": str(exc)}) from None


@router.post("/mcp")
async def connect_mcp_server(body: dict = Body(...)) -> dict:
    """Connect and persist one MCP server (or batch-import Claude/Copilot ``mcpServers`` JSON)."""
    from agent_builder import mcp_connectors

    owner = _owner()
    config_json = body.get("config_json")
    has_batch = config_json is not None or any(k in body for k in ("mcpServers", "mcp_servers", "servers"))
    if has_batch:
        try:
            specs = mcp_connectors.parse_mcp_config_json(config_json if config_json is not None else body)
        except mcp_connectors.McpConnectionError as exc:
            raise HTTPException(400, {"code": "invalid_mcp_config", "message": str(exc)}) from None

        created: list[dict] = []
        errors: list[dict] = []
        for spec in specs:
            try:
                srv = await mcp_connectors.connect_server(
                    user_id=owner,
                    name=spec["name"],
                    transport=spec.get("transport"),
                    url=str(spec.get("url") or ""),
                    command=str(spec.get("command") or ""),
                    args=spec.get("args"),
                    headers=spec.get("headers"),
                    env=spec.get("env"),
                    verify_live=bool(body.get("verify_live", True)),
                )
                created.append(srv)
            except mcp_connectors.McpConnectionError as exc:
                errors.append({"name": spec.get("name"), "message": str(exc)})
        if not created and errors:
            raise HTTPException(400, {"code": "mcp_connection_failed", "message": errors[0]["message"], "errors": errors})
        return {"status": "connected", "servers": created, "errors": errors}

    try:
        server = await mcp_connectors.connect_server(
            user_id=owner,
            name=str(body.get("name") or ""),
            transport=body.get("transport"),
            url=str(body.get("url") or ""),
            command=str(body.get("command") or ""),
            args=body.get("args"),
            headers=body.get("headers"),
            env=body.get("env"),
            verify_live=bool(body.get("verify_live", True)),
        )
        return {"status": "connected", "server": server}
    except mcp_connectors.McpConnectionError as exc:
        raise HTTPException(400, {"code": "mcp_connection_failed", "message": str(exc)}) from None


@router.post("/mcp/{server_id}/refresh")
async def refresh_mcp_server(server_id: str) -> dict:
    """Re-verify connection and refresh discovered tools for an MCP server."""
    from agent_builder import mcp_connectors

    try:
        server = await mcp_connectors.refresh_server(_owner(), server_id)
        return {"status": "connected", "server": server}
    except mcp_connectors.McpConnectionError as exc:
        raise HTTPException(400, {"code": "mcp_connection_failed", "message": str(exc)}) from None


@router.patch("/mcp/{server_id}")
async def update_mcp_server(server_id: str, body: dict = Body(...)) -> dict:
    """Enable/disable, rename, or update endpoints/credentials for an MCP server."""
    from agent_builder import mcp_connectors

    try:
        server = await mcp_connectors.update_server(
            _owner(),
            server_id,
            name=body.get("name"),
            enabled=body.get("enabled") if "enabled" in body else None,
            url=body.get("url") if "url" in body else None,
            command=body.get("command") if "command" in body else None,
            args=body.get("args") if "args" in body else None,
            headers=body.get("headers") if "headers" in body else None,
            env=body.get("env") if "env" in body else None,
            merge_secrets=bool(body.get("merge_secrets", False)),
            remove_header_keys=body.get("remove_header_keys") if isinstance(body.get("remove_header_keys"), list) else None,
            remove_env_keys=body.get("remove_env_keys") if isinstance(body.get("remove_env_keys"), list) else None,
        )
        return {"status": "updated", "server": server}
    except mcp_connectors.McpConnectionError as exc:
        raise HTTPException(400, {"code": "mcp_connection_failed", "message": str(exc)}) from None


@router.delete("/mcp/{server_id}")
async def disconnect_mcp_server(server_id: str) -> dict:
    """Disconnect an MCP server, tear down live client session, and delete it."""
    from agent_builder import mcp_connectors

    removed = await mcp_connectors.disconnect_server(_owner(), server_id)
    if not removed:
        raise HTTPException(404, "MCP server connection not found")
    return {"disconnected": True, "id": server_id}
