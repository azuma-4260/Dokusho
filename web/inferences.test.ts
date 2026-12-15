import type { BookDocument } from "../cli/book.d.ts";
import { inferences } from "./inferences.ts";

const sample = "../examples/sample-book.json";
const { default: doc }: { default: BookDocument } = await import(sample, { with: { type: "json" } });
const rows = inferences(doc);
const joint = rows.filter(row => row.joint && row.target.id === "e");
if (joint.length !== 1 || joint[0].parents.map(node => node.id).join() !== "a,c,d") {
  throw new Error("a,c,d から e への共同推論が一つになっていません");
}

const separate = rows.filter(row => row.target.id === "q");
if (separate.length !== 2 || separate.some(row => row.joint) ||
    separate.map(row => row.parents.map(node => node.id).join()).join("/") !== "o/p") {
  throw new Error("o と p から q への推論が分かれていません");
}

for (const [index, row] of rows.entries()) {
  const edge = doc.edges[index];
  if (row.edge.reason !== edge.reason || row.sources.map(source => source.id).join() !== edge.refs.join()) {
    throw new Error(edge.id + " の接続理由または出典が異なります");
  }
}

const reverse = { ...doc.edges[0], id: "reverse", parents: ["c"] as [string], target: "b" };
const cycle = inferences({ ...doc, edges: [doc.edges[0], reverse] });
if (cycle.map(row => row.target.id).join() !== "c,b") {
  throw new Error("循環する推論を一度ずつ表示できません");
}
