"""Print open issues whose prerequisites listed in the Dokusho template are complete."""

import json
import re
import subprocess


def candidates(pages):
    issues = {
        issue["number"]: issue
        for page in pages
        for issue in page
        if "pull_request" not in issue
    }
    for number, issue in sorted(issues.items()):
        if issue["state"] != "open":
            continue
        match = re.search(
            r"^## 先に完了するIssue[ \t]*\n(.*?)(?=^## |\Z)",
            (issue["body"] or "").replace("\r\n", "\n"),
            re.MULTILINE | re.DOTALL,
        )
        section = match.group(1).strip() if match else ""
        if section != "なし" and not re.fullmatch(r"#\d+(?:\s*[、,]\s*#\d+)*", section):
            continue
        dependencies = [issues.get(int(n), {}) for n in re.findall(r"#(\d+)", section)]
        if all(
            dep.get("state") == "closed" and dep.get("state_reason") == "completed"
            for dep in dependencies
        ):
            yield number, issue["title"]


if __name__ == "__main__":
    data = subprocess.check_output(
        [
            "gh",
            "api",
            "--paginate",
            "--slurp",
            "repos/azuma-4260/Dokusho/issues?state=all&per_page=100",
        ]
    )
    for number, title in candidates(json.loads(data)):
        print(f"#{number} {title}")
