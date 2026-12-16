import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fixture } from "./fixture.mjs";
test("未実施、保留、修正、再検査、中断、承認後の変更", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空/";
  const work = base + "work/demo/v1/";
  const root = work + "reviews/";
  const read = (file) => JSON.parse(readFileSync(file));
  const put = (file, data) => writeFileSync(file, JSON.stringify(data));
  function run(expected) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("run.mjs", import.meta.url)), "架空"],
      { cwd, encoding: "utf8" },
    );
    assert.match(result.stdout + result.stderr, expected);
    assert.doesNotMatch(result.stdout + result.stderr, /寒さ/);
    assert.equal(
      existsSync(base + "review-ready.json"),
      expected.source === "登録可",
    );
  }
  run(/機械検証済み/);
  const status = () => read(root + "status.json");
  const dir = cwd + "/" + status().dir + "/";
  const progress = () => read(dir + "progress.json");
  const finding = {
    id: "A1",
    target: "n0",
    severity: "critical",
    finding: "否定",
    blocks: ["c0.s01.p01.b01"],
    evidence: "寒さ",
    fix: "戻す",
    retest: "原文と照合",
  };
  function fill(retest = false) {
    for (const j of progress().tasks.filter((j) => !j.output)) {
      const row = {
        ...j,
        model: "fixture",
        cli: j.role === "extract" ? "codex" : j.role,
        version: "1",
        proof: "fixture",
        session: j.input,
        completed: true,
        sourceChecked: true,
        mainArgumentsChecked: true,
        unchecked: [],
        summary: "架空",
        claims: Object.fromEntries(j.blocks.map((b) => [b, "抽出"])),
        answers: ["1", "2", "3", "4"],
        grades: Array(4).fill("正確"),
        misattributed: 0,
        findings:
          j.role === "codex" && j.chapter === "c0" && !retest ? [finding] : [],
      };
      if (retest && j.chapter === "cross")
        row.retests = [
          { id: "A1", passed: true, method: "原文照合", result: "一致" },
        ];
      put(dir + j.file, row);
    }
  }
  fill();
  run(/独立レビュー実施中/);
  const job = progress().tasks.at(-1);
  fill();
  const saved = read(dir + job.file);
  put(dir + job.file, { ...saved, ids: [] });
  run(/保留/);
  put(dir + job.file, saved);
  run(/修正・再検査待ち/);
  const first = dir + "r0/";
  const decision = {
    key: status().key,
    editor: "editor",
    rationale: "原文",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [{ id: "A1", severity: "critical", action: "hold", reason: "不明" }],
  };
  put(first + "decision.json", decision);
  run(/保留/);
  const book = read(work + "book.json");
  book.nodes[0].title = "耐寒性";
  const coverage = readFileSync(work + "coverage.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  decision.next = { book, coverage };
  Object.assign(decision.items[0], {
    action: "accept",
    diff: "見出し",
    affected: ["n0", "n1", "e"],
  });
  put(first + "decision.json", decision);
  run(/独立レビュー実施中/);
  assert.ok(
    progress()
      .tasks.filter((t) => t.output)
      .every((t) => t.role === "extract"),
  );
  fill(true);
  run(/独立レビュー実施中/);
  const retry = progress().tasks.find(
    (j) => j.chapter === "cross" && j.role === "reader",
  );
  fill(true);
  const good = read(dir + retry.file);
  put(dir + retry.file, { ...good, retests: [] });
  run(/保留/);
  put(dir + retry.file, good);
  run(/修正・再検査待ち/);
  delete decision.next;
  decision.items = [];
  decision.key = status().key;
  put(dir + "r1/decision.json", decision);
  run(/保留/);
  const service = {
    available: true,
    authorized: true,
    destination: "local",
    version: "1",
  };
  const roster = { codex: service, claude: service, antigravity: service };
  put(dir + "availability.json", {
    ...roster,
    claude: { ...service, available: false },
  });
  run(/保留/);
  put(dir + "availability.json", roster);
  run(/登録可/);
  assert.equal(read(root + "approval.json").findings[0].state, "resolved");
  assert.notDeepEqual(book, read(work + "book.json"));
  run(/登録可/);
  put(dir + retry.file, { ...good, summary: "変更" });
  run(/保留/);
  put(dir + retry.file, good);
  run(/登録可/);
  const edited = dir + "r1/book.json";
  put(edited, read(work + "book.json"));
  run(/保留/);
  assert.ok(!existsSync(root + "approval.json"));
});
