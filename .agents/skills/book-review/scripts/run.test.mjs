import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fixture } from "./fixture.mjs";

test("1回の独立レビュー後に修正を機械検証して登録可にし、承認後の改ざんを拒否する", (t) => {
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
  };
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
          note: "原文照合済み",
        })),
        findings:
          j.role === "codex" &&
          j.stage === "skeleton" &&
          j.chapter === "skeleton"
            ? [finding]
            : [],
      };
      put(dir + j.file, row);
    }
  }
  assert.ok(progress().tasks.every((j) => j.role === "extract"));
  fill();
  run(/独立レビュー実施中/);
  assert.ok(progress().tasks.every((j) => ["extract", "skeleton"].includes(j.stage)));
  assert.ok(progress().tasks.some((j) => j.role === "reading" && j.stage === "skeleton"));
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
  run(/修正待ち/);

  const first = dir + "r0/";
  const book = read(work + "book.json");
  book.nodes[0].title = "耐寒性";
  const coverage = readFileSync(work + "coverage.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  const decision = {
    key: status().key,
    editor: "editor",
    rationale: "原文",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [
      {
        id: "A1",
        severity: "critical",
        action: "accept",
        reason: "見出しを修正",
        diff: "見出し",
        affected: ["n0", "n1", "e"],
      },
    ],
    next: { book, coverage },
  };
  put(first + "decision.json", decision);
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
  assert.equal(read(base + "review-ready.json").round, status().round);
  assert.match(status().round, /\/r1$/);
  assert.notDeepEqual(book, read(work + "book.json"));
  run(/登録可/);

  put(dir + job.file, { ...saved, summary: "変更" });
  run(/保留/);
  put(dir + job.file, saved);
  run(/登録可/);

  const edited = dir + "r1/book.json";
  put(edited, read(work + "book.json"));
  run(/保留/);
  assert.ok(!existsSync(root + "approval.json"));
});

test("重大な指摘を未解決（hold/retain）やunresolved付きで残しても、理由と機械検証があれば登録可になる", (t) => {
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
  const majorFinding = {
    id: "M1",
    target: "n0",
    severity: "major",
    finding: "成立条件の解釈余地",
    blocks: ["c0.s01.p01.b01"],
    evidence: "青い種は寒さに強い",
    fix: "注記を追加",
  };
  const criticalFinding = {
    id: "C1",
    target: "n1",
    severity: "critical",
    finding: "用語の適用範囲",
    blocks: ["c1.s01.p01.b01"],
    evidence: "寒い畑",
    fix: "範囲を限定",
  };
  function fill() {
    for (const j of progress().tasks.filter((j) => !j.output)) {
      put(dir + j.file, {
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
          j.role === "codex" && j.stage === "skeleton" && j.chapter === "skeleton"
            ? [majorFinding, criticalFinding]
            : [],
      });
    }
  }
  for (let guard = 0; guard < 10 && status().state !== "修正待ち"; guard++) {
    fill();
    run();
  }
  assert.equal(status().state, "修正待ち");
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
  put(dir + "r0/decision.json", {
    key: status().key,
    editor: "editor-open",
    rationale: "原文と照合し、2件は判断を保留して記録する",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: ["次版で再検討する項目あり"],
    items: [
      {
        id: "M1",
        severity: "major",
        action: "retain",
        reason: "原著の表現を優先してそのまま残す",
      },
      {
        id: "C1",
        severity: "critical",
        action: "hold",
        reason: "後続の読解で確認する",
      },
    ],
  });
  const finalRun = run();
  assert.equal(finalRun.status, 0, finalRun.stdout + finalRun.stderr);
  assert.equal(status().state, "登録可");
  assert.match(status().round, /\/r0$/);
  const approval = read(root + "approval.json");
  assert.deepEqual(
    approval.findings.map((f) => [f.id, f.severity, f.state]),
    [
      ["M1", "major", "open"],
      ["C1", "critical", "open"],
    ],
  );
});
