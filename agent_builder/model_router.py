"""Dynamic per-task model router and run-context binder.

Before an agent executes a task:
  1. Loads the organization's admin-controlled ``allowed_models`` + ``default_model`` from ``model_registry``.
  2. If ``len(allowed_models) == 1``, skips the router LLM call and uses that single model directly.
  3. Otherwise performs a fast, low-temperature (``temperature=0.0``) router call passing the task and
     allowed model metadata (``model_id``, ``provider``, ``description``) to pick the best ``model_id``.
  4. Strictly validates the returned ``model_id`` against ``allowed_models`` and checks provider readiness;
     on any router error, timeout, or invalid/unauthorized choice, falls back automatically to ``default_model``
     (or the first entry in ``allowed_models``).
  5. Binds the chosen ``BaseLlm`` delegate on a task-scoped ``ContextVar`` for ``StudioModel`` and logs
     the selected ``model_id`` and brief reason for tracing.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import threading
import time
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar, Token
from dataclasses import asdict, dataclass
from typing import Any, Awaitable, Callable, Iterator, Optional

from google.adk.models.base_llm import BaseLlm

from . import model_registry
from .tracing import logger

RouterCallFn = Callable[[str, list[dict[str, str]], str, str], Awaitable[str]]

_ROUTER_TIMEOUT_SECONDS = 6.0
_MAX_TASK_PROMPT_CHARS = 1_200
_MAX_REASON_CHARS = 200
_MAX_ROUTING_LOG_ENTRIES = 200

_routed_context: ContextVar[Optional[tuple[BaseLlm, str, "RoutingDecision"]]] = ContextVar(
    "tectonic_routed_model", default=None
)

_delegate_cache_lock = threading.Lock()
_delegate_cache: dict[tuple[str, str], BaseLlm] = {}

_logs_lock = threading.Lock()
_routing_logs: deque[dict[str, Any]] = deque(maxlen=_MAX_ROUTING_LOG_ENTRIES)


@dataclass(frozen=True)
class RoutingDecision:
    model_id: str
    provider: str
    reason: str
    used_router_llm: bool
    fallback: bool
    agent_name: str = ""
    org_id: str = "default"
    timestamp: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def is_routing_enabled() -> bool:
    return os.getenv("TECTONIC_DYNAMIC_ROUTING", "on").strip().lower() not in ("off", "0", "false", "no")


def extract_task_text(invocation_context: Any) -> str:
    """Extract concise user/task text from an ADK InvocationContext without touching session state."""
    user_content = getattr(invocation_context, "user_content", None)
    parts = getattr(user_content, "parts", None) or []
    texts: list[str] = []
    for part in parts:
        text = getattr(part, "text", None)
        if isinstance(text, str) and text.strip():
            texts.append(text.strip())
    joined = "\n".join(texts).strip()
    if len(joined) > _MAX_TASK_PROMPT_CHARS:
        return joined[:_MAX_TASK_PROMPT_CHARS] + "..."
    return joined


_LIGHTWEIGHT_AGENTS = {
    "intent_detection",
    "requirement_understanding",
    "guardrails",
    "social_harvester",
}
_HEAVYWEIGHT_AGENTS = {
    "code_generator",
    "design_critic",
    "code_critic",
    "idea_provider",
    "agent_card_manager",
    "agent_editor",
    "content_strategist",
    "insight_analyst",
}

_SMALL_MODEL_PATTERNS = re.compile(r"(flash-lite|lite|mini|nano|haiku|small|tiny|8b|7b|3b|1b|instant)", re.I)
_HEAVY_MODEL_PATTERNS = re.compile(r"(opus|fable|carbon|argon|pro\b|ultra|flagship|heavy|large|max\b|o1\b|o3\b)", re.I)
_BALANCED_MODEL_PATTERNS = re.compile(r"(sonnet|neon|hydrogen|flash\b|4o\b|medium|balanced)", re.I)

_HEAVY_TASK_RE = re.compile(
    r"\b(code|python|typescript|javascript|sql|implement|refactor|debug|architect|architecture|"
    r"multi[- ]?agent|build\s+an?\s+agent|system\s+design|generate\s+files?|ast|security|audit|"
    r"optimi[sz]e|benchmark|algorithm|database|schema|migration|deploy|kubernetes|terraform|"
    r"complex|comprehensive|in[- ]?depth|compare|analy[sz]e|strategy|synthesi[sz]e)\b",
    re.I,
)
_EASY_TASK_RE = re.compile(
    r"^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|sure|help|status|ping)\b|"
    r"\b(greet|classify|intent|extract|rename|list|check status|short summary|yes or no|"
    r"what can you do|who are you|translate|format this|quick question)\b",
    re.I,
)


def classify_model_weight(entry: dict[str, str]) -> tuple[int, str]:
    """Return ``(rank, weight_label)`` for an allowed model: ``0='small'``, ``1='balanced'``, ``2='high_end'``."""
    model_id = str(entry.get("model_id") or "").strip().lower()
    desc = str(entry.get("description") or "").strip().lower()

    # 1. Known entitlement tier takes precedence when known explicitly
    try:
        from . import entitlements

        bare = model_id.split("/")[-1]
        if bare in entitlements._MODEL_TIER:
            tier = entitlements._MODEL_TIER[bare]
            if tier == "economy":
                return 0, "small"
            if tier == "balanced":
                return 1, "balanced"
            return 2, "high_end"
    except Exception:
        pass

    # 2. Model ID & description heuristics for custom / newly registered models
    if _SMALL_MODEL_PATTERNS.search(model_id) or any(
        kw in desc for kw in ("lowest cost", "cheapest", "low latency", "fastest", "small", "lightweight", "triage", "simple")
    ):
        return 0, "small"
    if _HEAVY_MODEL_PATTERNS.search(model_id) or any(
        kw in desc for kw in ("most capable", "flagship", "heavy", "complex", "deep reasoning", "demanding", "frontier reasoning")
    ):
        return 2, "high_end"
    if _BALANCED_MODEL_PATTERNS.search(model_id) or "balanced" in desc:
        return 1, "balanced"
    return 1, "balanced"


def pick_model_for_complexity(
    allowed_models: list[dict[str, str]],
    complexity: str,
) -> dict[str, str]:
    """Pick the best-matched model in ``allowed_models`` for ``complexity`` ('easy' | 'medium' | 'heavy')."""
    ranked = sorted(enumerate(allowed_models), key=lambda pair: (classify_model_weight(pair[1])[0], pair[0]))
    if complexity == "easy":
        return ranked[0][1]
    if complexity == "heavy":
        return ranked[-1][1]
    # Medium: prefer balanced (rank == 1), else middle entry
    for _, entry in ranked:
        if classify_model_weight(entry)[0] == 1:
            return entry
    return ranked[len(ranked) // 2][1]


def classify_task_complexity(
    task_text: str,
    agent_name: str = "",
    agent_description: str = "",
) -> tuple[str, str]:
    """Classify task weight into ('easy' | 'medium' | 'heavy') with a brief trace reason."""
    name = (agent_name or "").strip().lower()
    desc = (agent_description or "").strip().lower()
    text = (task_text or "").strip()

    if name in _LIGHTWEIGHT_AGENTS:
        return "easy", f"Lightweight specialist '{agent_name}' suited for very small, fast models."
    if name in _HEAVYWEIGHT_AGENTS:
        return "heavy", f"Heavyweight specialist '{agent_name}' suited for higher-end reasoning/coding models."

    heavy_hits = len(_HEAVY_TASK_RE.findall(text))
    words = len(text.split())

    if heavy_hits >= 2 or words >= 65 or len(text) >= 420 or "```" in text:
        return "heavy", "Heavyweight task (coding, architecture, or multi-step reasoning) suited for high-end models."

    if heavy_hits == 0 and (words <= 18 or _EASY_TASK_RE.search(text)):
        return "easy", "Easy lightweight task (simple Q&A, lookup, greeting, or classification) suited for very small models."

    if any(kw in desc for kw in ("classify", "extract", "triage", "route", "intent", "guardrail", "harvest")):
        return "easy", f"Lightweight agent role '{agent_name or 'worker'}' suited for small models."
    if any(kw in desc for kw in ("code", "architect", "critic", "review", "strateg", "synthesis")):
        return "heavy", f"Heavyweight agent role '{agent_name or 'worker'}' suited for high-end models."

    if heavy_hits == 1:
        return "heavy", "Technical reasoning/implementation task suited for higher-end models."
    if words <= 28:
        return "easy", "Concise low-complexity task suited for very small models."
    return "medium", "Moderate task complexity suited for balanced models."


def _build_router_prompt(
    task_text: str,
    allowed_models: list[dict[str, str]],
    default_model: str,
    agent_name: str,
    complexity: str = "medium",
) -> str:
    small_pick = pick_model_for_complexity(allowed_models, "easy")["model_id"]
    heavy_pick = pick_model_for_complexity(allowed_models, "heavy")["model_id"]
    annotated = []
    for entry in allowed_models:
        _, weight = classify_model_weight(entry)
        annotated.append({**entry, "tier": weight})
    models_json = json.dumps(annotated, ensure_ascii=False, indent=2)
    return (
        "Select the single best model_id from allowed_models for the incoming agent task.\n"
        "Routing Policy (STRICT):\n"
        f"- EASY / lightweight tasks (greetings, short Q&A, classification, extraction, formatting, simple lookups): ALWAYS prefer the smallest/cheapest 'small' tier model (e.g. {small_pick}).\n"
        "- MEDIUM tasks: prefer a 'balanced' tier model (or 'small' if straightforward).\n"
        f"- HEAVYWEIGHT tasks (code generation, debugging, system/agent architecture, complex reasoning, critiques, long specs): ALWAYS prefer a higher-end 'high_end' tier model (e.g. {heavy_pick}).\n"
        "You MUST return valid JSON with keys \"model_id\" and \"reason\" (max 15 words).\n"
        "\"model_id\" MUST be an exact match from allowed_models.\n\n"
        f"Agent: {agent_name or 'agent'}\n"
        f"Detected task complexity: {complexity}\n"
        f"Default model: {default_model}\n"
        f"Allowed models:\n{models_json}\n\n"
        f"Task input:\n{task_text or '(empty task)'}\n\n"
        "Reply ONLY with JSON, e.g. {\"model_id\": \"...\", \"reason\": \"...\"}."
    )


def _pick_router_model(allowed_models: list[dict[str, str]], default_model: str) -> tuple[str, str]:
    """Choose the fastest available low-cost model to perform routing itself."""
    explicit = (os.getenv("TECTONIC_ROUTER_MODEL") or "").strip()
    if explicit:
        prov = model_registry._infer_provider(explicit)
        if _provider_has_key(prov):
            return explicit, prov

    google_key = _provider_has_key("google")
    anthropic_key = _provider_has_key("anthropic")

    if google_key:
        for preferred in ("gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-2.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"):
            if any(m["model_id"] == preferred for m in allowed_models):
                return preferred, "google"
        return os.getenv("GEMINI_MODEL", "gemini-3.6-flash").strip() or "gemini-3.6-flash", "google"

    if anthropic_key:
        for preferred in ("claude-haiku-5-5", "claude-sonnet-5-5"):
            if any(m["model_id"] == preferred for m in allowed_models):
                return preferred, "anthropic"
        for m in allowed_models:
            if m["provider"] == "anthropic":
                return m["model_id"], "anthropic"

    fb = model_registry.resolve_fallback_model(allowed_models=allowed_models, default_model=default_model)
    return fb["model_id"], fb["provider"]


def _provider_has_key(provider: str) -> bool:
    if provider == "google":
        return bool((os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY") or "").strip())
    if provider == "anthropic":
        return bool((os.getenv("ANTHROPIC_API_KEY") or "").strip())
    if provider == "openai":
        return bool((os.getenv("OPENAI_API_KEY") or "").strip())
    return True


async def _default_router_llm_call(
    prompt: str,
    allowed_models: list[dict[str, str]],
    default_model: str,
    agent_name: str,
) -> str:
    """Execute a fast, low-temperature (0.0) routing call using the configured provider SDK."""
    router_model, provider = _pick_router_model(allowed_models, default_model)
    if not _provider_has_key(provider):
        raise RuntimeError(f"No platform API key configured for router provider '{provider}'.")

    if provider == "google":
        from google import genai
        from google.genai import types as genai_types

        api_key = (os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY") or "").strip()
        client = genai.Client(api_key=api_key, vertexai=False)
        try:
            resp = await asyncio.wait_for(
                client.aio.models.generate_content(
                    model=router_model,
                    contents=prompt,
                    config=genai_types.GenerateContentConfig(
                        temperature=0.0,
                        max_output_tokens=160,
                        response_mime_type="application/json",
                    ),
                ),
                timeout=_ROUTER_TIMEOUT_SECONDS,
            )
            return str(getattr(resp, "text", "") or "").strip()
        finally:
            try:
                await client.aio.aclose()
            except Exception:
                pass

    if provider == "anthropic":
        from anthropic import AsyncAnthropic

        from .shared_libraries.studio_model import claude_model_id

        api_key = (os.getenv("ANTHROPIC_API_KEY") or "").strip()
        client = AsyncAnthropic(api_key=api_key, max_retries=0, timeout=_ROUTER_TIMEOUT_SECONDS)
        try:
            msg = await asyncio.wait_for(
                client.messages.create(
                    model=claude_model_id(router_model),
                    max_tokens=160,
                    temperature=0.0,
                    messages=[{"role": "user", "content": prompt}],
                ),
                timeout=_ROUTER_TIMEOUT_SECONDS,
            )
            blocks = getattr(msg, "content", None) or []
            return "".join(getattr(b, "text", "") for b in blocks if getattr(b, "text", None)).strip()
        finally:
            await client.close()

    raise RuntimeError(f"Unsupported router provider '{provider}'.")


def _parse_router_output(raw_text: str) -> tuple[str | None, str]:
    """Parse JSON (or fallback plain text) from the router response -> (model_id, reason)."""
    text = (raw_text or "").strip()
    if not text:
        return None, ""

    candidate = text
    start, end = text.find("{"), text.rfind("}")
    if start >= 0 and end > start:
        candidate = text[start : end + 1]
    try:
        parsed = json.loads(candidate)
        if isinstance(parsed, dict):
            mid = parsed.get("model_id") or parsed.get("model") or parsed.get("id")
            reason = str(parsed.get("reason") or parsed.get("explanation") or "").strip()
            return (str(mid).strip() if mid else None), reason[:_MAX_REASON_CHARS]
    except ValueError:
        pass

    first_line = text.splitlines()[0].strip().strip("`\"'")
    return (first_line or None), ""


def _record_routing_decision(decision: RoutingDecision, *, session_id: str | None = None) -> None:
    logger.info(
        "MODEL ROUTE  agent=%s org=%s model_id=%s provider=%s router_llm=%s fallback=%s reason=%s",
        decision.agent_name or "agent",
        decision.org_id,
        decision.model_id,
        decision.provider,
        decision.used_router_llm,
        decision.fallback,
        decision.reason,
    )
    entry = {**decision.to_dict(), **({"session_id": session_id} if session_id else {})}
    with _logs_lock:
        _routing_logs.append(entry)

    try:
        from .telemetry import hub

        if hub is not None:
            hub.emit(
                "MODEL_ROUTED",
                agent=decision.agent_name or "agent",
                org_id=decision.org_id,
                model_id=decision.model_id,
                provider=decision.provider,
                router_llm=decision.used_router_llm,
                fallback=decision.fallback,
                reason=decision.reason,
                session_id=session_id or "",
            )
    except Exception:
        pass


def get_routing_logs(*, org_id: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
    """Return most recent dynamic model routing decisions (newest first)."""
    with _logs_lock:
        items = list(_routing_logs)
    if org_id:
        items = [i for i in items if i.get("org_id") == org_id]
    return list(reversed(items[-max(1, min(limit, _MAX_ROUTING_LOG_ENTRIES)) :]))


async def select_model_for_task(
    task_text: str,
    *,
    allowed_models: list[dict[str, str]] | None = None,
    default_model: str | None = None,
    agent_name: str = "",
    org_id: str = "default",
    session_id: str | None = None,
    router_fn: RouterCallFn | None = None,
) -> RoutingDecision:
    """Pick and validate the best allowed model_id for ``task_text``.

    - Skips the router LLM if ``len(allowed_models) <= 1``.
    - Strictly validates the selected ``model_id`` exists in ``allowed_models``.
    - Falls back to ``default_model`` (or the first model in ``allowed_models``) on any failure.
    """
    if allowed_models is None or not allowed_models:
        reg = model_registry.get_registry(org_id)
        allowed_models = reg["allowed_models"]
        default_model = default_model or reg["default_model"]

    now = time.time()

    if len(allowed_models) == 1:
        only = allowed_models[0]
        decision = RoutingDecision(
            model_id=only["model_id"],
            provider=only["provider"],
            reason="Only one model in allowed_models; router call skipped.",
            used_router_llm=False,
            fallback=False,
            agent_name=agent_name,
            org_id=org_id,
            timestamp=now,
        )
        _record_routing_decision(decision, session_id=session_id)
        return decision

    resolved_default = model_registry.resolve_fallback_model(
        allowed_models=allowed_models, default_model=default_model, org_id=org_id
    )
    complexity, complexity_reason = classify_task_complexity(task_text, agent_name=agent_name)

    caller = router_fn or _default_router_llm_call
    prompt = _build_router_prompt(
        task_text,
        allowed_models,
        resolved_default["model_id"],
        agent_name,
        complexity=complexity,
    )

    try:
        raw_reply = await caller(prompt, allowed_models, resolved_default["model_id"], agent_name)
    except Exception as exc:
        decision = RoutingDecision(
            model_id=resolved_default["model_id"],
            provider=resolved_default["provider"],
            reason=f"Fallback to default_model ({resolved_default['model_id']}): router call failed ({exc})."[
                :_MAX_REASON_CHARS
            ],
            used_router_llm=True,
            fallback=True,
            agent_name=agent_name,
            org_id=org_id,
            timestamp=now,
        )
        _record_routing_decision(decision, session_id=session_id)
        return decision

    candidate_id, router_reason = _parse_router_output(raw_reply)
    chosen_entry, used_fallback, val_reason = model_registry.validate_or_fallback(
        candidate_id,
        allowed_models=allowed_models,
        default_model=resolved_default["model_id"],
        org_id=org_id,
    )

    if used_fallback:
        reason = val_reason[:_MAX_REASON_CHARS]
    else:
        reason = router_reason or f"[{complexity}] {complexity_reason}"

    decision = RoutingDecision(
        model_id=chosen_entry["model_id"],
        provider=chosen_entry["provider"],
        reason=reason[:_MAX_REASON_CHARS],
        used_router_llm=True,
        fallback=used_fallback,
        agent_name=agent_name,
        org_id=org_id,
        timestamp=now,
    )
    _record_routing_decision(decision, session_id=session_id)
    return decision


def select_model_for_subagent(
    agent_name: str,
    *,
    agent_description: str = "",
    task_text: str = "",
    org_id: str = "default",
    session_id: str | None = None,
) -> tuple[BaseLlm, RoutingDecision] | None:
    """Fast zero-latency tier routing for sub-agents (easy specialists -> small model; heavy -> high-end)."""
    if not is_routing_enabled():
        return None
    reg = model_registry.get_registry(org_id)
    allowed_models = reg["allowed_models"]
    default_model = reg["default_model"]
    if len(allowed_models) <= 1:
        return None

    complexity, complexity_reason = classify_task_complexity(
        task_text,
        agent_name=agent_name,
        agent_description=agent_description,
    )
    chosen = pick_model_for_complexity(allowed_models, complexity)
    decision = RoutingDecision(
        model_id=chosen["model_id"],
        provider=chosen["provider"],
        reason=complexity_reason[:_MAX_REASON_CHARS],
        used_router_llm=False,
        fallback=False,
        agent_name=agent_name,
        org_id=org_id,
        timestamp=time.time(),
    )
    _record_routing_decision(decision, session_id=session_id)
    return build_routed_delegate(
        decision,
        allowed_models=allowed_models,
        default_model=default_model,
    )


def build_routed_delegate(
    decision: RoutingDecision,
    *,
    allowed_models: list[dict[str, str]] | None = None,
    default_model: str | None = None,
) -> tuple[BaseLlm, RoutingDecision]:
    """Build or fetch a cached ``BaseLlm`` delegate for ``decision``, falling back safely if credentials fail."""
    from .shared_libraries.constants import build_model

    def _get_or_build(model_id: str) -> BaseLlm:
        key_hint = (
            os.getenv("ANTHROPIC_API_KEY", "")[:8]
            if model_registry._infer_provider(model_id) == "anthropic"
            else (os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY") or "")[:8]
        )
        cache_key = (model_id, key_hint)
        with _delegate_cache_lock:
            cached = _delegate_cache.get(cache_key)
        if cached is not None:
            return cached
        built = build_model(model_id)
        with _delegate_cache_lock:
            _delegate_cache[cache_key] = built
        return built

    try:
        return _get_or_build(decision.model_id), decision
    except Exception as primary_exc:
        models = allowed_models or model_registry.get_allowed_models(decision.org_id)
        fb = model_registry.resolve_fallback_model(
            allowed_models=models, default_model=default_model, org_id=decision.org_id
        )
        candidates = [fb] + [m for m in models if m["model_id"] != fb["model_id"]]
        for candidate in candidates:
            try:
                delegate = _get_or_build(candidate["model_id"])
                fb_decision = RoutingDecision(
                    model_id=candidate["model_id"],
                    provider=candidate["provider"],
                    reason=f"Fallback to {candidate['model_id']}: {decision.model_id} unavailable ({primary_exc})."[
                        :_MAX_REASON_CHARS
                    ],
                    used_router_llm=decision.used_router_llm,
                    fallback=True,
                    agent_name=decision.agent_name,
                    org_id=decision.org_id,
                    timestamp=time.time(),
                )
                _record_routing_decision(fb_decision)
                return delegate, fb_decision
            except Exception:
                continue
        raise


def set_routed_model(delegate: BaseLlm, decision: RoutingDecision) -> Token:
    """Bind the routed delegate for the active task/invocation context."""
    return _routed_context.set((delegate, decision.model_id, decision))


def reset_routed_model(token: Token | None) -> None:
    if token is not None:
        _routed_context.reset(token)


def current_routed_model() -> Optional[tuple[BaseLlm, str]]:
    """Return ``(delegate, model_id)`` bound for the current task, or None."""
    ctx = _routed_context.get()
    return (ctx[0], ctx[1]) if ctx is not None else None


def current_routing_decision() -> Optional[RoutingDecision]:
    ctx = _routed_context.get()
    return ctx[2] if ctx is not None else None


@contextmanager
def as_routed_model(delegate: BaseLlm, decision: RoutingDecision) -> Iterator[None]:
    token = set_routed_model(delegate, decision)
    try:
        yield
    finally:
        reset_routed_model(token)


async def route_invocation(
    invocation_context: Any,
    *,
    org_id: str = "default",
    router_fn: RouterCallFn | None = None,
) -> tuple[BaseLlm, RoutingDecision] | None:
    """Resolve, validate, and build the routed LLM for an ADK invocation."""
    if not is_routing_enabled():
        return None
    reg = model_registry.get_registry(org_id)
    agent = getattr(invocation_context, "agent", None)
    agent_name = str(getattr(agent, "name", "") or getattr(invocation_context, "app_name", "") or "agent")
    session = getattr(invocation_context, "session", None)
    session_id = str(getattr(invocation_context, "session_id", None) or getattr(session, "id", "") or "")
    task_text = extract_task_text(invocation_context)

    decision = await select_model_for_task(
        task_text,
        allowed_models=reg["allowed_models"],
        default_model=reg["default_model"],
        agent_name=agent_name,
        org_id=org_id,
        session_id=session_id or None,
        router_fn=router_fn,
    )
    return build_routed_delegate(
        decision,
        allowed_models=reg["allowed_models"],
        default_model=reg["default_model"],
    )
