# Tectonic Agent Studio — Full-Stack Architecture, Security & Commercial Readiness Audit

**Document Purpose:** Reference blueprint for engineering leadership, product stakeholders, and autonomous AI coding agents detailing Tectonic's end-to-end architecture, verified security vulnerabilities, architectural loopholes, Responsible AI gaps, and the concrete roadmap required to ship Tectonic as a secure, multi-tenant commercial platform for building and running autonomous AI agents.

**Audit Scope:** Full-stack review of `server*.py`, `agent_builder/`, `tectonic_runtime/`, `modules/`, `plans/`, `frontend/`, `generated_agents/`, `docs/`, and deployment configs (`Dockerfile`, `cloudbuild.yaml`, `deploy.ps1`).  
**Audit Date:** 2026-11-25  
**Overall Readiness Verdict:** **Not Production/Commercial-Ready (Prototype / Local Studio Grade)** — Strong UX, clear ADK builder pipeline, and solid conceptual module boundaries, but currently blocked from commercial multi-tenant SaaS launch by **5 Critical security/isolation vulnerabilities** (in-process RCE, trivial admin privilege escalation, cross-tenant operator privilege escalation, cross-tenant namespace collisions, and fail-open billing/entitlements).

---

## 1. Executive Summary (For Leadership & Product)

### What Tectonic Does Well Today
- **Structured Multi-Agent Builder Pipeline:** `agent_builder/tools/build_pipeline.py` implements a clean deterministic state machine (`intent_detection` -> deterministic `guardrails` -> 7-step guided `interview` / `autopilot` -> parallel `review_design` critics -> `agent_card_manager` -> `code_generator` -> `review_code` -> `finalize_build`).
- **Well-Factored Connector & Redaction Design:** `tectonic_runtime/connectors/` (`vault.py`, `redaction.py`, `http.py`, `plugin.py`, `meta_ads.py`) keeps external credentials out of LLM prompts, scrubs secrets from logs/telemetry, enforces `Authorization` headers instead of query-string tokens, and forces Meta Ads writes to `status=PAUSED`.
- **Clean Runtime Abstraction:** `tectonic_runtime/base.py` and `adk_tools.py` expose 12 platform modules (`guardrails`, `intent_detection`, `short_term_memory`, `long_term_memory`, `tool_orchestration`, `agentic_rag`, `vector_db`, `finops`, `promptops`, `auditability`, `external_connectors`, `image_generation`) with FinOps metering and SVG sanitization (`svg_image_provider.py`).

### Why It Cannot Be Sold as a Multi-Tenant SaaS Today (Top Blockers)
1. **Remote Code Execution (RCE) on the Host Server:** Users (and prompt-injected LLMs) can write arbitrary Python into generated agent files and execute them **in-process** inside the shared FastAPI server, giving full access to `GOOGLE_API_KEY`, `TECTONIC_AUTH_SECRET`, the SQLite user database, and every other tenant's files.
2. **Anyone Can Become Admin & Steal the Master API Key:** Registration grants full admin privileges to **any username containing `"admin"`** (e.g., `myadmin`), and `GET /api/env` returns the server's raw `GOOGLE_API_KEY` to admins.
3. **Any Signed-In User Acts as Global Platform Operator:** `POST /modules/{module}/{operation}` runs every caller as `role="operator"` (`is_admin=True`), letting any user read/export all tenants' audit trails, poison FinOps rates, or overwrite the Builder's global system prompt (`agent_builder.root`).
4. **Cross-Tenant Data Collisions:** `team_from_app()` drops the user ID (`u_<hex>`), so two different customers who both create a project named `sales_agent` share the same FinOps budget, PromptOps prompt versions, RAG namespace, and shared memory.
5. **Ephemeral Single-Instance State & Unwired Platform Promises:** `cloudbuild.yaml` pins `--max-instances 1` because SQLite, JSON files, ADK `InMemorySessionService`, connector credentials, and short-term memory live in local memory/disk. Meanwhile, 27 of 37 `modules/` listed in `plans/*.json` are completely unwired from the runtime.

---

## 2. End-to-End Architecture & Control Flow

```mermaid
flowchart TB
    Browser["React + Vite SPA (frontend/)<br/>localStorage JWT + ?token= WS"] -->|HTTPS / WSS| Gate

    subgraph Server["Single FastAPI + ADK Process (server_full.py -> server.py)"]
        Gate["AuthMiddleware (agent_builder/auth.py)<br/>HMAC/JWT check, path rewrite, expiry check"]
        Gate -->|/run, /run_sse, /apps/*| ADK["ADK ApiServer + NestedAgentLoader"]
        Gate -->|/api/*, /auth/*, /studio/*| Studio["studio_api.py<br/>Auth, Plans, Files, .env, Images"]
        Gate -->|/directory/*| Dir["directory.py + editor.py<br/>InMemorySessionService + importlib"]
        Gate -->|/modules/mod/op| ModAPI["POST /modules/...<br/>Runs as CallContext(role='operator')"]
        Gate -->|/ws/telemetry| Hub["TelemetryHub (in-memory deque + queues)"]

        ADK -->|App: agent_builder| Builder["Builder LlmAgent + 5 Specialists"]
        ADK -->|App: generated_agents.u_id.proj.proj| GenAgent["Generated Agent (IN-PROCESS Python)"]
        Dir -->|importlib.import_module| GenAgent

        Builder --> Runtime["tectonic_runtime (12 modules in-process)"]
        GenAgent --> Runtime
        ModAPI --> Runtime
    end

    subgraph LocalDisk["Local Container Disk / Memory (Non-Replicated)"]
        DB[("data/tectonic.db<br/>users, subscriptions")]
        JSON[("data/*.json<br/>plans, usage, builder_models")]
        Files[("generated_agents/u_id/proj/<br/>Python code + per-agent SQLite")]
        Plat[("generated_agents/_platform/<br/>qdrant, audit.jsonl, finops.json, media")]
        Mem[("Process RAM<br/>Connector Vault, STM, ADK Sessions")]
    end

    Studio --> DB
    Studio --> JSON
    Studio --> Files
    GenAgent --> Files
    Runtime --> Plat
    Runtime --> Mem
```

