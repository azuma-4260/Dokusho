import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOcrScan,
  buildChapterPacket,
  buildMergePacket,
  buildReadingView,
} from "./packets.mjs";

test("buildOcrScan は全ページの要約索引と注記一覧を圧縮生成し、指定ページだけ全文展開する", () => {
  const page1 = "目次\n第一章　種";
  const page2 = "";
  const page3 = "第一章　種\n青い種は寒さに強い。北の畑でも育つ。";
  const full = page1 + "\n\n" + page3;
  const chars = [...full];
  const pages = [
    { start: 0, end: [...page1].length, source: "1.png", sha256: "a" },
    { start: [...page1].length, end: [...page1].length, source: "2.png", sha256: "b" },
    {
      start: [...page1].length + 2,
      end: chars.length,
      source: "3.png",
      sha256: "c",
    },
  ];
  const checkedRecords = [
    { notes: [], corrections: [] },
    { notes: [], corrections: [] },
    { notes: ["[図1] 温度と発芽率"], corrections: [] },
  ];

  const scan = buildOcrScan({ chars, pages, checkedRecords });
  assert.equal(scan.stats.pages, 3);
  assert.equal(scan.stats.blankPages, 1);
  assert.equal(scan.stats.notesPages, 1);
  assert.match(scan.text, /notes:1/);
  assert.doesNotMatch(scan.text, /\[図1\] 温度と発芽率/);
  assert.match(scan.text, /img 2: blank/);
  assert.doesNotMatch(scan.text, /北の畑でも育つ。/);

  const withNotes = buildOcrScan({ chars, pages, checkedRecords, includeNotes: true });
  assert.match(withNotes.text, /\[図1\] 温度と発芽率/);

  const expanded = buildOcrScan({
    chars,
    pages,
    checkedRecords,
    pageRange: new Set([3]),
  });
  assert.match(expanded.text, /北の畑でも育つ。/);
});

