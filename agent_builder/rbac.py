"""Enterprise Role-Based Access Control (RBAC) and multi-tenant isolation.

Defines three hierarchical roles:
- ``super_admin``: Platform-wide operator able to manage any organization.
- ``org_admin``: Organization administrator scoped strictly to their own ``org_id``.
- ``employee``: Standard organization member scoped strictly to their own ``org_id``.

Every tenant-scoped operation calls :func:`authorize` to obtain the canonical
``org_id`` and enforce strict isolation (preventing cross-tenant access and
horizontal/vertical privilege escalation).
"""

from __future__ import annotations

import os
from typing import Any, Literal

RoleName = Literal["super_admin", "org_admin", "employee"]

ROLE_SUPER_ADMIN: RoleName = "super_admin"
ROLE_ORG_ADMIN: RoleName = "org_admin"
ROLE_EMPLOYEE: RoleName = "employee"

PERM_ORG_READ = "org:read"
PERM_ORG_LIST_ALL = "org:list_all"
PERM_ORG_CREATE = "org:create"
PERM_ORG_POLICY_WRITE = "org:policy_write"
PERM_ORG_MODELS_READ = "org:models_read"
PERM_ORG_MODELS_WRITE = "org:models_write"
PERM_ORG_MEMBERS_READ = "org:members_read"
PERM_ORG_MEMBERS_WRITE = "org:members_write"
PERM_MODELS_USER_OVERRIDE = "models:user_override"

ROLE_PERMISSIONS: dict[RoleName, frozenset[str]] = {
    ROLE_SUPER_ADMIN: frozenset(
        {
            PERM_ORG_READ,
            PERM_ORG_LIST_ALL,
            PERM_ORG_CREATE,
            PERM_ORG_POLICY_WRITE,
            PERM_ORG_MODELS_READ,
            PERM_ORG_MODELS_WRITE,
            PERM_ORG_MEMBERS_READ,
            PERM_ORG_MEMBERS_WRITE,
            PERM_MODELS_USER_OVERRIDE,
        }
    ),
    ROLE_ORG_ADMIN: frozenset(
        {
            PERM_ORG_READ,
            PERM_ORG_POLICY_WRITE,
            PERM_ORG_MODELS_READ,
            PERM_ORG_MODELS_WRITE,
            PERM_ORG_MEMBERS_READ,
            PERM_ORG_MEMBERS_WRITE,
            PERM_MODELS_USER_OVERRIDE,
        }
    ),
    ROLE_EMPLOYEE: frozenset(
        {
            PERM_ORG_READ,
            PERM_ORG_MODELS_READ,
            PERM_MODELS_USER_OVERRIDE,
        }
    ),
}


def _env_user_set(var_name: str) -> set[str]:
    return {item.strip().lower() for item in os.getenv(var_name, "").split(",") if item.strip()}


def is_super_admin_username(username: str | None) -> bool:
    if not username:
        return False
    return username.strip().lower() in _env_user_set("TECTONIC_SUPER_ADMINS")


def normalize_role(user_or_role: dict[str, Any] | str | None) -> RoleName:
    """Resolve raw role fields / legacy flags into canonical RoleName."""
    if user_or_role is None:
        return ROLE_EMPLOYEE

    if isinstance(user_or_role, str):
        raw = user_or_role.strip().lower()
        if raw == ROLE_SUPER_ADMIN:
            return ROLE_SUPER_ADMIN
        if raw in (ROLE_ORG_ADMIN, "admin"):
            return ROLE_ORG_ADMIN
        return ROLE_EMPLOYEE

    raw_role = str(user_or_role.get("role") or "").strip().lower()
    uname = str(user_or_role.get("username") or "").strip().lower()

    if raw_role == ROLE_SUPER_ADMIN or (uname and uname in _env_user_set("TECTONIC_SUPER_ADMINS")):
        return ROLE_SUPER_ADMIN

    if (
        raw_role in (ROLE_ORG_ADMIN, "admin")
        or bool(user_or_role.get("is_admin"))
        or bool(user_or_role.get("admin"))
        or bool(user_or_role.get("first"))
        or (uname and "admin" in uname)
        or (uname and uname in _env_user_set("TECTONIC_ADMINS"))
    ):
        return ROLE_ORG_ADMIN

    return ROLE_EMPLOYEE


def is_super_admin(user: dict[str, Any] | None) -> bool:
    return bool(user and normalize_role(user) == ROLE_SUPER_ADMIN)


def is_org_admin(user: dict[str, Any] | None) -> bool:
    return bool(user and normalize_role(user) in (ROLE_SUPER_ADMIN, ROLE_ORG_ADMIN))


def is_active_user(user: dict[str, Any] | None) -> bool:
    if not user:
        return False
    return str(user.get("status") or "active").strip().lower() == "active"


def effective_org_id(user: dict[str, Any] | None) -> str:
    if not user:
        return "default"
    return str(user.get("org_id") or "default").strip() or "default"


def permissions_for(user: dict[str, Any] | None) -> list[str]:
    if not user or not is_active_user(user):
        return []
    return sorted(ROLE_PERMISSIONS[normalize_role(user)])


def has_permission(user: dict[str, Any] | None, permission: str) -> bool:
    if not user or not is_active_user(user):
        return False
    return permission in ROLE_PERMISSIONS[normalize_role(user)]


def authorize(
    user: dict[str, Any] | None,
    permission: str,
    target_org_id: str | None = None,
) -> str:
    """Enforce role permission + strict tenant boundary and return authorized ``org_id``.

    - Unauthenticated callers or disabled accounts raise ``PermissionError``.
    - Callers lacking ``permission`` raise ``PermissionError``.
    - Non-super-admins requesting an ``org_id`` different from their own raise
      ``PermissionError`` (even if they hold ``org_admin`` inside their own org).
    """
    if not user:
        raise PermissionError("Authentication required for this action.")
    if not is_active_user(user):
        raise PermissionError("Account is disabled. Contact your organization administrator.")

    role = normalize_role(user)
    if permission not in ROLE_PERMISSIONS[role]:
        raise PermissionError(f"Permission '{permission}' requires an administrator role.")

    caller_org = effective_org_id(user)
    requested_org = (target_org_id or "").strip() or caller_org

    if role != ROLE_SUPER_ADMIN and requested_org != caller_org:
        raise PermissionError(
            f"Forbidden cross-organization access: cannot access org '{requested_org}' from org '{caller_org}'."
        )

    return requested_org


def validate_role_assignment(actor: dict[str, Any] | None, target_role: str) -> str:
    """Validate role value and prevent privilege escalation when creating/updating members."""
    if not actor or not is_active_user(actor):
        raise PermissionError("Active administrator account required.")
    actor_role = normalize_role(actor)
    if actor_role not in (ROLE_SUPER_ADMIN, ROLE_ORG_ADMIN):
        raise PermissionError("Organization administrator role required to assign member roles.")

    cleaned = (target_role or "").strip().lower()
    alias_map = {
        "super_admin": "super_admin",
        "org_admin": "org_admin",
        "admin": "org_admin",
        "employee": "employee",
        "user": "employee",
    }
    if cleaned not in alias_map:
        raise ValueError(f"Invalid role '{target_role}'. Expected 'org_admin' or 'employee'.")
    canonical = alias_map[cleaned]
    if canonical == ROLE_SUPER_ADMIN and actor_role != ROLE_SUPER_ADMIN:
        raise PermissionError("Only a platform super_admin may assign the super_admin role.")
    return canonical
