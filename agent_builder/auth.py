"""Username + password accounts and the request gate that keeps every user in their own workspace.

* Accounts are stored in a local SQLite database (tectonic.db) using bcrypt password hashing.
* Each registration provisions a 7-day Starter subscription trial out of the box.
* Sign-in returns a signed JWT / bearer token (7 days). Set ``TECTONIC_AUTH_SECRET`` so tokens
  survive restarts and redeploys; without it a secret is generated into the data folder.
* ``AuthMiddleware`` authenticates requests, enforces 7-day subscription expiration,
  binds the current workspace, and scopes execution.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any

import bcrypt

from . import email_otp, rbac
from .db import (
    EmailVerificationRepository,
    OrganizationRepository,
    SubscriptionRepository,
    UserRepository,
    data_dir as _get_data_dir,
    init_db,
)
from .shared_libraries.constants import PROJECT_ROOT
from .workspace import as_user, is_user_id, owner_of_app

TOKEN_TTL_SECONDS = 7 * 24 * 3600
_PBKDF2_ROUNDS = 240_000
_USERNAME = re.compile(r"^[A-Za-z0-9_.\- ]{3,32}$")
_EMAIL = re.compile(r"^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$")
_MAX_FAILURES, _LOCKOUT_SECONDS = 8, 300
BUILDER_APP = "agent_builder"


class AuthError(ValueError):
    """A sign-in / registration the server refuses (the message is safe to show the user)."""


# --- account store --------------------------------------------------------------------------------
def data_dir() -> Path:
    return _get_data_dir()


_lock = threading.Lock()
_failures: dict[str, list[float]] = {}


def _users_file() -> Path:
    return data_dir() / "users.json"


def _hash_pbkdf2(password: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, _PBKDF2_ROUNDS).hex()


def _hash_bcrypt(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def _sync_legacy_users_json(user: dict) -> None:
    """Keep legacy users.json synchronized for backward compatibility with external tools/tests."""
    try:
        path = _users_file()
        current: dict[str, Any] = {}
        if path.exists():
            try:
                current = json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                current = {}
        uname = user["username"].lower()
        current[uname] = {
            "id": user["id"],
            "username": user["username"],
            "email": user.get("email", ""),
            "salt": user.get("salt", ""),
            "hash": user.get("password_hash", ""),
            "created": user.get("created_at", time.time()),
            "first": bool(user.get("is_admin")),
        }
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(current, indent=2), encoding="utf-8")
        tmp.replace(path)
    except Exception:
        pass


def _slugify_org_name(org_name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (org_name or "").strip().lower()).strip("-")
    return slug[:32] or "org"


def _public(user: dict) -> dict:
    admin_flag = is_admin(user)
    raw_role = str(user.get("role") or ("admin" if admin_flag else "user")).strip().lower()
    if raw_role not in ("super_admin", "org_admin", "admin", "employee", "user"):
        raw_role = "admin" if admin_flag else "user"
    org_id = str(user.get("org_id") or "default").strip() or "default"
    status = str(user.get("status") or "active").strip().lower() or "active"
    org_rec = None
    try:
        org_rec = OrganizationRepository.get_by_id(org_id)
    except Exception:
        org_rec = None
    canonical_role = rbac.normalize_role({**user, "role": raw_role, "admin": admin_flag})
    return {
        "id": user["id"],
        "username": user["username"],
        "email": user.get("email", ""),
        "email_verified": bool(user.get("email_verified")),
        "admin": admin_flag,
        "role": raw_role,
        "rbac_role": canonical_role,
        "org_id": org_id,
        "org_name": (org_rec or {}).get("name") or org_id,
        "status": status,
        "permissions": rbac.permissions_for({**user, "role": raw_role, "admin": admin_flag, "status": status}),
    }


def is_admin_username(username: str | None) -> bool:
    """True when the username contains the word 'admin' (case-insensitive),
    e.g. 'data admin', 'admin portal', 'admin account'.
    """
    if not username:
        return False
    return "admin" in username.strip().lower()


def is_admin(user: dict) -> bool:
    """Admins (super_admin, org_admin/admin, username containing 'admin', TECTONIC_ADMINS, or first account)."""
    return rbac.is_org_admin(user)


def require_admin(user: dict | None, target_org_id: str | None = None) -> dict:
    """Verify the authenticated user holds an active admin role (scoped to ``target_org_id`` if given)."""
    if target_org_id is not None:
        rbac.authorize(user, rbac.PERM_ORG_POLICY_WRITE, target_org_id)
    else:
        if not user or not rbac.is_active_user(user) or not is_admin(user):
            raise PermissionError("Organization admin role required for this action.")
    return user


def require_super_admin(user: dict | None) -> dict:
    """Verify the authenticated user is an active platform super_admin."""
    if not user or not rbac.is_active_user(user) or not rbac.is_super_admin(user):
        raise PermissionError("Platform super_admin role required for this action.")
    return user


def _validate_signup_inputs(
    username: str,
    password: str,
    email: str | None = None,
    *,
    require_real_email: bool = False,
) -> tuple[str, str]:
    clean_username = " ".join((username or "").strip().split())
    if not _USERNAME.match(clean_username) or len(clean_username) < 3 or len(clean_username) > 32:
        raise AuthError("Username must be 3-32 characters: letters, digits, spaces, '_', '.' or '-'.")
    if len(password or "") < 8:
        raise AuthError("Password must be at least 8 characters.")

    clean_email = (email or "").strip()
    if require_real_email:
        try:
            clean_email = email_otp.validate_deliverable_email(clean_email)
        except email_otp.EmailDeliveryError as exc:
            raise AuthError(str(exc)) from exc
    elif clean_email:
        if not _EMAIL.match(clean_email):
            raise AuthError("Please provide a valid email address.")
    else:
        email_prefix = re.sub(r"[^a-zA-Z0-9_.-]", "_", clean_username.lower())
        clean_email = f"{email_prefix}@tectonic.local"

    init_db()
    with _lock:
        if UserRepository.get_by_username(clean_username):
            raise AuthError("That username is taken.")
        if UserRepository.get_by_email(clean_email):
            raise AuthError("An account with that email already exists.")
    return clean_username, clean_email


def _finalize_user_creation(
    *,
    clean_username: str,
    clean_email: str,
    pw_hash: str,
    salt: str,
    email_verified: bool,
    org_id: str = "default",
    role: str | None = None,
    org_name: str | None = None,
    status: str = "active",
) -> dict:
    init_db()
    with _lock:
        if UserRepository.get_by_username(clean_username):
            raise AuthError("That username is taken.")
        if UserRepository.get_by_email(clean_email):
            raise AuthError("An account with that email already exists.")

        user_id = f"u_{secrets.token_hex(6)}"
        clean_org_name = " ".join((org_name or "").strip().split())
        resolved_org = (org_id or "default").strip() or "default"

        if clean_org_name:
            if len(clean_org_name) < 2 or len(clean_org_name) > 80:
                raise AuthError("Organization name must be 2-80 characters.")
            base_slug = _slugify_org_name(clean_org_name)
            candidate_slug = base_slug
            if OrganizationRepository.get_by_slug(candidate_slug) is not None:
                candidate_slug = f"{base_slug}_{secrets.token_hex(2)}"
            resolved_org = f"org_{candidate_slug}" if resolved_org == "default" else resolved_org
            if OrganizationRepository.get_by_id(resolved_org) is None:
                OrganizationRepository.create(
                    org_id=resolved_org,
                    name=clean_org_name,
                    slug=candidate_slug,
                    plan_tier="enterprise",
                    status="active",
                    owner_user_id=user_id,
                )
            explicit_role = (role or "org_admin").strip().lower()
            is_admin_user = explicit_role in ("super_admin", "org_admin", "admin")
            stored_role = explicit_role if explicit_role in ("super_admin", "org_admin", "admin", "employee", "user") else "org_admin"
        else:
            is_first = UserRepository.count() == 0
            explicit_role = (role or "").strip().lower()
            is_super = explicit_role == "super_admin" or rbac.is_super_admin_username(clean_username)
            is_admin_user = (
                is_first
                or is_super
                or is_admin_username(clean_username)
                or explicit_role in ("super_admin", "org_admin", "admin")
            )
            if is_super:
                stored_role = "super_admin"
            elif explicit_role in ("org_admin", "admin", "employee", "user"):
                stored_role = explicit_role
            else:
                stored_role = "admin" if is_admin_user else "user"

        user = UserRepository.create(
            user_id=user_id,
            username=clean_username,
            email=clean_email,
            password_hash=pw_hash,
            salt=salt,
            is_admin=is_admin_user,
            org_id=resolved_org,
            role=stored_role,
            status=status,
            email_verified=email_verified,
        )
        SubscriptionRepository.create_starter(user_id)
        _sync_legacy_users_json(user)

    try:
        from . import builtin_agents

        builtin_agents.ensure_default_agents(user_id)
    except Exception:
        pass

    return _public(user)


def register(
    username: str,
    password: str,
    email: str | None = None,
    *,
    email_verified: bool = False,
    org_id: str = "default",
    role: str | None = None,
    org_name: str | None = None,
) -> dict:
    clean_username, clean_email = _validate_signup_inputs(username, password, email, require_real_email=False)
    pw_hash = _hash_bcrypt(password)
    salt = secrets.token_bytes(16).hex()
    return _finalize_user_creation(
        clean_username=clean_username,
        clean_email=clean_email,
        pw_hash=pw_hash,
        salt=salt,
        email_verified=email_verified,
        org_id=org_id,
        role=role,
        org_name=org_name,
    )


def register_enterprise(
    username: str,
    password: str,
    org_name: str,
    email: str | None = None,
    *,
    email_verified: bool = False,
) -> dict:
    """Provision a new enterprise organization and its founding ``org_admin`` account."""
    if not (org_name or "").strip():
        raise AuthError("Organization name is required for enterprise registration.")
    return register(
        username,
        password,
        email=email,
        email_verified=email_verified,
        role="org_admin",
        org_name=org_name,
    )


def create_org_member(
    actor: dict | None,
    *,
    username: str,
    password: str,
    email: str | None = None,
    role: str = "employee",
    org_id: str | None = None,
) -> dict:
    """Admin-only helper to provision an employee or co-admin strictly inside an authorized org."""
    resolved_org = rbac.authorize(actor, rbac.PERM_ORG_MEMBERS_WRITE, org_id)
    canonical_role = rbac.validate_role_assignment(actor, role)
    clean_username, clean_email = _validate_signup_inputs(username, password, email, require_real_email=False)
    pw_hash = _hash_bcrypt(password)
    salt = secrets.token_bytes(16).hex()
    return _finalize_user_creation(
        clean_username=clean_username,
        clean_email=clean_email,
        pw_hash=pw_hash,
        salt=salt,
        email_verified=True,
        org_id=resolved_org,
        role=canonical_role,
    )


def update_org_member(
    actor: dict | None,
    *,
    member_user_id: str,
    role: str | None = None,
    status: str | None = None,
    target_org_id: str | None = None,
) -> dict:
    """Admin-only member role/status update with tenant boundary and last-admin protection."""
    target = UserRepository.get_by_id(member_user_id)
    if target is None:
        raise AuthError("Member account not found.")
    resolved_org = rbac.authorize(actor, rbac.PERM_ORG_MEMBERS_WRITE, target_org_id or target.get("org_id"))
    if (target.get("org_id") or "default") != resolved_org:
        raise PermissionError("Forbidden cross-organization access.")

    if actor and str(actor.get("id")) == str(member_user_id) and status and status.strip().lower() == "disabled":
        raise AuthError("You cannot disable your own signed-in administrator account.")

    new_role: str | None = None
    if role is not None:
        new_role = rbac.validate_role_assignment(actor, role)
    new_status: str | None = None
    if status is not None:
        cleaned_status = status.strip().lower()
        if cleaned_status not in ("active", "disabled"):
            raise AuthError("Member status must be 'active' or 'disabled'.")
        new_status = cleaned_status

    target_is_admin = rbac.is_org_admin(target)
    will_lose_admin = (new_role is not None and new_role == rbac.ROLE_EMPLOYEE) or (new_status == "disabled")
    if target_is_admin and will_lose_admin and UserRepository.count_active_admins_in_org(resolved_org) <= 1:
        raise AuthError("Cannot demote or disable the last active administrator in this organization.")

    updated = UserRepository.update_role_and_status(member_user_id, role=new_role, status=new_status)
    if updated is None:
        raise AuthError("Member account not found.")
    return _public(updated)


def list_org_members(actor: dict | None, *, org_id: str | None = None) -> list[dict]:
    """List users belonging strictly to the authorized organization."""
    resolved_org = rbac.authorize(actor, rbac.PERM_ORG_MEMBERS_READ, org_id)
    return [_public(u) for u in UserRepository.list_by_org(resolved_org)]


def email_otp_required() -> bool:
    return os.getenv("TECTONIC_EMAIL_OTP_REQUIRED", "on").strip().lower() not in ("0", "false", "no", "off")


def _stage_and_send_otp(
    *,
    verif_id: str,
    clean_email: str,
    clean_username: str,
    pw_hash: str,
    salt: str,
    org_name: str = "",
    existing_resend_after: float = 0.0,
) -> dict[str, Any]:
    now = time.time()
    if existing_resend_after > now:
        wait_sec = max(1, int(existing_resend_after - now))
        raise AuthError(f"Please wait {wait_sec}s before requesting another verification code.")

    otp_code = email_otp.generate_otp_code()
    try:
        email_otp.send_otp_email(recipient_email=clean_email, username=clean_username, otp_code=otp_code)
    except email_otp.EmailDeliveryError as exc:
        raise AuthError(str(exc)) from exc

    otp_hash = email_otp.hash_otp(clean_email, otp_code, _secret().hex())
    now = time.time()
    EmailVerificationRepository.upsert(
        verif_id=verif_id,
        email=clean_email,
        username=clean_username,
        password_hash=pw_hash,
        salt=salt,
        otp_hash=otp_hash,
        expires_at=now + email_otp.OTP_TTL_SECONDS,
        resend_after=now + email_otp.OTP_RESEND_COOLDOWN_SECONDS,
        org_name=org_name,
    )
    return {
        "status": "otp_sent",
        "email": clean_email,
        "expires_in_seconds": email_otp.OTP_TTL_SECONDS,
        "resend_after_seconds": email_otp.OTP_RESEND_COOLDOWN_SECONDS,
    }


def request_signup_otp(username: str, password: str, email: str, org_name: str | None = None) -> dict[str, Any]:
    """Validate signup details, send 6-digit OTP via real Gmail SMTP, and stage pending verification."""
    clean_username, clean_email = _validate_signup_inputs(username, password, email, require_real_email=True)
    clean_org_name = " ".join((org_name or "").strip().split())
    if clean_org_name and (len(clean_org_name) < 2 or len(clean_org_name) > 80):
        raise AuthError("Organization name must be 2-80 characters.")
    existing = EmailVerificationRepository.get_by_email(clean_email)
    return _stage_and_send_otp(
        verif_id=f"ev_{secrets.token_hex(8)}",
        clean_email=clean_email,
        clean_username=clean_username,
        pw_hash=_hash_bcrypt(password),
        salt=secrets.token_bytes(16).hex(),
        org_name=clean_org_name,
        existing_resend_after=float((existing or {}).get("resend_after") or 0.0),
    )


def resend_signup_otp(email: str) -> dict[str, Any]:
    """Generate and deliver a fresh 6-digit OTP to an existing pending registration."""
    try:
        clean_email = email_otp.validate_deliverable_email(email)
    except email_otp.EmailDeliveryError as exc:
        raise AuthError(str(exc)) from exc

    rec = EmailVerificationRepository.get_by_email(clean_email)
    if not rec:
        raise AuthError("No pending registration found for that email. Please submit the signup form again.")
    return _stage_and_send_otp(
        verif_id=str(rec["id"]),
        clean_email=clean_email,
        clean_username=str(rec["username"]),
        pw_hash=str(rec["password_hash"]),
        salt=str(rec.get("salt") or ""),
        org_name=str(rec.get("org_name") or ""),
        existing_resend_after=float(rec.get("resend_after") or 0.0),
    )


def verify_signup_otp(email: str, otp: str) -> dict:
    """Verify the 6-digit email OTP and create the verified user account + 7-day Starter trial."""
    clean_email = (email or "").strip().lower()
    clean_otp = "".join(ch for ch in (otp or "") if ch.isdigit())
    if not clean_email or len(clean_otp) != 6:
        raise AuthError("Please enter the 6-digit verification code sent to your email.")

    rec = EmailVerificationRepository.get_by_email(clean_email)
    if not rec:
        raise AuthError("No verification code found for this email. Please request a new code.")

    now = time.time()
    if now > float(rec.get("expires_at") or 0.0):
        EmailVerificationRepository.delete_by_email(clean_email)
        raise AuthError("Verification code expired. Please sign up again to receive a new code.")

    attempts = int(rec.get("attempts") or 0)
    if attempts >= email_otp.OTP_MAX_ATTEMPTS:
        EmailVerificationRepository.delete_by_email(clean_email)
        raise AuthError("Too many incorrect OTP attempts. Please sign up again.")

    if not email_otp.verify_otp_hash(clean_email, clean_otp, str(rec["otp_hash"]), _secret().hex()):
        updated = EmailVerificationRepository.increment_attempts(clean_email)
        new_attempts = int((updated or {}).get("attempts") or attempts + 1)
        remaining = max(0, email_otp.OTP_MAX_ATTEMPTS - new_attempts)
        if remaining == 0:
            EmailVerificationRepository.delete_by_email(clean_email)
            raise AuthError("Too many incorrect OTP attempts. Please sign up again.")
        raise AuthError(f"Invalid verification code. {remaining} attempt(s) remaining.")

    user = _finalize_user_creation(
        clean_username=str(rec["username"]),
        clean_email=clean_email,
        pw_hash=str(rec["password_hash"]),
        salt=str(rec.get("salt") or ""),
        email_verified=True,
        org_name=str(rec.get("org_name") or "") or None,
    )
    EmailVerificationRepository.delete_by_email(clean_email)
    return user


def login(identifier: str, password: str) -> dict:
    key = (identifier or "").strip().lower()
    now = time.time()
    recent = [t for t in _failures.get(key, []) if now - t < _LOCKOUT_SECONDS]
    if len(recent) >= _MAX_FAILURES:
        raise AuthError("Too many failed attempts. Try again in a few minutes.")

    init_db()
    user = UserRepository.get_by_login(key)

    if user is None:
        _failures[key] = [*recent, now]
        raise AuthError("Wrong username or password.")

    stored_hash = user.get("password_hash", "")
    salt = user.get("salt", "")
    verified = False

    # Check bcrypt first
    if stored_hash.startswith(("$2a$", "$2b$", "$2y$")):
        try:
            verified = bcrypt.checkpw(password.encode("utf-8"), stored_hash.encode("utf-8"))
        except Exception:
            verified = False
    elif salt and len(stored_hash) == 64:
        # Legacy PBKDF2 hash verification
        legacy_hash = _hash_pbkdf2(password, bytes.fromhex(salt))
        verified = hmac.compare_digest(legacy_hash, stored_hash)
        if verified:
            # Transparently upgrade to bcrypt
            new_hash = _hash_bcrypt(password)
            UserRepository.update_password(user["id"], new_hash, salt)
            user["password_hash"] = new_hash

    if not verified:
        _failures[key] = [*recent, now]
        raise AuthError("Wrong username or password.")

    if not rbac.is_active_user(user):
        raise AuthError("Your account has been disabled. Contact your organization administrator.")

    _failures.pop(key, None)
    try:
        from . import builtin_agents

        builtin_agents.ensure_default_agents(user["id"])
    except Exception:
        pass
    return _public(user)


def get_user(user_id: str) -> dict | None:
    init_db()
    u = UserRepository.get_by_id(user_id)
    return _public(u) if u else None


# --- tokens ---------------------------------------------------------------------------------------
_secret_cache: bytes | None = None


def _secret() -> bytes:
    global _secret_cache
    if _secret_cache is None:
        configured = os.getenv("TECTONIC_AUTH_SECRET", "").strip()
        if configured:
            _secret_cache = configured.encode()
        else:
            path = data_dir() / "auth_secret"
            if not path.exists():
                path.write_text(secrets.token_hex(32), encoding="utf-8")
            _secret_cache = path.read_text(encoding="utf-8").strip().encode()
    return _secret_cache


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def issue_token(user: dict) -> str:
    """Issue a secure signed bearer token carrying user details and expiration."""
    raw_role = str(user.get("role") or ("admin" if is_admin(user) else "user")).strip().lower()
    body = _b64(
        json.dumps(
            {
                "u": user["id"],
                "sub": user["id"],
                "username": user["username"],
                "email": user.get("email", ""),
                "admin": is_admin(user),
                "role": raw_role,
                "rbac_role": rbac.normalize_role(user),
                "org_id": user.get("org_id") or "default",
                "status": str(user.get("status") or "active").strip().lower() or "active",
                "exp": int(time.time()) + TOKEN_TTL_SECONDS,
                "iat": int(time.time()),
            }
        ).encode()
    )
    sig = _b64(hmac.new(_secret(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"


def verify_token_claims(token: str | None) -> dict[str, Any] | None:
    """Verified claims dict for a valid non-expired token, else None."""
    if not token or not isinstance(token, str):
        return None

    parts = token.split(".")
    # Support 2-part signed bearer token (body.signature)
    if len(parts) == 2:
        body, sig = parts
        try:
            expected_sig = _b64(hmac.new(_secret(), body.encode(), hashlib.sha256).digest())
            if not hmac.compare_digest(sig, expected_sig):
                return None
            claims = json.loads(_unb64(body))
            if claims.get("exp", 0) <= time.time():
                return None
            user_id = claims.get("u") or claims.get("sub")
            if user_id and is_user_id(user_id):
                return claims
        except Exception:
            return None

    # Support 3-part standard JWT (header.payload.signature)
    elif len(parts) == 3:
        try:
            import jwt
            claims = jwt.decode(token, _secret().decode("utf-8", errors="ignore"), algorithms=["HS256"])
            user_id = claims.get("u") or claims.get("sub")
            if user_id and is_user_id(user_id):
                return claims
        except Exception:
            return None

    return None


def verify_token(token: str | None) -> str | None:
    """The user id a token was issued to, or None if it is missing, forged or expired."""
    claims = verify_token_claims(token)
    if not claims:
        return None
    return claims.get("u") or claims.get("sub")


def _hydrate_user_from_claims(claims: dict[str, Any]) -> dict | None:
    """Rebuild the user row in SQLite from a verified HMAC token after an ephemeral cold start."""
    if os.getenv("TECTONIC_AUTH_HYDRATE", "on").strip().lower() in ("off", "0", "false", "no"):
        return None
    user_id = claims.get("u") or claims.get("sub")
    if not user_id or not is_user_id(user_id):
        return None
    username = str(claims.get("username") or user_id).strip() or user_id
    email = str(claims.get("email") or "").strip() or f"{user_id}@tectonic.local"
    raw_claim_role = str(claims.get("role") or "").strip().lower()
    admin_flag = (
        bool(claims.get("admin"))
        or raw_claim_role in ("super_admin", "org_admin", "admin")
        or is_admin_username(username)
    )
    org_id = str(claims.get("org_id") or "default").strip() or "default"
    claim_status = str(claims.get("status") or "active").strip().lower() or "active"
    resolved_role = (
        raw_claim_role
        if raw_claim_role in ("super_admin", "org_admin", "admin", "employee", "user")
        else ("admin" if admin_flag else "user")
    )
    with _lock:
        existing = get_user(user_id)
        if existing is not None:
            return existing
        try:
            user = UserRepository.create(
                user_id=user_id,
                username=username,
                email=email,
                password_hash="",
                is_admin=admin_flag,
                org_id=org_id,
                role=resolved_role,
                status=claim_status,
            )
            SubscriptionRepository.create_starter(user_id)
            try:
                from . import builtin_agents

                builtin_agents.ensure_default_agents(user_id)
            except Exception:
                pass
            return _public(user)
        except Exception:
            return get_user(user_id)


# --- request gate ---------------------------------------------------------------------------------
# Paths that need a signed-in user or API key; everything else is public SPA, /auth/*, /v1/docs, or password-gated key minting.
_PROTECTED = (
    "/v1/",
    "/api/", "/modules", "/directory", "/studio", "/connectors", "/media/",
    "/run", "/apps/", "/list-apps", "/ws/", "/auth/me",
    "/dev-ui", "/debug", "/builder", "/agent-identity", "/eval", "/version",
)
_PUBLIC_V1_DOCS = ("/v1/docs", "/v1/redoc", "/v1/openapi.json", "/v1/health")
_PASSWORD_KEY_MINT_PATHS = ("/v1/keys", "/api/keys")
_ADK_PREFIXES = (
    "/run", "/apps/", "/list-apps", "/dev-ui", "/debug", "/builder",
    "/agent-identity", "/eval", "/version",
)
_SESSION_PATH = re.compile(r"^/apps/([^/]+)/users/([^/]+)(/.*)?$")
_APP_INFO_PATH = re.compile(r"^/apps/([^/]+)/app-info$")
_KEY_ROTATE_PATH = re.compile(r"^/(?:v1|api)/keys/[^/]+/rotate$")

# Routes permitted even when the account's subscription is expired (so the user can view & choose a plan)
_EXPIRED_ALLOWED_PATHS = (
    "/api/plans", "/api/plan", "/api/billing", "/auth/me", "/auth/config",
    "/api/env", "/health", "/healthz", "/api/web-search",
    "/v1/plans", "/v1/plan", "/v1/me", "/v1/keys", "/api/keys",
)


def _adk_allowed(path: str) -> bool:
    """ADK routes a user may call (their own sessions and runs); the rest of ADK's dev surface is closed."""
    return path in ("/run", "/run_sse", "/list-apps") or path.startswith("/apps/")


