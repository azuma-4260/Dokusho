import assert from "node:assert/strict";
import test from "node:test";
import { devices } from "./devices.mjs";

test("別端末で同じメモを編集しても両案を残し、再送で増やさない", async t => {
  const path = "/api/memos/choice/1/node/i";
  const {a, b, other} = await devices(t, path);
  const edit = (body, base = null) => ({body, base, update: crypto.randomUUID()});
  assert.equal((await a.get()).status, 200);
  assert.equal((await other.get()).status, 404);
  assert.equal((await other.post(edit("別人"))).status, 404);
  assert.equal((await a.post(edit("拒否"), path, "invalid")).status, 403);
  assert.equal((await a.post(edit("初稿"))).status, 200);
  const [first] = await (await b.get()).json();
  assert.equal(first.body, "初稿");
  const left = edit("**案A**", first.revision);
  const right = edit("[案B](book:second/1/a)", first.revision);
  for (const result of await Promise.all([a.post(left), b.post(right)])) assert.equal(result.status, 200);
  assert.equal((await b.post(right)).status, 200);
  const drafts = await (await a.get()).json();
  assert.deepEqual(drafts.map(d => d.body).sort(), [left.body, right.body]);
  const branch = drafts.find(d => d.body === left.body);
  assert.equal((await a.post(edit("改稿", branch.revision))).status, 200);
  assert.deepEqual((await (await b.get()).json()).map(d => d.body).sort(), [right.body, "改稿"]);
  for (const target of ["book", "term/i", "edge/i"]) {
    const url = path.replace("node/i", target);
    assert.deepEqual(await (await a.get(url)).json(), []);
    assert.equal((await b.post(edit(target), url)).status, 200);
    assert.equal((await (await a.get(url)).json())[0].body, target);
  }
});

test("本人だけが指定した版で保留中のメモを旧版の対象から開ける", async t => {
  const {a, other, db} = await devices(t, "/api/pending/choice/2");
  assert.equal((await a.get("/api/pending/choice/1")).status, 200);
  const path = "/api/memos/choice/1/node/i";
  await a.post({body: "分割前のメモ", base: null, update: crypto.randomUUID()}, path);
  await db.exec(`INSERT INTO editions VALUES ('choice',2,'gzip','digest2',1,'review2');
    INSERT INTO notes VALUES ('me','kept','choice',1,'node','b'),('me','old','choice',1,'node','c');
    INSERT INTO note_migrations (owner_id,book_id,to_version,note_id,status)
    VALUES ('me','choice',2,'/api/memos/choice/1/node/i','pending'),
           ('me','choice',2,'kept','inherited'), ('me','choice',2,'old','oldOnly')`);
  assert.equal((await other.get()).status, 404);
  assert.equal((await a.get("/api/pending/choice/3")).status, 404);
  const response = await a.get();
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const pending = await response.json();
  assert.deepEqual(pending, [{version: 1, kind: "node", target: "i"}]);
  assert.deepEqual(await (await a.get("/api/pending/choice/1")).json(), []);
  const [{version, kind, target}] = pending;
  const memo = await a.get(`/api/memos/choice/${version}/${kind}/${target}`);
  assert.equal((await memo.json())[0].body, "分割前のメモ");
});
