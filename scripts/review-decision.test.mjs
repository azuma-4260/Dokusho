import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveCheckQuoteRanges,
  buildTriage,
  applyDecisionPatch,
} from "./review-decision.mjs";
import { createDefectFixture } from "./review-benchmark-fixture.mjs";

test("resolveCheckQuoteRanges: quote文字列からUTF-16のquoteRangeを機械計算し、不一致を拒否する", () => {
  const rawMap = new Map([
    ["c01.b01", "冬の朝は北の門を閉じる。風が強いためである。"],
    ["c01.b02", "ただし嵐の夜は鐘を鳴らす。"],
  ]);
  const resolved = resolveCheckQuoteRanges(
    [
      { id: "n1", verdict: "issue", block: "c01.b01", quote: "北の門を閉じる", note: "反転" },
      { id: "n2", verdict: "ok", block: "c01.b02", quoteRange: [3, 12], note: "既存範囲" },
      { id: "n3", verdict: "unchecked", note: "未確認" },
    ],
    rawMap,
  );
  assert.deepEqual(resolved[0].quoteRange, [4, 11]);
  assert.equal(rawMap.get("c01.b01").slice(...resolved[0].quoteRange), "北の門を閉じる");
  assert.deepEqual(resolved[1].quoteRange, [3, 12]);
  assert.equal(resolved[2].verdict, "unchecked");

  assert.throws(() =>
    resolveCheckQuoteRanges(
      [{ id: "n1", verdict: "ok", block: "c01.b01", quote: "存在しない抜粋", note: "不一致" }],
      rawMap,
    ),
  );
  assert.throws(() =>
    resolveCheckQuoteRanges(
      [{ id: "n1", verdict: "ok", block: "c01.b01", quote: "北の門を閉じる", quoteRange: [0, 3], note: "矛盾" }],
      rawMap,
    ),
  );
});

test("buildTriage と applyDecisionPatch: 指摘関連データだけを抽出し、最小パッチからdecision.jsonとnextを機械生成する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-decision-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const round = join(dir, "r0");
  mkdirSync(round, { recursive: true });
  const { book, blocks, coverage } = createDefectFixture();
  writeFileSync(join(round, "book.json"), JSON.stringify(book, null, 2) + "\n");
  writeFileSync(
    join(round, "blocks.jsonl"),
    blocks.map((b) => JSON.stringify(b)).join("\n") + "\n",
  );
  writeFileSync(
    join(round, "coverage.jsonl"),
    coverage.map((c) => JSON.stringify(c)).join("\n") + "\n",
  );
  writeFileSync(
    join(round, "validate.json"),
    JSON.stringify({ status: 0, output: "ok", diagnostics: "要確認：サンプル警告\n" }),
  );
  writeFileSync(
    join(round, "findings.json"),
    JSON.stringify({
      key: "findings-key-1",
      stage: "skeleton",
      findings: [
        {
          id: "A-skeleton-1",
          role: "codex",
          severity: "critical",
          target: "n1",
          blocks: ["c01.s01.p01.b01"],
          finding: "開閉が反転",
          evidence: "北の門を閉じる",
          fix: "閉じるへ修正",
        },
        {
          id: "B-skeleton-1",
          role: "claude",
          severity: "minor",
          target: "i1",
          blocks: ["c04.s01.p02.b01"],
          finding: "保留確認",
          evidence: "春の祭り",
          fix: "注記維持",
        },
      ],
    }),
  );

  const summary = buildTriage(round);
  assert.equal(summary.key, "findings-key-1");
  assert.equal(summary.findingsCount, 2);
  assert.equal(summary.warningsCount, 1);
  const triage = JSON.parse(readFileSync(summary.file, "utf8"));
  assert.deepEqual(
    triage.citedEntities.nodes.map((n) => n.id),
    ["n1", "n4i"],
  );
  assert.deepEqual(
    triage.citedEntities.issues.map((i) => i.id),
    ["i1"],
  );
  assert.ok(triage.citedBlocks.some((b) => b.block === "c01.s01.p01.b01"));
  assert.ok(triage.citedBlocks.some((b) => b.block === "c01.s01.p02.b01"));
  assert.ok(triage.citedBlocks.length < blocks.length);

  const patchPath = join(dir, "patch.json");
  writeFileSync(
    patchPath,
    JSON.stringify({
      editor: "editor-session-1",
      rationale: "原文に照らしてn1を修正し、i1は残置する",
      sourceChecked: true,
      warningsChecked: true,
      mappingChecked: true,
      unresolved: [],
      items: [
        {
          id: "A-skeleton-1",
          severity: "critical",
          action: "accept",
          reason: "原文は閉じる",
          diff: "n1.text を閉じるに修正",
          affected: ["n1"],
        },
        {
          id: "B-skeleton-1",
          severity: "minor",
          action: "retain",
          reason: "現状維持",
        },
      ],
      patch: {
        upsert: {
          nodes: [
            {
              ...book.nodes.find((n) => n.id === "n1"),
              title: "冬の門",
              text: "冬の朝は北の門を閉じる。",
            },
          ],
        },
      },
    }),
  );

  const applied = applyDecisionPatch(round, patchPath);
  assert.equal(applied.acceptedCount, 1);
  assert.equal(applied.openCount, 1);
  const decision = JSON.parse(readFileSync(join(round, "decision.json"), "utf8"));
  assert.equal(decision.key, "findings-key-1");
  assert.equal(decision.next.book.nodes.find((n) => n.id === "n1").text, "冬の朝は北の門を閉じる。");
  assert.equal(decision.next.book.nodes.length, book.nodes.length);
  assert.equal(decision.next.coverage.length, coverage.length);
});
