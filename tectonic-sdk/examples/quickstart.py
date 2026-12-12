"""Quickstart example: connect to Tectonic, discover agents, and run a task."""

import os
from tectonic import Tectonic


def main() -> None:
    client = Tectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "http://127.0.0.1:8000"),
    )

    with client:
        health = client.health()
        print("Server health:", health.status, "modules:", health.modules)

        me = client.account.me()
        print("Authenticated as:", me["user"]["username"], "via", me["auth_method"])

        catalog = client.agents.list()
        print("Available directory agents:", [a.id for a in catalog.directory])

        result = client.agents.run(
            agent_id="social_media_content_ideation",
            task="Generate 5 Instagram Reel ideas for a sustainable coffee brand.",
            session_id="quickstart-session-1",
        )
        print("Reply:\n", result.reply)
        print("Duration (ms):", result.duration_ms, "Trace steps:", len(result.trace))


if __name__ == "__main__":
    main()
