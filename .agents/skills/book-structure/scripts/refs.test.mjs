import test from "node:test";
import assert from "node:assert/strict";
import {
  segmentRaw,
  indexChapterBlocks,
  resolveCompactRef,
  parseRefString,
} from "./refs.mjs";

test("segmentRaw は文末記号で連続区間を分割し、改行を含んだ原文をそのまま復元できる", () => {
  const raw = "青い種は\n寒さに強い。「冬でも\n育つ。」次の文だ！最後の文？";
  const segs = segmentRaw(raw);
  assert.equal(segs.length, 4);
  assert.equal(raw.slice(segs[0].start, segs[0].end), "青い種は\n寒さに強い。");
  assert.equal(segs[0].clean, "青い種は寒さに強い。");
  assert.equal(raw.slice(segs[1].start, segs[1].end), "「冬でも\n育つ。」");
  assert.equal(raw.slice(segs[2].start, segs[2].end), "次の文だ！");
  assert.equal(raw.slice(segs[3].start, segs[3].end), "最後の文？");
  assert.equal(raw.slice(segs[0].start, segs[1].end), "青い種は\n寒さに強い。「冬でも\n育つ。」");
});

test("resolveCompactRef は全体・文番号範囲・改行跨ぎアンカー・部分一致を原文通りに切り出す", () => {
  const blocks = [
    {
      block: "c01.s01.p01.b01",
      chapter: "第一章",
      section: "序",
      page: "3",
      raw: "青い種は\n寒さに強い。北の畑でも\n芽が出る。",
      clean: "青い種は寒さに強い。北の畑でも芽が出る。",
      flags: [],
    },
    {
      block: "c01.s01.p01.b02",
      chapter: "第一章",
      section: "序",
      page: "3",
      raw: "赤い種は赤い畑にまく。",
      clean: "赤い種は赤い畑にまく。",
      flags: [],
    },
  ];
  const allBlocks = new Map(blocks.map((b) => [b.block, b]));
  const localMap = indexChapterBlocks(blocks);

  assert.deepEqual(resolveCompactRef("B1", { localMap, allBlocks }), {
    block: "c01.s01.p01.b01",
    quote: "青い種は\n寒さに強い。北の畑でも\n芽が出る。",
  });
  assert.deepEqual(resolveCompactRef("B1:1", { localMap, allBlocks }), {
    block: "c01.s01.p01.b01",
    quote: "青い種は\n寒さに強い。",
  });
  assert.deepEqual(resolveCompactRef("B1:1-2", { localMap, allBlocks }), {
    block: "c01.s01.p01.b01",
    quote: "青い種は\n寒さに強い。北の畑でも\n芽が出る。",
  });
  assert.deepEqual(resolveCompactRef("B1@種は寒..強い。", { localMap, allBlocks }), {
    block: "c01.s01.p01.b01",
    quote: "種は\n寒さに強い。",
  });
  assert.deepEqual(resolveCompactRef("B1@畑でも芽が", { localMap, allBlocks }), {
    block: "c01.s01.p01.b01",
    quote: "畑でも\n芽が",
  });
  assert.deepEqual(
    resolveCompactRef("c01.s01.p01.b01:2", { localMap, allBlocks }),
    {
      block: "c01.s01.p01.b01",
      quote: "北の畑でも\n芽が出る。",
    },
  );
  assert.throws(
    () => resolveCompactRef("B2@赤い..まく。", { localMap, allBlocks }),
    /複数/,
  );
  assert.throws(
    () => resolveCompactRef("B1:3", { localMap, allBlocks }),
    /範囲外/,
  );
  assert.throws(
    () => resolveCompactRef("B1@存在しない", { localMap, allBlocks }),
    /一致しません/,
  );
});

test("parseRefString は通常の出典IDと短縮参照を区別する", () => {
  assert.equal(parseRefString("c01_s01"), null);
  assert.equal(parseRefString("sa"), null);
  assert.deepEqual(parseRefString("B3"), { target: "B3", mode: "whole" });
  assert.deepEqual(parseRefString("B3:2"), { target: "B3", mode: "segments", from: 2, to: 2 });
  assert.deepEqual(parseRefString("B3:1-3"), { target: "B3", mode: "segments", from: 1, to: 3 });
  assert.deepEqual(parseRefString("B3@頭..尾"), { target: "B3", mode: "anchor", start: "頭", end: "尾" });
  assert.deepEqual(parseRefString("B3@抜粋"), { target: "B3", mode: "substring", text: "抜粋" });
  assert.deepEqual(parseRefString("c01.s01.p01.b01:2"), {
    target: "c01.s01.p01.b01",
    mode: "segments",
    from: 2,
    to: 2,
  });
});
