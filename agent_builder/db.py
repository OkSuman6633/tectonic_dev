"""Local persistence layer: SQLite database and repository pattern.

Replaces loose json files with a thread-safe local SQLite database (tectonic.db),
providing a clean repository abstraction layer ready for PostgreSQL/cloud migration.
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent

_db_lock = threading.RLock()
_local = threading.local()
_all_connections: set[sqlite3.Connection] = set()
_conn_generation = 0


def data_dir() -> Path:
    raw = os.getenv("TECTONIC_DATA_DIR")
    path = Path(raw) if raw else PROJECT_ROOT / "data"
    path.mkdir(parents=True, exist_ok=True)
    return path


def get_db_path() -> Path:
    return data_dir() / "tectonic.db"


def get_connection() -> sqlite3.Connection:
    """Thread-local SQLite connection with WAL mode and foreign keys enabled."""
    db_file = str(get_db_path())
    conn = getattr(_local, "connection", None)
    conn_path = getattr(_local, "connection_path", None)
    conn_gen = getattr(_local, "connection_gen", -1)

    with _db_lock:
        current_gen = _conn_generation
        if conn is None or conn_path != db_file or conn_gen != current_gen:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
                _all_connections.discard(conn)
            conn = sqlite3.connect(db_file, timeout=20.0, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA synchronous = NORMAL;")
            conn.execute("PRAGMA foreign_keys = ON;")
            _all_connections.add(conn)
            _local.connection = conn
            _local.connection_path = db_file
            _local.connection_gen = current_gen

    return conn


def close_connections() -> None:
    """Close all cached SQLite connections across threads (used before DB restore/teardown)."""
    global _conn_generation
    with _db_lock:
        _conn_generation += 1
        for conn in list(_all_connections):
            try:
                conn.close()
            except Exception:
                pass
        _all_connections.clear()
    _local.connection = None
    _local.connection_path = None
    _local.connection_gen = -1


def _ensure_user_rbac_columns(conn: sqlite3.Connection) -> None:
    """Idempotent schema migration adding org_id, role, and status columns for RBAC."""
    existing = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
    if "org_id" not in existing:
        conn.execute("ALTER TABLE users ADD COLUMN org_id TEXT NOT NULL DEFAULT 'default';")
    if "role" not in existing:
        conn.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';")
    if "status" not in existing:
        conn.execute("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';")
    conn.execute(
        "UPDATE users SET role = 'admin' WHERE is_admin = 1 AND role NOT IN ('admin', 'org_admin', 'super_admin');"
    )
    conn.execute("UPDATE users SET status = 'active' WHERE status IS NULL OR status = '';")


def _ensure_api_key_columns(conn: sqlite3.Connection) -> None:
    """Idempotent schema migration adding org & creator attribution columns on api_keys."""
    existing = {row["name"] for row in conn.execute("PRAGMA table_info(api_keys)").fetchall()}
    if "org_id" not in existing:
        conn.execute("ALTER TABLE api_keys ADD COLUMN org_id TEXT NOT NULL DEFAULT 'default';")
    if "created_by_user_id" not in existing:
        conn.execute("ALTER TABLE api_keys ADD COLUMN created_by_user_id TEXT;")
    if "created_by_username" not in existing:
        conn.execute("ALTER TABLE api_keys ADD COLUMN created_by_username TEXT;")
    if "revoked_by" not in existing:
        conn.execute("ALTER TABLE api_keys ADD COLUMN revoked_by TEXT;")
    conn.execute(
        """
        UPDATE api_keys
        SET org_id = COALESCE((SELECT org_id FROM users WHERE users.id = api_keys.user_id), org_id, 'default'),
            created_by_user_id = COALESCE(created_by_user_id, user_id),
            created_by_username = COALESCE(
                created_by_username,
                (SELECT username FROM users WHERE users.id = api_keys.user_id),
                user_id
            )
        WHERE created_by_username IS NULL OR created_by_user_id IS NULL;
        """
    )


def _ensure_billing_columns(conn: sqlite3.Connection) -> None:
    """Idempotent schema migration for existing SQLite DBs."""
    migrations = {
        "users": {
            "email_verified": "INTEGER NOT NULL DEFAULT 0",
        },
        "subscriptions": {
            "auto_renew": "INTEGER NOT NULL DEFAULT 1",
            "billing_cycle": "TEXT NOT NULL DEFAULT 'trial_7d'",
            "currency": "TEXT NOT NULL DEFAULT 'INR'",
        },
        "billing_payment_methods": {
            "method_type": "TEXT NOT NULL DEFAULT 'card'",
            "display_label": "TEXT NOT NULL DEFAULT ''",
            "details_json": "TEXT NOT NULL DEFAULT '{}'",
        },
        "billing_transactions": {
            "payment_method_type": "TEXT NOT NULL DEFAULT 'card'",
            "psp_order_id": "TEXT",
            "psp_payment_id": "TEXT",
            "psp_subscription_id": "TEXT",
            "method_details_json": "TEXT NOT NULL DEFAULT '{}'",
        },
    }
    for table, cols in migrations.items():
        existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        for col_name, col_def in cols.items():
            if col_name not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def};")


def init_db() -> None:
    """Initialize schema tables and run legacy file migrations."""
    with _db_lock:
        conn = get_connection()
        with conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    salt TEXT NOT NULL DEFAULT '',
                    is_admin INTEGER NOT NULL DEFAULT 0,
                    role TEXT NOT NULL DEFAULT 'user',
                    org_id TEXT NOT NULL DEFAULT 'default',
                    status TEXT NOT NULL DEFAULT 'active',
                    email_verified INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                """
            )
            _ensure_user_rbac_columns(conn)
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS subscriptions (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL UNIQUE,
                    plan_id TEXT NOT NULL DEFAULT 'starter',
                    status TEXT NOT NULL DEFAULT 'active',
                    started_at REAL NOT NULL,
                    expires_at REAL NOT NULL,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_subscriptions_expires_at ON subscriptions(expires_at);")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS billing_payment_methods (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    provider TEXT NOT NULL DEFAULT 'demo',
                    mode TEXT NOT NULL DEFAULT 'demo',
                    brand TEXT NOT NULL,
                    last4 TEXT NOT NULL,
                    exp_month INTEGER NOT NULL,
                    exp_year INTEGER NOT NULL,
                    cardholder_name TEXT NOT NULL DEFAULT '',
                    psp_payment_method_id TEXT,
                    is_default INTEGER NOT NULL DEFAULT 1,
                    created_at REAL NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS billing_transactions (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    plan_id TEXT NOT NULL,
                    billing_cycle TEXT NOT NULL DEFAULT 'monthly',
                    amount_cents INTEGER NOT NULL,
                    currency TEXT NOT NULL DEFAULT 'USD',
                    mode TEXT NOT NULL DEFAULT 'demo',
                    provider TEXT NOT NULL DEFAULT 'demo',
                    status TEXT NOT NULL DEFAULT 'pending',
                    failure_code TEXT,
                    failure_message TEXT,
                    payment_method_id TEXT,
                    card_brand TEXT,
                    card_last4 TEXT,
                    psp_session_id TEXT,
                    invoice_number TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS processed_webhook_events (
                    event_id TEXT PRIMARY KEY,
                    provider TEXT NOT NULL,
                    received_at REAL NOT NULL
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_billing_pm_user ON billing_payment_methods(user_id, created_at DESC);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_billing_tx_user ON billing_transactions(user_id, created_at DESC);")
            _ensure_billing_columns(conn)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_billing_tx_psp_session ON billing_transactions(psp_session_id);")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS email_verifications (
                    id TEXT PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    username TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    salt TEXT NOT NULL DEFAULT '',
                    org_name TEXT NOT NULL DEFAULT '',
                    otp_hash TEXT NOT NULL,
                    expires_at REAL NOT NULL,
                    resend_after REAL NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    verified INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_email_verif_expires ON email_verifications(expires_at);")
            ev_cols = {r["name"] for r in conn.execute("PRAGMA table_info(email_verifications)").fetchall()}
            if "org_name" not in ev_cols:
                conn.execute("ALTER TABLE email_verifications ADD COLUMN org_name TEXT NOT NULL DEFAULT '';")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS enterprise_inquiries (
                    id TEXT PRIMARY KEY,
                    user_id TEXT,
                    full_name TEXT NOT NULL,
                    work_email TEXT NOT NULL,
                    company_name TEXT NOT NULL,
                    phone TEXT NOT NULL DEFAULT '',
                    team_size TEXT NOT NULL DEFAULT '',
                    notes TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'submitted',
                    created_at REAL NOT NULL
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_enterprise_inq_created ON enterprise_inquiries(created_at DESC);")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL DEFAULT 'local',
                    title TEXT NOT NULL DEFAULT 'New Conversation',
                    builder_session_id TEXT,
                    chat_target TEXT,
                    messages_json TEXT NOT NULL DEFAULT '[]',
                    spec_json TEXT NOT NULL DEFAULT '{}',
                    journey_json TEXT,
                    decision_group_json TEXT,
                    telemetry_json TEXT NOT NULL DEFAULT '{}',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_conversations_user_updated ON conversations(user_id, updated_at DESC);")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS api_keys (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    key_prefix TEXT NOT NULL,
                    key_hash TEXT NOT NULL UNIQUE,
                    scopes_json TEXT NOT NULL DEFAULT '["*"]',
                    allowed_agents_json TEXT NOT NULL DEFAULT '["*"]',
                    rate_limit_rpm INTEGER,
                    status TEXT NOT NULL DEFAULT 'active',
                    expires_at REAL,
                    last_used_at REAL,
                    last_used_ip TEXT,
                    total_requests INTEGER NOT NULL DEFAULT 0,
                    total_tokens INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    revoked_at REAL,
                    org_id TEXT NOT NULL DEFAULT 'default',
                    created_by_user_id TEXT,
                    created_by_username TEXT,
                    revoked_by TEXT,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_api_keys_user_created ON api_keys(user_id, created_at DESC);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);")
            _ensure_api_key_columns(conn)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_api_keys_org_created ON api_keys(org_id, created_at DESC);")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS api_usage_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    key_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    method TEXT NOT NULL,
                    path TEXT NOT NULL,
                    agent_id TEXT,
                    status_code INTEGER NOT NULL,
                    latency_ms REAL NOT NULL DEFAULT 0,
                    tokens_used INTEGER NOT NULL DEFAULT 0,
                    ip TEXT,
                    created_at REAL NOT NULL
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_api_usage_key_created ON api_usage_logs(key_id, created_at DESC);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_api_usage_user_created ON api_usage_logs(user_id, created_at DESC);")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS agent_runs (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL DEFAULT 'local',
                    target TEXT NOT NULL,
                    kind TEXT NOT NULL DEFAULT 'agent',
                    session_id TEXT,
                    status TEXT NOT NULL DEFAULT 'queued',
                    input_preview TEXT NOT NULL DEFAULT '',
                    reply TEXT,
                    trace_json TEXT NOT NULL DEFAULT '[]',
                    images_json TEXT NOT NULL DEFAULT '[]',
                    error TEXT,
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    started_at REAL,
                    finished_at REAL
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_agent_runs_user_created ON agent_runs(user_id, created_at DESC);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_users_org_created ON users(org_id, created_at ASC);")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS organizations (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    plan_tier TEXT NOT NULL DEFAULT 'enterprise',
                    status TEXT NOT NULL DEFAULT 'active',
                    owner_user_id TEXT,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS org_policies (
                    org_id TEXT PRIMARY KEY,
                    tone_preset TEXT NOT NULL DEFAULT 'professional',
                    tone_instructions TEXT NOT NULL DEFAULT '',
                    enforce_tone INTEGER NOT NULL DEFAULT 0,
                    default_model_mode TEXT NOT NULL DEFAULT 'default',
                    allow_user_model_override INTEGER NOT NULL DEFAULT 1,
                    updated_by TEXT,
                    updated_at REAL NOT NULL,
                    FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
                );
                """
            )
            now_ts = time.time()
            conn.execute(
                """
                INSERT OR IGNORE INTO organizations (id, name, slug, plan_tier, status, owner_user_id, created_at, updated_at)
                VALUES ('default', 'Default Organization', 'default', 'enterprise', 'active', NULL, ?, ?)
                """,
                (now_ts, now_ts),
            )
            conn.execute(
                """
                INSERT OR IGNORE INTO org_policies (
                    org_id, tone_preset, tone_instructions, enforce_tone,
                    default_model_mode, allow_user_model_override, updated_by, updated_at
                ) VALUES ('default', 'professional', '', 0, 'default', 1, 'system', ?)
                """,
                (now_ts,),
            )
            # Ensure every org referenced by existing users has an organization + default policy row.
            conn.execute(
                """
                INSERT OR IGNORE INTO organizations (id, name, slug, plan_tier, status, owner_user_id, created_at, updated_at)
                SELECT DISTINCT org_id, org_id, org_id, 'enterprise', 'active', NULL, ?, ?
                FROM users
                WHERE org_id IS NOT NULL AND org_id != ''
                """,
                (now_ts, now_ts),
            )
            conn.execute(
                """
                INSERT OR IGNORE INTO org_policies (
                    org_id, tone_preset, tone_instructions, enforce_tone,
                    default_model_mode, allow_user_model_override, updated_by, updated_at
                )
                SELECT DISTINCT org_id, 'professional', '', 0, 'default', 1, 'system', ?
                FROM users
                WHERE org_id IS NOT NULL AND org_id != ''
                """,
                (now_ts,),
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS mcp_servers (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    org_id TEXT NOT NULL DEFAULT 'default',
                    name TEXT NOT NULL,
                    slug TEXT NOT NULL,
                    tool_prefix TEXT NOT NULL DEFAULT '',
                    transport TEXT NOT NULL,
                    url TEXT NOT NULL DEFAULT '',
                    command TEXT NOT NULL DEFAULT '',
                    args_json TEXT NOT NULL DEFAULT '[]',
                    headers_encrypted TEXT NOT NULL DEFAULT '',
                    env_encrypted TEXT NOT NULL DEFAULT '',
                    header_hints_json TEXT NOT NULL DEFAULT '{}',
                    env_hints_json TEXT NOT NULL DEFAULT '{}',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    status TEXT NOT NULL DEFAULT 'connected',
                    last_error TEXT,
                    tools_json TEXT NOT NULL DEFAULT '[]',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    last_connected_at REAL
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_mcp_servers_user_created ON mcp_servers(user_id, created_at ASC);")

        _migrate_legacy_data(conn)


def _migrate_legacy_data(conn: sqlite3.Connection) -> None:
    """Migrate legacy users.json and plans.json to SQLite if present."""
    users_json_path = data_dir() / "users.json"
    plans_json_path = data_dir() / "plans.json"

    plans_data: dict[str, str] = {}
    if plans_json_path.exists():
        try:
            plans_data = json.loads(plans_json_path.read_text(encoding="utf-8"))
        except Exception:
            plans_data = {}

    if users_json_path.exists():
        try:
            users_dict = json.loads(users_json_path.read_text(encoding="utf-8"))
            if isinstance(users_dict, dict):
                now = time.time()
                for key, u in users_dict.items():
                    if not isinstance(u, dict) or "id" not in u:
                        continue
                    user_id = u["id"]
                    username = u.get("username", key)
                    email = u.get("email") or f"{username.lower()}@tectonic.local"
                    pw_hash = u.get("hash", "")
                    salt = u.get("salt", "")
                    is_admin = 1 if u.get("first") else 0
                    created_at = float(u.get("created", now))

                    # Check if user already in DB
                    cur = conn.execute("SELECT id FROM users WHERE id = ?", (user_id,))
                    if not cur.fetchone():
                        with conn:
                            conn.execute(
                                """
                                INSERT INTO users (id, username, email, password_hash, salt, is_admin, created_at, updated_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (user_id, username, email, pw_hash, salt, is_admin, created_at, now),
                            )

                            # Assign subscription: existing plan from plans.json, else Starter
                            user_plan = plans_data.get(user_id, "starter")
                            # If plan is starter, grant 7 days from created_at or now
                            expires_at = created_at + 7 * 86400 if user_plan == "starter" else now + 30 * 86400
                            sub_status = "active" if expires_at > now else "expired"
                            sub_id = f"sub_{user_id}"

                            conn.execute(
                                """
                                INSERT OR IGNORE INTO subscriptions
                                (id, user_id, plan_id, status, started_at, expires_at, created_at, updated_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (sub_id, user_id, user_plan, sub_status, created_at, expires_at, created_at, now),
                            )
        except Exception:
            pass  # Fail-safe: don't crash on corrupted legacy json


def _cloud_sync(*, immediate: bool = False) -> None:
    """Persist SQLite snapshots to GCS when TECTONIC_GCS_BUCKET is configured."""
    try:
        from .cloud_storage import sync_db

        sync_db(immediate=immediate)
    except Exception:
        pass


# --- UserRepository -------------------------------------------------------------------------------
class UserRepository:
    @staticmethod
    def get_by_id(user_id: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,))
        row = cur.fetchone()
        return dict(row) if row else None

    @staticmethod
    def get_by_username(username: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM users WHERE LOWER(username) = LOWER(?)", (username.strip(),))
        row = cur.fetchone()
        return dict(row) if row else None

    @staticmethod
    def get_by_email(email: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", (email.strip(),))
        row = cur.fetchone()
        return dict(row) if row else None

    @staticmethod
    def get_by_login(identifier: str) -> dict[str, Any] | None:
        """Finds user by either username or email."""
        clean = (identifier or "").strip()
        if "@" in clean:
            user = UserRepository.get_by_email(clean)
            if user:
                return user
        return UserRepository.get_by_username(clean)

    @staticmethod
    def count() -> int:
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT COUNT(*) AS total FROM users")
        row = cur.fetchone()
        return int(row["total"]) if row else 0

    @staticmethod
    def create(
        user_id: str,
        username: str,
        email: str,
        password_hash: str,
        salt: str = "",
        is_admin: bool = False,
        org_id: str = "default",
        role: str | None = None,
        status: str = "active",
        email_verified: bool = False,
        created_at: float | None = None,
    ) -> dict[str, Any]:
        init_db()
        now = time.time()
        created = created_at if created_at is not None else now
        resolved_role = (role or ("admin" if is_admin else "user")).strip().lower()
        if resolved_role not in ("super_admin", "org_admin", "admin", "employee", "user"):
            resolved_role = "admin" if is_admin else "user"
        resolved_org = (org_id or "default").strip() or "default"
        resolved_is_admin = 1 if (is_admin or resolved_role in ("super_admin", "org_admin", "admin")) else 0
        resolved_status = status.strip().lower() if status else "active"
        if resolved_status not in ("active", "disabled"):
            resolved_status = "active"
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO organizations (
                        id, name, slug, plan_tier, status, owner_user_id, created_at, updated_at
                    ) VALUES (?, ?, ?, 'enterprise', 'active', NULL, ?, ?)
                    """,
                    (resolved_org, resolved_org, resolved_org, now, now),
                )
                conn.execute(
                    """
                    INSERT OR IGNORE INTO org_policies (
                        org_id, tone_preset, tone_instructions, enforce_tone,
                        default_model_mode, allow_user_model_override, updated_by, updated_at
                    ) VALUES (?, 'professional', '', 0, 'default', 1, 'system', ?)
                    """,
                    (resolved_org, now),
                )
                conn.execute(
                    """
                    INSERT INTO users (
                        id, username, email, password_hash, salt, is_admin, role, org_id,
                        status, email_verified, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        user_id,
                        username.strip(),
                        email.strip(),
                        password_hash,
                        salt,
                        resolved_is_admin,
                        resolved_role,
                        resolved_org,
                        resolved_status,
                        1 if email_verified else 0,
                        created,
                        now,
                    ),
                )
        user = UserRepository.get_by_id(user_id)
        if user is None:
            raise RuntimeError(f"Failed to create user record for {user_id}")
        _cloud_sync(immediate=True)
        return user

    @staticmethod
    def update_password(user_id: str, password_hash: str, salt: str = "") -> None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    "UPDATE users SET password_hash = ?, salt = ?, updated_at = ? WHERE id = ?",
                    (password_hash, salt, now, user_id),
                )
        _cloud_sync(immediate=True)

    @staticmethod
    def list_all() -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM users ORDER BY created_at ASC")
        return [dict(r) for r in cur.fetchall()]

    @staticmethod
    def list_by_org(org_id: str) -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        resolved_org = (org_id or "default").strip() or "default"
        cur = conn.execute("SELECT * FROM users WHERE org_id = ? ORDER BY created_at ASC", (resolved_org,))
        return [dict(r) for r in cur.fetchall()]

    @staticmethod
    def count_active_admins_in_org(org_id: str) -> int:
        init_db()
        conn = get_connection()
        resolved_org = (org_id or "default").strip() or "default"
        cur = conn.execute(
            """
            SELECT COUNT(*) AS total FROM users
            WHERE org_id = ?
              AND COALESCE(status, 'active') = 'active'
              AND (is_admin = 1 OR role IN ('admin', 'org_admin', 'super_admin'))
            """,
            (resolved_org,),
        )
        row = cur.fetchone()
        return int(row["total"]) if row else 0

    @staticmethod
    def update_role_and_status(
        user_id: str,
        *,
        role: str | None = None,
        status: str | None = None,
    ) -> dict[str, Any] | None:
        init_db()
        existing = UserRepository.get_by_id(user_id)
        if existing is None:
            return None
        new_role = existing.get("role") or ("admin" if existing.get("is_admin") else "user")
        if role is not None:
            candidate = role.strip().lower()
            if candidate not in ("super_admin", "org_admin", "admin", "employee", "user"):
                raise ValueError(f"Unsupported role: {role!r}")
            new_role = candidate
        new_status = (existing.get("status") or "active").strip().lower()
        if status is not None:
            candidate_status = status.strip().lower()
            if candidate_status not in ("active", "disabled"):
                raise ValueError(f"Unsupported status: {status!r}")
            new_status = candidate_status
        new_is_admin = 1 if new_role in ("super_admin", "org_admin", "admin") else 0
        now = time.time()
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    "UPDATE users SET role = ?, is_admin = ?, status = ?, updated_at = ? WHERE id = ?",
                    (new_role, new_is_admin, new_status, now, user_id),
                )
        _cloud_sync(immediate=True)
        return UserRepository.get_by_id(user_id)


# --- OrganizationRepository & OrgPolicyRepository -------------------------------------------------
class OrganizationRepository:
    @staticmethod
    def get_by_id(org_id: str | None) -> dict[str, Any] | None:
        if not org_id:
            return None
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM organizations WHERE id = ?", (org_id.strip(),))
        row = cur.fetchone()
        return dict(row) if row else None

    @staticmethod
    def get_by_slug(slug: str | None) -> dict[str, Any] | None:
        if not slug:
            return None
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM organizations WHERE slug = ? COLLATE NOCASE", (slug.strip(),))
        row = cur.fetchone()
        return dict(row) if row else None

    @staticmethod
    def list_all() -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM organizations ORDER BY created_at ASC")
        return [dict(r) for r in cur.fetchall()]

    @staticmethod
    def create(
        org_id: str,
        name: str,
        slug: str,
        *,
        plan_tier: str = "enterprise",
        status: str = "active",
        owner_user_id: str | None = None,
    ) -> dict[str, Any]:
        init_db()
        now = time.time()
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO organizations (id, name, slug, plan_tier, status, owner_user_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (org_id.strip(), name.strip(), slug.strip().lower(), plan_tier, status, owner_user_id, now, now),
                )
                conn.execute(
                    """
                    INSERT OR IGNORE INTO org_policies (
                        org_id, tone_preset, tone_instructions, enforce_tone,
                        default_model_mode, allow_user_model_override, updated_by, updated_at
                    ) VALUES (?, 'professional', '', 0, 'default', 1, 'system', ?)
                    """,
                    (org_id.strip(), now),
                )
        org = OrganizationRepository.get_by_id(org_id)
        if org is None:
            raise RuntimeError(f"Failed to create organization {org_id}")
        _cloud_sync(immediate=True)
        return org

    @staticmethod
    def ensure_exists(org_id: str, name: str | None = None) -> dict[str, Any]:
        resolved_id = (org_id or "default").strip() or "default"
        existing = OrganizationRepository.get_by_id(resolved_id)
        if existing is not None:
            return existing
        return OrganizationRepository.create(
            org_id=resolved_id,
            name=(name or resolved_id).strip(),
            slug=resolved_id.lower(),
        )

    @staticmethod
    def update(org_id: str, *, name: str | None = None, plan_tier: str | None = None, status: str | None = None, owner_user_id: str | None = None) -> dict[str, Any] | None:
        init_db()
        existing = OrganizationRepository.get_by_id(org_id)
        if existing is None:
            return None
        new_name = name.strip() if name is not None and name.strip() else existing["name"]
        new_tier = plan_tier.strip().lower() if plan_tier is not None and plan_tier.strip() else existing["plan_tier"]
        new_status = status.strip().lower() if status is not None and status.strip() else existing["status"]
        new_owner = owner_user_id if owner_user_id is not None else existing.get("owner_user_id")
        now = time.time()
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    UPDATE organizations
                    SET name = ?, plan_tier = ?, status = ?, owner_user_id = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (new_name, new_tier, new_status, new_owner, now, org_id),
                )
        _cloud_sync(immediate=True)
        return OrganizationRepository.get_by_id(org_id)


class OrgPolicyRepository:
    @staticmethod
    def get_by_org_id(org_id: str | None) -> dict[str, Any]:
        init_db()
        resolved_org = (org_id or "default").strip() or "default"
        OrganizationRepository.ensure_exists(resolved_org)
        conn = get_connection()
        cur = conn.execute("SELECT * FROM org_policies WHERE org_id = ?", (resolved_org,))
        row = cur.fetchone()
        if row is not None:
            data = dict(row)
            data["enforce_tone"] = bool(data.get("enforce_tone", 0))
            data["allow_user_model_override"] = bool(data.get("allow_user_model_override", 1))
            return data
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO org_policies (
                        org_id, tone_preset, tone_instructions, enforce_tone,
                        default_model_mode, allow_user_model_override, updated_by, updated_at
                    ) VALUES (?, 'professional', '', 0, 'default', 1, 'system', ?)
                    """,
                    (resolved_org, now),
                )
        cur = conn.execute("SELECT * FROM org_policies WHERE org_id = ?", (resolved_org,))
        row = cur.fetchone()
        data = dict(row) if row else {
            "org_id": resolved_org,
            "tone_preset": "professional",
            "tone_instructions": "",
            "enforce_tone": False,
            "default_model_mode": "default",
            "allow_user_model_override": True,
            "updated_by": "system",
            "updated_at": now,
        }
        data["enforce_tone"] = bool(data.get("enforce_tone", 0))
        data["allow_user_model_override"] = bool(data.get("allow_user_model_override", 1))
        return data

    @staticmethod
    def upsert(
        org_id: str,
        *,
        tone_preset: str,
        tone_instructions: str,
        enforce_tone: bool,
        default_model_mode: str,
        allow_user_model_override: bool,
        updated_by: str,
    ) -> dict[str, Any]:
        init_db()
        resolved_org = (org_id or "default").strip() or "default"
        OrganizationRepository.ensure_exists(resolved_org)
        now = time.time()
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO org_policies (
                        org_id, tone_preset, tone_instructions, enforce_tone,
                        default_model_mode, allow_user_model_override, updated_by, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(org_id) DO UPDATE SET
                        tone_preset = excluded.tone_preset,
                        tone_instructions = excluded.tone_instructions,
                        enforce_tone = excluded.enforce_tone,
                        default_model_mode = excluded.default_model_mode,
                        allow_user_model_override = excluded.allow_user_model_override,
                        updated_by = excluded.updated_by,
                        updated_at = excluded.updated_at
                    """,
                    (
                        resolved_org,
                        tone_preset,
                        tone_instructions,
                        1 if enforce_tone else 0,
                        default_model_mode,
                        1 if allow_user_model_override else 0,
                        updated_by,
                        now,
                    ),
                )
        _cloud_sync(immediate=True)
        return OrgPolicyRepository.get_by_org_id(resolved_org)


# --- SubscriptionRepository -----------------------------------------------------------------------
class SubscriptionRepository:
    STARTER_TRIAL_DAYS = 7
    STANDARD_PLAN_DAYS = 30

    @staticmethod
    def get_by_user_id(user_id: str | None) -> dict[str, Any] | None:
        if not user_id:
            return None
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM subscriptions WHERE user_id = ?", (user_id,))
        row = cur.fetchone()
        if not row:
            return None
        sub = dict(row)

        # Check for automatic expiration
        now = time.time()
        if sub["status"] == "active" and now >= sub["expires_at"]:
            SubscriptionRepository.update_status(user_id, "expired")
            sub["status"] = "expired"

        return sub

    @staticmethod
    def create_starter(user_id: str, started_at: float | None = None, duration_days: int = STARTER_TRIAL_DAYS) -> dict[str, Any]:
        """Provisions the default 7-day Starter subscription for newly registered accounts."""
        init_db()
        if UserRepository.get_by_id(user_id) is None:
            UserRepository.create(
                user_id=user_id,
                username=user_id,
                email=f"{user_id}@tectonic.local",
                password_hash="",
            )
        now = time.time()
        start = started_at if started_at is not None else now
        expires = start + duration_days * 86400
        sub_id = f"sub_{user_id}"

        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO subscriptions (id, user_id, plan_id, status, started_at, expires_at, created_at, updated_at)
                    VALUES (?, ?, 'starter', 'active', ?, ?, ?, ?)
                    ON CONFLICT(user_id) DO NOTHING
                    """,
                    (sub_id, user_id, start, expires, now, now),
                )
        sub = SubscriptionRepository.get_by_user_id(user_id)
        if sub is None:
            raise RuntimeError(f"Failed to create subscription record for {user_id}")
        _cloud_sync(immediate=True)
        return sub

    @staticmethod
    def set_plan(
        user_id: str,
        plan_id: str,
        duration_days: int = STANDARD_PLAN_DAYS,
        status: str = "active",
    ) -> dict[str, Any]:
        """Modular plan upgrade handler.

        Enforces plan availability rules:
        - Starter plan cannot be re-selected/renewed on an existing account (one-time 7-day trial;
          users must create a new account for another Starter plan).
        - Other plans (Pro, Business, Enterprise) are only available for accounts with username
          containing the word 'admin' (e.g. 'data admin', 'admin portal', 'admin account').
        """
        init_db()
        user = UserRepository.get_by_id(user_id)
        if user is None:
            user = UserRepository.create(
                user_id=user_id,
                username=user_id,
                email=f"{user_id}@tectonic.local",
                password_hash="",
            )

        target_plan = plan_id.strip().lower()
        uname = (user.get("username") if user else "") or ""
        is_admin_user = "admin" in uname.lower()

        if target_plan == "starter":
            existing = SubscriptionRepository.get_by_user_id(user_id)
            if existing is not None:
                raise ValueError(
                    "The Starter plan is a one-time 7-day trial. To create another starter plan, "
                    "please create another account."
                )
        else:
            if not is_admin_user:
                raise ValueError(
                    "Plans other than Starter are only available for admin accounts whose username contains 'admin' "
                    "(e.g., 'data admin', 'admin portal', 'admin account')."
                )

        now = time.time()
        expires = now + duration_days * 86400
        sub_id = f"sub_{user_id}"

        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO subscriptions (id, user_id, plan_id, status, started_at, expires_at, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET
                        plan_id = excluded.plan_id,
                        status = excluded.status,
                        started_at = excluded.started_at,
                        expires_at = excluded.expires_at,
                        updated_at = excluded.updated_at
                    """,
                    (sub_id, user_id, target_plan, status, now, expires, now, now),
                )
        sub = SubscriptionRepository.get_by_user_id(user_id)
        if sub is None:
            raise RuntimeError(f"Failed to update subscription record for {user_id}")
        _cloud_sync(immediate=True)
        return sub

    @staticmethod
    def activate_paid_plan(
        user_id: str,
        plan_id: str,
        duration_days: int = STANDARD_PLAN_DAYS,
        status: str = "active",
        auto_renew: bool = True,
        billing_cycle: str | None = None,
        currency: str | None = None,
    ) -> dict[str, Any]:
        """Activate a subscription plan after verified (or demo-approved) billing checkout."""
        init_db()
        if UserRepository.get_by_id(user_id) is None:
            UserRepository.create(
                user_id=user_id,
                username=user_id,
                email=f"{user_id}@tectonic.local",
                password_hash="",
            )

        target_plan = plan_id.strip().lower()
        effective_days = SubscriptionRepository.STARTER_TRIAL_DAYS if target_plan == "starter" else max(1, int(duration_days))
        eff_cycle = billing_cycle or ("trial_7d" if target_plan == "starter" else ("annual" if effective_days >= 360 else "monthly"))
        eff_currency = (currency or ("INR" if target_plan == "starter" else "USD")).upper()
        now = time.time()
        expires = now + effective_days * 86400
        sub_id = f"sub_{user_id}"

        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO subscriptions (
                        id, user_id, plan_id, status, started_at, expires_at,
                        auto_renew, billing_cycle, currency, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET
                        plan_id = excluded.plan_id,
                        status = excluded.status,
                        started_at = excluded.started_at,
                        expires_at = excluded.expires_at,
                        auto_renew = excluded.auto_renew,
                        billing_cycle = excluded.billing_cycle,
                        currency = excluded.currency,
                        updated_at = excluded.updated_at
                    """,
                    (
                        sub_id,
                        user_id,
                        target_plan,
                        status,
                        now,
                        expires,
                        1 if auto_renew else 0,
                        eff_cycle,
                        eff_currency,
                        now,
                        now,
                    ),
                )
        sub = SubscriptionRepository.get_by_user_id(user_id)
        if sub is None:
            raise RuntimeError(f"Failed to activate subscription record for {user_id}")
        _cloud_sync(immediate=True)
        return sub

    @staticmethod
    def set_auto_renew(user_id: str, auto_renew: bool) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    "UPDATE subscriptions SET auto_renew = ?, updated_at = ? WHERE user_id = ?",
                    (1 if auto_renew else 0, now, user_id),
                )
        _cloud_sync(immediate=True)
        return SubscriptionRepository.get_by_user_id(user_id)

    @staticmethod
    def update_status(user_id: str, status: str) -> None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    "UPDATE subscriptions SET status = ?, updated_at = ? WHERE user_id = ?",
                    (status, now, user_id),
                )
        _cloud_sync(immediate=True)


# --- BillingRepository ----------------------------------------------------------------------------
class BillingRepository:
    """Stores masked payment method metadata (never PAN/CVV), billing transactions, and webhook dedupe."""

    @staticmethod
    def _decode_pm_row(row: sqlite3.Row | dict[str, Any] | None) -> dict[str, Any] | None:
        if not row:
            return None
        d = dict(row)
        d["details"] = _loads_json(d.get("details_json"), {})
        return d

    @staticmethod
    def _decode_tx_row(row: sqlite3.Row | dict[str, Any] | None) -> dict[str, Any] | None:
        if not row:
            return None
        d = dict(row)
        d["method_details"] = _loads_json(d.get("method_details_json"), {})
        return d

    @staticmethod
    def save_payment_method(
        *,
        method_id: str,
        user_id: str,
        provider: str,
        mode: str,
        brand: str,
        last4: str,
        exp_month: int,
        exp_year: int,
        cardholder_name: str = "",
        psp_payment_method_id: str | None = None,
        method_type: str = "card",
        display_label: str = "",
        details: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        init_db()
        if UserRepository.get_by_id(user_id) is None:
            UserRepository.create(
                user_id=user_id,
                username=user_id,
                email=f"{user_id}@tectonic.local",
                password_hash="",
            )
        now = time.time()
        label = display_label or (f"{brand} •••• {last4}" if last4 and last4 != "0000" else brand)
        details_str = json.dumps(details or {})
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    "UPDATE billing_payment_methods SET is_default = 0 WHERE user_id = ?",
                    (user_id,),
                )
                conn.execute(
                    """
                    INSERT INTO billing_payment_methods (
                        id, user_id, provider, mode, brand, last4, exp_month, exp_year,
                        cardholder_name, psp_payment_method_id, method_type, display_label, details_json,
                        is_default, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
                    """,
                    (
                        method_id,
                        user_id,
                        provider,
                        mode,
                        brand,
                        last4,
                        exp_month,
                        exp_year,
                        cardholder_name,
                        psp_payment_method_id,
                        method_type,
                        label,
                        details_str,
                        now,
                    ),
                )
        row = conn.execute("SELECT * FROM billing_payment_methods WHERE id = ?", (method_id,)).fetchone()
        _cloud_sync(immediate=True)
        return BillingRepository._decode_pm_row(row) or {}

    @staticmethod
    def list_payment_methods(user_id: str) -> list[dict[str, Any]]:
        if not user_id:
            return []
        init_db()
        conn = get_connection()
        cur = conn.execute(
            "SELECT * FROM billing_payment_methods WHERE user_id = ? ORDER BY is_default DESC, created_at DESC LIMIT 10",
            (user_id,),
        )
        return [BillingRepository._decode_pm_row(r) or {} for r in cur.fetchall()]

    @staticmethod
    def create_transaction(
        *,
        tx_id: str,
        user_id: str,
        plan_id: str,
        billing_cycle: str,
        amount_cents: int,
        currency: str,
        mode: str,
        provider: str,
        status: str,
        invoice_number: str,
        payment_method_id: str | None = None,
        card_brand: str | None = None,
        card_last4: str | None = None,
        psp_session_id: str | None = None,
        failure_code: str | None = None,
        failure_message: str | None = None,
        payment_method_type: str = "card",
        psp_order_id: str | None = None,
        psp_payment_id: str | None = None,
        psp_subscription_id: str | None = None,
        method_details: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        init_db()
        if UserRepository.get_by_id(user_id) is None:
            UserRepository.create(
                user_id=user_id,
                username=user_id,
                email=f"{user_id}@tectonic.local",
                password_hash="",
            )
        now = time.time()
        details_str = json.dumps(method_details or {})
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO billing_transactions (
                        id, user_id, plan_id, billing_cycle, amount_cents, currency, mode, provider,
                        status, failure_code, failure_message, payment_method_id, card_brand, card_last4,
                        psp_session_id, invoice_number, payment_method_type, psp_order_id, psp_payment_id,
                        psp_subscription_id, method_details_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        tx_id,
                        user_id,
                        plan_id,
                        billing_cycle,
                        amount_cents,
                        currency,
                        mode,
                        provider,
                        status,
                        failure_code,
                        failure_message,
                        payment_method_id,
                        card_brand,
                        card_last4,
                        psp_session_id,
                        invoice_number,
                        payment_method_type,
                        psp_order_id,
                        psp_payment_id,
                        psp_subscription_id,
                        details_str,
                        now,
                        now,
                    ),
                )
        row = conn.execute("SELECT * FROM billing_transactions WHERE id = ?", (tx_id,)).fetchone()
        _cloud_sync(immediate=True)
        return BillingRepository._decode_tx_row(row) or {}

    @staticmethod
    def get_transaction(tx_id: str, user_id: str | None = None) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        if user_id:
            row = conn.execute(
                "SELECT * FROM billing_transactions WHERE id = ? AND user_id = ?",
                (tx_id, user_id),
            ).fetchone()
        else:
            row = conn.execute("SELECT * FROM billing_transactions WHERE id = ?", (tx_id,)).fetchone()
        return BillingRepository._decode_tx_row(row)

    @staticmethod
    def get_transaction_by_psp_ref(
        *,
        order_id: str | None = None,
        subscription_id: str | None = None,
        payment_id: str | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        for col, val in (
            ("psp_order_id", order_id),
            ("psp_subscription_id", subscription_id),
            ("psp_payment_id", payment_id),
            ("psp_session_id", session_id or order_id or subscription_id),
        ):
            if val:
                row = conn.execute(
                    f"SELECT * FROM billing_transactions WHERE {col} = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
                    (val,),
                ).fetchone()
                if row:
                    return BillingRepository._decode_tx_row(row)
        return None

    @staticmethod
    def update_transaction(
        tx_id: str,
        *,
        status: str,
        failure_code: str | None = None,
        failure_message: str | None = None,
        payment_method_id: str | None = None,
        payment_method_type: str | None = None,
        card_brand: str | None = None,
        card_last4: str | None = None,
        psp_order_id: str | None = None,
        psp_payment_id: str | None = None,
        psp_subscription_id: str | None = None,
        method_details: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        init_db()
        now = time.time()
        details_str = json.dumps(method_details) if method_details is not None else None
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    UPDATE billing_transactions
                    SET status = ?,
                        failure_code = ?,
                        failure_message = ?,
                        payment_method_id = COALESCE(?, payment_method_id),
                        payment_method_type = COALESCE(?, payment_method_type),
                        card_brand = COALESCE(?, card_brand),
                        card_last4 = COALESCE(?, card_last4),
                        psp_order_id = COALESCE(?, psp_order_id),
                        psp_payment_id = COALESCE(?, psp_payment_id),
                        psp_subscription_id = COALESCE(?, psp_subscription_id),
                        method_details_json = COALESCE(?, method_details_json),
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        status,
                        failure_code,
                        failure_message,
                        payment_method_id,
                        payment_method_type,
                        card_brand,
                        card_last4,
                        psp_order_id,
                        psp_payment_id,
                        psp_subscription_id,
                        details_str,
                        now,
                        tx_id,
                    ),
                )
        row = conn.execute("SELECT * FROM billing_transactions WHERE id = ?", (tx_id,)).fetchone()
        _cloud_sync(immediate=True)
        return BillingRepository._decode_tx_row(row)

    @staticmethod
    def complete_transaction_once(
        tx_id: str,
        *,
        payment_method_id: str | None = None,
        payment_method_type: str | None = None,
        card_brand: str | None = None,
        card_last4: str | None = None,
        psp_order_id: str | None = None,
        psp_payment_id: str | None = None,
        psp_subscription_id: str | None = None,
        method_details: dict[str, Any] | None = None,
    ) -> tuple[dict[str, Any] | None, bool]:
        """Atomically transition a non-succeeded transaction to 'succeeded' once.

        Returns (transaction_dict, newly_completed). If already 'succeeded', returns (tx, False)
        so concurrent /verify and /webhook calls never double-activate or double-extend expiry.
        """
        init_db()
        now = time.time()
        details_str = json.dumps(method_details) if method_details is not None else None
        conn = get_connection()
        with _db_lock:
            row = conn.execute("SELECT * FROM billing_transactions WHERE id = ?", (tx_id,)).fetchone()
            if not row:
                return None, False
            current_status = str(row["status"] or "")
            if current_status == "succeeded":
                return BillingRepository._decode_tx_row(row), False
            with conn:
                conn.execute(
                    """
                    UPDATE billing_transactions
                    SET status = 'succeeded',
                        failure_code = NULL,
                        failure_message = NULL,
                        payment_method_id = COALESCE(?, payment_method_id),
                        payment_method_type = COALESCE(?, payment_method_type),
                        card_brand = COALESCE(?, card_brand),
                        card_last4 = COALESCE(?, card_last4),
                        psp_order_id = COALESCE(?, psp_order_id),
                        psp_payment_id = COALESCE(?, psp_payment_id),
                        psp_subscription_id = COALESCE(?, psp_subscription_id),
                        method_details_json = COALESCE(?, method_details_json),
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        payment_method_id,
                        payment_method_type,
                        card_brand,
                        card_last4,
                        psp_order_id,
                        psp_payment_id,
                        psp_subscription_id,
                        details_str,
                        now,
                        tx_id,
                    ),
                )
            updated = conn.execute("SELECT * FROM billing_transactions WHERE id = ?", (tx_id,)).fetchone()
        _cloud_sync(immediate=True)
        return BillingRepository._decode_tx_row(updated), True

    @staticmethod
    def list_transactions(user_id: str, limit: int = 25) -> list[dict[str, Any]]:
        if not user_id:
            return []
        init_db()
        conn = get_connection()
        cur = conn.execute(
            "SELECT * FROM billing_transactions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (user_id, max(1, min(limit, 100))),
        )
        return [BillingRepository._decode_tx_row(r) or {} for r in cur.fetchall()]

    @staticmethod
    def has_verified_payment(user_id: str) -> bool:
        """True once the user has completed at least one verified/demo onboarding or upgrade payment."""
        if not user_id:
            return False
        init_db()
        conn = get_connection()
        row = conn.execute(
            "SELECT 1 FROM billing_transactions WHERE user_id = ? AND status = 'succeeded' LIMIT 1",
            (user_id,),
        ).fetchone()
        return row is not None

    @staticmethod
    def latest_succeeded_paid_tx(user_id: str) -> dict[str, Any] | None:
        if not user_id:
            return None
        init_db()
        conn = get_connection()
        row = conn.execute(
            """
            SELECT * FROM billing_transactions
            WHERE user_id = ? AND status = 'succeeded' AND plan_id IN ('pro', 'business')
            ORDER BY created_at DESC, rowid DESC LIMIT 1
            """,
            (user_id,),
        ).fetchone()
        return BillingRepository._decode_tx_row(row)

    @staticmethod
    def create_enterprise_inquiry(
        *,
        inquiry_id: str,
        user_id: str | None,
        full_name: str,
        work_email: str,
        company_name: str,
        phone: str = "",
        team_size: str = "",
        notes: str = "",
    ) -> dict[str, Any]:
        init_db()
        now = time.time()
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO enterprise_inquiries (
                        id, user_id, full_name, work_email, company_name,
                        phone, team_size, notes, status, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)
                    """,
                    (inquiry_id, user_id, full_name, work_email, company_name, phone, team_size, notes, now),
                )
        row = conn.execute("SELECT * FROM enterprise_inquiries WHERE id = ?", (inquiry_id,)).fetchone()
        _cloud_sync(immediate=True)
        return dict(row) if row else {}

    @staticmethod
    def list_enterprise_inquiries(user_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        if user_id:
            cur = conn.execute(
                "SELECT * FROM enterprise_inquiries WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
                (user_id, max(1, min(limit, 100))),
            )
        else:
            cur = conn.execute(
                "SELECT * FROM enterprise_inquiries ORDER BY created_at DESC LIMIT ?",
                (max(1, min(limit, 100)),),
            )
        return [dict(r) for r in cur.fetchall()]

    @staticmethod
    def record_webhook_event_if_new(event_id: str, provider: str) -> bool:
        """Idempotency guard: returns True once for a new event_id, False for replays."""
        init_db()
        now = time.time()
        conn = get_connection()
        with _db_lock:
            with conn:
                cur = conn.execute(
                    """
                    INSERT INTO processed_webhook_events (event_id, provider, received_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(event_id) DO NOTHING
                    """,
                    (event_id, provider, now),
                )
                return cur.rowcount > 0


def _loads_json(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except Exception:
        return fallback


# --- ConversationRepository -----------------------------------------------------------------------
class ConversationRepository:
    """Stores per-user chat conversations together with their 3D telemetry snapshots."""

    @staticmethod
    def _summary_from_row(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
        messages = _loads_json(row["messages_json"], [])
        telemetry = _loads_json(row["telemetry_json"], {})
        if not isinstance(messages, list):
            messages = []
        if not isinstance(telemetry, dict):
            telemetry = {}

        user_msgs = [m for m in messages if isinstance(m, dict) and m.get("sender") == "user"]
        last_msg = messages[-1] if messages and isinstance(messages[-1], dict) else None
        preview = ""
        if last_msg and isinstance(last_msg.get("content"), str):
            preview = " ".join(last_msg["content"].split())[:120]

        agent_order = telemetry.get("agentOrder")
        module_order = telemetry.get("moduleOrder")
        return {
            "id": row["id"],
            "title": row["title"] or "New Conversation",
            "builderSessionId": row["builder_session_id"],
            "chatTarget": row["chat_target"],
            "messageCount": len(messages),
            "userMessageCount": len(user_msgs),
            "agentCount": len(agent_order) if isinstance(agent_order, list) else 0,
            "moduleCount": len(module_order) if isinstance(module_order, list) else 0,
            "preview": preview,
            "createdAt": float(row["created_at"]),
            "updatedAt": float(row["updated_at"]),
        }

    @staticmethod
    def _record_from_row(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
        summary = ConversationRepository._summary_from_row(row)
        return {
            **summary,
            "messages": _loads_json(row["messages_json"], []),
            "spec": _loads_json(row["spec_json"], {}),
            "journey": _loads_json(row["journey_json"], None),
            "decisionGroup": _loads_json(row["decision_group_json"], None),
            "telemetry": _loads_json(row["telemetry_json"], {}),
        }

    @staticmethod
    def list_by_user(user_id: str) -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        cur = conn.execute(
            """
            SELECT id, title, builder_session_id, chat_target, messages_json, telemetry_json, created_at, updated_at
            FROM conversations
            WHERE user_id = ?
            ORDER BY updated_at DESC
            """,
            (user_id,),
        )
        return [ConversationRepository._summary_from_row(r) for r in cur.fetchall()]

    @staticmethod
    def get(user_id: str, conv_id: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        cur = conn.execute(
            "SELECT * FROM conversations WHERE id = ? AND user_id = ?",
            (conv_id, user_id),
        )
        row = cur.fetchone()
        return ConversationRepository._record_from_row(row) if row else None

    @staticmethod
    def upsert(user_id: str, conv_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        init_db()
        conn = get_connection()
        now = time.time()
        title = str(payload.get("title") or "New Conversation").strip()[:160] or "New Conversation"
        builder_session_id = payload.get("builderSessionId") or payload.get("builder_session_id")
        chat_target = payload.get("chatTarget") if "chatTarget" in payload else payload.get("chat_target")
        messages_json = json.dumps(payload.get("messages") or [], default=str)
        spec_json = json.dumps(payload.get("spec") or {}, default=str)
        journey_val = payload.get("journey")
        journey_json = json.dumps(journey_val, default=str) if journey_val is not None else None
        decision_val = payload.get("decisionGroup") if "decisionGroup" in payload else payload.get("decision_group")
        decision_group_json = json.dumps(decision_val, default=str) if decision_val is not None else None
        telemetry_json = json.dumps(payload.get("telemetry") or {}, default=str)
        created_at = float(payload.get("createdAt") or payload.get("created_at") or now)
        updated_at = float(payload.get("updatedAt") or payload.get("updated_at") or now)

        with _db_lock:
            existing = conn.execute("SELECT user_id FROM conversations WHERE id = ?", (conv_id,)).fetchone()
            if existing is not None and existing["user_id"] != user_id:
                raise PermissionError("Conversation belongs to another user")
            with conn:
                conn.execute(
                    """
                    INSERT INTO conversations (
                        id, user_id, title, builder_session_id, chat_target,
                        messages_json, spec_json, journey_json, decision_group_json,
                        telemetry_json, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        title = excluded.title,
                        builder_session_id = excluded.builder_session_id,
                        chat_target = excluded.chat_target,
                        messages_json = excluded.messages_json,
                        spec_json = excluded.spec_json,
                        journey_json = excluded.journey_json,
                        decision_group_json = excluded.decision_group_json,
                        telemetry_json = excluded.telemetry_json,
                        updated_at = excluded.updated_at
                    """,
                    (
                        conv_id, user_id, title, builder_session_id, chat_target,
                        messages_json, spec_json, journey_json, decision_group_json,
                        telemetry_json, created_at, updated_at,
                    ),
                )
        row = conn.execute(
            "SELECT id, title, builder_session_id, chat_target, messages_json, telemetry_json, created_at, updated_at FROM conversations WHERE id = ? AND user_id = ?",
            (conv_id, user_id),
        ).fetchone()
        if row is None:
            raise RuntimeError(f"Failed to save conversation {conv_id}")
        _cloud_sync(immediate=False)
        return ConversationRepository._summary_from_row(row)

    @staticmethod
    def rename(user_id: str, conv_id: str, title: str) -> dict[str, Any] | None:
        init_db()
        clean = (title or "").strip()[:160]
        if not clean:
            raise ValueError("Title cannot be empty")
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                cur = conn.execute(
                    "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                    (clean, now, conv_id, user_id),
                )
            if cur.rowcount == 0:
                return None
        row = conn.execute(
            "SELECT id, title, builder_session_id, chat_target, messages_json, telemetry_json, created_at, updated_at FROM conversations WHERE id = ? AND user_id = ?",
            (conv_id, user_id),
        ).fetchone()
        _cloud_sync(immediate=False)
        return ConversationRepository._summary_from_row(row) if row else None

    @staticmethod
    def delete(user_id: str, conv_id: str) -> bool:
        init_db()
        conn = get_connection()
        with _db_lock:
            with conn:
                cur = conn.execute(
                    "DELETE FROM conversations WHERE id = ? AND user_id = ?",
                    (conv_id, user_id),
                )
        if cur.rowcount > 0:
            _cloud_sync(immediate=False)
            return True
        return False


# --- ApiKeyRepository & ApiUsageRepository --------------------------------------------------------
class ApiKeyRepository:
    """CRUD and lookup for API keys (hash-only storage, instant GCS sync on mutations)."""

    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        try:
            d["scopes"] = json.loads(d.pop("scopes_json", '["*"]') or '["*"]')
        except Exception:
            d["scopes"] = ["*"]
        try:
            d["allowed_agents"] = json.loads(d.pop("allowed_agents_json", '["*"]') or '["*"]')
        except Exception:
            d["allowed_agents"] = ["*"]
        return d

    @staticmethod
    def create(
        *,
        key_id: str,
        user_id: str,
        name: str,
        key_prefix: str,
        key_hash: str,
        scopes: list[str] | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: int | None = None,
        expires_at: float | None = None,
        org_id: str | None = None,
        created_by_user_id: str | None = None,
        created_by_username: str | None = None,
    ) -> dict[str, Any]:
        init_db()
        conn = get_connection()
        now = time.time()
        scopes_json = json.dumps(list(scopes or ["*"]))
        allowed_json = json.dumps(list(allowed_agents or ["*"]))
        owner = UserRepository.get_by_id(user_id) if user_id and user_id != "local" else None
        resolved_org = (org_id or (owner or {}).get("org_id") or "default").strip() or "default"
        resolved_creator_id = created_by_user_id or user_id
        resolved_creator_name = created_by_username or (owner or {}).get("username") or user_id
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO api_keys (
                        id, user_id, name, key_prefix, key_hash,
                        scopes_json, allowed_agents_json, rate_limit_rpm,
                        status, expires_at, created_at, updated_at,
                        org_id, created_by_user_id, created_by_username
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        key_id, user_id, name, key_prefix, key_hash,
                        scopes_json, allowed_json, rate_limit_rpm,
                        expires_at, now, now,
                        resolved_org, resolved_creator_id, resolved_creator_name,
                    ),
                )
        row = conn.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone()
        if row is None:
            raise RuntimeError(f"Failed to create API key {key_id}")
        _cloud_sync(immediate=True)
        return ApiKeyRepository.get_by_id(key_id) or ApiKeyRepository._row_to_dict(row)

    @staticmethod
    def get_by_hash(key_hash: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        cur = conn.execute("SELECT * FROM api_keys WHERE key_hash = ?", (key_hash,))
        row = cur.fetchone()
        return ApiKeyRepository._row_to_dict(row) if row else None

    @staticmethod
    def _joined_select() -> str:
        return """
            SELECT
                k.*,
                COALESCE(u.username, k.created_by_username, k.user_id) AS owner_username,
                COALESCE(u.email, '') AS owner_email,
                COALESCE(u.role, 'user') AS owner_role,
                COALESCE(u.org_id, k.org_id, 'default') AS resolved_org_id,
                COALESCE(o.name, COALESCE(u.org_id, k.org_id, 'default')) AS org_name
            FROM api_keys k
            LEFT JOIN users u ON k.user_id = u.id
            LEFT JOIN organizations o ON COALESCE(u.org_id, k.org_id, 'default') = o.id
        """

    @staticmethod
    def get_by_id(key_id: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        cur = conn.execute(ApiKeyRepository._joined_select() + " WHERE k.id = ?", (key_id,))
        row = cur.fetchone()
        if row is None:
            return None
        d = ApiKeyRepository._row_to_dict(row)
        d["org_id"] = d.pop("resolved_org_id", d.get("org_id") or "default")
        return d

    @staticmethod
    def get(user_id: str, key_id: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        cur = conn.execute(ApiKeyRepository._joined_select() + " WHERE k.id = ? AND k.user_id = ?", (key_id, user_id))
        row = cur.fetchone()
        if row is None:
            return None
        d = ApiKeyRepository._row_to_dict(row)
        d["org_id"] = d.pop("resolved_org_id", d.get("org_id") or "default")
        return d

    @staticmethod
    def list_by_user(user_id: str) -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        cur = conn.execute(
            ApiKeyRepository._joined_select() + " WHERE k.user_id = ? ORDER BY k.created_at DESC",
            (user_id,),
        )
        out = []
        for r in cur.fetchall():
            d = ApiKeyRepository._row_to_dict(r)
            d["org_id"] = d.pop("resolved_org_id", d.get("org_id") or "default")
            out.append(d)
        return out

    @staticmethod
    def list_by_org(org_id: str) -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        resolved_org = (org_id or "default").strip() or "default"
        cur = conn.execute(
            ApiKeyRepository._joined_select()
            + " WHERE COALESCE(u.org_id, k.org_id, 'default') = ? ORDER BY k.created_at DESC",
            (resolved_org,),
        )
        out = []
        for r in cur.fetchall():
            d = ApiKeyRepository._row_to_dict(r)
            d["org_id"] = d.pop("resolved_org_id", d.get("org_id") or "default")
            out.append(d)
        return out

    @staticmethod
    def list_all_with_owners() -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        cur = conn.execute(ApiKeyRepository._joined_select() + " ORDER BY k.created_at DESC")
        out = []
        for r in cur.fetchall():
            d = ApiKeyRepository._row_to_dict(r)
            d["org_id"] = d.pop("resolved_org_id", d.get("org_id") or "default")
            out.append(d)
        return out

    @staticmethod
    def update(
        user_id: str,
        key_id: str,
        *,
        name: str | None = None,
        scopes: list[str] | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: int | None = None,
        clear_rate_limit: bool = False,
        expires_at: float | None = None,
        clear_expires_at: bool = False,
    ) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            existing = conn.execute("SELECT * FROM api_keys WHERE id = ? AND user_id = ?", (key_id, user_id)).fetchone()
            if existing is None:
                return None
            new_name = name if name is not None else existing["name"]
            new_scopes = json.dumps(list(scopes)) if scopes is not None else existing["scopes_json"]
            new_allowed = json.dumps(list(allowed_agents)) if allowed_agents is not None else existing["allowed_agents_json"]
            new_rpm = None if clear_rate_limit else (rate_limit_rpm if rate_limit_rpm is not None else existing["rate_limit_rpm"])
            new_exp = None if clear_expires_at else (expires_at if expires_at is not None else existing["expires_at"])
            with conn:
                conn.execute(
                    """
                    UPDATE api_keys
                    SET name = ?, scopes_json = ?, allowed_agents_json = ?,
                        rate_limit_rpm = ?, expires_at = ?, updated_at = ?
                    WHERE id = ? AND user_id = ?
                    """,
                    (new_name, new_scopes, new_allowed, new_rpm, new_exp, now, key_id, user_id),
                )
        row = conn.execute("SELECT * FROM api_keys WHERE id = ? AND user_id = ?", (key_id, user_id)).fetchone()
        _cloud_sync(immediate=True)
        return ApiKeyRepository._row_to_dict(row) if row else None

    @staticmethod
    def revoke(
        user_id: str | None,
        key_id: str,
        *,
        grace_until: float | None = None,
        revoked_by: str | None = None,
    ) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        now = time.time()
        where_owner = "AND user_id = ?" if user_id is not None else ""
        owner_args = (user_id,) if user_id is not None else ()
        with _db_lock:
            with conn:
                if grace_until is not None and grace_until > now:
                    cur = conn.execute(
                        f"""
                        UPDATE api_keys
                        SET expires_at = CASE
                                WHEN expires_at IS NULL OR expires_at > ? THEN ?
                                ELSE expires_at
                            END,
                            updated_at = ?
                        WHERE id = ? {where_owner} AND status = 'active'
                        """,
                        (grace_until, grace_until, now, key_id, *owner_args),
                    )
                else:
                    cur = conn.execute(
                        f"""
                        UPDATE api_keys
                        SET status = 'revoked',
                            revoked_at = COALESCE(revoked_at, ?),
                            revoked_by = COALESCE(revoked_by, ?),
                            updated_at = ?
                        WHERE id = ? {where_owner}
                        """,
                        (now, revoked_by, now, key_id, *owner_args),
                    )
            if cur.rowcount == 0:
                return None
        _cloud_sync(immediate=True)
        return ApiKeyRepository.get_by_id(key_id)

    @staticmethod
    def touch_usage(key_id: str, *, ip: str | None = None, tokens: int = 0) -> None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    UPDATE api_keys
                    SET last_used_at = ?,
                        last_used_ip = COALESCE(?, last_used_ip),
                        total_requests = total_requests + 1,
                        total_tokens = total_tokens + ?
                    WHERE id = ?
                    """,
                    (now, ip, max(0, int(tokens)), key_id),
                )


class ApiUsageRepository:
    """Recent API request audit log and aggregate counters per user/key."""

    _MAX_LOGS_PER_USER = 500

    @staticmethod
    def record(
        *,
        key_id: str,
        user_id: str,
        method: str,
        path: str,
        agent_id: str | None = None,
        status_code: int = 200,
        latency_ms: float = 0.0,
        tokens_used: int = 0,
        ip: str | None = None,
    ) -> None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO api_usage_logs (
                        key_id, user_id, method, path, agent_id,
                        status_code, latency_ms, tokens_used, ip, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        key_id, user_id, method[:16], path[:240],
                        (agent_id or "")[:120] or None, int(status_code),
                        round(float(latency_ms), 2), max(0, int(tokens_used)),
                        (ip or "")[:64] or None, now,
                    ),
                )
                # Keep table bounded per account to keep SQLite small.
                conn.execute(
                    """
                    DELETE FROM api_usage_logs
                    WHERE user_id = ? AND id NOT IN (
                        SELECT id FROM api_usage_logs
                        WHERE user_id = ?
                        ORDER BY created_at DESC, id DESC
                        LIMIT ?
                    )
                    """,
                    (user_id, user_id, ApiUsageRepository._MAX_LOGS_PER_USER),
                )
        ApiKeyRepository.touch_usage(key_id, ip=ip, tokens=tokens_used)
        _cloud_sync(immediate=False)

    @staticmethod
    def summary_for_user(user_id: str, *, key_id: str | None = None, limit: int = 50) -> dict[str, Any]:
        init_db()
        conn = get_connection()
        params: list[Any] = [user_id]
        where = "WHERE user_id = ?"
        if key_id:
            where += " AND key_id = ?"
            params.append(key_id)

        agg = conn.execute(
            f"""
            SELECT
                COUNT(*) AS logged_requests,
                SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS error_requests,
                AVG(latency_ms) AS avg_latency_ms,
                COALESCE(SUM(tokens_used), 0) AS total_tokens
            FROM api_usage_logs
            {where}
            """,
            params,
        ).fetchone()

        key_totals = conn.execute(
            f"""
            SELECT
                COALESCE(SUM(total_requests), 0) AS total_requests,
                COALESCE(SUM(total_tokens), 0) AS key_total_tokens
            FROM api_keys
            {"WHERE user_id = ? AND id = ?" if key_id else "WHERE user_id = ?"}
            """,
            [user_id, key_id] if key_id else [user_id],
        ).fetchone()

        endpoints = conn.execute(
            f"""
            SELECT path, COUNT(*) AS count, AVG(latency_ms) AS avg_latency_ms
            FROM api_usage_logs
            {where}
            GROUP BY path
            ORDER BY count DESC
            LIMIT 10
            """,
            params,
        ).fetchall()

        recent = conn.execute(
            f"""
            SELECT id, key_id, method, path, agent_id, status_code, latency_ms, tokens_used, ip, created_at
            FROM api_usage_logs
            {where}
            ORDER BY created_at DESC, id DESC
            LIMIT ?
            """,
            [*params, max(1, min(200, int(limit)))],
        ).fetchall()

        return {
            "total_requests": int(key_totals["total_requests"] or 0) if key_totals else 0,
            "logged_requests": int(agg["logged_requests"] or 0) if agg else 0,
            "error_requests": int(agg["error_requests"] or 0) if agg else 0,
            "avg_latency_ms": round(float(agg["avg_latency_ms"] or 0.0), 1) if agg else 0.0,
            "total_tokens": int(key_totals["key_total_tokens"] or 0) if key_totals else 0,
            "top_endpoints": [
                {"path": r["path"], "count": int(r["count"]), "avg_latency_ms": round(float(r["avg_latency_ms"] or 0.0), 1)}
                for r in endpoints
            ],
            "recent": [dict(r) for r in recent],
        }

    @staticmethod
    def summary_for_org(org_id: str | None = None, *, limit: int = 50) -> dict[str, Any]:
        init_db()
        conn = get_connection()
        resolved_org = org_id.strip() if org_id and org_id.strip() else None
        org_filter = "WHERE COALESCE(u.org_id, k.org_id, 'default') = ?" if resolved_org else ""
        params: list[Any] = [resolved_org] if resolved_org else []

        agg = conn.execute(
            f"""
            SELECT
                COUNT(l.id) AS logged_requests,
                SUM(CASE WHEN l.status_code >= 400 THEN 1 ELSE 0 END) AS error_requests,
                AVG(l.latency_ms) AS avg_latency_ms,
                COALESCE(SUM(l.tokens_used), 0) AS total_tokens
            FROM api_usage_logs l
            LEFT JOIN api_keys k ON l.key_id = k.id
            LEFT JOIN users u ON l.user_id = u.id
            {org_filter}
            """,
            params,
        ).fetchone()

        key_totals = conn.execute(
            f"""
            SELECT
                COALESCE(SUM(k.total_requests), 0) AS total_requests,
                COALESCE(SUM(k.total_tokens), 0) AS key_total_tokens
            FROM api_keys k
            LEFT JOIN users u ON k.user_id = u.id
            {org_filter}
            """,
            params,
        ).fetchone()

        endpoints = conn.execute(
            f"""
            SELECT l.path, COUNT(*) AS count, AVG(l.latency_ms) AS avg_latency_ms
            FROM api_usage_logs l
            LEFT JOIN api_keys k ON l.key_id = k.id
            LEFT JOIN users u ON l.user_id = u.id
            {org_filter}
            GROUP BY l.path
            ORDER BY count DESC
            LIMIT 10
            """,
            params,
        ).fetchall()

        recent = conn.execute(
            f"""
            SELECT
                l.id, l.key_id, l.method, l.path, l.agent_id,
                l.status_code, l.latency_ms, l.tokens_used, l.ip, l.created_at,
                COALESCE(u.username, k.created_by_username, l.user_id) AS owner_username,
                COALESCE(k.name, '') AS key_name,
                COALESCE(k.key_prefix, '') AS key_prefix,
                COALESCE(u.org_id, k.org_id, 'default') AS org_id
            FROM api_usage_logs l
            LEFT JOIN api_keys k ON l.key_id = k.id
            LEFT JOIN users u ON l.user_id = u.id
            {org_filter}
            ORDER BY l.created_at DESC, l.id DESC
            LIMIT ?
            """,
            [*params, max(1, min(200, int(limit)))],
        ).fetchall()

        return {
            "org_id": resolved_org or "all",
            "total_requests": int(key_totals["total_requests"] or 0) if key_totals else 0,
            "logged_requests": int(agg["logged_requests"] or 0) if agg else 0,
            "error_requests": int(agg["error_requests"] or 0) if agg else 0,
            "avg_latency_ms": round(float(agg["avg_latency_ms"] or 0.0), 1) if agg else 0.0,
            "total_tokens": int(key_totals["key_total_tokens"] or 0) if key_totals else 0,
            "top_endpoints": [
                {"path": r["path"], "count": int(r["count"]), "avg_latency_ms": round(float(r["avg_latency_ms"] or 0.0), 1)}
                for r in endpoints
            ],
            "recent": [dict(r) for r in recent],
        }


# --- EmailVerificationRepository ------------------------------------------------------------------
class EmailVerificationRepository:
    @staticmethod
    def upsert(
        *,
        verif_id: str,
        email: str,
        username: str,
        password_hash: str,
        salt: str,
        otp_hash: str,
        expires_at: float,
        resend_after: float,
        org_name: str = "",
    ) -> dict[str, Any]:
        init_db()
        now = time.time()
        clean_email = email.strip().lower()
        clean_org_name = " ".join((org_name or "").strip().split())
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO email_verifications (
                        id, email, username, password_hash, salt, org_name, otp_hash,
                        expires_at, resend_after, attempts, verified, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
                    ON CONFLICT(email) DO UPDATE SET
                        id = excluded.id,
                        username = excluded.username,
                        password_hash = excluded.password_hash,
                        salt = excluded.salt,
                        org_name = excluded.org_name,
                        otp_hash = excluded.otp_hash,
                        expires_at = excluded.expires_at,
                        resend_after = excluded.resend_after,
                        attempts = 0,
                        verified = 0,
                        updated_at = excluded.updated_at
                    """,
                    (
                        verif_id,
                        clean_email,
                        username.strip(),
                        password_hash,
                        salt,
                        clean_org_name,
                        otp_hash,
                        expires_at,
                        resend_after,
                        now,
                        now,
                    ),
                )
        row = conn.execute("SELECT * FROM email_verifications WHERE LOWER(email) = LOWER(?)", (clean_email,)).fetchone()
        return dict(row) if row else {}

    @staticmethod
    def get_by_email(email: str) -> dict[str, Any] | None:
        if not email:
            return None
        init_db()
        conn = get_connection()
        row = conn.execute(
            "SELECT * FROM email_verifications WHERE LOWER(email) = LOWER(?)",
            (email.strip(),),
        ).fetchone()
        return dict(row) if row else None

    @staticmethod
    def increment_attempts(email: str) -> dict[str, Any] | None:
        init_db()
        now = time.time()
        clean_email = email.strip()
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute(
                    "UPDATE email_verifications SET attempts = attempts + 1, updated_at = ? WHERE LOWER(email) = LOWER(?)",
                    (now, clean_email),
                )
        return EmailVerificationRepository.get_by_email(clean_email)

    @staticmethod
    def delete_by_email(email: str) -> None:
        if not email:
            return
        init_db()
        conn = get_connection()
        with _db_lock:
            with conn:
                conn.execute("DELETE FROM email_verifications WHERE LOWER(email) = LOWER(?)", (email.strip(),))


# --- McpServerRepository --------------------------------------------------------------------------
class McpServerRepository:
    """Persistent, multi-tenant registry of user-connected MCP servers (synced with GCS)."""

    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        for src, dst, default in (
            ("args_json", "args", []),
            ("tools_json", "tools", []),
            ("header_hints_json", "header_hints", {}),
            ("env_hints_json", "env_hints", {}),
        ):
            raw = d.pop(src, None)
            try:
                d[dst] = json.loads(raw) if raw else default
            except Exception:
                d[dst] = default
        d["enabled"] = bool(d.get("enabled", 1))
        return d

    @staticmethod
    def list_by_user(user_id: str) -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        owner = (user_id or "local").strip() or "local"
        rows = conn.execute(
            "SELECT * FROM mcp_servers WHERE user_id = ? ORDER BY created_at ASC",
            (owner,),
        ).fetchall()
        return [McpServerRepository._row_to_dict(r) for r in rows]

    @staticmethod
    def get(user_id: str, server_id: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        owner = (user_id or "local").strip() or "local"
        row = conn.execute(
            "SELECT * FROM mcp_servers WHERE id = ? AND user_id = ?",
            (server_id, owner),
        ).fetchone()
        return McpServerRepository._row_to_dict(row) if row else None

    @staticmethod
    def create(
        *,
        server_id: str,
        user_id: str,
        org_id: str = "default",
        name: str,
        slug: str,
        tool_prefix: str,
        transport: str,
        url: str = "",
        command: str = "",
        args: list[str] | None = None,
        headers_encrypted: str = "",
        env_encrypted: str = "",
        header_hints: dict[str, str] | None = None,
        env_hints: dict[str, str] | None = None,
        enabled: bool = True,
        status: str = "connected",
        last_error: str | None = None,
        tools: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        init_db()
        conn = get_connection()
        now = time.time()
        owner = (user_id or "local").strip() or "local"
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO mcp_servers (
                        id, user_id, org_id, name, slug, tool_prefix, transport,
                        url, command, args_json, headers_encrypted, env_encrypted,
                        header_hints_json, env_hints_json, enabled, status, last_error,
                        tools_json, created_at, updated_at, last_connected_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        server_id,
                        owner,
                        (org_id or "default").strip() or "default",
                        name.strip(),
                        slug.strip(),
                        tool_prefix.strip(),
                        transport.strip(),
                        url.strip(),
                        command.strip(),
                        json.dumps(list(args or [])),
                        headers_encrypted,
                        env_encrypted,
                        json.dumps(dict(header_hints or {})),
                        json.dumps(dict(env_hints or {})),
                        1 if enabled else 0,
                        status,
                        last_error,
                        json.dumps(list(tools or [])),
                        now,
                        now,
                        now if status == "connected" else None,
                    ),
                )
        _cloud_sync(immediate=True)
        created = McpServerRepository.get(owner, server_id)
        if created is None:
            raise RuntimeError(f"Failed to persist MCP server {server_id}")
        return created

    @staticmethod
    def update(
        user_id: str,
        server_id: str,
        *,
        name: str | None = None,
        transport: str | None = None,
        url: str | None = None,
        command: str | None = None,
        args: list[str] | None = None,
        headers_encrypted: str | None = None,
        env_encrypted: str | None = None,
        header_hints: dict[str, str] | None = None,
        env_hints: dict[str, str] | None = None,
        enabled: bool | None = None,
        status: str | None = None,
        last_error: str | None = ...,  # type: ignore[assignment]
        tools: list[dict[str, Any]] | None = None,
        touch_connected_at: bool = False,
    ) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        owner = (user_id or "local").strip() or "local"
        existing = conn.execute(
            "SELECT * FROM mcp_servers WHERE id = ? AND user_id = ?",
            (server_id, owner),
        ).fetchone()
        if existing is None:
            return None
        now = time.time()
        new_name = name.strip() if name is not None else existing["name"]
        new_transport = transport.strip() if transport is not None else existing["transport"]
        new_url = url.strip() if url is not None else existing["url"]
        new_command = command.strip() if command is not None else existing["command"]
        new_args = json.dumps(list(args)) if args is not None else existing["args_json"]
        new_hdr_enc = headers_encrypted if headers_encrypted is not None else existing["headers_encrypted"]
        new_env_enc = env_encrypted if env_encrypted is not None else existing["env_encrypted"]
        new_hdr_hints = json.dumps(dict(header_hints)) if header_hints is not None else existing["header_hints_json"]
        new_env_hints = json.dumps(dict(env_hints)) if env_hints is not None else existing["env_hints_json"]
        new_enabled = (1 if enabled else 0) if enabled is not None else existing["enabled"]
        new_status = status if status is not None else existing["status"]
        new_error = existing["last_error"] if last_error is ... else last_error
        new_tools = json.dumps(list(tools)) if tools is not None else existing["tools_json"]
        new_connected_at = now if touch_connected_at else existing["last_connected_at"]
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    UPDATE mcp_servers
                    SET name = ?, transport = ?, url = ?, command = ?, args_json = ?,
                        headers_encrypted = ?, env_encrypted = ?, header_hints_json = ?, env_hints_json = ?,
                        enabled = ?, status = ?, last_error = ?, tools_json = ?,
                        updated_at = ?, last_connected_at = ?
                    WHERE id = ? AND user_id = ?
                    """,
                    (
                        new_name, new_transport, new_url, new_command, new_args,
                        new_hdr_enc, new_env_enc, new_hdr_hints, new_env_hints,
                        new_enabled, new_status, new_error, new_tools,
                        now, new_connected_at, server_id, owner,
                    ),
                )
        _cloud_sync(immediate=True)
        return McpServerRepository.get(owner, server_id)

    @staticmethod
    def delete(user_id: str, server_id: str) -> bool:
        init_db()
        conn = get_connection()
        owner = (user_id or "local").strip() or "local"
        with _db_lock:
            with conn:
                cur = conn.execute(
                    "DELETE FROM mcp_servers WHERE id = ? AND user_id = ?",
                    (server_id, owner),
                )
        if cur.rowcount > 0:
            _cloud_sync(immediate=True)
            return True
        return False


# --- RunRepository --------------------------------------------------------------------------------
class RunRepository:
    """Tracks synchronous and asynchronous agent/workflow execution runs for SDK monitoring."""

    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["trace"] = _loads_json(d.pop("trace_json", "[]"), [])
        d["images"] = _loads_json(d.pop("images_json", "[]"), [])
        d["run_id"] = d["id"]
        return d

    @staticmethod
    def create(
        *,
        run_id: str,
        user_id: str,
        target: str,
        kind: str = "agent",
        session_id: str | None = None,
        status: str = "queued",
        input_preview: str = "",
    ) -> dict[str, Any]:
        init_db()
        conn = get_connection()
        now = time.time()
        started_at = now if status == "running" else None
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    INSERT INTO agent_runs (
                        id, user_id, target, kind, session_id, status, input_preview,
                        created_at, started_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (run_id, user_id, target, kind, session_id, status, input_preview[:240], now, started_at),
                )
        row = conn.execute("SELECT * FROM agent_runs WHERE id = ?", (run_id,)).fetchone()
        if row is None:
            raise RuntimeError(f"Failed to create run {run_id}")
        _cloud_sync(immediate=False)
        return RunRepository._row_to_dict(row)

    @staticmethod
    def mark_running(run_id: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    "UPDATE agent_runs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ? AND status = 'queued'",
                    (now, run_id),
                )
        row = conn.execute("SELECT * FROM agent_runs WHERE id = ?", (run_id,)).fetchone()
        return RunRepository._row_to_dict(row) if row else None

    @staticmethod
    def mark_completed(
        run_id: str,
        *,
        reply: str | None,
        trace: list[dict[str, Any]] | None,
        images: list[dict[str, Any]] | None,
        duration_ms: int,
        session_id: str | None = None,
    ) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    UPDATE agent_runs
                    SET status = 'completed',
                        reply = ?,
                        trace_json = ?,
                        images_json = ?,
                        duration_ms = ?,
                        session_id = COALESCE(?, session_id),
                        finished_at = ?
                    WHERE id = ? AND status != 'cancelled'
                    """,
                    (
                        reply,
                        json.dumps(trace or [], default=str),
                        json.dumps(images or [], default=str),
                        int(duration_ms),
                        session_id,
                        now,
                        run_id,
                    ),
                )
        row = conn.execute("SELECT * FROM agent_runs WHERE id = ?", (run_id,)).fetchone()
        _cloud_sync(immediate=False)
        return RunRepository._row_to_dict(row) if row else None

    @staticmethod
    def mark_failed(run_id: str, *, error: str, duration_ms: int = 0) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    UPDATE agent_runs
                    SET status = 'failed', error = ?, duration_ms = ?, finished_at = ?
                    WHERE id = ? AND status != 'cancelled'
                    """,
                    (str(error)[:2000], int(duration_ms), now, run_id),
                )
        row = conn.execute("SELECT * FROM agent_runs WHERE id = ?", (run_id,)).fetchone()
        _cloud_sync(immediate=False)
        return RunRepository._row_to_dict(row) if row else None

    @staticmethod
    def mark_cancelled(run_id: str, *, duration_ms: int = 0) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        now = time.time()
        with _db_lock:
            with conn:
                conn.execute(
                    """
                    UPDATE agent_runs
                    SET status = 'cancelled', duration_ms = ?, finished_at = COALESCE(finished_at, ?)
                    WHERE id = ? AND status IN ('queued', 'running')
                    """,
                    (int(duration_ms), now, run_id),
                )
        row = conn.execute("SELECT * FROM agent_runs WHERE id = ?", (run_id,)).fetchone()
        _cloud_sync(immediate=False)
        return RunRepository._row_to_dict(row) if row else None

    @staticmethod
    def get(user_id: str, run_id: str) -> dict[str, Any] | None:
        init_db()
        conn = get_connection()
        row = conn.execute("SELECT * FROM agent_runs WHERE id = ? AND user_id = ?", (run_id, user_id)).fetchone()
        return RunRepository._row_to_dict(row) if row else None

    @staticmethod
    def list_by_user(
        user_id: str,
        *,
        status: str | None = None,
        target: str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        init_db()
        conn = get_connection()
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if status:
            clauses.append("status = ?")
            params.append(status.strip().lower())
        if target:
            clauses.append("target = ?")
            params.append(target.strip())
        where = "WHERE " + " AND ".join(clauses)
        rows = conn.execute(
            f"SELECT * FROM agent_runs {where} ORDER BY created_at DESC LIMIT ?",
            [*params, max(1, min(200, int(limit)))],
        ).fetchall()
        return [RunRepository._row_to_dict(r) for r in rows]
