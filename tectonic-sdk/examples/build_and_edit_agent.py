"""Build, inspect, edit, and roll back a Tectonic agent project."""

import os
from tectonic import Tectonic


def main() -> None:
    with Tectonic(
        api_key=os.environ["TECTONIC_API_KEY"],
        base_url=os.getenv("TECTONIC_BASE_URL", "http://127.0.0.1:8000"),
    ) as client:
        # 1. Start or continue a build via the Agent Builder
        build_res = client.agents.build(
            prompt="Create a concise FAQ assistant agent that answers product questions.",
            session_id="build-faq-01",
        )
        print("Builder reply:", build_res.reply)

        # 2. List generated projects & inspect code files
        projects = client.agents.list().agents
        if not projects:
            print("No generated projects yet.")
            return

        project_name = projects[0].name
        files = client.agents.get_files(project_name)
        print(f"Files in {project_name}:", sorted(files.keys()))

        # 3. Apply a conversational code edit with automatic verification
        edit = client.agents.edit(
            project_name,
            "Make the agent respond in bullet points with a friendly closing line.",
        )
        print("Edit status:", edit.status, "summary:", edit.summary)

        # 4. Inspect edit history (and optionally undo)
        history = client.agents.edits(project_name)
        print("Recorded edits:", len(history.edits))


if __name__ == "__main__":
    main()
