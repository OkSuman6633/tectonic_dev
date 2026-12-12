"""Agent creation, discovery, execution, streaming, files, env, and AI code-editing resources."""

from __future__ import annotations

from typing import Any, AsyncIterator, Iterator, Sequence
from urllib.parse import quote

from ._transport import AsyncTransport, SyncTransport
from .types import (
    AgentDiscoveryResult,
    AgentEditHistory,
    AgentEditResult,
    AgentEnvConfig,
    AgentInspectResponse,
    AgentListResponse,
    AgentRunResult,
    AgentUndoResult,
    ChatAttachment,
    ChatCompletionResponse,
    ModelDescriptor,
    StreamEvent,
)


def _encode_target(target: str) -> str:
    clean = str(target or "").strip().lstrip("/")
    if clean.startswith("tectonic/"):
        clean = clean[len("tectonic/"):]
    return "/".join(quote(part, safe="") for part in clean.split("/") if part)


def _serialize_attachments(attachments: Sequence[ChatAttachment | dict[str, Any]] | None) -> list[dict[str, Any]] | None:
    if not attachments:
        return None
    out: list[dict[str, Any]] = []
    for item in attachments:
        if isinstance(item, ChatAttachment):
            out.append(item.model_dump(by_alias=True))
        elif isinstance(item, dict):
            out.append(dict(item))
    return out or None


def _run_payload(
    task: str,
    *,
    message: str | None = None,
    session_id: str | None = None,
    attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    stream: bool = False,
) -> dict[str, Any]:
    text = (message if message is not None else task) or ""
    payload: dict[str, Any] = {"message": text, "stream": stream}
    if session_id:
        payload["session_id"] = session_id
    serialized = _serialize_attachments(attachments)
    if serialized:
        payload["attachments"] = serialized
    return payload


