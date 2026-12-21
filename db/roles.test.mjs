import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {PGlite} from "@electric-sql/pglite";

test("CLI・Webのロールは必要な操作だけを許可し、互いに切り替えられない", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ["schema.sql", "roles.sql", "roles.sql", "roles-check.sql"]) {
    await db.exec(readFileSync(`db/${file}`, "utf8"));
  }
  assert.equal((await db.query("SELECT count(*)::int AS count FROM books")).rows[0].count, 0);
  await db.exec("SET SESSION AUTHORIZATION dokusho_import");
  await assert.rejects(db.exec("SET ROLE dokusho_web"), /permission denied/);
  await db.exec("SET SESSION AUTHORIZATION dokusho_web");
  await assert.rejects(db.exec("SET ROLE dokusho_import"), /permission denied/);
});
