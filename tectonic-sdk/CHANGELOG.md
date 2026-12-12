# Changelog

All notable changes to `tectonic-sdk` will be documented in this file.

## [0.1.0] - 2026-12-10

### Added
- Initial release of `tectonic-sdk` (`import tectonic`) with synchronous `Tectonic` and asynchronous `AsyncTectonic` clients.
- Full `/v1/*` client resources:
  - `agents` (discovery, inspection, build, execution, SSE streaming, OpenAI-compatible chat, files/env R/W, conversational editing & undo, deletion).
  - `workflows` (multi-agent topology inspection, workflow & sub-agent step execution, SSE streaming).
  - `runs` (async background execution submission, polling via `wait()`, run listing, per-run & session cancellation).
  - `tools` & `connectors` (Tool Orchestration, Web Search, External Connectors).
  - `memory` & `knowledge` (Short-Term Memory, Long-Term Memory with agent/session scoping, Agentic RAG, Vector DB).
  - `guardrails`, `intent`, `prompts` (PromptOps), `finops`, `audit`, `images`, `modules`, `conversations`, `keys`, and `account`.
- Typed Pydantic response models (`tectonic.types`) and structured exception hierarchy (`tectonic.exceptions`).
- Security safeguards: HTTPS enforcement for non-local hosts, automatic API key masking in `repr()` and error messages, `Retry-After` aware retries.
