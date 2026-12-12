"""Conversation persistence CRUD and account/plan/settings resources."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from ._transport import AsyncTransport, SyncTransport
from .types import ConversationRecord, ConversationSummary, HealthStatus


class ConversationsResource:
    """Manage Studio conversation histories and telemetry snapshots."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def list(self) -> list[ConversationSummary]:
        raw = self._t.json("GET", "/v1/conversations")
        return [ConversationSummary.model_validate(c) for c in raw.get("conversations") or []]

    def get(self, conv_id: str) -> ConversationRecord:
        return ConversationRecord.model_validate(self._t.json("GET", f"/v1/conversations/{quote(conv_id, safe='')}"))

    def save(self, conv_id: str, payload: dict[str, Any]) -> ConversationSummary:
        return ConversationSummary.model_validate(
            self._t.json("PUT", f"/v1/conversations/{quote(conv_id, safe='')}", json_body=payload)
        )

    def rename(self, conv_id: str, title: str) -> ConversationSummary:
        return ConversationSummary.model_validate(
            self._t.json("PATCH", f"/v1/conversations/{quote(conv_id, safe='')}", json_body={"title": title})
        )

    def delete(self, conv_id: str) -> dict[str, Any]:
        return self._t.json("DELETE", f"/v1/conversations/{quote(conv_id, safe='')}")


class AsyncConversationsResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def list(self) -> list[ConversationSummary]:
        raw = await self._t.json("GET", "/v1/conversations")
        return [ConversationSummary.model_validate(c) for c in raw.get("conversations") or []]

    async def get(self, conv_id: str) -> ConversationRecord:
        return ConversationRecord.model_validate(await self._t.json("GET", f"/v1/conversations/{quote(conv_id, safe='')}"))

    async def save(self, conv_id: str, payload: dict[str, Any]) -> ConversationSummary:
        return ConversationSummary.model_validate(
            await self._t.json("PUT", f"/v1/conversations/{quote(conv_id, safe='')}", json_body=payload)
        )

    async def rename(self, conv_id: str, title: str) -> ConversationSummary:
        return ConversationSummary.model_validate(
            await self._t.json("PATCH", f"/v1/conversations/{quote(conv_id, safe='')}", json_body={"title": title})
        )

    async def delete(self, conv_id: str) -> dict[str, Any]:
        return await self._t.json("DELETE", f"/v1/conversations/{quote(conv_id, safe='')}")


class AccountResource:
    """Inspect caller identity, subscription plans, entitlements, and Builder model settings."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def health(self) -> HealthStatus:
        return HealthStatus.model_validate(self._t.json("GET", "/v1/health", include_auth=False))

    def me(self) -> dict[str, Any]:
        return self._t.json("GET", "/v1/me")

    def plans(self) -> list[dict[str, Any]]:
        return list(self._t.json("GET", "/v1/plans").get("plans") or [])

    def current_plan(self) -> dict[str, Any]:
        return self._t.json("GET", "/v1/plan")

    def choose_plan(self, plan_id: str) -> dict[str, Any]:
        return self._t.json("PUT", "/v1/plan", json_body={"plan_id": plan_id})

    def plan_report(self) -> dict[str, Any]:
        return self._t.json("GET", "/v1/plan/report")

    def settings(self) -> dict[str, Any]:
        return self._t.json("GET", "/v1/settings")

    def save_custom_model(self, model: str, *, api_key: str | None = None) -> dict[str, Any]:
        return self._t.json("PUT", "/v1/settings/custom", json_body={"model": model, "api_key": api_key})

    def clear_custom_model(self) -> dict[str, Any]:
        return self._t.json("DELETE", "/v1/settings/custom")

    def set_model_mode(self, mode: str) -> dict[str, Any]:
        return self._t.json("POST", "/v1/settings/mode", json_body={"mode": mode}, retry=False)


class AsyncAccountResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def health(self) -> HealthStatus:
        return HealthStatus.model_validate(await self._t.json("GET", "/v1/health", include_auth=False))

    async def me(self) -> dict[str, Any]:
        return await self._t.json("GET", "/v1/me")

    async def plans(self) -> list[dict[str, Any]]:
        return list((await self._t.json("GET", "/v1/plans")).get("plans") or [])

    async def current_plan(self) -> dict[str, Any]:
        return await self._t.json("GET", "/v1/plan")

    async def choose_plan(self, plan_id: str) -> dict[str, Any]:
        return await self._t.json("PUT", "/v1/plan", json_body={"plan_id": plan_id})

    async def plan_report(self) -> dict[str, Any]:
        return await self._t.json("GET", "/v1/plan/report")

    async def settings(self) -> dict[str, Any]:
        return await self._t.json("GET", "/v1/settings")

    async def save_custom_model(self, model: str, *, api_key: str | None = None) -> dict[str, Any]:
        return await self._t.json("PUT", "/v1/settings/custom", json_body={"model": model, "api_key": api_key})

    async def clear_custom_model(self) -> dict[str, Any]:
        return await self._t.json("DELETE", "/v1/settings/custom")

    async def set_model_mode(self, mode: str) -> dict[str, Any]:
        return await self._t.json("POST", "/v1/settings/mode", json_body={"mode": mode}, retry=False)
