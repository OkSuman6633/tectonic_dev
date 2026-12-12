"""Persistent, multi-tenant MCP (Model Context Protocol) client integration for Tectonic.

Works like Claude Code / GitHub Copilot MCP integrations:
- Supports Streamable HTTP (``streamable_http``), HTTP+SSE (``sse``), and local Stdio (``stdio``) MCP servers.
- Supports unlimited MCP servers per user, encrypted headers/env at rest in SQLite ``mcp_servers``
  (synced across restarts / Cloud Storage), and batch import from ``mcpServers`` JSON configs.
- Dynamically exposes every connected user's live MCP tools to Agent Builder and every generated
  ADK agent via :data:`tectonic_mcp_toolset` (a per-user ``BaseToolset`` backed by ADK ``MCPToolset``).
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import ipaddress
import json
import os
import re
import secrets
import shutil
import threading
import time
from typing import Any, Callable, Optional
from urllib.parse import urlparse

from google.adk.agents.readonly_context import ReadonlyContext
from google.adk.tools import ToolContext
from google.adk.tools.base_tool import BaseTool
from google.adk.tools.base_toolset import BaseToolset
from google.adk.tools.mcp_tool import (
    McpToolset,
    SseConnectionParams,
    StdioConnectionParams,
    StreamableHTTPConnectionParams,
)
from mcp.client.stdio import StdioServerParameters

from . import auth
from .db import McpServerRepository, UserRepository
from .tracing import logger
from .workspace import current_user, is_user_id

TRANSPORTS = ("streamable_http", "sse", "stdio")
TRANSPORT_ALIASES = {
    "http": "streamable_http",
    "streamable-http": "streamable_http",
    "streamablehttp": "streamable_http",
    "streamable_http": "streamable_http",
    "sse": "sse",
    "stdio": "stdio",
}

MCP_MARKER = "## Connected External MCP Servers"
_PREFIX_RE = re.compile(r"[^a-zA-Z0-9_]")
_MAX_PREFIX_LEN = 16
_PROBE_TIMEOUT_SECONDS = 25.0
_CLOSE_TIMEOUT_SECONDS = 5.0
_SAFE_ENV_KEYS = (
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "SystemRoot",
    "COMSPEC",
    "ComSpec",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "NVM_HOME",
    "NVM_SYMLINK",
    "VIRTUAL_ENV",
    "PYTHONIOENCODING",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
)


class McpConnectionError(ValueError):
    """Actionable validation or live handshake error for an MCP server."""


# --- Encryption & Redaction -----------------------------------------------------------------------
_fernet_lock = threading.Lock()
_fernet_cache: tuple[bytes, Any] | None = None


def _fernet():
    global _fernet_cache
    secret = auth._secret()
    with _fernet_lock:
        if _fernet_cache is not None and _fernet_cache[0] == secret:
            return _fernet_cache[1]
        import base64

        from cryptography.fernet import Fernet
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.kdf.hkdf import HKDF

        raw = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=b"tectonic/mcp-connectors/v1").derive(secret)
        fernet = Fernet(base64.urlsafe_b64encode(raw))
        _fernet_cache = (secret, fernet)
        return fernet


def _encrypt_dict(data: dict[str, str] | None) -> str:
    cleaned = {str(k).strip(): str(v) for k, v in (data or {}).items() if str(k).strip() and v is not None}
    if not cleaned:
        return ""
    for val in cleaned.values():
        if len(val) >= 6:
            _register_secret(val)
    return _fernet().encrypt(json.dumps(cleaned).encode("utf-8")).decode("ascii")


def _decrypt_dict(token: str | None) -> dict[str, str]:
    if not token:
        return {}
    from cryptography.fernet import InvalidToken

    try:
        raw = _fernet().decrypt(token.encode("ascii")).decode("utf-8")
        data = json.loads(raw)
        if not isinstance(data, dict):
            return {}
        out = {str(k): str(v) for k, v in data.items() if str(k).strip()}
        for val in out.values():
            if len(val) >= 6:
                _register_secret(val)
        return out
    except (InvalidToken, ValueError):
        return {}


def _register_secret(secret: str) -> None:
    try:
        from tectonic_runtime.connectors.redaction import register_secret

        register_secret(secret)
    except Exception:
        pass


def _scrub(text: str) -> str:
    try:
        from tectonic_runtime.connectors.redaction import scrub

        return str(scrub(text))
    except Exception:
        return text


def _mask_secret(value: str) -> str:
    s = str(value or "")
    if len(s) <= 4:
        return "••••"
    if len(s) <= 8:
        return s[:2] + "••••"
    return s[:4] + "••••" + s[-4:]


def _hints_for(data: dict[str, str] | None) -> dict[str, str]:
    return {str(k).strip(): _mask_secret(str(v)) for k, v in (data or {}).items() if str(k).strip()}


# --- Normalization & Validation -------------------------------------------------------------------
def normalize_owner(user_id: str | None) -> str:
    return user_id if is_user_id(user_id) else "local"


def _slug_and_prefix(name: str, existing_prefixes: set[str] | None = None) -> tuple[str, str]:
    slug_raw = _PREFIX_RE.sub("_", (name or "mcp").strip().lower()).strip("_") or "mcp"
    slug = slug_raw[:32]
    base = slug_raw[: _MAX_PREFIX_LEN - 4].strip("_") or "srv"
    prefix = f"mcp_{base}"
    taken = existing_prefixes or set()
    suffix = 2
    while prefix in taken:
        tag = f"_{suffix}"
        prefix = f"mcp_{base[: _MAX_PREFIX_LEN - 4 - len(tag)]}{tag}"
        suffix += 1
    return slug, prefix


def _normalize_transport(raw_transport: str | None, *, url: str = "", command: str = "") -> str:
    raw = (raw_transport or "").strip().lower()
    if raw in TRANSPORT_ALIASES:
        return TRANSPORT_ALIASES[raw]
    if url.strip():
        return "sse" if urlparse(url.strip()).path.rstrip("/").endswith("/sse") else "streamable_http"
    if command.strip():
        return "stdio"
    raise McpConnectionError("Select a transport ('streamable_http', 'sse', or 'stdio') and provide URL or command.")


_BLOCKED_METADATA_HOSTS = {
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
}


def _validate_url(url: str) -> str:
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise McpConnectionError(f"Invalid MCP server URL {cleaned!r}. Expected http:// or https:// endpoint.")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise McpConnectionError(f"Invalid MCP server URL {cleaned!r}: missing host.")
    if host in _BLOCKED_METADATA_HOSTS:
        raise McpConnectionError(f"Blocked MCP server host {host!r} (cloud metadata endpoints are not allowed).")
    if os.getenv("K_SERVICE") and os.getenv("TECTONIC_MCP_ALLOW_LOCALHOST", "").lower() != "true":
        if host in ("localhost", "ip6-localhost") or host.endswith(".local"):
            raise McpConnectionError(f"Blocked private/local MCP host {host!r} in hosted deployment.")
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            ip = None
        if ip is not None and (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast):
            raise McpConnectionError(f"Blocked private/loopback MCP IP {host!r} in hosted deployment.")
    return cleaned


def _validate_stdio(command: str, args: Any) -> tuple[str, list[str]]:
    if os.getenv("K_SERVICE") and os.getenv("TECTONIC_MCP_ALLOW_STDIO", "").lower() != "true":
        raise McpConnectionError(
            "Local stdio MCP servers are disabled in hosted cloud deployments; use Streamable HTTP or SSE."
        )
    cmd = (command or "").strip()
    if not cmd:
        raise McpConnectionError("Stdio MCP server requires a command (e.g. 'npx', 'uvx', 'python').")
    if isinstance(args, str):
        parsed_args = [a for a in args.strip().split() if a]
    elif isinstance(args, list):
        parsed_args = [str(a) for a in args if str(a).strip()]
    else:
        raise McpConnectionError("Stdio args must be a list of command arguments.")
    return cmd, parsed_args


def _clean_kv_dict(raw: Any, label: str) -> dict[str, str]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise McpConnectionError(f"{label} must be a JSON object of key -> value strings.")
    return {str(k).strip(): str(v) for k, v in raw.items() if str(k).strip() and v is not None}


def parse_mcp_config_json(payload: str | dict[str, Any]) -> list[dict[str, Any]]:
    """Parse Claude Code / VS Code Copilot ``mcpServers`` JSON or single-server JSON into normalized configs."""
    if isinstance(payload, str):
        try:
            data = json.loads(payload)
        except ValueError as exc:
            raise McpConnectionError(f"Invalid JSON config: {exc}") from exc
    elif isinstance(payload, dict):
        data = payload
    else:
        raise McpConnectionError("MCP config must be a JSON object.")

    servers_obj = None
    for key in ("mcpServers", "mcp_servers", "servers"):
        if isinstance(data.get(key), dict):
            servers_obj = data[key]
            break

    if servers_obj is not None:
        specs: list[dict[str, Any]] = []
        for srv_name, cfg in servers_obj.items():
            if not isinstance(cfg, dict):
                continue
            specs.append(
                {
                    "name": str(cfg.get("name") or srv_name).strip(),
                    "transport": cfg.get("transport") or cfg.get("type"),
                    "url": cfg.get("url") or cfg.get("serverUrl") or "",
                    "command": cfg.get("command") or "",
                    "args": cfg.get("args") or [],
                    "headers": cfg.get("headers") or {},
                    "env": cfg.get("env") or {},
                }
            )
        if not specs:
            raise McpConnectionError("No valid server entries found under mcpServers.")
        return specs

    # Single server object fallback
    return [
        {
            "name": str(data.get("name") or "Custom MCP").strip(),
            "transport": data.get("transport") or data.get("type"),
            "url": data.get("url") or data.get("serverUrl") or "",
            "command": data.get("command") or "",
            "args": data.get("args") or [],
            "headers": data.get("headers") or {},
            "env": data.get("env") or {},
        }
    ]


# --- ADK ConnectionParams Builder & Live Probe ----------------------------------------------------
def _build_stdio_env(user_env: dict[str, str]) -> dict[str, str]:
    merged: dict[str, str] = {}
    for key in _SAFE_ENV_KEYS:
        val = os.environ.get(key)
        if val is not None:
            merged[key] = val
    # Keep npx/npm silent on stdout so JSON-RPC stdio frames are never corrupted on cold installs.
    merged.setdefault("NPM_CONFIG_UPDATE_NOTIFIER", "false")
    merged.setdefault("NPM_CONFIG_FUND", "false")
    merged.setdefault("NPM_CONFIG_AUDIT", "false")
    merged.setdefault("NPM_CONFIG_LOGLEVEL", "silent")
    merged.update(user_env)
    return merged


def _build_connection_params(
    *,
    transport: str,
    url: str = "",
    command: str = "",
    args: list[str] | None = None,
    headers: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    timeout: float = 15.0,
):
    if transport == "streamable_http":
        return StreamableHTTPConnectionParams(
            url=url,
            headers=headers or None,
            timeout=timeout,
            sse_read_timeout=300.0,
        )
    if transport == "sse":
        return SseConnectionParams(
            url=url,
            headers=headers or None,
            timeout=timeout,
            sse_read_timeout=300.0,
        )
    if transport == "stdio":
        resolved_cmd = shutil.which(command) or command
        return StdioConnectionParams(
            server_params=StdioServerParameters(
                command=resolved_cmd,
                args=list(args or []),
                env=_build_stdio_env(env or {}),
            ),
            timeout=timeout,
        )
    raise McpConnectionError(f"Unsupported MCP transport: {transport!r}")


def _extract_tool_metadata(tools: list[BaseTool]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for tool in tools:
        decl = None
        try:
            decl = tool._get_declaration()
        except Exception:
            decl = None
        raw_name = str(getattr(tool, "name", "") or "")
        desc = str(getattr(tool, "description", "") or (getattr(decl, "description", "") if decl else "") or "")
        schema: dict[str, Any] = {}
        raw_mcp = getattr(tool, "mcp_tool", None)
        if raw_mcp is not None and isinstance(getattr(raw_mcp, "inputSchema", None), dict):
            schema = dict(raw_mcp.inputSchema)
        items.append({"name": raw_name, "description": desc[:400], "input_schema": schema})
    return items


async def probe_mcp_server(
    *,
    transport: str,
    url: str = "",
    command: str = "",
    args: list[str] | None = None,
    headers: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    tool_name_prefix: str | None = None,
    timeout: float = _PROBE_TIMEOUT_SECONDS,
) -> list[dict[str, Any]]:
    """Open a real MCP session, verify handshake & list_tools(), then close cleanly."""
    effective_timeout = max(timeout, 45.0) if transport == "stdio" else timeout
    conn_params = _build_connection_params(
        transport=transport,
        url=url,
        command=command,
        args=args,
        headers=headers,
        env=env,
        timeout=min(effective_timeout, 45.0 if transport == "stdio" else 20.0),
    )
    toolset = McpToolset(connection_params=conn_params, tool_name_prefix=tool_name_prefix or None)
    try:
        tools = await asyncio.wait_for(toolset.get_tools(), timeout=effective_timeout)
        return _extract_tool_metadata(tools)
    except asyncio.TimeoutError as exc:
        raise McpConnectionError(
            f"Timed out after {int(timeout)}s connecting to MCP server ({transport}). Check URL/command and auth."
        ) from exc
    except Exception as exc:
        msg = _scrub(str(exc).strip() or type(exc).__name__)
        raise McpConnectionError(f"Could not connect to MCP server: {msg}") from exc
    finally:
        try:
            await asyncio.wait_for(toolset.close(), timeout=_CLOSE_TIMEOUT_SECONDS)
        except Exception:
            pass


# --- Public Service & Cache Management ------------------------------------------------------------
def _public_server(record: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": record["id"],
        "user_id": record["user_id"],
        "org_id": record.get("org_id") or "default",
        "name": record["name"],
        "slug": record["slug"],
        "tool_prefix": record.get("tool_prefix") or "",
        "transport": record["transport"],
        "url": record.get("url") or "",
        "command": record.get("command") or "",
        "args": list(record.get("args") or []),
        "header_hints": dict(record.get("header_hints") or {}),
        "env_hints": dict(record.get("env_hints") or {}),
        "enabled": bool(record.get("enabled", True)),
        "status": record.get("status") or "connected",
        "last_error": record.get("last_error"),
        "tools": list(record.get("tools") or []),
        "tool_count": len(record.get("tools") or []),
        "created_at": record.get("created_at"),
        "updated_at": record.get("updated_at"),
        "last_connected_at": record.get("last_connected_at"),
    }


def list_servers(user_id: str | None) -> list[dict[str, Any]]:
    owner = normalize_owner(user_id)
    return [_public_server(r) for r in McpServerRepository.list_by_user(owner)]


async def connect_server(
    *,
    user_id: str | None,
    name: str,
    transport: str | None = None,
    url: str = "",
    command: str = "",
    args: list[str] | str | None = None,
    headers: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    verify_live: bool = True,
) -> dict[str, Any]:
    """Validate, connect to a real MCP server, discover tools, and persist until disconnected."""
    owner = normalize_owner(user_id)
    clean_name = " ".join((name or "").strip().split())[:80]
    if not clean_name:
        raise McpConnectionError("MCP server name is required.")

    clean_transport = _normalize_transport(transport, url=str(url or ""), command=str(command or ""))
    clean_url = _validate_url(url) if clean_transport in ("streamable_http", "sse") else ""
    clean_cmd, clean_args = _validate_stdio(command, args) if clean_transport == "stdio" else ("", [])
    clean_headers = _clean_kv_dict(headers, "headers")
    clean_env = _clean_kv_dict(env, "env")

    existing = McpServerRepository.list_by_user(owner)
    used_prefixes = {str(r.get("tool_prefix") or "") for r in existing if r.get("tool_prefix")}
    slug, prefix = _slug_and_prefix(clean_name, used_prefixes)

    tools: list[dict[str, Any]] = []
    if verify_live:
        tools = await probe_mcp_server(
            transport=clean_transport,
            url=clean_url,
            command=clean_cmd,
            args=clean_args,
            headers=clean_headers,
            env=clean_env,
        )

    org_id = "default"
    if owner != "local":
        user_rec = UserRepository.get_by_id(owner)
        if user_rec and user_rec.get("org_id"):
            org_id = str(user_rec["org_id"])

    rec = McpServerRepository.create(
        server_id=f"mcp_{secrets.token_hex(6)}",
        user_id=owner,
        org_id=org_id,
        name=clean_name,
        slug=slug,
        tool_prefix=prefix,
        transport=clean_transport,
        url=clean_url,
        command=clean_cmd,
        args=clean_args,
        headers_encrypted=_encrypt_dict(clean_headers),
        env_encrypted=_encrypt_dict(clean_env),
        header_hints=_hints_for(clean_headers),
        env_hints=_hints_for(clean_env),
        enabled=True,
        status="connected",
        last_error=None,
        tools=tools,
    )
    return _public_server(rec)


async def refresh_server(user_id: str | None, server_id: str) -> dict[str, Any]:
    """Re-probe an existing MCP server and refresh its live tool catalog."""
    owner = normalize_owner(user_id)
    rec = McpServerRepository.get(owner, server_id)
    if rec is None:
        raise McpConnectionError("MCP server connection not found.")

    headers = _decrypt_dict(rec.get("headers_encrypted"))
    env = _decrypt_dict(rec.get("env_encrypted"))
    await tectonic_mcp_toolset.evict_server(server_id)
    try:
        tools = await probe_mcp_server(
            transport=rec["transport"],
            url=rec.get("url") or "",
            command=rec.get("command") or "",
            args=list(rec.get("args") or []),
            headers=headers,
            env=env,
        )
        updated = McpServerRepository.update(
            owner,
            server_id,
            status="connected",
            last_error=None,
            tools=tools,
            touch_connected_at=True,
        )
        return _public_server(updated or rec)
    except McpConnectionError as exc:
        updated = McpServerRepository.update(
            owner,
            server_id,
            status="error",
            last_error=str(exc),
        )
        raise exc


async def update_server(
    user_id: str | None,
    server_id: str,
    *,
    name: str | None = None,
    enabled: bool | None = None,
    url: str | None = None,
    command: str | None = None,
    args: list[str] | str | None = None,
    headers: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    merge_secrets: bool = False,
    remove_header_keys: list[str] | None = None,
    remove_env_keys: list[str] | None = None,
) -> dict[str, Any]:
    owner = normalize_owner(user_id)
    rec = McpServerRepository.get(owner, server_id)
    if rec is None:
        raise McpConnectionError("MCP server connection not found.")

    await tectonic_mcp_toolset.evict_server(server_id)

    new_url = _validate_url(url) if url is not None and rec["transport"] in ("streamable_http", "sse") else None
    new_cmd: str | None = None
    new_args: list[str] | None = None
    if rec["transport"] == "stdio" and (command is not None or args is not None):
        new_cmd, new_args = _validate_stdio(
            command if command is not None else rec.get("command") or "",
            args if args is not None else rec.get("args") or [],
        )

    existing_hdrs = _decrypt_dict(rec.get("headers_encrypted"))
    existing_env = _decrypt_dict(rec.get("env_encrypted"))

    hdr_enc: str | None = None
    hdr_hints: dict[str, str] | None = None
    next_hdrs = dict(existing_hdrs)
    if headers is not None or remove_header_keys:
        clean_hdrs = _clean_kv_dict(headers, "headers") if headers is not None else {}
        if merge_secrets or headers is None:
            for rk in remove_header_keys or []:
                next_hdrs.pop(str(rk).strip(), None)
            next_hdrs.update(clean_hdrs)
        else:
            next_hdrs = clean_hdrs
        hdr_enc = _encrypt_dict(next_hdrs)
        hdr_hints = _hints_for(next_hdrs)

    env_enc: str | None = None
    env_hints: dict[str, str] | None = None
    next_env = dict(existing_env)
    if env is not None or remove_env_keys:
        clean_env = _clean_kv_dict(env, "env") if env is not None else {}
        if merge_secrets or env is None:
            for rk in remove_env_keys or []:
                next_env.pop(str(rk).strip(), None)
            next_env.update(clean_env)
        else:
            next_env = clean_env
        env_enc = _encrypt_dict(next_env)
        env_hints = _hints_for(next_env)

    needs_probe = bool(
        enabled is True
        or url is not None
        or command is not None
        or args is not None
        or headers is not None
        or env is not None
        or remove_header_keys
        or remove_env_keys
    )
    probed_tools: list[dict[str, Any]] | None = None
    if needs_probe:
        probed_tools = await probe_mcp_server(
            transport=rec["transport"],
            url=new_url if new_url is not None else (rec.get("url") or ""),
            command=new_cmd if new_cmd is not None else (rec.get("command") or ""),
            args=new_args if new_args is not None else list(rec.get("args") or []),
            headers=next_hdrs,
            env=next_env,
        )

    status_val: str | None = None
    if enabled is False:
        status_val = "paused"
    elif needs_probe:
        status_val = "connected"

    updated = McpServerRepository.update(
        owner,
        server_id,
        name=name,
        enabled=enabled,
        status=status_val,
        last_error=None if needs_probe else ...,
        tools=probed_tools,
        touch_connected_at=needs_probe,
        url=new_url,
        command=new_cmd,
        args=new_args,
        headers_encrypted=hdr_enc,
        env_encrypted=env_enc,
        header_hints=hdr_hints,
        env_hints=env_hints,
    )
    if updated is None:
        raise McpConnectionError("MCP server connection not found.")
    return _public_server(updated)


async def disconnect_server(user_id: str | None, server_id: str) -> bool:
    owner = normalize_owner(user_id)
    await tectonic_mcp_toolset.evict_server(server_id)
    return McpServerRepository.delete(owner, server_id)


# --- Dynamic Per-User ADK Toolset ----------------------------------------------------------------
def _trim_tool_name(name: str) -> str:
    cleaned = _PREFIX_RE.sub("_", name or "tool")
    if not cleaned or not (cleaned[0].isalpha() or cleaned[0] == "_"):
        cleaned = f"t_{cleaned}"
    return cleaned[:64]


def _prefix_tool(tool: BaseTool, prefix: str) -> BaseTool:
    if not prefix:
        return tool
    prefixed_name = _trim_tool_name(f"{prefix}_{tool.name}")
    tool_copy = copy.copy(tool)
    tool_copy.name = prefixed_name
    orig_decl: Callable[[], Any] = tool._get_declaration

    def _prefixed_decl():
        decl = orig_decl()
        if decl is not None:
            decl = decl.model_copy(update={"name": prefixed_name}) if hasattr(decl, "model_copy") else decl
            if getattr(decl, "name", None) != prefixed_name:
                decl.name = prefixed_name
        return decl

    tool_copy._get_declaration = _prefixed_decl  # type: ignore[method-assign]
    return tool_copy


def _config_hash(rec: dict[str, Any]) -> str:
    sig = json.dumps(
        {
            "t": rec.get("transport"),
            "u": rec.get("url"),
            "c": rec.get("command"),
            "a": rec.get("args"),
            "he": rec.get("headers_encrypted"),
            "ee": rec.get("env_encrypted"),
            "p": rec.get("tool_prefix"),
        },
        sort_keys=True,
    )
    return hashlib.sha256(sig.encode("utf-8")).hexdigest()[:16]


class TectonicUserMcpToolset(BaseToolset):
    """Dynamic ADK toolset resolving all enabled MCP servers of the current Tectonic user."""

    def __init__(self) -> None:
        super().__init__()
        self._use_invocation_cache = False
        self._cache_lock = threading.Lock()
        # (server_id, config_hash, loop_id) -> MCPToolset
        self._toolsets: dict[tuple[str, str, int], McpToolset] = {}

    @staticmethod
    def _resolve_owner(readonly_context: Optional[ReadonlyContext]) -> str:
        ctx_uid = getattr(readonly_context, "user_id", None) if readonly_context is not None else None
        if is_user_id(ctx_uid):
            return ctx_uid  # type: ignore[return-value]
        return normalize_owner(current_user())

    async def _toolset_for(self, rec: dict[str, Any]) -> McpToolset:
        loop_id = id(asyncio.get_running_loop())
        chash = _config_hash(rec)
        cache_key = (rec["id"], chash, loop_id)
        with self._cache_lock:
            existing = self._toolsets.get(cache_key)
        if existing is not None:
            return existing

        headers = _decrypt_dict(rec.get("headers_encrypted"))
        env = _decrypt_dict(rec.get("env_encrypted"))
        conn_params = _build_connection_params(
            transport=rec["transport"],
            url=rec.get("url") or "",
            command=rec.get("command") or "",
            args=list(rec.get("args") or []),
            headers=headers,
            env=env,
            timeout=15.0,
        )
        created = McpToolset(connection_params=conn_params)
        with self._cache_lock:
            existing = self._toolsets.get(cache_key)
            if existing is not None:
                # Another coroutine created it concurrently; prefer existing
                asyncio.create_task(self._safe_close(created))
                return existing
            self._toolsets[cache_key] = created
        return created

    @staticmethod
    async def _safe_close(ts: McpToolset) -> None:
        try:
            await asyncio.wait_for(ts.close(), timeout=_CLOSE_TIMEOUT_SECONDS)
        except Exception:
            pass

    async def evict_server(self, server_id: str) -> None:
        to_close: list[McpToolset] = []
        loop_id = id(asyncio.get_running_loop())
        with self._cache_lock:
            keys = [k for k in self._toolsets if k[0] == server_id]
            for k in keys:
                ts = self._toolsets.pop(k)
                if k[2] == loop_id:
                    to_close.append(ts)
        for ts in to_close:
            await self._safe_close(ts)

    async def close(self) -> None:
        try:
            loop_id = id(asyncio.get_running_loop())
        except RuntimeError:
            loop_id = None
        to_close: list[McpToolset] = []
        with self._cache_lock:
            if loop_id is None:
                to_close = list(self._toolsets.values())
                self._toolsets.clear()
            else:
                keys = [k for k in self._toolsets if k[2] == loop_id]
                for k in keys:
                    to_close.append(self._toolsets.pop(k))
        for ts in to_close:
            await self._safe_close(ts)

    async def get_tools(self, readonly_context: Optional[ReadonlyContext] = None) -> list[BaseTool]:
        owner = self._resolve_owner(readonly_context)
        try:
            servers = [r for r in McpServerRepository.list_by_user(owner) if r.get("enabled", True)]
        except Exception as exc:
            logger.debug("MCP registry lookup skipped: %s", exc)
            return []

        if not servers:
            return []

        resolved: list[BaseTool] = []
        seen_names: set[str] = set()

        for rec in servers:
            try:
                ts = await self._toolset_for(rec)
                raw_tools = await asyncio.wait_for(ts.get_tools(readonly_context), timeout=20.0)
                prefix = str(rec.get("tool_prefix") or f"mcp_{rec.get('slug', 'srv')}")
                for tool in raw_tools:
                    wrapped = _prefix_tool(tool, prefix)
                    if wrapped.name in seen_names:
                        continue
                    seen_names.add(wrapped.name)
                    resolved.append(wrapped)
                # Keep discovered catalog synced when recovered
                if rec.get("status") != "connected":
                    McpServerRepository.update(
                        owner,
                        rec["id"],
                        status="connected",
                        last_error=None,
                        tools=_extract_tool_metadata(raw_tools),
                        touch_connected_at=True,
                    )
            except Exception as exc:
                safe_err = _scrub(str(exc))
                logger.warning("MCP server '%s' (%s) unavailable during get_tools: %s", rec.get("name"), rec.get("id"), safe_err)
                try:
                    McpServerRepository.update(owner, rec["id"], status="error", last_error=safe_err[:300])
                except Exception:
                    pass
                continue

        return resolved

    async def process_llm_request(self, *, tool_context: ToolContext, llm_request: Any) -> None:
        owner = self._resolve_owner(tool_context)
        try:
            servers = [
                r
                for r in McpServerRepository.list_by_user(owner)
                if r.get("enabled", True) and r.get("status") != "paused"
            ]
        except Exception:
            servers = []
        if not servers:
            return
        existing = str(getattr(getattr(llm_request, "config", None), "system_instruction", "") or "")
        if MCP_MARKER in existing:
            return
        summary = "; ".join(
            f"{s['name']} (tools prefixed `{s.get('tool_prefix')}_*`)"
            for s in servers
        )
        note = (
            f"\n\n{MCP_MARKER}\n"
            f"The user has connected live MCP server(s) in External Tools: {summary}. "
            "Use those tools directly whenever the user's request involves those external systems, repositories, files, or services."
        )
        llm_request.append_instructions([note])


tectonic_mcp_toolset = TectonicUserMcpToolset()


_BUILTIN_SEARCH_AGENTS = frozenset({"google_search_agent", "vertex_ai_search_agent"})


def _is_builtin_only_agent(agent: Any, tools: list[Any]) -> bool:
    """Internal ADK search-grounding wrappers must not mix client function declarations."""
    if str(getattr(agent, "name", "") or "") in _BUILTIN_SEARCH_AGENTS:
        return True
    try:
        from google.adk.tools.google_search_tool import GoogleSearchTool
    except ImportError:
        GoogleSearchTool = ()  # type: ignore[assignment]
    return any(
        GoogleSearchTool and isinstance(t, GoogleSearchTool) and not getattr(t, "bypass_multi_tools_limit", False)
        for t in tools
    )


def bind_mcp_toolset(agent: Any, _seen: set[int] | None = None) -> int:
    """Ensure ``tectonic_mcp_toolset`` is attached to ``agent`` and all sub-agents / AgentTools."""
    from google.adk.agents import LlmAgent
    from google.adk.tools.agent_tool import AgentTool

    seen = _seen if _seen is not None else set()
    if agent is None or id(agent) in seen:
        return 0
    seen.add(id(agent))
    changed = 0
    if isinstance(agent, LlmAgent):
        tools = list(getattr(agent, "tools", None) or [])
        if not _is_builtin_only_agent(agent, tools) and tectonic_mcp_toolset not in tools:
            tools.append(tectonic_mcp_toolset)
            agent.tools = tools
            changed += 1
    for sub in getattr(agent, "sub_agents", None) or []:
        changed += bind_mcp_toolset(sub, seen)
    for tool in getattr(agent, "tools", None) or []:
        if isinstance(tool, AgentTool):
            changed += bind_mcp_toolset(tool.agent, seen)
    return changed