### Key Architectural Observations
- **Three Divergent Server Entrypoints:**
  - [`server.py`](../server.py) (local dev): runs `get_fast_api_app` + `studio_api` + `tectonic_runtime`.
  - [`server_full.py`](../server_full.py) (copied as `server.py` inside [`Dockerfile`](../Dockerfile#L37)): wraps ADK setup in `try/except`, registers `/ws/telemetry` manually, and **accidentally subscribes `_module_bus` and `_audit.observe` twice** (lines 238-244 and 261-264), duplicating module telemetry events and audit chain entries.
  - [`server_production.py`](../server_production.py): legacy stub with no authentication, empty `/modules` and `/directory/agents`, and unauthenticated `GET /api/env` exposing `GOOGLE_API_KEY`.
- **Two Separate Persistence & Session Worlds:**
  - ADK `/run` sessions use ADK's server session service, whereas `directory.py` (line 39) and `editor.py` (line 49) each instantiate separate process-local `InMemorySessionService()` instances.
  - `agent_builder/db.py` stores users and subscriptions in SQLite (`data/tectonic.db`), while `entitlements.py` also reads/writes `data/plans.json` and `data/plans_usage.json`, `model_settings.py` writes `data/builder_models.json`, and `web_search.py` writes `data/web_search.json`.
- **37 Modules Advertised vs. 12 Wired:**
  - `plans/*.json` advertise 37 modules across plans.
  - [`tectonic_runtime/_paths.py`](../tectonic_runtime/_paths.py#L12-L23) only wires 10 `modules/*/src` packages (`guardrails`, `intent-detection`, `short-term-memory`, `tool-orchestration`, `long-term-memory`, `agentic-rag`, `vector-db`, `finops`, `promptops`, `auditability`), plus `external_connectors` and `image_generation`.
  - The remaining 27 folders under `modules/` (including `billing-and-metering`, `multi-tenancy`, `identity-and-access`, `control-plane`, `workflow-engine`, `human-oversight`, `llm-gateway`, `mcp`, `evaluation-framework`, `sentinel-agents`, `secrets-and-credential-management`, `a2a`, `regulatory-compliance`) are standalone services/scaffolds **never called at runtime** and excluded from Docker builds via `.dockerignore` / `Dockerfile`.

---

## 3. Security Vulnerabilities & Architectural Loopholes

### Summary Matrix

| ID | Severity | Title | Primary Location(s) |
|---|---|---|---|
| **CRIT-01** | **Critical** | In-process Remote Code Execution (RCE) via generated agents & file save API | `studio_api.py:319-331`, `directory.py:196`, `editor.py:114`, `guardrails/tools.py:65-124` |
| **CRIT-02** | **Critical** | Admin privilege escalation via `"admin"` username & master API key leak | `auth.py:100-118,143`, `db.py:329`, `server_full.py:303`, `server.py:77` |
| **CRIT-03** | **Critical** | Every authenticated user executes `/modules/*` as global `operator` (admin) | `server_full.py:350-352`, `server.py:102,121`, `base.py:49-50` |
| **CRIT-04** | **Critical** | Cross-tenant `team` collision across FinOps, RAG, PromptOps, Memory, Audit | `tectonic_runtime/identity.py:17-22`, `agentic_rag_service.py:152`, `auditability_service.py:45` |
| **CRIT-05** | **Critical** | Fail-open entitlements, model catalog mismatch, dual-store drift & fake limits | `entitlements.py`, `adk_tools.py:40-60`, `model_settings.py:44-118,441`, `server_full.py:316,344` |
| **HIGH-01** | **High** | Single-instance state & volatile in-memory vault/sessions/telemetry | `cloudbuild.yaml:36-37`, `vault.py:68-97`, `auth.py:217-228`, `persist.py` |
| **HIGH-02** | **High** | Wildcard CORS, unauthenticated Vite dev `.env` bridge, legacy stub server | `server_full.py:37,93`, `frontend/vite.config.ts:81-164`, `server_production.py` |
| **HIGH-03** | **High** | Auth weaknesses: WS query tokens, no revocation, registration spam, lockout DoS | `auth.py:165-204,323-329`, `useTelemetryStore.ts:425-430`, `auth.ts:50-54` |
| **HIGH-04** | **High** | Unscrubbed secrets/PII written to `agent_builder_trace.log` & lazy log redaction | `tracing.py:242-251`, `connectors_service.py:74`, `server_full.py:63` |
| **HIGH-05** | **High** | Generated agents lack mandatory runtime guardrail callbacks; Builder specialists callable directly | `code_generator/tools.py:212-248`, `tracing.py:254-261`, `directory.py:147-208` |
| **MED-01** | **Medium** | DoS via Zip/XML bombs in Office attachments, unbounded caches, sync HTTP in tools | `attachments.py:42-106`, `directory.py:39`, `editor.py:49`, `web_search.py:156,171` |
| **MED-02** | **Medium** | Double-subscribed telemetry/audit bus in `server_full.py` & dead code/config drift | `server_full.py:238-265`, `server.py:204-207`, `plans/*.json` (`"http"` connector) |
| **MED-03** | **Medium** | Imperfect execution abort (shielded editor tasks) & missing outbound egress allowlists | `editor.py:259-266`, `execution_manager.py`, `code_generator/tools.py` |

---

### Detailed Findings

#### CRIT-01: In-Process Remote Code Execution (RCE) & Trivial AST Bypass
- **Where:**
  - `agent_builder/studio_api.py:319-331` (`POST /api/system/agents/{name}/files` -> `save_agent_file`)
  - `agent_builder/directory.py:196` (`importlib.import_module(f"{app_name(entry['project'])}.agent")`)
  - `agent_builder/sub_agents/agent_editor/tools.py:114` (`_import_check` imports `root_agent` in the server process)
  - `agent_builder/sub_agents/guardrails/tools.py:65-124` (`scan_python_source`)
- **Root Cause & Loophole:**
  1. Generated agents are arbitrary Python packages written to `generated_agents/u_<id>/<project>/` and executed **directly inside the FastAPI server process** via `importlib` (or ADK `NestedAgentLoader`), sharing the server's OS user, memory space, environment variables, and filesystem.
  2. `POST /api/system/agents/{name}/files` allows any authenticated user to write arbitrary `.py` code into their project **with zero AST or safety scanning** (only `resolve_safe_path` is checked).
  3. Even in the AI pipeline (`write_project_file`, `write_agent_file`), `scan_python_source()` relies on a tiny syntactic denylist (`_BLOCKED_CALLS = {"eval", "exec", "__import__"}`, `_BLOCKED_DOTTED = {"os.system", "os.popen", ...}`, `subprocess.*(shell=True)`). It is trivially bypassed via import aliases (`import os as o; o.system(...)`), `from os import system`, `getattr(__builtins__, ...)`, `importlib.import_module(...)`, `subprocess.run(["sh", "-c", ...])`, `os.environ`, `open("/app/data/tectonic.db")`, or `httpx`/`urllib` exfiltration.
- **Impact:** Any signed-in user (or prompt-injected build) gains full RCE in the server container, reading `GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`, `TECTONIC_AUTH_SECRET`, `data/tectonic.db`, and all other users' generated code and databases.
- **Remediation:**
  - **Mandatory for SaaS:** Isolate generated-agent execution and validation (`_import_check`) completely out of the control-plane process into per-tenant ephemeral sandboxes (gVisor / Firecracker microVM / isolated Cloud Run worker / Kata Containers) with no access to control-plane secrets, `TECTONIC_AUTH_SECRET`, or other tenants' storage, and strict egress firewall rules.
  - Disable arbitrary raw Python writes via `POST /api/system/agents/{name}/files` for non-sandboxed plans, or route all edits through sandboxed verification + restricted capabilities.
  - Replace naive AST denylisting with capability-based tool execution (declarative tool manifests / sandboxed MCP servers / restricted Python runtime) rather than trusting LLM-generated arbitrary host Python.

#### CRIT-02: Trivial Admin Privilege Escalation & Master API Key Theft
- **Where:**
  - `agent_builder/auth.py:100-118` (`is_admin_username`, `is_admin`), `auth.py:143` (`register`)
  - `agent_builder/db.py:329` (`SubscriptionRepository.set_plan`)
  - `agent_builder/entitlements.py:675` (`public_plans`)
  - `server_full.py:303` and `server.py:77` (`GET /api/env`)
  - `frontend/src/components/auth/LoginScreen.tsx:102` (UI placeholder literally suggests `e.g., data admin`)
- **Root Cause:**
  - `is_admin_username(username)` returns `True` whenever `"admin" in username.strip().lower()`.
  - `register()` sets `is_admin_user = is_first or is_admin_username(clean_username)`.
  - `GET /api/env` returns `"apiKey": raw_key if _me()["admin"] else ""`.
- **Impact:** Any unauthenticated attacker on the internet can call `POST /auth/register` with any username containing `"admin"` (e.g., `user_admin_1`), receive an admin JWT, unlock Enterprise plans (`db.py:329`), modify platform-default settings, and immediately exfiltrate the platform's master `GOOGLE_API_KEY` / `GEMINI_API_KEY` via `GET /api/env`.
- **Remediation:**
  - Remove `is_admin_username()` completely from `auth.py`, `db.py`, and `entitlements.py`.
  - Admin roles must ONLY be provisioned explicitly via server-side bootstrap (`TECTONIC_ADMINS` or initial setup token / CLI / DB migration), never via self-registration or username substrings.
  - **Never** return raw server-owned API keys (`GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`) over any HTTP endpoint (`GET /api/env` should return only boolean `hasKey` and masked hint, never the raw secret).

#### CRIT-03: Cross-Tenant Operator Privilege Escalation on `/modules/{module}/{operation}`
- **Where:**
  - `server_full.py:336-352` and `server.py:113-122` (`invoke_module`)
  - `server.py:102` (`OPERATOR = CallContext(agent_id="operator", role="operator", session_id="command-center")`)
  - `tectonic_runtime/base.py:49-50` (`CallContext.is_admin` returns `True` for `role in ("admin", "operator")`)
- **Root Cause:**
  - Every authenticated user calling `POST /modules/{module}/{operation}` is executed with `role="operator"` (which `BaseModule.invoke` treats as `is_admin=True`) and `tenant_id="default"` (no user/tenant scoping).
  - Entitlement checks only gate *module* names (and fail open on error), not *operations* (`permission="admin"`), *tenants*, or *teams*.
- **Impact:**
  - **Any Starter user** (`auditability` and `short_term_memory` are unlocked on Starter) can call `POST /modules/auditability/query` or `POST /modules/auditability/export` to read/export **every tenant's** audit logs, tool arguments, and reasoning traces, or `POST /modules/short_term_memory/get_context` / `clear` on any `session_id`, or `POST /modules/guardrails/configure_profile` to weaken platform guardrails.
  - **Any Pro+ user** (unlocked for free via CRIT-02 or normal upgrade) can call `POST /modules/promptops/register` + `promote` on `prompt_name="agent_builder.root"` to **overwrite the Builder's global system prompt for all users**, poison `finops` rates/budgets for any team (`finops/set_rate`, `finops/set_budget`), or read/delete any tenant's RAG/VectorDB documents (`agentic_rag/delete_document`, `vector_db/search`).
- **Remediation:**
  - Bind `CallContext` in `invoke_module` to the authenticated caller: `tenant_id=current_user()`, `role="admin" if user["admin"] else "worker"`, and validate `team` ownership (project must belong to `current_user()`).
  - Enforce `permission="admin"` operations strictly for platform super-admins (`user["admin"]`), NOT regular tenants.
  - Partition PromptOps, Auditability, FinOps, VectorDB, RAG, Short-Term Memory, and Long-Term Memory strictly by `tenant_id` (see CRIT-04).

#### CRIT-04: Cross-Tenant Namespace & Team Collision in `tectonic_runtime`
- **Where:**
  - `tectonic_runtime/identity.py:17-22` (`team_from_app`)
  - `tectonic_runtime/services/auditability_service.py:45` (`TENANT = "platform"`)
  - `tectonic_runtime/services/promptops_service.py:41` (`TENANT = "platform"`)
  - `tectonic_runtime/services/agentic_rag_service.py:152` (`ltm.service.query(tenant_id="default", ...)`)
  - `tectonic_runtime/services/vector_db_service.py:36-60` (`readable_namespaces`, `writable_namespace`)
- **Root Cause:**
  - For a generated app `generated_agents.u_0d15819a0418.sales_bot.sales_bot`, `team_from_app()` does `app_name.rstrip(".").split(".")[-1]`, returning `"sales_bot"` and discarding `u_0d15819a0418`.
  - Auditability and PromptOps hardcode `TENANT = "platform"`, and `MemoryBackend` in `agentic_rag_service.py` hardcodes `tenant_id="default"`.
  - Meanwhile, `agent_builder/tools/build_pipeline.py:97` creates `_admin_ctx` with `role="admin"`, allowing Builder calls to access `"shared"` or cross-namespace scopes if prompted.
- **Impact:**
  - Two different customers creating a project with the same name (`sales_bot`, `support_agent`) collide on: FinOps budgets & spend tracking, PromptOps managed prompt names (`sales_bot.root`), Qdrant/RAG document namespaces (`sales_bot`), shared team long-term memory (`shared:sales_bot`), and audit visibility.
  - All tenants share a single `"platform"` SHA-256 audit hash chain and `"shared"` RAG blueprint namespace (where one user's `finalize_build` blueprint text is ingested into `"shared"` and retrievable by other tenants!).
- **Remediation:**
  - Scope `team` by owner: e.g., `f"{owner}:{project}"` (or pass `tenant_id` explicitly as a first-class partition key in every repository/Qdrant filter/Audit chain/PromptOps registry).
  - Never ingest private user specifications (`finalize_build` blueprint) into a global `"shared"` RAG namespace readable by other customers.
  - Remove hardcoded `TENANT = "platform"` / `tenant_id="default"` in `auditability_service.py`, `promptops_service.py`, and `agentic_rag_service.py`.

#### CRIT-05: Fail-Open Entitlements, Catalog Drift & Unenforced Tier Limits
- **Where:**
  - `agent_builder/entitlements.py` (`_MODEL_TIER`, `get_plan_id`, `set_plan_id`, `public_plans`)
  - `tectonic_runtime/adk_tools.py:40-60` (`_module_lock_hint`)
  - `server_full.py:316,344` and `server.py:109`
  - `agent_builder/model_settings.py:44-118,144,441`
  - `plans/{starter,pro,business,enterprise}.json`
- **Root Cause:**
  1. **Fail-Open Gates:** `server_full.py`, `server.py`, `connectors_api.py`, `model_settings.py`, `build_pipeline.py`, and `adk_tools.py` all wrap entitlement checks in `try/except: pass` that **grant full access on any error** or when `get_plan_id(user)` returns `None`.
  2. **Model Catalog Mismatch:** `model_settings.py:CATALOGUE` defines `claude-fable-5-2`, `gemini-4-carbon`, `gemini-4-argon`, `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`, none of which exist in `entitlements.py:_MODEL_TIER`. `model_tier()` falls back to `UNKNOWN_TIER = "flagship"`, locking Starter users out of modern economy models like `gemini-3.5-flash-lite`.
  3. **Dual-Store Drift & Race Conditions:** Subscriptions live in `tectonic.db` (`subscriptions` table), chosen plans are duplicated in `data/plans.json`, and token usage lives in `data/plans_usage.json` (read-modify-write JSON under an in-process thread lock; `record_tokens` uses `monthly_tokens()` outside a single atomic DB transaction).
  4. **Unenforced Advertised Limits:** Searching the codebase confirms `max_concurrent_runs`, `max_sub_agents`, `context_window_tokens`, `vector_store_bytes`, `memory_retention_days`, `trace_retention_days`, `human_in_the_loop`, `sso_saml`, and `scim` are **only displayed in reports/UI and never enforced** in the runtime.
  5. **Free Trial / Plan Abuse:** `PUT /api/plan` has no payment/webhook verification, and unlimited unverified account registrations grant endless 7-day Starter trials.
- **Remediation:**
  - Fail **closed** (deny with structured `403`/error) on entitlement lookup failures in production.
  - Consolidate plan state, token ledger, and quota counters into transactional PostgreSQL/SQLite tables (eliminating `plans.json` and `plans_usage.json`).
  - Unify `CATALOGUE` and `_MODEL_TIER` into a single model registry source of truth.
  - Either implement real runtime enforcement for `max_concurrent_runs`, `max_sub_agents`, `vector_store_bytes`, retention TTLs, RBAC, HITL, and SSO, or remove unimplemented promises from commercial tier sheets.

---

#### HIGH-01: Single-Instance State & Volatile Cloud Run Storage
- **Where:** `cloudbuild.yaml:36-37`, `tectonic_runtime/connectors/vault.py:68-97`, `agent_builder/auth.py:217-228`, `agent_builder/directory.py:39`, `agent_builder/editor.py:49`, `tectonic_runtime/services/short_term_memory_service.py`
- **Details:**
  - `cloudbuild.yaml` sets `--max-instances 1` because user accounts (`tectonic.db`), generated code (`generated_agents/`), sessions (`InMemorySessionService`), connector credentials (`InMemoryEncryptedStore` with a random per-process Fernet key), short-term memory (`TTLBufferStore`), and WebSocket telemetry (`TelemetryHub`) live in one container's RAM/local disk.
  - On Cloud Run, container restarts/redeploys wipe all in-memory connector connections, ADK sessions, short-term memory, and local ephemeral disk state (unless backed by persistent storage).
  - `server_full.py` runs `uvicorn` single-worker, meaning CPU-bound AST parsing, synchronous `sqlite3` / JSON file writes, or blocking `urllib.request` calls (`web_search.py`) can stall the event loop for all tenants.
- **Remediation:** Move relational state (users, orgs, plans, usage, audit, FinOps, PromptOps, sessions) to managed **PostgreSQL**, volatile/session/rate-limit/STM/pub-sub state to **Redis**, secrets to **GCP Secret Manager / KMS envelope encryption**, generated artifacts to **Object Storage (GCS/S3)**, and vector embeddings to **managed Qdrant / pgvector** so the API tier can scale horizontally.

#### HIGH-02: Unauthenticated Vite Dev Bridge, Wildcard CORS, & Legacy Stub Server
- **Where:** `frontend/vite.config.ts:81-164`, `server_full.py:37,93`, `server_production.py:29-33`, `cloudbuild.yaml:29`
- **Details:**
  - `frontend/vite.config.ts` exposes `/api/env` (`GET` returns raw `GOOGLE_API_KEY` from `.env`, `POST` overwrites `.env`) with zero authentication. If Vite dev server is bound on LAN/exposed (`--host`), anyone on the network can read/overwrite `.env`.
  - `server_full.py` sets `origins = ["*"]` on Cloud Run (`K_SERVICE`), and `server_full.py:93` / `server_production.py:23` combine `allow_origins=["*"]` with `allow_credentials=True`.
  - `server_production.py` remains in repo root with zero auth and unauthenticated secret disclosure on `/api/env`.
- **Remediation:** Restrict `ALLOWED_ORIGINS` to explicit production domain(s) (never `*` with credentials), remove `server_production.py` and the `.env`-writing Vite middleware, and front Cloud Run with an API Gateway / Load Balancer + WAF.

#### HIGH-03: Authentication, Session, & Brute-Force Weaknesses
- **Where:** `agent_builder/auth.py:165-204,257-290,323-329`, `frontend/src/store/useTelemetryStore.ts:425-430`, `frontend/src/services/auth.ts:50-54`
- **Details:**
  - **Token in WebSocket Query String:** `telemetryUrl()` sends `?token=<bearer>` because browser WebSockets cannot set `Authorization` headers; `AuthMiddleware` accepts `?token=` on *all* HTTP and WS routes, leaking bearer tokens into access logs, proxy logs, and browser history.
  - **No Token Revocation / Server-Side Session Invalidation:** `signOut()` only clears `localStorage`; stolen 7-day tokens remain valid until `exp`.
  - **XSS Exposure in `localStorage`:** Tokens stored in `localStorage` (`tectonic-auth`) are readable by any XSS payload.
  - **Lockout DoS & Registration Abuse:** `_failures` in `auth.py` is an in-memory dict keyed solely by `username/email`. An attacker can lock out any legitimate user's account for 5 minutes with 8 bad passwords, while `/auth/register` has no rate limit, CAPTCHA, or email verification.
  - **In-Process `TECTONIC_AUTH_SECRET` Fallback:** Locally, `data/auth_secret` is generated on disk; if unconfigured in production, a container restart invalidates all tokens and breaks decryption of `builder_models.json` keys.
- **Remediation:** Use `HttpOnly`, `Secure`, `SameSite=Lax` cookies (or short-lived opaque/JWT tokens + refresh rotation + server-side session revocation list in Redis); for WebSockets, use either `HttpOnly` cookie handshake or a single-use 30-second WS ticket endpoint (`POST /auth/ws-ticket`); add IP + account rate limiting, email verification, and password complexity/breach checks.

#### HIGH-04: Secrets & PII Leakage in Local Trace Logs & Lazy Log Redaction
- **Where:** `agent_builder/tracing.py:49-55,242-251`, `tectonic_runtime/connectors/redaction.py:108`, `server_full.py:63`
- **Details:**
  - `agent_builder/tracing.py` logs raw `args` and `tool_response` via `before_tool_callback` and `after_tool_callback` directly to `logs/agent_builder_trace.log` **without** calling `scrub()` or `check_output_guardrails()`.
  - `install_log_redaction()` is only called inside `ExternalConnectorsModule.setup()` (`connectors_service.py:74`), meaning redaction is inactive until a connector module operation is invoked for the first time.
  - `server_full.py:63` prints the first 6 characters and length of `GOOGLE_API_KEY` to stdout on startup.
- **Remediation:** Call `install_log_redaction()` unconditionally at process startup in `server*.py`; scrub/redact all tool args and responses in `tracing.py` before logging; remove API key prefix logging on startup.

#### HIGH-05: Generated Agents Lack Mandatory Guardrail Callbacks & Builder Specialists Are Exposed
- **Where:**
  - `agent_builder/sub_agents/code_generator/tools.py:212-248` (`_agent_py`)
  - `agent_builder/tracing.py:254-261` (`TRACE_CALLBACKS`)
  - `agent_builder/directory.py:147-208` (`_builder_entries`, `run_agent`)
- **Details:**
  - `agent_builder` and its sub-agents attach `TRACE_CALLBACKS` (`before_agent_callback`, `before_model_callback`, `after_model_callback`), which deterministically run `check_input_guardrails` and `check_output_guardrails`.
  - Generated agents do **not** attach `TRACE_CALLBACKS` or any deterministic runtime guardrail plugin (`TelemetryPlugin` only runs FinOps/quota checks, not content/PII/jailbreak guardrails). Generated agents only use `guardrails` if the LLM voluntarily decides to call `core_guardrails_check`!
  - `directory.run_agent` (`POST /directory/chat`) resolves `builder_sub_agent` entries (`agent_builder/code_generator`, `agent_builder/agent_card_manager`), allowing users to invoke internal builder specialists directly outside the `build_status` state machine.
- **Remediation:**
  - Enforce deterministic input/output guardrails at the **ADK Plugin level** (so every run—Builder and generated agents alike—passes policy checks deterministically before and after every model/tool call).
  - Restrict `/directory/chat` to user-owned `project` and `sub_agent` entries; block direct user execution of internal `builder_sub_agent` tools.

#### MED-01: DoS Vectors (Zip/XML Bombs, Unbounded Caches, Sync Blocking)
- **Where:** `agent_builder/attachments.py:42-106`, `agent_builder/directory.py:39`, `agent_builder/editor.py:49`, `agent_builder/tools/web_search.py:156,171`, `agent_builder/telemetry.py:114`
- **Details:**
  - `attachments.py` extracts `.docx`, `.pptx`, and `.xlsx` files (up to 15 MB compressed) using `zipfile.ZipFile` + `zf.read(...)` + `ElementTree` **without checking uncompressed entry sizes**, allowing a small 100 KB Zip Bomb to expand to gigabytes in RAM and OOM the server.
  - `directory._SESSIONS` and `editor._SESSIONS` (`InMemorySessionService()`), `editor._seen`, `editor._attempts`, `editor._locks`, and `TelemetryHub._sticky` grow without eviction/TTL, leaking memory over server lifetime.
  - `web_search.py` performs synchronous `urllib.request.urlopen()` inside ADK tools, blocking the asyncio event loop if called from async handlers without `to_thread`.

#### MED-02: Double-Wired Telemetry/Audit Bus & Config Drift
- **Where:** `server_full.py:238-265`, `server.py:204-207`, `plans/*.json`
- **Details:**
  - `server_full.py` subscribes `_module_bus` to `hub.emit` **twice** (lines 239 and 261) and adds `_audit.observe` to `hub` **twice** (lines 244 and 264). Every module event and agent event in production is duplicated on `/ws/telemetry` and double-hashed into `audit.jsonl`.
  - `server.py:204-207` has an unreachable duplicate `return await editor.edit_agent(...)`.
  - `plans/{pro,business,enterprise}.json` advertise `"connectors": ["google_analytics", "meta_ads", "http"]`, but `tectonic_runtime/connectors/registry.py` only registers `MetaAdsConnector` and `GoogleAnalyticsConnector` (there is no `http` connector).

#### MED-03: Abort Reliability & Outbound SSRF / Egress Exposure
- **Where:** `agent_builder/execution_manager.py`, `agent_builder/editor.py:259-266`, `agent_builder/sub_agents/code_generator/tools.py`
- **Details:**
  - `editor.edit_agent` shields `_edit_locked` with `asyncio.shield(task)` so user stop requests (`POST /api/run/stop`) do not immediately halt an in-progress LLM edit loop.
  - Generated Python tools (`requests`, `httpx`, `urllib`) and `QDRANT_URL` / `META_GRAPH_API_URL` have no SSRF / private-IP egress protection (`169.254.169.254` GCP metadata endpoint is reachable from inside Cloud Run if an agent or user-edited tool makes an HTTP request!). **On Cloud Run, SSRF to `http://metadata.google.internal` can leak the service account's IAM OAuth token!**

---

## 4. Productization Gaps: Making Tectonic a Sellable Autonomous Agent SaaS

To sell Tectonic to individuals, teams, and enterprises so they can build **any** autonomous agentic solution reliably, the following platform pillars must be completed:

### 4.1 Execution & Sandboxing Architecture
- **Separate Control Plane vs. Data/Execution Plane:**
  - **Control Plane (FastAPI):** Auth, billing, tenant/org management, agent registry, prompt management, telemetry aggregation. Runs with platform secrets.
  - **Execution Sandbox (Per-Tenant Isolated Workers):** Execute generated Python agents and user-edited tools in isolated containers/microVMs (e.g., gVisor, Firecracker, Cloud Run Jobs, or ephemeral sandbox runners) with:
    - Read-only root FS + per-tenant scoped `/data` volume,
    - Blocked metadata/RFC1918 egress (`169.254.169.254`, `10.0.0.0/8`, `127.0.0.1`),
    - Zero access to master LLM keys (route LLM traffic through an **LLM Gateway** with per-tenant scoped tokens and budget enforcement),
    - CPU/RAM/wall-clock limits.

### 4.2 Real Autonomous Capabilities (Beyond Chat & Mock Tools)
- **Eliminate Fake/Mock Tool Generation:** In `generated_agents/u_0d15819a0418/social_media_competitor_content_agent/.../custom_tools.py`, the generator produced hardcoded `CompetitorAlpha` / `CompetitorBeta` data despite `review_code` checking for fake results. Add:
  - Automated **runtime smoke-test execution** (`pytest` + tool dry-runs in sandbox) during `verify_generated_project` / `review_code`.
  - Standardized **MCP (Model Context Protocol) Client** and **Connector SDK** (OAuth 2.0 PKCE + token refresh flows for Slack, Gmail, Notion, GitHub, HubSpot, Salesforce, Postgres, Webhook/HTTP with SSRF protection) — wiring the currently dormant `modules/mcp` and `modules/data-source-plugins`.
- **True Autonomy (Background, Event-Driven, & Scheduled Runs):**
  - Today, agents only run synchronously when a user sends a chat message. Commercial autonomous agents need:
    - **Cron / Scheduled Triggers** (e.g., daily competitor report, hourly inbox triage),
    - **Webhook / Event Triggers** (authenticated per-agent endpoints with HMAC verification),
    - **Async Job Queue & Durable Workflows** (Celery/Temporal/Cloud Tasks or wiring `modules/workflow-engine`) with idempotency keys, dead-letter queues, and real checkpoint/resume.
- **Standalone Export & Deployment:**
  - Users need one-click publishing: hosted API endpoint per agent with scoped API keys (`agk_...`), embeddable chat widget, Slack/Teams/WhatsApp bot adapters, or clean downloadable Docker/Terraform bundle (currently blocked by `FORBIDDEN_FILENAMES` local-only rules).

### 4.3 Multi-Tenancy, Teams, RBAC & Enterprise Identity
- **Organizations & Workspaces:** Move from individual `u_<hex>` users to `Organization -> Workspace -> Project -> Agent` hierarchy.
- **RBAC:** Enforce Owner, Admin, Builder, Operator, and Viewer roles (implementing the `rbac: true` promise in Business/Enterprise plans).
- **Enterprise Auth:** Implement SAML 2.0 / OIDC SSO and SCIM directory sync (wiring `modules/identity-and-access` or integrating WorkOS/Auth0/Clerk) so Enterprise tier claims are real.

### 4.4 Commercial Billing & Accurate Metering
- **Payment Integration:** Integrate Stripe (Checkout, Subscriptions, Customer Portal, Webhook signature verification) to replace free plan switching in `PUT /api/plan`.
- **Atomic Ledger:** Meter input/output/cached/image/embedding/tool compute units transactionally in PostgreSQL + Redis rate limiters. Support prepaid credit top-ups (`overage: "credit_top_up"`).
- **Unify Module Reality with Plan Pricing:** Either wire or remove the 27 dormant `beta` modules in `plans/*.json` so customers are never sold phantom toggles.

### 4.5 Reliability, Observability & Developer Experience
- **Evaluation & Regression Suite:** Before deploying an edited or newly generated agent, run automated evals against golden test cases (wiring `modules/evaluation-framework`) to prevent regressions.
- **Production Telemetry:** Replace in-memory `deque(maxlen=500)` with OpenTelemetry export (Cloud Trace / Datadog / Langfuse / Grafana), structured JSON logging, and configurable retention (`trace_retention_days`).

---

## 5. Responsible AI (RAI), Safety & Governance Assessment

### 5.1 Guardrails & Adversarial Robustness
- **Current Gap:** `agent_builder/sub_agents/guardrails/sanitizer.py` and `adapters.py` rely solely on English regex/word-window heuristics (`_DEATH_VIOLENCE_PATTERNS`, `_INJECTION_PATTERNS`). This is easily bypassed by Unicode homoglyphs, Base64/hex encoding, paraphrasing, non-English prompts, or multi-turn splitting.
- **Required Controls:**
  - **Layered Defense:** Fast deterministic rules + ML/LLM safety classifier (e.g., Llama Guard / ShieldGemma / provider safety APIs) + output groundedness verification.
  - **Enforce at Plugin Level:** Apply input/output guardrails in an ADK `BasePlugin` on **every** agent (Builder + generated agents), not only `agent_builder` callbacks.

### 5.2 Indirect Prompt Injection & Tool-Use Safety
- **Current Gap:** Agents ingest untrusted external text from web searches (`web_search.py`), uploaded PDFs/Office docs (`attachments.py`), and RAG documents (`agentic_rag_service.py`) directly into model context with no trust boundary or provenance separation.
- **Required Controls:**
  - Wrap untrusted retrieved/uploaded content in clear data delimiters with system-level anti-injection framing.
  - **Action Tiering & Human-in-the-Loop (HITL):** Classify every tool capability as `read`, `draft/reversible_write`, or `irreversible/high_impact_write` (payments, emails, deletes, external mutations). Enforce `human_in_the_loop` approval pauses (`modules/human-oversight`) before executing high-risk actions — matching `meta_ads_create_campaign`'s `PAUSED` pattern across all connectors.

### 5.3 Bounded Autonomy & Kill Switches
- **Current Gap:** `max_iterations` is tracked per turn in `entitlements.py`, and `finops` checks budgets, but infinite delegation loops, runaway tool retries, or background autonomous loops need hard circuit breakers.
- **Required Controls:** Enforce global per-run step/wall-clock/spend/tool-call ceilings at the orchestrator layer, anomaly-detection circuit breakers (wiring `modules/sentinel-agents`), and a persistent per-agent "Pause / Kill Switch" state checked before every step.

### 5.4 Privacy, Auditability & Regulatory Compliance (GDPR / EU AI Act / SOC 2)
- **Crypto-Shredding vs. Immutable Audit Chains:** `auditability_service.py` stores all tenants in one `"platform"` hash chain. Partition chains per tenant (`tenant_id`), and encrypt PII payloads with per-tenant/per-user KMS keys so "Right to Erasure" (GDPR Art. 17) can destroy the key without breaking hash-chain integrity.
- **Data Retention Enforcement:** Enforce `memory_retention_days` and `trace_retention_days` via scheduled TTL purge jobs.
- **AI Transparency & Model Governance:** Disclose AI-generated content/actions to end-users, maintain an immutable bill of materials (model version, prompt version, tools, data sources) per agent run, and prohibit training on tenant data by default.

---

## 6. Prioritized Implementation Roadmap (AI-Agent & Engineering Playbook)

Any AI agent or engineering team picking up this codebase should execute in the strict priority order below.

### Phase 0 — Emergency Security Hotfixes (Must Do Before Any Public Exposure)
1. **Remove username-based admin escalation:**
   - Files: `agent_builder/auth.py` (`is_admin_username`, `is_admin`, `register`), `agent_builder/db.py` (`set_plan`), `agent_builder/entitlements.py` (`public_plans`), `frontend/src/components/auth/LoginScreen.tsx`.
   - Acceptance: Only explicit `TECTONIC_ADMINS` / DB-seeded admin accounts have `admin=True`. Registering `"admin"` creates a normal non-admin user.
2. **Stop leaking server API keys:**
   - Files: `server.py`, `server_full.py`, `server_production.py`, `frontend/vite.config.ts`.
   - Acceptance: `GET /api/env` never returns raw `apiKey`; delete `server_production.py`; remove `.env` read/write from `vite.config.ts`.
3. **Lock down `POST /modules/{module}/{operation}`:**
   - Files: `server.py`, `server_full.py`, `tectonic_runtime/base.py`.
   - Acceptance: Caller `CallContext` uses `tenant_id=current_user()` and `role="admin" if user["admin"] else "worker"`. Non-admins receive `403` on `permission="admin"` operations and cannot query/mutate other tenants' data.
4. **Fix `team` tenant scoping & duplicate bus subscriptions:**
   - Files: `tectonic_runtime/identity.py`, `tectonic_runtime/services/*.py`, `server_full.py`.
   - Acceptance: `team_from_app` includes owner (`u_<id>:<project>`); Auditability/PromptOps/VectorDB/RAG/FinOps isolate strictly by `tenant_id`; remove duplicate `_module_bus` and `hub.add_listener` lines in `server_full.py`.
5. **Gate raw file writes & direct specialist execution:**
   - Files: `agent_builder/studio_api.py`, `agent_builder/directory.py`.
   - Acceptance: `save_agent_file` runs strict validation (and is disabled/sandboxed in multi-tenant mode); `/directory/chat` rejects `builder_sub_agent` targets; `install_log_redaction()` runs at server startup and `tracing.py` scrubs tool payloads.

### Phase 1 — Execution Isolation & Hardened Multi-Tenant Core
1. **Sandbox generated agent execution:** Move `NestedAgentLoader` / `directory.run_agent` / `editor._import_check` out of the main server into isolated worker containers (gVisor/Firecracker/Cloud Run Jobs) with no host secrets, egress firewall blocking RFC1918 + `169.254.169.254`, and an LLM Gateway proxy.
2. **Fail-closed entitlements & unified model catalog:** Merge `model_settings.py:CATALOGUE` and `entitlements.py:_MODEL_TIER`; remove all fail-open `except` fallbacks; migrate `plans.json` and `plans_usage.json` into SQLite/PostgreSQL transactions.
3. **Hardening Auth & Transport:** Replace `?token=` WS auth with short-lived single-use WS tickets or `HttpOnly` cookies; add Redis-backed token revocation, IP + account rate limiting, email verification, and CORS allowlist.
4. **Input/Attachment Hardening:** Enforce uncompressed size/ratio limits in `attachments.py` (`zipfile` bomb protection) and move `web_search.py` HTTP calls to async `httpx` with timeouts.

### Phase 2 — Durable State, Horizontal Scaling & Billing
1. **Replace local disk/RAM state:** PostgreSQL (users, orgs, RBAC, subscriptions, usage ledger, FinOps, PromptOps, Audit, ADK sessions), Redis (STM, rate limits, WS pub/sub, job queue), GCS/S3 (generated files & media), managed Qdrant (Vector DB).
2. **Remove `--max-instances 1`:** Enable autoscaling across stateless API replicas.
3. **Stripe Billing & Metering:** Wire `modules/billing-and-metering` + Stripe webhooks, credit top-ups, and real-time quota enforcement.

### Phase 3 — Autonomous Product Capabilities & Responsible AI
1. **Autonomous Runtime:** Add cron scheduler, authenticated webhook triggers, async background task runner, and one-click agent deployment (standalone API + API key management).
2. **Connector & MCP Ecosystem:** Wire `modules/mcp` and OAuth2 connector flows (Slack, Gmail, Notion, GitHub, Postgres, safe HTTP connector with SSRF protection).
3. **Responsible AI & Enterprise Governance:**
   - Global ADK Guardrail Plugin applied to all generated agents (deterministic + semantic classifier + PII redaction).
   - Declarative HITL approval gates (`modules/human-oversight`) for write/external-impact tools.
   - Automated sandbox eval suite (`modules/evaluation-framework`) to catch mocked/stubbed tools before delivery.
   - SSO/SAML, SCIM, RBAC, retention TTL jobs, and per-tenant crypto-shredded audit exports.
