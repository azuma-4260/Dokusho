import {PGlite} from "@electric-sql/pglite";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import {accessRoles, loginRoles,createVerificationLogins,dropVerificationLogins} from "./verification-login.mjs";

test("独立した短命ログインに片方の制限ロールだけを付与し、試験後に削除する", async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(readFileSync("db/schema.sql","utf8"));
  await db.exec(readFileSync("db/roles.sql","utf8"));
  const secrets = await createVerificationLogins(db);
  assert.equal(secrets.length,2);
  assert.ok(secrets[0] !== secrets[1]);
  for (let i=0; i<2; i++) {
    const {rows:[role]}=await db.query(`SELECT rolcanlogin,rolcreaterole,rolcreatedb,rolsuper,rolvaliduntil > now() AS unexpired,
      pg_has_role(rolname,$2,'USAGE') AS can_use,pg_has_role(rolname,$3,'MEMBER') AS other_role
      FROM pg_roles WHERE rolname=$1`,[loginRoles[i],accessRoles[i],accessRoles[1-i]]);
    assert.deepEqual(role,{rolcanlogin:true,rolcreaterole:false,rolcreatedb:false,rolsuper:false,unexpired:true,can_use:true,other_role:false});
  }
  await assert.rejects(createVerificationLogins(db));
  await dropVerificationLogins(db);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname=ANY($1)",[loginRoles])).rows[0].count,0);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname=ANY($1)",[accessRoles])).rows[0].count,2);
});
