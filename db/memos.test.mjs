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
