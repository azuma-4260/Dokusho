import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  read,
  save,
  sum,
} from "../.agents/skills/book-review/scripts/jobs.mjs";
import { digest } from "../.agents/skills/book-review/scripts/plan.mjs";
import { reuseExtract } from "./review-reuse.mjs";

test("前版から原文抽出だけを再利用し、原文・注記・結果の変更を拒む", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-reuse-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, "v2"),
    old = join(root, "v1"),
    seed = digest(["架空"]);
  const dir = join(old, "reviews", seed);
  for (const w of [old, work]) {
    mkdirSync(w, { recursive: true });
    const hashes = {};
    for (const f of ["blocks.jsonl", "locations.jsonl"]) {
      save(join(w, f), { block: "c1.p", raw: "雨が降る" });
      hashes[f] = sum(join(w, f));
    }
    save(join(w, "handoff.json"), { pages: [{ record: "注記" }], hashes });
  }
  const blocks = ["c1.p"],
    input = digest([seed, "extract", "c1", blocks]);
  const file = "extract/c1-" + input + ".json";
  const prior = {
    input,
    blocks,
    ids: [],
    completed: true,
    cli: "codex",
    model: "fixture",
    version: "1",
    session: "test",
    proof: "log",
    summary: "架空",
    claims: { "c1.p": "雨" },
  };
  save(join(dir, file), prior);
  writeFileSync(join(dir, "log"), "fixture");
  const output = sum(join(dir, file));
  save(join(dir, file + ".sha256.json"), { output });
  save(join(dir, "progress.json"), {
    tasks: [{ file, role: "extract", chapter: "c1", input, blocks, output }],
  });
  save(join(old, "reviews/status.json"), { dir });
  const ctx = {
    work,
    dir: join(work, "reviews", "test"),
    tasks: [
      {
        chapter: "c1",
        role: "extract",
        blocks,
        input: "new",
        file: "extract/new.json",
      },
      { role: "reading", file: "reading/new.json" },
    ],
  };
  const target = join(ctx.dir, ctx.tasks[0].file);
  assert.deepEqual(reuseExtract(ctx, "v1", { preview: true }), ["c1"]);
  assert.ok(!existsSync(target));
  const h = read(join(work, "handoff.json"));
  save(join(work, "handoff.json"), { ...h, pages: [] });
  assert.throws(() => reuseExtract(ctx, "v1"));
  save(join(work, "handoff.json"), h);
  save(join(work, "blocks.jsonl"), { block: "c1.p", raw: "晴れ" });
  assert.throws(() => reuseExtract(ctx, "v1"));
  save(join(work, "blocks.jsonl"), read(join(old, "blocks.jsonl")));
  assert.equal(reuseExtract(ctx, "v1"), 1);
  assert.equal(read(target).reusedFrom.output, output);
  assert.equal(read(target).session, "test");
  assert.ok(!existsSync(join(ctx.dir, "reading/new.json")));
  ctx.tasks[0].output = sum(target);
  assert.equal(reuseExtract(ctx, "v1"), 0);
  save(join(dir, file), { ...prior, summary: "改変" });
  delete ctx.tasks[0].output;
  assert.throws(() => reuseExtract(ctx, "v1", { preview: true }));
});

