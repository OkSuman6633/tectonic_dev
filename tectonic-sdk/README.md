# Tectonic Python SDK (`tectonic-sdk`)

Official Python client library for the **Tectonic Agentic AI Platform**.

`tectonic-sdk` communicates exclusively with your deployed Tectonic backend over authenticated `/v1/*` HTTPS REST and SSE endpoints without bundling or exposing internal backend source code.

## Installation

```bash
pip install tectonic-sdk
```

Upgrade to the latest version:

```bash
pip install --upgrade tectonic-sdk
```

For local development from source:

```bash
pip install -e ./tectonic-sdk
```

## Quickstart

Configure your API key via environment variable (recommended):

```bash
export TECTONIC_API_KEY="tec_live_YOUR_API_KEY"
export TECTONIC_BASE_URL="https://your-tectonic-host"
```

```python
from tectonic import Tectonic

with Tectonic() as client:
    # Check connectivity and identity
    print(client.health())
    print(client.account.me())

    # Run any built-in or generated agent
    result = client.agents.run(
        agent_id="social_media_content_ideation",
        task="Generate 5 Instagram Reel ideas for a sustainable coffee brand.",
    )
    print(result.reply)
```

## Async Client

```python
import asyncio
from tectonic import AsyncTectonic

async def main():
    async with AsyncTectonic() as client:
        run = await client.runs.create(
            target="social_media_content_ideation",
            task="Analyze top short-form video hooks.",
        )
        finished = await client.runs.wait(run.id)
        print(finished.reply)

asyncio.run(main())
```

## Capabilities

- **Agents (`client.agents`)**: `list`, `get`, `discover`, `build`, `run`, `stream`, `chat`, `chat_stream`, `list_models`, `get_files`, `save_file`, `get_env`, `save_env`, `edit`, `undo_edit`, `edits`, `delete`.
- **Multi-Agent Workflows (`client.workflows`)**: `list`, `get`, `create`, `run`, `stream`, `run_step` (supporting ADK `LlmAgent`, `SequentialAgent`, `ParallelAgent`, and `LoopAgent` topologies).
- **Execution Runs & Monitoring (`client.runs`)**: `create`, `get`, `list`, `wait`, `stop`, `stop_session`.
- **Tools & Connectors (`client.tools`, `client.connectors`)**: Tool Orchestration (`list`, `health`, `call`), Web Search, and external data connectors (`catalog`, `connections`, `connect`, `disconnect`, `fetch_data`, `execute_action`, `notices`).
- **Memory & Knowledge (`client.memory`, `client.knowledge`)**: Short-term session buffer (`append`, `get_context`, `clear`), Long-term scoped memory (`remember`, `recall`, `share`, `forget`, `stats`), Agentic RAG (`ingest`, `list_documents`, `delete_document`, `retrieve`, `ask`, `recent`), and Vector DB (`vector_index`, `vector_search`, `vector_delete`, `vector_stats`).
- **Governance & Platform Modules (`client.guardrails`, `client.intent`, `client.prompts`, `client.finops`, `client.audit`, `client.images`, `client.modules`)**.
- **Keys, Conversations & Account (`client.keys`, `client.conversations`, `client.account`)**.

## Security Notes

- Never hardcode `tec_live_...` keys in source code; prefer `TECTONIC_API_KEY`.
- Non-local `base_url` values must use `https://` unless `allow_insecure_http=True` is explicitly set.
- API keys are masked in `repr()` and scrubbed from SDK error messages.

## Building & Publishing to PyPI

```bash
cd tectonic-sdk
python -m build
python -m twine check dist/*
python -m twine upload dist/*
```
