// #49: admin operations on the isolated test DB (#51) for the acceptance test. Run via db/issue49.sh.
import assert from "node:assert/strict";
import {Client} from "pg";
import {bookId} from "./issue52-import.mjs";
import {adminConnection, ownerId} from "./issue52-web-login.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Moves last_used of one remembered test-owner session back 31 days (720 hours is the idle limit).
export async function ageSession(db, id) {
  assert.match(id, uuid, "Pass the session id shown by /api/session");
  const {rowCount} = await db.query(`UPDATE sessions SET last_used=now()-interval '31 days', rotated_at=now()-interval '31 days'
    WHERE id=$1 AND owner_id=$2 AND remember AND created_at > now()-interval '150 days'`, [id, ownerId]);
  assert.equal(rowCount, 1, "No remembered session of the test owner has this id");
}

export async function setCurrent(db, version) {
  assert.ok(Number.isInteger(version) && version > 0);
  const {rowCount} = await db.query("UPDATE books SET current_version=$2 WHERE book_id=$1 AND owner_id=$3", [bookId, version, ownerId]);
  assert.equal(rowCount, 1);
  return version;
}

async function main() {
  const [command, value] = process.argv.slice(2);
  const db = new Client({connectionString: adminConnection(process.env.DOKUSHO_ADMIN_DATABASE_URL).toString(), connectionTimeoutMillis: 10000});
  await db.connect();
  try {
    if (command === "age") {
      await ageSession(db, value ?? "");
      console.log("PASS: セッション1件の最終利用日時を31日前にしました");
    } else if (command === "current") {
      console.log(`PASS: ${bookId} の現行版を第${await setCurrent(db, Number(value))}版にしました`);
    } else throw Error("Usage: age <session id> | current <version>");
  } finally { await db.end(); }
}

if (import.meta.main) {
  main().catch(error => {
    console.error(`失敗しました: ${error.code ?? error.name}${error.code ? "" : " " + String(error.message).split("\n")[0].slice(0, 120)}`);
    process.exit(1);
  });
}