test("Unit 2: 旧形式（章単位）の複数extract結果を章グループ単位へ合算して再利用できる", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-reuse-legacy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, "v2"),
    old = join(root, "v1"),
    seed = digest(["架空旧形式"]);
  const dir = join(old, "reviews", seed);
  const allBlocks = [
    { block: "c1.p", raw: "雨が降る" },
    { block: "c2.p", raw: "風が吹く" },
  ];
  for (const w of [old, work]) {
    mkdirSync(w, { recursive: true });
    const hashes = {};
    for (const f of ["blocks.jsonl", "locations.jsonl"]) {
      writeFileSync(
        join(w, f),
        allBlocks.map((x) => JSON.stringify(x)).join("\n") + "\n",
      );
      hashes[f] = sum(join(w, f));
    }
    save(join(w, "handoff.json"), { pages: [{ record: "注記" }], hashes });
  }
  const priorTasks = [];
  mkdirSync(dir, { recursive: true });
  for (const [ch, b, claim, sess] of [
    ["c1", "c1.p", "雨の主張", "sess-c1"],
    ["c2", "c2.p", "風の主張", "sess-c2"],
  ]) {
    const input = digest([seed, "extract", ch, [b]]);
    const file = `extract/${ch}-${input}.json`;
    const proofName = `log-${ch}`;
    writeFileSync(join(dir, proofName), "fixture-" + ch);
    const row = {
      input,
      blocks: [b],
      ids: [],
      completed: true,
      cli: "codex",
      model: "fixture",
      version: "1",
      session: sess,
      proof: proofName,
      summary: `${ch}抽出`,
      claims: { [b]: claim },
    };
    save(join(dir, file), row);
    const output = sum(join(dir, file));
    save(join(dir, file + ".sha256.json"), { output });
    priorTasks.push({ file, role: "extract", chapter: ch, input, blocks: [b], output });
  }
  save(join(dir, "progress.json"), { tasks: priorTasks });
  save(join(old, "reviews/status.json"), { dir });

  const ctx = {
    work,
    dir: join(work, "reviews", "test"),
    tasks: [
      {
        chapter: "c1-c2",
        chapters: ["c1", "c2"],
        role: "extract",
        blocks: ["c1.p", "c2.p"],
        input: "new-group",
        file: "extract/c1-c2-new-group.json",
      },
    ],
  };
  assert.deepEqual(reuseExtract(ctx, "v1", { preview: true }), ["c1-c2"]);
  assert.equal(reuseExtract(ctx, "v1"), 1);
  const merged = read(join(ctx.dir, ctx.tasks[0].file));
  assert.deepEqual(merged.blocks, ["c1.p", "c2.p"]);
  assert.deepEqual(merged.claims, { "c1.p": "雨の主張", "c2.p": "風の主張" });
  assert.equal(merged.reusedFrom.sources.length, 2);
  assert.ok(merged.session !== "sess-c1" && merged.session !== "sess-c2");
});

test("旧形式の複数章グループ（c1-c2 と c3-c4）を新しい大グループ（c1-c2-c3-c4）へ合算して再利用できる", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-reuse-regroup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, "v2"),
    old = join(root, "v1"),
    seed = digest(["架空再グループ"]);
  const dir = join(old, "reviews", seed);
  const allBlocks = [
    { block: "c1.p", raw: "一" },
    { block: "c2.p", raw: "二" },
    { block: "c3.p", raw: "三" },
    { block: "c4.p", raw: "四" },
  ];
  for (const w of [old, work]) {
    mkdirSync(w, { recursive: true });
    const hashes = {};
    for (const f of ["blocks.jsonl", "locations.jsonl"]) {
      writeFileSync(
        join(w, f),
        allBlocks.map((x) => JSON.stringify(x)).join("\n") + "\n",
      );
      hashes[f] = sum(join(w, f));
    }
    save(join(w, "handoff.json"), { pages: [{ record: "注記" }], hashes });
  }
  const priorTasks = [];
  mkdirSync(dir, { recursive: true });
  for (const [ch, bs, claims, sess] of [
    ["c1-c2", ["c1.p", "c2.p"], { "c1.p": "主張1", "c2.p": "主張2" }, "sess-12"],
    ["c3-c4", ["c3.p", "c4.p"], { "c3.p": "主張3", "c4.p": "主張4" }, "sess-34"],
  ]) {
    const input = digest([seed, "extract", ch, bs]);
    const file = `extract/${ch}-${input}.json`;
    const proofName = `log-${ch}`;
    writeFileSync(join(dir, proofName), "fixture-" + ch);
    const row = {
      input,
      blocks: bs,
      ids: [],
      completed: true,
      cli: "codex",
      model: "fixture",
      version: "1",
      session: sess,
      proof: proofName,
      summary: `${ch}抽出`,
      claims,
    };
    save(join(dir, file), row);
    const output = sum(join(dir, file));
    save(join(dir, file + ".sha256.json"), { output });
    priorTasks.push({ file, role: "extract", chapter: ch, input, blocks: bs, output });
  }
  save(join(dir, "progress.json"), { tasks: priorTasks });
  save(join(old, "reviews/status.json"), { dir });

  const ctx = {
    work,
    dir: join(work, "reviews", "test"),
    tasks: [
      {
        chapter: "c1-c2-c3-c4",
        chapters: ["c1", "c2", "c3", "c4"],
        role: "extract",
        blocks: ["c1.p", "c2.p", "c3.p", "c4.p"],
        input: "new-big-group",
        file: "extract/c1-c2-c3-c4-new-big-group.json",
      },
    ],
  };
  assert.deepEqual(reuseExtract(ctx, "v1", { preview: true }), ["c1-c2-c3-c4"]);
  assert.equal(reuseExtract(ctx, "v1"), 1);
  const merged = read(join(ctx.dir, ctx.tasks[0].file));
  assert.deepEqual(merged.claims, {
    "c1.p": "主張1",
    "c2.p": "主張2",
    "c3.p": "主張3",
    "c4.p": "主張4",
  });
});
