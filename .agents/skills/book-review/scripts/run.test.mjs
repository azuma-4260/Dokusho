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
        checks: (j.watchItems ?? []).map((id) => ({
          id,
          verdict: "ok",
          block: "c0.s01.p01.b01",
          quoteRange: [0, 3],
          note: "原文照合済み",
        })),
        findings:
          j.role === "codex" &&
          j.stage === "detail" &&
          j.chapters?.includes("c0") &&
          !retest
            ? [finding]
            : [],
      };
      if (j.recheck)
        row.retests = j.recheck.map((id) => ({
          id,
          passed: true,
          method: "原文照合",
          result: "一致",
        }));
      put(dir + j.file, row);
    }
  }
  assert.ok(progress().tasks.every((j) => j.role === "extract"));
  fill();
  run(/独立レビュー実施中/);
  assert.ok(progress().tasks.some((j) => j.chapter === "skeleton" && j.role === "reading"));
  fill();
  run(/独立レビュー実施中/);
  fill();
  run(/独立レビュー実施中/);
  fill();
  run(/独立レビュー実施中/);
  const job = progress().tasks.at(-1);
  fill();
  const saved = read(dir + job.file);
  put(dir + job.file, { ...saved, ids: [] });
  run(/保留/);
  put(dir + job.file, {
    ...saved,
    checks: saved.checks.map((c) => ({ ...c, quoteRange: [0, 999] })),
  });
  run(/保留/);
  put(dir + job.file, { ...saved, unchecked: ["n0"] });
  run(/未解決事項による保留/);
  assert.ok(!existsSync(dir + job.file + ".sha256.json"));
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
  while (status().state === "独立レビュー実施中") {
    const retryCandidate = progress().tasks.find((j) => j.recheck && !j.output);
    fill(true);
    if (retryCandidate) {
      const good = read(dir + retryCandidate.file);
      put(dir + retryCandidate.file, { ...good, retests: [] });
      run(/保留/);
      put(dir + retryCandidate.file, good);
    }
    run(/独立レビュー実施中|修正・再検査待ち/);
  }
  const retry = progress().tasks.find((j) => j.recheck && j.role === "codex");
  const good = read(dir + retry.file);
  assert.equal(status().state, "修正・再検査待ち");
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
  const ledger = read(dir + "r1/completion-ledger.json");
  assert.equal(ledger.roles.codex.skeletonChecked, true);
  assert.equal(ledger.roles.codex.crossLightChecked, true);
  assert.equal(ledger.retests.A1.codex.passed, true);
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

test("Unit 3: 骨格レビューにmajor指摘がある間は詳細照合を開放せず、修正・再検査後に詳細照合へ進む", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空/";
  const work = base + "work/demo/v1/";
  const root = work + "reviews/";
  const read = (file) => JSON.parse(readFileSync(file));
  const put = (file, data) => writeFileSync(file, JSON.stringify(data));
  const run = () =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("run.mjs", import.meta.url)), "架空"],
      { cwd, encoding: "utf8" },
    );
  run();
  const status = () => read(root + "status.json");
  const dir = cwd + "/" + status().dir + "/";
  const progress = () => read(dir + "progress.json");
  const skFinding = {
    id: "SK1",
    target: "n0",
    severity: "major",
    finding: "最上位命題の表現不足",
    blocks: ["c0.s01.p01.b01"],
    evidence: "青い種は寒さに強い",
    fix: "見出しを明確化",
    retest: "骨格を再照合",
  };
  let emitSkeletonFinding = true;
  function fill() {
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
        checks: (j.watchItems ?? []).map((id) => ({
          id,
          verdict: "ok",
          block: "c0.s01.p01.b01",
          quoteRange: [0, 3],
          note: "照合済み",
        })),
        findings:
          emitSkeletonFinding && j.stage === "skeleton" && j.role === "codex"
            ? [skFinding]
            : [],
      };
      if (j.recheck)
        row.retests = j.recheck.map((id) => ({
          id,
          passed: true,
          method: "骨格再照合",
          result: "修正確認",
        }));
      put(dir + j.file, row);
    }
  }
  fill();
  run();
  fill();
  run();
  fill();
  run();
  assert.equal(status().state, "修正・再検査待ち");
  assert.equal(status().stage, "skeleton");
  assert.ok(!progress().tasks.some((j) => j.stage === "detail"));

  const book = read(work + "book.json");
  book.nodes[0].title = "耐寒性の種";
  const coverage = readFileSync(work + "coverage.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  put(dir + "r0/decision.json", {
    key: status().key,
    editor: "editor-sk",
    rationale: "骨格指摘を反映",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [
      {
        id: "SK1",
        severity: "major",
        action: "accept",
        reason: "見出し明確化",
        diff: "種 -> 耐寒性の種",
        affected: ["n0"],
      },
    ],
    next: { book, coverage },
  });
  emitSkeletonFinding = false;
  run();
  while (status().state !== "修正・再検査待ち") {
    fill();
    run();
  }
  assert.equal(status().stage, "detail");
  assert.ok(progress().tasks.some((j) => j.stage === "detail"));
  assert.ok(progress().tasks.some((j) => j.stage === "cross-light"));
  const service = {
    available: true,
    authorized: true,
    destination: "local",
    version: "1",
  };
  put(dir + "availability.json", {
    codex: service,
    claude: service,
    antigravity: service,
  });
  put(dir + "r1/decision.json", {
    key: status().key,
    editor: "editor-final",
    rationale: "指摘なし",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [],
  });
  run();
  assert.equal(status().state, "登録可");
  const ledger = read(dir + "r1/completion-ledger.json");
  assert.equal(ledger.retests.SK1.codex.passed, true);
  assert.equal(ledger.retests.SK1.claude.passed, true);
  assert.equal(ledger.retests.SK1.antigravity.passed, true);
});
