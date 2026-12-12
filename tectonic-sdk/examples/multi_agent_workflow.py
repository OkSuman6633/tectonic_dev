"""Multi-agent workflow topology inspection, streaming, and step execution."""

import os
from tectonic import Tectonic


def main() -> None:
    with Tectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "http://127.0.0.1:8000"),
    ) as client:
        workflows = client.workflows.list()
        print("Workflows:", [f"{w.id} ({w.agent_type}, {w.agent_count} agents)" for w in workflows])

        wf_id = workflows[0].id
        detail = client.workflows.get(wf_id)
        print("Sub-agents:", [sub.id for sub in detail.sub_agents])

        # Stream trace steps + final response from the multi-agent workflow
        for event in client.workflows.stream(
            wf_id,
            task="Analyze Q4 content themes and propose 3 high-retention hooks.",
            session_id="wf-stream-01",
        ):
            if event.event == "trace":
                print(" -> trace:", event.data)
            elif event.event == "final":
                print("Final reply:", event.data.get("reply", "")[:300])

        # Run a single specialist sub-agent inside the workflow directly
        if detail.sub_agents:
            step_name = detail.sub_agents[0].dir or detail.sub_agents[0].name
            step_res = client.workflows.run_step(
                wf_id,
                step=step_name,
                task="Summarize the top 3 competitor patterns.",
            )
            print("Specialist reply:", step_res.reply[:300])


if __name__ == "__main__":
    main()
