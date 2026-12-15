import type { BookDocument } from "../cli/book.d.ts";

export function inferences(doc: BookDocument) {
  const nodes = new Map(doc.nodes.map(node => [node.id, node]));
  const sources = new Map(doc.sources.map(source => [source.id, source]));
  return doc.edges.map(edge => ({
    edge,
    parents: edge.parents.map(id => nodes.get(id)!),
    target: nodes.get(edge.target)!,
    sources: edge.refs.map(id => sources.get(id)!),
    joint: edge.parents.length > 1,
  }));
}
