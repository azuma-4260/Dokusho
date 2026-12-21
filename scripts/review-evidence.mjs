import { ok } from "node:assert";
import {
  digest,
  groupChapters,
  plan,
} from "../.agents/skills/book-review/scripts/plan.mjs";

export const SKELETON_EXTRACT_LIMITS = {
  maxChapters: 10,
  maxBlocks: 180,
  maxChars: 15000,
};

export function slimBlocks(blocks) {
  let prev = null;
  return blocks.map((block) => {
    const out = { block: block.block };
    if (!prev || block.chapter !== prev.chapter) {
      if (block.chapter !== undefined) out.chapter = block.chapter;
    }
    if (!prev || block.section !== prev.section) {
      if (block.section !== undefined) out.section = block.section;
    }
    if (!prev || block.page !== prev.page) {
      if (block.page !== undefined) out.page = block.page;
    }
    out.raw = block.raw;
    if (block.clean !== undefined && block.clean !== block.raw)
      out.clean = block.clean;
    if (Array.isArray(block.flags) && block.flags.length)
      out.flags = block.flags;
    prev = block;
    return out;
  });
}

export function slimCoverage(coverageRows) {
  const kept = [];
  const nonBody = [];
  for (const r of coverageRows) {
    if (r.status === "採用") continue;
    if (r.status === "非本文") {
      nonBody.push(r.block);
      continue;
    }
    kept.push(r);
  }
  if (nonBody.length) kept.push({ status: "非本文", blocks: nonBody });
  return kept;
}

function slimMeta(meta) {
  if (!meta || typeof meta !== "object") return meta;
  if (meta.cover === null) {
    const { cover, ...rest } = meta;
    return rest;
  }
  return meta;
}

function pruneNodes(nodes, idSet) {
  return nodes
    .filter((x) => idSet.has(x.id))
    .map((n) => {
      if (!Array.isArray(n.children)) return n;
      const kept = n.children.filter((c) => idSet.has(c));
      if (kept.length === n.children.length) return n;
      return {
        ...n,
        children: kept,
        subNodeCount: n.children.length - kept.length,
      };
    });
}

export function slimGraph(graph, ids) {
  const idSet = new Set(ids);
  const { sources: _sources, ...rest } = graph;
  return {
    ...rest,
    book: slimMeta(graph.book),
    nodes: pruneNodes(graph.nodes, idSet),
    edges: graph.edges.filter((x) => idSet.has(x.id)),
    terms: graph.terms.filter((x) => idSet.has(x.id)),
    issues: graph.issues.filter((x) => idSet.has(x.id)),
  };
}

export function context(blocks, requested) {
  const ids = new Set(requested);
  const indices = new Set();
  for (const [i, b] of blocks.entries())
    if (ids.delete(b.block)) {
      for (const j of [i - 1, i, i + 1]) if (blocks[j]) indices.add(j);
    }
  ok(!ids.size);
  return blocks.filter((_, i) => indices.has(i));
}

export function watchTargets(book, ids) {
  const idSet = ids instanceof Set ? ids : new Set(ids);
  const targets = new Set();
  for (const node of book.nodes) {
    if (
      idSet.has(node.id) &&
      (node.origin === "implicit" || node.origin === "interpretation")
    )
      targets.add(node.id);
  }
  for (const edge of book.edges) {
    if (
      idSet.has(edge.id) &&
      (edge.origin === "implicit" ||
        edge.origin === "interpretation" ||
        (Array.isArray(edge.parents) && edge.parents.length > 1))
    )
      targets.add(edge.id);
  }
  for (const issue of book.issues) {
    if (idSet.has(issue.id)) targets.add(issue.id);
  }
  return [...targets].sort();
}

