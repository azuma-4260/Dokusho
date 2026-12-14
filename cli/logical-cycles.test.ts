import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { BookDocument } from "./book.d.ts";
import { logicalCycles } from "./logical-cycles.ts";

const book: BookDocument = JSON.parse(readFileSync(new URL("../examples/sample-book.json", import.meta.url), "utf8"));

test("共同前提の一部を含む相互依存と自己参照を別々に報告する", () => {
  const edges = structuredClone(book.edges);
  edges.push(
    { ...edges[0], id: "back", parents: ["e"], target: "c" },
    { ...edges[0], id: "self", parents: ["d"], target: "d" },
  );
  const cycles = [...logicalCycles(edges)];
  assert.equal(cycles.length, 2);
  assert.deepEqual(cycles.find(c => c.nodes.includes("c")), {
    scope: "root", nodes: ["c", "e"], edges: ["r2", "back"],
  });
  assert.deepEqual(cycles.find(c => c.nodes.includes("d")), {
    scope: "root", nodes: ["d"], edges: ["self"],
  });
});

test("共有命題の間に別の範囲で逆向きの推論があっても循環にしない", () => {
  const edge = book.edges[4];
  const reverse = { ...edge, id: "reverse", scope: "c", target: "h" };
  assert.deepEqual([...logicalCycles([edge, { ...reverse, parents: ["i"] }])], []);
});
