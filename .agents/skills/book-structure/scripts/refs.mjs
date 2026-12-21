const SENTENCE_END = /[。！？!?][」』）)】》”’"']*/g;
const COMPACT_TARGET = /^(B[1-9]\d*|c\d+\.s\d+\.p\d+\.b\d+)(?:(:[1-9]\d*(?:-[1-9]\d*)?)|@([\s\S]+))?$/;

export function segmentRaw(raw) {
  const segs = [];
  let last = 0;
  SENTENCE_END.lastIndex = 0;
  let match;
  while ((match = SENTENCE_END.exec(raw)) !== null) {
    const end = match.index + match[0].length;
    pushSegment(segs, raw, last, end);
    last = end;
  }
  if (last < raw.length) {
    pushSegment(segs, raw, last, raw.length);
  }
  return segs;
}

function pushSegment(segs, raw, from, to) {
  const slice = raw.slice(from, to);
  const lead = slice.length - slice.trimStart().length;
  const trail = slice.length - slice.trimEnd().length;
  const start = from + lead;
  const end = to - trail;
  if (start >= end) return;
  const text = raw.slice(start, end);
  segs.push({
    index: segs.length + 1,
    start,
    end,
    raw: text,
    clean: text.replace(/\r?\n/g, ""),
  });
}

export function indexChapterBlocks(chapterBlocks) {
  const map = new Map();
  chapterBlocks.forEach((row, index) => {
    map.set(`B${index + 1}`, row);
  });
  return map;
}

function buildCleanIndex(raw) {
  const chars = [];
  const rawIndices = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\r" || ch === "\n") continue;
    chars.push(ch);
    rawIndices.push(i);
  }
  return { clean: chars.join(""), rawIndices };
}

function findCleanMatches(clean, needle, fromIndex = 0) {
  const matches = [];
  if (!needle) return matches;
  let pos = fromIndex;
  while (true) {
    const idx = clean.indexOf(needle, pos);
    if (idx === -1) break;
    matches.push({ start: idx, end: idx + needle.length });
    pos = idx + 1;
  }
  return matches;
}

export function snapQuoteToRaw(raw, quote) {
  if (typeof quote !== "string" || !quote.trim()) {
    throw Error("引用が空です");
  }
  if (raw.includes(quote)) return quote;
  const normalized = quote.replace(/\r?\n/g, "");
  const { clean, rawIndices } = buildCleanIndex(raw);
  const matches = findCleanMatches(clean, normalized);
  if (matches.length === 0) {
    throw Error("引用が段落原文と一致しません");
  }
  if (matches.length > 1) {
    throw Error("引用が段落内で複数箇所に一致します");
  }
  const m = matches[0];
  return raw.slice(rawIndices[m.start], rawIndices[m.end - 1] + 1);
}

export function resolveAnchor(raw, startStr, endStr) {
  const startClean = startStr.replace(/\r?\n/g, "");
  const endClean = endStr.replace(/\r?\n/g, "");
  if (!startClean || !endClean) {
    throw Error("アンカーの開始または終了が空です");
  }
  const { clean, rawIndices } = buildCleanIndex(raw);
  const starts = findCleanMatches(clean, startClean);
  if (starts.length === 0) {
    throw Error("アンカー開始語が段落原文と一致しません");
  }
  if (starts.length > 1) {
    throw Error("アンカー開始語が段落内で複数箇所に一致します");
  }
  const s = starts[0];
  const ends = findCleanMatches(clean, endClean, s.end);
  if (ends.length === 0) {
    throw Error("アンカー終了語が開始語以降に一致しません");
  }
  if (ends.length > 1) {
    throw Error("アンカー終了語が段落内で複数箇所に一致します");
  }
  const e = ends[0];
  return raw.slice(rawIndices[s.start], rawIndices[e.end - 1] + 1);
}

export function parseRefString(ref) {
  if (typeof ref !== "string") return null;
  const m = COMPACT_TARGET.exec(ref);
  if (!m) return null;
  const target = m[1];
  const segSpec = m[2];
  const atSpec = m[3];
  if (segSpec !== undefined) {
    const [a, b] = segSpec.slice(1).split("-").map(Number);
    return { target, mode: "segments", from: a, to: b ?? a };
  }
  if (atSpec !== undefined) {
    const sep = atSpec.indexOf("..");
    if (sep >= 0) {
      const start = atSpec.slice(0, sep);
      const end = atSpec.slice(sep + 2);
      if (!start || !end) {
        throw Error(`短縮参照のアンカー形式を確認してください: ${ref}`);
      }
      return { target, mode: "anchor", start, end };
    }
    return { target, mode: "substring", text: atSpec };
  }
  return { target, mode: "whole" };
}

export function resolveBlockTarget(target, { localMap = new Map(), allBlocks = new Map() }) {
  const row = target.startsWith("B") ? localMap.get(target) : allBlocks.get(target);
  if (!row) {
    throw Error(`段落参照が見つかりません: ${target}`);
  }
  return row;
}

export function resolveCompactRef(ref, ctx) {
  const parsed = typeof ref === "string" ? parseRefString(ref) : ref;
  if (!parsed) {
    throw Error(`短縮参照の形式を確認してください: ${String(ref)}`);
  }
  const row = resolveBlockTarget(parsed.target, ctx);
  if (parsed.mode === "whole") {
    return { block: row.block, quote: row.raw };
  }
  if (parsed.mode === "segments") {
    const segs = segmentRaw(row.raw);
    if (
      !Number.isInteger(parsed.from) ||
      !Number.isInteger(parsed.to) ||
      parsed.from < 1 ||
      parsed.to < parsed.from ||
      parsed.to > segs.length
    ) {
      throw Error(
        `文番号が範囲外です: ${parsed.target}:${parsed.from}-${parsed.to}（全${segs.length}文）`,
      );
    }
    const quote = row.raw.slice(segs[parsed.from - 1].start, segs[parsed.to - 1].end);
    return { block: row.block, quote };
  }
  if (parsed.mode === "anchor") {
    return {
      block: row.block,
      quote: resolveAnchor(row.raw, parsed.start, parsed.end),
    };
  }
  if (parsed.mode === "substring") {
    return {
      block: row.block,
      quote: snapQuoteToRaw(row.raw, parsed.text),
    };
  }
  throw Error(`不明な短縮参照モードです: ${parsed.mode}`);
}