def may_use_app(app_name: str, user_id: str) -> bool:
    return app_name == BUILDER_APP or owner_of_app(app_name) == user_id


def _token_from(scope: dict) -> str | None:
    headers = {k.lower(): v for k, v in (scope.get("headers") or [])}
    auth_val = headers.get(b"authorization", b"")
    if auth_val.lower().startswith(b"bearer "):
        return auth_val[7:].decode("latin-1").strip()
    for header_name in (b"x-api-key", b"x-goog-api-key"):
        raw = headers.get(header_name)
        if raw:
            val = raw.decode("latin-1").strip()
            if val:
                return val
    query = (scope.get("query_string") or b"").decode("latin-1")
    match = re.search(r"(?:^|&)(?:token|api_key)=([^&]+)", query)
    return match.group(1) if match else None


def _client_ip(scope: dict) -> str | None:
    for k, v in scope.get("headers") or []:
        if k.lower() == b"x-forwarded-for" and v:
            return v.decode("latin-1").split(",")[0].strip()
    client = scope.get("client")
    return str(client[0]) if client and len(client) >= 1 else None


async def _send_json(
    send,
    status: int,
    payload: Any,
    *,
    path: str = "",
    request_id: str | None = None,
    extra_headers: dict[str, str] | None = None,
    error_type: str = "invalid_request_error",
    error_code: str | None = None,
) -> None:
    if path.startswith("/v1/") and isinstance(payload, dict) and status >= 400 and "error" not in payload:
        msg = str(payload.get("detail") or payload.get("message") or "Request failed")
        payload = {
            **payload,
            "error": {
                "message": msg,
                "type": error_type,
                "code": error_code or payload.get("code") or f"http_{status}",
                "param": None,
            },
            **({"request_id": request_id} if request_id else {}),
        }
    body = json.dumps(payload).encode()
    hdrs: list[tuple[bytes, bytes]] = [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode()),
    ]
    if request_id:
        hdrs.append((b"x-request-id", request_id.encode("latin-1")))
    if extra_headers:
        for k, v in extra_headers.items():
            hdrs.append((k.lower().encode("latin-1"), str(v).encode("latin-1")))
    await send({"type": "http.response.start", "status": status, "headers": hdrs})
    await send({"type": "http.response.body", "body": body})


