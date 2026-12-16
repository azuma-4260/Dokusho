import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "./plan.mjs";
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
  assert.ok(before.cross.ids.includes("a") && before.cross.ids.includes("c"));

  const changed = structuredClone(linkedBook);
  changed.nodes.find((n) => n.id === "c").text = "遠方章の変更";
  const after = plan(changed, blocks, [], ["c1", "c2", "c3"]);
  assert.equal(before.c1.key, after.c1.key);
  assert.notEqual(before.c2.key, after.c2.key);
  assert.notEqual(before.c3.key, after.c3.key);
  assert.notEqual(before.cross.key, after.cross.key);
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
  // c1 includes its own source s0, own node a, linked neighbor b, edge e1, overview, and term t
  assert.ok(scoped.c1.ids.includes("s0"));
  assert.ok(scoped.c1.ids.includes("a"));
  assert.ok(scoped.c1.ids.includes("b"));
  assert.ok(scoped.c1.ids.includes("e1"));
  assert.ok(scoped.c1.ids.includes("t"));
  // c1 must NOT drag foreign chapters' sources s1, s2 via overview, b, e1, or t
  assert.ok(!scoped.c1.ids.includes("s1"));
  assert.ok(!scoped.c1.ids.includes("s2"));
  // c3 has no direct edge to a/b, only overview/term refs; must NOT pull s0 or s1
  assert.ok(scoped.c3.ids.includes("s2"));
  assert.ok(!scoped.c3.ids.includes("s0"));
  assert.ok(!scoped.c3.ids.includes("s1"));
  // cross still covers all entities including every source
  assert.ok(
    ["s0", "s1", "s2", "overview", "e1", "t"].every((id) =>
      scoped.cross.ids.includes(id),
    ),
  );
});
