"""One model everywhere: generated agentic workflows run on the model the Agent Builder currently uses.

The Builder's model is a placeholder (``shared_libraries.constants.MODEL``, a ``StudioModel``): every call
resolves to the signed-in user's choice in the Studio — the platform default, or their custom model — so
switching it in the Builder settings applies immediately. This plugin points every agent of a generated
project at that same placeholder before each run: the root agent, its sub-agents and the specialists it
calls as AgentTools, whatever model their generated code names (that model is only the fallback for
running the project standalone, outside the Studio).
"""

from __future__ import annotations

from contextvars import Token
from typing import Any

from google.adk.agents import LlmAgent
from google.adk.models.anthropic_llm import AnthropicLlm
from google.adk.models.google_llm import Gemini
from google.adk.models.lite_llm import LiteLlm
from google.adk.plugins.base_plugin import BasePlugin
from google.adk.tools.agent_tool import AgentTool

from . import mcp_connectors, model_router, model_settings, org_policy  # noqa: F401  (installs the per-user resolver on MODEL)
from .shared_libraries.constants import MODEL
from .tracing import logger
from .workspace import current_user

BUILDER_APP = "agent_builder"
# What generated code configures: a model name or a stock provider adapter (constants.MODEL is a LiteLlm).
# A bespoke BaseLlm subclass is deliberate custom code (or a test double) and is left as written.
_STOCK_MODELS = (LiteLlm, Gemini, AnthropicLlm)


def _replaceable(model: Any) -> bool:
    return model is not MODEL and (not model or isinstance(model, str) or isinstance(model, _STOCK_MODELS))


def bind_studio_model(agent: Any, _seen: set[int] | None = None) -> int:
    """Point ``agent`` and every agent below it at the Builder's model. Returns how many were changed."""
    seen = _seen if _seen is not None else set()
    if agent is None or id(agent) in seen:
        return 0
    seen.add(id(agent))
    changed = 0
    if isinstance(agent, LlmAgent) and _replaceable(agent.model):
        agent.model = MODEL
        changed += 1
    for sub in getattr(agent, "sub_agents", None) or []:
        changed += bind_studio_model(sub, seen)
    for tool in getattr(agent, "tools", None) or []:
        if isinstance(tool, AgentTool):
            changed += bind_studio_model(tool.agent, seen)
    return changed


def _caller_org_id() -> str:
    try:
        uid = current_user()
        if uid:
            from . import auth

            user = auth.get_user(uid)
            if user and user.get("org_id"):
                return str(user["org_id"])
    except Exception:
        pass
    return "default"


