"""Execution run submission, status monitoring, polling, and cancellation."""

from __future__ import annotations

import asyncio
import time
from typing import Any, Sequence
from urllib.parse import quote

from ._transport import AsyncTransport, SyncTransport
from .agents import _serialize_attachments
from .exceptions import TimeoutError
from .types import ChatAttachment, RunRecord

_TERMINAL_STATES = frozenset({"completed", "failed", "cancelled"})


def _create_run_payload(
    target: str,
    task: str,
    *,
    message: str | None = None,
    session_id: str | None = None,
    attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
    kind: str = "agent",
    wait: bool = False,
) -> dict[str, Any]:
    text = (message if message is not None else task) or ""
    body: dict[str, Any] = {"target": target, "message": text, "kind": kind, "wait": wait}
    if session_id:
        body["session_id"] = session_id
    serialized = _serialize_attachments(attachments)
    if serialized:
        body["attachments"] = serialized
    return body


class RunsResource:
    """Synchronous execution run tracking, polling, and cancellation."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def create(
        self,
        target: str,
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
        kind: str = "agent",
        wait: bool = False,
    ) -> RunRecord:
        body = _create_run_payload(
            target,
            task,
            message=message,
            session_id=session_id,
            attachments=attachments,
            kind=kind,
            wait=wait,
        )
        return RunRecord.model_validate(self._t.json("POST", "/v1/runs", json_body=body, retry=False))

    def get(self, run_id: str) -> RunRecord:
        return RunRecord.model_validate(self._t.json("GET", f"/v1/runs/{quote(run_id, safe='')}"))

    def list(self, *, status: str | None = None, target: str | None = None, limit: int = 50) -> list[RunRecord]:
        params: dict[str, Any] = {"limit": limit}
        if status:
            params["status"] = status
        if target:
            params["target"] = target
        raw = self._t.json("GET", "/v1/runs", params=params)
        return [RunRecord.model_validate(r) for r in raw.get("runs") or []]

    def wait(self, run_id: str, *, poll_interval: float = 1.0, timeout: float = 300.0) -> RunRecord:
        deadline = time.monotonic() + timeout
        interval = max(0.05, float(poll_interval))
        while True:
            rec = self.get(run_id)
            if rec.status in _TERMINAL_STATES:
                return rec
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Timed out waiting for run '{run_id}' (last status: {rec.status})")
            time.sleep(min(interval, max(0.05, deadline - time.monotonic())))

    def stop(self, run_id: str) -> dict[str, Any]:
        return self._t.json("POST", f"/v1/runs/{quote(run_id, safe='')}/stop", json_body={}, retry=False)

    def stop_session(self, *, session_id: str | None = None, app_name: str = "agent_builder") -> dict[str, Any]:
        body: dict[str, Any] = {"app_name": app_name}
        if session_id:
            body["session_id"] = session_id
        return self._t.json("POST", "/v1/runs/stop", json_body=body, retry=False)


class AsyncRunsResource:
    """Asynchronous execution run tracking, polling, and cancellation."""

    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def create(
        self,
        target: str,
        task: str = "",
        *,
        message: str | None = None,
        session_id: str | None = None,
        attachments: Sequence[ChatAttachment | dict[str, Any]] | None = None,
        kind: str = "agent",
        wait: bool = False,
    ) -> RunRecord:
        body = _create_run_payload(
            target,
            task,
            message=message,
            session_id=session_id,
            attachments=attachments,
            kind=kind,
            wait=wait,
        )
        return RunRecord.model_validate(await self._t.json("POST", "/v1/runs", json_body=body, retry=False))

    async def get(self, run_id: str) -> RunRecord:
        return RunRecord.model_validate(await self._t.json("GET", f"/v1/runs/{quote(run_id, safe='')}"))

    async def list(self, *, status: str | None = None, target: str | None = None, limit: int = 50) -> list[RunRecord]:
        params: dict[str, Any] = {"limit": limit}
        if status:
            params["status"] = status
        if target:
            params["target"] = target
        raw = await self._t.json("GET", "/v1/runs", params=params)
        return [RunRecord.model_validate(r) for r in raw.get("runs") or []]

    async def wait(self, run_id: str, *, poll_interval: float = 1.0, timeout: float = 300.0) -> RunRecord:
        deadline = time.monotonic() + timeout
        interval = max(0.05, float(poll_interval))
        while True:
            rec = await self.get(run_id)
            if rec.status in _TERMINAL_STATES:
                return rec
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Timed out waiting for run '{run_id}' (last status: {rec.status})")
            await asyncio.sleep(min(interval, max(0.05, deadline - time.monotonic())))

    async def stop(self, run_id: str) -> dict[str, Any]:
        return await self._t.json("POST", f"/v1/runs/{quote(run_id, safe='')}/stop", json_body={}, retry=False)

    async def stop_session(self, *, session_id: str | None = None, app_name: str = "agent_builder") -> dict[str, Any]:
        body: dict[str, Any] = {"app_name": app_name}
        if session_id:
            body["session_id"] = session_id
        return await self._t.json("POST", "/v1/runs/stop", json_body=body, retry=False)
