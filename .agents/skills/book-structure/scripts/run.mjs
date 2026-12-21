import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { structure } from "../../../../cli/structure.ts";
import {
  buildChapterPacket,
  buildMergePacket,
  buildOcrScan,
  buildReadingView,
  estimateWorkflow,
  parsePageRange,
} from "./packets.mjs";
import { compileChapter, compileMap, compileMerge } from "./compile.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const digest = (value) => hash(JSON.stringify(value));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const empty = (list) => Array.isArray(list) && !list.length;
function check(ok, message) {
  if (!ok) throw Error(message);
}
function save(path, data) {
  writeFileSync(path + ".tmp", JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
  });
  renameSync(path + ".tmp", path);
}
function saveCompact(path, data) {
  writeFileSync(path + ".tmp", JSON.stringify(data) + "\n", { mode: 0o600 });
  renameSync(path + ".tmp", path);
}
function saveText(path, text) {
  writeFileSync(path + ".tmp", text, { mode: 0o600 });
  renameSync(path + ".tmp", path);
}
function readJsonl(path) {
  return readFileSync(path, "utf8")
    .trimEnd()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
function readInputJson(inFile) {
  const raw = inFile ? readFileSync(inFile, "utf8") : readFileSync(0, "utf8");
  return JSON.parse(raw);
}
function loadCheckedRecords(base, pages) {
  return pages.map((p) => read(join(base, "OCR", "checked", p.sha256 + ".json")));
}
function loadPlanAndWork(base) {
  const plan = read(join(base, "map.json"));
  check(
    typeof plan.id === "string" &&
      /^[a-z][a-z0-9_-]{0,63}$/.test(plan.id) &&
      Number.isSafeInteger(plan.version) &&
      plan.version > 0,
    "map.json ID・版",
  );
  const work = join(base, "work", plan.id, "v" + plan.version);
  return { plan, work, path: (name) => join(work, name) };
}
function computeUnitInputHashes(units) {
  const map = new Map();
  for (const unit of units) {
    const context = unit.context.map((id) => units.find((c) => c.id === id));
    check(context.every(Boolean), "参照章なし");
    map.set(unit.id, digest([unit, context]));
  }
  return map;
}
function loadPrevBook(base, plan) {
  if (plan.version <= 1) return null;
  const prevVersion = plan.version - 1;
  const prevWork = join(base, "work", plan.id, "v" + prevVersion);
  const statusPath = join(prevWork, "reviews", "status.json");
  if (existsSync(statusPath)) {
    const status = read(statusPath);
    if (status?.state === "登録可" && typeof status.round === "string" && status.round) {
      const reviewedPath = join(status.round, "book.json");
      if (existsSync(reviewedPath)) {
        const reviewed = read(reviewedPath);
        if (
          reviewed?.book?.id === plan.id &&
          reviewed?.book?.version === prevVersion
        ) {
          return reviewed;
        }
      }
    }
  }
  const prevPath = join(prevWork, "book.json");
  return existsSync(prevPath) ? read(prevPath) : null;
}
function ensureChaptersHaveBlocks(plan, blocks) {
  const counts = new Map(plan.chapters.map((c) => [c.id, 0]));
  for (const row of blocks) {
    const ch = row.block.split(".")[0];
    if (counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }
  const emptyChapters = [...counts.entries()]
    .filter(([, n]) => n === 0)
    .map(([id]) => id);
  check(
    emptyChapters.length === 0,
    "段落がない章があります: " + emptyChapters.join(" "),
  );
}
function invalidateReady(base, work) {
  save(join(base, "structure-status.json"), { ready: false });
  if (existsSync(work)) {
    save(join(work, "handoff.json"), { ready: false });
  }
}
function ensureBlocksReady(work, path, plan, source, units) {
  if (!existsSync(path("blocks.jsonl")) || !existsSync(path("locations.jsonl"))) {
    mkdirSync(work, { recursive: true });
    const blocks = structure(
      work,
      units,
      "Codex",
      () => {
        throw Error("段落生成のみ");
      },
      [],
      { stopAfterBlocks: true },
    );
    ensureChaptersHaveBlocks(plan, blocks);
    indexBlocks(path, source);
    validateSkeleton(plan, blocks);
  }
}
function inspect(path) {
  const stat = lstatSync(path);
  check(!stat.isSymbolicLink(), "リンクあり");
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) inspect(join(path, name));
  } else
    check(stat.isFile() && stat.nlink === 1, "リンクまたは特殊ファイルあり");
}
function locate(title) {
  check(
    title && !lstatSync("books").isSymbolicLink(),
    "書名と books のリンクを確認",
  );
  const dirs = readdirSync("books", { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const exact = dirs.filter((n) => n.normalize() === title.normalize());
  const matches = exact.length
    ? exact
    : dirs.filter(
        (n) => n.replace(/^\d{8}_/, "").normalize() === title.normalize(),
      );
  check(matches.length === 1, "書名に一致するフォルダ数 " + matches.length);
  const base = join("books", matches[0]);
  check(
    spawnSync("git", ["check-ignore", "-q", "books/"]).status === 0 &&
      !execFileSync("git", ["ls-files", "--", "books/"]).length,
    "Git の除外と追跡を確認",
  );
  inspect(base);
  return base;
}
function input(base) {
  const ocr = join(base, "OCR");
  const chars = [...readFileSync(join(ocr, "text.txt"), "utf8")];
  const map = read(join(ocr, "source-map.json"));
  const legacy = Array.isArray(map);
  if (!legacy)
    check(
      map?.unit === "Unicode code point" &&
        map.origin === 0 &&
        map.end_exclusive === true,
      "source-map の文字位置",
    );
  const rows = legacy ? map : map.images;
  const names = readdirSync(join(base, "PNG")).filter((n) => /\.png$/i.test(n));
  check(
    Array.isArray(rows) && rows.length === names.length && chars.length,
    "source-map の件数",
  );
  const seen = new Set();
  let pos = 0;
  const pages = rows.map((row, i) => {
    const { source, sha256, start, end } = row;
    if (!legacy) {
      const separator = row.separator_before;
      check(
        ["", "\n", "\n\n"].includes(separator) &&
          (i > 0 || separator === "") &&
          start === pos + separator.length &&
          chars.slice(pos, start).join("") === separator &&
          (row.number === undefined || row.number === i + 1) &&
          (row.checked === undefined || row.checked === `checked/${sha256}.json`) &&
          (row.continued === undefined ||
            row.continued === false ||
            (row.continued === true && i > 0 && separator === "")),
        "source-map 画像 " + (i + 1),
      );
      pos += separator.length;
    }
    check(
      names.includes(source) &&
        Number(source.match(/(\d+)\.png$/i)?.[1]) === i + 1 &&
        start === pos &&
        Number.isInteger(end) &&
        end >= start &&
        end <= chars.length &&
        !seen.has(sha256) &&
        hash(readFileSync(join(base, "PNG", source))) === sha256,
      "source-map 画像 " + (i + 1),
    );
    seen.add(sha256);
    pos = end;
    const record = read(join(ocr, "checked", sha256 + ".json"));
    check(
      record.source === source &&
        record.sha256 === sha256 &&
        ["照合済み", "checked"].includes(record.status) &&
        empty(record.unresolved) &&
        Array.isArray(record.notes) &&
        Array.isArray(record.corrections) &&
        record.text === chars.slice(start, end).join(""),
      "checked 画像 " + (i + 1),
    );
    return { start, end, source, sha256, record: digest(record) };
  });
  check(pos === chars.length, "source-map 末尾");
  return { chars, pages };
}
const nonEmpty = (s) => typeof s === "string" && s.trim().length > 0;
function validateSkeleton(plan, blocks) {
  if (plan.skeleton === undefined) return;
  const sk = plan.skeleton;
  check(
    sk && typeof sk === "object" && !Array.isArray(sk),
    "map.json 暫定骨格の形式を確認",
  );
  const chapterIds = new Set(plan.chapters.map((c) => c.id));
  const blockIds = new Set(blocks.map((b) => b.block));
  check(
    Array.isArray(sk.roots) && sk.roots.length > 0,
    "map.json 暫定骨格 roots を確認",
  );
  const rootIds = new Set();
  for (const r of sk.roots) {
    check(
      r &&
        typeof r === "object" &&
        nonEmpty(r.id) &&
        r.id !== "root" &&
        /^[a-z][a-z0-9_-]{0,63}$/.test(r.id) &&
        !rootIds.has(r.id) &&
        nonEmpty(r.title) &&
        nonEmpty(r.text) &&
        Array.isArray(r.chapters) &&
        r.chapters.length > 0 &&
        r.chapters.every((c) => chapterIds.has(c)) &&
        Array.isArray(r.blocks) &&
        r.blocks.length > 0 &&
        r.blocks.every((b) => blockIds.has(b)),
      "map.json 暫定骨格 roots 項目を確認 " + (r?.id ?? ""),
    );
    rootIds.add(r.id);
  }
  check(Array.isArray(sk.terms), "map.json 暫定骨格 terms を確認");
  const termNames = new Set();
  for (const t of sk.terms) {
    check(
      t &&
        typeof t === "object" &&
        nonEmpty(t.name) &&
        !termNames.has(t.name) &&
        nonEmpty(t.usage) &&
        Array.isArray(t.chapters) &&
        t.chapters.length > 0 &&
        t.chapters.every((c) => chapterIds.has(c)),
      "map.json 暫定骨格 terms 項目を確認 " + (t?.name ?? ""),
    );
    termNames.add(t.name);
  }
  check(
    Array.isArray(sk.chapters) && sk.chapters.length === plan.chapters.length,
    "map.json 暫定骨格 chapters 件数を確認",
  );
  const seenChapters = new Set();
  for (const c of sk.chapters) {
    check(
      c &&
        typeof c === "object" &&
        chapterIds.has(c.id) &&
        !seenChapters.has(c.id) &&
        nonEmpty(c.role) &&
        Array.isArray(c.roots) &&
        c.roots.every((rid) => rootIds.has(rid)),
      "map.json 暫定骨格 chapters 項目を確認 " + (c?.id ?? ""),
    );
    seenChapters.add(c.id);
  }
}
function assignedRootsFor(plan, chapterId) {
  if (!plan.skeleton) return undefined;
  const sk = plan.skeleton;
  const chEntry = Array.isArray(sk.chapters)
    ? sk.chapters.find((c) => c.id === chapterId)
    : null;
  const assignedIds = new Set(chEntry?.roots ?? []);
  for (const r of sk.roots ?? []) {
    if (Array.isArray(r.chapters) && r.chapters.includes(chapterId)) {
      assignedIds.add(r.id);
    }
  }
  return (sk.roots ?? [])
    .filter((r) => assignedIds.has(r.id))
    .map(({ id, title, text }) => ({ id, title, text }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
function prepare(plan, { chars, pages }) {
  const parts = plan.chapters.flatMap((c) => c.parts);
  check(parts[0]?.start === 0, "map.json 先頭");
  let index = 0;
  return plan.chapters.map(
    ({ id, title, parts: sections, revision, context = [] }) => {
      check(
        typeof id === "string" && /^c[0-9]+$/.test(id) && sections.length,
        "章IDと範囲",
      );
      const images = new Set();
      const ranges = sections.map(({ start, section, page, flags }) => {
        const end = parts[++index]?.start ?? chars.length;
        check(
          Number.isInteger(start) && start < end && end <= chars.length,
          "map.json 範囲 " + id,
        );
        for (const p of pages)
          if (p.start < end && p.end > start) images.add(p.record);
        return { section, page, flags, text: chars.slice(start, end).join("") };
      });
      const assignedRoots = assignedRootsFor(plan, id);
      const unit = {
        id,
        title,
        parts: ranges,
        revision,
        context,
        images: [...images],
      };
      if (assignedRoots !== undefined) unit.assignedRoots = assignedRoots;
      return unit;
    },
  );
}
function indexBlocks(path, { chars, pages }) {
  const text = chars.join("");
  let cursor = 0,
    position = 0,
    page = 0;
  const rows = readFileSync(path("blocks.jsonl"), "utf8")
    .trimEnd()
    .split("\n")
    .filter(Boolean);
  const lines = rows.map((line) => {
    const { block, raw } = JSON.parse(line);
    const offset = text.indexOf(raw, cursor);
    check(
      offset >= 0 && !text.slice(cursor, offset).trim(),
      "原文位置 " + block,
    );
    const start = position + [...text.slice(cursor, offset)].length;
    const end = start + [...raw].length;
    position = end;
    cursor = offset + raw.length;
    while (pages[page]?.end <= start) page++;
    const images = [];
    for (let i = page; pages[i]?.start < end; i++)
      if (pages[i].end > pages[i].start) images.push(pages[i].source);
    return JSON.stringify({ block, start, end, images }) + "\n";
  });
  check(!text.slice(cursor).trim() && rows.length, "段落範囲を確認");
  writeFileSync(path("locations.jsonl.tmp"), lines.join(""), { mode: 0o600 });
  renameSync(path("locations.jsonl.tmp"), path("locations.jsonl"));
}
function assemble(plan, inputs, merge) {
  check(
    merge.book.id === plan.id &&
      merge.book.version === plan.version &&
      Array.isArray(merge.previous) &&
      empty(merge.unresolved),
    "merge 書誌・旧版対応・未解決",
  );
  const book = { format: "1.0", book: merge.book, roots: merge.roots };
  const mapping = [];
  for (const [key, local] of Object.entries({
    nodes: "claims",
    edges: "relations",
    terms: "terms",
    sources: "sources",
    issues: "issues",
  })) {
    const extras = merge[key] ?? [];
    check(
      new Set(extras.map((item) => item.id)).size === extras.length,
      "merge ID重複 " + key,
    );
    const result = new Map();
    for (const { id, extraction } of inputs) {
      for (const item of extraction[local]) {
        const target = merge.aliases?.[item.id] ?? item.id;
        mapping.push({ chapter: id, local: item.id, global: target });
        if (target === item.id) {
          check(!result.has(target), "章間でID重複 " + id);
          result.set(target, item);
        }
      }
    }
    for (const item of extras) result.set(item.id, item);
    for (const { extraction } of inputs)
      for (const item of extraction[local])
        check(
          result.has(merge.aliases?.[item.id] ?? item.id),
          "統合先なし " + key,
        );
    book[key] = [...result.values()];
  }
  const targets = new Set(
    [...book.nodes, ...book.edges, ...book.terms, ...book.issues].map(
      (x) => x.id,
    ),
  );
  for (const { id, extraction } of inputs) {
    for (const row of extraction.coverage)
      for (const ref of row.ids ?? [])
        check(targets.has(ref), "台帳の確定IDなし " + id);
    for (const ref of extraction.unresolved)
      check(merge.resolutions?.[id]?.[ref]?.trim(), "章間参照が未解決 " + id);
  }
  return { result: book, mapping, previous: merge.previous, unresolved: [] };
}
function main(title, { blocksOnly = false } = {}) {
  const base = locate(title);
  const marker = join(base, "structure-status.json");
  save(marker, { ready: false });
  const source = input(base);
  const plan = read(join(base, "map.json"));
  check(
    typeof plan.id === "string" &&
      /^[a-z][a-z0-9_-]{0,63}$/.test(plan.id) &&
      Number.isSafeInteger(plan.version) &&
      plan.version > 0,
    "map.json ID・版",
  );
  const work = join(base, "work", plan.id, "v" + plan.version);
  const path = (name) => join(work, name);
  mkdirSync(work, { recursive: true });
  check(
    !existsSync(path("approval.json")) && !existsSync(path("reviews")),
    "レビュー開始済み。新版が必要",
  );
  save(path("handoff.json"), { ready: false });
  const units = prepare(plan, source);
  if (blocksOnly) {
    const blocks = structure(
      work,
      units,
      "Codex",
      () => {
        throw Error("段落生成のみ");
      },
      [],
      { stopAfterBlocks: true },
    );
    ensureChaptersHaveBlocks(plan, blocks);
    indexBlocks(path, source);
    validateSkeleton(plan, blocks);
    console.log(work + "/blocks.jsonl 段落生成完了");
    return;
  }
  if (plan.skeleton !== undefined) {
    const blocks = structure(
      work,
      units,
      "Codex",
      () => {
        throw Error("暫定骨格検証中");
      },
      [],
      { stopAfterBlocks: true },
    );
    ensureChaptersHaveBlocks(plan, blocks);
    indexBlocks(path, source);
    validateSkeleton(plan, blocks);
  }
  const drafts = new Map();
  const pending = {};
  function draft(id, key) {
    const file = path(id + ".json");
    const value = existsSync(file) ? read(file) : null;
    if (value?.input === key) return value;
    pending[id] = key;
  }
  const chapters = units.map((unit) => {
    const context = unit.context.map((id) => units.find((c) => c.id === id));
    check(context.every(Boolean), "参照章なし");
    const data = draft(unit.id, digest([unit, context]));
    drafts.set(unit.id, data);
    return { ...unit, revision: digest(data ?? null) };
  });
  const mergeKey = digest([plan, source.pages, [...drafts]]);
  const merge = Object.keys(pending).length ? null : draft("merge", mergeKey);
  save(path("pending.json"), pending);
  const required = (data) => {
    check(data, "要作成・更新 " + Object.keys(pending).join(" ") + " " + work);
    return data;
  };
  let indexed = false;
  structure(
    work,
    chapters,
    "Codex",
    (id) => {
      if (!indexed) {
        indexBlocks(path, source);
        indexed = true;
      }
      const data = required(drafts.get(id));
      check(
        [
          "claims",
          "relations",
          "terms",
          "sources",
          "issues",
          "unresolved",
          "coverage",
        ].every((k) => Array.isArray(data[k])),
        id + " 配列を確認",
      );
      return data;
    },
    [
      {
        id: "book",
        chapters: units.map((c) => c.id),
        revision: digest(merge ?? null),
        run: (inputs) => assemble(plan, inputs, required(merge)),
      },
    ],
  );
  if (!indexed) indexBlocks(path, source);
  ensureChaptersHaveBlocks(plan, readJsonl(path("blocks.jsonl")));
  const integrated = read(path("integrations/book.json"));
  save(path("book.json"), integrated.result);
  const cli = fileURLToPath(
    new URL("../../../../cli/validate-command.ts", import.meta.url),
  );
  const result = spawnSync(process.execPath, [cli, path("book.json"), work], {
    encoding: "utf8",
  });
  save(path("validate.json"), {
    status: result.status,
    output: result.stdout,
    diagnostics: result.stderr,
  });
  check(result.status === 0, "validate.json を確認");
  const hashes = Object.fromEntries(
    [
      "book.json",
      "blocks.jsonl",
      "coverage.jsonl",
      "locations.jsonl",
      "integrations/book.json",
      "validate.json",
    ].map((name) => [name, hash(readFileSync(path(name)))]),
  );
  save(path("handoff.json"), {
    ready: true,
    hashes,
    input: mergeKey,
    pages: source.pages,
    reviewed: false,
  });
  save(marker, {
    ready: true,
    work,
    handoff: hash(readFileSync(path("handoff.json"))),
  });
  console.log(work + "/handoff.json 独立レビュー待ち");
}
function runScan(title, { pagesSpec = null, includeNotes = false, stdout = false } = {}) {
  const base = locate(title);
  const source = input(base);
  const checkedRecords = loadCheckedRecords(base, source.pages);
  const pageRange = pagesSpec ? parsePageRange(pagesSpec) : null;
  const result = buildOcrScan({
    chars: source.chars,
    pages: source.pages,
    checkedRecords,
    pageRange,
    includeNotes,
  });
  if (stdout) {
    process.stdout.write(result.text);
    return;
  }
  const outDir = join(base, "work");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "scan.txt");
  saveText(outPath, result.text);
  console.log(
    `${outPath} pages=${result.stats.pages} chars=${result.stats.chars} blank=${result.stats.blankPages} notesPages=${result.stats.notesPages} bytes=${result.stats.bytes}`,
  );
}
function runMap(title, { inFile = null } = {}) {
  const base = locate(title);
  const source = input(base);
  const spec = readInputJson(inFile);
  const plan = compileMap(spec, source);
  save(join(base, "map.json"), plan);
  main(title, { blocksOnly: true });
}
function runPack(title, { chaptersSpec = null, stdout = false } = {}) {
  const base = locate(title);
  const source = input(base);
  const { plan, work, path } = loadPlanAndWork(base);
  const units = prepare(plan, source);
  ensureBlocksReady(work, path, plan, source, units);
  const allBlocks = readJsonl(path("blocks.jsonl"));
  const locations = readJsonl(path("locations.jsonl"));
  const checkedRecords = loadCheckedRecords(base, source.pages);
  const checkedByImage = new Map(
    source.pages.map((p, i) => [p.source, checkedRecords[i]]),
  );
  const inputHashes = computeUnitInputHashes(units);
  const existingDrafts = new Map();
  const pendingIds = [];
  for (const unit of units) {
    const file = path(unit.id + ".json");
    const val = existsSync(file) ? read(file) : null;
    if (val?.input === inputHashes.get(unit.id)) {
      existingDrafts.set(unit.id, val);
    } else {
      pendingIds.push(unit.id);
    }
  }
  const targets = chaptersSpec
    ? chaptersSpec.split(",").map((s) => s.trim()).filter(Boolean)
    : pendingIds.length
      ? pendingIds
      : units.map((u) => u.id);
  const packetsDir = path("packets");
  if (!stdout) mkdirSync(packetsDir, { recursive: true });
  for (const chapterId of targets) {
    const pkt = buildChapterPacket({
      chapterId,
      plan,
      allBlocks,
      locations,
      checkedByImage,
      existingDrafts,
      pendingHash: inputHashes.get(chapterId),
    });
    if (stdout) {
      process.stdout.write(pkt.text);
    } else {
      const outPath = join(packetsDir, `${chapterId}.txt`);
      saveText(outPath, pkt.text);
      console.log(
        `${outPath} blocks=${pkt.stats.blocks} notes=${pkt.stats.notes} bytes=${pkt.stats.bytes}`,
      );
    }
  }
}
function runDraft(title, chapterId, { inFile = null } = {}) {
  check(typeof chapterId === "string" && /^c[0-9]+$/.test(chapterId), "章IDを指定してください");
  const base = locate(title);
  const source = input(base);
  const { plan, work, path } = loadPlanAndWork(base);
  check(
    !existsSync(path("approval.json")) && !existsSync(path("reviews")),
    "レビュー開始済み。新版が必要",
  );
  const units = prepare(plan, source);
  ensureBlocksReady(work, path, plan, source, units);
  const inputHashes = computeUnitInputHashes(units);
  const expectedInputHash = inputHashes.get(chapterId);
  check(Boolean(expectedInputHash), `章が見つかりません: ${chapterId}`);
  const allBlocks = readJsonl(path("blocks.jsonl"));
  const chapterBlocks = allBlocks.filter((b) => b.block.startsWith(`${chapterId}.`));
  const draftInput = readInputJson(inFile);
  const { compiled, warnings, stats } = compileChapter({
    chapterId,
    draftInput,
    chapterBlocks,
    allBlocks,
    expectedInputHash,
  });
  const outPath = path(`${chapterId}.json`);
  saveCompact(outPath, compiled);
  invalidateReady(base, work);
  for (const w of warnings) console.warn(w);
  console.log(
    `${outPath} claims=${stats.claims} relations=${stats.relations} sources=${stats.sources} coverage=${stats.coverage} autoAdopted=${stats.autoAdopted}`,
  );
}
function loadUpToDateDrafts(units, inputHashes, path) {
  const draftsMap = new Map();
  const missing = [];
  for (const unit of units) {
    const file = path(unit.id + ".json");
    const val = existsSync(file) ? read(file) : null;
    if (val?.input !== inputHashes.get(unit.id)) {
      missing.push(unit.id);
    } else {
      draftsMap.set(unit.id, val);
    }
  }
  check(missing.length === 0, "未作成または古い章案があります: " + missing.join(" "));
  return draftsMap;
}
function runPackMerge(title, { stdout = false } = {}) {
  const base = locate(title);
  const source = input(base);
  const { plan, work, path } = loadPlanAndWork(base);
  const units = prepare(plan, source);
  const inputHashes = computeUnitInputHashes(units);
  const draftsMap = loadUpToDateDrafts(units, inputHashes, path);
  const drafts = units.map((u) => ({ id: u.id, draft: draftsMap.get(u.id) }));
  const prevBook = loadPrevBook(base, plan);
  const pkt = buildMergePacket({ plan, drafts, prevBook });
  if (stdout) {
    process.stdout.write(pkt.text);
    return;
  }
  const packetsDir = path("packets");
  mkdirSync(packetsDir, { recursive: true });
  const outPath = join(packetsDir, "merge.txt");
  saveText(outPath, pkt.text);
  console.log(
    `${outPath} chapters=${pkt.stats.chapters} claims=${pkt.stats.claims} relations=${pkt.stats.relations} unresolved=${pkt.stats.unresolved} removedOld=${pkt.stats.removedOldIds.length} bytes=${pkt.stats.bytes}`,
  );
}
function runMerge(title, { inFile = null, noRun = false } = {}) {
  const base = locate(title);
  const source = input(base);
  const { plan, work, path } = loadPlanAndWork(base);
  check(
    !existsSync(path("approval.json")) && !existsSync(path("reviews")),
    "レビュー開始済み。新版が必要",
  );
  const units = prepare(plan, source);
  ensureBlocksReady(work, path, plan, source, units);
  const inputHashes = computeUnitInputHashes(units);
  const draftsMap = loadUpToDateDrafts(units, inputHashes, path);
  const allBlocks = readJsonl(path("blocks.jsonl"));
  const prevBook = loadPrevBook(base, plan);
  const mergeInput = readInputJson(inFile);
  const { merge, updatedDrafts, stats } = compileMerge({
    plan,
    mergeInput,
    draftsMap,
    allBlocks,
    prevBook,
  });
  for (const [chapterId, updated] of updatedDrafts) {
    saveCompact(path(`${chapterId}.json`), updated);
    draftsMap.set(chapterId, updated);
  }
  const mergeKey = digest([plan, source.pages, [...draftsMap]]);
  saveCompact(path("merge.json"), { input: mergeKey, ...merge });
  invalidateReady(base, work);
  if (noRun) {
    console.log(
      `${path("merge.json")} roots=${stats.roots} aliases=${stats.aliases} updatedChapters=${stats.updatedChapters} previous=${stats.previous}`,
    );
    return;
  }
  main(title);
}
function runReading(title, { rootsSpec = null, stdout = false } = {}) {
  const base = locate(title);
  const { path } = loadPlanAndWork(base);
  const bookPath = path("book.json");
  check(existsSync(bookPath), "book.json がありません");
  const book = read(bookPath);
  const rootIds = rootsSpec
    ? rootsSpec.split(",").map((s) => s.trim()).filter(Boolean)
    : null;
  const view = buildReadingView(book, { rootIds });
  if (stdout) {
    process.stdout.write(view.text);
    return;
  }
  const packetsDir = path("packets");
  mkdirSync(packetsDir, { recursive: true });
  const outPath = join(packetsDir, "reading.txt");
  saveText(outPath, view.text);
  console.log(
    `${outPath} roots=${view.stats.roots} nodes=${view.stats.nodes} hiddenCritiques=${view.stats.hiddenCritiques} bytes=${view.stats.bytes}`,
  );
}
function runEstimate(title) {
  const base = locate(title);
  const source = input(base);
  const checkedRecords = loadCheckedRecords(base, source.pages);
  const checkedBytes = source.pages.reduce(
    (sum, p) => sum + statSync(join(base, "OCR", "checked", p.sha256 + ".json")).size,
    0,
  );
  const textBytes = statSync(join(base, "OCR", "text.txt")).size;
  const scanResult = buildOcrScan({
    chars: source.chars,
    pages: source.pages,
    checkedRecords,
  });
  const checkedByImage = new Map(
    source.pages.map((p, i) => [p.source, checkedRecords[i]]),
  );
  let blocksBytes = 0;
  let locationsBytes = 0;
  let allBlocks = [];
  let chapterPackets = [];
  let draftFiles = [];
  let mergePacket = null;
  let mergeRawBytes = 0;
  let mergeObj = null;
  let bookBytes = 0;
  let readingView = null;
  let prevBook = null;

  if (existsSync(join(base, "map.json"))) {
    const { plan, path } = loadPlanAndWork(base);
    prevBook = loadPrevBook(base, plan);
    if (existsSync(path("blocks.jsonl")) && existsSync(path("locations.jsonl"))) {
      blocksBytes = statSync(path("blocks.jsonl")).size;
      locationsBytes = statSync(path("locations.jsonl")).size;
      allBlocks = readJsonl(path("blocks.jsonl"));
      const locations = readJsonl(path("locations.jsonl"));
      const existingDrafts = new Map();
      for (const ch of plan.chapters) {
        const df = path(`${ch.id}.json`);
        if (existsSync(df)) {
          const rawBytes = statSync(df).size;
          const draft = read(df);
          draftFiles.push({ id: ch.id, rawBytes, draft });
          existingDrafts.set(ch.id, draft);
        }
      }
      chapterPackets = plan.chapters.map((ch) =>
        buildChapterPacket({
          chapterId: ch.id,
          plan,
          allBlocks,
          locations,
          checkedByImage,
          existingDrafts,
        }),
      );
      if (draftFiles.length === plan.chapters.length) {
        mergePacket = buildMergePacket({
          plan,
          drafts: draftFiles.map(({ id, draft }) => ({ id, draft })),
          prevBook,
        });
      }
    }
    if (existsSync(path("merge.json"))) {
      mergeRawBytes = statSync(path("merge.json")).size;
      mergeObj = read(path("merge.json"));
    }
    if (existsSync(path("book.json"))) {
      bookBytes = statSync(path("book.json")).size;
      readingView = buildReadingView(read(path("book.json")));
    }
  }

  const report = estimateWorkflow({
    textBytes,
    checkedBytes,
    blocksBytes,
    locationsBytes,
    scanResult,
    chapterPackets,
    mergePacket,
    readingView,
    draftFiles,
    mergeRawBytes,
    mergeObj,
    bookBytes,
    allBlocks,
    prevBook,
  });
  console.log(JSON.stringify(report, null, 2));
}
function parseCliArgs(argv) {
  const opts = {
    mode: "run",
    title: null,
    blocksOnly: false,
    stdout: false,
    noRun: false,
    includeNotes: false,
    inFile: null,
    pagesSpec: null,
    chaptersSpec: null,
    draftChapter: null,
    rootsSpec: null,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--blocks-only") {
      opts.blocksOnly = true;
    } else if (arg === "--stdout") {
      opts.stdout = true;
    } else if (arg === "--no-run") {
      opts.noRun = true;
    } else if (arg === "--notes") {
      opts.includeNotes = true;
    } else if (arg === "--in") {
      check(i + 1 < argv.length, "--in にファイルパスを指定してください");
      opts.inFile = argv[++i];
    } else if (arg === "--pages") {
      check(i + 1 < argv.length, "--pages に範囲を指定してください");
      opts.pagesSpec = argv[++i];
    } else if (arg === "--scan") {
      opts.mode = "scan";
    } else if (arg === "--map") {
      opts.mode = "map";
    } else if (arg === "--pack") {
      opts.mode = "pack";
      if (positional.length > 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        opts.chaptersSpec = argv[++i];
      }
    } else if (arg === "--draft") {
      opts.mode = "draft";
      check(i + 1 < argv.length, "--draft に章IDを指定してください");
      opts.draftChapter = argv[++i];
    } else if (arg === "--pack-merge") {
      opts.mode = "pack-merge";
    } else if (arg === "--merge") {
      opts.mode = "merge";
    } else if (arg === "--reading") {
      opts.mode = "reading";
      if (positional.length > 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        opts.rootsSpec = argv[++i];
      }
    } else if (arg === "--estimate") {
      opts.mode = "estimate";
    } else if (arg.startsWith("--")) {
      throw Error(`不明なオプションです: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  check(positional.length === 1, "書名を指定してください");
  opts.title = positional[0];
  return opts;
}
export {
  locate,
  input,
  prepare,
  assemble,
  digest,
  indexBlocks,
  structure,
  validateSkeleton,
};
if (import.meta.main ?? (process.argv[1] === fileURLToPath(import.meta.url))) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.mode === "scan") {
      runScan(opts.title, {
        pagesSpec: opts.pagesSpec,
        includeNotes: opts.includeNotes,
        stdout: opts.stdout,
      });
    } else if (opts.mode === "map") {
      runMap(opts.title, { inFile: opts.inFile });
    } else if (opts.mode === "pack") {
      runPack(opts.title, { chaptersSpec: opts.chaptersSpec, stdout: opts.stdout });
    } else if (opts.mode === "draft") {
      runDraft(opts.title, opts.draftChapter, { inFile: opts.inFile });
    } else if (opts.mode === "pack-merge") {
      runPackMerge(opts.title, { stdout: opts.stdout });
    } else if (opts.mode === "merge") {
      runMerge(opts.title, { inFile: opts.inFile, noRun: opts.noRun });
    } else if (opts.mode === "reading") {
      runReading(opts.title, { rootsSpec: opts.rootsSpec, stdout: opts.stdout });
    } else if (opts.mode === "estimate") {
      runEstimate(opts.title);
    } else {
      main(opts.title, { blocksOnly: opts.blocksOnly });
    }
  } catch (error) {
    console.error(
      error instanceof SyntaxError ? "JSON 構文を確認" : error.message,
    );
    process.exitCode = 1;
  }
}
