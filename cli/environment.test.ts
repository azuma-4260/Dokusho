import assert from "node:assert/strict";
import test from "node:test";

test("CLI では Node.js の型を使い、ブラウザの document を含めない", () => {
  type HasDocument = "document" extends keyof typeof globalThis ? true : false;
  const hasDocument: HasDocument = false;
  assert.equal("document" in globalThis, hasDocument);
  assert.equal(process.release.name, "node");
});