class WorkflowModelPlugin(BasePlugin):
    def __init__(self, name: str = "tectonic_workflow_model", *, router_fn: model_router.RouterCallFn | None = None) -> None:
        super().__init__(name=name)
        self._tokens: dict[str, Token] = {}
        self._agent_tokens: dict[str, Token] = {}
        self._policy_tokens: dict[str, Token] = {}
        self._router_fn = router_fn

    def _clear_token(self, invocation_context: Any) -> None:
        inv_id = str(getattr(invocation_context, "invocation_id", "") or id(invocation_context))
        token = self._tokens.pop(inv_id, None)
        if token is not None:
            try:
                model_router.reset_routed_model(token)
            except ValueError:
                pass
        policy_tok = self._policy_tokens.pop(inv_id, None)
        if policy_tok is not None:
            try:
                org_policy.reset_current_policy(policy_tok)
            except ValueError:
                pass

    async def before_run_callback(self, *, invocation_context: Any) -> None:
        if getattr(invocation_context, "app_name", None) != BUILDER_APP:  # the Builder already uses MODEL
            bind_studio_model(getattr(invocation_context, "agent", None))
        try:
            mcp_connectors.bind_mcp_toolset(getattr(invocation_context, "agent", None))
        except Exception as exc:
            logger.debug("MCP toolset binding skipped: %s", exc)

        org_id = _caller_org_id()
        inv_id = str(getattr(invocation_context, "invocation_id", "") or id(invocation_context))
        try:
            policy = org_policy.get_org_policy(org_id)
            self._policy_tokens[inv_id] = org_policy.set_current_policy(policy)
        except Exception as exc:
            logger.debug("Org policy lookup skipped for org '%s': %s", org_id, exc)

        if model_settings.has_active_custom_override():
            return None

        mode = model_settings.effective_mode()
        try:
            if mode == "tectonic_chosen" or self._router_fn is not None:
                routed = await model_router.route_invocation(
                    invocation_context,
                    org_id=org_id,
                    router_fn=self._router_fn,
                )
            else:
                # Tectonic default ('default' mode): bind admin/Tectonic default_model statically without router call.
                from . import model_registry

                reg = model_registry.get_registry(org_id)
                default_id = reg["default_model"]
                entry = model_registry.find_allowed_model(default_id, allowed_models=reg["allowed_models"]) or reg["allowed_models"][0]
                agent = getattr(invocation_context, "agent", None)
                agent_name = str(getattr(agent, "name", "") or getattr(invocation_context, "app_name", "") or "agent")
                decision = model_router.RoutingDecision(
                    model_id=entry["model_id"],
                    provider=entry["provider"],
                    reason="Using Tectonic default model (dynamic routing not enabled for this user mode).",
                    used_router_llm=False,
                    fallback=False,
                    agent_name=agent_name,
                    org_id=org_id,
                )
                routed = model_router.build_routed_delegate(
                    decision,
                    allowed_models=reg["allowed_models"],
                    default_model=default_id,
                )
            if routed is not None:
                delegate, decision = routed
                inv_id = str(getattr(invocation_context, "invocation_id", "") or id(invocation_context))
                self._tokens[inv_id] = model_router.set_routed_model(delegate, decision)
                session = getattr(invocation_context, "session", None)
                state = getattr(session, "state", None)
                if isinstance(state, dict):
                    state["_routed_model"] = decision.to_dict()
        except Exception as exc:
            logger.warning("Dynamic model routing skipped for run (%s); using default MODEL.", exc)
        return None

    async def before_agent_callback(self, *, agent: Any, callback_context: Any) -> None:
        """Within a Tectonic chosen run, route specialist sub-agents by task weight (small vs high-end)."""
        if model_settings.has_active_custom_override():
            return None
        if model_settings.effective_mode() != "tectonic_chosen":
            return None

        inv = getattr(callback_context, "_invocation_context", None)
        root_agent = getattr(inv, "agent", None)
        agent_name = str(getattr(agent, "name", "") or "")
        root_name = str(getattr(root_agent, "name", "") or "")
        if not agent_name or agent_name == root_name:
            return None

        try:
            org_id = _caller_org_id()
            task_text = model_router.extract_task_text(callback_context)
            routed = model_router.select_model_for_subagent(
                agent_name,
                agent_description=str(getattr(agent, "description", "") or ""),
                task_text=task_text,
                org_id=org_id,
                session_id=str(getattr(getattr(inv, "session", None), "id", "") or "") or None,
            )
            if routed is not None:
                delegate, decision = routed
                inv_id = str(getattr(callback_context, "invocation_id", "") or id(callback_context))
                key = f"{inv_id}:{agent_name}"
                self._agent_tokens[key] = model_router.set_routed_model(delegate, decision)
        except Exception as exc:
            logger.debug("Sub-agent tier routing skipped (%s): %s", agent_name, exc)
        return None

    async def after_agent_callback(self, *, agent: Any, callback_context: Any) -> None:
        inv_id = str(getattr(callback_context, "invocation_id", "") or id(callback_context))
        agent_name = str(getattr(agent, "name", "") or "")
        token = self._agent_tokens.pop(f"{inv_id}:{agent_name}", None)
        if token is not None:
            try:
                model_router.reset_routed_model(token)
            except ValueError:
                pass
        return None

    async def after_run_callback(self, *, invocation_context: Any) -> None:
        inv_id = str(getattr(invocation_context, "invocation_id", "") or id(invocation_context))
        for k in [key for key in self._agent_tokens if key.startswith(f"{inv_id}:")]:
            tok = self._agent_tokens.pop(k, None)
            if tok is not None:
                try:
                    model_router.reset_routed_model(tok)
                except ValueError:
                    pass
        self._clear_token(invocation_context)
        return None

    async def on_run_error_callback(self, *, invocation_context: Any, error: Exception) -> None:
        self._clear_token(invocation_context)
        return None


workflow_model_plugin = WorkflowModelPlugin()
