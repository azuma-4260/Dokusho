import assert from "node:assert/strict";
import test from "node:test";
import { devices } from "./devices.mjs";

test("別端末の新しい位置を保ち、遅れた操作の履歴を一度だけ加える", async t => {
  const path = "/api/positions/choice/1";
  const {a, b, other} = await devices(t, path);
  const write = (id, base) => ({
    base, update: crypto.randomUUID(),
    position: {
      path: ["root", id], single: false, width: 980,
      pages: [{path: [], anchor: ["root", id], expanded: [["root"], ["root", id]],
        view: {x: -10, y: 20, scale: 1.25}}],
    },
  });
  const first = write("pc", 0);
  assert.equal((await a.get()).status, 200);
  assert.equal((await other.get()).status, 404);
  assert.equal((await other.post(first)).status, 404);
  assert.equal((await a.post(first, path, "invalid")).status, 403);
  assert.equal((await a.post(write("bad id", 0))).status, 400);
  assert.equal((await a.post({...first, position: {...first.position, body: "本文"}})).status, 400);
  assert.deepEqual(await (await a.post(first)).json(), {revision: 1});
  assert.deepEqual(await (await a.post(first)).json(), {revision: 1});
  assert.equal((await (await a.get()).json()).sameDevice, true);
  assert.deepEqual(await (await b.get()).json(), {
    revision: 1, sameDevice: false, position: first.position, history: [{path: first.position.path}],
  });
  const next = write("phone", 1);
  const late = write("late", 1);
  assert.deepEqual(await (await b.post(next)).json(), {revision: 2});
  assert.equal((await a.post(late)).status, 409);
  assert.equal((await a.post(late)).status, 409);
  assert.deepEqual(await (await a.get()).json(), {
    revision: 2, sameDevice: false, position: next.position,
    history: [late, next, first].map(item => ({path: item.position.path})),
  });
});

test("同じ経路が続いた保存は履歴を一件にし、別の命題を挟んだ再訪は残す", async t => {
  const path = "/api/positions/choice/1";
  const {a, b} = await devices(t, path);
  let base = 0;
  const save = async (device, id, scale, expanded = [["root"]]) => {
    const response = await device.post({base, update: crypto.randomUUID(), position: {
      path: ["root", id], single: false, width: 980,
      pages: [{path: [], anchor: ["root", id], expanded, view: {x: 0, y: 0, scale}}],
    }});
    base = (await response.json()).revision;
  };
  await save(a, "cost", 1);
  await save(a, "cost", 0.8);
  await save(b, "cost", 0.8, [["root"], ["root", "cost"]]);
  await save(a, "alternative", 0.8);
  await save(a, "cost", 0.8);
  await save(b, "cost", 1);
  assert.deepEqual((await (await a.get()).json()).history,
    [["root", "cost"], ["root", "alternative"], ["root", "cost"]].map(path => ({path})));
});
