import assert from "node:assert/strict";
import test from "node:test";
import { migratePosition } from "./migrate-position.ts";

const path = ["a", "b", "c", "d"];
const view = {x: 8, y: 20, scale: 2};
const overview = {path: [], anchor: path, expanded: [["a"], ["a", "b"], path], view};
const snapshot = {
  width: 800, single: false, path,
  pages: [overview, {...overview, path}],
};

test("途中の命題が分割されたら、直前の祖先に戻り、確定した枝だけを開く", () => {
  const migrated = migratePosition(snapshot, new Set(["a", "b", "d"]));
  assert.deepEqual(migrated, {
    width: 800, single: true, path: ["a", "b"],
    pages: [{path: [], anchor: ["a", "b"], expanded: [["a"], ["a", "b"]], view: {x: 0, y: 0, scale: 1}}],
  });
  assert.deepEqual(snapshot.path, ["a", "b", "c", "d"]);
});

test("経路の先頭が未確定なら移さず、全要素が確定したら表示位置も保つ", () => {
  assert.equal(migratePosition(snapshot, new Set(["b", "c", "d"])), null);
  assert.deepEqual(migratePosition(snapshot, new Set(path)), snapshot);
});
