import { ok } from "node:assert";
import {
  digest,
  groupChapters,
  plan,
} from "../.agents/skills/book-review/scripts/plan.mjs";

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

const SKELETON_FULLTEXT_MAX_CHARS = 60000;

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
  function buildSkeleton() {
    const ids = new Set();
    for (const id of book.roots ?? []) {
      if (entities.has(id)) ids.add(id);
    }
    for (const e of book.edges ?? []) {
      if (e.scope === "root") ids.add(e.id);
    }
    for (const t of book.terms ?? []) ids.add(t.id);
    for (const iss of book.issues ?? []) ids.add(iss.id);
    for (const id of [...ids]) {
      const item = entities.get(id);
      for (const ref of item?.refs ?? []) {
        if (sources.has(ref)) ids.add(ref);
      }
    }
    const sorted = [...ids].sort();
    const watchItems = watchTargets(book, ids);
    const totalChars = blocks.reduce((n, b) => n + [...b.raw].length, 0);
    let selected;
    if (totalChars <= SKELETON_FULLTEXT_MAX_CHARS) {
      selected = blocks.map((b) => b.block);
    } else {
      const refBlocks = [
        ...new Set(
          sorted
            .map((id) => sources.get(id)?.block)
            .filter((b) => b !== undefined),
        ),
      ];
      selected = refBlocks.length
        ? context(blocks, refBlocks).map((b) => b.block)
        : [];
    }
    const quotes = sorted.filter((id) => sources.has(id));
    const meta = stripCover(book.book);
    const key = digest([
      "skeleton",
      meta,
      book.roots,
      sorted.map((id) => entities.get(id)),
      selected,
      watchItems,
    ]);
    const base = {
      stage: "skeleton",
      chapter: "skeleton",
      chapters: ["skeleton"],
      ids: sorted,
      blocks: selected,
      quotes,
      watchItems,
      key,
    };
    const reading = {
      stage: "skeleton",
      chapter: "skeleton",
      chapters: ["skeleton"],
      blocks: [],
      ids: sorted,
      key: digest(["skeleton-reading", meta, book.roots, sorted.map((id) => entities.get(id))]),
    };
    return {
      reading,
      codex: { ...base },
      claude: { ...base },
      antigravity: { ...base },
      reader: { ...base },
    };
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
  const skeleton = buildSkeleton();
  const result = {
    groups,
    skeleton,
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
  const out = { ...book };
  for (const k of ["nodes", "edges", "terms", "issues", "sources"])
    out[k] = book[k].filter((x) => ids.has(x.id));
  out.sources = out.sources.map((s) => {
    if (!quotes.has(s.id)) return { id: s.id, block: s.block };
    const line = raw.get(s.block);
    if (line === undefined) return s;
    const start = line.indexOf(s.quote);
    ok(start >= 0);
    const { quote, ...rest } = s;
    return { ...rest, quoteRange: [start, start + quote.length] };
  });
  return out;
}

export function estimate(book, blocks, coverage, chapters) {
  const scope = plan(book, blocks, coverage, chapters);
  const assignments = leanPlan(scope, book, blocks, coverage);
  const skeletonTasks = ["codex", "claude", "antigravity", "reader"].map(
    (role) => assignments.skeleton[role],
  );
  const verifyTasks = [
    ...skeletonTasks,
    ...["codex", "claude", "antigravity", "reader"].flatMap(
      (role) => assignments[role],
    ),
  ];
  const length = (bs) => bs.reduce((n, b) => n + [...b.raw].length, 0);
  const extraction = Object.fromEntries(
    assignments.extract.map((g) => [
      g.chapter,
      length(context(blocks, g.blocks)),
    ]),
  );
  const extract = Object.values(extraction).reduce((n, x) => n + x, 0);
  let raw = 0,
    quotes = 0;
  for (const task of verifyTasks) {
    const selected = blocks.filter((b) => task.blocks.includes(b.block));
    raw += length(selected);
    quotes += evidenceBook(book, task, selected).sources.reduce(
      (n, s) => n + [...(s.quote ?? "")].length,
      0,
    );
  }
  return {
    extraction,
    calls:
      verifyTasks.length +
      assignments.extract.length +
      1 +
      assignments.reading.length,
    extract,
    raw,
    quotes,
    total: extract + raw,
    original: length(blocks),
  };
}
