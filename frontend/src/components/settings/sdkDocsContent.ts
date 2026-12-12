export interface SdkDocCodeBlock {
  title?: string;
  language: 'bash' | 'python';
  code: string;
}

export interface SdkDocTable {
  headers: string[];
  rows: string[][];
}

export interface SdkDocSectionItem {
  id: string;
  number: string;
  title: string;
  badge?: string;
  summary: string;
  paragraphs: string[];
  bullets?: string[];
  callout?: { tone: 'info' | 'warning'; title: string; text: string };
  codeBlocks?: SdkDocCodeBlock[];
  tables?: SdkDocTable[];
}

export const SDK_VERSION = '0.1.0';

export function buildSdkDocSections(origin: string, demoKey: string): SdkDocSectionItem[] {
  const safeOrigin = origin || 'https://your-tectonic-host';
  const keyPlaceholder = demoKey || 'tec_live_YOUR_API_KEY';

  return [
    {
      id: 'overview',
      number: '01',
      title: 'SDK Introduction & Overview',
      badge: `v${SDK_VERSION}`,
      summary: 'Lightweight Python client for Tectonic agents, multi-agent workflows, tools, memory, and runtime governance.',
      paragraphs: [
        'The Tectonic Python SDK (package name `tectonic-sdk`, import name `tectonic`) lets external Python applications interact with your deployed Tectonic backend over authenticated `/v1/*` HTTPS REST and Server-Sent Events (SSE) APIs.',
        'The SDK is strictly a client library built on `httpx` and `pydantic`. It does not bundle, expose, or require any internal Agentic AI engine source code (`agent_builder` or `tectonic_runtime`).',
        'Both synchronous (`Tectonic`) and asynchronous (`AsyncTectonic`) clients share the same modular resource surface, typed Pydantic models, automatic credential scrubbing, and exception hierarchy.',
      ],
      bullets: [
        'Sync & Async clients: `Tectonic` and `AsyncTectonic` with context manager support.',
        'Resource namespaces: `agents`, `workflows`, `runs`, `tools`, `connectors`, `memory`, `knowledge`, `guardrails`, `intent`, `prompts`, `finops`, `audit`, `images`, `modules`, `conversations`, `keys`, and `account`.',
        'Streaming & polling: SSE streaming (`agents.stream`, `workflows.stream`) and background execution tracking (`runs.create`, `runs.wait`).',
      ],
    },
    {
      id: 'installation',
      number: '02',
      title: 'Installation & Upgrades',
      summary: 'Install via pip for Python 3.10+ or install locally from source during development.',
      paragraphs: [
        'Requires Python 3.10 or newer. Dependencies (`httpx>=0.27.0`, `pydantic>=2.0.0`, `typing-extensions>=4.8.0`) are installed automatically.',
      ],
      codeBlocks: [
        {
          title: 'Install from PyPI',
          language: 'bash',
          code: 'pip install tectonic-sdk',
        },
        {
          title: 'Upgrade to the latest version',
          language: 'bash',
          code: 'pip install --upgrade tectonic-sdk',
        },
        {
          title: 'Local editable install (from tectonic-sdk directory)',
          language: 'bash',
          code: 'pip install -e ./tectonic-sdk',
        },
      ],
    },
    {
      id: 'authentication',
      number: '03',
      title: 'Authentication & API Key Configuration',
      summary: 'Authenticate with tec_live_ keys, configure scopes and agent allowlists, and enforce HTTPS in production.',
      paragraphs: [
        'Every protected request authenticates using a `tec_live_` API key minted from the API Keys tab or `Tectonic.create_api_key(...)` (which verifies your username/user_id and password). Plaintext keys are shown once and stored as HMAC-SHA256 digests on the server.',
        'Keys support permission scopes (`*`, `agents:read`, `agents:run`, `agents:write`, `modules:read`, `modules:invoke`, `conversations:read`, `conversations:write`, `connectors:read`, `connectors:write`, `media:read`, `media:write`, `settings:read`, `settings:write`, `keys:manage`), `allowed_agents` restrictions, expiration, rotation with optional grace periods, and per-plan sliding-window RPM rate limits.',
      ],
      callout: {
        tone: 'warning',
        title: 'Security & HTTPS Enforcement',
        text: 'Never hardcode `tec_live_` keys in source files. Use `TECTONIC_API_KEY`. The SDK rejects non-HTTPS `base_url` values for non-local hosts unless `allow_insecure_http=True` is explicitly set.',
      },
      codeBlocks: [
        {
          title: 'Configure environment variables',
          language: 'bash',
          code: `export TECTONIC_API_KEY="${keyPlaceholder}"\nexport TECTONIC_BASE_URL="${safeOrigin}"`,
        },
        {
          title: 'Mint, rotate, and revoke keys programmatically',
          language: 'python',
          code: `from tectonic import Tectonic

# Mint a new key (password-verified, no existing key required)
minted = Tectonic.create_api_key(
    base_url="${safeOrigin}",
    username="your_username",
    password="your_password",
    name="Production Backend",
    preset="runner",  # full | runner | modules | readonly
    allowed_agents=["social_media_content_ideation"],
    rate_limit_rpm=60,
    expires_in_days=90,
)
api_key = minted.key

with Tectonic(api_key=api_key, base_url="${safeOrigin}") as client:
    print(client.account.me())
    # Rotate with a 1-hour overlap grace period
    rotated = client.keys.rotate(
        minted.api_key.id,
        username="your_username",
        password="your_password",
        grace_seconds=3600,
    )
    # Revoke an old key immediately
    client.keys.revoke(minted.api_key.id)`,
        },
      ],
    },
    {
      id: 'initialization',
      number: '04',
      title: 'SDK Initialization',
      summary: 'Configure sync Tectonic and async AsyncTectonic clients, timeouts, retries, and auth header styles.',
      paragraphs: [
        'Initialize `Tectonic` or `AsyncTectonic` with explicit parameters or let it read `TECTONIC_API_KEY` and `TECTONIC_BASE_URL` automatically. Use `with Tectonic(...)` or `async with AsyncTectonic(...)` to ensure underlying HTTP connection pools close cleanly.',
      ],
      tables: [
        {
          headers: ['Parameter', 'Default', 'Description'],
          rows: [
            ['`api_key`', '`TECTONIC_API_KEY`', 'Your `tec_live_...` secret API key.'],
            ['`base_url`', '`TECTONIC_BASE_URL` or `http://127.0.0.1:8000`', 'Tectonic backend origin (HTTPS enforced for remote hosts).'],
            ['`timeout`', '`120.0`', 'Request timeout in seconds (agent/build runs can be multi-step).'],
            ['`max_retries`', '`2`', 'Automatic retries with backoff on `429`, `502`, `503`, `504` for idempotent requests.'],
            ['`auth_header`', `'bearer'`, 'Header format: `bearer` (`Authorization: Bearer`), `x-api-key`, or `x-goog-api-key`.'],
            ['`allow_insecure_http`', '`False`', 'Allow `http://` for non-localhost hosts (use only on trusted private networks).'],
          ],
        },
      ],
      codeBlocks: [
        {
          title: 'Sync and Async initialization',
          language: 'python',
          code: `from tectonic import AsyncTectonic, Tectonic

# Synchronous client (reads TECTONIC_API_KEY if api_key is omitted)
client = Tectonic(
    api_key="${keyPlaceholder}",
    base_url="${safeOrigin}",
    timeout=120.0,
    max_retries=2,
    auth_header="bearer",
)
health = client.health()
print(health.status, health.modules)
client.close()

# Asynchronous client
async def check_async():
    async with AsyncTectonic(
        api_key="${keyPlaceholder}",
        base_url="${safeOrigin}",
    ) as aclient:
        return await aclient.health()`,
        },
      ],
    },
    {
      id: 'agents-management',
      number: '05',
      title: 'Agent Creation & Management',
      summary: 'Discover, inspect, build new agents via Agent Builder, read/write project files, edit with AI, and delete.',
      paragraphs: [
        'Tectonic organizes agents into your isolated workspace: the built-in `agent_builder` (and its specialists), starter agents like `social_media_content_ideation`, and custom projects you generate.',
        'Use `client.agents.build(...)` to drive the Agent Builder, `client.agents.discover(...)` to find matching agents semantically, `get_files` / `save_file` / `get_env` / `save_env` to manage generated project code and configuration, and `edit` / `undo_edit` for verified conversational code edits.',
      ],
      codeBlocks: [
        {
          title: 'List, discover, build, inspect, edit, and manage files',
          language: 'python',
          code: `from tectonic import Tectonic

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    # List generated projects and directory entries (root + sub-agents)
    catalog = client.agents.list()
    print("Projects:", [a.name for a in catalog.agents])
    print("Directory targets:", [d.id for d in catalog.directory])

    # Semantic discovery across existing agents
    match = client.agents.discover("social media reels ideas")
    print("Route:", match.route, "Best:", match.best)

    # Build a new agent through the Agent Builder
    build = client.agents.build(
        prompt="Create a customer FAQ assistant for a SaaS billing team",
        session_id="build-session-1",
    )
    print(build.reply)

    # Inspect metadata, files, and environment config
    info = client.agents.get("social_media_content_ideation")
    files = client.agents.get_files("social_media_content_ideation")
    env_cfg = client.agents.get_env("social_media_content_ideation")

    # Apply a verified AI edit (rolls back automatically if checks fail)
    edit_res = client.agents.edit(
        "social_media_content_ideation",
        "Keep summaries under 5 bullet points.",
    )
    print("Edit status:", edit_res.status, "Changed files:", [f.path for f in edit_res.files])`,
        },
      ],
    },
    {
      id: 'agents-execution',
      number: '06',
      title: 'Agent Execution & Streaming',
      summary: 'Run any agent synchronously, stream SSE trace/final events, or use OpenAI-compatible chat completions.',
      paragraphs: [
        'Execute any directory target (`social_media_content_ideation`, `agent_builder`, a generated `<project>`, or a sub-agent `<project>/<sub_agent>`) with `client.agents.run(...)`. Pass a consistent `session_id` to continue multi-turn conversations.',
        'For real-time tool/handoff visibility, call `client.agents.stream(...)` to iterate over `trace` and `final` SSE events, or use `client.agents.chat(...)` for OpenAI-formatted chat completions.',
      ],
      codeBlocks: [
        {
          title: 'Run, stream SSE events, and chat completions',
          language: 'python',
          code: `from tectonic import Tectonic

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    # 1. Standard execution
    result = client.agents.run(
        agent_id="social_media_content_ideation",
        task="Research AI developer marketing trends and propose 5 hooks",
        session_id="marketing-q4",
    )
    print(result.reply)
    print("Run ID:", result.run_id, "Trace steps:", len(result.trace))

    # 2. SSE streaming execution
    for ev in client.agents.stream(
        agent_id="social_media_content_ideation",
        task="Draft 3 YouTube Shorts scripts",
        session_id="marketing-q4",
    ):
        if ev.event == "trace":
            print("[TRACE]", ev.data)
        elif ev.event == "final":
            print("[FINAL]", ev.data.get("reply"))

    # 3. OpenAI-compatible chat completions
    chat = client.agents.chat(
        model="social_media_content_ideation",
        messages=[{"role": "user", "content": "Suggest 3 launch post angles"}],
    )
    print(chat.choices[0].message.content)`,
        },
      ],
    },
    {
      id: 'workflows',
      number: '07',
      title: 'Workflow Integration',
      summary: 'Inspect and execute Tectonic ADK multi-agent workflows (LlmAgent, SequentialAgent, ParallelAgent, LoopAgent).',
      paragraphs: [
        'Generated Tectonic projects are runnable ADK workflow trees (`LlmAgent`, `SequentialAgent`, `ParallelAgent`, or `LoopAgent` coordinators with specialized sub-agents).',
        'Use `client.workflows` to list available workflows, inspect their node hierarchy and tools, create new workflow projects via the Agent Builder, run the full workflow, or stream step traces.',
      ],
      codeBlocks: [
        {
          title: 'List, inspect, create, and run workflows',
          language: 'python',
          code: `from tectonic import Tectonic

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    workflows = client.workflows.list()
    for wf in workflows:
        print(f"{wf.id}: type={wf.agent_type}, agents={wf.agent_count}")

    detail = client.workflows.get("social_media_content_ideation")
    print("Sub-agents:", [sub.id for sub in detail.sub_agents])

    # Run the complete workflow
    output = client.workflows.run(
        "social_media_content_ideation",
        task="Create a weekly content calendar for a dev-tools launch",
        session_id="wf-session-1",
    )
    print(output.reply)`,
        },
      ],
    },
    {
      id: 'tools-connectors',
      number: '08',
      title: 'Tool & Connector Integration',
      summary: 'Execute Tool Orchestration tools, run Web Search, and connect/query External Connectors (Meta Ads, GA4, HTTP).',
      paragraphs: [
        '`client.tools` exposes Tectonic’s `tool_orchestration` runtime (built-in tools `calculate`, `current_time`, `text_stats` plus registered callables protected by retries and circuit breakers) and web search providers (`duckduckgo`, `tavily`, `apify`, `google`).',
        '`client.connectors` exposes encrypted account-level external connectors (`google_analytics`, `meta_ads`, `http` on Pro+ plans) so workflows can query or stage actions without exposing raw secrets to LLMs.',
      ],
      codeBlocks: [
        {
          title: 'Tool orchestration, web search, and external connectors',
          language: 'python',
          code: `from tectonic import Tectonic

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    # Tool Orchestration
    tools = client.tools.list()
    print("Tools:", [t["tool"] for t in tools])

    calc = client.tools.call("calculate", {"expression": "144 / 12 + 5"})
    print("Result:", calc["output"])

    # Web Search
    search = client.tools.web_search("latest Google ADK releases", max_results=3)
    print("Search provider:", search.get("provider"), "results:", len(search.get("results", [])))

    # External Connectors (requires Pro+ plan)
    catalog = client.connectors.catalog()
    conns = client.connectors.connections()
    print("Catalog:", [c.get("name") for c in catalog], "Active:", conns)`,
        },
      ],
    },
    {
      id: 'memory',
      number: '09',
      title: 'Memory Management & Knowledge (RAG)',
      summary: 'Manage short-term session buffers, durable long-term scoped memories, and Agentic RAG / Vector DB.',
      paragraphs: [
        'Tectonic supports two memory layers plus an Agentic RAG + Qdrant Vector DB knowledge layer:',
        '1. **Short-Term Memory (`client.memory.short_term`)** — Available on all plans (including Starter). Maintains a token-budgeted per-session working buffer with salience-aware overflow summarization.',
        '2. **Long-Term Memory (`client.memory.long_term`)** — Requires Pro plan or higher. Stores durable `fact`, `episodic`, `semantic`, and `procedural` memories scoped to an `agent_id` or `shared:<team>`. Pass `agent_id="..."` when using private agent scopes.',
        '3. **Knowledge Base (`client.knowledge`)** — Requires Pro plan or higher. Multi-hop Agentic RAG (`ingest`, `retrieve`, `ask`) and hybrid dense+sparse Vector DB (`vector_index`, `vector_search`).',
      ],
      callout: {
        tone: 'info',
        title: 'Plan Entitlements for Memory & Knowledge',
        text: 'Starter plans include `short_term_memory`, `guardrails`, `intent_detection`, `tool_orchestration`, and `auditability`. `long_term_memory`, `agentic_rag`, `vector_db`, `finops`, `promptops`, `image_generation`, and `external_connectors` unlock on Pro+ plans and raise `PlanLockedError` on Starter.',
      },
      codeBlocks: [
        {
          title: 'Short-term memory, long-term memory, and Agentic RAG',
          language: 'python',
          code: `from tectonic import Tectonic

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    # Short-term session buffer (all plans)
    client.memory.short_term.append(
        "User asked for executive-style concise bullet summaries.",
        role="user",
        session_id="sess-101",
    )
    ctx = client.memory.short_term.get_context(session_id="sess-101", last_n=10)
    print("Short-term turns:", len(ctx["messages"]), "Summary:", ctx["summary"])

    # Long-term scoped memory (Pro+ plans)
    client.memory.long_term.remember(
        "Company fiscal year starts in April.",
        memory_type="fact",
        scope="social_media_content_ideation",
        agent_id="social_media_content_ideation",
    )
    hits = client.memory.long_term.recall(
        "When does the fiscal year start?",
        scope="social_media_content_ideation",
        agent_id="social_media_content_ideation",
    )
    print("LTM hits:", hits["items"])

    # Share memory across a project team
    client.memory.long_term.share(
        "Use ISO-8601 dates in all outputs.",
        team="social_media_content_ideation",
    )

    # Agentic RAG ingestion & cited Q&A (Pro+ plans)
    client.knowledge.ingest(
        title="Release Guidelines",
        text="All production releases require passing unit and integration tests.",
        namespace="shared",
    )
    ans = client.knowledge.ask("What is required for production releases?", namespaces=["shared"])
    print(ans["answer"], ans["citations"])`,
        },
      ],
    },
    {
      id: 'multi-agent',
      number: '10',
      title: 'Multi-Agent Orchestration',
      summary: 'Orchestrate root coordinators with specialist sub-agents, run individual steps, and trace handoffs.',
      paragraphs: [
        'Every generated Tectonic project can compose a root orchestrator (`LlmAgent`, `SequentialAgent`, `ParallelAgent`, or `LoopAgent`) with dedicated sub-agents. Built-in `social_media_content_ideation`, for example, coordinates `competitor_scout`, `content_strategist`, and `insight_analyst`.',
        'Running the root target executes full multi-agent delegation and returns every agent handoff and tool invocation in `result.trace`. You can also invoke an isolated sub-agent directly via `workflows.run_step(...)` or `agents.run("<project>/<sub_agent>", ...)` and exchange context via `memory.long_term.share(team=...)`.',
      ],
      codeBlocks: [
        {
          title: 'Multi-agent handoff tracing & direct specialist invocation',
          language: 'python',
          code: `from tectonic import Tectonic

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    # 1. Inspect the multi-agent hierarchy
    wf = client.workflows.get("social_media_content_ideation")
    print("Coordinator:", wf.id, "Type:", wf.agent_type)
    for sub in wf.sub_agents:
        print(" - Sub-agent:", sub.id, "Tools:", sub.tools)

    # 2. Run the coordinated multi-agent workflow and inspect handoffs
    full_run = client.workflows.run(
        "social_media_content_ideation",
        task="Analyze SaaS onboarding trends and write 3 LinkedIn post ideas",
    )
    for hop in full_run.trace:
        print(hop.type, hop.agent, hop.name or hop.detail)

    # 3. Invoke a single sub-agent directly in isolation
    scout_only = client.workflows.run_step(
        "social_media_content_ideation",
        step="competitor_scout",
        task="List common hook formats used by B2B devtools",
    )
    print("Scout output:", scout_only.reply)`,
        },
      ],
    },
    {
      id: 'runs-monitoring',
      number: '11',
      title: 'Execution Status & Monitoring',
      summary: 'Submit asynchronous runs, poll status via runs.wait(), cancel active runs, and inspect API usage, FinOps, and Audit logs.',
      paragraphs: [
        'For long-running agent or workflow executions, submit jobs asynchronously using `client.runs.create(...)` and monitor them with `client.runs.get(run_id)` or `client.runs.wait(run_id)`. You can cancel an in-flight run with `client.runs.stop(run_id)` or abort a session via `client.runs.stop_session(...)`.',
        'For platform observability, combine `client.keys.usage()` (request latency & status audit logs), `client.audit` (tamper-evident SHA-256 hash chain verification & NL queries), and `client.finops` (token spend reports & budget checks on Pro+).',
      ],
      codeBlocks: [
        {
          title: 'Background runs, polling, cancellation, and audit/usage monitoring',
          language: 'python',
          code: `from tectonic import Tectonic

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    # Submit async run
    run = client.runs.create(
        target="social_media_content_ideation",
        task="Generate a 10-post campaign roadmap",
        session_id="campaign-run-42",
    )
    print("Submitted:", run.id, "Status:", run.status)

    # Poll until terminal state ('completed' | 'failed' | 'cancelled')
    completed = client.runs.wait(run.id, poll_interval=1.0, timeout=180.0)
    print("Final status:", completed.status, "Duration:", completed.duration_ms)

    # List recent runs filtered by status
    recent = client.runs.list(status="completed", limit=10)
    print("Completed runs:", [r.id for r in recent])

    # Cancel a long-running execution if needed
    # client.runs.stop(run.id)

    # Monitor API key usage & tamper-evident audit chain
    usage = client.keys.usage(limit=20)
    print("Requests:", usage.total_requests, "Avg latency ms:", usage.avg_latency_ms)

    audit_integrity = client.audit.verify()
    print("Audit chain valid:", audit_integrity)`,
        },
      ],
    },
    {
      id: 'errors',
      number: '12',
      title: 'Error Handling & Exceptions',
      summary: 'Structured exception hierarchy mapped from HTTP codes, plan locks, rate limits, and runtime module errors.',
      paragraphs: [
        'All SDK exceptions inherit from `TectonicError`, include `status_code`, `code`, `request_id`, and automatically scrub any API keys or bearer tokens from messages.',
      ],
      tables: [
        {
          headers: ['Exception Class', 'Trigger / HTTP Status', 'Key Attributes'],
          rows: [
            ['`ConfigurationError`', 'Missing API key or non-HTTPS remote `base_url`', '`message`'],
            ['`AuthenticationError`', 'HTTP `401` (invalid, expired, or revoked `tec_live_` key)', '`status_code`, `code`, `request_id`'],
            ['`PermissionError`', 'HTTP `403` (missing scope or agent outside `allowed_agents`)', '`status_code`, `code`, `request_id`'],
            ['`PlanLockedError`', 'HTTP `403` (`PLAN_EXPIRED`, `MODULE_LOCKED`, `CONNECTOR_LOCKED`, `AGENT_LIMIT_EXCEEDED`)', '`status_code`, `code`, `request_id`'],
            ['`NotFoundError`', 'HTTP `404` (agent, workflow, run, file, or conversation missing)', '`status_code`, `request_id`'],
            ['`ValidationError`', 'HTTP `400` / `413` / `422` (invalid request payload)', '`status_code`, `code`'],
            ['`RateLimitError`', 'HTTP `429` (RPM limit exceeded)', '`retry_after`, `limit`, `remaining`, `reset_at`'],
            ['`ModuleInvocationError`', 'Runtime module returned `status="error"`', '`module`, `operation`, `call_id`'],
            ['`ServerError` / `TimeoutError` / `ConnectionError`', 'HTTP `5xx` or network/polling timeout', '`status_code`, `request_id`'],
          ],
        },
      ],
      codeBlocks: [
        {
          title: 'Handling specific Tectonic exceptions',
          language: 'python',
          code: `import time
from tectonic import (
    AuthenticationError,
    ModuleInvocationError,
    NotFoundError,
    PlanLockedError,
    RateLimitError,
    Tectonic,
    TectonicError,
)

with Tectonic(api_key="${keyPlaceholder}", base_url="${safeOrigin}") as client:
    try:
        res = client.agents.run("social_media_content_ideation", "Draft launch tweet")
    except RateLimitError as exc:
        wait_s = exc.retry_after or 5.0
        print(f"Rate limited (limit={exc.limit}). Retrying in {wait_s}s...")
        time.sleep(wait_s)
    except PlanLockedError as exc:
        print(f"Upgrade required ({exc.code}): {exc.message}")
    except AuthenticationError:
        print("Check TECTONIC_API_KEY; key is invalid or revoked.")
    except NotFoundError as exc:
        print(f"Resource missing (request_id={exc.request_id}): {exc.message}")
    except ModuleInvocationError as exc:
        print(f"Module {exc.module}.{exc.operation} failed: {exc.message}")
    except TectonicError as exc:
        print(f"Tectonic API error: {exc}")`,
        },
      ],
    },
    {
      id: 'examples',
      number: '13',
      title: 'Complete Python Code Examples',
      summary: 'End-to-end synchronous and asynchronous pipelines combining guardrails, memory, agents, and monitoring.',
      paragraphs: [
        'Below are complete copy-pasteable scripts for synchronous and asynchronous production integrations. Additional standalone scripts are available in `tectonic-sdk/examples/`.',
      ],
      codeBlocks: [
        {
          title: 'End-to-end synchronous governed pipeline',
          language: 'python',
          code: `import os
from tectonic import Tectonic, PlanLockedError

client = Tectonic(
    api_key=os.environ["TECTONIC_API_KEY"],
    base_url=os.getenv("TECTONIC_BASE_URL", "${safeOrigin}"),
)

with client:
    user_input = "Create 3 launch ideas for founder@acme.com"

    # 1. Screen & redact PII before agent execution
    safe = client.guardrails.check_input(user_input)
    if not safe["allowed"]:
        raise RuntimeError(f"Blocked by guardrails: {safe.get('violation')}")

    # 2. Record input in short-term session memory
    session_id = "prod-session-1"
    client.memory.short_term.append(safe["text"], role="user", session_id=session_id)

    # 3. Discover best matching agent and execute
    discovery = client.agents.discover(safe["text"])
    target = discovery.best.id if discovery.best else "social_media_content_ideation"
    result = client.agents.run(target, safe["text"], session_id=session_id)

    # 4. Screen output before returning to end user
    checked_out = client.guardrails.check_output(result.reply)
    print("Reply:", checked_out["text"])

    # 5. Inspect audit & usage metrics
    print("Audit stats:", client.audit.stats())
    try:
        print("FinOps:", client.finops.report())
    except PlanLockedError:
        print("FinOps requires Pro+ plan.")`,
        },
        {
          title: 'End-to-end AsyncTectonic concurrent workflow runner',
          language: 'python',
          code: `import asyncio
import os
from tectonic import AsyncTectonic

async def run_parallel_tasks():
    async with AsyncTectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "${safeOrigin}"),
    ) as client:
        prompts = [
            "Suggest 3 Instagram hooks for AI coding assistants",
            "Suggest 3 YouTube Shorts scripts for developer productivity",
        ]
        runs = await asyncio.gather(
            *[
                client.runs.create(
                    target="social_media_content_ideation",
                    task=p,
                    session_id=f"batch-{i}",
                )
                for i, p in enumerate(prompts)
            ]
        )
        results = await asyncio.gather(*[client.runs.wait(r.id, poll_interval=0.5) for r in runs])
        for res in results:
            print(res.id, res.status, (res.reply or "")[:140])

asyncio.run(run_parallel_tasks())`,
        },
      ],
    },
    {
      id: 'api-reference',
      number: '14',
      title: 'API Reference & SDK Methods',
      summary: 'Complete reference of implemented client namespaces, methods, backend endpoints, and required API key scopes.',
      paragraphs: [
        'All methods below are implemented on both `Tectonic` (sync) and `AsyncTectonic` (async, `await`able except `.stream()` / `.chat_stream()` which return async iterators).',
      ],
      tables: [
        {
          headers: ['Resource', 'Methods', 'Backend Endpoint(s)', 'Scope'],
          rows: [
            ['`client.agents`', '`list()`, `get(target)`, `discover(query)`, `build(prompt)`, `run(agent_id, task)`, `stream(...)`, `chat(...)`, `list_models()`, `get_files()`, `save_file()`, `get_env()`, `save_env()`, `edit()`, `undo_edit()`, `edits()`, `delete()`', '`/v1/agents*`, `/v1/models`, `/v1/chat/completions`', '`agents:read`, `agents:run`, `agents:write`'],
            ['`client.workflows`', '`list()`, `get(id)`, `create(prompt)`, `run(id, task, step=...)`, `stream(...)`, `run_step(id, step, task)`', '`/v1/workflows*`, `/v1/agents/build`', '`agents:read`, `agents:run`, `agents:write`'],
            ['`client.runs`', '`create(target, task, wait=False)`, `get(run_id)`, `list()`, `wait(run_id)`, `stop(run_id)`, `stop_session()`', '`/v1/runs*`', '`agents:read`, `agents:run`'],
            ['`client.tools`', '`list()`, `health(tool)`, `call(tool, arguments)`, `web_search()`, `web_search_status()`, `set_web_search_provider()`', '`/v1/modules/tool_orchestration/*`, `/v1/web-search*`', '`modules:read`, `modules:invoke`'],
            ['`client.connectors`', '`catalog()`, `connections()`, `connect(...)`, `disconnect(...)`, `notices()`, `fetch_data(...)`, `execute_action(...)`', '`/v1/connectors/*`, `/v1/modules/external_connectors/*`', '`connectors:read`, `connectors:write`, `modules:invoke`'],
            ['`client.memory`', '`.short_term.{append, get_context, clear}`, `.long_term.{remember, recall, share, forget, stats}`', '`/v1/modules/short_term_memory/*`, `/v1/modules/long_term_memory/*`', '`modules:invoke`'],
            ['`client.knowledge`', '`ingest()`, `list_documents()`, `delete_document()`, `retrieve()`, `ask()`, `recent()`, `vector_index()`, `vector_search()`, `vector_delete()`, `vector_stats()`', '`/v1/modules/agentic_rag/*`, `/v1/modules/vector_db/*`', '`modules:invoke`'],
            ['`client.guardrails` / `.intent`', '`check_input()`, `check_output()`, `redact_pii()`, `configure_profile()`, `stats()`, `classify()`, `define_taxonomy()`, `get_taxonomy()`', '`/v1/modules/guardrails/*`, `/v1/modules/intent_detection/*`', '`modules:invoke`'],
            ['`client.prompts` / `.finops` / `.audit` / `.images`', 'PromptOps lifecycle & A/B tests, FinOps budgets & reports, Audit chain query/verify/export, Image generation & download', '`/v1/modules/{promptops,finops,auditability}/*`, `/v1/images/*`, `/v1/media/images/*`', '`modules:invoke`, `media:read`, `media:write`'],
            ['`client.modules`', '`list()`, `invoke(module, operation, payload, agent_id=..., session_id=..., team=...)`', '`/v1/modules`, `/v1/modules/{module}/{operation}`', '`modules:read`, `modules:invoke`'],
            ['`client.conversations` / `.keys` / `.account`', 'Conversations CRUD, API keys CRUD/rotate/usage, `health()`, `me()`, plans, custom model settings', '`/v1/conversations*`, `/v1/keys*`, `/v1/usage`, `/v1/me`, `/v1/plan*`, `/v1/settings*`, `/v1/health`', '`conversations:*`, `keys:manage`, `settings:*`'],
          ],
        },
      ],
    },
    {
      id: 'changelog',
      number: '15',
      title: 'Version Information & Changelog',
      badge: `v${SDK_VERSION}`,
      summary: 'Release history, compatibility policy, and PyPI upgrade commands.',
      paragraphs: [
        `Current SDK Version: **${SDK_VERSION}** · Target Backend API: **/v1** · Supported Python: **3.10+**.`,
        'Check your installed SDK version in Python via `import tectonic; print(tectonic.__version__)` and keep up to date with `pip install --upgrade tectonic-sdk`.',
      ],
      tables: [
        {
          headers: ['Version', 'Release Date', 'Highlights'],
          rows: [
            [
              `\`${SDK_VERSION}\``,
              '2026-12-10',
              'Initial release: sync `Tectonic` & async `AsyncTectonic` clients, full `/v1/*` resource coverage (`agents`, `workflows`, `runs`, `tools`, `connectors`, `memory`, `knowledge`, `guardrails`, `intent`, `prompts`, `finops`, `audit`, `images`, `conversations`, `keys`, `account`), SSE streaming, run polling, HTTPS enforcement, credential scrubbing, and typed Pydantic models.',
            ],
          ],
        },
      ],
    },
  ];
}
