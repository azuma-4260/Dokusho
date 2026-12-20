import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BookDocument } from "./book.d.ts";
import { structure } from "./structure.ts";

const sample = "examples/sample-book.json";

function validate(...args: string[]) {
  return spawnSync(process.execPath, ["cli/validate-command.ts", ...args], { encoding: "utf8" });
}

test("原文なしのサンプルでは未検査と明示する", () => {
  const result = validate(sample);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /原文.*未検査/);
});

test("章別に保存した原文と引用を照合し、位置の誤りと未処置の段落をまとめて示す", t => {
  const dir = mkdtempSync(join(tmpdir(), "source-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const book: BookDocument = JSON.parse(readFileSync(sample, "utf8"));
  const chapters = book.sources.map(({ id, chapter, section, page, quote }) => ({
    id, title: chapter, parts: [{ section, page, text: "前文。" + quote + "後文。" }],
  }));
  structure(dir, chapters, "試験", (id, [block]) => {
    book.sources.find(s => s.id === id)!.block = block.block;
    return {
      claims: [{ id: "a", text: block.clean }], terms: [], relations: [], unresolved: [],
      coverage: [{ block: block.block, status: "採用", ids: ["a"] }],
    };
  }, []);
  const path = join(dir, "book.json");
  writeFileSync(path, JSON.stringify(book));
  const ok = validate(path, dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(`${chapters.length}/${chapters.length}`));

  const sg = book.sources.find(s => s.id === "sg")!;
  sg.quote = sg.quote.replace("できる。", "できない。");
  const other = book.sources.find(s => s !== sg)!;
  other.page = null;
  other.chapter += "別章";
  other.section += "別節";
  writeFileSync(path, JSON.stringify(book));
  writeFileSync(join(dir, "coverage.jsonl"), "");
  const bad = validate(path, dir);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /sg.*引用/);
  assert.match(bad.stderr, /章.*節.*ページ/s);
  assert.match(bad.stderr, /処置/);
  assert.ok(bad.stdout.includes(`0/${chapters.length}`));
});

test("指定先に原文がない場合は未検査として失敗する", t => {
  const dir = mkdtempSync(join(tmpdir(), "missing-source-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = validate(sample, dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /blocks.jsonl.*未検査/);
});

test("登録判定は検査を再実行し、承認後に変わったファイルを拒否する", t => {
  const dir = mkdtempSync(join(tmpdir(), "approval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "book.json");
  const blocks = join(dir, "blocks.jsonl");
  const coverage = join(dir, "coverage.jsonl");
  const approval = join(dir, "approval.json");
  const book: BookDocument = JSON.parse(readFileSync(sample, "utf8"));
  writeFileSync(path, JSON.stringify(book));
  writeFileSync(blocks, book.sources.map(({ quote, ...source }) =>
    JSON.stringify({ ...source, raw: quote })).join("\n"));
  writeFileSync(coverage, book.sources.map(({ block }) =>
    JSON.stringify({ block, status: "採用", ids: ["a"] })).join("\n"));
  const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const review = { completed: true, mainArgumentsChecked: true };
  function approve(findings: object[] = []) {
    writeFileSync(approval, JSON.stringify({
      hashes: { book: digest(path), blocks: digest(blocks), coverage: digest(coverage) },
      sourceChecked: true, reviews: { codex: review, claude: review, antigravity: review },
      findings,
    }));
  }
  const check = () => validate(path, dir, "--review", approval);
  assert.equal(check().status, 1);
  approve([{ id: "rev01", severity: "major", state: "open", reason: "条件の補足は保留して残す" }]);
  const allowedOpen = check();
  assert.equal(allowedOpen.status, 0, allowedOpen.stderr);
  assert.match(allowedOpen.stdout, /登録可/);
  approve();
  const ok = check();
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /登録可/);
  for (const file of [path, blocks, coverage]) {
    const original = readFileSync(file);
    writeFileSync(file, "\n", { flag: "a" });
    const changed = check();
    assert.equal(changed.status, 1, file);
    assert.doesNotMatch(changed.stdout, /登録可/);
    writeFileSync(file, original);
  }
  writeFileSync(coverage, "");
  approve();
  const incomplete = check();
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stderr, /処置/);
});

test("長い段落の全文転記や引用比率過多を原文を出さずに警告する", t => {
  const dir = mkdtempSync(join(tmpdir(), "quote-warn-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const book: BookDocument = JSON.parse(readFileSync(sample, "utf8"));
  const longText = "あ".repeat(120) + "秘密の架空本文";
  const chapters = book.sources.map(({ id, chapter, section, page }) => ({
    id, title: chapter, parts: [{ section, page, text: longText }],
  }));
  structure(dir, chapters, "試験", (id, [block]) => {
    const src = book.sources.find(s => s.id === id)!;
    src.block = block.block;
    src.quote = block.raw;
    return {
      claims: [{ id: "a", text: "要約" }], terms: [], relations: [], unresolved: [],
      coverage: [{ block: block.block, status: "採用", ids: ["a"] }],
    };
  }, []);
  const path = join(dir, "book.json");
  writeFileSync(path, JSON.stringify(book));
  const warned = validate(path, dir);
  assert.equal(warned.status, 0);
  assert.match(warned.stderr, /要確認.*転記/);
  assert.match(warned.stderr, /要確認.*引用合計/);
  assert.doesNotMatch(warned.stdout + warned.stderr, /秘密の架空本文/);

  for (const src of book.sources) src.quote = "あ".repeat(20);
  writeFileSync(path, JSON.stringify(book));
  const clean = validate(path, dir);
  assert.equal(clean.status, 0);
  assert.doesNotMatch(clean.stderr, /転記|引用合計/);
});
