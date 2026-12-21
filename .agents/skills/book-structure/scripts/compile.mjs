import { reviewCoverage } from "../../../../cli/coverage.ts";
import {
  indexChapterBlocks,
  parseRefString,
  resolveAnchor,
  resolveBlockTarget,
  resolveCompactRef,
  segmentRaw,
  snapQuoteToRaw,
} from "./refs.mjs";

const ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const ORIGINS = new Set([
  "explicit",
  "paraphrase",
  "synthesis",
  "implicit",
  "interpretation",
]);
const EDGE_KINDS = new Set([
  "帰結",
  "因果",
  "根拠",
  "定義",
  "具体化",
  "対比",
  "反論",
  "限定",
  "問答",
  "手段",
]);
const ISSUE_KINDS = new Set(["批判", "緊張", "曖昧"]);

function check(ok, message) {
  if (!ok) throw Error(message);
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function checkId(id, label) {
  check(
    typeof id === "string" && ID_RE.test(id) && id !== "root",
    `${label} のIDが不正です: ${String(id)}`,
  );
}

function uniqueStrings(list, label) {
  check(Array.isArray(list), `${label} は配列にしてください`);
  const seen = new Set();
  for (const item of list) {
    check(nonEmpty(item), `${label} に空文字列があります`);
    check(!seen.has(item), `${label} に重複があります: ${item}`);
    seen.add(item);
  }
  return list;
}

function dedupe(list) {
  return [...new Set(list)];
}

function findAnchorOffsetInPage(chars, page, anchor) {
  const pageText = chars.slice(page.start, page.end).join("");
  const idx = pageText.indexOf(anchor);
  check(idx >= 0, `画像 ${page.source} 内に見出し語が見つかりません: ${anchor}`);
  check(
    pageText.indexOf(anchor, idx + 1) === -1,
    `画像 ${page.source} 内に見出し語が複数あります: ${anchor}`,
  );
  return page.start + [...pageText.slice(0, idx)].length;
}

export function compileMap(spec, { chars, pages }) {
  check(spec && typeof spec === "object" && !Array.isArray(spec), "map 仕様を確認してください");
  checkId(spec.id, "book.id");
  check(Number.isSafeInteger(spec.version) && spec.version > 0, "map.version を確認してください");
  check(Array.isArray(spec.chapters) && spec.chapters.length > 0, "map.chapters を確認してください");

  const { chapters: rawChapters, ...rest } = spec;
  const compiledChapters = [];
  let prevStart = -1;

  for (const ch of rawChapters) {
    check(
      ch && typeof ch === "object" && typeof ch.id === "string" && /^c[0-9]+$/.test(ch.id),
      `章IDを確認してください: ${ch?.id}`,
    );
    check(Array.isArray(ch.parts) && ch.parts.length > 0, `章 ${ch.id} の parts が空です`);
    const parts = [];
    for (const part of ch.parts) {
      check(part && typeof part === "object", `章 ${ch.id} の part 形式を確認してください`);
      if (Array.isArray(part.images)) {
        check(
          part.images.length === 2 &&
            Number.isInteger(part.images[0]) &&
            Number.isInteger(part.images[1]) &&
            part.images[0] >= 1 &&
            part.images[1] >= part.images[0] &&
            part.images[1] <= pages.length,
          `章 ${ch.id} の images 範囲を確認してください`,
        );
        const [fromImg, toImg] = part.images;
        const pageMap = part.pages && typeof part.pages === "object" ? part.pages : {};
        for (let img = fromImg; img <= toImg; img++) {
          const p = pages[img - 1];
          if (p.end === p.start && parts.length > 0) continue;
          const start = p.start;
          if (start <= prevStart) continue;
          const entry = { start };
          if (part.section !== undefined) entry.section = part.section;
          entry.page = pageMap[String(img)] ?? null;
          if (part.flags !== undefined) entry.flags = part.flags;
          prevStart = start;
          parts.push(entry);
        }
        continue;
      }

      let start;
      if (Number.isInteger(part.start)) {
        start = part.start;
      } else if (Number.isInteger(part.image)) {
        check(
          part.image >= 1 && part.image <= pages.length,
          `章 ${ch.id} の画像番号が範囲外です: ${part.image}`,
        );
        const p = pages[part.image - 1];
        start = nonEmpty(part.anchor)
          ? findAnchorOffsetInPage(chars, p, part.anchor)
          : p.start;
      } else {
        throw Error(`章 ${ch.id} の part に start または image が必要です`);
      }
      check(
        start >= 0 && start < chars.length && start > prevStart,
        `章 ${ch.id} の開始位置が不正または逆転しています: ${start} (直前 ${prevStart})`,
      );
      prevStart = start;
      const entry = { start };
      if (part.section !== undefined) entry.section = part.section;
      entry.page = part.page !== undefined ? part.page : null;
      if (part.flags !== undefined) entry.flags = part.flags;
      parts.push(entry);
    }
    check(parts.length > 0, `章 ${ch.id} の有効な parts がありません`);
    const outCh = { id: ch.id };
    if (ch.title !== undefined) outCh.title = ch.title;
    outCh.parts = parts;
    if (ch.context !== undefined) outCh.context = ch.context;
    if (ch.revision !== undefined) outCh.revision = ch.revision;
    compiledChapters.push(outCh);
  }

  check(compiledChapters[0].parts[0].start === 0, "最初の part は先頭 (0) から始める必要があります");
  return { ...rest, id: spec.id, version: spec.version, chapters: compiledChapters };
}

function buildSourceAllocator({
  prefix,
  existingIds,
  initialSources,
  localMap,
  allBlocksMap,
}) {
  const sourcesById = new Map();
  const sourceKeyToId = new Map();
  const sources = [];
  const usedIds = new Set(existingIds);

  function addResolvedSource(id, row, quote) {
    checkId(id, "出典");
    check(!usedIds.has(id), `IDが重複しています: ${id}`);
    usedIds.add(id);
    const entry = {
      id,
      chapter: row.chapter,
      section: row.section,
      page: row.page,
      block: row.block,
      quote,
    };
    sourcesById.set(id, entry);
    const key = `${row.block}\0${quote}`;
    if (!sourceKeyToId.has(key)) sourceKeyToId.set(key, id);
    sources.push(entry);
    return id;
  }

  for (const s of initialSources ?? []) {
    check(s && typeof s === "object", "sources の要素形式を確認してください");
    checkId(s.id, "出典");
    check(nonEmpty(s.block), `出典 ${s.id} に block が必要です`);
    const row = resolveBlockTarget(s.block, { localMap, allBlocks: allBlocksMap });
    let quote;
    if (s.s !== undefined) {
      const [from, to] = Array.isArray(s.s) ? s.s : [s.s, s.s];
      const segs = segmentRaw(row.raw);
      check(
        Number.isInteger(from) &&
          Number.isInteger(to) &&
          from >= 1 &&
          to >= from &&
          to <= segs.length,
        `出典 ${s.id} の文番号範囲が不正です`,
      );
      quote = row.raw.slice(segs[from - 1].start, segs[to - 1].end);
    } else if (Array.isArray(s.anchor) && s.anchor.length === 2) {
      quote = resolveAnchor(row.raw, s.anchor[0], s.anchor[1]);
    } else {
      quote = snapQuoteToRaw(row.raw, s.quote);
    }
    if (s.chapter !== undefined) check(s.chapter === row.chapter, `出典 ${s.id} の章が原文と不一致です`);
    if (s.section !== undefined) check(s.section === row.section, `出典 ${s.id} の節が原文と不一致です`);
    if (s.page !== undefined) check(s.page === row.page, `出典 ${s.id} のページが原文と不一致です`);
    addResolvedSource(s.id, row, quote);
  }

  let seq = 1;
  function nextSourceId() {
    while (true) {
      const candidate = `${prefix}_s${String(seq++).padStart(2, "0")}`;
      if (!usedIds.has(candidate)) return candidate;
    }
  }

  function resolveRefList(refs, label, externalSourceIds = new Set()) {
    check(Array.isArray(refs) && refs.length > 0, `${label} に refs が必要です`);
    const out = [];
    for (const ref of refs) {
      check(nonEmpty(ref), `${label} に空の ref があります`);
      if (sourcesById.has(ref) || externalSourceIds.has(ref)) {
        out.push(ref);
        continue;
      }
      const parsed = parseRefString(ref);
      check(parsed !== null, `${label} の出典参照が見つかりません: ${ref}`);
      const { block, quote } = resolveCompactRef(parsed, {
        localMap,
        allBlocks: allBlocksMap,
      });
      const key = `${block}\0${quote}`;
      let sid = sourceKeyToId.get(key);
      if (!sid) {
        const row = allBlocksMap.get(block);
        sid = addResolvedSource(nextSourceId(), row, quote);
      }
      out.push(sid);
    }
    return dedupe(out);
  }

  return { sources, sourcesById, sourceKeyToId, resolveRefList, usedIds };
}

export function compileChapter({
  chapterId,
  draftInput,
  chapterBlocks,
  allBlocks,
  expectedInputHash,
}) {
  check(
    draftInput && typeof draftInput === "object" && !Array.isArray(draftInput),
    `${chapterId} の入力JSONを確認してください`,
  );
  const localMap = indexChapterBlocks(chapterBlocks);
  const allBlocksMap = new Map(allBlocks.map((b) => [b.block, b]));
  const chapterBlockSet = new Set(chapterBlocks.map((b) => b.block));

  const rawClaims = draftInput.claims ?? [];
  const rawRelations = draftInput.relations ?? [];
  const rawTerms = draftInput.terms ?? [];
  const rawIssues = draftInput.issues ?? [];
  const rawUnresolved = draftInput.unresolved ?? [];
  const rawCoverage = draftInput.coverage ?? [];

  check(Array.isArray(rawClaims), "claims は配列にしてください");
  check(Array.isArray(rawRelations), "relations は配列にしてください");
  check(Array.isArray(rawTerms), "terms は配列にしてください");
  check(Array.isArray(rawIssues), "issues は配列にしてください");
  check(Array.isArray(rawUnresolved), "unresolved は配列にしてください");
  check(Array.isArray(rawCoverage), "coverage は配列にしてください");

  const entityIds = new Set();
  for (const [list, label] of [
    [rawClaims, "claims"],
    [rawRelations, "relations"],
    [rawTerms, "terms"],
    [rawIssues, "issues"],
  ]) {
    for (const item of list) {
      check(item && typeof item === "object", `${label} の要素形式を確認してください`);
      checkId(item.id, label);
      check(!entityIds.has(item.id), `IDが重複しています: ${item.id}`);
      entityIds.add(item.id);
    }
  }

  const allocator = buildSourceAllocator({
    prefix: chapterId,
    existingIds: entityIds,
    initialSources: draftInput.sources ?? [],
    localMap,
    allBlocksMap,
  });

  const claims = rawClaims.map((c) => {
    check(nonEmpty(c.title), `命題 ${c.id} に title が必要です`);
    check(nonEmpty(c.text), `命題 ${c.id} に text が必要です`);
    check(ORIGINS.has(c.origin), `命題 ${c.id} の origin が不正です: ${c.origin}`);
    const children = uniqueStrings(c.children ?? [], `命題 ${c.id} の children`);
    const refs = allocator.resolveRefList(c.refs, `命題 ${c.id}`);
    return {
      id: c.id,
      title: c.title,
      text: c.text,
      children,
      origin: c.origin,
      refs,
    };
  });

  const relations = rawRelations.map((r) => {
    check(r.scope === "root" || ID_RE.test(r.scope), `接続 ${r.id} の scope が不正です: ${r.scope}`);
    check(EDGE_KINDS.has(r.kind), `接続 ${r.id} の kind が不正です: ${r.kind}`);
    check(ORIGINS.has(r.origin), `接続 ${r.id} の origin が不正です: ${r.origin}`);
    check(nonEmpty(r.reason), `接続 ${r.id} に reason が必要です`);
    const parents = uniqueStrings(r.parents, `接続 ${r.id} の parents`);
    check(parents.length > 0, `接続 ${r.id} の parents が空です`);
    checkId(r.target, `接続 ${r.id} の target`);
    const refs = allocator.resolveRefList(r.refs, `接続 ${r.id}`);
    return {
      id: r.id,
      scope: r.scope,
      kind: r.kind,
      parents,
      target: r.target,
      origin: r.origin,
      reason: r.reason,
      refs,
    };
  });

  const terms = rawTerms.map((t) => {
    check(nonEmpty(t.name), `用語 ${t.id} に name が必要です`);
    check(nonEmpty(t.definition), `用語 ${t.id} に definition が必要です`);
    const stages = uniqueStrings(t.stages, `用語 ${t.id} の stages`);
    check(stages.length > 0, `用語 ${t.id} の stages が空です`);
    const refs = allocator.resolveRefList(t.refs, `用語 ${t.id}`);
    return {
      id: t.id,
      name: t.name,
      definition: t.definition,
      stages,
      refs,
    };
  });

  const issues = rawIssues.map((is) => {
    check(ISSUE_KINDS.has(is.kind), `問題点 ${is.id} の kind が不正です: ${is.kind}`);
    check(nonEmpty(is.text), `問題点 ${is.id} に text が必要です`);
    const targets = uniqueStrings(is.targets, `問題点 ${is.id} の targets`);
    check(targets.length > 0, `問題点 ${is.id} の targets が空です`);
    const refs = allocator.resolveRefList(is.refs, `問題点 ${is.id}`);
    return {
      id: is.id,
      targets,
      kind: is.kind,
      text: is.text,
      refs,
    };
  });

  const claimMap = new Map(claims.map((c) => [c.id, c]));
  for (const r of relations) {
    const scopeClaim = claimMap.get(r.scope);
    if (!scopeClaim) continue;
    const childSet = new Set(scopeClaim.children);
    for (const p of r.parents) {
      if (claimMap.has(p)) {
        check(
          childSet.has(p),
          `接続 ${r.id} の前提 ${p} が scope ${r.scope} の children にありません`,
        );
      }
    }
    if (claimMap.has(r.target)) {
      check(
        childSet.has(r.target),
        `接続 ${r.id} の結論 ${r.target} が scope ${r.scope} の children にありません`,
      );
    }
  }

  const claimCitations = new Map();
  const otherCitations = new Map();
  function recordCitation(map, blockId, id) {
    if (!chapterBlockSet.has(blockId)) return;
    if (!map.has(blockId)) map.set(blockId, new Set());
    map.get(blockId).add(id);
  }
  for (const c of claims) {
    for (const sid of c.refs) {
      const s = allocator.sourcesById.get(sid);
      if (s) recordCitation(claimCitations, s.block, c.id);
    }
  }
  for (const list of [relations, terms, issues]) {
    for (const item of list) {
      for (const sid of item.refs) {
        const s = allocator.sourcesById.get(sid);
        if (s) recordCitation(otherCitations, s.block, item.id);
      }
    }
  }

  const explicitCoverage = new Map();
  for (const row of rawCoverage) {
    check(row && typeof row === "object", "coverage の要素形式を確認してください");
    check(nonEmpty(row.block), "coverage に block が必要です");
    const blockRow = resolveBlockTarget(row.block, { localMap, allBlocks: allBlocksMap });
    check(
      chapterBlockSet.has(blockRow.block),
      `coverage の段落が本章の範囲外です: ${row.block} (${blockRow.block})`,
    );
    check(
      !explicitCoverage.has(blockRow.block),
      `coverage の段落が重複しています: ${blockRow.block}`,
    );
    const out = { block: blockRow.block, status: row.status };
    if (row.ids !== undefined) out.ids = row.ids;
    if (row.why !== undefined) out.why = row.why;
    explicitCoverage.set(blockRow.block, out);
  }

  const missingBlocks = [];
  const coverage = [];
  chapterBlocks.forEach((b, idx) => {
    const localId = `B${idx + 1}`;
    const explicit = explicitCoverage.get(b.block);
    const autoIds = [
      ...(claimCitations.get(b.block) ?? otherCitations.get(b.block) ?? []),
    ];
    if (explicit) {
      if (explicit.status === "採用" && (!explicit.ids || !explicit.ids.length) && autoIds.length) {
        explicit.ids = autoIds;
      }
      coverage.push(explicit);
    } else if (autoIds.length) {
      coverage.push({ block: b.block, status: "採用", ids: autoIds });
    } else {
      missingBlocks.push(`${localId}(${b.block})`);
    }
  });

  check(
    missingBlocks.length === 0,
    `未処置の段落があります（採用または coverage に理由付きで記録してください）: ${missingBlocks.join(", ")}`,
  );

  const covCheck = reviewCoverage(chapterBlocks, coverage, "抽出");
  check(covCheck.errors.length === 0, covCheck.errors.join("\n"));

  const warnings = [];
  const longCopies = [];
  const quotedBlocks = new Set();
  let quoteChars = 0;
  for (const s of allocator.sources) {
    const row = allBlocksMap.get(s.block);
    if (!row) continue;
    const rawLen = [...row.raw].length;
    const quoteLen = [...s.quote].length;
    quotedBlocks.add(s.block);
    quoteChars += quoteLen;
    if ((rawLen >= 80 && s.quote === row.raw) || (quoteLen > 120 && quoteLen / rawLen >= 0.8)) {
      longCopies.push(s.id);
    }
  }
  if (longCopies.length) {
    warnings.push(
      `要確認：長い段落のほぼ全文を転記した出典が ${longCopies.length} 件あります（例: ${longCopies.slice(0, 5).join(", ")}）。文番号やアンカーで必要最短に絞ってください。`,
    );
  }
  let rawChars = 0;
  for (const bid of quotedBlocks) rawChars += [...(allBlocksMap.get(bid)?.raw ?? "")].length;
  if (rawChars >= 1000 && quoteChars / rawChars >= 0.6) {
    warnings.push(
      `要確認：本章の引用合計が対象原文の ${Math.round((quoteChars / rawChars) * 100)}%（${quoteChars}/${rawChars} 文字）です。必要最短の抜粋に見直してください。`,
    );
  }

  const compiled = {
    input: expectedInputHash,
    claims,
    sources: allocator.sources,
    relations,
    terms,
    issues,
    unresolved: rawUnresolved,
    coverage,
  };

  return {
    compiled,
    warnings,
    stats: {
      claims: claims.length,
      relations: relations.length,
      terms: terms.length,
      issues: issues.length,
      sources: allocator.sources.length,
      coverage: coverage.length,
      autoAdopted: coverage.filter((c) => c.status === "採用" && !explicitCoverage.has(c.block)).length,
    },
  };
}

function resolveAliasesMap(rawAliases) {
  const aliases = {};
  if (!rawAliases) return aliases;
  check(typeof rawAliases === "object" && !Array.isArray(rawAliases), "aliases の形式を確認してください");
  for (const [from, to] of Object.entries(rawAliases)) {
    checkId(from, "aliases 元");
    checkId(to, "aliases 先");
    let cur = to;
    const visited = new Set([from]);
    while (rawAliases[cur] !== undefined) {
      check(!visited.has(cur), `aliases が循環しています: ${from}`);
      visited.add(cur);
      cur = rawAliases[cur];
    }
    if (cur !== from) aliases[from] = cur;
  }
  return aliases;
}

function rewriteEntityRefs(kind, item, mapId) {
  let changed = false;
  const rewriteOne = (id) => {
    const next = mapId(id);
    if (next !== id) changed = true;
    return next;
  };
  const rewriteList = (list) => {
    const out = [];
    const seen = new Set();
    for (const id of list) {
      const next = mapId(id);
      if (next !== id) changed = true;
      if (!seen.has(next)) {
        seen.add(next);
        out.push(next);
      } else {
        changed = true;
      }
    }
    return out;
  };

  const copy = structuredClone(item);
  if (copy.refs) copy.refs = rewriteList(copy.refs);
  if (kind === "nodes" && copy.children) {
    const nextChildren = rewriteList(copy.children).filter((id) => id !== copy.id);
    if (nextChildren.length !== copy.children.length) changed = true;
    copy.children = nextChildren;
  }
  if (kind === "edges") {
    if (copy.scope && copy.scope !== "root") copy.scope = rewriteOne(copy.scope);
    if (copy.parents) copy.parents = rewriteList(copy.parents);
    if (copy.target) copy.target = rewriteOne(copy.target);
  }
  if (kind === "terms" && copy.stages) copy.stages = rewriteList(copy.stages);
  if (kind === "issues" && copy.targets) copy.targets = rewriteList(copy.targets);
  return { item: copy, changed };
}

export function compileMerge({
  plan,
  mergeInput,
  draftsMap,
  allBlocks = [],
  prevBook = null,
}) {
  check(
    mergeInput && typeof mergeInput === "object" && !Array.isArray(mergeInput),
    "merge 入力JSONを確認してください",
  );
  check(mergeInput.book && typeof mergeInput.book === "object", "merge.book が必要です");
  const bookMeta = {
    ...mergeInput.book,
    id: mergeInput.book.id ?? plan.id,
    version: mergeInput.book.version ?? plan.version,
  };
  check(bookMeta.id === plan.id && bookMeta.version === plan.version, "merge.book の id/version が map.json と不一致です");

  const aliases = resolveAliasesMap(mergeInput.aliases);
  const mapId = (id) => aliases[id] ?? id;

  const kindMap = [
    ["nodes", "claims"],
    ["edges", "relations"],
    ["terms", "terms"],
    ["sources", "sources"],
    ["issues", "issues"],
  ];

  const chapterItems = {
    nodes: new Map(),
    edges: new Map(),
    terms: new Map(),
    sources: new Map(),
    issues: new Map(),
  };
  const existingIds = new Set();
  for (const draft of draftsMap.values()) {
    for (const [key, local] of kindMap) {
      for (const item of draft[local] ?? []) {
        chapterItems[key].set(item.id, item);
        existingIds.add(item.id);
      }
    }
  }

  const overrides = {
    nodes: new Map(),
    edges: new Map(),
    terms: new Map(),
    sources: new Map(),
    issues: new Map(),
  };
  for (const [key] of kindMap) {
    for (const item of mergeInput[key] ?? []) {
      checkId(item.id, `merge.${key}`);
      check(!overrides[key].has(item.id), `merge.${key} のIDが重複しています: ${item.id}`);
      const base = chapterItems[key].get(item.id);
      const merged = base ? { ...structuredClone(base), ...structuredClone(item) } : structuredClone(item);
      overrides[key].set(item.id, merged);
      existingIds.add(item.id);
    }
  }

  for (const [oldId, targetId] of Object.entries(aliases)) {
    let matchedKind = null;
    for (const [key] of kindMap) {
      if (chapterItems[key].has(oldId)) {
        matchedKind = key;
        break;
      }
    }
    check(matchedKind !== null, `aliases 元IDが見つかりません: ${oldId}`);
    const oldItem = chapterItems[matchedKind].get(oldId);
    const canonicalBase =
      overrides[matchedKind].get(targetId) ?? chapterItems[matchedKind].get(targetId);
    check(
      canonicalBase !== undefined,
      `aliases 先IDが同じ種類に見つかりません: ${oldId} -> ${targetId} (${matchedKind})`,
    );
    const mergedTarget = structuredClone(canonicalBase);
    if (Array.isArray(oldItem.refs)) {
      mergedTarget.refs = dedupe([...(mergedTarget.refs ?? []), ...oldItem.refs]);
    }
    if (matchedKind === "nodes" && Array.isArray(oldItem.children)) {
      mergedTarget.children = dedupe([
        ...(mergedTarget.children ?? []),
        ...oldItem.children.map(mapId),
      ]).filter((id) => id !== targetId);
    }
    overrides[matchedKind].set(targetId, mergedTarget);
  }

  if (Object.keys(aliases).length > 0) {
    for (const [key] of kindMap) {
      for (const [id, item] of chapterItems[key]) {
        if (aliases[id]) continue;
        const base = overrides[key].get(id) ?? item;
        const { item: rewritten, changed } = rewriteEntityRefs(key, base, mapId);
        if (changed) overrides[key].set(id, rewritten);
      }
      for (const [id, item] of [...overrides[key].entries()]) {
        const { item: rewritten, changed } = rewriteEntityRefs(key, item, mapId);
        if (changed) overrides[key].set(id, rewritten);
      }
    }
  }

  const updatedDrafts = new Map();
  if (Object.keys(aliases).length > 0) {
    for (const [chapterId, draft] of draftsMap) {
      let draftChanged = false;
      const nextCoverage = (draft.coverage ?? []).map((row) => {
        if (!Array.isArray(row.ids)) return row;
        const mapped = dedupe(row.ids.map(mapId));
        if (
          mapped.length !== row.ids.length ||
          mapped.some((id, i) => id !== row.ids[i])
        ) {
          draftChanged = true;
          return { ...row, ids: mapped };
        }
        return row;
      });
      if (draftChanged) {
        updatedDrafts.set(chapterId, { ...draft, coverage: nextCoverage });
      }
    }
  }

  const allBlocksMap = new Map(allBlocks.map((b) => [b.block, b]));
  const externalSourceIds = new Set(
    [...chapterItems.sources.keys()].filter((id) => !aliases[id]),
  );
  const allocator = buildSourceAllocator({
    prefix: "m",
    existingIds,
    initialSources: [...overrides.sources.values()],
    localMap: new Map(),
    allBlocksMap,
  });
  for (const s of chapterItems.sources.values()) {
    if (aliases[s.id]) continue;
    const key = `${s.block}\0${s.quote}`;
    if (!allocator.sourceKeyToId.has(key)) allocator.sourceKeyToId.set(key, s.id);
  }
  for (const key of ["nodes", "edges", "terms", "issues"]) {
    for (const [id, item] of overrides[key]) {
      if (Array.isArray(item.refs)) {
        item.refs = allocator.resolveRefList(
          item.refs,
          `merge.${key}.${id}`,
          externalSourceIds,
        );
      }
      if (key === "nodes" && item.children === undefined) item.children = [];
    }
  }
  overrides.sources = new Map(allocator.sources.map((s) => [s.id, s]));

  const roots = dedupe((mergeInput.roots ?? []).map(mapId));
  check(roots.length > 0, "merge.roots が必要です");

  const assembled = {};
  for (const [key] of kindMap) {
    const result = new Map();
    for (const [id, item] of chapterItems[key]) {
      if (!aliases[id]) result.set(id, item);
    }
    for (const [id, item] of overrides[key]) {
      result.set(id, item);
    }
    assembled[key] = result;
  }

  let previous;
  if (Array.isArray(mergeInput.previous)) {
    previous = mergeInput.previous;
  } else if (plan.version === 1 || !prevBook) {
    previous = [];
  } else {
    const overrideByOldId = new Map();
    for (const ov of mergeInput.previousOverrides ?? []) {
      check(nonEmpty(ov?.oldId), "previousOverrides に oldId が必要です");
      check(Array.isArray(ov.candidates), `previousOverrides(${ov.oldId}) に candidates 配列が必要です`);
      check(nonEmpty(ov.decision), `previousOverrides(${ov.oldId}) に decision が必要です`);
      check(nonEmpty(ov.reason), `previousOverrides(${ov.oldId}) に reason が必要です`);
      overrideByOldId.set(ov.oldId, ov);
    }
    previous = [];
    const missingOldIds = [];
    for (const [key] of kindMap) {
      for (const oldItem of prevBook[key] ?? []) {
        const ov = overrideByOldId.get(oldItem.id);
        if (ov) {
          previous.push({
            oldId: oldItem.id,
            kind: ov.kind ?? key,
            candidates: ov.candidates,
            decision: ov.decision,
            reason: ov.reason,
          });
          continue;
        }
        const targetId = mapId(oldItem.id);
        const nextItem = assembled[key].get(targetId);
        if (!nextItem) {
          missingOldIds.push(`${oldItem.id}(${key})`);
          continue;
        }
        if (targetId !== oldItem.id) {
          previous.push({
            oldId: oldItem.id,
            kind: key,
            candidates: [targetId],
            decision: "統合",
            reason: "同内容の要素へ統合",
          });
        } else if (JSON.stringify(oldItem) === JSON.stringify(nextItem)) {
          previous.push({
            oldId: oldItem.id,
            kind: key,
            candidates: [oldItem.id],
            decision: "維持",
            reason: "前版と同一",
          });
        } else {
          const changedKeys = Object.keys(oldItem).filter(
            (k) => JSON.stringify(oldItem[k]) !== JSON.stringify(nextItem[k]),
          );
          const reason =
            key === "sources" && changedKeys.length === 1 && changedKeys[0] === "quote"
              ? "出典抜粋を更新"
              : `項目更新（${changedKeys.join(",")}）`;
          previous.push({
            oldId: oldItem.id,
            kind: key,
            candidates: [oldItem.id],
            decision: "維持",
            reason,
          });
        }
      }
    }
    check(
      missingOldIds.length === 0,
      `前版から消えたIDの処置が previousOverrides にありません: ${missingOldIds.join(", ")}`,
    );
  }

  const merge = {
    book: bookMeta,
    roots,
    unresolved: mergeInput.unresolved ?? [],
    previous,
  };
  if (Object.keys(aliases).length > 0) merge.aliases = aliases;
  if (mergeInput.resolutions && Object.keys(mergeInput.resolutions).length > 0) {
    merge.resolutions = mergeInput.resolutions;
  }
  for (const [key] of kindMap) {
    if (overrides[key].size > 0) merge[key] = [...overrides[key].values()];
  }

  return {
    merge,
    updatedDrafts,
    stats: {
      roots: roots.length,
      aliases: Object.keys(aliases).length,
      updatedChapters: updatedDrafts.size,
      previous: previous.length,
    },
  };
}
