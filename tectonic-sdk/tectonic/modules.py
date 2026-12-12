"""Direct platform module invocation plus Guardrails, Intent, PromptOps, FinOps, Audit, and Images helpers."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from ._transport import AsyncTransport, SyncTransport
from .types import ModuleDescriptor, ModuleResult


def _clean_dict(**kwargs: Any) -> dict[str, Any]:
    return {k: v for k, v in kwargs.items() if v is not None}


class ModulesResource:
    """List and invoke any Tectonic platform runtime module."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def list(self) -> list[ModuleDescriptor]:
        raw = self._t.json("GET", "/v1/modules")
        return [ModuleDescriptor.model_validate(m) for m in raw.get("modules") or []]

    def invoke(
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
        return self._t.invoke_module(
            module,
            operation,
            payload,
            agent_id=agent_id,
            session_id=session_id,
            team=team,
            raise_on_error=raise_on_error,
        )


class AsyncModulesResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def list(self) -> list[ModuleDescriptor]:
        raw = await self._t.json("GET", "/v1/modules")
        return [ModuleDescriptor.model_validate(m) for m in raw.get("modules") or []]

    async def invoke(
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
        return await self._t.invoke_module(
            module,
            operation,
            payload,
            agent_id=agent_id,
            session_id=session_id,
            team=team,
            raise_on_error=raise_on_error,
        )


class GuardrailsResource:
    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def check_input(self, text: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("guardrails", "check_input", {"text": text}).data or {})

    def check_output(self, text: str, *, context: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("guardrails", "check_output", _clean_dict(text=text, context=context)).data or {})

    def redact_pii(self, text: str, *, entity_types: list[str] | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("guardrails", "redact_pii", _clean_dict(text=text, entity_types=entity_types)).data or {})

    def configure_profile(
        self,
        *,
        denied_topics: list[str] | None = None,
        enabled_checks: list[str] | None = None,
        pii_entity_types: list[str] | None = None,
        groundedness_threshold: float = 0.85,
    ) -> dict[str, Any]:
        body = _clean_dict(
            denied_topics=denied_topics,
            enabled_checks=enabled_checks,
            pii_entity_types=pii_entity_types,
            groundedness_threshold=groundedness_threshold,
        )
        return dict(self._t.invoke_module("guardrails", "configure_profile", body).data or {})

    def stats(self) -> dict[str, Any]:
        return dict(self._t.invoke_module("guardrails", "stats", {}).data or {})


class AsyncGuardrailsResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def check_input(self, text: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("guardrails", "check_input", {"text": text})).data or {})

    async def check_output(self, text: str, *, context: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("guardrails", "check_output", _clean_dict(text=text, context=context))).data or {})

    async def redact_pii(self, text: str, *, entity_types: list[str] | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("guardrails", "redact_pii", _clean_dict(text=text, entity_types=entity_types))).data or {})

    async def configure_profile(
        self,
        *,
        denied_topics: list[str] | None = None,
        enabled_checks: list[str] | None = None,
        pii_entity_types: list[str] | None = None,
        groundedness_threshold: float = 0.85,
    ) -> dict[str, Any]:
        body = _clean_dict(
            denied_topics=denied_topics,
            enabled_checks=enabled_checks,
            pii_entity_types=pii_entity_types,
            groundedness_threshold=groundedness_threshold,
        )
        return dict((await self._t.invoke_module("guardrails", "configure_profile", body)).data or {})

    async def stats(self) -> dict[str, Any]:
        return dict((await self._t.invoke_module("guardrails", "stats", {})).data or {})


class IntentResource:
    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def classify(self, text: str, *, agent_id: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("intent_detection", "classify", {"text": text}, agent_id=agent_id).data or {})

    def define_taxonomy(self, intents: list[dict[str, Any]], *, agent_id: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("intent_detection", "define_taxonomy", {"intents": intents}, agent_id=agent_id).data or {})

    def get_taxonomy(self, *, agent_id: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("intent_detection", "get_taxonomy", {}, agent_id=agent_id).data or {})


class AsyncIntentResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def classify(self, text: str, *, agent_id: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("intent_detection", "classify", {"text": text}, agent_id=agent_id)).data or {})

    async def define_taxonomy(self, intents: list[dict[str, Any]], *, agent_id: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("intent_detection", "define_taxonomy", {"intents": intents}, agent_id=agent_id)).data or {})

    async def get_taxonomy(self, *, agent_id: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("intent_detection", "get_taxonomy", {}, agent_id=agent_id)).data or {})


