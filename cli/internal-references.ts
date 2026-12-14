import type { BookDocument } from "./book.d.ts";

export function* internalErrors(book: BookDocument) {
  const ids = new Map<string, string>();
  function* register(id: string, path: string, kind: string) {
    if (id === "root") yield { instancePath: path, message: "root は予約語です。" };
    if (ids.has(id)) yield { instancePath: path, message: `ID ${id} が重複しています。` };
    ids.set(id, kind);
  }
  yield* register(book.book.id, "/book/id", "book");
  for (const kind of ["nodes", "edges", "sources", "terms", "issues"] as const) {
    for (const [index, entity] of book[kind].entries()) {
      yield* register(entity.id, `/${kind}/${index}/id`, kind);
    }
  }

  function* reference(id: string, path: string, ...kinds: string[]) {
    if (!kinds.includes(ids.get(id) ?? "")) {
      yield { instancePath: path, message: `参照先 ${id} が ${kinds.join(" または ")} に存在しません。` };
    }
  }
  function* references(values: string[], path: string, ...kinds: string[]) {
    for (const [i, id] of values.entries()) yield* reference(id, `${path}/${i}`, ...kinds);
  }

  yield* references(book.roots, "/roots", "nodes");
  for (const kind of ["nodes", "edges", "terms", "issues"] as const) {
    for (const [i, entity] of book[kind].entries()) {
      const path = `/${kind}/${i}`;
      yield* references(entity.refs, path + "/refs", "sources");
      if ("children" in entity) yield* references(entity.children, path + "/children", "nodes");
      if ("stages" in entity) yield* references(entity.stages, path + "/stages", "nodes");
      if ("targets" in entity) yield* references(entity.targets, path + "/targets", "nodes", "edges");
      if ("scope" in entity) {
        if (entity.scope !== "root") yield* reference(entity.scope, path + "/scope", "nodes");
        yield* references(entity.parents, path + "/parents", "nodes");
        yield* reference(entity.target, path + "/target", "nodes");
      }
    }
  }
  yield* refinementErrors(book);

  const scopes = new Map(book.nodes.map(node => [node.id, new Set(node.children)]));
  scopes.set("root", new Set(book.roots));
  for (const [i, edge] of book.edges.entries()) {
    const members = scopes.get(edge.scope);
    if (!members) continue;
    for (const [j, parent] of edge.parents.entries()) {
      if (ids.get(parent) === "nodes" && !members.has(parent)) {
        yield { instancePath: `/edges/${i}/parents/${j}`, message: `前提 ${parent} は範囲 ${edge.scope} の直下にありません。` };
      }
    }
    if (ids.get(edge.target) === "nodes" && !members.has(edge.target)) {
      yield { instancePath: `/edges/${i}/target`, message: `結論 ${edge.target} は範囲 ${edge.scope} の直下にありません。` };
    }
  }
}

function* refinementErrors(book: BookDocument) {
  const indices = new Map(book.nodes.map((node, i) => [node.id, i]));
  const active = new Set<string>();
  const finished = new Set<string>();
  for (const root of book.roots) {
    const index = indices.get(root);
    if (index === undefined || finished.has(root)) continue;
    const stack = [{ index, next: 0 }];
    active.add(root);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const node = book.nodes[frame.index];
      if (frame.next === node.children.length) {
        active.delete(node.id);
        finished.add(node.id);
        stack.pop();
        continue;
      }
      const offset = frame.next++;
      const child = node.children[offset];
      const childIndex = indices.get(child);
      if (active.has(child)) {
        yield { instancePath: `/nodes/${frame.index}/children/${offset}`, message: `${node.id} から ${child} へ戻るため詳細化が循環します。` };
      } else if (childIndex !== undefined && !finished.has(child)) {
        active.add(child);
        stack.push({ index: childIndex, next: 0 });
      }
    }
  }
  for (const [i, node] of book.nodes.entries()) {
    if (!finished.has(node.id)) yield { instancePath: `/nodes/${i}/id`, message: `入口から ${node.id} に到達できません。` };
  }
}
