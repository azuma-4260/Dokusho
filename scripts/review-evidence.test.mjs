import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "../.agents/skills/book-review/scripts/plan.mjs";
import {
  leanPlan,
  skeletonPlan,
  evidenceBook,
  slimGraph,
  slimBlocks,
  slimCoverage,
  context,
  estimate,
} from "./review-evidence.mjs";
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
  collect(dir, "seed", bs, jobs);
  const { tasks } = read(dir + "/progress.json");
  const selected = (role) => tasks.filter(t => t.role === role).map(t => t.chapter);
  assert.deepEqual(selected("extract"), ["c1-c2-c3", "c4-c5-c6", "c7"]);
  assert.deepEqual(selected("reading"), []);
  assert.deepEqual(jobs.reading.map(t => t.chapter), ["c1-c2-c3", "c4-c5-c6"]);
  assert.deepEqual(jobs.reader.map(t => t.chapter), ["c1-c2-c3", "c4-c5-c6"]);
  for (const role of ["codex", "claude", "antigravity"])
    assert.ok(jobs[role].some(t => t.blocks.includes("c7.a")));
  const verifyCount =
    ["codex", "claude", "antigravity", "reader"].reduce(
      (n, r) => n + jobs[r].length,
      0,
    );
  assert.equal(
    estimate(book, bs, rows, cs).calls,
    jobs.extract.length + jobs.reading.length + verifyCount,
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

test("skeleton段階を作らず、章グループ詳細照合と cross-light（軽量横断・3担当）の1回構成にする", () => {
  const b = structuredClone(book);
  b.nodes.push({ id: "sub", refs: ["s3"], children: [] });
  b.nodes.find((n) => n.id === "n3").children = ["sub"];
  const p = build(b);
  assert.equal(p.skeleton, undefined);
  const crossA = p.codex.find((t) => t.chapter === "cross");
  assert.equal(crossA.stage, "cross-light");
  assert.ok(!crossA.ids.includes("sub"));
  assert.ok(crossA.ids.includes("e"));
  assert.ok(!p.reader.some((t) => t.chapter === "cross"));
});

test("トークン最適化: evidenceBook/slimGraph/slimBlocks/slimCoverage が重複メタ情報を除きつつ欠落なく圧縮する", () => {
  const richBlocks = [
    { block: "c1.p1", chapter: "第一章", section: "導入", page: "1", raw: "冬の朝は北の門を閉じる。", clean: "冬の朝は北の門を閉じる。", flags: [] },
    { block: "c1.p2", chapter: "第一章", section: "導入", page: "1", raw: "ただし嵐の夜は鐘を鳴らす。", clean: "ただし嵐の夜は鐘を鳴らす。", flags: [] },
    { block: "c1.p3", chapter: "第一章", section: "補足", page: "2", raw: "改行\nあり", clean: "改行あり", flags: ["ocr"] },
    { block: "c2.p1", chapter: "奥付", section: "奥付", page: "3", raw: "架空出版社", clean: "架空出版社", flags: [] },
  ];
  const slimmed = slimBlocks(richBlocks);
  assert.deepEqual(slimmed, [
    { block: "c1.p1", chapter: "第一章", section: "導入", page: "1", raw: "冬の朝は北の門を閉じる。" },
    { block: "c1.p2", raw: "ただし嵐の夜は鐘を鳴らす。" },
    { block: "c1.p3", section: "補足", page: "2", raw: "改行\nあり", clean: "改行あり", flags: ["ocr"] },
    { block: "c2.p1", chapter: "奥付", section: "奥付", page: "3", raw: "架空出版社" },
  ]);

  const richCov = [
    { block: "c1.p1", status: "採用", ids: ["n1", "sub1"] },
    { block: "c1.p2", status: "余談", why: "例外を除外" },
    { block: "c1.p3", status: "採用", ids: ["n1"] },
    { block: "c2.p1", status: "非本文", why: "奥付" },
  ];
  assert.deepEqual(slimCoverage(richCov), [
    { block: "c1.p2", status: "余談", why: "例外を除外" },
    { status: "非本文", blocks: ["c2.p1"] },
  ]);

  const richBook = {
    format: "1.0",
    book: { id: "demo", title: "架空", cover: null },
    roots: ["n1"],
    nodes: [
      { id: "n1", title: "主", text: "主張", origin: "explicit", children: ["sub1", "sub2"], refs: ["s1", "s2"] },
      { id: "sub1", title: "子1", text: "詳細1", origin: "explicit", children: [], refs: ["s1"] },
      { id: "sub2", title: "子2", text: "詳細2", origin: "explicit", children: [], refs: ["s2"] },
    ],
    edges: [],
    terms: [],
    issues: [],
    sources: [
      { id: "s1", chapter: "第一章", section: "導入", page: "1", block: "c1.p1", quote: "冬の朝は北の門を閉じる。" },
      { id: "s2", chapter: "第一章", section: "導入", page: "1", block: "c1.p2", quote: "嵐の夜は鐘を鳴らす" },
    ],
  };
  const skel = skeletonPlan(richBook, richBlocks, ["c1", "c2"]);
  const ev = evidenceBook(richBook, skel.claude[0], richBlocks);
  assert.equal("cover" in ev.book, false);
  assert.deepEqual(ev.nodes[0].children, []);
  assert.equal(ev.nodes[0].subNodeCount, 2);
  assert.deepEqual(ev.sources, [
    { id: "s1", block: "c1.p1" },
    { id: "s2", block: "c1.p2", quoteRange: [3, 12] },
  ]);

  const g = slimGraph({ ...richBook, sources: richBook.sources.map(({ id }) => ({ id })) }, skel.reading[0].ids);
  assert.equal("sources" in g, false);
  assert.deepEqual(g.nodes[0].children, []);
  assert.equal(g.nodes[0].subNodeCount, 2);

  const est = estimate(richBook, richBlocks, richCov, ["c1", "c2"], { skeleton: true });
  assert.ok(Number.isSafeInteger(est.payloadBytes) && est.payloadBytes > 0);
  assert.ok(Number.isSafeInteger(est.estimatedInputTokens) && est.estimatedInputTokens > 0);
});

test("skeletonPlan は extract の章グループ上限を10章・180段落・15000字に拡大して呼び出し回数を削減する", () => {
  const chaps = Array.from({ length: 12 }, (_, i) => `c${i + 1}`);
  const bs = chaps.map((c) => ({ block: `${c}.b1`, chapter: c, section: "s", page: "1", raw: "あ".repeat(1000) }));
  const b = {
    book: { id: "demo", title: "架空" },
    roots: ["n1"],
    nodes: [{ id: "n1", refs: ["s1"], children: [] }],
    edges: [],
    terms: [],
    issues: [],
    sources: [{ id: "s1", chapter: "c1", section: "s", page: "1", block: "c1.b1", quote: "あああ" }],
  };
  const skel = skeletonPlan(b, bs, chaps);
  assert.equal(skel.extract.length, 2);
  assert.equal(skel.extract[0].chapters.length, 10);
  assert.equal(skel.extract[1].chapters.length, 2);
});
