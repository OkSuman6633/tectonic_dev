"""Typed exception hierarchy and credential-safe scrubbing for the Tectonic Python SDK."""

from __future__ import annotations

import re
from typing import Any

_SECRET_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"tec_live_[A-Za-z0-9_\-]+"), "tec_live_[REDACTED]"),
    (re.compile(r"(?i)(authorization\s*[:=]\s*bearer\s+)[^\s,;\"']+"), r"\1[REDACTED]"),
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._\-]{12,}"), r"\1[REDACTED]"),
    (re.compile(r"(?i)((?:x-api-key|x-goog-api-key|api_key|password)\s*[:=]\s*[\"']?)[^\s,;&\"']+"), r"\1[REDACTED]"),
    (re.compile(r"(?i)([?&](?:api_key|token)=)[^&\s]+"), r"\1[REDACTED]"),
)


def scrub_secrets(text: str | None) -> str:
    """Mask API keys, bearer tokens, and passwords before surfacing error text."""
    if not text:
        return ""
    cleaned = str(text)
    for pattern, replacement in _SECRET_PATTERNS:
        cleaned = pattern.sub(replacement, cleaned)
    return cleaned


def mask_api_key(raw_key: str | None) -> str:
    """Return a non-recoverable display prefix for an API key."""
    if not raw_key:
        return ""
    if len(raw_key) <= 14:
        return raw_key[:4] + "..."
    return f"{raw_key[:13]}...{raw_key[-4:]}"


class TectonicError(Exception):
    """Base exception for all Tectonic SDK errors."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str | None = None,
        error_type: str | None = None,
        request_id: str | None = None,
        response_body: Any = None,
    ) -> None:
        self.message = scrub_secrets(message)
        self.status_code = status_code
        self.code = code
        self.error_type = error_type
        self.request_id = request_id
        self.response_body = response_body
        super().__init__(self.message)

    def __str__(self) -> str:
        parts = [self.message]
        meta = []
        if self.status_code is not None:
            meta.append(f"status={self.status_code}")
        if self.code:
            meta.append(f"code={self.code}")
        if self.request_id:
            meta.append(f"request_id={self.request_id}")
        if meta:
            parts.append(f"({', '.join(meta)})")
        return " ".join(parts)


class ConfigurationError(TectonicError):
    """Raised when SDK configuration (API key, base URL, or TLS settings) is invalid."""


class AuthenticationError(TectonicError):
    """Raised on HTTP 401 when the API key or credentials are invalid, expired, or revoked."""


class PermissionError(TectonicError):  # noqa: A001 - intentional public SDK name
    """Raised on HTTP 403 when the API key lacks scope or agent allowlist permission."""


class PlanLockedError(PermissionError):
    """Raised on HTTP 403 when an action is gated or expired under the account's plan."""


class NotFoundError(TectonicError):
    """Raised on HTTP 404 when an agent, workflow, run, file, or conversation does not exist."""


class ValidationError(TectonicError):
    """Raised on HTTP 400 / 413 / 422 for invalid inputs or malformed request payloads."""


class RateLimitError(TectonicError):
    """Raised on HTTP 429 when sliding-window RPM limits are exceeded."""

    def __init__(
        self,
        message: str,
        *,
        retry_after: float | None = None,
        limit: int | None = None,
        remaining: int | None = None,
        reset_at: int | None = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(message, **kwargs)
        self.retry_after = retry_after
        self.limit = limit
        self.remaining = remaining
        self.reset_at = reset_at


class ServerError(TectonicError):
    """Raised on HTTP 5xx responses from the Tectonic backend."""


class ConnectionError(TectonicError):  # noqa: A001 - intentional public SDK name
    """Raised when a network connection to the Tectonic backend fails."""


class TimeoutError(TectonicError):  # noqa: A001 - intentional public SDK name
    """Raised when a request or run polling loop exceeds the configured timeout."""


class ModuleInvocationError(TectonicError):
    """Raised when a Tectonic runtime module returns ``status='error'``."""

    def __init__(
        self,
        message: str,
        *,
        module: str,
        operation: str,
        call_id: str | None = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(message, code="module_error", **kwargs)
        self.module = module
        self.operation = operation
        self.call_id = call_id
