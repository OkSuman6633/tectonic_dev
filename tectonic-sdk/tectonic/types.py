"""Typed Pydantic response and request models for the Tectonic Python SDK."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class TectonicModel(BaseModel):
    """Base model preserving forward-compatible server fields."""

    model_config = ConfigDict(extra="allow", populate_by_name=True)

    def to_dict(self) -> dict[str, Any]:
        return self.model_dump(mode="python")


class HealthStatus(TectonicModel):
    status: str
    api_version: str | None = None
    auth_enabled: bool | None = None
    runtime: bool | None = None
    modules: int | None = None


class TraceStep(TectonicModel):
    type: str
    agent: str = ""
    name: str | None = None
    args: str | None = None
    status: str | None = None
    detail: str | None = None
    nested: bool | None = None


class GeneratedImageRef(TectonicModel):
    id: str
    url: str
    mime_type: str | None = Field(default=None, alias="mimeType")


class ChatAttachment(TectonicModel):
    name: str
    mime_type: str = Field(default="application/octet-stream", alias="mimeType")
    data: str


class AgentSummary(TectonicModel):
    name: str
    app_name: str | None = Field(default=None, alias="appName")
    path: str | None = None
    files: list[str] = Field(default_factory=list)
    prompt_preview: str = Field(default="", alias="promptPreview")
    has_agent_py: bool = Field(default=True, alias="hasAgentPy")
    last_modified: str | None = Field(default=None, alias="lastModified")


class DirectoryAgent(TectonicModel):
    id: str
    name: str
    kind: str
    project: str | None = None
    parent: str | None = None
    depth: int = 0
    agent_type: str = "LlmAgent"
    description: str = ""
    tools: list[str] = Field(default_factory=list)
    children: list[str] = Field(default_factory=list)
    app_name: str | None = None
    deletable: bool = False


class AgentListResponse(TectonicModel):
    agents: list[AgentSummary] = Field(default_factory=list)
    directory: list[DirectoryAgent] = Field(default_factory=list)


class AgentInspectResponse(TectonicModel):
    agent: DirectoryAgent
    sub_agents: list[DirectoryAgent] = Field(default_factory=list)


class AgentDiscoveryMatch(TectonicModel):
    id: str
    name: str
    kind: str
    score: float
    description: str = ""
    tools: list[str] = Field(default_factory=list)


class AgentDiscoveryResult(TectonicModel):
    query: str
    route: Literal["existing", "none"] | str = "none"
    best: AgentDiscoveryMatch | None = None
    matches: list[AgentDiscoveryMatch] = Field(default_factory=list)
    min_score: float = 0.2


class AgentRunResult(TectonicModel):
    status: str
    target: str
    agent: str = ""
    kind: str = "agent"
    project: str | None = None
    reply: str = ""
    trace: list[TraceStep] = Field(default_factory=list)
    images: list[GeneratedImageRef] = Field(default_factory=list)
    session_id: str | None = None
    run_id: str | None = None
    duration_ms: int = 0


class AgentEditFile(TectonicModel):
    path: str
    status: str
    added: int = 0
    removed: int = 0
    diff: str | None = None


class AgentEditResult(TectonicModel):
    status: str
    project: str
    target: str
    agent: str = ""
    app_name: str | None = None
    edit_id: str | None = None
    summary: str | None = None
    reply: str | None = None
    error: str | None = None
    problems: list[str] = Field(default_factory=list)
    rolled_back: bool = False
    files: list[AgentEditFile] = Field(default_factory=list)
    duration_ms: int = 0


class AgentUndoResult(TectonicModel):
    status: str
    project: str
    target: str
    undone: str
    request: str = ""
    files: list[AgentEditFile] = Field(default_factory=list)


class AgentEditHistoryItem(TectonicModel):
    id: str
    target: str | None = None
    request: str = ""
    summary: str = ""
    created_at: str | None = None
    files: list[str] = Field(default_factory=list)


class AgentEditHistory(TectonicModel):
    status: str = "success"
    project: str
    edits: list[AgentEditHistoryItem] = Field(default_factory=list)
    editing: bool = False
    last_attempt: dict[str, Any] | None = None


class AgentEnvConfig(TectonicModel):
    agent_name: str = Field(alias="agentName")
    has_key: bool = Field(alias="hasKey")
    api_key: str = Field(default="", alias="apiKey")
    model: str = "gemini-3.6-flash"
    agent_env_exists: bool = Field(default=False, alias="agentEnvExists")
    env_path: str = Field(default="", alias="envPath")


class WorkflowSummary(TectonicModel):
    id: str
    name: str
    agent_type: str = "LlmAgent"
    description: str = ""
    app_name: str | None = None
    tools: list[str] = Field(default_factory=list)
    agent_count: int = 0
    agents: list[DirectoryAgent] = Field(default_factory=list)
    sub_agents: list[DirectoryAgent] = Field(default_factory=list)


class RunRecord(TectonicModel):
    id: str
    run_id: str | None = None
    user_id: str | None = None
    target: str
    kind: str = "agent"
    session_id: str | None = None
    status: Literal["queued", "running", "completed", "failed", "cancelled"] | str
    input_preview: str = ""
    reply: str | None = None
    trace: list[TraceStep] = Field(default_factory=list)
    images: list[GeneratedImageRef] = Field(default_factory=list)
    error: str | None = None
    duration_ms: int = 0
    created_at: float | None = None
    started_at: float | None = None
    finished_at: float | None = None


class StreamEvent(TectonicModel):
    event: str
    data: dict[str, Any] = Field(default_factory=dict)


class ModelDescriptor(TectonicModel):
    id: str
    object: str = "model"
    created: int = 0
    owned_by: str = ""
    description: str = ""
    app_name: str | None = None
    tools: list[str] = Field(default_factory=list)


class ChatCompletionMessage(TectonicModel):
    role: str = "assistant"
    content: str = ""


class ChatCompletionChoice(TectonicModel):
    index: int = 0
    message: ChatCompletionMessage
    finish_reason: str | None = "stop"


class ChatCompletionResponse(TectonicModel):
    id: str
    object: str = "chat.completion"
    created: int = 0
    model: str = ""
    choices: list[ChatCompletionChoice] = Field(default_factory=list)
    usage: dict[str, Any] = Field(default_factory=dict)
    tectonic: dict[str, Any] = Field(default_factory=dict)


class ModuleDescriptor(TectonicModel):
    module: str
    label: str = ""
    description: str = ""
    category: str = ""
    state: str = "idle"
    operations: list[dict[str, Any]] = Field(default_factory=list)


class ModuleResult(TectonicModel):
    status: str
    module: str
    operation: str
    call_id: str = ""
    duration_ms: float = 0.0
    data: Any = None
    error: str | None = None


class ApiKeyRecord(TectonicModel):
    id: str
    user_id: str
    name: str
    key_prefix: str
    scopes: list[str] = Field(default_factory=list)
    allowed_agents: list[str] = Field(default_factory=list)
    rate_limit_rpm: int | None = None
    effective_rpm: int = 60
    status: str = "active"
    expires_at: float | None = None
    last_used_at: float | None = None
    last_used_ip: str | None = None
    total_requests: int = 0
    total_tokens: int = 0
    created_at: float | None = None
    updated_at: float | None = None
    revoked_at: float | None = None


class ApiKeyCreateResponse(TectonicModel):
    key: str
    api_key: ApiKeyRecord
    rotated_from: ApiKeyRecord | None = None
    grace_seconds: int | None = None


class ApiKeyListResponse(TectonicModel):
    keys: list[ApiKeyRecord] = Field(default_factory=list)
    scopes: list[str] = Field(default_factory=list)
    presets: dict[str, list[str]] = Field(default_factory=dict)
    plan_default_rpm: int = 60


class ApiUsageSummary(TectonicModel):
    total_requests: int = 0
    logged_requests: int = 0
    error_requests: int = 0
    avg_latency_ms: float = 0.0
    total_tokens: int = 0
    top_endpoints: list[dict[str, Any]] = Field(default_factory=list)
    recent: list[dict[str, Any]] = Field(default_factory=list)


class ConversationSummary(TectonicModel):
    id: str
    title: str
    builder_session_id: str | None = Field(default=None, alias="builderSessionId")
    chat_target: str | None = Field(default=None, alias="chatTarget")
    message_count: int = Field(default=0, alias="messageCount")
    user_message_count: int = Field(default=0, alias="userMessageCount")
    agent_count: int = Field(default=0, alias="agentCount")
    module_count: int = Field(default=0, alias="moduleCount")
    preview: str = ""
    created_at: float | None = Field(default=None, alias="createdAt")
    updated_at: float | None = Field(default=None, alias="updatedAt")


class ConversationRecord(ConversationSummary):
    messages: list[dict[str, Any]] = Field(default_factory=list)
    spec: dict[str, Any] = Field(default_factory=dict)
    journey: dict[str, Any] | None = None
    decision_group: dict[str, Any] | None = Field(default=None, alias="decisionGroup")
    telemetry: dict[str, Any] = Field(default_factory=dict)
