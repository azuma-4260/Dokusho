import { createHash } from "node:crypto";
import { ok } from "node:assert";
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const digest = (value) => hash(JSON.stringify(value));
export function groupChapters(
  blocks,
  chapters,
  { maxChapters = 3, maxBlocks = 72, maxChars = 6000 } = {},
) {
  const byChapter = new Map(chapters.map((c) => [c, []]));
  for (const b of blocks) {
    const ch = b.block.split(".")[0];
    if (byChapter.has(ch)) byChapter.get(ch).push(b);
  }
  const groups = [];
  for (const ch of chapters) {
    const local = byChapter.get(ch) ?? [];
    ok(local.length);
    const chBlocks = local.map((b) => b.block);
    const chChars = local.reduce((n, b) => n + [...b.raw].length, 0);
    const last = groups.at(-1);
    if (
      last &&
      last.chapters.length < maxChapters &&
      last.blocks.length + chBlocks.length <= maxBlocks &&
      last.charCount + chChars <= maxChars
    ) {
      last.chapters.push(ch);
      last.blocks.push(...chBlocks);
      last.charCount += chChars;
      last.id = last.chapters.join("-");
    } else {
      groups.push({
        id: ch,
        chapters: [ch],
        blocks: [...chBlocks],
        charCount: chChars,
      });
    }
  }
  return groups;
}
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
    const localRoots = ids.filter((id) => book.roots.includes(id));
    const key = digest([
      localRoots,
      ids.map((id) => entities.get(id)),
      local,
      ledger,
      ids.map((id) => rows.get(entities.get(id).block)),
    ]);
    result[chapter] = { key, ids, blocks: names };
    if (!ids.length && ledger.every((row) => row?.status === "非本文"))
      result[chapter].skipReading = true;
  }
  return result;
}

