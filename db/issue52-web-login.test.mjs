import {PGlite} from "@electric-sql/pglite";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import {createLogin} from "./verification-login.mjs";
import {adminConnection, issuer, ownerId, registerOwner, webConnection, webLogin} from "./issue52-web-login.mjs";

const admin = "postgresql://dokusho_test_owner:pw@ep-x-1.ap-southeast-1.aws.neon.tech/dokusho_test?sslmode=require&channel_binding=require";

test("管理URLは直接接続の試験DBだけを受け付け、Web用URLはプーリング経由でverify-fullだけを付ける", () => {
  const url = adminConnection(admin);
  assert.equal(url.search, "?sslmode=verify-full");
  assert.throws(() => adminConnection(admin.replace("ep-x-1", "ep-x-1-pooler")));
  assert.throws(() => adminConnection(admin.replace("/dokusho_test", "/neondb")));
  const web = new URL(webConnection(url, "secret/+="));
  assert.equal(web.hostname, "ep-x-1-pooler.ap-southeast-1.aws.neon.tech");
  assert.equal(web.username, webLogin);
  assert.equal(decodeURIComponent(web.password), "secret/+=");
  assert.equal(web.search, "?sslmode=verify-full");
});

test("所有者を一度だけ登録し、別の値との衝突は拒否する", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(readFileSync("db/schema.sql", "utf8"));
  await assert.rejects(registerOwner(db, "not-a-sub"));
  assert.equal(await registerOwner(db, "1234567890"), "registered");
  assert.equal(await registerOwner(db, "1234567890"), "unchanged");
  await assert.rejects(registerOwner(db, "999999999"));
  assert.deepEqual((await db.query("SELECT owner_id, issuer, subject FROM owners")).rows,
    [{owner_id: ownerId, issuer, subject: "1234567890"}]);
});

test("Web用ログインはdokusho_webだけを継承し、期限が付く", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(readFileSync("db/schema.sql", "utf8"));
  await db.exec(readFileSync("db/roles.sql", "utf8"));
  await db.query("BEGIN");
  const secret = await createLogin(db, "dokusho_web", webLogin, "30 days");
  await db.query("COMMIT");
  assert.ok(secret.length >= 64);
  const {rows:[role]} = await db.query(`SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb,
    rolvaliduntil BETWEEN now() + interval '29 days' AND now() + interval '31 days' AS expires,
    pg_has_role(rolname,'dokusho_web','USAGE') AS web, pg_has_role(rolname,'dokusho_import','MEMBER') AS import
    FROM pg_roles WHERE rolname=$1`, [webLogin]);
  assert.deepEqual(role, {rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false, expires: true, web: true, import: false});
  await assert.rejects(createLogin(db, "dokusho_web", "bad name", "30 days"));
});
