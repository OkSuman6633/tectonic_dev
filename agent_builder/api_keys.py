"""API Key lifecycle, password verification, scope enforcement, and sliding-window rate limiting.

Keys use the prefix ``tec_live_`` and are stored as HMAC-SHA256 digests in SQLite ``tectonic.db``
(synced to Cloud Storage via ``cloud_storage``). Plaintext keys are shown once at creation or
rotation, never stored or recoverable afterward. Generating or rotating a key strictly requires
password verification against ``username``, ``email``, or ``user_id``.
"""

from __future__ import annotations

import hashlib
import hmac
import math
import secrets
import threading
import time
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, Iterator

from . import auth, entitlements
from .db import ApiKeyRepository, ApiUsageRepository, UserRepository

KEY_PREFIX = "tec_live_"
KEY_HASH_DOMAIN = "tectonic-api-key-v1:"

ALL_SCOPES: tuple[str, ...] = (
    "*",
    "agents:read",
    "agents:run",
    "agents:write",
    "modules:read",
    "modules:invoke",
    "conversations:read",
    "conversations:write",
    "connectors:read",
    "connectors:write",
    "media:read",
    "media:write",
    "settings:read",
    "settings:write",
    "keys:manage",
)

SCOPE_PRESETS: dict[str, list[str]] = {
    "full": ["*"],
    "runner": ["agents:read", "agents:run", "conversations:read", "conversations:write", "media:read", "modules:read"],
    "modules": ["modules:read", "modules:invoke", "media:read"],
    "readonly": ["agents:read", "modules:read", "conversations:read", "connectors:read", "media:read", "settings:read"],
}

PLAN_DEFAULT_RPM: dict[str, int] = {
    "starter": 60,
    "pro": 180,
    "business": 600,
    "enterprise": 2000,
}

_current_api_key: ContextVar[dict[str, Any] | None] = ContextVar("tectonic_api_key", default=None)
_module_call_context: ContextVar[dict[str, str | None] | None] = ContextVar("tectonic_module_call_ctx", default=None)
_rate_lock = threading.Lock()
_rate_buckets: dict[str, deque[float]] = {}


class ApiKeyError(ValueError):
    """Invalid API key operation or validation failure."""


class ApiKeyAuthError(PermissionError):
    """Credential verification failed during key generation or rotation."""


def is_api_key(token: str | None) -> bool:
    return isinstance(token, str) and token.startswith(KEY_PREFIX)


def current_api_key() -> dict[str, Any] | None:
    return _current_api_key.get()


@contextmanager
def as_api_key(key_record: dict[str, Any] | None) -> Iterator[None]:
    tok = _current_api_key.set(key_record)
    try:
        yield
    finally:
        _current_api_key.reset(tok)


def module_call_context() -> dict[str, str | None] | None:
    return _module_call_context.get()


@contextmanager
def as_module_call_context(ctx: dict[str, str | None] | None) -> Iterator[None]:
    tok = _module_call_context.set(ctx)
    try:
        yield
    finally:
        _module_call_context.reset(tok)


def hash_api_key(raw_key: str) -> str:
    secret = auth._secret()
    payload = f"{KEY_HASH_DOMAIN}{raw_key}".encode("utf-8")
    return hmac.new(secret, payload, hashlib.sha256).hexdigest()


def _display_prefix(raw_key: str) -> str:
    return f"{raw_key[:13]}...{raw_key[-4:]}"


def _verify_credentials(identifier: str, password: str, *, expected_user_id: str | None = None) -> dict[str, Any]:
    """Authenticate by username, email, or exact user_id (`u_...`) + password."""
    clean_id = (identifier or "").strip()
    if not clean_id or not password:
        raise ApiKeyAuthError("User ID / username and password are required to generate or rotate an API key.")

    # Resolve exact user_id lookup cleanly into username so auth.login() brute-force & bcrypt logic applies.
    login_ident = clean_id
    by_id = UserRepository.get_by_id(clean_id)
    if by_id is not None:
        login_ident = by_id["username"]

    try:
        user = auth.login(login_ident, password)
    except auth.AuthError as exc:
        raise ApiKeyAuthError(str(exc)) from exc

    if expected_user_id and user["id"] != expected_user_id:
        raise ApiKeyAuthError("Credentials do not match the signed-in account.")
    return user


def _validate_scopes(scopes: list[str] | None) -> list[str]:
    if not scopes:
        return ["*"]
    cleaned = []
    valid = set(ALL_SCOPES)
    for item in scopes:
        s = str(item or "").strip()
        if not s:
            continue
        if s not in valid:
            raise ApiKeyError(f"Unknown scope '{s}'.")
        if s not in cleaned:
            cleaned.append(s)
    return cleaned or ["*"]


