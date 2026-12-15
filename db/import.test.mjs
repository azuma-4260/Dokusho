import { randomBytes } from "node:crypto";
import { loadEdition } from "../web/edition.ts";
import { auth } from "../server/auth.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sha256 } from "../cli/source-review.ts";
import { importBook } from "../cli/import.ts";

test("承認済みの版だけを一度登録し、移行失敗時と旧版復帰時にもメモを保つ", async t => {
  const db = new PGlite();
  const dir = mkdtempSync(join(tmpdir(), "import-"));
  t.after(() => db.close());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await db.exec(readFileSync("db/schema.sql", "utf8"));
  await db.exec("INSERT INTO owners VALUES ('me','issuer','subject')");
  await db.exec("INSERT INTO owners VALUES ('other','issuer','other')");
  for (const owner of ["me", "other"]) {
    await db.query("INSERT INTO sessions(owner_id, token_hash, remember) VALUES ($1,$2,false)",
      [owner, sha256(Buffer.from(owner))]);
  }
  const origin = "https://example.org";
  const handle = auth(db, origin);
  const get = (path, owner = "me") => handle(new Request(origin + path, {
    headers: owner ? {cookie: "__Host-session=" + owner} : {},
  }));
  assert.equal((await get("/api/shelf")).status, 200);
  assert.deepEqual(await (await get("/api/shelf")).json(), []);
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
  const original = structuredClone(doc);
  const initialTitle = doc.book.title;
  doc.book.title = "改訂版";
  save("book.json", JSON.stringify(doc));
  await assert.rejects(run(), /ハッシュ/);
  approve();
  await assert.rejects(run(), /版|digest|conflict/);
  const overview = doc.book.overview;
  doc.book.overview = randomBytes(280000).toString("base64");
  doc.book.version = 2;
  approve();
  await db.exec("ALTER TABLE books ADD CONSTRAINT simulate_failure CHECK (current_version <> 2)");
  await assert.rejects(run(), /simulate_failure/);
  assert.deepEqual(await state(), first);
  assert.deepEqual((await db.query("SELECT * FROM edition_chunks WHERE version=2")).rows, []);
  await db.exec("ALTER TABLE books DROP CONSTRAINT simulate_failure");
  await run();
  assert.deepEqual(await (await get("/api/shelf")).json(), [doc.book]);
  assert.deepEqual(await (await get("/api/shelf", "other")).json(), []);
  const versions = "/api/books/choice/versions";
  const manifest = versions + "/1/manifest";
  const chunk = versions + "/1/chunks/0";
  assert.deepEqual(await (await get(versions)).json(), [2, 1]);
  for (const path of [versions, manifest, chunk]) {
    assert.equal((await get(path, "")).status, 401);
    assert.equal((await get(path, "other")).status, 404);
    assert.equal((await get(path)).headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await get(versions + "/3/manifest")).status, 404);
  assert.equal((await get(versions + "/1/chunks/1")).status, 404);
  const bytes = await (await get(chunk)).arrayBuffer();
  assert.deepEqual(await (await get(manifest)).json(), {
    parts: 1, compressedBytes: bytes.byteLength, digest: sha256(Buffer.from(JSON.stringify(original))),
  });
  assert.deepEqual(await loadEdition("choice", 1, get), original);
  assert.deepEqual(await loadEdition("choice", 2, get), doc);
  await assert.rejects(loadEdition("choice", 2, path =>
    path.endsWith("/chunks/1") ? new Response(null, {status: 404}) : get(path)), /一部/);
  async function write(version, node, body) {
    const path = `/api/memos/choice/${version}/node/${node}`;
    await db.query("SELECT append_memo('me',$1,'choice',$2,'node',$3,NULL,$4,gen_random_uuid())",
      [path, version, node, body]);
  }
  const bodies = async (version, node) =>
    (await (await get(`/api/memos/choice/${version}/node/${node}`)).json()).map(row => row.body);
  await write(1, "b", "初版のみ");
  await write(2, "a", "案1");
  await write(2, "a", "案2");
  await write(2, "i", "分割前");
  const page = {path: [], anchor: ["b"], expanded: [["b"], ["b","i"]], view: {x:0,y:0,scale:1}};
  const position = {path: ["b","i"], pages: [page], width: 600, single: false};
  await db.query("SELECT save_position('me','choice',2,'device','event',0,$1)", [JSON.stringify(position)]);
  doc.book.overview = overview;
  doc.book.title = initialTitle;
  doc.book.version = 1;
  approve();
  assert.equal((await run()).already_registered, true);
  doc.book.version = 3;
  const i = doc.nodes.find(n => n.id === "i");
  doc.nodes.push({...i, id: "second", text: "後半"});
  i.text = "前半";
  doc.nodes.find(n => n.id === "b").children.push("second");
  approve();
  const counts = {inherited: 1, oldOnly: 1, pending: 1};
  const preview = await run("--dry-run");
  assert.deepEqual(preview.migration, counts);
  assert.equal(Object.values(counts).reduce((a,b) => a+b), preview.note_count);
  await db.exec("ALTER TABLE books ADD CONSTRAINT reject_switch CHECK (current_version <> 3)");
  await assert.rejects(run(), /reject_switch/);
  assert.deepEqual(await state(), [{current_version: 2, title: "改訂版", versions: 2}]);
  assert.deepEqual((await db.query("SELECT * FROM note_migrations")).rows, []);
  assert.deepEqual(await bodies(2, "i"), ["分割前"]);
  await db.exec("ALTER TABLE books DROP CONSTRAINT reject_switch");
  assert.deepEqual((await run()).migration, counts);
  assert.equal((await run()).already_registered, true);
  assert.deepEqual(await bodies(3, "a"), ["案2","案1"]);
  assert.deepEqual(await bodies(3, "i"), []);
  assert.deepEqual(await bodies(3, "second"), []);
  assert.deepEqual(await (await get("/api/pending/choice/3")).json(),
    [{version: 2, kind: "node", target: "i"}]);
  const resumed = await (await get("/api/positions/choice/3")).json();
  assert.deepEqual(resumed.position.path, ["b"]);
  assert.deepEqual(resumed.position.pages[0].expanded, [["b"]]);
  await write(3, "second", "新版");
  await db.exec("UPDATE books SET current_version=2");
  assert.deepEqual(await bodies(3, "second"), ["新版"]);
  assert.deepEqual(await bodies(2, "i"), ["分割前"]);
  assert.deepEqual(await bodies(1, "b"), ["初版のみ"]);
  assert.equal((await loadEdition("choice", 2, get)).nodes.find(n => n.id === "i").text,
    original.nodes.find(n => n.id === "i").text);
});
