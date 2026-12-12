"""Multi-agent workflow topology inspection and execution resources."""

from __future__ import annotations

from typing import Any, AsyncIterator, Iterator, Sequence
from urllib.parse import quote

from ._transport import AsyncTransport, SyncTransport
from .agents import _serialize_attachments
from .types import AgentRunResult, ChatAttachment, StreamEvent, WorkflowSummary


def _wf_payload(
    task: str,
    *,
    message: str | None = None,
    step: str | None = None,
    session_id: str | None = None,
    attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    stream: bool = False,
) -> dict[str, Any]:
    text = (message if message is not None else task) or ""
    body: dict[str, Any] = {"message": text, "stream": stream}
    if step:
        body["step"] = step
    if session_id:
        body["session_id"] = session_id
    serialized = _serialize_attachments(attachments)
    if serialized:
        body["attachments"] = serialized
    return body


class WorkflowsResource:
    """Inspect and execute Tectonic's multi-agent ADK workflows (LlmAgent, Sequential, Parallel, Loop)."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def list(self) -> list[WorkflowSummary]:
        raw = self._t.json("GET", "/v1/workflows")
        return [WorkflowSummary.model_validate(w) for w in raw.get("workflows") or []]

    def get(self, workflow_id: str) -> WorkflowSummary:
        raw = self._t.json("GET", f"/v1/workflows/{quote(workflow_id, safe='')}")
        return WorkflowSummary.model_validate(raw["workflow"])

    def create(
        self,
        prompt: str,
        *,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        """Create a new multi-agent workflow project using Tectonic's Agent Builder."""
        body: dict[str, Any] = {"prompt": prompt}
        if session_id:
            body["session_id"] = session_id
        serialized = _serialize_attachments(attachments)
        if serialized:
            body["attachments"] = serialized
        return AgentRunResult.model_validate(self._t.json("POST", "/v1/agents/build", json_body=body, retry=False))

    def run(
        self,
        workflow_id: str,
        task: str = "",
        *,
        message: str | None = None,
        step: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        body = _wf_payload(task, message=message, step=step, session_id=session_id, attachments=attachments, stream=False)
        raw = self._t.json("POST", f"/v1/workflows/{quote(workflow_id, safe='')}/run", json_body=body, retry=False)
        return AgentRunResult.model_validate(raw)

    def stream(
        self,
        workflow_id: str,
        task: str = "",
        *,
        message: str | None = None,
        step: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> Iterator[StreamEvent]:
        body = _wf_payload(task, message=message, step=step, session_id=session_id, attachments=attachments, stream=True)
        return self._t.stream_sse("POST", f"/v1/workflows/{quote(workflow_id, safe='')}/run", json_body=body)

    def run_step(
        self,
        workflow_id: str,
        step: str,
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        """Execute a single specialist sub-agent within a multi-agent workflow."""
        return self.run(
            workflow_id,
            task,
            message=message,
            step=step,
            session_id=session_id,
            attachments=attachments,
        )


class AsyncWorkflowsResource:
    """Asynchronous multi-agent workflow inspection and execution."""

    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def list(self) -> list[WorkflowSummary]:
        raw = await self._t.json("GET", "/v1/workflows")
        return [WorkflowSummary.model_validate(w) for w in raw.get("workflows") or []]

    async def get(self, workflow_id: str) -> WorkflowSummary:
        raw = await self._t.json("GET", f"/v1/workflows/{quote(workflow_id, safe='')}")
        return WorkflowSummary.model_validate(raw["workflow"])

    async def create(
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
        workflow_id: str,
        task: str = "",
        *,
        message: str | None = None,
        step: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        body = _wf_payload(task, message=message, step=step, session_id=session_id, attachments=attachments, stream=False)
        raw = await self._t.json("POST", f"/v1/workflows/{quote(workflow_id, safe='')}/run", json_body=body, retry=False)
        return AgentRunResult.model_validate(raw)

    def stream(
        self,
        workflow_id: str,
        task: str = "",
        *,
        message: str | None = None,
        step: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AsyncIterator[StreamEvent]:
        body = _wf_payload(task, message=message, step=step, session_id=session_id, attachments=attachments, stream=True)
        return self._t.stream_sse("POST", f"/v1/workflows/{quote(workflow_id, safe='')}/run", json_body=body)

    async def run_step(
        self,
        workflow_id: str,
        step: str,
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    ) -> AgentRunResult:
        return await self.run(
            workflow_id,
            task,
            message=message,
            step=step,
            session_id=session_id,
            attachments=attachments,
        )
