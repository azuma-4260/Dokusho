import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { sha256 } from "../cli/source-review.ts";
import { auth } from "../server/auth.ts";

export async function devices(t, path) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(readFileSync("db/schema.sql", "utf8"));
  await db.exec(`BEGIN;
    SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO owners VALUES ('me','issuer','one'),('other','issuer','two');
    INSERT INTO books VALUES ('choice','me',1);
    INSERT INTO editions VALUES ('choice',1,'gzip','digest',1,'review');
    COMMIT;`);
  const origin = "https://example.org";
  const handle = auth(db, origin);
  async function device(key, owner) {
    await db.query("INSERT INTO sessions(owner_id,token_hash,remember) VALUES ($1,$2,false)",
      [owner, sha256(Buffer.from(key))]);
    const cookie = "__Host-session=" + key;
    const get = (url = path) => handle(new Request(origin + url, {headers: {cookie}}));
    const {csrf} = await (await get("/api/session")).json();
    const post = (data, url = path, token = csrf) => handle(new Request(origin + url, {
      method: "POST", headers: {cookie, origin, "x-csrf-token": token}, body: JSON.stringify(data),
    }));
    return {get, post};
  }
  const a = await device("a", "me");
  const b = await device("b", "me");
  const other = await device("c", "other");
  return {a, b, other, db};
}
