import {PGlite} from "@electric-sql/pglite";
import assert from "node:assert/strict";
import {mkdtempSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {importBook} from "../cli/import.ts";
import {ageSession, setCurrent} from "./issue49.mjs";
import {bookId, fixture} from "./issue52-import.mjs";
import {ownerId} from "./issue52-web-login.mjs";

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(readFileSync("db/schema.sql", "utf8"));
  await db.exec(readFileSync("db/roles.sql", "utf8"));
  await db.query("INSERT INTO owners VALUES ($1,'https://accounts.google.com','1234567890'), ('other','x','y')", [ownerId]);
  return db;
}

async function register(db, version, t) {
  const dir = mkdtempSync(join(tmpdir(), "issue49-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  fixture(dir, version);
  await db.exec("SET ROLE dokusho_import");
  try { return await importBook(db, ownerId, join(dir, "book.json"), dir, join(dir, "review.json"), "--commit", 1_000_000_000); }
  finally { await db.exec("RESET ROLE"); }
}

test("第2版は i を二分し、第1版の i のメモを保留にして登録できる", async t => {
  const db = await setup(t);
  await register(db, 1, t);
  await db.query("SELECT append_memo($1,'issue49',$2,1,'node','i',NULL,'分割前',gen_random_uuid())", [ownerId, bookId]);
  const result = await register(db, 2, t);
  assert.equal(result.migration.pending, 1);
  const {rows} = await db.query("SELECT version, digest FROM editions WHERE book_id=$1 ORDER BY version", [bookId]);
  assert.deepEqual(rows.map(row => row.version), [1, 2]);
  assert.equal((await register(db, 2, t)).already_registered, true);
  const dir = mkdtempSync(join(tmpdir(), "issue49-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const {doc} = fixture(dir, 2);
  assert.equal(doc.book.version, 2);
  assert.deepEqual(doc.nodes.filter(n => ["i", "second"].includes(n.id)).map(n => n.text), ["前半", "後半"]);
});

test("現行版は登録済みの版にだけ切り替えられる", async t => {
  const db = await setup(t);
  await register(db, 1, t);
  await register(db, 2, t);
  assert.equal(await setCurrent(db, 1), 1);
  assert.equal((await db.query("SELECT current_version FROM books WHERE book_id=$1", [bookId])).rows[0].current_version, 1);
  await assert.rejects(setCurrent(db, 3));
  await assert.rejects(setCurrent(db, 0));
});

test("30日無操作の模擬は試験用所有者の保持セッション1件だけを古くする", async t => {
  const db = await setup(t);
  const insert = async (owner, remember, token) => (await db.query(
    "INSERT INTO sessions(owner_id, token_hash, remember) VALUES ($1,$2,$3) RETURNING id", [owner, token, remember])).rows[0].id;
  const target = await insert(ownerId, true, "a");
  const sibling = await insert(ownerId, true, "b");
  const once = await insert(ownerId, false, "c");
  const foreign = await insert("other", true, "d");
  await ageSession(db, target);
  const active = (await db.query("SELECT id FROM active_sessions")).rows.map(row => row.id).sort();
  assert.deepEqual(active, [sibling, once, foreign].sort());
  await assert.rejects(ageSession(db, foreign));
  await assert.rejects(ageSession(db, once));
  await assert.rejects(ageSession(db, "not-a-uuid"));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM sessions")).rows[0].n, 4);
});
