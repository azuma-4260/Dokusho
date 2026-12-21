import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {Client} from "pg";
import {sha256} from "../cli/source-review.ts";
import {importBook} from "../cli/import.ts";
import {accessRoles as roles, loginRoles, createVerificationLogins, dropVerificationLogins} from "./verification-login.mjs";

const owner = "issue51-test";
const restoreName = "dokusho_restore_issue51";
const limit = 1_000_000_000;
const hash = bytes => sha256(Buffer.from(bytes));

function connection(value) {
  if (!value) throw Error("DOKUSHO_ADMIN_DATABASE_URL is required");
  const url = new URL(value);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol));
  assert.ok(url.hostname.endsWith(".neon.tech") && !url.hostname.includes("-pooler."));
  assert.equal(url.pathname, "/dokusho_test");
  assert.equal(decodeURIComponent(url.username), "dokusho_test_owner");
  assert.ok(url.password);
  url.searchParams.set("sslmode", "verify-full");
  return url;
}

function roleConnection(admin, user, password) {
  const url = new URL(admin);
  url.username = user;
  url.password = password;
  return url.toString();
}

function runTool(command, args, env = process.env) {
  const result = spawnSync(command, args, {encoding: "utf8", env});
  if (result.error || result.status !== 0) throw Error(`${command} failed (${result.status ?? "not available"})`);
  return result.stdout;
}

function pgEnv(url, database) {
  const env = {...process.env};
  delete env.DOKUSHO_ADMIN_DATABASE_URL;
  return {...env, PGHOST: url.hostname, PGPORT: url.port || "5432", PGDATABASE: database,
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGSSLMODE: "verify-full", PGSSLROOTCERT: "system", PGCHANNELBINDING: "require"};
}

function fixture(dir) {
  const doc = JSON.parse(readFileSync("examples/sample-book.json", "utf8"));
  const save = (file, data) => {
    writeFileSync(join(dir, file), data, {mode: 0o600});
    return hash(data);
  };
  const blocks = save("blocks.jsonl", doc.sources.map(({quote, ...source}) => JSON.stringify({...source, raw: quote})).join("\n"));
  const coverage = save("coverage.jsonl", doc.sources.map(({block}) => JSON.stringify({block,status:"採用",ids:["a"]})).join("\n"));
  const checked = {completed: true, mainArgumentsChecked: true};
  function approve() {
    const book = save("book.json", JSON.stringify(doc));
    save("review.json", JSON.stringify({hashes:{book,blocks,coverage}, sourceChecked:true, findings:[],
      reviews:{codex:checked,claude:checked,antigravity:checked}}));
    return book;
  }
  return {doc, approve, save};
}

async function snapshot(db) {
  const {rows:[book]} = await db.query("SELECT book_id,current_version,metadata FROM books WHERE owner_id=$1", [owner]);
  assert.ok(book);
  const {rows:editions} = await db.query("SELECT version,digest,review_digest,compressed_bytes FROM editions WHERE book_id=$1 ORDER BY version",[book.book_id]);
  const {rows:chunks} = await db.query("SELECT version,part,payload FROM edition_chunks WHERE book_id=$1 ORDER BY version,part",[book.book_id]);
  const digests = editions.map(edition => {
    const compressed = Buffer.concat(chunks.filter(chunk => chunk.version === edition.version).map(chunk => chunk.payload));
    assert.equal(compressed.length, Number(edition.compressed_bytes));
    const digest = hash(gunzipSync(compressed));
    assert.equal(digest, edition.digest);
    return digest;
  });
  const {rows:memos} = await db.query(`SELECT n.note_id,n.version,n.target_kind,n.target_id,r.revision,r.body_md,r.base_revision,r.update_id
    FROM notes n JOIN note_revisions r USING(owner_id,note_id) WHERE n.owner_id=$1 ORDER BY n.note_id,r.revision`,[owner]);
  return {book,editions,digests,memos};
}