def _validate_allowed_agents(allowed_agents: list[str] | None) -> list[str]:
    if not allowed_agents:
        return ["*"]
    cleaned = []
    for item in allowed_agents:
        a = str(item or "").strip()
        if a and a not in cleaned:
            cleaned.append(a)
    return cleaned or ["*"]


def _public_key(record: dict[str, Any]) -> dict[str, Any]:
    now = time.time()
    status = record.get("status", "active")
    expires_at = record.get("expires_at")
    if status == "active" and expires_at is not None and now >= float(expires_at):
        status = "expired"
    return {
        "id": record["id"],
        "user_id": record["user_id"],
        "name": record["name"],
        "key_prefix": record["key_prefix"],
        "scopes": list(record.get("scopes") or ["*"]),
        "allowed_agents": list(record.get("allowed_agents") or ["*"]),
        "rate_limit_rpm": record.get("rate_limit_rpm"),
        "effective_rpm": effective_rpm_limit(record),
        "status": status,
        "expires_at": expires_at,
        "last_used_at": record.get("last_used_at"),
        "last_used_ip": record.get("last_used_ip"),
        "total_requests": int(record.get("total_requests") or 0),
        "total_tokens": int(record.get("total_tokens") or 0),
        "created_at": record.get("created_at"),
        "updated_at": record.get("updated_at"),
        "revoked_at": record.get("revoked_at"),
    }


def _register_secret(raw_key: str) -> None:
    try:
        from tectonic_runtime.connectors import redaction

        redaction.register_secret(raw_key)
    except Exception:
        pass


def create_key(
    *,
    identifier: str,
    password: str,
    name: str,
    scopes: list[str] | None = None,
    allowed_agents: list[str] | None = None,
    rate_limit_rpm: int | None = None,
    expires_in_days: int | None = None,
    expected_user_id: str | None = None,
) -> dict[str, Any]:
    """Verify user credentials and mint a new ``tec_live_`` API key."""
    user = _verify_credentials(identifier, password, expected_user_id=expected_user_id)
    clean_name = " ".join((name or "").strip().split())[:80]
    if not clean_name:
        raise ApiKeyError("Key name is required.")

    clean_scopes = _validate_scopes(scopes)
    clean_agents = _validate_allowed_agents(allowed_agents)

    clean_rpm: int | None = None
    if rate_limit_rpm is not None:
        clean_rpm = int(rate_limit_rpm)
        if clean_rpm < 1 or clean_rpm > 10_000:
            raise ApiKeyError("rate_limit_rpm must be between 1 and 10000.")

    expires_at: float | None = None
    if expires_in_days is not None:
        days = int(expires_in_days)
        if days < 1 or days > 3650:
            raise ApiKeyError("expires_in_days must be between 1 and 3650.")
        expires_at = time.time() + days * 86400

    raw_key = f"{KEY_PREFIX}{secrets.token_urlsafe(24)}"
    key_id = f"key_{secrets.token_hex(8)}"
    record = ApiKeyRepository.create(
        key_id=key_id,
        user_id=user["id"],
        name=clean_name,
        key_prefix=_display_prefix(raw_key),
        key_hash=hash_api_key(raw_key),
        scopes=clean_scopes,
        allowed_agents=clean_agents,
        rate_limit_rpm=clean_rpm,
        expires_at=expires_at,
    )
    _register_secret(raw_key)
    return {"key": raw_key, "api_key": _public_key(record), "user": user}


def list_keys(user_id: str) -> list[dict[str, Any]]:
    return [_public_key(r) for r in ApiKeyRepository.list_by_user(user_id)]


def update_key(
    user_id: str,
    key_id: str,
    *,
    name: str | None = None,
    scopes: list[str] | None = None,
    allowed_agents: list[str] | None = None,
    rate_limit_rpm: int | None = ...,  # type: ignore[assignment]
    expires_in_days: int | None = ...,  # type: ignore[assignment]
) -> dict[str, Any] | None:
    clean_name = None
    if name is not None:
        clean_name = " ".join(name.strip().split())[:80]
        if not clean_name:
            raise ApiKeyError("Key name cannot be empty.")

    clean_scopes = _validate_scopes(scopes) if scopes is not None else None
    clean_agents = _validate_allowed_agents(allowed_agents) if allowed_agents is not None else None

    clear_rpm = False
    new_rpm: int | None = None
    if rate_limit_rpm is not ...:
        if rate_limit_rpm is None:
            clear_rpm = True
        else:
            new_rpm = int(rate_limit_rpm)
            if new_rpm < 1 or new_rpm > 10_000:
                raise ApiKeyError("rate_limit_rpm must be between 1 and 10000.")

    clear_exp = False
    new_exp: float | None = None
    if expires_in_days is not ...:
        if expires_in_days is None:
            clear_exp = True
        else:
            days = int(expires_in_days)
            if days < 1 or days > 3650:
                raise ApiKeyError("expires_in_days must be between 1 and 3650.")
            new_exp = time.time() + days * 86400

    updated = ApiKeyRepository.update(
        user_id,
        key_id,
        name=clean_name,
        scopes=clean_scopes,
        allowed_agents=clean_agents,
        rate_limit_rpm=new_rpm,
        clear_rate_limit=clear_rpm,
        expires_at=new_exp,
        clear_expires_at=clear_exp,
    )
    return _public_key(updated) if updated else None


