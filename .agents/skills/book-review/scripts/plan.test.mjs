import test from "node:test";
import assert from "node:assert/strict";
import { plan, groupChapters, computeImpact } from "./plan.mjs";
const blocks = ["c1", "c2", "c3"].map((c) => ({ block: c + ".p", raw: c }));
const book = {
  book: { version: 1 },
  roots: ["a"],
  nodes: ["a", "b", "c"].map((id, i) => ({
    id,
    refs: ["s" + i],
    children: [],
  })),
  sources: blocks.map(({ block }, i) => ({ id: "s" + i, block })),
  terms: [{ id: "t", refs: ["s1"], stages: ["b"] }],
  issues: [],
  edges: [
    { id: "e", parents: ["a"], target: "b", scope: "root", refs: ["s0"] },
  ],
};
test("別章の前提の変更で帰結と用語を再検査し、無関係な章を再利用する", () => {
  const before = plan(book, blocks, [], ["c1", "c2", "c3"]);
  const changed = structuredClone(book);
  changed.nodes[0].text = "変更";
  const after = plan(changed, blocks, [], ["c1", "c2", "c3"]);
  assert.notEqual(before.c2.key, after.c2.key);
  assert.equal(before.c3.key, after.c3.key);
  assert.ok(after.c1.ids.includes("t"));
});

test("全体の親ノードで全章が連結しても、直接関係ない遠方章のIDを章別範囲に含めない", () => {
  const linkedBook = {
    book: { version: 1 },
    roots: ["overview"],
    nodes: [
      { id: "overview", refs: ["s0"], children: ["a", "b", "c"] },
      { id: "a", refs: ["s0"], children: [] },
      { id: "b", refs: ["s1"], children: [] },
      { id: "c", refs: ["s2"], children: [] },
    ],
    sources: blocks.map(({ block }, i) => ({ id: "s" + i, block })),
    terms: [{ id: "t", refs: ["s1"], stages: ["b"] }],
    issues: [],
    edges: [
      { id: "e1", parents: ["a"], target: "b", scope: "overview", refs: ["s0"] },
      { id: "e2", parents: ["b"], target: "c", scope: "overview", refs: ["s1"] },
    ],
  };
  const before = plan(linkedBook, blocks, [], ["c1", "c2", "c3"]);
  assert.ok(before.c1.ids.includes("a"));
  assert.ok(before.c1.ids.includes("b"));
  assert.ok(before.c1.ids.includes("e1"));
  assert.ok(before.c1.ids.includes("t"));
  assert.ok(!before.c1.ids.includes("c"));
  assert.ok(!before.c1.ids.includes("s2"));
  assert.ok(!before.c3.ids.includes("a"));

  const changed = structuredClone(linkedBook);
  changed.nodes.find((n) => n.id === "c").text = "遠方章の変更";
  const after = plan(changed, blocks, [], ["c1", "c2", "c3"]);
  assert.equal(before.c1.key, after.c1.key);
  assert.notEqual(before.c2.key, after.c2.key);
  assert.notEqual(before.c3.key, after.c3.key);
});

test("章別範囲は境界の他章ノードや用語を含めても、他章側の出典までは巻き込まない", () => {
  const multiSourceBook = {
    book: { version: 2 },
    roots: ["overview"],
    nodes: [
      { id: "overview", refs: ["s0", "s1", "s2"], children: ["a", "b", "c"] },
      { id: "a", refs: ["s0"], children: [] },
      { id: "b", refs: ["s1"], children: [] },
      { id: "c", refs: ["s2"], children: [] },
    ],
    sources: blocks.map(({ block }, i) => ({ id: "s" + i, block })),
    terms: [{ id: "t", refs: ["s0", "s1", "s2"], stages: ["a", "b", "c"] }],
    issues: [],
    edges: [
      {
        id: "e1",
        parents: ["a"],
        target: "b",
        scope: "overview",
        refs: ["s0", "s1"],
      },
    ],
  };
  const scoped = plan(multiSourceBook, blocks, [], ["c1", "c2", "c3"]);
  assert.ok(scoped.c1.ids.includes("s0"));
  assert.ok(scoped.c1.ids.includes("a"));
  assert.ok(scoped.c1.ids.includes("b"));
  assert.ok(scoped.c1.ids.includes("e1"));
  assert.ok(scoped.c1.ids.includes("t"));
  assert.ok(!scoped.c1.ids.includes("s1"));
  assert.ok(!scoped.c1.ids.includes("s2"));
  assert.ok(scoped.c3.ids.includes("s2"));
  assert.ok(!scoped.c3.ids.includes("s0"));
  assert.ok(!scoped.c3.ids.includes("s1"));
});

test("書誌情報や無関係な章のroots変更で他章のkeyが無効化されない", () => {
  const before = plan(book, blocks, [], ["c1", "c2", "c3"]);
  const metaChanged = structuredClone(book);
  metaChanged.book.overview = "書誌の概要だけ変更";
  metaChanged.book.thesis = "中心命題だけ変更";
  metaChanged.book.cover = "cover-key";
  const afterMeta = plan(metaChanged, blocks, [], ["c1", "c2", "c3"]);
  assert.equal(before.c1.key, afterMeta.c1.key);
  assert.equal(before.c2.key, afterMeta.c2.key);
  assert.equal(before.c3.key, afterMeta.c3.key);

  const rootsChanged = structuredClone(book);
  rootsChanged.roots.push("c");
  const afterRoots = plan(rootsChanged, blocks, [], ["c1", "c2", "c3"]);
  assert.equal(before.c1.key, afterRoots.c1.key);
  assert.equal(before.c2.key, afterRoots.c2.key);
  assert.notEqual(before.c3.key, afterRoots.c3.key);
});

