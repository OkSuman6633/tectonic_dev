"""Top-level Tectonic synchronous and asynchronous client classes."""

from __future__ import annotations

from typing import Any

import httpx

from ._transport import AsyncTransport, AuthHeaderStyle, SyncTransport
from .account import (
    AccountResource,
    AsyncAccountResource,
    AsyncConversationsResource,
    ConversationsResource,
)
from .agents import AgentsResource, AsyncAgentsResource
from .connectors import AsyncConnectorsResource, ConnectorsResource
from .keys import AsyncKeysResource, KeysResource
from .knowledge import AsyncKnowledgeResource, KnowledgeResource
from .memory import AsyncMemoryResource, MemoryResource
from .modules import (
    AsyncAuditResource,
    AsyncFinOpsResource,
    AsyncGuardrailsResource,
    AsyncImagesResource,
    AsyncIntentResource,
    AsyncModulesResource,
    AsyncPromptOpsResource,
    AuditResource,
    FinOpsResource,
    GuardrailsResource,
    ImagesResource,
    IntentResource,
    ModulesResource,
    PromptOpsResource,
)
from .runs import AsyncRunsResource, RunsResource
from .tools import AsyncToolsResource, ToolsResource
from .types import ApiKeyCreateResponse, HealthStatus
from .workflows import AsyncWorkflowsResource, WorkflowsResource


class Tectonic:
    """Synchronous client for the Tectonic Agentic AI Platform.

    Example:
        >>> from tectonic import Tectonic
        >>> client = Tectonic(api_key="tec_live_...", base_url="https://your-tectonic-host")
        >>> result = client.agents.run("social_media_content_ideation", "Generate 5 launch ideas")
        >>> print(result.reply)
    """

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str | None = None,
        timeout: float = 120.0,
        max_retries: int = 2,
        auth_header: AuthHeaderStyle = "bearer",
        allow_insecure_http: bool = False,
        http_client: httpx.Client | None = None,
    ) -> None:
        self._transport = SyncTransport(
            api_key=api_key,
            base_url=base_url,
            timeout=timeout,
            max_retries=max_retries,
            auth_header=auth_header,
            allow_insecure_http=allow_insecure_http,
            require_api_key=True,
            http_client=http_client,
        )
        self.agents = AgentsResource(self._transport)
        self.workflows = WorkflowsResource(self._transport)
        self.runs = RunsResource(self._transport)
        self.tools = ToolsResource(self._transport)
        self.connectors = ConnectorsResource(self._transport)
        self.memory = MemoryResource(self._transport)
        self.knowledge = KnowledgeResource(self._transport)
        self.modules = ModulesResource(self._transport)
        self.guardrails = GuardrailsResource(self._transport)
        self.intent = IntentResource(self._transport)
        self.prompts = PromptOpsResource(self._transport)
        self.finops = FinOpsResource(self._transport)
        self.audit = AuditResource(self._transport)
        self.images = ImagesResource(self._transport)
        self.conversations = ConversationsResource(self._transport)
        self.keys = KeysResource(self._transport)
        self.account = AccountResource(self._transport)

    @classmethod
    def create_api_key(
        cls,
        *,
        username: str,
        password: str,
        name: str = "Python SDK Key",
        base_url: str | None = None,
        scopes: list[str] | None = None,
        preset: str | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: int | None = None,
        expires_in_days: int | None = None,
        allow_insecure_http: bool = False,
        http_client: httpx.Client | None = None,
    ) -> ApiKeyCreateResponse:
        """Mint a new ``tec_live_`` API key using account credentials (without a prior API key)."""
        transport = SyncTransport(
            api_key=None,
            base_url=base_url,
            allow_insecure_http=allow_insecure_http,
            require_api_key=False,
            http_client=http_client,
        )
        try:
            return KeysResource(transport).create(
                username=username,
                password=password,
                name=name,
                scopes=scopes,
                preset=preset,
                allowed_agents=allowed_agents,
                rate_limit_rpm=rate_limit_rpm,
                expires_in_days=expires_in_days,
            )
        finally:
            transport.close()

    def health(self) -> HealthStatus:
        """Check backend health and runtime availability."""
        return self.account.health()

    def close(self) -> None:
        self._transport.close()

    def __enter__(self) -> "Tectonic":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    def __repr__(self) -> str:
        return f"Tectonic({self._transport!r})"


class AsyncTectonic:
    """Asynchronous client for the Tectonic Agentic AI Platform."""

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str | None = None,
        timeout: float = 120.0,
        max_retries: int = 2,
        auth_header: AuthHeaderStyle = "bearer",
        allow_insecure_http: bool = False,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._transport = AsyncTransport(
            api_key=api_key,
            base_url=base_url,
            timeout=timeout,
            max_retries=max_retries,
            auth_header=auth_header,
            allow_insecure_http=allow_insecure_http,
            require_api_key=True,
            http_client=http_client,
        )
        self.agents = AsyncAgentsResource(self._transport)
        self.workflows = AsyncWorkflowsResource(self._transport)
        self.runs = AsyncRunsResource(self._transport)
        self.tools = AsyncToolsResource(self._transport)
        self.connectors = AsyncConnectorsResource(self._transport)
        self.memory = AsyncMemoryResource(self._transport)
        self.knowledge = AsyncKnowledgeResource(self._transport)
        self.modules = AsyncModulesResource(self._transport)
        self.guardrails = AsyncGuardrailsResource(self._transport)
        self.intent = AsyncIntentResource(self._transport)
        self.prompts = AsyncPromptOpsResource(self._transport)
        self.finops = AsyncFinOpsResource(self._transport)
        self.audit = AsyncAuditResource(self._transport)
        self.images = AsyncImagesResource(self._transport)
        self.conversations = AsyncConversationsResource(self._transport)
        self.keys = AsyncKeysResource(self._transport)
        self.account = AsyncAccountResource(self._transport)

    @classmethod
    async def create_api_key(
        cls,
        *,
        username: str,
        password: str,
        name: str = "Python SDK Key",
        base_url: str | None = None,
        scopes: list[str] | None = None,
        preset: str | None = None,
        allowed_agents: list[str] | None = None,
        rate_limit_rpm: int | None = None,
        expires_in_days: int | None = None,
        allow_insecure_http: bool = False,
        http_client: httpx.AsyncClient | None = None,
    ) -> ApiKeyCreateResponse:
        """Mint a new ``tec_live_`` API key asynchronously using account credentials."""
        transport = AsyncTransport(
            api_key=None,
            base_url=base_url,
            allow_insecure_http=allow_insecure_http,
            require_api_key=False,
            http_client=http_client,
        )
        try:
            return await AsyncKeysResource(transport).create(
                username=username,
                password=password,
                name=name,
                scopes=scopes,
                preset=preset,
                allowed_agents=allowed_agents,
                rate_limit_rpm=rate_limit_rpm,
                expires_in_days=expires_in_days,
            )
        finally:
            await transport.aclose()

    async def health(self) -> HealthStatus:
        """Check backend health and runtime availability."""
        return await self.account.health()

    async def aclose(self) -> None:
        await self._transport.aclose()

    async def __aenter__(self) -> "AsyncTectonic":
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.aclose()

    def __repr__(self) -> str:
        return f"AsyncTectonic({self._transport!r})"
