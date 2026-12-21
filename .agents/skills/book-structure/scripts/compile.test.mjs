import test from "node:test";
import assert from "node:assert/strict";
import { compileMap, compileChapter, compileMerge } from "./compile.mjs";

test("compileMap は画像番号・アンカー・検証済みページ表から正確なコードポイントstartを組み立てる", () => {
  const p1 = "第一章\n導入の文。";
  const p2 = "第一節\n本文の続き。\n第二節\n別の話。";
  const full = p1 + "\n\n" + p2;
  const chars = [...full];
  const pages = [
    { start: 0, end: [...p1].length, source: "1.png", sha256: "a" },
    { start: [...p1].length + 2, end: chars.length, source: "2.png", sha256: "b" },
  ];

  const plan = compileMap(
    {
      id: "demo",
      version: 1,
      chapters: [
        {
          id: "c01",
          title: "第一章",
          parts: [
            { image: 1, section: "序", page: "1" },
            { image: 2, anchor: "第一節", section: "第一節", page: "2" },
          ],
        },
        {
          id: "c02",
          title: "第二章",
          parts: [{ image: 2, anchor: "第二節", section: "第二節" }],
          context: ["c01"],
        },
      ],
    },
    { chars, pages },
  );

  assert.equal(plan.chapters[0].parts[0].start, 0);
  assert.equal(plan.chapters[0].parts[0].page, "1");
  assert.equal(plan.chapters[0].parts[1].start, pages[1].start);
  assert.equal(plan.chapters[1].parts[0].page, null);
  const c2Start = plan.chapters[1].parts[0].start;
  assert.equal(chars.slice(c2Start, c2Start + 3).join(""), "第二節");
});

test("compileChapter は短縮参照からsourcesと採用coverageを自動生成し、未処置段落や長文転記を即座に検出する", () => {
  const longRaw =
    "青い種は冬の厳しい寒さにも耐える性質を持ち、気温が氷点下になる地域であっても安定して発芽できることが知られている。北の畑ではこの特性が春の収穫量を左右するほど重要になる。";
  const chapterBlocks = [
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
      raw: "著者の近況についての雑談。",
      clean: "著者の近況についての雑談。",
      flags: [],
    },
    {
      block: "c01.s01.p01.b03",
      chapter: "第一章",
      section: "序",
      page: "4",
      raw: longRaw,
      clean: longRaw,
      flags: [],
    },
  ];

  // Missing coverage for B2 fails immediately
  assert.throws(
    () =>
      compileChapter({
        chapterId: "c01",
        draftInput: {
          claims: [
            {
              id: "c01a",
              title: "耐寒性",
              text: "青い種は寒さに強い。",
              origin: "explicit",
              refs: ["B1:1"],
            },
            {
              id: "c01b",
              title: "発芽",
              text: "北の畑で重要である。",
              origin: "explicit",
              refs: ["B3:2"],
            },
          ],
        },
        chapterBlocks,
        allBlocks: chapterBlocks,
        expectedInputHash: "hash1",
      }),
    /B2/,
  );

  // Valid compact draft with non-adopted B2 only
  const res = compileChapter({
    chapterId: "c01",
    draftInput: {
      claims: [
        {
          id: "c01a",
          title: "耐寒性",
          text: "青い種は寒さに強い。",
          origin: "explicit",
          refs: ["B1:1"],
        },
        {
          id: "c01b",
          title: "発芽",
          text: "北の畑で重要である。",
          origin: "explicit",
          refs: ["B3:2"],
        },
      ],
      relations: [
        {
          id: "c01r1",
          scope: "root",
          kind: "根拠",
          parents: ["c01a"],
          target: "c01b",
          origin: "synthesis",
          reason: "寒さに強いことが北の畑で重要になる根拠。",
          refs: ["B1:1", "B3:2"],
        },
      ],
      coverage: [{ block: "B2", status: "余談", why: "本論に関係のない近況" }],
    },
    chapterBlocks,
    allBlocks: chapterBlocks,
    expectedInputHash: "hash1",
  });

  assert.equal(res.compiled.input, "hash1");
  // Deduplicated sources: B1:1 and B3:2 shared by claims and relation
  assert.equal(res.compiled.sources.length, 2);
  assert.equal(res.compiled.sources[0].quote, "青い種は\n寒さに強い。");
  assert.equal(res.compiled.sources[0].chapter, "第一章");
  assert.equal(res.compiled.sources[0].page, "3");
  assert.deepEqual(res.compiled.claims[0].children, []);
  assert.deepEqual(res.compiled.coverage, [
    { block: "c01.s01.p01.b01", status: "採用", ids: ["c01a"] },
    { block: "c01.s01.p01.b02", status: "余談", why: "本論に関係のない近況" },
    { block: "c01.s01.p01.b03", status: "採用", ids: ["c01b"] },
  ]);
  assert.equal(res.warnings.length, 0);

  // Full copy of longRaw (>=80 chars) triggers immediate long-copy warning
  const warnRes = compileChapter({
    chapterId: "c01",
    draftInput: {
      claims: [
        { id: "c01a", title: "耐寒性", text: "耐寒性。", origin: "explicit", refs: ["B1:1"] },
        { id: "c01b", title: "発芽", text: "発芽。", origin: "explicit", refs: ["B3"] },
      ],
      coverage: [{ block: "B2", status: "余談", why: "雑談" }],
    },
    chapterBlocks,
    allBlocks: chapterBlocks,
    expectedInputHash: "hash1",
  });
  assert.ok(warnRes.warnings.some((w) => w.includes("長")));
});

