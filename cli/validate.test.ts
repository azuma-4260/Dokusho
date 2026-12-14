import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { validateBook } from "./validate.ts";

const sample = readFileSync(new URL("../examples/sample-book.json", import.meta.url), "utf8");

test("架空の書籍は形式検査に通る", () => {
  assert.equal(validateBook(JSON.parse(sample)), true);
});

test("形式の問題を項目の位置と原因で示す", () => {
  const book = JSON.parse(sample);
  delete book.book.title;
  book.book["a/b~"] = true;
  book.nodes[0].origin = "unknown";
  book.nodes[0].text = "";
  assert.equal(validateBook(book), false);
  const errors = validateBook.errors ?? [];
  assert.ok(errors.some(e => e.keyword === "required" && e.instancePath === "/book" && e.params.missingProperty === "title"));
  assert.ok(errors.some(e => e.keyword === "additionalProperties" && e.params.additionalProperty === "a/b~"));
  assert.ok(errors.some(e => e.keyword === "enum" && e.instancePath === "/nodes/0/origin"));
  assert.ok(errors.some(e => e.keyword === "minLength" && e.instancePath === "/nodes/0/text"));
});

test("共有する子 i から祖先 b へ戻る詳細化を拒否する", () => {
  const book = JSON.parse(sample);
  book.nodes.find((node: { id: string }) => node.id === "i").children.push("b");
  assert.equal(validateBook(book), false);
  assert.match(validateBook.errors?.[0].message ?? "", /循環/);
});

test("予約語、種類をまたぐID重複、到達不能、参照先の種類違いを示す", () => {
  for (const [path, value, reason] of [
    ["/terms/0/id", "root", /予約語/],
    ["/sources/0/id", "a", /重複/],
    ["/roots/0", "k", /到達/],
    ["/nodes/0/refs/0", "a", /参照/],
    ["/edges/0/refs/0", "missing", /参照/],
    ["/terms/0/refs/0", "missing", /参照/],
    ["/issues/0/refs/0", "missing", /参照/],
    ["/edges/0/scope", "missing", /参照/],
    ["/edges/0/parents/0", "missing", /参照/],
    ["/edges/0/target", "missing", /参照/],
    ["/roots/0", "missing", /参照/],
    ["/nodes/1/children/0", "missing", /参照/],
    ["/terms/0/stages/0", "sa", /参照/],
    ["/issues/0/targets/0", "sa", /参照/],
  ] as const) {
    const book = JSON.parse(sample);
    const fields = path.slice(1).split("/");
    const last = fields.pop()!;
    fields.reduce((item, field) => item[field], book)[last] = value;
    assert.equal(validateBook(book), false, path);
    const error = validateBook.errors?.[0];
    assert.match(error?.message ?? "", reason, path);
    if (reason.source !== "到達") assert.equal(error?.instancePath, path);
  }
});

test("指定範囲の直下にない前提と結論をすべて示す", () => {
  const book = JSON.parse(sample);
  book.edges[1].parents[2] = "h";
  book.edges[4].target = "k";
  assert.equal(validateBook(book), false);
  const errors = validateBook.errors ?? [];
  assert.deepEqual(errors.map(e => e.instancePath), ["/edges/1/parents/2", "/edges/4/target"]);
  assert.match(errors[0].message ?? "", /前提 h .*範囲 root/);
  assert.match(errors[1].message ?? "", /結論 k .*範囲 b/);
});