test("Unit 2: blocks.jsonlから決定論的に章グループを分割する（3章・72段落・6000字上限、単独超過は1章）", () => {
  const mk = (ch, count, len) =>
    Array.from({ length: count }, (_, i) => ({
      block: `${ch}.b${i + 1}`,
      raw: "あ".repeat(len),
    }));
  const bs = [
    ...mk("c1", 2, 1000),
    ...mk("c2", 2, 1000),
    ...mk("c3", 2, 1000),
    ...mk("c4", 2, 1000),
    ...mk("c5", 1, 6500),
    ...mk("c6", 80, 10),
  ];
  const groups = groupChapters(bs, ["c1", "c2", "c3", "c4", "c5", "c6"]);
  assert.deepEqual(
    groups.map((g) => ({ id: g.id, chapters: g.chapters })),
    [
      { id: "c1-c2-c3", chapters: ["c1", "c2", "c3"] },
      { id: "c4", chapters: ["c4"] },
      { id: "c5", chapters: ["c5"] },
      { id: "c6", chapters: ["c6"] },
    ],
  );
  assert.equal(groups[0].blocks.length, 6);
  assert.equal(groups[2].blocks.length, 1);
  assert.equal(groups[3].blocks.length, 80);
});

test("Unit 3: computeImpactが修正前後の両グラフから推移的影響範囲（削除・多段波及・共有親・用語stages・台帳変更・循環）を算出する", () => {
  const chapters = ["c1", "c2", "c3", "c4", "c5"];
  const bs = chapters.map((c) => ({ block: `${c}.b1`, raw: `${c}本文` }));
  const groups = groupChapters(bs, chapters, { maxChapters: 1 });
  const baseBook = {
    book: { id: "imp", version: 1, overview: "概要", cover: null },
    roots: ["a", "b", "c", "d", "u"],
    nodes: [
      { id: "a", text: "前提A", refs: ["s1"], children: [] },
      { id: "b", text: "中間B", refs: ["s2"], children: ["shared"] },
      { id: "shared", text: "共有子", refs: ["s2"], children: [] },
      { id: "c", text: "結論C", refs: ["s3"], children: [] },
      { id: "d", text: "別親D", refs: ["s4"], children: ["shared"] },
      { id: "u", text: "無関係U", refs: ["s5"], children: [] },
    ],
    edges: [
      { id: "e1", scope: "root", parents: ["a"], target: "b", refs: ["s1"] },
      { id: "e2", scope: "root", parents: ["b"], target: "c", refs: ["s2"] },
      { id: "ecyc", scope: "root", parents: ["c"], target: "a", refs: ["s3"] },
    ],
    terms: [{ id: "t1", name: "語", stages: ["b", "d"], refs: ["s2", "s4"] }],
    issues: [],
    sources: bs.map((x, i) => ({ id: "s" + (i + 1), block: x.block })),
  };
  const baseCov = bs.map((x, i) => ({
    block: x.block,
    status: "採用",
    ids: [["a", "b", "c", "d", "u"][i]],
  }));

  const edited = structuredClone(baseBook);
  edited.nodes[0].text = "前提A修正";
  const imp1 = computeImpact(
    { book: baseBook, coverage: baseCov },
    { book: edited, coverage: baseCov },
    bs,
    groups,
    ["F1"],
    [{ id: "F1", severity: "major", target: "a", blocks: ["c1.b1"] }],
  );
  assert.ok(imp1.impactedIds.includes("c"), "A->B->C の推移波及を拾う");
  assert.ok(imp1.impactedIds.includes("d"), "用語stagesおよび共有命題経由でDを拾う");
  assert.ok(!imp1.impactedIds.includes("u"), "無関係ノードUは巻き込まない");
  assert.ok(imp1.affectedGroups.includes("c3"));
  assert.ok(!imp1.affectedGroups.includes("c5"));
  assert.equal(imp1.skeletonAffected, true);
  assert.equal(imp1.crossAffected, true);

  const deletedEdge = structuredClone(baseBook);
  deletedEdge.edges = deletedEdge.edges.filter((e) => e.id !== "e2");
  const imp2 = computeImpact(
    { book: baseBook, coverage: baseCov },
    { book: deletedEdge, coverage: baseCov },
    bs,
    groups,
    [],
    [],
  );
  assert.ok(imp2.impactedIds.includes("e2"));
  assert.ok(imp2.impactedIds.includes("b"));
  assert.ok(imp2.impactedIds.includes("c"));

  const editedCov = structuredClone(baseCov);
  editedCov[4] = { block: "c5.b1", status: "余談", why: "除外に変更" };
  const imp3 = computeImpact(
    { book: baseBook, coverage: baseCov },
    { book: baseBook, coverage: editedCov },
    bs,
    groups,
    [],
    [],
  );
  assert.deepEqual(imp3.affectedGroups, ["c5"]);
  assert.ok(!imp3.affectedGroups.includes("c1"));
});
