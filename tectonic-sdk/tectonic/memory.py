"""Short-term session memory and long-term scoped memory management."""

from __future__ import annotations

from typing import Any, Literal

from ._transport import AsyncTransport, SyncTransport

MemoryType = Literal["fact", "episodic", "semantic", "procedural"]
MemoryRole = Literal["user", "agent", "tool", "system"]


def _stm_append_payload(content: str, role: str, session_id: str | None) -> dict[str, Any]:
    payload: dict[str, Any] = {"content": content, "role": role}
    if session_id is not None:
        payload["session_id"] = session_id
    return payload


def _stm_ctx_payload(session_id: str | None, last_n: int) -> dict[str, Any]:
    payload: dict[str, Any] = {"last_n": last_n}
    if session_id is not None:
        payload["session_id"] = session_id
    return payload


def _ltm_remember_payload(content: str, memory_type: str, scope: str | None, purpose: str) -> dict[str, Any]:
    payload: dict[str, Any] = {"content": content, "memory_type": memory_type, "purpose": purpose}
    if scope is not None:
        payload["scope"] = scope
    return payload


def _ltm_recall_payload(
    query: str,
    scope: str | None,
    memory_types: list[str] | None,
    top_k: int,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"query": query, "top_k": top_k}
    if scope is not None:
        payload["scope"] = scope
    if memory_types is not None:
        payload["memory_types"] = memory_types
    return payload


class ShortTermMemoryResource:
    """Token-budgeted session working memory (with salience-aware overflow summarisation)."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def append(
        self,
        content: str,
        *,
        role: MemoryRole = "agent",
        session_id: str | None = None,
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "short_term_memory",
            "append",
            _stm_append_payload(content, role, session_id),
            agent_id=agent_id,
            session_id=session_id,
        )
        return dict(res.data or {})

    def get_context(
        self,
        *,
        session_id: str | None = None,
        last_n: int = 20,
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "short_term_memory",
            "get_context",
            _stm_ctx_payload(session_id, last_n),
            agent_id=agent_id,
            session_id=session_id,
        )
        return dict(res.data or {})

    def clear(self, *, session_id: str | None = None, agent_id: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if session_id is not None:
            payload["session_id"] = session_id
        res = self._t.invoke_module("short_term_memory", "clear", payload, agent_id=agent_id, session_id=session_id)
        return dict(res.data or {})


class LongTermMemoryResource:
    """Durable, scoped cross-session memory (private and shared:<team> scopes)."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def remember(
        self,
        content: str,
        *,
        memory_type: MemoryType = "fact",
        scope: str | None = None,
        purpose: str = "",
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "long_term_memory",
            "remember",
            _ltm_remember_payload(content, memory_type, scope, purpose),
            agent_id=agent_id,
        )
        return dict(res.data or {})

    def recall(
        self,
        query: str,
        *,
        scope: str | None = None,
        memory_types: list[str] | None = None,
        top_k: int = 5,
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "long_term_memory",
            "recall",
            _ltm_recall_payload(query, scope, memory_types, top_k),
            agent_id=agent_id,
        )
        return dict(res.data or {})

    def share(
        self,
        content: str,
        *,
        team: str = "default",
        memory_type: MemoryType = "semantic",
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "long_term_memory",
            "share",
            {"content": content, "team": team, "memory_type": memory_type},
            agent_id=agent_id,
        )
        return dict(res.data or {})

    def forget(self, item_id: str, *, agent_id: str | None = None) -> dict[str, Any]:
        res = self._t.invoke_module("long_term_memory", "forget", {"item_id": item_id}, agent_id=agent_id)
        return dict(res.data or {})

    def stats(self, *, agent_id: str | None = None) -> dict[str, Any]:
        res = self._t.invoke_module("long_term_memory", "stats", {}, agent_id=agent_id)
        return dict(res.data or {})