class AgentsResource:
    """Synchronous operations for discovering, building, running, editing, and managing Tectonic agents."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def list(self) -> AgentListResponse:
        return AgentListResponse.model_validate(self._t.json("GET", "/v1/agents"))

    def get(self, target: str) -> AgentInspectResponse:
        encoded = _encode_target(target)
        return AgentInspectResponse.model_validate(self._t.json("GET", f"/v1/agents/inspect/{encoded}"))

    def discover(self, query: str, *, min_score: float = 0.2) -> AgentDiscoveryResult:
        raw = self._t.json("POST", "/v1/agents/discover", json_body={"query": query, "min_score": min_score}, retry=False)
        return AgentDiscoveryResult.model_validate(raw)

    def build(
        self,
        prompt: str,
        *,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        body: dict[str, Any] = {"prompt": prompt}
        if session_id:
            body["session_id"] = session_id
        serialized = _serialize_attachments(attachments)
        if serialized:
            body["attachments"] = serialized
        return AgentRunResult.model_validate(self._t.json("POST", "/v1/agents/build", json_body=body, retry=False))

    def run(
        self,
        agent_id: str = "agent_builder",
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        encoded = _encode_target(agent_id)
        body = _run_payload(task, message=message, session_id=session_id, attachments=attachments, stream=False)
        path = f"/v1/agents/{encoded}/run" if encoded else "/v1/agents/run"
        return AgentRunResult.model_validate(self._t.json("POST", path, json_body=body, retry=False))

    def stream(
        self,
        agent_id: str = "agent_builder",
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> Iterator[StreamEvent]:
        encoded = _encode_target(agent_id)
        body = _run_payload(task, message=message, session_id=session_id, attachments=attachments, stream=True)
        path = f"/v1/agents/{encoded}/run" if encoded else "/v1/agents/run"
        return self._t.stream_sse("POST", path, json_body=body)

    def list_models(self) -> list[ModelDescriptor]:
        raw = self._t.json("GET", "/v1/models")
        return [ModelDescriptor.model_validate(m) for m in raw.get("data") or []]

    def chat(
        self,
        *,
        model: str = "agent_builder",
        messages: list[dict[str, Any]],
        session_id: str | None = None,
    ) -> ChatCompletionResponse:
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": False}
        if session_id:
            body["session_id"] = session_id
        return ChatCompletionResponse.model_validate(self._t.json("POST", "/v1/chat/completions", json_body=body, retry=False))

    def chat_stream(
        self,
        *,
        model: str = "agent_builder",
        messages: list[dict[str, Any]],
        session_id: str | None = None,
    ) -> Iterator[StreamEvent]:
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": True}
        if session_id:
            body["session_id"] = session_id
        return self._t.stream_sse("POST", "/v1/chat/completions", json_body=body)

    def get_files(self, agent_name: str) -> dict[str, str]:
        raw = self._t.json("GET", f"/v1/agents/{quote(agent_name, safe='')}/files")
        return dict(raw.get("files") or {})

    def save_file(self, agent_name: str, file_path: str, content: str) -> dict[str, Any]:
        return self._t.json(
            "PUT",
            f"/v1/agents/{quote(agent_name, safe='')}/files",
            json_body={"filePath": file_path, "content": content},
        )

    def get_env(self, agent_name: str) -> AgentEnvConfig:
        raw = self._t.json("GET", f"/v1/agents/{quote(agent_name, safe='')}/env")
        return AgentEnvConfig.model_validate(raw)

    def save_env(self, agent_name: str, *, api_key: str, model: str = "gemini-3.6-flash") -> dict[str, Any]:
        return self._t.json(
            "PUT",
            f"/v1/agents/{quote(agent_name, safe='')}/env",
            json_body={"apiKey": api_key, "model": model},
        )

    def edit(self, target: str, request: str, *, session_id: str | None = None) -> AgentEditResult:
        body: dict[str, Any] = {"request": request}
        if session_id:
            body["session_id"] = session_id
        raw = self._t.json("POST", f"/v1/agents/{_encode_target(target)}/edit", json_body=body, retry=False)
        return AgentEditResult.model_validate(raw)

    def undo_edit(self, target: str) -> AgentUndoResult:
        raw = self._t.json("POST", f"/v1/agents/{_encode_target(target)}/edit/undo", json_body={}, retry=False)
        return AgentUndoResult.model_validate(raw)

    def edits(self, target: str) -> AgentEditHistory:
        raw = self._t.json("GET", f"/v1/agents/{_encode_target(target)}/edits")
        return AgentEditHistory.model_validate(raw)

    def delete(self, target: str) -> dict[str, Any]:
        return self._t.json("DELETE", f"/v1/agents/{_encode_target(target)}")


class AsyncAgentsResource:
    """Asynchronous operations for discovering, building, running, editing, and managing Tectonic agents."""

    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def list(self) -> AgentListResponse:
        return AgentListResponse.model_validate(await self._t.json("GET", "/v1/agents"))

    async def get(self, target: str) -> AgentInspectResponse:
        encoded = _encode_target(target)
        return AgentInspectResponse.model_validate(await self._t.json("GET", f"/v1/agents/inspect/{encoded}"))

    async def discover(self, query: str, *, min_score: float = 0.2) -> AgentDiscoveryResult:
        raw = await self._t.json("POST", "/v1/agents/discover", json_body={"query": query, "min_score": min_score}, retry=False)
        return AgentDiscoveryResult.model_validate(raw)

    async def build(
        self,
        prompt: str,
        *,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        body: dict[str, Any] = {"prompt": prompt}
        if session_id:
            body["session_id"] = session_id
        serialized = _serialize_attachments(attachments)
        if serialized:
            body["attachments"] = serialized
        return AgentRunResult.model_validate(await self._t.json("POST", "/v1/agents/build", json_body=body, retry=False))

    async def run(
        self,
        agent_id: str = "agent_builder",
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        encoded = _encode_target(agent_id)
        body = _run_payload(task, message=message, session_id=session_id, attachments=attachments, stream=False)
        path = f"/v1/agents/{encoded}/run" if encoded else "/v1/agents/run"
        return AgentRunResult.model_validate(await self._t.json("POST", path, json_body=body, retry=False))

    def stream(
        self,
        agent_id: str = "agent_builder",
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AsyncIterator[StreamEvent]:
        encoded = _encode_target(agent_id)
        body = _run_payload(task, message=message, session_id=session_id, attachments=attachments, stream=True)
        path = f"/v1/agents/{encoded}/run" if encoded else "/v1/agents/run"
        return self._t.stream_sse("POST", path, json_body=body)

    async def list_models(self) -> list[ModelDescriptor]:
        raw = await self._t.json("GET", "/v1/models")
        return [ModelDescriptor.model_validate(m) for m in raw.get("data") or []]

    async def chat(
        self,
        *,
        model: str = "agent_builder",
        messages: list[dict[str, Any]],
        session_id: str | None = None,
    ) -> ChatCompletionResponse:
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": False}
        if session_id:
            body["session_id"] = session_id
        return ChatCompletionResponse.model_validate(await self._t.json("POST", "/v1/chat/completions", json_body=body, retry=False))

    def chat_stream(
        self,
        *,
        model: str = "agent_builder",
        messages: list[dict[str, Any]],
        session_id: str | None = None,
    ) -> AsyncIterator[StreamEvent]:
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": True}
        if session_id:
            body["session_id"] = session_id
        return self._t.stream_sse("POST", "/v1/chat/completions", json_body=body)

    async def get_files(self, agent_name: str) -> dict[str, str]:
        raw = await self._t.json("GET", f"/v1/agents/{quote(agent_name, safe='')}/files")
        return dict(raw.get("files") or {})

    async def save_file(self, agent_name: str, file_path: str, content: str) -> dict[str, Any]:
        return await self._t.json(
            "PUT",
            f"/v1/agents/{quote(agent_name, safe='')}/files",
            json_body={"filePath": file_path, "content": content},
        )

    async def get_env(self, agent_name: str) -> AgentEnvConfig:
        raw = await self._t.json("GET", f"/v1/agents/{quote(agent_name, safe='')}/env")
        return AgentEnvConfig.model_validate(raw)

    async def save_env(self, agent_name: str, *, api_key: str, model: str = "gemini-3.6-flash") -> dict[str, Any]:
        return await self._t.json(
            "PUT",
            f"/v1/agents/{quote(agent_name, safe='')}/env",
            json_body={"apiKey": api_key, "model": model},
        )

    async def edit(self, target: str, request: str, *, session_id: str | None = None) -> AgentEditResult:
        body: dict[str, Any] = {"request": request}
        if session_id:
            body["session_id"] = session_id
        raw = await self._t.json("POST", f"/v1/agents/{_encode_target(target)}/edit", json_body=body, retry=False)
        return AgentEditResult.model_validate(raw)

    async def undo_edit(self, target: str) -> AgentUndoResult:
        raw = await self._t.json("POST", f"/v1/agents/{_encode_target(target)}/edit/undo", json_body={}, retry=False)
        return AgentUndoResult.model_validate(raw)

    async def edits(self, target: str) -> AgentEditHistory:
        raw = await self._t.json("GET", f"/v1/agents/{_encode_target(target)}/edits")
        return AgentEditHistory.model_validate(raw)

    async def delete(self, target: str) -> dict[str, Any]:
        return await self._t.json("DELETE", f"/v1/agents/{_encode_target(target)}")
