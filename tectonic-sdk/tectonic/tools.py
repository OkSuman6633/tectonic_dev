"""Tool orchestration and web-search integrations."""

from __future__ import annotations

from typing import Any

from ._transport import AsyncTransport, SyncTransport


class ToolsResource:
    """Invoke and inspect Tectonic Tool Orchestration tools and web search providers."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def list(self, *, agent_id: str | None = None) -> list[dict[str, Any]]:
        res = self._t.invoke_module("tool_orchestration", "list_tools", {}, agent_id=agent_id)
        return list((res.data or {}).get("tools") or [])

    def health(self, tool: str, *, agent_id: str | None = None) -> dict[str, Any]:
        res = self._t.invoke_module("tool_orchestration", "health", {"tool": tool}, agent_id=agent_id)
        return dict(res.data or {})

    def call(
        self,
        tool: str,
        arguments: dict[str, Any] | None = None,
        *,
        agent_id: str | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "tool_orchestration",
            "call_tool",
            {"tool": tool, "arguments": arguments or {}},
            agent_id=agent_id,
            session_id=session_id,
        )
        return dict(res.data or {})

    def web_search_status(self) -> dict[str, Any]:
        return self._t.json("GET", "/v1/web-search/status")

    def set_web_search_provider(self, provider: str) -> dict[str, Any]:
        return self._t.json("PUT", "/v1/web-search/provider", json_body={"provider": provider})

    def web_search(self, query: str, *, max_results: int = 5, provider: str | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"query": query, "max_results": max_results}
        if provider:
            body["provider"] = provider
        return self._t.json("POST", "/v1/web-search", json_body=body, retry=False)


class AsyncToolsResource:
    """Asynchronous Tool Orchestration and web search operations."""

    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def list(self, *, agent_id: str | None = None) -> list[dict[str, Any]]:
        res = await self._t.invoke_module("tool_orchestration", "list_tools", {}, agent_id=agent_id)
        return list((res.data or {}).get("tools") or [])

    async def health(self, tool: str, *, agent_id: str | None = None) -> dict[str, Any]:
        res = await self._t.invoke_module("tool_orchestration", "health", {"tool": tool}, agent_id=agent_id)
        return dict(res.data or {})

    async def call(
        self,
        tool: str,
        arguments: dict[str, Any] | None = None,
        *,
        agent_id: str | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "tool_orchestration",
            "call_tool",
            {"tool": tool, "arguments": arguments or {}},
            agent_id=agent_id,
            session_id=session_id,
        )
        return dict(res.data or {})

    async def web_search_status(self) -> dict[str, Any]:
        return await self._t.json("GET", "/v1/web-search/status")

    async def set_web_search_provider(self, provider: str) -> dict[str, Any]:
        return await self._t.json("PUT", "/v1/web-search/provider", json_body={"provider": provider})

    async def web_search(self, query: str, *, max_results: int = 5, provider: str | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"query": query, "max_results": max_results}
        if provider:
            body["provider"] = provider
        return await self._t.json("POST", "/v1/web-search", json_body=body, retry=False)
