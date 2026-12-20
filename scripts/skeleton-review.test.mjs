import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fixture } from "../.agents/skills/book-review/scripts/fixture.mjs";
import { save, sum } from "../.agents/skills/book-review/scripts/jobs.mjs";
import { digest } from "../.agents/skills/book-review/scripts/plan.mjs";
import { skeletonPlan } from "./review-evidence.mjs";

const cli = fileURLToPath(new URL("./book-review.mjs", import.meta.url));
const runner = fileURLToPath(new URL("../.agents/skills/book-review/scripts/run.mjs", import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

test("骨格の独立レビュー1回と修正で登録可の引き渡しを発行する", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空";
  const work = base + "/work/demo/v1";
  const run = (script, ...args) => spawnSync(process.execPath, [script, "架空", ...args], { cwd, encoding: "utf8" });
  assert.equal(JSON.parse(run(cli, "--estimate").stdout).calls, 6);
  const progressResult = () => {
    const status = read(work + "/reviews/status.json");
    const dir = cwd + "/" + status.dir;
    return { status, dir, tasks: read(dir + "/progress.json").tasks };
  };
  assert.equal(run(runner).status, 1);
  const { dir } = progressResult();
  const service = { available: true, authorized: true, version: "1", destination: "fixture" };
  save(dir + "/availability.json", { codex: service, claude: service, antigravity: service });
  const finding = { id: "test-finding", target: "n0", severity: "major", finding: "架空", blocks: ["c0.s01.p01.b01"], evidence: "架空", fix: "架空" };
  const fill = (task) => save(dir + "/" + task.file, {
    ...task, completed: true, model: "fixture", cli: task.role === "extract" ? "codex" : task.role,
    version: "1", proof: "fixture", session: task.input, summary: "架空",
    claims: Object.fromEntries(task.blocks.map(id => [id, "架空"])),
    answers: ["a","b","c","d"], sourceChecked: true, mainArgumentsChecked: true,
    unchecked: [], grades: Array(4).fill("正確"), misattributed: 0,
    checks: (task.watchItems ?? []).map(id=>({id,verdict:"ok",block:"c0.s01.p01.b01",quoteRange:[0,3],note:"架空"})),
    findings: task.role === "codex" ? [finding] : [],
  });
  for (const role of ["extract","reading"]) {
    const { tasks } = progressResult();
    for (const task of tasks.filter(task => task.role === role)) fill(task);
    assert.equal(run(runner).status, 1);
  }
  const { tasks } = progressResult();
  const reviews = tasks.filter(task => task.stage === "skeleton" && task.role !== "reading");
  assert.deepEqual(reviews.map(task=>task.role), ["codex","claude","antigravity","reader"]);
  assert.ok(tasks.every(task=>["extract","skeleton"].includes(task.stage)));
  for(const task of reviews.slice(0,-1))fill(task);
  assert.equal(run(runner).status,1);
  assert.ok(!existsSync(base + "/review-ready.json"));
  fill(reviews.at(-1));
  assert.match(run(runner).stdout,/修正待ち/);
  const { status } = progressResult();
  const book = read(work + "/book.json");
  book.nodes[0].title += "（修正）";
  const coverage = readFileSync(work + "/coverage.jsonl", "utf8").trim().split("\n").map(JSON.parse);
  save(dir + "/r0/decision.json", {
    key: status.key, editor: "fixture-editor", rationale: "原文を確認", sourceChecked: true,
    warningsChecked: true, mappingChecked: true, unresolved: [],
    items: [{ id: finding.id, severity: "major", action: "accept", reason: "原文を確認", diff: "見出しを修正", affected: ["n0"] }],
    next: { book, coverage },
  });
  const approved = run(runner);
  assert.equal(approved.status,0,approved.stderr);
  const ready = read(base + "/review-ready.json");
  assert.equal(ready.reviewScope,"skeleton");
  assert.deepEqual(read(cwd + "/" + ready.round + "/book.json"),book);
  assert.deepEqual(read(cwd + "/" + ready.approval).findings.map(row=>row.state),["resolved"]);
  assert.equal(run(runner).status,0);
});

test("同じ版の骨格レビューを封印と照合して再利用する", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = cwd + "/books/20261216_架空";
  const work = base + "/work/demo/v1";
  const seed = "a".repeat(64);
  const archive = work + "/reviews/" + seed;
  const service = { available: true, authorized: true, version: "1", destination: "fixture" };
  save(archive + "/availability.json", { codex: service, claude: service, antigravity: service });
  save(archive + "/r0/progress.json", { tasks: [] });
  for (const name of ["book.json", "blocks.jsonl", "coverage.jsonl"]) {
    copyFileSync(work + "/" + name, archive + "/r0/" + name);
  }
  writeFileSync(archive + "/proof.log", "fixture");
  const tasks = skeletonPlan(
    read(work + "/book.json"),
    readFileSync(work + "/blocks.jsonl", "utf8").trim().split("\n").map(JSON.parse),
    read(base + "/map.json").chapters.map(chapter => chapter.id),
  );
  const reports = ["extract", "reading", "codex", "claude", "antigravity", "reader"].flatMap(role =>
    tasks[role].map(task => {
      const input = digest([seed, role, task.chapter, task.key ?? task.blocks]);
      const file = role + "/" + task.chapter + "-" + input + ".json";
      const row = {
        ...task, input, session: input, model: "fixture", version: "1", proof: "proof.log",
        cli: ["extract", "reading", "reader"].includes(role) ? "codex" : role,
        completed: true, sourceChecked: true, mainArgumentsChecked: true, unchecked: [],
        summary: "架空", scopeHash: digest([task.ids.toSorted(), task.blocks.toSorted()]),
        claims: Object.fromEntries(task.blocks.map(id => [id, "架空"])),
        answers: ["a","b","c","d"], grades: Array(4).fill("正確"), misattributed: 0, findings: [],
        checks: (task.watchItems ?? []).map(id=>({id,verdict:"ok",block:"c0.s01.p01.b01",quoteRange:[0,3],note:"架空"})),
      };
      save(archive + "/" + file, row);
      const output = sum(archive + "/" + file);
      save(archive + "/" + file + ".sha256.json", { output });
      return { ...task, role, input, file, output };
    }),
  );
  save(archive + "/r0/progress.json", { tasks: reports });
  const run = () => spawnSync(process.execPath, [cli, "架空", "--reuse-skeleton", seed], { cwd, encoding: "utf8" });
  const changedPath = archive + "/" + reports.at(-1).file;
  const original = readFileSync(changedPath);
  writeFileSync(changedPath, Buffer.concat([original, Buffer.from(" ")]));
  assert.equal(run().status, 1);
  assert.equal(read(work + "/reviews/status.json").done, 0);
  writeFileSync(changedPath, original);
  const reused = run();
  assert.equal(reused.status, 0, reused.stderr);
  assert.match(reused.stdout, /骨格の記録を再利用 6/);
  const status = read(work + "/reviews/status.json");
  assert.equal(status.state, "修正待ち");
  const dir = cwd + "/" + status.dir;
  const progress = read(dir + "/progress.json");
  const importedReader = read(dir + "/" + progress.tasks.find(task => task.role === "reader").file);
  assert.equal(importedReader.reusedFromSkeleton.output, reports.at(-1).output);
  assert.match(run().stdout, /骨格の記録を再利用 0/);
});
