// #52: register a fictional book for the Google test owner through the real CLI,
// using a 1-hour login that inherits only dokusho_import. Run via db/issue52-import.sh.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Client} from "pg";
import {sha256} from "../cli/source-review.ts";
import {assertQuietLogs, createLogin} from "./verification-login.mjs";
import {adminConnection, ownerId} from "./issue52-web-login.mjs";

export const importLogin = "dokusho_import_issue52";
export const bookId = "issue52-choice";
const limit = 1_000_000_000;

// Edition 2 (#49, T6) splits node i in two, so memos on edition 1's i are held for review.
export function fixture(dir, version = 1) {
  const doc = JSON.parse(readFileSync("examples/sample-book.json", "utf8"));
  assert.equal(doc.book.fictional, true);
  doc.book.id = bookId;
  if (version === 2) {
    doc.book.version = 2;
    const i = doc.nodes.find(n => n.id === "i");
    doc.nodes.push({...i, id: "second", text: "後半"});
    i.text = "前半";
    doc.nodes.find(n => n.id === "b").children.push("second");
  } else assert.equal(version, 1);
  const save = (file, data) => {
    writeFileSync(join(dir, file), data, {mode: 0o600});
    return sha256(Buffer.from(data));
  };
  const blocks = save("blocks.jsonl", doc.sources.map(({quote, ...source}) => JSON.stringify({...source, raw: quote})).join("\n"));
  const coverage = save("coverage.jsonl", doc.sources.map(({block}) => JSON.stringify({block, status: "採用", ids: ["a"]})).join("\n"));
  const book = save("book.json", JSON.stringify(doc));
  const checked = {completed: true, mainArgumentsChecked: true};
  save("review.json", JSON.stringify({hashes: {book, blocks, coverage}, sourceChecked: true, findings: [],
    reviews: {codex: checked, claude: checked, antigravity: checked}}));
  return {doc, digest: book};
}

async function main() {
  const version = Number(process.argv[2] ?? 1);
  const admin = adminConnection(process.env.DOKUSHO_ADMIN_DATABASE_URL);
  const db = new Client({connectionString: admin.toString(), connectionTimeoutMillis: 10000});
  const dir = mkdtempSync(join(tmpdir(), "dokusho-issue52-"));
  let created = false;
  await db.connect();
  try {
    const {rows:[state]} = await db.query(`SELECT
      (SELECT count(*)::int FROM owners WHERE owner_id=$1 AND issuer='https://accounts.google.com') AS owner,
      (SELECT count(*)::int FROM pg_roles WHERE rolname=$2) AS login,
      (SELECT owner_id FROM books WHERE book_id=$3) AS book_owner`, [ownerId, importLogin, bookId]);
    assert.equal(state.owner, 1, "issue52-owner is not registered");
    assert.equal(state.login, 0, `${importLogin} already exists`);
    assert.ok(state.book_owner === null || state.book_owner === ownerId);
    await assertQuietLogs(db);
    await db.query("BEGIN");
    let password;
    try {
      password = await createLogin(db, "dokusho_import", importLogin, "1 hour");
      await db.query("COMMIT");
    } catch (error) { await db.query("ROLLBACK"); throw error; }
    created = true;
    const url = new URL(admin);
    url.username = importLogin;
    url.password = password;

    const {digest} = fixture(dir, version);
    const env = {...process.env, DOKUSHO_DATABASE_URL: url.toString(), DOKUSHO_OWNER_ID: ownerId, DOKUSHO_DB_LIMIT_BYTES: String(limit)};
    delete env.DOKUSHO_ADMIN_DATABASE_URL;
    delete env.DOKUSHO_GOOGLE_SUBJECT;
    const cli = mode => {
      const result = spawnSync("npm", ["run", "--silent", "import", "--", join(dir, "book.json"), dir, "--review", join(dir, "review.json"), mode],
        {encoding: "utf8", env});
      if (result.error || result.status !== 0) throw Error(`CLI ${mode} failed (${result.status})`);
      return result.stdout;
    };
    const editions = async () => (await db.query("SELECT count(*)::int AS n FROM editions WHERE book_id=$1", [bookId])).rows[0].n;
    const before = await editions();
    cli("--dry-run");
    assert.equal(await editions(), before);
    console.log("PASS: 事前確認では版が増えない");
    const out = cli("--commit");
    console.log(`PASS: ${/登録済み/.test(out) ? "登録済み（同じ版）" : "登録完了"}`);
    assert.match(cli("--commit"), /登録済み/);
    assert.equal(await editions(), version);
    console.log("PASS: 同じ版の再送で版が増えない");
    const {rows:[edition]} = await db.query("SELECT b.owner_id, b.current_version, e.digest FROM books b JOIN editions e ON e.book_id=b.book_id AND e.version=$2 WHERE b.book_id=$1", [bookId, version]);
    assert.deepEqual(edition, {owner_id: ownerId, current_version: version, digest});
    console.log(`PASS: ${bookId} 第${version}版を ${ownerId} に登録し、現行版にした。digest=${digest}`);
  } finally {
    if (created) {
      try { await db.query(`DROP ROLE ${importLogin}`); console.log(`${importLogin} を削除しました`); }
      catch { console.error(`要確認: ${importLogin} を削除できませんでした。期限は作成の1時間後です`); process.exitCode = 1; }
    }
    await db.end().catch(() => {});
    rmSync(dir, {recursive: true, force: true});
  }
}

if (import.meta.main) {
  main().catch(error => {
    console.error(`失敗しました: ${error.code ?? error.name} ${error.code ? "" : String(error.message).split("\n")[0].slice(0, 120)}`);
    process.exit(1);
  });
}
