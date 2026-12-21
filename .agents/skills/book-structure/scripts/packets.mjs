import { segmentRaw } from "./refs.mjs";

const HEADING_MAX = 32;
const PREVIEW_MAX = 36;

function clip(text, max) {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  return chars.length <= max ? chars.join("") : chars.slice(0, max - 1).join("") + "…";
}

function headingCandidates(pageText) {
  const seen = new Set();
  const found = [];
  for (const rawLine of pageText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const len = [...line].length;
    if (len > HEADING_MAX || /[。！？!?]$/.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    found.push(line);
    if (found.length >= 3) break;
  }
  return found;
}

export function parsePageRange(spec) {
  const set = new Set();
  for (const part of String(spec).split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = /^(\d+)(?:-(\d+))?$/.exec(trimmed);
    if (!m) throw Error(`ページ範囲の形式を確認してください: ${trimmed}`);
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (from < 1 || to < from) throw Error(`ページ範囲が不正です: ${trimmed}`);
    for (let i = from; i <= to; i++) set.add(i);
  }
  return set;
}

export function buildOcrScan({
  chars,
  pages,
  checkedRecords,
  pageRange = null,
  includeNotes = false,
}) {
  const lines = [];
  let blankPages = 0;
  let notesPages = 0;
  let flaggedPages = 0;
  const noteRows = [];
  const pageLines = [];

  let blankStart = null;
  const flushBlank = (prevNum) => {
    if (blankStart === null) return;
    pageLines.push(
      blankStart === prevNum
        ? `img ${blankStart}: blank`
        : `img ${blankStart}-${prevNum}: blank`,
    );
    blankStart = null;
  };

  for (let i = 0; i < pages.length; i++) {
    const num = i + 1;
    const page = pages[i];
    const rec = checkedRecords[i] ?? { notes: [] };
    const len = page.end - page.start;
    if (rec.verification === "auto-flagged") flaggedPages++;
    if (Array.isArray(rec.notes) && rec.notes.length > 0) {
      notesPages++;
      noteRows.push(`img ${num}: ${rec.notes.join(" / ")}`);
    }
    if (len === 0) {
      blankPages++;
      if (blankStart === null) blankStart = num;
      continue;
    }
    flushBlank(num - 1);
    const pageText = chars.slice(page.start, page.end).join("");
    const nonEmpty = pageText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const head = nonEmpty.length ? clip(nonEmpty[0], PREVIEW_MAX) : "";
    const headings = headingCandidates(pageText).filter((h) => h !== head);
    const tags = [];
    if (rec.notes?.length) tags.push(`notes:${rec.notes.length}`);
    if (rec.verification === "auto-flagged") tags.push("auto-flagged");
    const extras = [
      headings.length ? `見出し候補:${headings.join(" | ")}` : "",
      tags.length ? `[${tags.join(",")}]` : "",
    ]
      .filter(Boolean)
      .join(" ");
    pageLines.push(
      `img ${num} | ${page.start}..${page.end} (${len}) | ${head}${extras ? " | " + extras : ""}`,
    );
  }
  flushBlank(pages.length);

  lines.push(
    `# OCR Scan: pages=${pages.length} chars=${chars.length} blank=${blankPages} notesPages=${notesPages} autoFlagged=${flaggedPages}`,
  );
  lines.push("");
  lines.push("## Pages");
  lines.push(...pageLines);

  if (includeNotes && noteRows.length) {
    lines.push("");
    lines.push("## Notes");
    lines.push(...noteRows);
  }

  if (pageRange && pageRange.size > 0) {
    lines.push("");
    lines.push("## Expanded Pages");
    for (const num of [...pageRange].sort((a, b) => a - b)) {
      if (num < 1 || num > pages.length) {
        throw Error(`画像番号が範囲外です: ${num}（全${pages.length}枚）`);
      }
      const page = pages[num - 1];
      const text = chars.slice(page.start, page.end).join("");
      lines.push(`### img ${num} (${page.source}) start=${page.start} end=${page.end}`);
      lines.push(text || "(blank)");
    }
  }

  const text = lines.join("\n") + "\n";
  return {
    text,
    stats: {
      pages: pages.length,
      chars: chars.length,
      blankPages,
      notesPages,
      flaggedPages,
      bytes: Buffer.byteLength(text),
    },
  };
}

function originTag(origin) {
  if (origin === "implicit") return "[AI補完:implicit]";
  if (origin === "interpretation") return "[AI解釈:interpretation]";
  return `[${origin}]`;
}

export function buildChapterPacket({
  chapterId,
  plan,
  allBlocks,
  locations,
  checkedByImage,
  existingDrafts = new Map(),
  pendingHash = null,
}) {
  const chapterMeta = plan.chapters.find((c) => c.id === chapterId);
  if (!chapterMeta) throw Error(`章が見つかりません: ${chapterId}`);

  const chapterBlocks = allBlocks.filter((b) => b.block.startsWith(`${chapterId}.`));
  const blockToLocal = new Map();
  chapterBlocks.forEach((b, i) => blockToLocal.set(b.block, `B${i + 1}`));
  const locByBlock = new Map(locations.map((l) => [l.block, l]));

  const lines = [];
  lines.push(
    `# ${chapterId} ${chapterMeta.title ?? "章なし"} | blocks=${chapterBlocks.length}${pendingHash ? ` | input=${pendingHash}` : ""}`,
  );

  if (plan.skeleton) {
    const sk = plan.skeleton;
    const chEntry = (sk.chapters ?? []).find((c) => c.id === chapterId);
    const assignedIds = new Set(chEntry?.roots ?? []);
    for (const r of sk.roots ?? []) {
      if (Array.isArray(r.chapters) && r.chapters.includes(chapterId)) {
        assignedIds.add(r.id);
      }
    }
    const roots = (sk.roots ?? []).filter((r) => assignedIds.has(r.id));
    const terms = (sk.terms ?? []).filter(
      (t) => Array.isArray(t.chapters) && t.chapters.includes(chapterId),
    );
    lines.push("## Skeleton");
    if (chEntry?.role) lines.push(`role: ${chEntry.role}`);
    for (const r of roots) {
      const mappedBlocks = (r.blocks ?? [])
        .map((id) => blockToLocal.get(id) ?? id)
        .join(",");
      lines.push(`- ${r.id}: ${r.title} — ${r.text} [${mappedBlocks}]`);
    }
    if (terms.length) {
      lines.push("terms:");
      for (const t of terms) lines.push(`- ${t.name}: ${t.usage}`);
    }
  }

  const contextIds = chapterMeta.context ?? [];
  if (contextIds.length) {
    lines.push("## Context");
    for (const ctxId of contextIds) {
      const ctxDraft = existingDrafts.get(ctxId);
      if (ctxDraft?.claims?.length) {
        lines.push(`### ${ctxId} (draft claims)`);
        const srcBlock = new Map((ctxDraft.sources ?? []).map((s) => [s.id, s.block]));
        for (const c of ctxDraft.claims) {
          const bIds = [...new Set((c.refs ?? []).map((r) => srcBlock.get(r)).filter(Boolean))];
          lines.push(
            `- ${c.id} [${c.origin}] ${c.title}: ${c.text}${bIds.length ? ` (${bIds.join(",")})` : ""}`,
          );
        }
      } else {
        const ctxBlocks = allBlocks.filter((b) => b.block.startsWith(`${ctxId}.`));
        lines.push(`### ${ctxId} (blocks)`);
        for (const b of ctxBlocks) {
          lines.push(`- ${b.block}: ${b.clean}`);
        }
      }
    }
  }

  const imageBlocks = new Map();
  for (const b of chapterBlocks) {
    const loc = locByBlock.get(b.block);
    const localId = blockToLocal.get(b.block);
    for (const img of loc?.images ?? []) {
      if (!imageBlocks.has(img)) imageBlocks.set(img, []);
      imageBlocks.get(img).push(localId);
    }
  }
  const noteLines = [];
  for (const [img, locals] of imageBlocks) {
    const rec = checkedByImage.get(img);
    if (!rec?.notes?.length) continue;
    const span =
      locals.length === 1 ? locals[0] : `${locals[0]}..${locals[locals.length - 1]}`;
    noteLines.push(`- ${img} (${span}): ${rec.notes.join(" / ")}`);
  }
  if (noteLines.length) {
    lines.push("## Notes");
    lines.push(...noteLines);
  }

  lines.push("## Blocks");
  let prevSection = null;
  let prevPage = undefined;
  for (let i = 0; i < chapterBlocks.length; i++) {
    const row = chapterBlocks[i];
    const localId = `B${i + 1}`;
    if (row.section !== prevSection) {
      lines.push(`## ${row.section}`);
      prevSection = row.section;
    }
    if (row.page !== prevPage) {
      if (row.page !== null) lines.push(`[p.${row.page}]`);
      prevPage = row.page;
    }
    const segs = segmentRaw(row.raw);
    const flagTag = row.flags?.length ? ` [flags:${row.flags.join(",")}]` : "";
    const rawLen = [...row.raw].length;
    if (segs.length <= 1 && rawLen < 80) {
      lines.push(`${localId}: ${segs[0]?.clean ?? row.clean}${flagTag}`);
    } else if (segs.length <= 1) {
      lines.push(`${localId} (len=${rawLen})${flagTag}: ${segs[0]?.clean ?? row.clean}`);
    } else {
      lines.push(`${localId}${flagTag}:`);
      for (const seg of segs) {
        lines.push(`  ${seg.index}: ${seg.clean}`);
      }
    }
  }

  const text = lines.join("\n") + "\n";
  return {
    text,
    stats: {
      chapter: chapterId,
      blocks: chapterBlocks.length,
      notes: noteLines.length,
      bytes: Buffer.byteLength(text),
    },
  };
}

export function buildMergePacket({ plan, drafts, prevBook = null }) {
  const allClaims = [];
  const allRelations = [];
  const allTerms = [];
  const allIssues = [];
  const allSources = [];
  const unresolvedByChapter = [];

  for (const { id, draft } of drafts) {
    for (const c of draft.claims ?? []) allClaims.push({ chapter: id, ...c });
    for (const r of draft.relations ?? []) allRelations.push({ chapter: id, ...r });
    for (const t of draft.terms ?? []) allTerms.push({ chapter: id, ...t });
    for (const is of draft.issues ?? []) allIssues.push({ chapter: id, ...is });
    for (const s of draft.sources ?? []) allSources.push({ chapter: id, ...s });
    if (draft.unresolved?.length) {
      unresolvedByChapter.push({ chapter: id, items: draft.unresolved });
    }
  }

  const sourceBlock = new Map(allSources.map((s) => [s.id, s.block]));
  const childSet = new Set(allClaims.flatMap((c) => c.children ?? []));
  const topLevelCandidates = allClaims
    .filter((c) => !childSet.has(c.id))
    .map((c) => c.id);

  const termByName = new Map();
  for (const t of allTerms) {
    if (!termByName.has(t.name)) termByName.set(t.name, []);
    termByName.get(t.name).push(t.id);
  }
  const duplicateTerms = [...termByName.entries()].filter(([, ids]) => ids.length > 1);

  const lines = [];
  lines.push(
    `# Merge Packet: id=${plan.id} v${plan.version} chapters=${drafts.length} claims=${allClaims.length} relations=${allRelations.length} terms=${allTerms.length} issues=${allIssues.length} sources=${allSources.length}`,
  );

  if (plan.skeleton?.roots?.length) {
    lines.push("## Skeleton Roots");
    for (const r of plan.skeleton.roots) {
      lines.push(`- ${r.id} (${(r.chapters ?? []).join(",")}): ${r.title} — ${r.text}`);
    }
  }

  if (unresolvedByChapter.length) {
    lines.push("## Unresolved");
    for (const { chapter, items } of unresolvedByChapter) {
      lines.push(`- ${chapter}: ${items.join(" | ")}`);
    }
  }

  lines.push("## Structural Cues");
  lines.push(`topLevelCandidates (${topLevelCandidates.length}): ${topLevelCandidates.join(", ")}`);
  if (duplicateTerms.length) {
    for (const [name, ids] of duplicateTerms) {
      lines.push(`重複用語: ${name} -> ${ids.join(", ")}`);
    }
  }

  for (const { id, draft } of drafts) {
    lines.push(`## ${id}`);
    for (const c of draft.claims ?? []) {
      const ch = c.children?.length ? ` ch:[${c.children.join(",")}]` : "";
      const blks = [...new Set((c.refs ?? []).map((r) => sourceBlock.get(r)).filter(Boolean))];
      lines.push(
        `- ${c.id} [${c.origin}] ${c.title} | ${c.text}${ch}${blks.length ? ` @${blks.join(",")}` : ""}`,
      );
    }
    if (draft.relations?.length) {
      lines.push("relations:");
      for (const r of draft.relations) {
        lines.push(
          `- ${r.id} [scope:${r.scope}] [${(r.parents ?? []).join(",")}] -${r.kind}/${r.origin}-> ${r.target} | ${r.reason}`,
        );
      }
    }
    if (draft.terms?.length) {
      lines.push("terms:");
      for (const t of draft.terms) {
        lines.push(`- ${t.id}: ${t.name} = ${t.definition} (stages:${(t.stages ?? []).join(",")})`);
      }
    }
    if (draft.issues?.length) {
      lines.push("issues:");
      for (const is of draft.issues) {
        lines.push(`- ${is.id} [${is.kind}] ${(is.targets ?? []).join(",")}: ${is.text}`);
      }
    }
  }

  const removedOldIds = [];
  const modifiedOldIds = [];
  let unchangedOldCount = 0;
  if (prevBook) {
    const currentByKind = {
      nodes: new Map(allClaims.map(({ chapter, ...c }) => [c.id, c])),
      edges: new Map(allRelations.map(({ chapter, ...r }) => [r.id, r])),
      terms: new Map(allTerms.map(({ chapter, ...t }) => [t.id, t])),
      sources: new Map(allSources.map(({ chapter, ...s }) => [s.id, s])),
      issues: new Map(allIssues.map(({ chapter, ...is }) => [is.id, is])),
    };
    const removedLines = [];
    for (const kind of ["nodes", "edges", "terms", "sources", "issues"]) {
      const nextMap = currentByKind[kind];
      for (const oldItem of prevBook[kind] ?? []) {
        const nextItem = nextMap.get(oldItem.id);
        if (!nextItem) {
          removedOldIds.push(oldItem.id);
          const summary =
            oldItem.title ?? oldItem.name ?? oldItem.reason ?? oldItem.text ?? oldItem.block ?? "";
          removedLines.push(`- ${oldItem.id} (${kind}): ${clip(String(summary), 48)}`);
        } else if (JSON.stringify(oldItem) === JSON.stringify(nextItem)) {
          unchangedOldCount++;
        } else {
          const changed = Object.keys(oldItem).filter(
            (k) => JSON.stringify(oldItem[k]) !== JSON.stringify(nextItem[k]),
          );
          modifiedOldIds.push({ id: oldItem.id, kind, changed });
        }
      }
    }
    lines.push("## Previous Version Diff");
    lines.push(
      `auto-unchanged=${unchangedOldCount} same-id-modified=${modifiedOldIds.length} removed=${removedOldIds.length}`,
    );
    if (removedLines.length) {
      lines.push("removed (previousOverrides 必須):");
      lines.push(...removedLines);
    }
    if (modifiedOldIds.length) {
      lines.push("modified (維持なら自動処理可、分割・統合なら previousOverrides に記載):");
      for (const m of modifiedOldIds.slice(0, 60)) {
        lines.push(`- ${m.id} (${m.kind}): ${m.changed.join(",")}`);
      }
      if (modifiedOldIds.length > 60) {
        lines.push(`... 他 ${modifiedOldIds.length - 60} 件`);
      }
    }
  }

  const text = lines.join("\n") + "\n";
  return {
    text,
    stats: {
      chapters: drafts.length,
      claims: allClaims.length,
      relations: allRelations.length,
      terms: allTerms.length,
      issues: allIssues.length,
      sources: allSources.length,
      unresolved: unresolvedByChapter.reduce((sum, x) => sum + x.items.length, 0),
      topLevelCandidates,
      removedOldIds,
      modifiedOldCount: modifiedOldIds.length,
      unchangedOldCount,
      bytes: Buffer.byteLength(text),
    },
  };
}

export function buildReadingView(book, { rootIds = null } = {}) {
  const nodeMap = new Map(book.nodes.map((n) => [n.id, n]));
  const edgesByScope = new Map();
  for (const e of book.edges) {
    if (!edgesByScope.has(e.scope)) edgesByScope.set(e.scope, []);
    edgesByScope.get(e.scope).push(e);
  }
  const selectedRoots = rootIds?.length
    ? book.roots.filter((id) => rootIds.includes(id))
    : book.roots;

  const lines = [];
  lines.push(`# Reading View (批判非表示): ${book.book.title} / ${book.book.author} (v${book.book.version})`);
  lines.push(`overview: ${book.book.overview}`);
  lines.push(`thesis: ${book.book.thesis}`);

  const visibleNodes = new Set();
  const visited = new Set();

  function renderScopeEdges(scope, indent) {
    const list = edgesByScope.get(scope) ?? [];
    for (const e of list) {
      if (scope === "root" && rootIds?.length) {
        const hit =
          selectedRoots.includes(e.target) ||
          e.parents.some((p) => selectedRoots.includes(p));
        if (!hit) continue;
      }
      lines.push(
        `${indent}edge ${e.id}: [${e.parents.join(", ")}] -${e.kind} ${originTag(e.origin)}-> ${e.target} | ${e.reason}`,
      );
    }
  }

  function renderNode(id, depth) {
    const indent = "  ".repeat(depth);
    const node = nodeMap.get(id);
    if (!node) return;
    visibleNodes.add(id);
    if (visited.has(id)) {
      lines.push(`${indent}- ${id} (既出: ${id} ${node.title})`);
      return;
    }
    visited.add(id);
    lines.push(`${indent}- ${id} ${originTag(node.origin)} ${node.title}: ${node.text}`);
    if (node.children.length) {
      for (const childId of node.children) renderNode(childId, depth + 1);
      renderScopeEdges(id, "  ".repeat(depth + 1));
    }
  }

  lines.push("## Roots");
  for (const rid of selectedRoots) renderNode(rid, 0);
  if ((edgesByScope.get("root") ?? []).length) {
    lines.push("## Root Edges");
    renderScopeEdges("root", "");
  }

  const visibleTerms = (book.terms ?? []).filter(
    (t) => !rootIds?.length || t.stages.some((s) => visibleNodes.has(s)),
  );
  if (visibleTerms.length) {
    lines.push("## Terms");
    for (const t of visibleTerms) {
      lines.push(`- ${t.name}: ${t.definition} (stages: ${t.stages.join(", ")})`);
    }
  }

  const visibleIssues = (book.issues ?? []).filter(
    (is) =>
      is.kind !== "批判" &&
      (!rootIds?.length || is.targets.some((tid) => visibleNodes.has(tid))),
  );
  if (visibleIssues.length) {
    lines.push("## Issues (緊張・曖昧のみ)");
    for (const is of visibleIssues) {
      lines.push(`- ${is.id} [${is.kind}] (${is.targets.join(", ")}): ${is.text}`);
    }
  }

  const text = lines.join("\n") + "\n";
  return {
    text,
    stats: {
      roots: selectedRoots.length,
      nodes: visibleNodes.size,
      hiddenCritiques: (book.issues ?? []).filter((is) => is.kind === "批判").length,
      bytes: Buffer.byteLength(text),
    },
  };
}

function compactRefEstimate(source, blockRow, localId) {
  if (!blockRow) return source.id;
  if (source.quote === blockRow.raw) return localId;
  const segs = segmentRaw(blockRow.raw);
  for (let i = 0; i < segs.length; i++) {
    for (let j = i; j < segs.length; j++) {
      if (blockRow.raw.slice(segs[i].start, segs[j].end) === source.quote) {
        return i === j ? `${localId}:${i + 1}` : `${localId}:${i + 1}-${j + 1}`;
      }
    }
  }
  const clean = source.quote.replace(/\r?\n/g, "");
  const chars = [...clean];
  if (chars.length <= 16) return `${localId}@${clean}`;
  return `${localId}@${chars.slice(0, 6).join("")}..${chars.slice(-6).join("")}`;
}

export function estimateWorkflow({
  textBytes,
  checkedBytes,
  blocksBytes,
  locationsBytes,
  scanResult,
  chapterPackets,
  mergePacket,
  readingView,
  draftFiles = [],
  mergeRawBytes = 0,
  mergeObj = null,
  bookBytes = 0,
  allBlocks = [],
  prevBook = null,
}) {
  const blockMap = new Map(allBlocks.map((b) => [b.block, b]));

  const legacyInputBytes =
    textBytes +
    checkedBytes +
    blocksBytes +
    locationsBytes +
    draftFiles.reduce((sum, f) => sum + f.rawBytes, 0) +
    bookBytes;

  const optimizedInputBytes =
    (scanResult?.stats.bytes ?? 0) +
    chapterPackets.reduce((sum, p) => sum + p.stats.bytes, 0) +
    (mergePacket?.stats.bytes ?? 0) +
    (readingView?.stats.bytes ?? 0);

  let legacyOutputBytes = 0;
  let optimizedOutputBytes = 0;

  for (const { id, rawBytes, draft } of draftFiles) {
    legacyOutputBytes += rawBytes;
    const chapterBlocks = allBlocks.filter((b) => b.block.startsWith(`${id}.`));
    const blockToLocal = new Map(chapterBlocks.map((b, i) => [b.block, `B${i + 1}`]));
    const sourceMap = new Map((draft.sources ?? []).map((s) => [s.id, s]));
    const toCompactRefs = (refs = []) =>
      refs.map((sid) => {
        const s = sourceMap.get(sid);
        if (!s) return sid;
        const local = blockToLocal.get(s.block) ?? s.block;
        return compactRefEstimate(s, blockMap.get(s.block), local);
      });

    const compactDraft = {
      claims: (draft.claims ?? []).map(({ children, refs, ...rest }) => {
        const item = { ...rest, refs: toCompactRefs(refs) };
        if (children?.length) item.children = children;
        return item;
      }),
    };
    if (draft.relations?.length) {
      compactDraft.relations = draft.relations.map(({ refs, ...rest }) => ({
        ...rest,
        refs: toCompactRefs(refs),
      }));
    }
    if (draft.terms?.length) {
      compactDraft.terms = draft.terms.map(({ refs, ...rest }) => ({
        ...rest,
        refs: toCompactRefs(refs),
      }));
    }
    if (draft.issues?.length) {
      compactDraft.issues = draft.issues.map(({ refs, ...rest }) => ({
        ...rest,
        refs: toCompactRefs(refs),
      }));
    }
    if (draft.unresolved?.length) compactDraft.unresolved = draft.unresolved;
    const nonAdopted = (draft.coverage ?? [])
      .filter((c) => c.status !== "採用")
      .map((c) => ({ ...c, block: blockToLocal.get(c.block) ?? c.block }));
    if (nonAdopted.length) compactDraft.coverage = nonAdopted;
    optimizedOutputBytes += Buffer.byteLength(JSON.stringify(compactDraft));
  }

  if (mergeObj) {
    legacyOutputBytes += mergeRawBytes;
    const { input: _in, previous, ...rest } = mergeObj;
    const compactMerge = { ...rest };
    const chapterByKind = {
      nodes: new Map(draftFiles.flatMap(({ draft }) => (draft.claims ?? []).map((x) => [x.id, x]))),
      edges: new Map(draftFiles.flatMap(({ draft }) => (draft.relations ?? []).map((x) => [x.id, x]))),
      terms: new Map(draftFiles.flatMap(({ draft }) => (draft.terms ?? []).map((x) => [x.id, x]))),
      issues: new Map(draftFiles.flatMap(({ draft }) => (draft.issues ?? []).map((x) => [x.id, x]))),
    };
    for (const kind of ["nodes", "edges", "terms", "issues"]) {
      if (!Array.isArray(compactMerge[kind])) continue;
      compactMerge[kind] = compactMerge[kind].map((item) => {
        const base = chapterByKind[kind].get(item.id);
        if (!base) return item;
        const patch = { id: item.id };
        for (const [k, v] of Object.entries(item)) {
          if (k === "id") continue;
          if (JSON.stringify(base[k]) !== JSON.stringify(v)) patch[k] = v;
        }
        return patch;
      });
    }
    if (Array.isArray(previous) && previous.length && prevBook) {
      const removedIds = new Set(mergePacket?.stats.removedOldIds ?? []);
      const overrides = previous.filter((p) => removedIds.has(p.oldId));
      if (overrides.length) compactMerge.previousOverrides = overrides;
    }
    optimizedOutputBytes += Buffer.byteLength(JSON.stringify(compactMerge));
  }

  const pct = (before, after) =>
    before > 0 ? Math.round(((before - after) / before) * 1000) / 10 : 0;

  return {
    input: {
      legacyBytes: legacyInputBytes,
      optimizedBytes: optimizedInputBytes,
      reductionPct: pct(legacyInputBytes, optimizedInputBytes),
      breakdown: {
        scanBytes: scanResult?.stats.bytes ?? 0,
        chapterPacketsBytes: chapterPackets.reduce((s, p) => s + p.stats.bytes, 0),
        mergePacketBytes: mergePacket?.stats.bytes ?? 0,
        readingViewBytes: readingView?.stats.bytes ?? 0,
      },
    },
    output: {
      legacyBytes: legacyOutputBytes,
      optimizedBytes: optimizedOutputBytes,
      reductionPct: pct(legacyOutputBytes, optimizedOutputBytes),
    },
    total: {
      legacyBytes: legacyInputBytes + legacyOutputBytes,
      optimizedBytes: optimizedInputBytes + optimizedOutputBytes,
      reductionPct: pct(
        legacyInputBytes + legacyOutputBytes,
        optimizedInputBytes + optimizedOutputBytes,
      ),
    },
  };
}