class PromptOpsResource:
    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def list(self) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "list_prompts", {}).data or {})

    def versions(self, prompt_name: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "versions", {"prompt_name": prompt_name}).data or {})

    def get_version(self, version_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "get_version", {"version_id": version_id}).data or {})

    def register(self, prompt_name: str, template: str, *, version: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "register", _clean_dict(prompt_name=prompt_name, template=template, version=version)).data or {})

    def promote(self, version_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "promote", {"version_id": version_id}).data or {})

    def rollback(self, version_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "rollback", {"version_id": version_id}).data or {})

    def start_ab_test(self, candidate_version_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "start_ab_test", {"candidate_version_id": candidate_version_id}).data or {})

    def ab_status(self, ab_test_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "ab_status", {"ab_test_id": ab_test_id}).data or {})

    def conclude_ab_test(self, ab_test_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "conclude_ab_test", {"ab_test_id": ab_test_id}).data or {})

    def record_outcome(
        self,
        prompt_name: str,
        passed: bool,
        *,
        session_id: str | None = None,
        version_id: str | None = None,
    ) -> dict[str, Any]:
        body = _clean_dict(prompt_name=prompt_name, passed=passed, session_id=session_id, version_id=version_id)
        return dict(self._t.invoke_module("promptops", "record_outcome", body).data or {})

    def resolve(self, prompt_name: str, *, default: str = "", session_id: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "resolve", {"prompt_name": prompt_name, "default": default}, session_id=session_id).data or {})

    def check_drift(self, version_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "check_drift", {"version_id": version_id}).data or {})

    def propose_improvement(self, version_id: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("promptops", "propose_improvement", {"version_id": version_id}).data or {})


class AsyncPromptOpsResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def list(self) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "list_prompts", {})).data or {})

    async def versions(self, prompt_name: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "versions", {"prompt_name": prompt_name})).data or {})

    async def get_version(self, version_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "get_version", {"version_id": version_id})).data or {})

    async def register(self, prompt_name: str, template: str, *, version: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "register", _clean_dict(prompt_name=prompt_name, template=template, version=version))).data or {})

    async def promote(self, version_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "promote", {"version_id": version_id})).data or {})

    async def rollback(self, version_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "rollback", {"version_id": version_id})).data or {})

    async def start_ab_test(self, candidate_version_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "start_ab_test", {"candidate_version_id": candidate_version_id})).data or {})

    async def ab_status(self, ab_test_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "ab_status", {"ab_test_id": ab_test_id})).data or {})

    async def conclude_ab_test(self, ab_test_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "conclude_ab_test", {"ab_test_id": ab_test_id})).data or {})

    async def record_outcome(
        self,
        prompt_name: str,
        passed: bool,
        *,
        session_id: str | None = None,
        version_id: str | None = None,
    ) -> dict[str, Any]:
        body = _clean_dict(prompt_name=prompt_name, passed=passed, session_id=session_id, version_id=version_id)
        return dict((await self._t.invoke_module("promptops", "record_outcome", body)).data or {})

    async def resolve(self, prompt_name: str, *, default: str = "", session_id: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "resolve", {"prompt_name": prompt_name, "default": default}, session_id=session_id)).data or {})

    async def check_drift(self, version_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "check_drift", {"version_id": version_id})).data or {})

    async def propose_improvement(self, version_id: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("promptops", "propose_improvement", {"version_id": version_id})).data or {})


class FinOpsResource:
    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def report(self, *, team: str | None = None, period: str = "monthly") -> dict[str, Any]:
        return dict(self._t.invoke_module("finops", "report", _clean_dict(team=team, period=period), team=team).data or {})

    def check(self, *, team: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("finops", "check", _clean_dict(team=team), team=team).data or {})

    def set_budget(
        self,
        team: str,
        limit_usd: float,
        *,
        period: str = "monthly",
        alert_threshold: float = 0.8,
        enforcement: str = "alert",
    ) -> dict[str, Any]:
        body = {
            "team": team,
            "limit_usd": limit_usd,
            "period": period,
            "alert_threshold": alert_threshold,
            "enforcement": enforcement,
        }
        return dict(self._t.invoke_module("finops", "set_budget", body, team=team).data or {})

    def rates(self) -> dict[str, Any]:
        return dict(self._t.invoke_module("finops", "rates", {}).data or {})

    def set_rate(self, model: str, input_per_mtok: float, output_per_mtok: float) -> dict[str, Any]:
        return dict(
            self._t.invoke_module(
                "finops",
                "set_rate",
                {"model": model, "input_per_mtok": input_per_mtok, "output_per_mtok": output_per_mtok},
            ).data
            or {}
        )

    def optimise(self, team: str) -> dict[str, Any]:
        return dict(self._t.invoke_module("finops", "optimise", {"team": team}, team=team).data or {})

    def recommendations(self, *, team: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("finops", "recommendations", _clean_dict(team=team), team=team).data or {})


class AsyncFinOpsResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def report(self, *, team: str | None = None, period: str = "monthly") -> dict[str, Any]:
        return dict((await self._t.invoke_module("finops", "report", _clean_dict(team=team, period=period), team=team)).data or {})

    async def check(self, *, team: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("finops", "check", _clean_dict(team=team), team=team)).data or {})

    async def set_budget(
        self,
        team: str,
        limit_usd: float,
        *,
        period: str = "monthly",
        alert_threshold: float = 0.8,
        enforcement: str = "alert",
    ) -> dict[str, Any]:
        body = {
            "team": team,
            "limit_usd": limit_usd,
            "period": period,
            "alert_threshold": alert_threshold,
            "enforcement": enforcement,
        }
        return dict((await self._t.invoke_module("finops", "set_budget", body, team=team)).data or {})

    async def rates(self) -> dict[str, Any]:
        return dict((await self._t.invoke_module("finops", "rates", {})).data or {})

    async def set_rate(self, model: str, input_per_mtok: float, output_per_mtok: float) -> dict[str, Any]:
        return dict(
            (
                await self._t.invoke_module(
                    "finops",
                    "set_rate",
                    {"model": model, "input_per_mtok": input_per_mtok, "output_per_mtok": output_per_mtok},
                )
            ).data
            or {}
        )

    async def optimise(self, team: str) -> dict[str, Any]:
        return dict((await self._t.invoke_module("finops", "optimise", {"team": team}, team=team)).data or {})

    async def recommendations(self, *, team: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("finops", "recommendations", _clean_dict(team=team), team=team)).data or {})


class AuditResource:
    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def query(
        self,
        *,
        event_type: str | None = None,
        source: str | None = None,
        agent_id: str | None = None,
        team: str | None = None,
        since: str | None = None,
        until: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        body = _clean_dict(
            event_type=event_type,
            source=source,
            agent_id=agent_id,
            team=team,
            since=since,
            until=until,
            limit=limit,
            offset=offset,
        )
        return dict(self._t.invoke_module("auditability", "query", body, team=team).data or {})

    def ask(self, question: str, *, limit: int = 50) -> dict[str, Any]:
        return dict(self._t.invoke_module("auditability", "ask", {"question": question, "limit": limit}).data or {})

    def verify(self) -> dict[str, Any]:
        return dict(self._t.invoke_module("auditability", "verify", {}).data or {})

    def export(self, *, event_type: str | None = None, source: str | None = None) -> dict[str, Any]:
        return dict(self._t.invoke_module("auditability", "export", _clean_dict(event_type=event_type, source=source)).data or {})

    def record_event(self, event_type: str, *, payload: dict[str, Any] | None = None, team: str | None = None) -> dict[str, Any]:
        body = _clean_dict(event_type=event_type, payload=payload or {}, team=team)
        return dict(self._t.invoke_module("auditability", "record_event", body, team=team).data or {})

    def stats(self) -> dict[str, Any]:
        return dict(self._t.invoke_module("auditability", "stats", {}).data or {})


class AsyncAuditResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def query(
        self,
        *,
        event_type: str | None = None,
        source: str | None = None,
        agent_id: str | None = None,
        team: str | None = None,
        since: str | None = None,
        until: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        body = _clean_dict(
            event_type=event_type,
            source=source,
            agent_id=agent_id,
            team=team,
            since=since,
            until=until,
            limit=limit,
            offset=offset,
        )
        return dict((await self._t.invoke_module("auditability", "query", body, team=team)).data or {})

    async def ask(self, question: str, *, limit: int = 50) -> dict[str, Any]:
        return dict((await self._t.invoke_module("auditability", "ask", {"question": question, "limit": limit})).data or {})

    async def verify(self) -> dict[str, Any]:
        return dict((await self._t.invoke_module("auditability", "verify", {})).data or {})

    async def export(self, *, event_type: str | None = None, source: str | None = None) -> dict[str, Any]:
        return dict((await self._t.invoke_module("auditability", "export", _clean_dict(event_type=event_type, source=source))).data or {})

    async def record_event(self, event_type: str, *, payload: dict[str, Any] | None = None, team: str | None = None) -> dict[str, Any]:
        body = _clean_dict(event_type=event_type, payload=payload or {}, team=team)
        return dict((await self._t.invoke_module("auditability", "record_event", body, team=team)).data or {})

    async def stats(self) -> dict[str, Any]:
        return dict((await self._t.invoke_module("auditability", "stats", {})).data or {})


class ImagesResource:
    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def generate(
        self,
        prompt: str,
        *,
        aspect_ratio: str = "1:1",
        count: int = 1,
        style: str = "auto",
    ) -> dict[str, Any]:
        return self._t.json(
            "POST",
            "/v1/images/generate",
            json_body={"prompt": prompt, "aspect_ratio": aspect_ratio, "count": count, "style": style},
            retry=False,
        )

    def recent(self) -> dict[str, Any]:
        return self._t.json("GET", "/v1/images/recent")

    def download(self, image_id: str) -> bytes:
        return self._t.request("GET", f"/v1/media/images/{quote(image_id, safe='')}", params={"download": "true"}).content


class AsyncImagesResource:
    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def generate(
        self,
        prompt: str,
        *,
        aspect_ratio: str = "1:1",
        count: int = 1,
        style: str = "auto",
    ) -> dict[str, Any]:
        return await self._t.json(
            "POST",
            "/v1/images/generate",
            json_body={"prompt": prompt, "aspect_ratio": aspect_ratio, "count": count, "style": style},
            retry=False,
        )

    async def recent(self) -> dict[str, Any]:
        return await self._t.json("GET", "/v1/images/recent")

    async def download(self, image_id: str) -> bytes:
        resp = await self._t.request("GET", f"/v1/media/images/{quote(image_id, safe='')}", params={"download": "true"})
        return resp.content
