"""Admin-controlled model registry: centralized store for allowed LLMs and defaults.

Each organization maintains an allowlist of models (``allowed_models``) where each entry holds:
  - ``model_id``: exact model identifier (e.g. ``gemini-3.6-flash``, ``claude-sonnet-5-5``)
  - ``provider``: provider slug (``google``, ``anthropic``, ``openai``, etc.)
  - ``description``: concise summary of strengths/cost used by both admins and the router

Resolution order:
  1. Persisted admin registry file (``<TECTONIC_DATA_DIR>/model_registry.json``) if modified for ``org_id``
  2. Environment overrides (``TECTONIC_ALLOWED_MODELS`` + ``TECTONIC_DEFAULT_MODEL``)
  3. Catalogue defaults seeded from ``model_settings.CATALOGUE`` and active platform keys

RBAC:
  - Read access is permitted for authenticated users within the organization.
  - Mutations require ``admin=True`` (organization admin role), raising ``RegistryPermissionError`` otherwise.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@-]{1,120}$")
_VALID_PROVIDERS = {"google", "anthropic", "openai", "azure", "bedrock", "vertex", "litellm", "local"}
_store_lock = threading.RLock()


class RegistryError(ValueError):
    """Raised when a model registry update or configuration payload is invalid."""


class RegistryPermissionError(PermissionError):
    """Raised when a non-admin user attempts to modify the model registry."""


def _infer_provider(model_id: str) -> str:
    lower = (model_id or "").strip().lower()
    if lower.startswith(("claude-", "anthropic/")):
        return "anthropic"
    if lower.startswith(("gpt-", "o1", "o3", "o4", "openai/")):
        return "openai"
    if lower.startswith(("gemini", "google/", "models/gemini")):
        return "google"
    if "/" in lower:
        prefix = lower.split("/", 1)[0]
        if prefix in _VALID_PROVIDERS:
            return prefix
    return "google"


def _registry_path() -> Path:
    from .db import data_dir

    return data_dir() / "model_registry.json"


def _catalogue_lookup() -> dict[str, dict[str, str]]:
    try:
        from .model_settings import CATALOGUE

        return {
            m["id"]: {
                "model_id": m["id"],
                "provider": m.get("provider") or _infer_provider(m["id"]),
                "description": f"{m.get('tag', '')} — {m.get('description', '')}".strip(" —"),
            }
            for m in CATALOGUE
            if isinstance(m, dict) and m.get("id")
        }
    except Exception:
        return {}


def _configured_default_model_id() -> str:
    raw = (
        os.getenv("TECTONIC_DEFAULT_MODEL")
        or os.getenv("BUILDER_MODEL")
        or os.getenv("GEMINI_MODEL")
        or os.getenv("MODEL_NAME")
        or "gemini-3.6-flash"
    ).strip()
    return raw or "gemini-3.6-flash"


def normalize_model_entry(entry: Any) -> dict[str, str]:
    """Validate and normalize one allowed-model entry into {model_id, provider, description}."""
    known = _catalogue_lookup()
    if isinstance(entry, str):
        model_id = entry.strip()
        meta = known.get(model_id)
        raw_provider = meta["provider"] if meta else _infer_provider(model_id)
        raw_desc = meta["description"] if meta else f"{raw_provider.title()} model ({model_id})"
    elif isinstance(entry, dict):
        model_id = str(entry.get("model_id") or entry.get("id") or "").strip()
        meta = known.get(model_id)
        raw_provider = str(
            entry.get("provider") or (meta["provider"] if meta else _infer_provider(model_id))
        ).strip().lower()
        raw_desc = str(
            entry.get("description") or (meta["description"] if meta else f"{raw_provider.title()} model ({model_id})")
        ).strip()
    else:
        raise RegistryError("Each allowed_models entry must be an object with model_id, provider, and description.")

    if not model_id or not _MODEL_ID_RE.match(model_id):
        raise RegistryError(f"Invalid model_id: {model_id!r}")
    if not raw_provider:
        raw_provider = _infer_provider(model_id)
    if raw_provider not in _VALID_PROVIDERS:
        raise RegistryError(f"Unsupported provider {raw_provider!r} for model {model_id!r}.")
    if not raw_desc:
        raw_desc = f"{raw_provider.title()} model ({model_id})"

    return {
        "model_id": model_id,
        "provider": raw_provider,
        "description": raw_desc[:320],
    }


def _normalize_entries(raw_models: Any) -> list[dict[str, str]]:
    if not isinstance(raw_models, list) or not raw_models:
        raise RegistryError("allowed_models must be a non-empty list.")
    seen: set[str] = set()
    out: list[dict[str, str]] = []
    for item in raw_models:
        normalized = normalize_model_entry(item)
        mid = normalized["model_id"]
        if mid not in seen:
            seen.add(mid)
            out.append(normalized)
    if not out:
        raise RegistryError("allowed_models must contain at least one valid model.")
    return out


def _seed_from_env_or_defaults() -> tuple[list[dict[str, str]], str, str]:
    """Build initial allowed_models and default_model from environment or platform defaults."""
    env_raw = (os.getenv("TECTONIC_ALLOWED_MODELS") or "").strip()
    default_id = _configured_default_model_id()

    if env_raw:
        try:
            if env_raw.startswith("["):
                parsed = json.loads(env_raw)
            else:
                parsed = [part.strip() for part in env_raw.split(",") if part.strip()]
            entries = _normalize_entries(parsed)
        except Exception as exc:
            raise RegistryError(f"Invalid TECTONIC_ALLOWED_MODELS configuration: {exc}") from exc

        ids = {m["model_id"] for m in entries}
        if default_id not in ids:
            # Prefer configured default only if explicit TECTONIC_DEFAULT_MODEL was set; else use first allowed.
            if (os.getenv("TECTONIC_DEFAULT_MODEL") or "").strip():
                entries.insert(0, normalize_model_entry(default_id))
            else:
                default_id = entries[0]["model_id"]
        return entries, default_id, "environment"

    # Default seed: include available catalogue models matching configured platform keys + active default.
    has_google = bool((os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY") or "").strip())
    has_anthropic = bool((os.getenv("ANTHROPIC_API_KEY") or "").strip())
    known = _catalogue_lookup()
    seeded: list[dict[str, str]] = []

    if default_id not in known:
        seeded.append(normalize_model_entry(default_id))

    for meta in known.values():
        prov = meta["provider"]
        if (prov == "google" and (has_google or not has_anthropic)) or (prov == "anthropic" and has_anthropic):
            seeded.append(dict(meta))
        elif meta["model_id"] == default_id:
            seeded.append(dict(meta))

    if not seeded:
        seeded = [normalize_model_entry(default_id)]

    entries = _normalize_entries(seeded)
    ids = {m["model_id"] for m in entries}
    if default_id not in ids:
        default_id = entries[0]["model_id"]
    return entries, default_id, "default"


def _read_store() -> dict[str, Any]:
    path = _registry_path()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            return raw
    except (OSError, ValueError):
        pass
    return {}


def _write_store(store: dict[str, Any]) -> None:
    path = _registry_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(store, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    try:
        from .cloud_storage import schedule_files_sync

        schedule_files_sync()
    except Exception:
        pass


def _resolve_org_id(org_id: str | None = None, actor: dict[str, Any] | None = None) -> str:
    if org_id and str(org_id).strip():
        return str(org_id).strip()
    if actor and actor.get("org_id"):
        return str(actor["org_id"]).strip() or "default"
    return "default"


def _assert_admin(admin: bool | None = None, actor: dict[str, Any] | None = None, *, target_org_id: str | None = None) -> None:
    if actor is not None:
        from . import rbac

        try:
            rbac.authorize(actor, rbac.PERM_ORG_MODELS_WRITE, target_org_id)
            return
        except PermissionError as exc:
            raise RegistryPermissionError(str(exc)) from exc
    if admin is True:
        return
    if admin is False:
        raise RegistryPermissionError("Organization admin role required to update allowed_models.")
    raise RegistryPermissionError("Organization admin role required to update allowed_models.")


def get_registry(org_id: str | None = None) -> dict[str, Any]:
    """Return the active model registry for ``org_id``: {org_id, allowed_models, default_model, ...}."""
    oid = _resolve_org_id(org_id)
    with _store_lock:
        store = _read_store()
        orgs = store.get("orgs") if isinstance(store.get("orgs"), dict) else {}
        saved = orgs.get(oid) or (orgs.get("default") if oid != "default" else None)
        if not saved and isinstance(store.get("allowed_models"), list):
            saved = store

        if isinstance(saved, dict) and isinstance(saved.get("allowed_models"), list) and saved["allowed_models"]:
            try:
                entries = _normalize_entries(saved["allowed_models"])
                ids = {m["model_id"] for m in entries}
                raw_default = str(saved.get("default_model") or "").strip()
                default_model = raw_default if raw_default in ids else entries[0]["model_id"]
                return {
                    "org_id": oid,
                    "allowed_models": entries,
                    "default_model": default_model,
                    "source": "admin_store",
                    "updated_at": saved.get("updated_at"),
                    "updated_by": saved.get("updated_by"),
                }
            except RegistryError:
                pass

    entries, default_model, source = _seed_from_env_or_defaults()
    return {
        "org_id": oid,
        "allowed_models": entries,
        "default_model": default_model,
        "source": source,
        "updated_at": None,
        "updated_by": None,
    }


def get_allowed_models(org_id: str | None = None) -> list[dict[str, str]]:
    """Return normalized list of allowed models for ``org_id``."""
    return list(get_registry(org_id)["allowed_models"])


def get_default_model(org_id: str | None = None) -> str:
    """Return the default_model for ``org_id`` (guaranteed to be in allowed_models)."""
    return str(get_registry(org_id)["default_model"])


def is_model_allowed(model_id: str | None, *, org_id: str | None = None, allowed_models: list[dict[str, str]] | None = None) -> bool:
    """Return True if ``model_id`` matches an entry in allowed_models."""
    if not model_id or not isinstance(model_id, str):
        return False
    models = allowed_models if allowed_models is not None else get_allowed_models(org_id)
    target = model_id.strip()
    return any(m["model_id"] == target for m in models)


def find_allowed_model(
    model_id: str | None,
    *,
    allowed_models: list[dict[str, str]] | None = None,
    org_id: str | None = None,
) -> dict[str, str] | None:
    """Resolve an entry from allowed_models (exact match or normalized bare/case-insensitive match)."""
    if not model_id or not isinstance(model_id, str):
        return None
    models = allowed_models if allowed_models is not None else get_allowed_models(org_id)
    raw = model_id.strip()
    for entry in models:
        if entry["model_id"] == raw:
            return entry
    lower = raw.lower()
    for entry in models:
        if entry["model_id"].lower() == lower:
            return entry
    return None


def resolve_fallback_model(
    *,
    allowed_models: list[dict[str, str]] | None = None,
    default_model: str | None = None,
    org_id: str | None = None,
) -> dict[str, str]:
    """Return default_model if it exists in allowed_models, else the first entry in allowed_models."""
    reg = None
    if allowed_models is None or not allowed_models:
        reg = get_registry(org_id)
        allowed_models = reg["allowed_models"]
    candidate_default = (default_model or (reg["default_model"] if reg else "") or "").strip()
    matched = find_allowed_model(candidate_default, allowed_models=allowed_models)
    return matched or allowed_models[0]


def validate_or_fallback(
    model_id: str | None,
    *,
    allowed_models: list[dict[str, str]] | None = None,
    default_model: str | None = None,
    org_id: str | None = None,
) -> tuple[dict[str, str], bool, str]:
    """Strictly validate ``model_id`` against ``allowed_models``; fall back on invalid/unauthorized choices.

    Returns ``(entry, used_fallback, reason)``.
    """
    if allowed_models is None or not allowed_models:
        reg = get_registry(org_id)
        allowed_models = reg["allowed_models"]
        default_model = default_model or reg["default_model"]

    matched = find_allowed_model(model_id, allowed_models=allowed_models)
    if matched is not None:
        return matched, False, "Validated against allowed_models."

    fb = resolve_fallback_model(allowed_models=allowed_models, default_model=default_model, org_id=org_id)
    return fb, True, f"Model {model_id!r} is not in allowed_models; fell back to {fb['model_id']!r}."


def update_registry(
    *,
    allowed_models: list[Any],
    default_model: str | None = None,
    org_id: str | None = None,
    admin: bool | None = None,
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Replace the organization's allowed_models and default_model (Admin-only)."""
    oid = _resolve_org_id(org_id, actor=actor)
    _assert_admin(admin=admin, actor=actor, target_org_id=oid)
    entries = _normalize_entries(allowed_models)
    ids = {m["model_id"] for m in entries}

    if default_model is not None and str(default_model).strip():
        chosen_default = str(default_model).strip()
        if chosen_default not in ids:
            raise RegistryError(f"default_model {chosen_default!r} must exist in allowed_models.")
    else:
        current_default = get_default_model(oid)
        chosen_default = current_default if current_default in ids else entries[0]["model_id"]

    updated_by = str(actor.get("id") or actor.get("username")) if actor else "admin"
    payload = {
        "default_model": chosen_default,
        "allowed_models": entries,
        "updated_at": int(time.time()),
        "updated_by": updated_by,
    }
    with _store_lock:
        store = _read_store()
        orgs = store.get("orgs") if isinstance(store.get("orgs"), dict) else {}
        orgs[oid] = payload
        store["orgs"] = orgs
        _write_store(store)
    return get_registry(oid)


