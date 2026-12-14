import type { BookDocument } from "./book.d.ts";

type Graph = Map<string, string[]>;

function postorder(graph: Graph, start: string, visited: Set<string>) {
  const order: string[] = [];
  const stack = [{ id: start, next: 0 }];
  visited.add(start);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const next = graph.get(frame.id)?.[frame.next++];
    if (next === undefined) {
      order.push(frame.id);
      stack.pop();
    } else if (!visited.has(next)) {
      visited.add(next);
      stack.push({ id: next, next: 0 });
    }
  }
  return order;
}

function components(edges: BookDocument["edges"][number][]) {
  const forward: Graph = new Map();
  const reverse: Graph = new Map();
  for (const { parents, target } of edges) {
    for (const parent of parents) {
      if (!forward.has(parent)) forward.set(parent, []);
      if (!reverse.has(target)) reverse.set(target, []);
      forward.get(parent)!.push(target);
      reverse.get(target)!.push(parent);
    }
  }

  const visited = new Set<string>();
  const order: string[] = [];
  for (const id of forward.keys()) {
    if (visited.has(id)) continue;
    for (const node of postorder(forward, id, visited)) order.push(node);
  }
  visited.clear();
  const groups = new Map<string, { nodes: string[]; edges: string[] }>();
  for (const id of order.reverse()) {
    if (visited.has(id)) continue;
    const nodes = postorder(reverse, id, visited);
    const group = { nodes, edges: [] as string[] };
    for (const node of nodes) groups.set(node, group);
  }
  return groups;
}

export function* logicalCycles(edges: BookDocument["edges"]) {
  const scopes = new Map<string, typeof edges[number][]>();
  for (const edge of edges) {
    if (!scopes.has(edge.scope)) scopes.set(edge.scope, []);
    scopes.get(edge.scope)!.push(edge);
  }
  for (const [scope, relations] of scopes) {
    const groups = components(relations);
    for (const edge of relations) {
      const group = groups.get(edge.target)!;
      if (edge.parents.some(parent => groups.get(parent) === group)) group.edges.push(edge.id);
    }
    for (const group of new Set(groups.values())) {
      if (group.edges.length) yield { scope, nodes: group.nodes.sort(), edges: group.edges };
    }
  }
}
