import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { BookDocument } from "./book.d.ts";
import { confirmedTargets } from "./migration.ts";

const before: BookDocument = JSON.parse(readFileSync("examples/sample-book.json", "utf8"));

test("同じ出典と本文の候補が二つあれば、元のIDが残っていても分割と統合を保留する", () => {
  const split = structuredClone(before);
  split.nodes.push({...split.nodes[0], id: "twin"});
  split.roots.push("twin");
  for (const targets of [confirmedTargets(before, split), confirmedTargets(split, before)]) {
    assert.ok(!targets.node.has("a"));
    assert.ok(!targets.edge.has("r2"));
    assert.ok(!targets.term.has("freedom"));
    assert.ok(targets.node.has("b"));
  }
});

test("出典が変わると関連する接続と用語も保留する", () => {
  const after = structuredClone(before);
  after.sources.find(item => item.id === "sa")!.quote += "変更";
  const targets = confirmedTargets(before, after);
  assert.ok(!targets.node.has("a"));
  assert.ok(!targets.edge.has("r2"));
  assert.ok(!targets.term.has("freedom"));
  assert.ok(targets.edge.has("r1"));
});
