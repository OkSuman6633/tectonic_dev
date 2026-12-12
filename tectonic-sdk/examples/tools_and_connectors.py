"""Tool Orchestration, Web Search, Guardrails, and External Connectors example."""

import os
from tectonic import Tectonic


def main() -> None:
    with Tectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "http://127.0.0.1:8000"),
    ) as client:
        # 1. Tool Orchestration
        tools = client.tools.list()
        print("Registered runtime tools:", [t["tool"] for t in tools])

        calc = client.tools.call("calculate", {"expression": "(42 * 12) + 8"})
        print("Tool output:", calc)

        # 2. Guardrails
        screened = client.guardrails.check_input("Contact me at founder@example.com for details.")
        print("Guardrail decision:", screened["decision"], "safe text:", screened["text"])

        # 3. Connectors catalog & active connections
        catalog = client.connectors.catalog()
        print("Available connectors:", [c.get("name") for c in catalog])
        print("Active connections:", client.connectors.connections())


if __name__ == "__main__":
    main()