def upsert_allowed_model(
    entry: Any,
    *,
    set_default: bool = False,
    org_id: str | None = None,
    admin: bool | None = None,
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Add or update a single model entry in allowed_models (Admin-only)."""
    oid = _resolve_org_id(org_id, actor=actor)
    _assert_admin(admin=admin, actor=actor, target_org_id=oid)
    normalized = normalize_model_entry(entry)
    reg = get_registry(oid)
    updated_list = [m for m in reg["allowed_models"] if m["model_id"] != normalized["model_id"]]
    updated_list.append(normalized)
    next_default = normalized["model_id"] if set_default else reg["default_model"]
    return update_registry(
        allowed_models=updated_list,
        default_model=next_default,
        org_id=oid,
        admin=True,
        actor=actor,
    )


def remove_allowed_model(
    model_id: str,
    *,
    org_id: str | None = None,
    admin: bool | None = None,
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Remove a model from allowed_models (Admin-only; keeps at least one model)."""
    oid = _resolve_org_id(org_id, actor=actor)
    _assert_admin(admin=admin, actor=actor, target_org_id=oid)
    target = (model_id or "").strip()
    reg = get_registry(oid)
    remaining = [m for m in reg["allowed_models"] if m["model_id"] != target]
    if len(remaining) == len(reg["allowed_models"]):
        raise RegistryError(f"Model {target!r} is not in allowed_models.")
    if not remaining:
        raise RegistryError("Cannot remove the last model from allowed_models.")
    next_default = reg["default_model"] if reg["default_model"] != target else remaining[0]["model_id"]
    return update_registry(
        allowed_models=remaining,
        default_model=next_default,
        org_id=oid,
        admin=True,
        actor=actor,
    )


def reset_registry(
    *,
    org_id: str | None = None,
    admin: bool | None = None,
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Remove the persisted override for org_id so environment/default seeding applies (Admin-only)."""
    oid = _resolve_org_id(org_id, actor=actor)
    _assert_admin(admin=admin, actor=actor, target_org_id=oid)
    with _store_lock:
        store = _read_store()
        orgs = store.get("orgs")
        if isinstance(orgs, dict) and oid in orgs:
            orgs.pop(oid, None)
            store["orgs"] = orgs
            _write_store(store)
    return get_registry(oid)
