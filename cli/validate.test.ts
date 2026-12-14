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
