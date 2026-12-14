import assert from "node:assert/strict";
import test from "node:test";
import { reviewCoverage } from "./coverage.ts";

function blocks(...ids: string[]) {
  return ids.map(block => ({
    block, chapter: "港", section: "朝", page: null, raw: "霧。", clean: "霧。", flags: [],
  }));
}

test("保留、除外理由の欠落、処置漏れをまとめて示し、処置済みから除く", () => {
  const result = reviewCoverage(blocks("a", "b", "c", "d", "e"), [
    { block: "a", status: "採用", ids: ["n"] },
    { block: "b", status: "保留", why: "判読不能" },
    { block: "c", status: "非本文", why: " " },
    { block: "e", status: "重複", why: "既出", ids: ["n"] },
  ]);
  assert.equal(result.processed, 2);
  assert.ok(result.errors.some(e => /b.*保留/.test(e)));
  assert.ok(result.errors.some(e => /c.*理由/.test(e)));
  assert.ok(result.errors.some(e => /d.*処置/.test(e)));
});

test("台帳の二重記録、範囲外の段落、空の採用先、不明な処置を拒否する", () => {
  const result = reviewCoverage(blocks("a", "b", "c"), [
    { block: "a", status: "余談", why: "脱線" },
    { block: "a", status: "非本文", why: "柱" },
    { block: "x", status: "採用", ids: ["n"] },
    { block: "b", status: "採用", ids: [" "] },
    JSON.parse('{"block":"c","status":"不明","why":"仮"}'),
  ]);
  assert.equal(result.processed, 0);
  assert.equal(result.errors.length, 4);
});

test("抽出時は理由付きの保留を保存できる", () => {
  assert.deepEqual(reviewCoverage(blocks("a"), [
    { block: "a", status: "保留", why: "判読不能" },
  ], "抽出"), { processed: 0, errors: [] });
});