test("compileMerge はaliasesによる参照・出典・台帳の書き換えと、v2のprevious自動生成・削除ID必須検査を行う", () => {
  const plan = { id: "demo", version: 2, chapters: [{ id: "c01" }, { id: "c02" }] };
  const draftsMap = new Map([
    [
      "c01",
      {
        input: "h1",
        claims: [
          { id: "c01a", title: "耐寒性", text: "青い種は寒さに強い。", origin: "explicit", children: [], refs: ["c01_s01"] },
        ],
        relations: [],
        terms: [],
        issues: [],
        sources: [
          { id: "c01_s01", chapter: "一", section: "序", page: "1", block: "c01.s01.p01.b01", quote: "青い種は寒さに強い。" },
        ],
        unresolved: ["q1"],
        coverage: [{ block: "c01.s01.p01.b01", status: "採用", ids: ["c01a"] }],
      },
    ],
    [
      "c02",
      {
        input: "h2",
        claims: [
          { id: "c02a", title: "耐寒性再掲", text: "青い種は寒さに強い。", origin: "explicit", children: [], refs: ["c02_s01"] },
          { id: "c02b", title: "播種", text: "北の畑にまく。", origin: "explicit", children: [], refs: ["c02_s02"] },
        ],
        relations: [
          {
            id: "c02r1",
            scope: "root",
            kind: "手段",
            parents: ["c02a"],
            target: "c02b",
            origin: "explicit",
            reason: "寒さに強いので北にまく。",
            refs: ["c02_s01", "c02_s02"],
          },
        ],
        terms: [],
        issues: [],
        sources: [
          { id: "c02_s01", chapter: "二", section: "本", page: "2", block: "c02.s01.p01.b01", quote: "青い種は寒さに強い。" },
          { id: "c02_s02", chapter: "二", section: "本", page: "2", block: "c02.s01.p01.b02", quote: "北の畑にまく。" },
        ],
        unresolved: [],
        coverage: [
          { block: "c02.s01.p01.b01", status: "採用", ids: ["c02a"] },
          { block: "c02.s01.p01.b02", status: "採用", ids: ["c02b"] },
        ],
      },
    ],
  ]);

  const prevBook = {
    nodes: [
      { id: "c01a", title: "耐寒性", text: "青い種は寒さに強い。", origin: "explicit", children: [], refs: ["c01_s01"] },
      { id: "c02a", title: "耐寒性再掲", text: "青い種は寒さに強い。", origin: "explicit", children: [], refs: ["c02_s01"] },
      { id: "old_deleted", title: "旧項目", text: "消えた項目。", origin: "explicit", children: [], refs: ["c01_s01"] },
    ],
    edges: [],
    terms: [],
    sources: [
      { id: "c01_s01", chapter: "一", section: "序", page: "1", block: "c01.s01.p01.b01", quote: "青い種は寒さに強い。" },
    ],
    issues: [],
  };

  const baseMergeInput = {
    book: {
      title: "架空",
      author: "著者",
      edition: "初版",
      categories: ["農業"],
      overview: "概要",
      thesis: "中心",
      fictional: true,
      cover: null,
    },
    roots: ["c01a", "c02b"],
    aliases: { c02a: "c01a" },
    resolutions: { c01: { q1: "c02.s01.p01.b02で回答確認" } },
  };

  // Missing override for deleted old_deleted fails closed
  assert.throws(
    () =>
      compileMerge({
        plan,
        mergeInput: baseMergeInput,
        draftsMap,
        allBlocks: [],
        prevBook,
      }),
    /old_deleted/,
  );

  const compiled = compileMerge({
    plan,
    mergeInput: {
      ...baseMergeInput,
      nodes: [{ id: "c01a", children: ["c02b"] }],
      previousOverrides: [
        {
          oldId: "old_deleted",
          candidates: [],
          decision: "削除",
          reason: "余談として除外したため",
        },
      ],
    },
    draftsMap,
    allBlocks: [],
    prevBook,
  });

  // c01a inherits existing title/text/origin from chapter AND merges c02a's refs + patched children
  const mergedNode = compiled.merge.nodes.find((n) => n.id === "c01a");
  assert.equal(mergedNode.title, "耐寒性");
  assert.equal(mergedNode.text, "青い種は寒さに強い。");
  assert.equal(mergedNode.origin, "explicit");
  assert.deepEqual(mergedNode.children, ["c02b"]);
  assert.deepEqual(mergedNode.refs, ["c01_s01", "c02_s01"]);
  // c02r1 parent rewritten from c02a -> c01a
  const rewrittenEdge = compiled.merge.edges.find((e) => e.id === "c02r1");
  assert.deepEqual(rewrittenEdge.parents, ["c01a"]);
  // c02 coverage rewritten from c02a -> c01a
  assert.deepEqual(compiled.updatedDrafts.get("c02").coverage[0].ids, ["c01a"]);
  // Auto-generated previous covers all 4 old items
  assert.equal(compiled.merge.previous.length, 4);
  const aliasedPrev = compiled.merge.previous.find((p) => p.oldId === "c02a");
  assert.equal(aliasedPrev.decision, "統合");
  assert.deepEqual(aliasedPrev.candidates, ["c01a"]);
  const deletedPrev = compiled.merge.previous.find((p) => p.oldId === "old_deleted");
  assert.equal(deletedPrev.decision, "削除");
});
