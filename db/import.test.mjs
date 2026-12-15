import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sha256 } from "../cli/source-review.ts";
import { importBook } from "../cli/import.ts";

test("承認済みの版だけを一度登録し、途中失敗やメモがある場合は現行版を保つ", async t => {
  const db = new PGlite();
  const dir = mkdtempSync(join(tmpdir(), "import-"));
  t.after(() => db.close());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await db.exec(readFileSync("db/schema.sql", "utf8"));
  await db.exec("INSERT INTO owners VALUES ('me','issuer','subject')");
  const doc = JSON.parse(readFileSync("examples/sample-book.json", "utf8"));
  const save = (file, data) => {
    writeFileSync(join(dir, file), data);
    return sha256(Buffer.from(data));
  };
  const blocks = save("blocks.jsonl", doc.sources.map(({quote, ...source}) =>
    JSON.stringify({...source, raw: quote})).join("\n"));
  const coverage = save("coverage.jsonl", doc.sources.map(({block}) =>
    JSON.stringify({block, status: "採用", ids: ["a"]})).join("\n"));
  const checked = { completed: true, mainArgumentsChecked: true };
  function approve() {
    const book = save("book.json", JSON.stringify(doc));
    save("review.json", JSON.stringify({
      hashes: {book, blocks, coverage}, sourceChecked: true, findings: [],
      reviews: {codex: checked, claude: checked, antigravity: checked},
    }));
  }
  const run = (mode = "--commit") =>
    importBook(db, "me", join(dir, "book.json"), dir, join(dir, "review.json"), mode);
  const state = async () => (await db.query(`
    SELECT current_version, metadata->>'title' AS title,
      (SELECT count(*)::int FROM editions) AS versions FROM books`)).rows;
  approve();
  assert.equal((await run("--dry-run")).previous_version, null);
  assert.deepEqual(await state(), []);
  await run();
  assert.equal((await run()).already_registered, true);
  const first = [{current_version: 1, title: doc.book.title, versions: 1}];
  assert.deepEqual(await state(), first);
  const initialTitle = doc.book.title;
  doc.book.title = "改訂版";
  save("book.json", JSON.stringify(doc));
  await assert.rejects(run(), /ハッシュ/);
  approve();
  await assert.rejects(run(), /版|digest|conflict/);
  doc.book.version = 2;
  approve();
  await db.exec("ALTER TABLE books ADD CONSTRAINT simulate_failure CHECK (current_version <> 2)");
  await assert.rejects(run(), /simulate_failure/);
  assert.deepEqual(await state(), first);
  assert.deepEqual((await db.query("SELECT * FROM edition_chunks WHERE version=2")).rows, []);
  await db.exec("ALTER TABLE books DROP CONSTRAINT simulate_failure");
  await run();
  await db.exec("INSERT INTO notes VALUES ('me','memo','choice',2,'book',NULL)");
  doc.book.title = initialTitle;
  doc.book.version = 1;
  approve();
  assert.equal((await run()).already_registered, true);
  doc.book.version = 3;
  approve();
  await assert.rejects(run("--dry-run"), /メモ/);
  await assert.rejects(run(), /メモ/);
  assert.deepEqual((await db.query("SELECT version FROM notes")).rows, [{version: 2}]);
  assert.deepEqual(await state(), [{current_version: 2, title: "改訂版", versions: 2}]);
});
