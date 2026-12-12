"""Error handling and security patterns for the Tectonic Python SDK."""

import os
from tectonic import (
    AuthenticationError,
    ConfigurationError,
    ModuleInvocationError,
    NotFoundError,
    PermissionError,
    PlanLockedError,
    RateLimitError,
    Tectonic,
    TectonicError,
)


def main() -> None:
    # 1. Production HTTPS enforcement
    try:
        Tectonic(api_key="tec_live_example", base_url="http://prod.example.com")
    except ConfigurationError as exc:
        print("Blocked insecure non-local HTTP URL:", exc)

    client = Tectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "http://127.0.0.1:8000"),
    )

    with client:
        try:
            client.agents.get("nonexistent_agent")
        except NotFoundError as exc:
            print("404 NotFoundError:", exc, "request_id:", exc.request_id)
        except RateLimitError as exc:
            print(f"429 Rate limit hit! Retry after {exc.retry_after}s (limit={exc.limit})")
        except PlanLockedError as exc:
            print("Feature locked on current plan:", exc)
        except PermissionError as exc:
            print("Scope or allowed_agents restriction:", exc)
        except AuthenticationError as exc:
            print("Invalid or revoked API key:", exc)
        except ModuleInvocationError as exc:
            print(f"Module {exc.module}.{exc.operation} returned error:", exc)
        except TectonicError as exc:
            print("Unexpected Tectonic error:", exc)


if __name__ == "__main__":
    main()