export function skeletonPlan(book, blocks, chapters) {
  const ids = new Set([
    ...book.roots,
    ...book.edges.filter(edge => edge.scope === "root").map(edge => edge.id),
    ...book.terms.map(term => term.id),
    ...book.issues.map(issue => issue.id),
  ]);
  const sources = new Map(book.sources.map(source => [source.id, source]));
  const entities = new Map(
    [...book.nodes, ...book.edges, ...book.terms, ...book.issues, ...book.sources]
      .map(item => [item.id, item]),
  );
  for (const id of [...ids]) {
    for (const ref of entities.get(id)?.refs ?? []) if (sources.has(ref)) ids.add(ref);
  }
  const sorted = [...ids].sort();
  const watchItems = watchTargets(book, ids);
  const quotes = sorted.filter(id => sources.has(id));
  const selected = blocks.reduce((size, block) => size + [...block.raw].length, 0) <= 60000
    ? blocks.map(block => block.block)
    : context(blocks, quotes.map(id => sources.get(id).block)).map(block => block.block);
  const { cover, ...meta } = book.book;
  const graph = sorted.map(id => entities.get(id));
  const scope = { stage: "skeleton", chapter: "skeleton", chapters: ["skeleton"], ids: sorted };
  const review = {
    ...scope, blocks: selected, quotes, watchItems,
    key: digest(["skeleton", meta, book.roots, graph, selected, watchItems]),
  };
  return {
    extract: groupChapters(blocks, chapters, SKELETON_EXTRACT_LIMITS).map(group => ({
      stage: "extract", chapter: group.id, chapters: group.chapters, blocks: group.blocks, ids: [],
    })),
    reading: [{ ...scope, blocks: [], key: digest(["skeleton-reading", meta, book.roots, graph]) }],
    codex: [review],
    claude: [review],
    antigravity: [review],
    reader: [review],
  };
}