def rotate_key(
    *,
    key_id: str,
    identifier: str,
    password: str,
    grace_seconds: int = 0,
    expected_user_id: str | None = None,
) -> dict[str, Any]:
    """Password-verified key rotation with optional overlap grace period."""
    user = _verify_credentials(identifier, password, expected_user_id=expected_user_id)
    existing = ApiKeyRepository.get(user["id"], key_id)
    if existing is None:
        raise ApiKeyError("API key not found.")

    grace = max(0, min(7 * 86400, int(grace_seconds or 0)))
    raw_key = f"{KEY_PREFIX}{secrets.token_urlsafe(24)}"
    new_id = f"key_{secrets.token_hex(8)}"
    new_record = ApiKeyRepository.create(
        key_id=new_id,
        user_id=user["id"],
        name=existing["name"],
        key_prefix=_display_prefix(raw_key),
        key_hash=hash_api_key(raw_key),
        scopes=existing.get("scopes") or ["*"],
        allowed_agents=existing.get("allowed_agents") or ["*"],
        rate_limit_rpm=existing.get("rate_limit_rpm"),
        expires_at=existing.get("expires_at"),
    )
    _register_secret(raw_key)

    grace_until = (time.time() + grace) if grace > 0 else None
    retired = ApiKeyRepository.revoke(user["id"], key_id, grace_until=grace_until)
    return {
        "key": raw_key,
        "api_key": _public_key(new_record),
        "rotated_from": _public_key(retired) if retired else None,
        "grace_seconds": grace,
    }


def revoke_key(user_id: str, key_id: str) -> dict[str, Any] | None:
    revoked = ApiKeyRepository.revoke(user_id, key_id)
    return _public_key(revoked) if revoked else None


def authenticate_key(raw_key: str | None) -> dict[str, Any] | None:
    """Validate raw ``tec_live_`` key -> public key record if active & non-expired, else None."""
    if not is_api_key(raw_key):
        return None
    record = ApiKeyRepository.get_by_hash(hash_api_key(raw_key))  # type: ignore[arg-type]
    if record is None:
        return None
    if record.get("status") != "active":
        return None
    exp = record.get("expires_at")
    if exp is not None and time.time() >= float(exp):
        return None
    _register_secret(raw_key)  # type: ignore[arg-type]
    return record


def effective_rpm_limit(record: dict[str, Any]) -> int:
    user_id = record.get("user_id")
    try:
        plan_id = entitlements.effective_plan_id(user_id)
    except Exception:
        plan_id = "starter"
    plan_rpm = PLAN_DEFAULT_RPM.get(plan_id, 20)
    custom = record.get("rate_limit_rpm")
    if custom is None:
        return plan_rpm
    return max(1, min(int(custom), plan_rpm))


def check_rate_limit(record: dict[str, Any]) -> tuple[bool, dict[str, str], int]:
    """Sliding 60-second window RPM rate limiter for one API key."""
    limit = effective_rpm_limit(record)
    now = time.time()
    window_start = now - 60.0
    key_id = record["id"]

    with _rate_lock:
        bucket = _rate_buckets.setdefault(key_id, deque())
        while bucket and bucket[0] <= window_start:
            bucket.popleft()
        count = len(bucket)
        if count >= limit:
            reset_in = max(1, math.ceil((bucket[0] + 60.0) - now))
            headers = {
                "X-RateLimit-Limit": str(limit),
                "X-RateLimit-Remaining": "0",
                "X-RateLimit-Reset": str(int(now + reset_in)),
                "Retry-After": str(reset_in),
            }
            return False, headers, reset_in

        bucket.append(now)
        remaining = max(0, limit - len(bucket))
        oldest = bucket[0] if bucket else now
        reset_at = int(oldest + 60.0)
        headers = {
            "X-RateLimit-Limit": str(limit),
            "X-RateLimit-Remaining": str(remaining),
            "X-RateLimit-Reset": str(reset_at),
        }
        return True, headers, 0


