import { ok } from "node:assert";
import { digest, plan } from "../.agents/skills/book-review/scripts/plan.mjs";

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

export function leanPlan(scope, book, blocks, coverage) {
  const chapters = Object.keys(scope).filter((c) => c !== "cross");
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
  const excluded = new Set(
    coverage.filter((r) => r.status !== "採用").map((r) => r.block),
  );
  const relative = new Set(),
    risk = new Set(),
    logic = new Set();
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
    if (byChapter.size > 1)
      for (const ref of byChapter.values()) relative.add(ref);
    const uncertain =
      ["implicit", "interpretation"].includes(item.origin) || item.targets;
    for (const ref of refs) {
      if (uncertain) relative.add(ref);
      if (uncertain) risk.add(ref);
      if (item.parents && (item.parents.length > 1 || uncertain))
        logic.add(ref);
    }
  }
  function build(role, group) {
    const cross = group[0] === "cross";
    const ids = new Set(group.flatMap((c) => scope[c].ids));
    const local = new Set(group.flatMap((c) => scope[c].blocks));
    const raw = new Set();
    if (!cross) {
      for (const id of [...ids]) {
        const item = entities.get(id);
        for (const ref of item.refs ?? [])
          if (
            risk.has(ref) ||
            (role === "claude" && logic.has(ref) && item.parents?.length > 1)
          )
            ids.add(ref);
      }
      for (const id of local)
        if (
          role === "codex" ||
          (["claude", "antigravity"].includes(role) && excluded.has(id))
        )
          raw.add(id);
      for (const id of ids) {
        const src = sources.get(id);
        if (!src) continue;
        if (
          role !== "codex" &&
          (risk.has(id) || (role === "claude" && logic.has(id)))
        )
          raw.add(src.block);
      }
    }
    const quotes = [...ids].filter(
      (id) => sources.has(id) && (!cross || relative.has(id)),
    );
    const chapter = group.join("-");
    const selected = blocks.filter((b) => raw.has(b.block)).map((b) => b.block);
    const sorted = [...ids].sort();
    const key = digest([
      group.map((c) => scope[c].key),
      sorted.map((id) => entities.get(id)),
      selected,
      quotes,
    ]);
    return {
      chapter,
      chapters: group,
      ids: sorted,
      blocks: selected,
      quotes,
      key,
    };
  }
  const result = {};
  for (const role of ["codex", "claude", "antigravity", "reader"]) {
    const groups = [];
    const batch = role === "claude" || role === "antigravity";
    for (const ch of chapters) {
      const last = groups.at(-1);
      if (
        batch &&
        last &&
        last.length < 3 &&
        [...last, ch].reduce((n, c) => n + scope[c].blocks.length, 0) <= 72
      )
        last.push(ch);
      else groups.push([ch]);
    }
    result[role] = [...groups, ["cross"]].map((group) => build(role, group));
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
  const tasks = Object.values(leanPlan(scope, book, blocks, coverage)).flat();
  const length = (bs) => bs.reduce((n, b) => n + [...b.raw].length, 0);
  const extraction = Object.fromEntries(
    chapters.map((c) => [c, length(context(blocks, scope[c].blocks))]),
  );
  const extract = Object.values(extraction).reduce((n, x) => n + x, 0);
  let fullRaw = extract + 4 * length(blocks),
    fullQuotes = 0;
  for (const [chapter, task] of Object.entries(scope)) {
    const ids = new Set(task.ids);
    const sources = book.sources.filter((s) => ids.has(s.id));
    fullQuotes += 4 * sources.reduce((n, s) => n + [...s.quote].length, 0);
    if (chapter === "cross") continue;
    const need = new Set([
      ...context(blocks, task.blocks).map((b) => b.block),
      ...sources.map((s) => s.block),
    ]);
    fullRaw += 4 * length(blocks.filter((b) => need.has(b.block)));
  }
  let raw = 0,
    quotes = 0;
  for (const task of tasks) {
    const selected = blocks.filter((b) => task.blocks.includes(b.block));
    raw += length(selected);
    quotes += evidenceBook(book, task, selected).sources.reduce(
      (n, s) => n + [...(s.quote ?? "")].length,
      0,
    );
  }
  return {
    fullCalls: chapters.length * 6 + 4,
    fullRaw,
    fullQuotes,
    extraction,
    calls: tasks.length + chapters.length * 2,
    extract,
    raw,
    quotes,
    total: extract + raw,
    original: length(blocks),
  };
}
