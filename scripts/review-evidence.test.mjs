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
    [...new Set(p.codex.flatMap((t) => t.blocks))].sort(),
    blocks.map((x) => x.block).sort(),
  );
  assert.ok(p.antigravity.some((t) => t.blocks.includes("c1.b")));
  assert.ok(p.claude.some((t) => t.blocks.includes("c1.b")));
  const link = p.claude.find(
    (t) => t.ids.includes("e") && t.chapter !== "cross",
  );
  assert.ok(link.blocks.includes("c3.a"));
  assert.ok(link.ids.includes("n0") && link.ids.includes("n2"));
  assert.ok(p.claude.length < chapters.length + 1);
  assert.deepEqual(
    p.extract.map((t) => t.chapter),
    ["c1-c2-c3", "c4"],
  );
  assert.deepEqual(
    p.codex.map((t) => t.chapter),
    ["c1-c2-c3", "c4", "cross"],
  );
  assert.deepEqual(
    p.reader.map((t) => t.chapter),
    ["c1-c2-c3", "c4"],
  );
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
  const key = (p, c) => p.codex.find((t) => t.chapter === c).key;
  assert.notEqual(key(x, "c1-c2-c3"), key(y, "c1-c2-c3"));
  assert.equal(key(x, "c4"), key(y, "c4"));
  assert.notEqual(key(x, "cross"), key(y, "cross"));
  assert.ok(estimate(book, blocks, coverage, chapters).calls < 28);
});

test("全段落が非本文で読解対象がない章グループだけ初読と採点を省き、原文照合と横断検査を残す", async (t) => {
  const { collect, read } = await import("../.agents/skills/book-review/scripts/jobs.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(tmpdir() + "/review-");
  t.after(() => rmSync(dir, { recursive: true }));
  const cs = [...chapters, "c5", "c6", "c7"];
  const bs = [
    ...blocks,
    { block: "c5.a", raw: "注1" },
    { block: "c6.a", raw: "注2" },
    { block: "c7.a", raw: "奥付" },
  ];
  const rows = [
    ...coverage,
    { block: "c5.a", status: "余談" },
    { block: "c6.a", status: "余談" },
    { block: "c7.a", status: "非本文" },
  ];
  const scope = plan(book, bs, rows, cs);
  const jobs = leanPlan(scope, book, bs, rows);
  collect(dir, "seed", bs, null, jobs);
  const { tasks } = read(dir + "/progress.json");
  const selected = (role) => tasks.filter(t => t.role === role).map(t => t.chapter);
  assert.deepEqual(selected("extract"), ["c1-c2-c3", "c4-c5-c6", "c7"]);
  assert.deepEqual(selected("reading"), []);
  assert.deepEqual(jobs.reading.map(t => t.chapter), ["c1-c2-c3", "c4-c5-c6"]);
  assert.deepEqual(jobs.reader.map(t => t.chapter), ["c1-c2-c3", "c4-c5-c6"]);
  for (const role of ["codex", "claude", "antigravity"])
    assert.ok(jobs[role].some(t => t.blocks.includes("c7.a")));
  const verifyCount =
    4 +
    ["codex", "claude", "antigravity", "reader"].reduce(
      (n, r) => n + jobs[r].length,
      0,
    );
  assert.equal(
    estimate(book, bs, rows, cs).calls,
    jobs.extract.length + 1 + jobs.reading.length + verifyCount,
  );
  rows.at(-1).ids = ["n0"];
  assert.ok(leanPlan(plan(book, bs, rows, cs), book, bs, rows).reader.some(t => t.chapter === "c7"));
});

test("Unit 1: 全照合担当にグループ全段落・前後境界1段落・境界参照の他章段落を先渡しし、要注意項目を列挙する", () => {
  const p = build();
  const readerG2 = p.reader.find((t) => t.chapter === "c4");
  assert.ok(readerG2.blocks.includes("c4.a"));
  assert.ok(readerG2.blocks.includes("c3.a"));
  for (const role of ["codex", "claude", "antigravity", "reader"]) {
    const g1 = p[role].find((t) => t.chapter === "c1-c2-c3");
    for (const b of ["c1.a", "c1.b", "c2.a", "c3.a", "c4.a"]) {
      assert.ok(g1.blocks.includes(b), `${role} missing ${b}`);
    }
  }
  const codexG1 = p.codex.find((t) => t.chapter === "c1-c2-c3");
  assert.ok(Array.isArray(codexG1.watchItems));
  assert.ok(codexG1.watchItems.includes("e"));
  assert.ok(!codexG1.watchItems.includes("n0"));
});

test("Unit 3: skeleton（上位部分のみ）と cross-light（軽量横断・3担当）のタスクを生成する", () => {
  const b = structuredClone(book);
  b.nodes.push({ id: "sub", refs: ["s3"], children: [] });
  b.nodes.find((n) => n.id === "n3").children = ["sub"];
  const p = build(b);
  assert.ok(p.skeleton, "skeleton tasks should be generated");
  assert.ok(p.skeleton.reading, "skeleton reading task should exist");
  for (const role of ["codex", "claude", "antigravity", "reader"]) {
    assert.ok(p.skeleton[role], `skeleton ${role} should exist`);
    assert.equal(p.skeleton[role].chapter, "skeleton");
    assert.equal(p.skeleton[role].stage, "skeleton");
    assert.ok(p.skeleton[role].ids.includes("n0"));
    assert.ok(!p.skeleton[role].ids.includes("sub"), "skeleton must exclude non-root child nodes");
  }
  const crossA = p.codex.find((t) => t.chapter === "cross");
  assert.equal(crossA.stage, "cross-light");
  assert.ok(!crossA.ids.includes("sub"));
  assert.ok(crossA.ids.includes("e"));
  assert.ok(!p.reader.some((t) => t.chapter === "cross"));
});
