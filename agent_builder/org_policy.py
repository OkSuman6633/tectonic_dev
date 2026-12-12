"""Per-organization communication tone & AI governance policies.

Every organization owns an isolated policy row in SQLite (``org_policies``):
- ``tone_preset`` + optional ``tone_instructions`` + ``enforce_tone``: lets an
  organization admin set and enforce a uniform voice/tone across all employees
  and agent workflows in their organization without affecting any other org.
- ``default_model_mode`` (``'default'`` | ``'tectonic_chosen'``) and
  ``allow_user_model_override``: lets admins lock employees to platform-managed
  model routing or allow personal BYOK overrides.
"""

from __future__ import annotations

from contextvars import ContextVar, Token
from typing import Any

from . import rbac
from .db import OrgPolicyRepository, OrganizationRepository

TONE_PRESETS: dict[str, dict[str, str]] = {
    "professional": {
        "id": "professional",
        "label": "Professional",
        "description": "Balanced, polished, solution-oriented business communication.",
        "prompt": (
            "Communicate in a clear, structured, polished, and professional business tone. "
            "Be courteous, objective, and solution-oriented."
        ),
    },
    "executive": {
        "id": "executive",
        "label": "Executive Briefing",
        "description": "Concise, high-level, decision-first framing for leadership.",
        "prompt": (
            "Communicate in an executive briefing style: lead with the bottom-line recommendation, "
            "highlight key risks and business impact, and keep supporting details crisp and scannable."
        ),
    },
    "concise": {
        "id": "concise",
        "label": "Concise & Direct",
        "description": "Minimalist, direct answers with zero filler.",
        "prompt": (
            "Keep every response maximally concise and direct. Omit filler, preambles, and repetition "
            "while preserving exact technical accuracy."
        ),
    },
    "friendly": {
        "id": "friendly",
        "label": "Friendly & Collaborative",
        "description": "Warm, encouraging, approachable tone for customer and team workflows.",
        "prompt": (
            "Maintain a warm, approachable, supportive, and collaborative tone while remaining helpful "
            "and accurate."
        ),
    },
    "technical": {
        "id": "technical",
        "label": "Technical & Rigorous",
        "description": "Engineering precision citing concrete files, caveats, and tradeoffs.",
        "prompt": (
            "Use a rigorous engineering tone: be precise about technical constraints, configurations, "
            "and edge cases, and avoid vague generalizations."
        ),
    },
    "compliance": {
        "id": "compliance",
        "label": "Compliance & Audit-Ready",
        "description": "Formal, cautious, risk-aware posture for regulated industries.",
        "prompt": (
            "Adopt a formal, cautious, compliance-ready tone. Explicitly note assumptions, boundaries, "
            "and uncertainties without making unverified claims."
        ),
    },
    "custom": {
        "id": "custom",
        "label": "Custom Organization Voice",
        "description": "Follows only the organization's custom tone guidelines below.",
        "prompt": "",
    },
}

DEFAULT_MODEL_MODES = ("default", "tectonic_chosen")
MAX_TONE_INSTRUCTIONS_CHARS = 2000
TONE_MARKER = "[Organization Tone & Communication Policy]"

_ORG_POLICY_CV: ContextVar[dict[str, Any] | None] = ContextVar("tectonic_org_policy", default=None)


def list_presets() -> list[dict[str, str]]:
    return [
        {"id": item["id"], "label": item["label"], "description": item["description"], "prompt": item["prompt"]}
        for item in TONE_PRESETS.values()
    ]


def set_current_policy(policy: dict[str, Any] | None) -> Token:
    return _ORG_POLICY_CV.set(policy)


def reset_current_policy(token: Token) -> None:
    _ORG_POLICY_CV.reset(token)


def current_policy() -> dict[str, Any] | None:
    return _ORG_POLICY_CV.get()


def caller_org_id() -> str:
    try:
        from .workspace import current_user

        uid = current_user()
        if uid:
            from . import auth

            user = auth.get_user(uid)
            if user and user.get("org_id"):
                return str(user["org_id"]).strip() or "default"
    except Exception:
        pass
    return "default"


def resolve_runtime_policy() -> dict[str, Any] | None:
    bound = _ORG_POLICY_CV.get()
    if bound is not None:
        return bound
    try:
        org_id = caller_org_id()
        return get_org_policy(org_id)
    except Exception:
        return None