def reset_rate_limiter_for_tests() -> None:
    with _rate_lock:
        _rate_buckets.clear()


def required_scope_for(method: str, path: str) -> str:
    """Map an HTTP/WebSocket method + path to its required permission scope."""
    m = (method or "GET").upper()
    p = path or "/"

    # Developer API v1 surface
    if p.startswith("/v1/keys"):
        return "keys:manage"
    if p.startswith("/v1/usage"):
        return "keys:manage"
    if p == "/v1/health":
        return "agents:read"
    if p == "/v1/chat/completions":
        return "agents:run"
    if p in ("/v1/models", "/v1/agents", "/v1/agents/discover") or p.startswith("/v1/agents/inspect") or (
        p.startswith("/v1/agents/") and m == "GET"
    ):
        return "agents:read"
    if p == "/v1/agents/run" or (p.startswith("/v1/agents/") and (p.endswith("/run") or p.endswith("/stop"))):
        return "agents:run"
    if p.startswith("/v1/workflows"):
        return "agents:read" if m == "GET" else "agents:run"
    if p.startswith("/v1/runs"):
        return "agents:read" if m == "GET" else "agents:run"
    if p == "/v1/agents/build":
        return "agents:write"
    if p.startswith("/v1/agents/") and m in ("POST", "PUT", "PATCH", "DELETE"):
        return "agents:write"
    if p.startswith("/v1/modules"):
        return "modules:read" if m == "GET" else "modules:invoke"
    if p.startswith("/v1/conversations"):
        return "conversations:read" if m == "GET" else "conversations:write"
    if p.startswith("/v1/connectors"):
        return "connectors:read" if m == "GET" else "connectors:write"
    if p.startswith("/v1/images") or p.startswith("/v1/media"):
        return "media:read" if m == "GET" else "media:write"
    if p.startswith("/v1/web-search"):
        return "modules:read" if m == "GET" else "modules:invoke"
    if p.startswith("/v1/me") or p.startswith("/v1/plan") or p.startswith("/v1/settings"):
        return "settings:read" if m == "GET" else "settings:write"

    # Existing Studio / ADK / Module / Directory / Connector routes
    if p.startswith("/api/keys") or p.startswith("/api/usage"):
        return "keys:manage"
    if p in ("/run", "/run_sse", "/directory/chat", "/api/run/stop", "/run/abort"):
        return "agents:run"
    if p.startswith("/apps/") or p == "/list-apps":
        return "agents:run" if m == "POST" else "agents:read"
    if p.startswith("/directory/edit") or (p.startswith("/directory/agents") and m == "DELETE"):
        return "agents:write"
    if p.startswith("/directory/agents") or p.startswith("/ws/"):
        return "agents:read"
    if p.startswith("/api/system/agents"):
        return "agents:read" if m == "GET" else "agents:write"
    if p.startswith("/modules"):
        return "modules:read" if m == "GET" else "modules:invoke"
    if p.startswith("/api/conversations"):
        return "conversations:read" if m == "GET" else "conversations:write"
    if p.startswith("/connectors"):
        return "connectors:read" if m == "GET" else "connectors:write"
    if p.startswith("/media/") or p.startswith("/api/images"):
        return "media:read" if m == "GET" else "media:write"
    if p.startswith("/api/web-search"):
        return "modules:read" if m == "GET" else "modules:invoke"
    if p in ("/auth/me",) or p.startswith("/api/plan") or p.startswith("/studio") or p.startswith("/api/env"):
        return "settings:read" if m == "GET" else "settings:write"

    return "agents:read"


def has_scope(record: dict[str, Any], scope: str) -> bool:
    scopes = set(record.get("scopes") or [])
    if "*" in scopes or scope in scopes:
        return True
    # Write scopes imply read on the same resource family.
    family = scope.split(":")[0]
    if scope.endswith(":read") and (f"{family}:write" in scopes or f"{family}:invoke" in scopes or f"{family}:run" in scopes):
        return True
    return False


def is_agent_allowed(record: dict[str, Any], target_agent: str | None) -> bool:
    if not target_agent:
        return True
    allowed = set(record.get("allowed_agents") or ["*"])
    if "*" in allowed:
        return True
    clean = str(target_agent).strip()
    if clean.startswith("tectonic/"):
        clean = clean[len("tectonic/"):]
    root_name = clean.split("/", 1)[0]
    if clean.startswith("generated_agents."):
        parts = clean.split(".")
        if len(parts) == 4:
            root_name = parts[2]
    return clean in allowed or root_name in allowed
