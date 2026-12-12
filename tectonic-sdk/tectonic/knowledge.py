"""Agentic RAG and Vector DB knowledge management resources."""

from __future__ import annotations

from typing import Any

from ._transport import AsyncTransport, SyncTransport


def _ingest_payload(title: str, text: str, namespace: str | None, source: str) -> dict[str, Any]:
    body: dict[str, Any] = {"title": title, "text": text, "source": source}
    if namespace is not None:
        body["namespace"] = namespace
    return body


def _rag_query_payload(
    key: str,
    text: str,
    namespaces: list[str] | None,
    max_hops: int,
    threshold: float | None,
    budget_tokens: int,
) -> dict[str, Any]:
    body: dict[str, Any] = {key: text, "max_hops": max_hops, "budget_tokens": budget_tokens}
    if namespaces is not None:
        body["namespaces"] = namespaces
    if threshold is not None:
        body["threshold"] = threshold
    return body


def _vdb_index_payload(
    text: str,
    source_ref: str,
    namespace: str | None,
    metadata: dict[str, Any] | None,
) -> dict[str, Any]:
    body: dict[str, Any] = {"text": text, "source_ref": source_ref}
    if namespace is not None:
        body["namespace"] = namespace
    if metadata is not None:
        body["metadata"] = metadata
    return body


def _vdb_search_payload(
    query: str,
    top_k: int,
    hybrid: bool,
    namespaces: list[str] | None,
    filters: dict[str, Any] | None,
) -> dict[str, Any]:
    body: dict[str, Any] = {"query": query, "top_k": top_k, "hybrid": hybrid}
    if namespaces is not None:
        body["namespaces"] = namespaces
    if filters is not None:
        body["filters"] = filters
    return body


