import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { structure, type Block, type Extraction, type Integration } from "./structure.ts";

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "structure-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}

function adopt(blocks: Block[]): Extraction {
  return {
    claims: blocks.map(({ block, raw }) => ({ id: block, text: raw })),
    coverage: blocks.map(({ block }) => ({ block, status: "採用", ids: [block] })),
    relations: [], terms: [], unresolved: [],
  };
}

test("二章目で中断後に再開し、改稿した章とその章を使う統合だけをやり直す", t => {
  const dir = workspace(t);
  const read = (file: string) => readFileSync(join(dir, file), "utf8");
  const chapters = [
    { id: "c01", title: "出発", parts: [{ section: "朝", page: "3", text: "　霧が\r\n出た。\r\n\r\n  船は遅れた。\n" }] },
    { id: "c02", parts: [{ text: "港で待った。" }] },
  ];
  const calls: string[] = [];
  let stop = true;
  function merge(id: string, chapters: string[]): Integration {
    return { id, chapters, run(inputs) {
      calls.push(id);
      return { result: inputs.flatMap(i => i.extraction.claims), unresolved: [] };
    } };
  }
  function run() {
    calls.length = 0;
    structure(dir, chapters, "担当者", (id, blocks) => {
      calls.push(id);
      if (stop && id === "c02") throw Error("中断");
      return adopt(blocks);
    }, [merge("all", ["c01", "c02"]), merge("first", ["c01"])]);
    return calls;
  }

  assert.throws(run, /中断/);
  assert.equal(JSON.parse(read("chapters/c01.json")).claims.length, 2);
  assert.equal(JSON.parse(read("manifest.json")).complete, false);
  stop = false;
  assert.deepEqual(run(), ["c02", "all", "first"]);
  assert.equal(read("raw.txt"), chapters.map(c => c.parts[0].text).join(""));
  const blocks = read("blocks.jsonl").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(blocks[0], {
    block: "c01.s01.p01.b01", chapter: "出発", section: "朝", page: "3",
    raw: "　霧が\r\n出た。", clean: "　霧が出た。", flags: [],
  });
  assert.equal(blocks[1].raw, "  船は遅れた。");
  assert.equal(blocks[2].page, null);
  assert.deepEqual(read("coverage.jsonl").trim().split("\n").map(line => JSON.parse(line).block),
    blocks.map(b => b.block));
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(manifest.complete, true);
  assert.equal(manifest.stages["chapters/c01.json"].actor, "担当者");
  assert.deepEqual(run(), []);
  chapters[1].parts[0].text = "桟橋で待った。";
  assert.deepEqual(run(), ["c02", "all"]);
  assert.equal(JSON.parse(read("integrations/all.json")).result.at(-1).text, "桟橋で待った。");
  writeFileSync(join(dir, "chapters/c01.json"), "破損");
  assert.deepEqual(run(), ["c01"]);
  assert.equal(JSON.parse(read("chapters/c01.json")).claims.length, 2);
});

test("段落の処置漏れ、理由のない除外、統合先のない重複を拒否する", t => {
  const dir = workspace(t);
  const chapters = [{ id: "c", parts: [{ text: "廃船の話。" }] }];
  function run(status?: "余談" | "重複", why?: string) {
    structure(dir, chapters, "記録係", (_, blocks) => ({
      ...adopt(blocks), coverage: status ? [{ block: blocks[0].block, status, why }] : [],
    }), []);
  }
  assert.throws(() => run(), /処置/);
  assert.throws(() => run("余談", " "), /理由/);
  assert.throws(() => run("重複", "既出"), /統合先/);
  run("余談", "旅の経緯と無関係");
  assert.equal(JSON.parse(readFileSync(join(dir, "coverage.jsonl"), "utf8")).why, "旅の経緯と無関係");
});

test("Unit 4: stopAfterBlocks で抽出を呼ばずに段落生成だけ正常停止できる", t => {
  const dir = workspace(t);
  const chapters = [
    { id: "c01", title: "一", parts: [{ text: "第一段落。\n\n第二段落。" }] },
    { id: "c02", title: "二", parts: [{ text: "第三段落。" }] },
  ];
  let called = false;
  const blocks = structure(
    dir,
    chapters,
    "担当者",
    () => {
      called = true;
      throw Error("抽出は呼ばれないはず");
    },
    [],
    { stopAfterBlocks: true },
  );
  assert.equal(called, false);
  assert.equal(blocks?.length, 3);
  assert.equal(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).complete, false);
  const saved = readFileSync(join(dir, "blocks.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(line => JSON.parse(line));
  assert.equal(saved.length, 3);
  assert.equal(saved[0].block, "c01.s01.p01.b01");
});
