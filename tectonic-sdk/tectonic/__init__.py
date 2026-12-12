"""Official Python SDK for the Tectonic Agentic AI Platform."""

from .client import AsyncTectonic, Tectonic
from .exceptions import (
    AuthenticationError,
    ConfigurationError,
    ConnectionError,
    ModuleInvocationError,
    NotFoundError,
    PermissionError,
    PlanLockedError,
    RateLimitError,
    ServerError,
    TectonicError,
    TimeoutError,
    ValidationError,
)

__version__ = "0.1.0"

__all__ = [
    "__version__",
    "Tectonic",
    "AsyncTectonic",
    "TectonicError",
    "ConfigurationError",
    "AuthenticationError",
    "PermissionError",
    "PlanLockedError",
    "NotFoundError",
    "ValidationError",
    "RateLimitError",
    "ServerError",
    "ConnectionError",
    "TimeoutError",
    "ModuleInvocationError",
]