test("buildChapterPacket は重複ヘッダとraw/clean二重出力を省き、文番号・注記・割当骨格だけをまとめる", () => {
  const plan = {
    id: "demo",
    version: 1,
    chapters: [
      { id: "c01", title: "第一章", parts: [{ start: 0, section: "序", page: "3" }] },
      { id: "c02", title: "第二章", parts: [{ start: 50 }], context: ["c01"] },
    ],
    skeleton: {
      roots: [
        {
          id: "r1",
          title: "耐寒性",
          text: "青い種は寒さに強い。",
          chapters: ["c01"],
          blocks: ["c01.s01.p01.b01"],
        },
        {
          id: "r2",
          title: "栽培",
          text: "北の畑にまく。",
          chapters: ["c02"],
          blocks: ["c02.s01.p01.b01"],
        },
      ],
      terms: [
        { name: "青い種", chapters: ["c01"], usage: "耐寒品種" },
        { name: "別用語", chapters: ["c02"], usage: "別章のみ" },
      ],
      chapters: [
        { id: "c01", role: "特性提示", roots: ["r1"] },
        { id: "c02", role: "適用", roots: ["r2"] },
      ],
    },
  };
  const allBlocks = [
    {
      block: "c01.s01.p01.b01",
      chapter: "第一章",
      section: "序",
      page: "3",
      raw: "青い種は\n寒さに強い。冬でも育つ。",
      clean: "青い種は寒さに強い。冬でも育つ。",
      flags: [],
    },
    {
      block: "c01.s01.p01.b02",
      chapter: "第一章",
      section: "序",
      page: "3",
      raw: "短い補足。",
      clean: "短い補足。",
      flags: [],
    },
    {
      block: "c02.s01.p01.b01",
      chapter: "第二章",
      section: "節なし",
      page: null,
      raw: "北の畑にまく。",
      clean: "北の畑にまく。",
      flags: [],
    },
  ];
  const locations = [
    { block: "c01.s01.p01.b01", start: 0, end: 18, images: ["1.png"] },
    { block: "c01.s01.p01.b02", start: 20, end: 25, images: ["1.png"] },
    { block: "c02.s01.p01.b01", start: 50, end: 57, images: ["2.png"] },
  ];
  const checkedByImage = new Map([
    ["1.png", { notes: ["[図1] 耐寒比較"] }],
    ["2.png", { notes: ["[図2] 他章の図"] }],
  ]);

  const pkt = buildChapterPacket({
    chapterId: "c01",
    plan,
    allBlocks,
    locations,
    checkedByImage,
    existingDrafts: new Map(),
    pendingHash: "abc123",
  });
  assert.equal(pkt.stats.blocks, 2);
  assert.match(pkt.text, /r1: 耐寒性/);
  assert.doesNotMatch(pkt.text, /r2: 栽培/);
  assert.match(pkt.text, /青い種/);
  assert.doesNotMatch(pkt.text, /別用語/);
  assert.match(pkt.text, /\[図1\] 耐寒比較/);
  assert.doesNotMatch(pkt.text, /\[図2\] 他章の図/);
  assert.match(pkt.text, /B1[\s\S]*1: 青い種は寒さに強い。[\s\S]*2: 冬でも育つ。/);
  assert.match(pkt.text, /B2: 短い補足。/);
  // Section header printed once, not repeated per block
  assert.equal((pkt.text.match(/## 序/g) ?? []).length, 1);
});

test("buildMergePacket は未解決参照・孤立候補・重複用語・前版削除IDを機械抽出する", () => {
  const plan = { id: "demo", version: 2, chapters: [{ id: "c01" }, { id: "c02" }] };
  const drafts = [
    {
      id: "c01",
      draft: {
        claims: [
          { id: "c01a", title: "親", text: "親命題", origin: "explicit", children: ["c01b"], refs: ["s1"] },
          { id: "c01b", title: "子", text: "子命題", origin: "explicit", children: [], refs: ["s1"] },
        ],
        relations: [],
        terms: [{ id: "t1", name: "自由", definition: "定義1", stages: ["c01a"], refs: ["s1"] }],
        issues: [],
        sources: [{ id: "s1", chapter: "一", section: "序", page: "1", block: "c01.s01.p01.b01", quote: "長大な引用文は出さない" }],
        unresolved: ["q1"],
        coverage: [],
      },
    },
    {
      id: "c02",
      draft: {
        claims: [
          { id: "c02a", title: "別章", text: "別章命題", origin: "paraphrase", children: [], refs: ["s2"] },
        ],
        relations: [],
        terms: [{ id: "t2", name: "自由", definition: "定義2", stages: ["c02a"], refs: ["s2"] }],
        issues: [],
        sources: [{ id: "s2", chapter: "二", section: "序", page: "2", block: "c02.s01.p01.b01", quote: "別の長大な引用文" }],
        unresolved: [],
        coverage: [],
      },
    },
  ];
  const prevBook = {
    nodes: [
      { id: "c01a", title: "親", text: "親命題", origin: "explicit", children: ["c01b"], refs: ["s1"] },
      { id: "old_gone", title: "旧命題", text: "消えた命題", origin: "explicit", children: [], refs: ["s_old"] },
    ],
    edges: [],
    terms: [],
    sources: [],
    issues: [],
  };

  const merged = buildMergePacket({ plan, drafts, prevBook });
  assert.match(merged.text, /q1/);
  assert.match(merged.text, /重複用語.*自由/);
  assert.match(merged.text, /old_gone/);
  assert.doesNotMatch(merged.text, /長大な引用文は出さない/);
  assert.deepEqual(merged.stats.topLevelCandidates, ["c01a", "c02a"]);
  assert.deepEqual(merged.stats.removedOldIds, ["old_gone"]);
});

test("buildReadingView は批判を隠し、AI補完を明示し、出典本文を省いた読解用グラフを出す", () => {
  const book = {
    format: "1.0",
    book: {
      id: "demo",
      version: 1,
      title: "架空書",
      author: "著者",
      edition: "初版",
      categories: ["哲学"],
      overview: "概要",
      thesis: "中心主張",
      cover: null,
      fictional: true,
    },
    roots: ["a", "b"],
    nodes: [
      { id: "a", title: "主張A", text: "Aである。", origin: "explicit", children: ["a1"], refs: ["sa"] },
      { id: "a1", title: "詳細A1", text: "Aの補完前提。", origin: "implicit", children: [], refs: ["sa"] },
      { id: "b", title: "主張B", text: "Bである。", origin: "interpretation", children: ["a1"], refs: ["sb"] },
    ],
    edges: [
      { id: "e1", scope: "root", parents: ["a"], target: "b", kind: "帰結", reason: "AからBが導かれる", origin: "implicit", refs: ["sa", "sb"] },
    ],
    sources: [
      { id: "sa", chapter: "一", section: "序", page: "1", block: "c01.s01.p01.b01", quote: "ここには原文引用が入る" },
      { id: "sb", chapter: "一", section: "序", page: "2", block: "c01.s01.p02.b01", quote: "別の原文引用" },
    ],
    terms: [{ id: "t1", name: "概念X", definition: "Xの定義", stages: ["a"], refs: ["sa"] }],
    issues: [
      { id: "i1", targets: ["b"], kind: "批判", text: "これは批判なので非表示", refs: ["sb"] },
      { id: "i2", targets: ["b"], kind: "緊張", text: "これは緊張なので表示", refs: ["sb"] },
    ],
  };

  const view = buildReadingView(book);
  assert.match(view.text, /主張A/);
  assert.match(view.text, /\[AI補完:implicit\]/);
  assert.match(view.text, /\[AI解釈:interpretation\]/);
  assert.match(view.text, /これは緊張なので表示/);
  assert.doesNotMatch(view.text, /これは批判なので非表示/);
  assert.doesNotMatch(view.text, /ここには原文引用が入る/);
  assert.match(view.text, /既出: a1/);
});