def build_tone_instruction(policy: dict[str, Any] | None) -> str:
    """Render the system instruction fragment for an active org tone policy, or '' when disabled."""
    if not policy or not policy.get("enforce_tone"):
        return ""
    preset_id = str(policy.get("tone_preset") or "professional").strip().lower()
    preset = TONE_PRESETS.get(preset_id, TONE_PRESETS["professional"])
    custom_text = " ".join(str(policy.get("tone_instructions") or "").strip().split())
    parts: list[str] = []
    if preset["prompt"]:
        parts.append(preset["prompt"])
    if custom_text:
        parts.append(f"Additional organization directives: {custom_text[:MAX_TONE_INSTRUCTIONS_CHARS]}")
    if not parts:
        return ""
    org_label = str(policy.get("org_name") or policy.get("org_id") or "default").strip()
    return (
        f"{TONE_MARKER}\n"
        f"Organization: {org_label} (preset: {preset['label']})\n"
        + "\n".join(parts)
    )


def _format_policy(raw: dict[str, Any]) -> dict[str, Any]:
    org_id = str(raw.get("org_id") or "default").strip() or "default"
    org = OrganizationRepository.get_by_id(org_id) or {}
    preset_id = str(raw.get("tone_preset") or "professional").strip().lower()
    if preset_id not in TONE_PRESETS:
        preset_id = "professional"
    mode = str(raw.get("default_model_mode") or "default").strip().lower()
    if mode not in DEFAULT_MODEL_MODES:
        mode = "default"
    enforce = bool(raw.get("enforce_tone", False))
    allow_override = bool(raw.get("allow_user_model_override", True))
    tone_instructions = str(raw.get("tone_instructions") or "")
    formatted = {
        "org_id": org_id,
        "org_name": org.get("name") or org_id,
        "org_slug": org.get("slug") or org_id.lower(),
        "plan_tier": org.get("plan_tier") or "enterprise",
        "tone_preset": preset_id,
        "tone_preset_label": TONE_PRESETS[preset_id]["label"],
        "tone_instructions": tone_instructions,
        "enforce_tone": enforce,
        "default_model_mode": mode,
        "allow_user_model_override": allow_override,
        "updated_by": raw.get("updated_by") or "system",
        "updated_at": float(raw.get("updated_at") or 0.0),
    }
    formatted["effective_prompt_preview"] = build_tone_instruction(formatted)
    return formatted


def get_org_policy(org_id: str | None = None) -> dict[str, Any]:
    raw = OrgPolicyRepository.get_by_org_id(org_id or "default")
    return _format_policy(raw)


def get_org_policy_for_user(user: dict[str, Any] | None, target_org_id: str | None = None) -> dict[str, Any]:
    resolved_org = rbac.authorize(user, rbac.PERM_ORG_READ, target_org_id)
    return get_org_policy(resolved_org)


def update_org_policy(
    user: dict[str, Any] | None,
    *,
    tone_preset: str | None = None,
    tone_instructions: str | None = None,
    enforce_tone: bool | None = None,
    default_model_mode: str | None = None,
    allow_user_model_override: bool | None = None,
    target_org_id: str | None = None,
) -> dict[str, Any]:
    resolved_org = rbac.authorize(user, rbac.PERM_ORG_POLICY_WRITE, target_org_id)
    current = OrgPolicyRepository.get_by_org_id(resolved_org)

    new_preset = str(current.get("tone_preset") or "professional").strip().lower()
    if tone_preset is not None:
        candidate = tone_preset.strip().lower()
        if candidate not in TONE_PRESETS:
            raise ValueError(
                f"Invalid tone_preset '{tone_preset}'. Expected one of: {', '.join(TONE_PRESETS)}."
            )
        new_preset = candidate

    new_instructions = str(current.get("tone_instructions") or "")
    if tone_instructions is not None:
        cleaned = tone_instructions.strip()
        if len(cleaned) > MAX_TONE_INSTRUCTIONS_CHARS:
            raise ValueError(f"tone_instructions cannot exceed {MAX_TONE_INSTRUCTIONS_CHARS} characters.")
        new_instructions = cleaned

    new_enforce = bool(current.get("enforce_tone", False)) if enforce_tone is None else bool(enforce_tone)

    new_mode = str(current.get("default_model_mode") or "default").strip().lower()
    if default_model_mode is not None:
        candidate_mode = default_model_mode.strip().lower()
        if candidate_mode == "auto":
            candidate_mode = "tectonic_chosen"
        if candidate_mode not in DEFAULT_MODEL_MODES:
            raise ValueError("default_model_mode must be 'default' or 'tectonic_chosen'.")
        new_mode = candidate_mode

    new_override = (
        bool(current.get("allow_user_model_override", True))
        if allow_user_model_override is None
        else bool(allow_user_model_override)
    )
    actor = str((user or {}).get("username") or (user or {}).get("id") or "admin")

    updated = OrgPolicyRepository.upsert(
        resolved_org,
        tone_preset=new_preset,
        tone_instructions=new_instructions,
        enforce_tone=new_enforce,
        default_model_mode=new_mode,
        allow_user_model_override=new_override,
        updated_by=actor,
    )
    return _format_policy(updated)
