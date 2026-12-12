"""Short-term memory, long-term memory, and Agentic RAG / Vector DB example."""

import os
from tectonic import Tectonic


def main() -> None:
    with Tectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "http://127.0.0.1:8000"),
    ) as client:
        # 1. Short-term session memory
        client.memory.short_term.append(
            "User prefers concise bulleted reports.",
            role="user",
            session_id="mem-demo-1",
            agent_id="social_media_content_ideation",
        )
        ctx = client.memory.short_term.get_context(
            session_id="mem-demo-1",
            agent_id="social_media_content_ideation",
        )
        print("Short-term messages:", len(ctx["messages"]))

        # 2. Long-term scoped memory
        stored = client.memory.long_term.remember(
            "Target audience is early-stage B2B SaaS founders.",
            memory_type="semantic",
            scope="social_media_content_ideation",
            agent_id="social_media_content_ideation",
        )
        print("Stored LTM item:", stored["item_id"])

        recalled = client.memory.long_term.recall(
            "Who is our target audience?",
            scope="social_media_content_ideation",
            agent_id="social_media_content_ideation",
        )
        print("Recalled LTM hits:", recalled["items"])

        # 3. Knowledge Base (Agentic RAG + Vector DB)
        doc = client.knowledge.ingest(
            title="Brand Tone Guide",
            text="Always use clear, practical language and cite empirical benchmarks.",
            namespace="shared",
        )
        print("Ingested chunks:", doc["chunks"])

        answer = client.knowledge.ask("How should our brand write?", namespaces=["shared"])
        print("RAG Answer:", answer["answer"], "Confidence:", answer["confidence"])


if __name__ == "__main__":
    main()
