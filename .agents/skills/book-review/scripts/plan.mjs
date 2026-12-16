import { createHash } from "node:crypto";
import { ok } from "node:assert";
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const digest = (value) => hash(JSON.stringify(value));
export function plan(book, blocks, coverage, chapters) {
  const entities = new Map(
    [
      ...book.nodes,
      ...book.edges,
      ...book.terms,
      ...book.issues,
      ...book.sources,
    ].map((x) => [x.id, x]),
  );
  const nodeIds = new Set(book.nodes.map((x) => x.id));
  const rows = new Map(coverage.map((row) => [row.block, row]));
  const result = {};
  for (const chapter of chapters) {
    const local = blocks.filter((b) => b.block.split(".")[0] === chapter);
    ok(local.length);
    const names = local.map((b) => b.block);
    const ledger = names.map((name) => rows.get(name));
    const direct = new Set(
      book.sources.filter((x) => names.includes(x.block)).map((x) => x.id),
    );
    for (const row of ledger)
      for (const id of row?.ids ?? []) {
        ok(entities.has(id));
        direct.add(id);
      }
    const linked = new Set(direct);
    if (direct.size) {
      for (const item of entities.values()) {
        if ((item.refs ?? []).some((ref) => direct.has(ref)))
          linked.add(item.id);
      }
      const ownNodes = new Set([...linked].filter((id) => nodeIds.has(id)));
      const localNodes = new Set(
        [...ownNodes].filter((id) => {
          const refs = entities.get(id).refs ?? [];
          return (
            direct.has(id) ||
            (refs.length > 0 && refs.every((ref) => direct.has(ref)))
          );
        }),
      );
      const touchedNodes = new Set(ownNodes);
      for (const id of [...linked]) {
        const item = entities.get(id);
        for (const other of [
          item.scope,
          item.target,
          ...(item.parents ?? []),
          ...(item.stages ?? []),
          ...(item.targets ?? []),
        ]) {
          if (!other || other === "root") continue;
          linked.add(other);
          if (nodeIds.has(other)) touchedNodes.add(other);
        }
      }
      for (const edge of book.edges) {
        if (
          localNodes.has(edge.target) ||
          edge.parents.some((parent) => localNodes.has(parent))
        ) {
          linked.add(edge.id);
          touchedNodes.add(edge.target);
          for (const parent of edge.parents) touchedNodes.add(parent);
          if (edge.scope !== "root" && nodeIds.has(edge.scope))
            touchedNodes.add(edge.scope);
        }
      }
      for (const id of touchedNodes) linked.add(id);
      for (const term of book.terms) {
        if (term.stages.some((stage) => touchedNodes.has(stage)))
          linked.add(term.id);
      }
      for (const issue of book.issues) {
        if (issue.targets.some((target) => linked.has(target)))
          linked.add(issue.id);
      }
      for (const id of [...linked]) {
        const item = entities.get(id);
        const isLocalNode = localNodes.has(id);
        const isLocalEdge =
          Array.isArray(item.parents) &&
          item.parents.every((parent) => localNodes.has(parent)) &&
          localNodes.has(item.target);
        const isLocalIssue =
          Array.isArray(item.targets) &&
          item.targets.some((target) => localNodes.has(target));
        if (isLocalNode || isLocalEdge || isLocalIssue) {
          for (const ref of item.refs ?? []) linked.add(ref);
        }
      }
    }
    const ids = [...linked].sort();
    const key = digest([
      book.book,
      book.roots,
      ids.map((id) => entities.get(id)),
      local,
      ledger,
      ids.map((id) => rows.get(entities.get(id).block)),
    ]);
    result[chapter] = { key, ids, blocks: names };
  }
  result.cross = {
    key: digest([book, coverage]),
    ids: [...entities.keys()],
    blocks: [],
  };
  return result;
}
