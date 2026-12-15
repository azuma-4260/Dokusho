import assert from "node:assert/strict";
import test from "node:test";
import { assessCapacity } from "./capacity.ts";

test("登録後の予測使用量が無料枠の70%で警告し、85%で登録を保留する", () => {
  assert.equal(assessCapacity(690, 9, 1000).status, "ok");
  assert.equal(assessCapacity(690, 10, 1000).status, "warning");
  assert.equal(assessCapacity(840, 9, 1000).status, "warning");
  assert.equal(assessCapacity(840, 10, 1000).status, "hold");
  assert.equal(assessCapacity(1000, 1, 1000).status, "hold");
});

test("無料枠や使用量を確認できないときは登録しない", () => {
  for (const limit of [0, -1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => assessCapacity(0, 1, limit), /DOKUSHO_DB_LIMIT_BYTES/);
  }
  assert.throws(() => assessCapacity(NaN, 1, 1000), /使用量/);
});