async function verify() {
  const adminUrl = connection(process.env.DOKUSHO_ADMIN_DATABASE_URL);
  for (const tool of ["pg_dump", "pg_restore"]) assert.match(runTool(tool, ["--version"]), /\b18\./);
  const admin = new Client({connectionString: adminUrl.toString()});
  const dir = mkdtempSync(join(tmpdir(), "dokusho-issue51-"));
  let stage = "管理接続", activated = false, success = false, dumpCreated = false;
  try {
    await admin.connect();
    const {rows:[environment]} = await admin.query(`SELECT current_database() AS db,current_user AS role,
      current_setting('server_version_num')::int / 10000 AS version,
      (SELECT count(*)::int FROM owners) AS owners,
      (SELECT count(*)::int FROM owners WHERE owner_id=$1 AND issuer='https://example.invalid' AND subject='fictional-issue51') AS marker,
      (SELECT count(*)::int FROM books WHERE owner_id<>$1 OR book_id<>'choice') AS unexpected`,[owner]);
    assert.deepEqual(environment, {db:"dokusho_test", role:"dokusho_test_owner",version:18,owners:1,marker:1,unexpected:0});
    const {rows:attributes} = await admin.query("SELECT rolname,rolcanlogin,rolcreaterole,rolcreatedb,rolsuper FROM pg_roles WHERE rolname=ANY($1) ORDER BY rolname",[roles]);
    assert.equal(attributes.length, 2);
    assert.ok(attributes.every(row => !row.rolcanlogin && !row.rolcreaterole && !row.rolcreatedb && !row.rolsuper));
    console.log("PASS: 隔離されたNeon PostgreSQL 18・架空所有者・制限ロールを確認");

    stage = "試験用ログインの準備";
    let urls;
    try {
      const credentials = await createVerificationLogins(admin);
      activated = true;
      urls = loginRoles.map((role,index) => roleConnection(adminUrl,role,credentials[index]));
      for (let i=0; i<loginRoles.length; i++) {
        const db = new Client({connectionString:urls[i]});
        try {
          await db.connect();
          const {rows:[row]} = await db.query("SELECT current_user AS role, session_user AS authenticated");
          assert.deepEqual(row,{role:loginRoles[i],authenticated:loginRoles[i]});
          await assert.rejects(db.query("CREATE TABLE unauthorized(id int)"),{code:"42501"});
          await assert.rejects(db.query("CREATE ROLE unauthorized"),{code:"42501"});
          await assert.rejects(db.query(`SET ROLE ${roles[1-i]}`),{code:"42501"});
        } finally { await db.end().catch(()=>{}); }
      }
      console.log("PASS: CLI/Webの個別ログインと権限拒否を確認");
    } catch (error) {
      if (activated) { await dropVerificationLogins(admin); activated = false; }
      urls = undefined;
      console.warn(`PARTIAL: 個別ログインを準備できません (${error?.code ?? "check failed"})。制限ロールで関数を実行し、バックアップ検証を続けます。CLIコマンド試験は未完了です。`);
      process.exitCode = 1;
    }

    async function asRole(role, action) {
      await admin.query(`SET ROLE ${role}`);
      try {
        assert.equal((await admin.query("SELECT current_user AS role")).rows[0].role,role);
        return await action(admin);
      } finally { await admin.query("RESET ROLE"); }
    }
    stage = "登録処理";
    const {doc, approve, save} = fixture(dir);
    assert.equal(doc.book.id, "choice");
    const digest = approve();
    async function cli(mode, expected, dbLimit = limit) {
      if (!urls) {
        const run = () => asRole(roles[0],db => importBook(db,owner,join(dir,"book.json"),dir,join(dir,"review.json"),mode,dbLimit));
        if (expected) { await assert.rejects(run(),expected); return ""; }
        const result = await run();
        return `${result.already_registered ? "登録済み" : ""} ${result.capacity.status}`;
      }
      const env = {...process.env, DOKUSHO_DATABASE_URL:urls[0], DOKUSHO_OWNER_ID:owner, DOKUSHO_DB_LIMIT_BYTES:String(dbLimit)};
      delete env.DOKUSHO_ADMIN_DATABASE_URL;
      const result = spawnSync("npm",["run","import","--",join(dir,"book.json"),dir,"--review",join(dir,"review.json"),mode],
        {encoding:"utf8",env});
      if (result.error) throw Error("登録CLIを起動できません");
      assert.equal(result.status, expected ? 1 : 0);
      if (expected) assert.match(result.stderr,expected);
      return result.stdout;
    }
    const count = async () => (await admin.query("SELECT count(*)::int AS count FROM editions")).rows[0].count;
    const beforeCount = await count();
    assert.ok(beforeCount <= 1);
    await cli("--dry-run");
    assert.equal(await count(),beforeCount);
    await cli("--commit");
    const first = await snapshot(admin);
    assert.equal(first.book.current_version,1);
    assert.deepEqual(first.book.metadata,doc.book);
    assert.deepEqual(first.digests,[digest]);
    assert.match(await cli("--commit"),/登録済み/);
    assert.deepEqual(await snapshot(admin),first);
    doc.book.version = 2;
    approve();
    assert.match(await cli("--dry-run",null,1),/hold/);
    await cli("--commit",/登録保留/,1);
    assert.deepEqual(await snapshot(admin),first);
    doc.book.title = "検査失敗の試験";
    save("book.json",JSON.stringify(doc));
    await cli("--commit",/ハッシュ/);
    assert.deepEqual(await snapshot(admin),first);
    console.log(`PASS: ${urls ? "CLIコマンド" : "importBook（SET ROLE）"}の事前確認・登録・版/ハッシュ照合・再送・容量超過・承認検査失敗後の版保持`);

    stage = "権限とメモ";
    const writeMemo = async db => {
      await assert.rejects(db.query("UPDATE books SET current_version=2"),{code:"42501"});
      const {rows:[memo]} = await db.query("SELECT append_memo($1,'issue51-memo','choice',1,'book',NULL,NULL,'架空のメモ','b68e739d-4c59-4434-a167-8ad81dfd9804') AS saved",[owner]);
      assert.equal(memo.saved,true);
    };
    if (urls) {
      const cliDb = new Client({connectionString:urls[0]});
      const webDb = new Client({connectionString:urls[1]});
      try {
        await cliDb.connect(); await webDb.connect();
        await assert.rejects(cliDb.query("SELECT * FROM sessions"),{code:"42501"});
        await writeMemo(webDb);
      } finally { await Promise.allSettled([cliDb.end(),webDb.end()]); }
      await dropVerificationLogins(admin);
      activated = false;
      console.log("PASS: 個別の実ログインで権限拒否、メモ保存、短命ログインの削除");
    } else {
      await asRole(roles[0],db=>assert.rejects(db.query("SELECT * FROM sessions"),{code:"42501"}));
      await asRole(roles[1],writeMemo);
      console.log("PASS: SET ROLEで権限拒否、メモ保存（個別ログインは未確認）");
    }
    const saved = await snapshot(admin);
    assert.equal(saved.memos.length,1);

    stage = "隔離DBへのダンプ・復元";
    const dump = join(dir,"books.dump");
    const {rows} = await admin.query("SELECT datname FROM pg_database WHERE datname=$1",[restoreName]);
    if (!rows.length) await admin.query(`CREATE DATABASE ${restoreName}`);
    const restoreUrl = new URL(adminUrl);
    restoreUrl.pathname = `/${restoreName}`;
    const restored = new Client({connectionString:restoreUrl.toString()});
    try {
      await restored.connect();
      const empty = (await restored.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema='public'")).rows[0].count === 0;
      if (empty) {
        runTool("pg_dump",["-Fc","-f",dump],pgEnv(adminUrl,"dokusho_test"));
        dumpCreated = true;
        runTool("pg_restore",["--exit-on-error","--single-transaction","--no-owner","--no-privileges","-d",restoreName,dump],pgEnv(adminUrl,restoreName));
      }
      assert.deepEqual(await snapshot(restored),saved);
      assert.deepEqual(await snapshot(admin),saved);
      console.log(`PASS: ${empty ? "pg_dump/pg_restore" : "既存の復元先（再検証、上書きなし）"}・現行版/本文ハッシュ/メモ照合・元DB保持`);
    } finally { await restored.end(); }
    success = true;
  } catch (error) {
    console.error(`FAIL: ${stage} (${error?.code ?? "check failed"})`);
    if (dumpCreated) console.error(`架空データのダンプを保持: ${dir}`);
    process.exitCode = 1;
  } finally {
    if (activated) {
      try { await dropVerificationLogins(admin); }
      catch { console.error("要確認: 試験ログインの無効化に失敗。有効期限は作成の1時間後です。"); process.exitCode = 1; }
    }
    await admin.end().catch(()=>{});
    if (success || !dumpCreated) rmSync(dir,{recursive:true,force:true});
  }
}

verify().catch(() => {console.error("FAIL: 試験用の直接接続文字列またはPostgreSQL 18クライアントを確認してください。"); process.exitCode=1;});
