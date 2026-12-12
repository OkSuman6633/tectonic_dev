"""Shared HTTP/SSE transport, authentication, TLS validation, retries, and error mapping."""

from __future__ import annotations

import asyncio
import json
import os
import time
from typing import Any, AsyncIterator, Iterator, Literal
from urllib.parse import urlparse

import httpx

from .exceptions import (
    AuthenticationError,
    ConfigurationError,
    ConnectionError,
    ModuleInvocationError,
    NotFoundError,
    PermissionError,
    PlanLockedError,
    RateLimitError,
    ServerError,
    TectonicError,
    TimeoutError,
    ValidationError,
    mask_api_key,
    scrub_secrets,
)
from .types import ModuleResult, StreamEvent

DEFAULT_BASE_URL = "http://127.0.0.1:8000"
AuthHeaderStyle = Literal["bearer", "x-api-key", "x-goog-api-key"]
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "testserver"})
_RETRYABLE_STATUS = frozenset({429, 502, 503, 504})
_PLAN_LOCK_CODES = frozenset({"PLAN_EXPIRED", "plan_expired", "MODULE_LOCKED", "CONNECTOR_LOCKED", "AGENT_LIMIT_EXCEEDED"})


def normalize_base_url(base_url: str | None, *, allow_insecure_http: bool = False) -> str:
    """Validate and normalize the Tectonic backend URL (enforcing HTTPS for non-local hosts)."""
    raw = (base_url or os.getenv("TECTONIC_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
    if raw.endswith("/v1"):
        raw = raw[:-3].rstrip("/")
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ConfigurationError(f"Invalid Tectonic base_url: {raw!r}")
    hostname = (parsed.hostname or "").lower()
    if parsed.scheme == "http" and hostname not in _LOCAL_HOSTS and not allow_insecure_http:
        raise ConfigurationError(
            "HTTPS is required for non-local Tectonic backends. Pass an https:// base_url "
            "or set allow_insecure_http=True only for trusted private networks."
        )
    return raw


def resolve_api_key(api_key: str | None, *, required: bool = True) -> str | None:
    """Resolve API key from explicit argument or TECTONIC_API_KEY env var."""
    key = (api_key if api_key is not None else os.getenv("TECTONIC_API_KEY", "")).strip() or None
    if required and not key:
        raise ConfigurationError(
            "A Tectonic API key is required. Pass api_key='tec_live_...' or set the TECTONIC_API_KEY environment variable."
        )
    return key


def auth_headers(api_key: str | None, style: AuthHeaderStyle = "bearer") -> dict[str, str]:
    if not api_key:
        return {}
    if style == "x-api-key":
        return {"x-api-key": api_key}
    if style == "x-goog-api-key":
        return {"x-goog-api-key": api_key}
    if style == "bearer":
        return {"Authorization": f"Bearer {api_key}"}
    raise ConfigurationError(f"Unsupported auth_header style {style!r}; expected 'bearer', 'x-api-key', or 'x-goog-api-key'.")


def context_headers(
    *,
    agent_id: str | None = None,
    session_id: str | None = None,
    team: str | None = None,
) -> dict[str, str]:
    hdrs: dict[str, str] = {}
    if agent_id:
        hdrs["X-Tectonic-Agent-Id"] = str(agent_id)
    if session_id:
        hdrs["X-Tectonic-Session-Id"] = str(session_id)
    if team:
        hdrs["X-Tectonic-Team"] = str(team)
    return hdrs


def _int_header(headers: httpx.Headers, name: str) -> int | None:
    raw = headers.get(name)
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def _float_header(headers: httpx.Headers, name: str) -> float | None:
    raw = headers.get(name)
    if raw is None:
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def build_http_error(response: httpx.Response) -> TectonicError:
    """Translate any >=400 HTTP response into a typed, credential-scrubbed TectonicError."""
    status = response.status_code
    request_id = response.headers.get("x-request-id")
    body: Any = None
    message = ""
    code: str | None = None
    error_type: str | None = None

    try:
        body = response.json()
    except Exception:
        body = response.text

    if isinstance(body, dict):
        err_obj = body.get("error") if isinstance(body.get("error"), dict) else None
        detail = body.get("detail")
        if err_obj:
            message = str(err_obj.get("message") or "")
            code = str(err_obj.get("code") or "") or None
            error_type = str(err_obj.get("type") or "") or None
        if not message and isinstance(detail, dict):
            message = str(detail.get("detail") or detail.get("message") or detail)
            code = code or (str(detail.get("code")) if detail.get("code") else None)
        elif not message and detail is not None:
            message = str(detail)
        if not code and body.get("code"):
            code = str(body["code"])
        if not request_id and body.get("request_id"):
            request_id = str(body["request_id"])
    elif isinstance(body, str):
        message = body

    message = scrub_secrets(message or f"Tectonic API request failed with HTTP {status}")
    kwargs: dict[str, Any] = {
        "status_code": status,
        "code": code,
        "error_type": error_type,
        "request_id": request_id,
        "response_body": body,
    }
    if status == 401:
        return AuthenticationError(message, **kwargs)
    if status == 403:
        if code in _PLAN_LOCK_CODES:
            return PlanLockedError(message, **kwargs)
        return PermissionError(message, **kwargs)
    if status == 404:
        return NotFoundError(message, **kwargs)
    if status in (400, 413, 422):
        return ValidationError(message, **kwargs)
    if status == 429:
        return RateLimitError(
            message,
            retry_after=_float_header(response.headers, "retry-after"),
            limit=_int_header(response.headers, "x-ratelimit-limit"),
            remaining=_int_header(response.headers, "x-ratelimit-remaining"),
            reset_at=_int_header(response.headers, "x-ratelimit-reset"),
            **kwargs,
        )
    if status >= 500:
        return ServerError(message, **kwargs)
    return TectonicError(message, **kwargs)


def _retry_delay(attempt: int, response: httpx.Response | None = None) -> float:
    if response is not None:
        retry_after = _float_header(response.headers, "retry-after")
        if retry_after is not None and retry_after > 0:
            return min(retry_after, 10.0)
    return min(0.4 * (2**attempt), 4.0)


def _parse_sse_line(current_event: str, line: str) -> tuple[str, StreamEvent | None]:
    """Incremental SSE frame state helper returning (next_event_name, emitted_event_or_None)."""
    if not line:
        return "message", None
    if line.startswith("event:"):
        return line[6:].strip() or "message", None
    if line.startswith("data:"):
        raw = line[5:].strip()
        if raw == "[DONE]":
            return "message", StreamEvent(event="done", data={})
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = {"raw": raw}
        if not isinstance(payload, dict):
            payload = {"value": payload}
        return "message", StreamEvent(event=current_event or "message", data=payload)
    return current_event, None


def _raise_if_module_error(module: str, operation: str, result: ModuleResult) -> ModuleResult:
    if result.status != "success":
        raise ModuleInvocationError(
            result.error or f"Module {module}.{operation} failed",
            module=module,
            operation=operation,
            call_id=result.call_id,
        )
    return result


class _BaseTransport:
    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        timeout: float = 120.0,
        max_retries: int = 2,
        auth_header: AuthHeaderStyle = "bearer",
        allow_insecure_http: bool = False,
        require_api_key: bool = True,
    ) -> None:
        self.base_url = normalize_base_url(base_url, allow_insecure_http=allow_insecure_http)
        self.api_key = resolve_api_key(api_key, required=require_api_key)
        self.timeout = float(timeout)
        self.max_retries = max(0, int(max_retries))
        self.auth_header = auth_header

    def default_headers(self) -> dict[str, str]:
        return {
            "Accept": "application/json",
            "User-Agent": "tectonic-sdk-python/0.1.0",
            **auth_headers(self.api_key, self.auth_header),
        }

    def __repr__(self) -> str:
        return f"{type(self).__name__}(base_url={self.base_url!r}, api_key={mask_api_key(self.api_key)!r})"


class SyncTransport(_BaseTransport):
    """Synchronous HTTP/SSE transport backed by ``httpx.Client``."""

    def __init__(self, *, http_client: httpx.Client | None = None, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._owns_client = http_client is None
        self._client = http_client or httpx.Client(
            base_url=self.base_url,
            timeout=self.timeout,
            headers=self.default_headers(),
        )

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def request(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        include_auth: bool = True,
        retry: bool | None = None,
    ) -> httpx.Response:
        req_headers = dict(self.default_headers() if include_auth else {"Accept": "application/json"})
        if headers:
            req_headers.update(headers)
        can_retry = (method.upper() in ("GET", "HEAD", "DELETE", "PUT")) if retry is None else retry
        attempts = self.max_retries + 1 if can_retry else 1

        last_exc: Exception | None = None
        for attempt in range(attempts):
            try:
                resp = self._client.request(
                    method.upper(),
                    path,
                    json=json_body,
                    params=params,
                    headers=req_headers,
                )
            except httpx.TimeoutException as exc:
                last_exc = exc
                if attempt + 1 < attempts:
                    time.sleep(_retry_delay(attempt))
                    continue
                raise TimeoutError(f"Request to {path} timed out: {scrub_secrets(str(exc))}") from exc
            except httpx.HTTPError as exc:
                last_exc = exc
                if attempt + 1 < attempts:
                    time.sleep(_retry_delay(attempt))
                    continue
                raise ConnectionError(f"Failed to connect to {self.base_url}{path}: {scrub_secrets(str(exc))}") from exc

            if resp.status_code in _RETRYABLE_STATUS and attempt + 1 < attempts:
                time.sleep(_retry_delay(attempt, resp))
                continue
            if resp.status_code >= 400:
                raise build_http_error(resp)
            return resp

        raise ConnectionError(f"Request failed: {scrub_secrets(str(last_exc))}")

    def json(self, method: str, path: str, **kwargs: Any) -> Any:
        return self.request(method, path, **kwargs).json()

    def stream_sse(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        headers: dict[str, str] | None = None,
    ) -> Iterator[StreamEvent]:
        req_headers = {**self.default_headers(), "Accept": "text/event-stream"}
        if headers:
            req_headers.update(headers)
        try:
            with self._client.stream(method.upper(), path, json=json_body, headers=req_headers) as resp:
                if resp.status_code >= 400:
                    resp.read()
                    raise build_http_error(resp)
                ev_name = "message"
                for line in resp.iter_lines():
                    ev_name, event = _parse_sse_line(ev_name, line.strip())
                    if event is not None:
                        yield event
                        if event.event == "done":
                            return
        except httpx.TimeoutException as exc:
            raise TimeoutError(f"Stream from {path} timed out: {scrub_secrets(str(exc))}") from exc
        except httpx.HTTPError as exc:
            raise ConnectionError(f"Stream connection to {path} failed: {scrub_secrets(str(exc))}") from exc

    def invoke_module(
        self,
        module: str,
        operation: str,
        payload: dict[str, Any] | None = None,
        *,
        agent_id: str | None = None,
        session_id: str | None = None,
        team: str | None = None,
        raise_on_error: bool = True,
    ) -> ModuleResult:
        hdrs = context_headers(agent_id=agent_id, session_id=session_id, team=team)
        raw = self.json("POST", f"/v1/modules/{module}/{operation}", json_body=payload or {}, headers=hdrs, retry=False)
        res = ModuleResult.model_validate(raw)
        return _raise_if_module_error(module, operation, res) if raise_on_error else res


class AsyncTransport(_BaseTransport):
    """Asynchronous HTTP/SSE transport backed by ``httpx.AsyncClient``."""

    def __init__(self, *, http_client: httpx.AsyncClient | None = None, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            base_url=self.base_url,
            timeout=self.timeout,
            headers=self.default_headers(),
        )

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def request(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        include_auth: bool = True,
        retry: bool | None = None,
    ) -> httpx.Response:
        req_headers = dict(self.default_headers() if include_auth else {"Accept": "application/json"})
        if headers:
            req_headers.update(headers)
        can_retry = (method.upper() in ("GET", "HEAD", "DELETE", "PUT")) if retry is None else retry
        attempts = self.max_retries + 1 if can_retry else 1

        last_exc: Exception | None = None
        for attempt in range(attempts):
            try:
                resp = await self._client.request(
                    method.upper(),
                    path,
                    json=json_body,
                    params=params,
                    headers=req_headers,
                )
            except httpx.TimeoutException as exc:
                last_exc = exc
                if attempt + 1 < attempts:
                    await asyncio.sleep(_retry_delay(attempt))
                    continue
                raise TimeoutError(f"Request to {path} timed out: {scrub_secrets(str(exc))}") from exc
            except httpx.HTTPError as exc:
                last_exc = exc
                if attempt + 1 < attempts:
                    await asyncio.sleep(_retry_delay(attempt))
                    continue
                raise ConnectionError(f"Failed to connect to {self.base_url}{path}: {scrub_secrets(str(exc))}") from exc

            if resp.status_code in _RETRYABLE_STATUS and attempt + 1 < attempts:
                await asyncio.sleep(_retry_delay(attempt, resp))
                continue
            if resp.status_code >= 400:
                raise build_http_error(resp)
            return resp

        raise ConnectionError(f"Request failed: {scrub_secrets(str(last_exc))}")

    async def json(self, method: str, path: str, **kwargs: Any) -> Any:
        return (await self.request(method, path, **kwargs)).json()

    async def stream_sse(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        headers: dict[str, str] | None = None,
    ) -> AsyncIterator[StreamEvent]:
        req_headers = {**self.default_headers(), "Accept": "text/event-stream"}
        if headers:
            req_headers.update(headers)
        try:
            async with self._client.stream(method.upper(), path, json=json_body, headers=req_headers) as resp:
                if resp.status_code >= 400:
                    await resp.aread()
                    raise build_http_error(resp)
                ev_name = "message"
                async for line in resp.aiter_lines():
                    ev_name, event = _parse_sse_line(ev_name, line.strip())
                    if event is not None:
                        yield event
                        if event.event == "done":
                            return
        except httpx.TimeoutException as exc:
            raise TimeoutError(f"Stream from {path} timed out: {scrub_secrets(str(exc))}") from exc
        except httpx.HTTPError as exc:
            raise ConnectionError(f"Stream connection to {path} failed: {scrub_secrets(str(exc))}") from exc

    async def invoke_module(
        self,
        module: str,
        operation: str,
        payload: dict[str, Any] | None = None,
        *,
        agent_id: str | None = None,
        session_id: str | None = None,
        team: str | None = None,
        raise_on_error: bool = True,
    ) -> ModuleResult:
        hdrs = context_headers(agent_id=agent_id, session_id=session_id, team=team)
        raw = await self.json("POST", f"/v1/modules/{module}/{operation}", json_body=payload or {}, headers=hdrs, retry=False)
        res = ModuleResult.model_validate(raw)
        return _raise_if_module_error(module, operation, res) if raise_on_error else res
