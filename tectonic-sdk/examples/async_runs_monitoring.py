"""Async background run submission, status polling, and monitoring example."""

import asyncio
import os
from tectonic import AsyncTectonic


async def main() -> None:
    async with AsyncTectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "http://127.0.0.1:8000"),
    ) as client:
        # Start a background run
        run = await client.runs.create(
            target="social_media_content_ideation",
            task="Produce 3 LinkedIn post outlines on multi-agent observability.",
            session_id="async-monitor-1",
        )
        print("Submitted run:", run.id, "status:", run.status)

        # Poll until completion
        finished = await client.runs.wait(run.id, poll_interval=0.5, timeout=120.0)
        print("Finished status:", finished.status, "duration_ms:", finished.duration_ms)
        if finished.reply:
            print("Reply:", finished.reply[:300])

        # Monitoring: recent runs, API key usage, FinOps, and Audit chain verification
        recent_runs = await client.runs.list(limit=10)
        print("Recent runs count:", len(recent_runs))

        usage = await client.keys.usage(limit=10)
        print("Total API requests:", usage.total_requests, "Avg latency (ms):", usage.avg_latency_ms)

        audit_check = await client.audit.verify()
        print("Audit chain verification:", audit_check)


if __name__ == "__main__":
    asyncio.run(main())
