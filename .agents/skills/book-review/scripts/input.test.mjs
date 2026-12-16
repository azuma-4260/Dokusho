import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { fixture } from "./fixture.mjs";
import { locate, verify } from "./input.mjs";

test("構造化完了後の変更を拒否する", (t) => {
  const original = process.cwd(),
    cwd = fixture();
  t.after(() => {
    process.chdir(original);
    rmSync(cwd, { recursive: true, force: true });
  });
  process.chdir(cwd);
  const base = locate("架空"),
    { work, fingerprint } = verify(base);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  for (const file of [
    "manifest.json",
    "handoff.json",
    "pending.json",
    "c0.json",
    "merge.json",
    "chapters/c1.json",
    "integrations/book.json",
    "locations.jsonl",
    "book.json",
    "blocks.jsonl",
    "coverage.jsonl",
    "../../../structure-status.json",
    "../../../map.json",
    "../../../OCR/text.txt",
    "../../../PNG/1.png",
  ]) {
    const path = work + "/" + file,
      prior = readFileSync(path);
    writeFileSync(path, '{"pending":1}');
    assert.throws(() => verify(base), file);
    writeFileSync(path, prior);
  }
  assert.equal(verify(base).fingerprint, fingerprint);
});
