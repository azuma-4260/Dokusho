"""Run one Dokusho issue per Codex thread."""

import argparse
import fcntl
import itertools
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "azuma-4260/Dokusho"


USAGE_LIMIT = re.compile(r"usage[_ ]limit(?:[_ ]reached)?|usage_limit_exceeded", re.IGNORECASE)


def run_hit_usage_limit(prompt):
    with tempfile.TemporaryDirectory() as temp:
        report = Path(temp) / "result"
        with subprocess.Popen(
            [
                "codex",
                "exec",
                "--model",
                "gpt-6.3-astra",
                "-c",
                'model_reasoning_effort="low"',
                "--approve-for-me",
                "--worktree",
                "-C",
                ROOT,
                "--output-last-message",
                report,
                prompt,
            ],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
        ) as process:
            limit_error = False
            for line in process.stderr:
                sys.stderr.write(line)
                if line.startswith("ERROR:"):
                    limit_error = bool(USAGE_LIMIT.search(line))
            status = process.wait()
        last_line = report.read_text().strip().splitlines()[-1:] if report.exists() else []
        if last_line == ["RATE_LIMIT"] or (status and limit_error):
            return True
        if status:
            raise subprocess.CalledProcessError(status, process.args)
        if not report.exists():
            raise RuntimeError("Codex の実行結果ファイルがありません。")
        return False


def run_rounds(watch):
    for _ in itertools.count():
        lines = subprocess.check_output(
            [sys.executable, ROOT / "scripts/issue-candidates.py"], text=True
        ).splitlines()
        for line in lines:
            number = re.match(r"#(\d+) ", line).group(1)
            print(f"新しいスレッドで #{number} を確認します。", flush=True)
            prompt = f"""$poteto-mode {REPO} の Issue #{number} だけを担当してください。
まず GitHub の最新の依存関係、既存PR、ブランチ、進行中の作業を確認してください。
同じ作業が進行中なら重複着手を避けて終了してください。中断した自分の作業は引き継いでください。
新規実装は最新のリモート既定ブランチから始め、無関係なローカルコミットを含めないでください。
実装、試験、PR、CI確認、マージ、Issueの完了確認まで進めてください。保護ルールを尊重してください。
人の作業が必要なら理由を報告して終了してください。利用上限で継続できないときは最後の行に RATE_LIMIT と書いて終了してください。
再開に必要な進捗は作業ブランチとPRに残してください。別のIssueには着手しないでください。"""
            while run_hit_usage_limit(prompt):
                print(f"Codex の利用上限に達しました。15分後に Issue #{number} を再確認します。", flush=True)
                time.sleep(15 * 60)
            if not watch:
                return
            state = subprocess.check_output(
                [
                    "gh",
                    "issue",
                    "view",
                    number,
                    "--repo",
                    REPO,
                    "--json",
                    "state,stateReason",
                    "--jq",
                    '.state + "/" + (.stateReason // "")',
                ],
                text=True,
            ).strip()
            if state == "CLOSED/COMPLETED":
                break
        else:
            if not watch:
                print("着手候補はありません。")
                return
            print("次の確認まで1時間待ちます。", flush=True)
            time.sleep(3600)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--watch", action="store_true", help="終了まで繰り返し監視する")
    args = parser.parse_args()
    common = subprocess.check_output(
        ["git", "-C", ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"],
        text=True,
    ).strip()
    with (Path(common) / "dokusho-issue-runner.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("同じリポジトリの監視がすでに動いています。")
        run_rounds(args.watch)