class MemoryResource:
    """Unified synchronous access to Tectonic short-term and long-term memory."""

    def __init__(self, transport: SyncTransport) -> None:
        self.short_term = ShortTermMemoryResource(transport)
        self.long_term = LongTermMemoryResource(transport)

    def append(self, content: str, **kwargs: Any) -> dict[str, Any]:
        return self.short_term.append(content, **kwargs)

    def get_context(self, **kwargs: Any) -> dict[str, Any]:
        return self.short_term.get_context(**kwargs)

    def clear(self, **kwargs: Any) -> dict[str, Any]:
        return self.short_term.clear(**kwargs)

    def remember(self, content: str, **kwargs: Any) -> dict[str, Any]:
        return self.long_term.remember(content, **kwargs)

    def recall(self, query: str, **kwargs: Any) -> dict[str, Any]:
        return self.long_term.recall(query, **kwargs)

    def share(self, content: str, **kwargs: Any) -> dict[str, Any]:
        return self.long_term.share(content, **kwargs)

    def forget(self, item_id: str, **kwargs: Any) -> dict[str, Any]:
        return self.long_term.forget(item_id, **kwargs)

    def stats(self, **kwargs: Any) -> dict[str, Any]:
        return self.long_term.stats(**kwargs)


class AsyncShortTermMemoryResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def append(
        self,
        content: str,
        *,
        role: MemoryRole = "agent",
        session_id: str | None = None,
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "short_term_memory",
            "append",
            _stm_append_payload(content, role, session_id),
            agent_id=agent_id,
            session_id=session_id,
        )
        return dict(res.data or {})

    async def get_context(
        self,
        *,
        session_id: str | None = None,
        last_n: int = 20,
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "short_term_memory",
            "get_context",
            _stm_ctx_payload(session_id, last_n),
            agent_id=agent_id,
            session_id=session_id,
        )
        return dict(res.data or {})

    async def clear(self, *, session_id: str | None = None, agent_id: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if session_id is not None:
            payload["session_id"] = session_id
        res = await self._t.invoke_module("short_term_memory", "clear", payload, agent_id=agent_id, session_id=session_id)
        return dict(res.data or {})


class AsyncLongTermMemoryResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def remember(
        self,
        content: str,
        *,
        memory_type: MemoryType = "fact",
        scope: str | None = None,
        purpose: str = "",
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "long_term_memory",
            "remember",
            _ltm_remember_payload(content, memory_type, scope, purpose),
            agent_id=agent_id,
        )
        return dict(res.data or {})

    async def recall(
        self,
        query: str,
        *,
        scope: str | None = None,
        memory_types: list[str] | None = None,
        top_k: int = 5,
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "long_term_memory",
            "recall",
            _ltm_recall_payload(query, scope, memory_types, top_k),
            agent_id=agent_id,
        )
        return dict(res.data or {})

    async def share(
        self,
        content: str,
        *,
        team: str = "default",
        memory_type: MemoryType = "semantic",
        agent_id: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "long_term_memory",
            "share",
            {"content": content, "team": team, "memory_type": memory_type},
            agent_id=agent_id,
        )
        return dict(res.data or {})

    async def forget(self, item_id: str, *, agent_id: str | None = None) -> dict[str, Any]:
        res = await self._t.invoke_module("long_term_memory", "forget", {"item_id": item_id}, agent_id=agent_id)
        return dict(res.data or {})

    async def stats(self, *, agent_id: str | None = None) -> dict[str, Any]:
        res = await self._t.invoke_module("long_term_memory", "stats", {}, agent_id=agent_id)
        return dict(res.data or {})


class AsyncMemoryResource:
    """Unified asynchronous access to Tectonic short-term and long-term memory."""

    def __init__(self, transport: AsyncTransport) -> None:
        self.short_term = AsyncShortTermMemoryResource(transport)
        self.long_term = AsyncLongTermMemoryResource(transport)

    async def append(self, content: str, **kwargs: Any) -> dict[str, Any]:
        return await self.short_term.append(content, **kwargs)

    async def get_context(self, **kwargs: Any) -> dict[str, Any]:
        return await self.short_term.get_context(**kwargs)

    async def clear(self, **kwargs: Any) -> dict[str, Any]:
        return await self.short_term.clear(**kwargs)

    async def remember(self, content: str, **kwargs: Any) -> dict[str, Any]:
        return await self.long_term.remember(content, **kwargs)

    async def recall(self, query: str, **kwargs: Any) -> dict[str, Any]:
        return await self.long_term.recall(query, **kwargs)

    async def share(self, content: str, **kwargs: Any) -> dict[str, Any]:
        return await self.long_term.share(content, **kwargs)

    async def forget(self, item_id: str, **kwargs: Any) -> dict[str, Any]:
        return await self.long_term.forget(item_id, **kwargs)

    async def stats(self, **kwargs: Any) -> dict[str, Any]:
        return await self.long_term.stats(**kwargs)
