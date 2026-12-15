import assert from "node:assert/strict";
import test from "node:test";
import sample from "../examples/sample-book.json" with { type: "json" };
import { loadShelf } from "../web/shelf.ts";

const { book } = sample;

test("本棚を一度取得し、書誌の6項目だけを端末で検索する", async () => {
  let requests = 0;
  const search = await loadShelf(async url => {
    assert.equal(url, "/api/shelf");
    requests++;
    return Response.json([book]);
  });
  for (const query of ["選び直す自由", "水野", "初版", "倫理", "昨日の約束", "他者が頼り"]) {
    assert.deepEqual(search(query), [book], query);
  }
  for (const query of ["満室", book.id, "倫理 満室", "学倫"]) {
    assert.deepEqual(search(query), [], query);
  }
  assert.equal(requests, 1);
});

test("全半角と英字大小をそろえ、すべての語を含む本だけを返す", async () => {
  const second = { ...book, id: "second", title: "ＡｂＣ", author: "カナ", cover: "cover-key" };
  const search = await loadShelf(async () => Response.json([book, second]));
  assert.deepEqual(search("　 "), [book, second]);
  assert.deepEqual(search(" aＢc　 ｶﾅ\t倫理 "), [second]);
  assert.deepEqual(search("水野 abc"), []);
  assert.deepEqual(search("cover-key"), []);
});

test("空の本棚と、通信失敗や不正な応答を区別する", async () => {
  const search = await loadShelf(async () => Response.json([]));
  assert.deepEqual(search(""), []);
  await assert.rejects(loadShelf(async () => { throw new TypeError("offline"); }));
  await assert.rejects(loadShelf(async () => Response.json([], { status: 503 })));
  await assert.rejects(loadShelf(async () => Response.json({})));
  await assert.rejects(loadShelf(async () => Response.json([{ ...book, categories: null }])));
});