export function computeImpact(
  before,
  after,
  blocks,
  groups,
  fixes = [],
  priorFindings = [],
) {
  const indexBook = (book) =>
    new Map(
      [
        ...book.nodes,
        ...book.edges,
        ...book.terms,
        ...book.issues,
        ...book.sources,
      ].map((x) => [x.id, x]),
    );
  const beforeEntities = indexBook(before.book);
  const afterEntities = indexBook(after.book);
  const changedIds = new Set();
  const changedBlocks = new Set();
  let skeletonChanged = false;

  const stripCover = (meta) => {
    if (!meta || typeof meta !== "object") return meta;
    const { cover, ...rest } = meta;
    return rest;
  };
  if (
    JSON.stringify(stripCover(before.book.book)) !==
    JSON.stringify(stripCover(after.book.book))
  ) {
    skeletonChanged = true;
  }
  const beforeRoots = new Set(before.book.roots ?? []);
  const afterRoots = new Set(after.book.roots ?? []);
  if (JSON.stringify(before.book.roots) !== JSON.stringify(after.book.roots)) {
    skeletonChanged = true;
    for (const id of new Set([...beforeRoots, ...afterRoots])) {
      if (beforeRoots.has(id) !== afterRoots.has(id)) changedIds.add(id);
    }
  }
  for (const id of new Set([...beforeEntities.keys(), ...afterEntities.keys()])) {
    if (
      JSON.stringify(beforeEntities.get(id)) !==
      JSON.stringify(afterEntities.get(id))
    ) {
      changedIds.add(id);
    }
  }
  const beforeCov = new Map((before.coverage ?? []).map((r) => [r.block, r]));
  const afterCov = new Map((after.coverage ?? []).map((r) => [r.block, r]));
  for (const b of new Set([...beforeCov.keys(), ...afterCov.keys()])) {
    const aRow = beforeCov.get(b);
    const bRow = afterCov.get(b);
    if (JSON.stringify(aRow) !== JSON.stringify(bRow)) {
      changedBlocks.add(b);
      for (const id of aRow?.ids ?? []) changedIds.add(id);
      for (const id of bRow?.ids ?? []) changedIds.add(id);
    }
  }
  const fixSet = new Set(fixes);
  let hasCriticalFix = false;
  for (const f of priorFindings) {
    if (!fixSet.has(f.id)) continue;
    if (f.severity === "critical") hasCriticalFix = true;
    if (f.target) changedIds.add(f.target);
    for (const b of f.blocks ?? []) changedBlocks.add(b);
  }

  const addMapSet = (map, key, val) => {
    if (!key || !val) return;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(val);
  };
  const outgoingEdges = new Map();
  const edgeRecords = new Map();
  const childrenOf = new Map();
  const parentsOf = new Map();
  const termsByNode = new Map();
  const termStages = new Map();
  const issuesByTarget = new Map();
  const issueTargets = new Map();
  const refsOf = new Map();
  const entitiesByRef = new Map();
  const sourceBlock = new Map();
  const sourcesByBlock = new Map();
  const skeletonIds = new Set();

  for (const book of [before.book, after.book]) {
    for (const r of book.roots ?? []) skeletonIds.add(r);
    for (const s of book.sources ?? []) {
      sourceBlock.set(s.id, s.block);
      addMapSet(sourcesByBlock, s.block, s.id);
    }
    for (const n of book.nodes ?? []) {
      for (const c of n.children ?? []) {
        addMapSet(childrenOf, n.id, c);
        addMapSet(parentsOf, c, n.id);
      }
      for (const ref of n.refs ?? []) {
        addMapSet(refsOf, n.id, ref);
        addMapSet(entitiesByRef, ref, n.id);
      }
    }
    for (const e of book.edges ?? []) {
      if (e.scope === "root") skeletonIds.add(e.id);
      if (!edgeRecords.has(e.id)) edgeRecords.set(e.id, []);
      edgeRecords.get(e.id).push(e);
      for (const p of e.parents ?? []) addMapSet(outgoingEdges, p, e.id);
      for (const ref of e.refs ?? []) {
        addMapSet(refsOf, e.id, ref);
        addMapSet(entitiesByRef, ref, e.id);
      }
    }
    for (const t of book.terms ?? []) {
      skeletonIds.add(t.id);
      for (const st of t.stages ?? []) {
        addMapSet(termStages, t.id, st);
        addMapSet(termsByNode, st, t.id);
      }
      for (const ref of t.refs ?? []) {
        addMapSet(refsOf, t.id, ref);
        addMapSet(entitiesByRef, ref, t.id);
      }
    }
    for (const iss of book.issues ?? []) {
      skeletonIds.add(iss.id);
      for (const tg of iss.targets ?? []) {
        addMapSet(issueTargets, iss.id, tg);
        addMapSet(issuesByTarget, tg, iss.id);
      }
      for (const ref of iss.refs ?? []) {
        addMapSet(refsOf, iss.id, ref);
        addMapSet(entitiesByRef, ref, iss.id);
      }
    }
  }

  for (const b of changedBlocks) {
    for (const sid of sourcesByBlock.get(b) ?? []) {
      changedIds.add(sid);
      for (const eid of entitiesByRef.get(sid) ?? []) changedIds.add(eid);
    }
  }

  const visited = new Set();
  const queue = [...changedIds];
  for (const id of queue) visited.add(id);
  const enqueue = (id) => {
    if (!id || id === "root" || visited.has(id)) return;
    visited.add(id);
    queue.push(id);
  };

  while (queue.length) {
    const id = queue.shift();
    for (const eid of outgoingEdges.get(id) ?? []) enqueue(eid);
    for (const e of edgeRecords.get(id) ?? []) {
      for (const p of e.parents ?? []) enqueue(p);
      enqueue(e.target);
      if (e.scope && e.scope !== "root") enqueue(e.scope);
    }
    for (const c of childrenOf.get(id) ?? []) enqueue(c);
    for (const p of parentsOf.get(id) ?? []) enqueue(p);
    for (const tid of termsByNode.get(id) ?? []) {
      enqueue(tid);
      for (const st of termStages.get(tid) ?? []) enqueue(st);
    }
    for (const st of termStages.get(id) ?? []) enqueue(st);
    for (const iid of issuesByTarget.get(id) ?? []) {
      enqueue(iid);
      for (const tg of issueTargets.get(iid) ?? []) enqueue(tg);
    }
    for (const tg of issueTargets.get(id) ?? []) enqueue(tg);
    for (const eid of entitiesByRef.get(id) ?? []) enqueue(eid);
  }

  const impactedBlocks = new Set(changedBlocks);
  for (const id of visited) {
    if (sourceBlock.has(id)) impactedBlocks.add(sourceBlock.get(id));
    for (const ref of refsOf.get(id) ?? []) {
      if (sourceBlock.has(ref)) impactedBlocks.add(sourceBlock.get(ref));
    }
  }

  const chapterToGroup = new Map();
  for (const g of groups) {
    for (const ch of g.chapters) chapterToGroup.set(ch, g.id);
  }
  const affectedGroupSet = new Set();
  for (const b of impactedBlocks) {
    const ch = b.split(".")[0];
    if (chapterToGroup.has(ch)) affectedGroupSet.add(chapterToGroup.get(ch));
  }
  const affectedGroups = groups
    .map((g) => g.id)
    .filter((id) => affectedGroupSet.has(id));

  let skeletonAffected = skeletonChanged;
  if (!skeletonAffected) {
    for (const id of visited) {
      if (skeletonIds.has(id)) {
        skeletonAffected = true;
        break;
      }
    }
  }

  const entityGroups = (item) => {
    const gs = new Set();
    for (const ref of item?.refs ?? []) {
      const b = sourceBlock.get(ref);
      if (b && chapterToGroup.has(b.split(".")[0]))
        gs.add(chapterToGroup.get(b.split(".")[0]));
    }
    return gs;
  };
  let crossAffected = affectedGroups.length > 1 || hasCriticalFix;
  if (!crossAffected) {
    for (const id of visited) {
      for (const ent of [beforeEntities.get(id), afterEntities.get(id)]) {
        if (!ent) continue;
        if (
          ["implicit", "interpretation"].includes(ent.origin) ||
          Array.isArray(ent.stages) ||
          Array.isArray(ent.targets)
        ) {
          crossAffected = true;
          break;
        }
        if (entityGroups(ent).size > 1) {
          crossAffected = true;
          break;
        }
        if (Array.isArray(ent.parents)) {
          const gs = new Set(entityGroups(ent));
          for (const pid of [...ent.parents, ent.target]) {
            for (const g of entityGroups(
              afterEntities.get(pid) ?? beforeEntities.get(pid),
            ))
              gs.add(g);
          }
          if (gs.size > 1) {
            crossAffected = true;
            break;
          }
        }
      }
      if (crossAffected) break;
    }
  }

  const hasAnyChange =
    changedIds.size > 0 || changedBlocks.size > 0 || skeletonChanged;
  if (
    hasAnyChange &&
    !affectedGroups.length &&
    !skeletonAffected &&
    !crossAffected
  ) {
    return {
      impactedIds: [...visited].sort(),
      impactedBlocks: [...impactedBlocks].sort(),
      affectedGroups: groups.map((g) => g.id),
      skeletonAffected: true,
      crossAffected: true,
      hasCriticalFix,
    };
  }
  return {
    impactedIds: [...visited].sort(),
    impactedBlocks: [...impactedBlocks].sort(),
    affectedGroups,
    skeletonAffected,
    crossAffected,
    hasCriticalFix,
  };
}
