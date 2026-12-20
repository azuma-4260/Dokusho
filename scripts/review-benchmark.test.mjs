import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  plan,
  computeImpact,
} from "../.agents/skills/book-review/scripts/plan.mjs";
import { leanPlan, estimate } from "./review-evidence.mjs";
import {
  createDefectFixture,
  BASELINE_METRICS,
} from "./review-benchmark-fixture.mjs";

const validateCli = fileURLToPath(
  new URL("../cli/validate-command.ts", import.meta.url),
);

test("Unit 0 比較基準: 架空6種の欠陥フィクスチャがスキーマと原文・台帳の機械検査に通る", (t) => {
  const { blocks, book, coverage } = createDefectFixture();
  const dir = mkdtempSync(join(tmpdir(), "bench-validate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "book.json"), JSON.stringify(book, null, 2) + "\n");
  writeFileSync(
    join(dir, "blocks.jsonl"),
    blocks.map((b) => JSON.stringify(b)).join("\n") + "\n",
  );
  writeFileSync(
    join(dir, "coverage.jsonl"),
    coverage.map((c) => JSON.stringify(c)).join("\n") + "\n",
  );
  const r = spawnSync(process.execPath, [validateCli, join(dir, "book.json"), dir], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

test("Unit 0 比較基準: 架空6種の欠陥が検査入力で到達可能であり、基準メトリクスを計測できる", () => {
  const { chapters, blocks, book, coverage } = createDefectFixture();
  const scope = plan(book, blocks, coverage, chapters);
  const assignments = leanPlan(scope, book, blocks, coverage);
  const metrics = estimate(book, blocks, coverage, chapters);

  assert.ok(
    assignments.codex.some(
      (t) => t.ids.includes("n1") && t.blocks.includes("c01.s01.p01.b01"),
    ),
  );
  assert.ok(assignments.codex.some((t) => t.blocks.includes("c01.s01.p02.b01")));
  assert.ok(assignments.antigravity.some((t) => t.blocks.includes("c01.s01.p02.b01")));
  for (const role of ["codex", "claude", "antigravity"]) {
    assert.ok(assignments[role].some((t) => t.ids.includes("n4i")));
    assert.ok(assignments[role].some((t) => t.ids.includes("e4")));
    assert.ok(assignments[role].some((t) => t.ids.includes("i1")));
  }
  assert.ok(
    assignments.claude.some(
      (t) => t.ids.includes("e2") && t.blocks.includes("c03.s01.p01.b01"),
    ),
  );
  assert.ok(
    assignments.antigravity.some(
      (t) => t.ids.includes("t1") && t.ids.includes("n2_shared") && t.ids.includes("n5"),
    ),
  );
  assert.ok(metrics.calls > 0);
  assert.ok(metrics.original > 0);
  assert.ok(metrics.total > 0);
});

test("Unit 5 比較評価: 改修後に6種欠陥の到達性・要注意照合・推移波及・書誌非無効化とコスト削減を同時に満たす", () => {
  const { chapters, blocks, book, coverage } = createDefectFixture();
  const scope = plan(book, blocks, coverage, chapters);
  const assignments = leanPlan(scope, book, blocks, coverage);
  const metrics = estimate(book, blocks, coverage, chapters);

  assert.ok(
    metrics.calls < BASELINE_METRICS.calls,
    `expected fewer calls (${metrics.calls} < ${BASELINE_METRICS.calls})`,
  );
  assert.equal(metrics.quotes, 0, "全件原文先渡しにより quote 二重送信が 0 になる");

  const metaChanged = structuredClone(book);
  metaChanged.book.overview += "追記";
  const scopeAfterMeta = plan(metaChanged, blocks, coverage, chapters);
  const affectedByOverview = chapters.filter(
    (c) => scope[c].key !== scopeAfterMeta[c].key,
  );
  assert.equal(affectedByOverview.length, 0);
  assert.ok(affectedByOverview.length < BASELINE_METRICS.affectedByOverview);

  const allWatch = new Set([
    ...assignments.skeleton.codex.watchItems,
    ...assignments.codex.flatMap((t) => t.watchItems),
  ]);
  for (const id of ["n4i", "e4", "i1", "e2"]) {
    assert.ok(allWatch.has(id), `watchItems missing ${id}`);
  }

  for (const role of ["codex", "claude", "antigravity"]) {
    const cross = assignments[role].find((t) => t.stage === "cross-light");
    assert.ok(cross.ids.includes("t1"));
    assert.ok(cross.ids.includes("n2_shared"));
    assert.ok(cross.ids.includes("n5"));
    assert.ok(cross.blocks.includes("c02.s01.p02.b01"));
    assert.ok(cross.blocks.includes("c05.s01.p01.b01"));
  }

  const fixedN1 = structuredClone(book);
  fixedN1.nodes[0].text = "冬の朝は北の門を閉じる。";
  const impact = computeImpact(
    { book, coverage },
    { book: fixedN1, coverage },
    blocks,
    assignments.groups,
    ["F-n1"],
    [{ id: "F-n1", severity: "critical", target: "n1", blocks: ["c01.s01.p01.b01"] }],
  );
  assert.ok(impact.impactedIds.includes("n4"));
  assert.ok(impact.impactedIds.includes("n5b"));
  assert.deepEqual(impact.affectedGroups, ["c01-c02-c03", "c04-c05-c06"]);
  assert.equal(impact.skeletonAffected, true);
  assert.equal(impact.crossAffected, true);
});
