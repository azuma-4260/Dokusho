import test from "node:test";
import assert from "node:assert/strict";
import { plan, groupChapters } from "./plan.mjs";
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