async def _read_body(receive) -> bytes:
    chunks = []
    while True:
        message = await receive()
        if message["type"] == "http.disconnect":
            break
        chunks.append(message.get("body", b""))
        if not message.get("more_body"):
            break
    return b"".join(chunks)


def _is_password_gated_key_action(method: str, path: str) -> bool:
    if method != "POST":
        return False
    return path in _PASSWORD_KEY_MINT_PATHS or bool(_KEY_ROTATE_PATH.match(path))


class AuthMiddleware:
    """Authenticates API calls (JWT session tokens or ``tec_live_`` API keys) and confines each call
    to the caller's workspace, plan entitlements, key scopes, allowed agents, and RPM rate limits.
    """

    def __init__(self, app, list_apps) -> None:
        self.app = app
        self.list_apps = list_apps

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        method = str(scope.get("method") or "GET").upper()
        if not path.startswith(_PROTECTED):
            return await self.app(scope, receive, send)
        if scope["type"] == "http" and method == "OPTIONS":
            return await self.app(scope, receive, send)
        if scope["type"] == "http" and any(path == d or path.startswith(d + "/") for d in _PUBLIC_V1_DOCS):
            return await self.app(scope, receive, send)
        # External payment gateway webhooks authenticate via HMAC signature inside billing.handle_webhook.
        if scope["type"] == "http" and method == "POST" and path == "/api/billing/webhook":
            return await self.app(scope, receive, send)

        request_id = f"req_{secrets.token_hex(8)}"
        token = _token_from(scope)

        # Password-gated key generation/rotation may be called headlessly without a pre-existing token.
        if token is None and scope["type"] == "http" and _is_password_gated_key_action(method, path):
            return await self.app(scope, receive, send)

        from . import api_keys
        from .db import ApiUsageRepository

        key_record: dict[str, Any] | None = None
        rl_headers: dict[str, str] = {}
        user_id: str | None = None
        user_rec: dict[str, Any] | None = None

        if api_keys.is_api_key(token):
            key_record = api_keys.authenticate_key(token)
            if key_record is not None:
                user_id = key_record["user_id"]
                user_rec = get_user(user_id)
            if key_record is None or user_id is None or user_rec is None:
                if scope["type"] == "websocket":
                    await receive()
                    return await send({"type": "websocket.close", "code": 4401})
                return await _send_json(
                    send,
                    401,
                    {"detail": "Invalid, expired, or revoked API key"},
                    path=path,
                    request_id=request_id,
                    error_type="authentication_error",
                    error_code="invalid_api_key",
                )

            req_scope = api_keys.required_scope_for(method, path)
            if not api_keys.has_scope(key_record, req_scope):
                if scope["type"] == "websocket":
                    await receive()
                    return await send({"type": "websocket.close", "code": 4403})
                return await _send_json(
                    send,
                    403,
                    {
                        "code": "INSUFFICIENT_SCOPE",
                        "detail": f"API key lacks required scope '{req_scope}'.",
                        "required_scope": req_scope,
                    },
                    path=path,
                    request_id=request_id,
                    error_type="permission_error",
                    error_code="insufficient_scope",
                )

            allowed, rl_headers, _retry_after = api_keys.check_rate_limit(key_record)
            if not allowed:
                if scope["type"] == "websocket":
                    await receive()
                    return await send({"type": "websocket.close", "code": 4429})
                return await _send_json(
                    send,
                    429,
                    {"code": "RATE_LIMIT_EXCEEDED", "detail": "API key rate limit exceeded. Please retry later."},
                    path=path,
                    request_id=request_id,
                    extra_headers=rl_headers,
                    error_type="rate_limit_error",
                    error_code="rate_limit_exceeded",
                )
        else:
            claims = verify_token_claims(token)
            user_id = (claims.get("u") or claims.get("sub")) if claims else None
            user_rec = get_user(user_id) if user_id else None
            if user_rec is None and claims is not None:
                user_rec = _hydrate_user_from_claims(claims)
            if user_id is None or user_rec is None:
                if scope["type"] == "websocket":
                    await receive()
                    return await send({"type": "websocket.close", "code": 4401})
                return await _send_json(
                    send,
                    401,
                    {"detail": "Sign in required"},
                    path=path,
                    request_id=request_id,
                    error_type="authentication_error",
                    error_code="authentication_required",
                )

        if not rbac.is_active_user(user_rec):
            if scope["type"] == "websocket":
                await receive()
                return await send({"type": "websocket.close", "code": 4403})
            return await _send_json(
                send,
                403,
                {"code": "ACCOUNT_DISABLED", "detail": "Your account has been disabled by your organization administrator."},
                path=path,
                request_id=request_id,
                extra_headers=rl_headers,
                error_type="permission_error",
                error_code="account_disabled",
            )

        # Check subscription expiration
        sub = SubscriptionRepository.get_by_user_id(user_id)
        if sub:
            now = time.time()
            is_expired = sub["status"] == "expired" or now >= sub["expires_at"]
            if is_expired:
                is_allowed_path = any(
                    path == p or path.startswith(p + "/") or path.startswith(p + "?")
                    for p in _EXPIRED_ALLOWED_PATHS
                )
                if not is_allowed_path:
                    if scope["type"] == "websocket":
                        await receive()
                        return await send({"type": "websocket.close", "code": 4403})
                    return await _send_json(
                        send,
                        403,
                        {
                            "code": "PLAN_EXPIRED",
                            "detail": (
                                "Your 7-day Starter plan has expired. To create another starter plan, "
                                "please register a new account. Other plans are available for accounts "
                                "with username containing 'admin'."
                            ),
                            "plan_id": sub.get("plan_id", "starter"),
                            "expires_at": sub.get("expires_at"),
                        },
                        path=path,
                        request_id=request_id,
                        extra_headers=rl_headers,
                        error_type="permission_error",
                        error_code="plan_expired",
                    )

        if path.startswith(_ADK_PREFIXES) and not _adk_allowed(path):
            return await _send_json(send, 404, {"detail": "Not found"}, path=path, request_id=request_id)

        started_ms = time.perf_counter() * 1000.0
        resp_status = 200
        injected_headers = {**rl_headers, "x-request-id": request_id}

        async def _wrapped_send(message):
            nonlocal resp_status
            if message["type"] == "http.response.start":
                resp_status = int(message.get("status", 200))
                existing = [(k, v) for k, v in (message.get("headers") or [])]
                existing_names = {k.lower() for k, _ in existing}
                for hk, hv in injected_headers.items():
                    if hk.lower().encode("latin-1") not in existing_names:
                        existing.append((hk.lower().encode("latin-1"), str(hv).encode("latin-1")))
                message = {**message, "headers": existing}
            await send(message)

        try:
            raw_hdrs = {k.decode("latin-1").lower(): v.decode("latin-1").strip() for k, v in (scope.get("headers") or [])}
            ctx_agent = raw_hdrs.get("x-tectonic-agent-id") or None
            ctx_session = raw_hdrs.get("x-tectonic-session-id") or None
            ctx_team = raw_hdrs.get("x-tectonic-team") or None
            if key_record is not None and (ctx_agent or ctx_team):
                for target_ref in (ctx_agent, ctx_team):
                    if target_ref and not api_keys.is_agent_allowed(key_record, target_ref):
                        return await _send_json(
                            _wrapped_send,
                            403,
                            {"detail": f"API key is not permitted to access agent '{target_ref}'."},
                            path=path,
                            request_id=request_id,
                            error_type="permission_error",
                            error_code="forbidden_agent",
                        )
            mod_ctx = (
                {"agent_id": ctx_agent, "session_id": ctx_session, "team": ctx_team}
                if (ctx_agent or ctx_session or ctx_team)
                else None
            )
            with as_user(user_id), api_keys.as_api_key(key_record), api_keys.as_module_call_context(mod_ctx):
                if path == "/list-apps":
                    return await _send_json(
                        _wrapped_send, 200, [BUILDER_APP, *self.list_apps()], path=path, request_id=request_id
                    )

                match = _SESSION_PATH.match(path) or _APP_INFO_PATH.match(path)
                if match:
                    app_name = match.group(1)
                    if (
                        not may_use_app(app_name, user_id)
                        or "/trigger/" in path
                        or (key_record is not None and not api_keys.is_agent_allowed(key_record, app_name))
                    ):
                        return await _send_json(
                            _wrapped_send, 403, {"detail": "Not your agent"}, path=path, request_id=request_id
                        )
                    if _SESSION_PATH.match(path) and match.group(2) != user_id:
                        new_path = f"/apps/{app_name}/users/{user_id}{match.group(3) or ''}"
                        scope = {**scope, "path": new_path, "raw_path": new_path.encode()}

                if path in ("/run", "/run_sse") and method == "POST":
                    raw = await _read_body(receive)
                    try:
                        payload: Any = json.loads(raw or b"{}")
                    except ValueError:
                        return await _send_json(
                            _wrapped_send, 400, {"detail": "Invalid JSON body"}, path=path, request_id=request_id
                        )
                    app_name = str(payload.get("appName") or payload.get("app_name") or "")
                    if not may_use_app(app_name, user_id) or (
                        key_record is not None and not api_keys.is_agent_allowed(key_record, app_name)
                    ):
                        return await _send_json(
                            _wrapped_send, 403, {"detail": "Not your agent"}, path=path, request_id=request_id
                        )
                    for key in ("userId", "user_id"):
                        if key in payload:
                            payload[key] = user_id
                    if "userId" not in payload and "user_id" not in payload:
                        payload["userId"] = user_id
                    body = json.dumps(payload).encode()
                    headers = [(k, v) for k, v in scope.get("headers") or [] if k != b"content-length"]
                    scope = {**scope, "headers": [*headers, (b"content-length", str(len(body)).encode())]}
                    sent = False

                    async def replay():
                        nonlocal sent
                        if not sent:
                            sent = True
                            return {"type": "http.request", "body": body, "more_body": False}
                        return await receive()

                    return await self.app(scope, replay, _wrapped_send)

                return await self.app(scope, receive, _wrapped_send)
        finally:
            if key_record is not None and scope["type"] == "http":
                try:
                    elapsed = max(0.0, time.perf_counter() * 1000.0 - started_ms)
                    ApiUsageRepository.record(
                        key_id=key_record["id"],
                        user_id=user_id,
                        method=method,
                        path=path,
                        status_code=resp_status,
                        latency_ms=elapsed,
                        ip=_client_ip(scope),
                    )
                except Exception:
                    pass