class KnowledgeResource:
    """Synchronous Agentic RAG and Vector DB operations."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def ingest(
        self,
        title: str,
        text: str,
        *,
        namespace: str | None = None,
        source: str = "",
        team: str | None = None,
    ) -> dict[str, Any]:
        return dict(
            self._t.invoke_module(
                "agentic_rag",
                "ingest",
                _ingest_payload(title, text, namespace, source),
                team=team or namespace,
            ).data
            or {}
        )

    def list_documents(self, *, namespace: str | None = None, team: str | None = None) -> list[dict[str, Any]]:
        payload = {"namespace": namespace} if namespace is not None else {}
        data = self._t.invoke_module("agentic_rag", "documents_list", payload, team=team or namespace).data or {}
        return list(data.get("documents") or [])

    def delete_document(self, doc_id: str, *, team: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("agentic_rag", "delete_document", {"doc_id": doc_id}, team=team).data or {})

    def retrieve(
        self,
        query: str,
        *,
        namespaces: list[str] | None = None,
        max_hops: int = 3,
        threshold: float | None = None,
        budget_tokens: int = 1800,
        team: str | None = None,
    ) -> dict[str, Any]:
        return dict(
            self._t.invoke_module(
                "agentic_rag",
                "retrieve",
                _rag_query_payload("query", query, namespaces, max_hops, threshold, budget_tokens),
                team=team,
            ).data
            or {}
        )

    def ask(
        self,
        question: str,
        *,
        namespaces: list[str] | None = None,
        max_hops: int = 3,
        threshold: float | None = None,
        budget_tokens: int = 1800,
        team: str | None = None,
    ) -> dict[str, Any]:
        return dict(
            self._t.invoke_module(
                "agentic_rag",
                "ask",
                _rag_query_payload("question", question, namespaces, max_hops, threshold, budget_tokens),
                team=team,
            ).data
            or {}
        )

    def recent(self) -> list[dict[str, Any]]:
        data = self._t.invoke_module("agentic_rag", "recent", {}).data or {}
        return list(data.get("requests") or [])

    def vector_index(
        self,
        text: str,
        *,
        source_ref: str = "",
        namespace: str | None = None,
        metadata: dict[str, Any] | None = None,
        team: str | None = None,
    ) -> dict[str, Any]:
        return dict(
            self._t.invoke_module(
                "vector_db",
                "index",
                _vdb_index_payload(text, source_ref, namespace, metadata),
                team=team or namespace,
            ).data
            or {}
        )

    def vector_search(
        self,
        query: str,
        *,
        top_k: int = 8,
        hybrid: bool = True,
        namespaces: list[str] | None = None,
        filters: dict[str, Any] | None = None,
        team: str | None = None,
    ) -> dict[str, Any]:
        return dict(
            self._t.invoke_module(
                "vector_db",
                "search",
                _vdb_search_payload(query, top_k, hybrid, namespaces, filters),
                team=team,
            ).data
            or {}
        )

    def vector_delete(self, point_id: str, *, namespace: str | None = None, team: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"point_id": point_id}
        if namespace is not None:
            payload["namespace"] = namespace
        return dict(self._t.invoke_module("vector_db", "delete", payload, team=team or namespace).data or {})

    def vector_stats(self) -> dict[str, Any]:
        return dict(self._t.invoke_module("vector_db", "stats", {}).data or {})


class AsyncKnowledgeResource:
    """Asynchronous Agentic RAG and Vector DB operations."""

    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def ingest(
        self,
        title: str,
        text: str,
        *,
        namespace: str | None = None,
        source: str = "",
        team: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "agentic_rag",
            "ingest",
            _ingest_payload(title, text, namespace, source),
            team=team or namespace,
        )
        return dict(res.data or {})

    async def list_documents(self, *, namespace: str | None = None, team: str | None = None) -> list[dict[str, Any]]:
        payload = {"namespace": namespace} if namespace is not None else {}
        res = await self._t.invoke_module("agentic_rag", "documents_list", payload, team=team or namespace)
        return list((res.data or {}).get("documents") or [])

    async def delete_document(self, doc_id: str, *, team: str | None = None) -> dict[str, Any]:
        res = await self._t.invoke_module("agentic_rag", "delete_document", {"doc_id": doc_id}, team=team)
        return dict(res.data or {})

    async def retrieve(
        self,
        query: str,
        *,
        namespaces: list[str] | None = None,
        max_hops: int = 3,
        threshold: float | None = None,
        budget_tokens: int = 1800,
        team: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "agentic_rag",
            "retrieve",
            _rag_query_payload("query", query, namespaces, max_hops, threshold, budget_tokens),
            team=team,
        )
        return dict(res.data or {})

    async def ask(
        self,
        question: str,
        *,
        namespaces: list[str] | None = None,
        max_hops: int = 3,
        threshold: float | None = None,
        budget_tokens: int = 1800,
        team: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "agentic_rag",
            "ask",
            _rag_query_payload("question", question, namespaces, max_hops, threshold, budget_tokens),
            team=team,
        )
        return dict(res.data or {})

    async def recent(self) -> list[dict[str, Any]]:
        res = await self._t.invoke_module("agentic_rag", "recent", {})
        return list((res.data or {}).get("requests") or [])

    async def vector_index(
        self,
        text: str,
        *,
        source_ref: str = "",
        namespace: str | None = None,
        metadata: dict[str, Any] | None = None,
        team: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "vector_db",
            "index",
            _vdb_index_payload(text, source_ref, namespace, metadata),
            team=team or namespace,
        )
        return dict(res.data or {})

    async def vector_search(
        self,
        query: str,
        *,
        top_k: int = 8,
        hybrid: bool = True,
        namespaces: list[str] | None = None,
        filters: dict[str, Any] | None = None,
        team: str | None = None,
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "vector_db",
            "search",
            _vdb_search_payload(query, top_k, hybrid, namespaces, filters),
            team=team,
        )
        return dict(res.data or {})

    async def vector_delete(self, point_id: str, *, namespace: str | None = None, team: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"point_id": point_id}
        if namespace is not None:
            payload["namespace"] = namespace
        res = await self._t.invoke_module("vector_db", "delete", payload, team=team or namespace)
        return dict(res.data or {})

    async def vector_stats(self) -> dict[str, Any]:
        res = await self._t.invoke_module("vector_db", "stats", {})
        return dict(res.data or {})
