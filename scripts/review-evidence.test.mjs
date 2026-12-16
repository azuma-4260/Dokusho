import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "../.agents/skills/book-review/scripts/plan.mjs";
import { leanPlan, context, estimate } from "./review-evidence.mjs";
const chapters = ["c1", "c2", "c3", "c4"];
const blocks = [
  "雨なら開く",
  "ただし冬は閉じる",
  "朝なら開く",
  "雨と朝が共に必要",
  "別の話",
].map((raw, i) => ({
  block: ["c1.a", "c1.b", "c2.a", "c3.a", "c4.a"][i],
  raw,
}));
const sources = blocks
  .filter((_, i) => i !== 1)
  .map(({ block, raw }, i) => ({ id: "s" + i, block, quote: raw }));
const book = {
  book: {},
  roots: ["n0", "n1", "n2", "n3"],
  nodes: sources.map((s, i) => ({ id: "n" + i, refs: [s.id], children: [] })),
  sources,
  issues: [],
  terms: [],
  edges: [
    {
      id: "e",
      scope: "root",
      parents: ["n0"],
      target: "n2",
      refs: ["s2"],
      origin: "implicit",
    },
  ],
};
const coverage = blocks.map(({ block }) => ({
  block,
  status: block === "c1.b" ? "余談" : "採用",
}));
const build = (b = book) =>
  leanPlan(plan(b, blocks, coverage, chapters), b, blocks, coverage);
test("候補から落ちた例外もAと除外確認のCに残し、Bに欠けた共同前提を検出できる原文を渡す", () => {
  const p = build();
  assert.deepEqual(
    p.codex.flatMap((t) => t.blocks),
    blocks.map((x) => x.block),
  );
  assert.ok(p.antigravity.some((t) => t.blocks.includes("c1.b")));
  assert.ok(p.claude.some((t) => t.blocks.includes("c1.b")));
  const link = p.claude.find(
    (t) => t.ids.includes("e") && t.chapter !== "cross",
  );
  assert.ok(link.blocks.includes("c3.a"));
  assert.ok(link.ids.includes("n0") && link.ids.includes("n2"));
  assert.ok(p.claude.length < chapters.length + 1);
  assert.equal(p.reader.length, chapters.length + 1);
  assert.deepEqual(
    context(blocks, ["c2.a"]).map((b) => b.block),
    ["c1.b", "c2.a", "c3.a"],
  );
  assert.throws(() => context(blocks, ["invalid"]));
});
test("訂正時は無関係な章を再実行せず、横断の再検査を残す", () => {
  const b = structuredClone(book);
  b.edges[0].parents.push("n1");
  const x = build(),
    y = build(b);
  const key = (p, c) => p.reader.find((t) => t.chapter === c).key;
  assert.notEqual(key(x, "c3"), key(y, "c3"));
  assert.equal(key(x, "c4"), key(y, "c4"));
  assert.notEqual(key(x, "cross"), key(y, "cross"));
  assert.ok(estimate(book, blocks, coverage, chapters).calls < 28);
});
