import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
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