export function leanPlan(scope, book, blocks, coverage) {
  const chapters = Object.keys(scope);
  const nodes = new Map(book.nodes.map((n) => [n.id, n]));
  const sources = new Map(book.sources.map((s) => [s.id, s]));
  const entities = new Map(
    [
      ...book.nodes,
      ...book.edges,
      ...book.terms,
      ...book.issues,
      ...book.sources,
    ].map((x) => [x.id, x]),
  );
  const groups = groupChapters(blocks, chapters);
  const chapterToGroup = new Map();
  for (const g of groups) {
    for (const ch of g.chapters) chapterToGroup.set(ch, g.id);
  }
  const relative = new Set(),
    risk = new Set(),
    logic = new Set();
  const multiChapterEntities = new Set();
  for (const item of [
    ...book.nodes,
    ...book.edges,
    ...book.terms,
    ...book.issues,
  ]) {
    const refs = new Set(item.refs ?? []);
    for (const id of [
      ...(item.parents ?? []),
      item.target,
      ...(item.stages ?? []),
    ]) {
      for (const ref of nodes.get(id)?.refs ?? []) refs.add(ref);
    }
    const byChapter = new Map();
    for (const ref of item.refs ?? []) {
      const chapter = sources.get(ref).block.split(".")[0];
      if (!byChapter.has(chapter)) byChapter.set(chapter, ref);
    }
    if (byChapter.size > 1) {
      multiChapterEntities.add(item.id);
      for (const ref of byChapter.values()) relative.add(ref);
    }
    const uncertain =
      ["implicit", "interpretation"].includes(item.origin) || item.targets;
    for (const ref of refs) {
      if (uncertain) relative.add(ref);
      if (uncertain) risk.add(ref);
      if (item.parents && (item.parents.length > 1 || uncertain))
        logic.add(ref);
    }
  }
  function stripCover(meta) {
    if (!meta || typeof meta !== "object") return meta;
    const { cover, ...rest } = meta;
    return rest;
  }
  function buildCrossLight() {
    const ids = new Set();
    const raw = new Set();
    const addRefs = (item, includeRaw = false) => {
      for (const ref of item?.refs ?? []) {
        const src = sources.get(ref);
        if (!src) continue;
        ids.add(ref);
        if (includeRaw) raw.add(src.block);
      }
    };
    const itemGroups = (item) => {
      const gs = new Set();
      for (const ref of item?.refs ?? []) {
        const src = sources.get(ref);
        if (src) gs.add(chapterToGroup.get(src.block.split(".")[0]));
      }
      return gs;
    };
    for (const id of book.roots ?? []) {
      if (entities.has(id)) ids.add(id);
    }
    for (const id of multiChapterEntities) {
      ids.add(id);
      addRefs(entities.get(id), true);
    }
    for (const e of book.edges ?? []) {
      const gs = new Set(itemGroups(e));
      for (const pid of [...(e.parents ?? []), e.target]) {
        for (const g of itemGroups(nodes.get(pid))) gs.add(g);
      }
      const isBoundary = gs.size > 1;
      const isAi = ["implicit", "interpretation"].includes(e.origin);
      if (isBoundary || isAi || multiChapterEntities.has(e.id)) {
        ids.add(e.id);
        for (const pid of e.parents ?? []) ids.add(pid);
        if (e.target) ids.add(e.target);
        if (e.scope && e.scope !== "root") ids.add(e.scope);
        addRefs(e, true);
        if (isBoundary) {
          for (const pid of [...(e.parents ?? []), e.target]) {
            addRefs(nodes.get(pid), true);
          }
        }
      }
    }
    for (const n of book.nodes ?? []) {
      if (["implicit", "interpretation"].includes(n.origin)) {
        ids.add(n.id);
        addRefs(n, true);
      }
    }
    for (const t of book.terms ?? []) {
      ids.add(t.id);
      for (const st of t.stages ?? []) {
        if (entities.has(st)) ids.add(st);
      }
      addRefs(t, true);
    }
    for (const iss of book.issues ?? []) {
      ids.add(iss.id);
      for (const tg of iss.targets ?? []) {
        if (entities.has(tg)) ids.add(tg);
      }
      addRefs(iss, true);
    }
    const watchItems = watchTargets(book, ids);
    for (const id of watchItems) addRefs(entities.get(id), true);
    const sorted = [...ids].sort();
    const selected = blocks.filter((b) => raw.has(b.block)).map((b) => b.block);
    const quotes = sorted.filter((id) => sources.has(id));
    const key = digest([
      "cross-light",
      stripCover(book.book),
      book.roots,
      sorted.map((id) => entities.get(id)),
      selected,
      quotes,
      watchItems,
    ]);
    return {
      stage: "cross-light",
      chapter: "cross",
      chapters: ["cross"],
      ids: sorted,
      blocks: selected,
      quotes,
      watchItems,
      key,
    };
  }
  function build(role, group) {
    const ids = new Set(group.flatMap((c) => scope[c].ids));
    const local = new Set(group.flatMap((c) => scope[c].blocks));
    const raw = new Set();
    for (const b of context(blocks, [...local])) raw.add(b.block);
    for (const id of [...ids]) {
      const item = entities.get(id);
      if (!item) continue;
      for (const ref of item.refs ?? []) {
        const src = sources.get(ref);
        if (src) raw.add(src.block);
        if (
          risk.has(ref) ||
          (role === "claude" && logic.has(ref) && item.parents?.length > 1)
        )
          ids.add(ref);
      }
      for (const dep of [
        ...(item.parents ?? []),
        item.target,
        ...(item.stages ?? []),
        ...(item.targets ?? []),
      ]) {
        for (const ref of entities.get(dep)?.refs ?? []) {
          const src = sources.get(ref);
          if (src) raw.add(src.block);
        }
      }
    }
    for (const id of ids) {
      const src = sources.get(id);
      if (src) raw.add(src.block);
    }
    const watchItems = watchTargets(book, ids);
    const quotes = [...ids].filter((id) => sources.has(id));
    const chapter = group.join("-");
    const selected = blocks.filter((b) => raw.has(b.block)).map((b) => b.block);
    const sorted = [...ids].sort();
    const key = digest([
      group.map((c) => scope[c].key),
      sorted.map((id) => entities.get(id)),
      selected,
      quotes,
      watchItems,
    ]);
    return {
      stage: "detail",
      chapter,
      chapters: group,
      ids: sorted,
      blocks: selected,
      quotes,
      watchItems,
      key,
    };
  }
  const readingGroups = groups.filter((g) =>
    g.chapters.some((ch) => !scope[ch].skipReading),
  );
  const result = {
    groups,
    extract: groups.map((g) => ({
      stage: "extract",
      chapter: g.id,
      chapters: g.chapters,
      blocks: g.blocks,
      ids: [],
    })),
    reading: readingGroups.map((g) => {
      const ids = [...new Set(g.chapters.flatMap((c) => scope[c].ids))].sort();
      return {
        stage: "detail",
        chapter: g.id,
        chapters: g.chapters,
        blocks: [],
        ids,
        key: digest([g.chapters.map((c) => scope[c].key), ids]),
      };
    }),
  };
  const crossLight = buildCrossLight();
  for (const role of ["codex", "claude", "antigravity", "reader"]) {
    const active = role === "reader" ? readingGroups : groups;
    const list = active.map((g) => build(role, g.chapters));
    if (role !== "reader") list.push({ ...crossLight });
    result[role] = list;
  }
  return result;
}

