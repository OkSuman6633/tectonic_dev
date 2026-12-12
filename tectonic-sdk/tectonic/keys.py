"""API key lifecycle and usage audit log management."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from ._transport import AsyncTransport, SyncTransport
from .types import ApiKeyCreateResponse, ApiKeyListResponse, ApiKeyRecord, ApiUsageSummary


def _create_key_body(
    *,
    username: str,
    password: str,
    name: str,
    scopes: list[str] | None,
    preset: str | None,
    allowed_agents: list[str] | None,
    rate_limit_rpm: int | None,
    expires_in_days: int | None,
) -> dict[str, Any]:
    body: dict[str, Any] = {"username": username, "password": password, "name": name}
    if scopes is not None:
        body["scopes"] = scopes
    if preset is not None:
        body["preset"] = preset
    if allowed_agents is not None:
        body["allowed_agents"] = allowed_agents
    if rate_limit_rpm is not None:
        body["rate_limit_rpm"] = rate_limit_rpm
    if expires_in_days is not None:
        body["expires_in_days"] = expires_in_days
    return body


def _update_key_body(
    *,
    name: str | None,
    scopes: list[str] | None,
    allowed_agents: list[str] | None,
    rate_limit_rpm: Any,
    expires_in_days: Any,
) -> dict[str, Any]:
    body: dict[str, Any] = {}
    if name is not None:
        body["name"] = name
    if scopes is not None:
        body["scopes"] = scopes
    if allowed_agents is not None:
        body["allowed_agents"] = allowed_agents
    if rate_limit_rpm is not ...:
        body["rate_limit_rpm"] = rate_limit_rpm
    if expires_in_days is not ...:
        body["expires_in_days"] = expires_in_days
    return body


class KeysResource:
    """Synchronous API key creation, listing, rotation, revocation, and usage inspection."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def create(
        self,
        *,
        username: str,
        password: str,
        name: str = "API Key",
        scopes: list[str] | None = None,
        preset: str | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: int | None = None,
        expires_in_days: int | None = None,
    ) -> ApiKeyCreateResponse:
        body = _create_key_body(
            username=username,
            password=password,
            name=name,
            scopes=scopes,
            preset=preset,
            allowed_agents=allowed_agents,
            rate_limit_rpm=rate_limit_rpm,
            expires_in_days=expires_in_days,
        )
        return ApiKeyCreateResponse.model_validate(
            self._t.json("POST", "/v1/keys", json_body=body, include_auth=bool(self._t.api_key), retry=False)
        )

    def list(self) -> ApiKeyListResponse:
        return ApiKeyListResponse.model_validate(self._t.json("GET", "/v1/keys"))

    def update(
        self,
        key_id: str,
        *,
        name: str | None = None,
        scopes: list[str] | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: Any = ...,
        expires_in_days: Any = ...,
    ) -> ApiKeyRecord:
        body = _update_key_body(
            name=name,
            scopes=scopes,
            allowed_agents=allowed_agents,
            rate_limit_rpm=rate_limit_rpm,
            expires_in_days=expires_in_days,
        )
        raw = self._t.json("PATCH", f"/v1/keys/{quote(key_id, safe='')}", json_body=body, retry=False)
        return ApiKeyRecord.model_validate(raw["api_key"])

    def rotate(
        self,
        key_id: str,
        *,
        username: str,
        password: str,
        grace_seconds: int = 0,
    ) -> ApiKeyCreateResponse:
        body = {"username": username, "password": password, "grace_seconds": grace_seconds}
        raw = self._t.json(
            "POST",
            f"/v1/keys/{quote(key_id, safe='')}/rotate",
            json_body=body,
            include_auth=bool(self._t.api_key),
            retry=False,
        )
        return ApiKeyCreateResponse.model_validate(raw)

    def revoke(self, key_id: str) -> dict[str, Any]:
        return self._t.json("DELETE", f"/v1/keys/{quote(key_id, safe='')}")

    def usage(self, *, key_id: str | None = None, limit: int = 50) -> ApiUsageSummary:
        path = f"/v1/keys/{quote(key_id, safe='')}/usage" if key_id else "/v1/usage"
        return ApiUsageSummary.model_validate(self._t.json("GET", path, params={"limit": limit}))


class AsyncKeysResource:
    """Asynchronous API key creation, listing, rotation, revocation, and usage inspection."""

    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def create(
        self,
        *,
        username: str,
        password: str,
        name: str = "API Key",
        scopes: list[str] | None = None,
        preset: str | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: int | None = None,
        expires_in_days: int | None = None,
    ) -> ApiKeyCreateResponse:
        body = _create_key_body(
            username=username,
            password=password,
            name=name,
            scopes=scopes,
            preset=preset,
            allowed_agents=allowed_agents,
            rate_limit_rpm=rate_limit_rpm,
            expires_in_days=expires_in_days,
        )
        raw = await self._t.json("POST", "/v1/keys", json_body=body, include_auth=bool(self._t.api_key), retry=False)
        return ApiKeyCreateResponse.model_validate(raw)

    async def list(self) -> ApiKeyListResponse:
        return ApiKeyListResponse.model_validate(await self._t.json("GET", "/v1/keys"))

    async def update(
        self,
        key_id: str,
        *,
        name: str | None = None,
        scopes: list[str] | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: Any = ...,
        expires_in_days: Any = ...,
    ) -> ApiKeyRecord:
        body = _update_key_body(
            name=name,
            scopes=scopes,
            allowed_agents=allowed_agents,
            rate_limit_rpm=rate_limit_rpm,
            expires_in_days=expires_in_days,
        )
        raw = await self._t.json("PATCH", f"/v1/keys/{quote(key_id, safe='')}", json_body=body, retry=False)
        return ApiKeyRecord.model_validate(raw["api_key"])

    async def rotate(
        self,
        key_id: str,
        *,
        username: str,
        password: str,
        grace_seconds: int = 0,
    ) -> ApiKeyCreateResponse:
        body = {"username": username, "password": password, "grace_seconds": grace_seconds}
        raw = await self._t.json(
            "POST",
            f"/v1/keys/{quote(key_id, safe='')}/rotate",
            json_body=body,
            include_auth=bool(self._t.api_key),
            retry=False,
        )
        return ApiKeyCreateResponse.model_validate(raw)

    async def revoke(self, key_id: str) -> dict[str, Any]:
        return await self._t.json("DELETE", f"/v1/keys/{quote(key_id, safe='')}")

    async def usage(self, *, key_id: str | None = None, limit: int = 50) -> ApiUsageSummary:
        path = f"/v1/keys/{quote(key_id, safe='')}/usage" if key_id else "/v1/usage"
        return ApiUsageSummary.model_validate(await self._t.json("GET", path, params={"limit": limit}))
