// #52: isolated test DB (#51) setup for the Vercel test deployment.
// Registers the Google owner (optional) and creates the Web server login.
// The Web connection URL is copied to the clipboard and never printed.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {Client} from "pg";
import {assertQuietLogs, createLogin} from "./verification-login.mjs";

export const webLogin = "dokusho_web_issue52";
export const ownerId = "issue52-owner";
export const issuer = "https://accounts.google.com";
const lifetime = "30 days";

export function adminConnection(value) {
  if (!value) throw Error("DOKUSHO_ADMIN_DATABASE_URL is required");
  const url = new URL(value);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol));
  assert.ok(url.hostname.endsWith(".neon.tech") && !url.hostname.includes("-pooler."), "Use the direct (non-pooled) admin URL");
  assert.equal(url.pathname, "/dokusho_test");
  assert.equal(decodeURIComponent(url.username), "dokusho_test_owner");
  assert.ok(url.password);
  for (const key of [...url.searchParams.keys()]) url.searchParams.delete(key);
  url.searchParams.set("sslmode", "verify-full");
  return url;
}

// Pooled host for the serverless function; only sslmode is kept (deployment.ts requires verify-full).
export function webConnection(admin, password) {
  const url = new URL(admin);
  const [endpoint, ...rest] = url.hostname.split(".");
  url.hostname = [endpoint + "-pooler", ...rest].join(".");
  url.username = webLogin;
  url.password = password;
  url.search = "";
  url.searchParams.set("sslmode", "verify-full");
  return url.toString();
}

export async function registerOwner(db, subject) {
  assert.match(subject, /^[0-9]{6,255}$/, "Google subject must be the numeric sub claim");
  const {rows} = await db.query("SELECT owner_id, issuer, subject FROM owners WHERE owner_id=$1 OR (issuer=$2 AND subject=$3)",
    [ownerId, issuer, subject]);
  if (rows.length) {
    assert.deepEqual(rows, [{owner_id: ownerId, issuer, subject}], "An owner with different values already exists");
    return "unchanged";
  }
  await db.query("INSERT INTO owners (owner_id, issuer, subject) VALUES ($1,$2,$3)", [ownerId, issuer, subject]);
  return "registered";
}

async function verifyWeb(url) {
  const db = new Client({connectionString: url, connectionTimeoutMillis: 10000});
  await db.connect();
  try {
    const {rows:[me]} = await db.query(`SELECT current_user AS name,
      pg_has_role(current_user,'dokusho_web','USAGE') AS web, pg_has_role(current_user,'dokusho_import','MEMBER') AS import,
      (SELECT rolsuper OR rolcreaterole OR rolcreatedb FROM pg_roles WHERE rolname=current_user) AS elevated`);
    assert.deepEqual(me, {name: webLogin, web: true, import: false, elevated: false});
    await db.query("SELECT count(*) FROM books");
    await assert.rejects(db.query("INSERT INTO owners (owner_id, issuer, subject) VALUES ('x','x','x')"));
    await assert.rejects(db.query("CREATE TABLE issue52_probe ()"));
  } finally { await db.end(); }
}

async function main() {
  const admin = adminConnection(process.env.DOKUSHO_ADMIN_DATABASE_URL);
  const subject = process.env.DOKUSHO_GOOGLE_SUBJECT?.trim();
  const db = new Client({connectionString: admin.toString(), connectionTimeoutMillis: 10000});
  await db.connect();
  let created = false;
  try {
    if (subject) console.log(`所有者 ${ownerId}: ${await registerOwner(db, subject)}`);
    else console.log("所有者の登録は省略しました");
    const {rows:existing} = await db.query("SELECT rolvaliduntil FROM pg_roles WHERE rolname=$1", [webLogin]);
    if (existing.length) {
      console.log(`${webLogin} は作成済みです（期限 ${existing[0].rolvaliduntil?.toISOString()}）。作り直す場合は管理接続で DROP ROLE ${webLogin}; を実行してください`);
      return;
    }
    await assertQuietLogs(db);
    await db.query("BEGIN");
    let password;
    try {
      password = await createLogin(db, "dokusho_web", webLogin, lifetime);
      await db.query("COMMIT");
    } catch (error) { await db.query("ROLLBACK"); throw error; }
    created = true;
    const url = webConnection(admin, password);
    await verifyWeb(url);
    const copy = spawnSync("pbcopy", [], {input: url});
    if (copy.error || copy.status !== 0) throw Error("pbcopy failed");
    console.log(`${webLogin} を作成し、接続を確認しました（期限 ${lifetime}）。`);
    console.log("Web用接続URLをクリップボードにコピーしました。Vercelの DOKUSHO_WEB_DATABASE_URL（Production、Sensitive）に貼り付けてください。");
  } catch (error) {
    if (created) await db.query(`DROP ROLE IF EXISTS ${webLogin}`).catch(() => {});
    throw error;
  } finally { await db.end(); }
}

if (import.meta.main) {
  main().catch(error => {
    // Do not print connection details: error messages from pg may echo parts of them.
    console.error(`失敗しました: ${error.code ?? error.name}${error.code ? "" : " " + String(error.message).split("\n")[0].slice(0, 120)}`);
    process.exit(1);
  });
}