export function evidenceBook(book, task, blocks) {
  const ids = new Set(task.ids),
    quotes = new Set(task.quotes);
  const raw = new Map(blocks.map((b) => [b.block, b.raw]));
  const out = { ...book, book: slimMeta(book.book) };
  out.nodes = pruneNodes(book.nodes, ids);
  for (const k of ["edges", "terms", "issues", "sources"])
    out[k] = book[k].filter((x) => ids.has(x.id));
  out.sources = out.sources.map((s) => {
    if (!quotes.has(s.id)) return { id: s.id, block: s.block };
    const line = raw.get(s.block);
    if (line === undefined) return { id: s.id, block: s.block, quote: s.quote };
    const start = line.indexOf(s.quote);
    ok(start >= 0);
    if (start === 0 && s.quote.length === line.length) {
      return { id: s.id, block: s.block };
    }
    return {
      id: s.id,
      block: s.block,
      quoteRange: [start, start + s.quote.length],
    };
  });
  return out;
}

export function estimate(book, blocks, coverage, chapters, { skeleton = false } = {}) {
  const assignments = skeleton
    ? skeletonPlan(book, blocks, chapters)
    : leanPlan(plan(book, blocks, coverage, chapters), book, blocks, coverage);
  const verifyTasks = ["codex", "claude", "antigravity", "reader"].flatMap(
    (role) => assignments[role],
  );
  const length = (bs) => bs.reduce((n, b) => n + [...b.raw].length, 0);
  const byteSize = (value) => Buffer.byteLength(JSON.stringify(value));
  const jsonlBytes = (items) =>
    items.reduce((n, item) => n + Buffer.byteLength(JSON.stringify(item)) + 1, 0);
  const extraction = Object.fromEntries(
    assignments.extract.map((g) => [
      g.chapter,
      length(context(blocks, g.blocks)),
    ]),
  );
  const extract = Object.values(extraction).reduce((n, x) => n + x, 0);
  let payloadBytes = 0;
  for (const g of assignments.extract) {
    const part = context(blocks, g.blocks);
    payloadBytes += byteSize({ blocks: slimBlocks(part) });
  }
  const graphDoc = {
    ...book,
    issues: book.issues.filter((x) => x.kind !== "批判"),
    sources: book.sources.map(({ id }) => ({ id })),
  };
  for (const r of assignments.reading) {
    payloadBytes += byteSize(slimGraph(graphDoc, r.ids));
  }
  let raw = 0,
    quotes = 0;
  for (const task of verifyTasks) {
    const selected = blocks.filter((b) => task.blocks.includes(b.block));
    raw += length(selected);
    const evBook = evidenceBook(book, task, selected);
    quotes += evBook.sources.reduce(
      (n, s) => n + [...(s.quote ?? "")].length,
      0,
    );
    const need = new Set(task.blocks);
    const local = new Set(task.chapters);
    const filteredCov = coverage.filter(
      (r) => need.has(r.block) || local.has(r.block.split(".")[0]),
    );
    payloadBytes +=
      byteSize(evBook) +
      jsonlBytes(slimBlocks(selected)) +
      jsonlBytes(slimCoverage(filteredCov));
  }
  return {
    extraction,
    calls:
      verifyTasks.length +
      assignments.extract.length +
      assignments.reading.length,
    extract,
    raw,
    quotes,
    total: extract + raw,
    original: length(blocks),
    payloadBytes,
    estimatedInputTokens: Math.ceil(payloadBytes / 2.2),
  };
}
