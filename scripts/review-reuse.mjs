import { ok, deepStrictEqual as same } from "node:assert";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  read,
  save,
  sum,
  text,
} from "../.agents/skills/book-review/scripts/jobs.mjs";
import { digest } from "../.agents/skills/book-review/scripts/plan.mjs";

export function reuseExtract(ctx, version, { preview = false } = {}) {
  ok(
    /^v[1-9]\d*$/.test(version) &&
      Number(version.slice(1)) < Number(basename(ctx.work).slice(1)),
  );
  const old = join(dirname(ctx.work), version);
  const root = join(old, "reviews");
  const { dir } = read(join(root, "status.json"));
  ok(
    resolve(dirname(dir)) === resolve(root) &&
      /^[0-9a-f]{64}$/.test(basename(dir)),
  );
  const before = read(join(old, "handoff.json")),
    after = read(join(ctx.work, "handoff.json"));
  same(before.pages, after.pages);
  for (const file of ["blocks.jsonl", "locations.jsonl"]) {
    const hash = sum(join(old, file));
    same(before.hashes[file], hash);
    same(after.hashes[file], hash);
    same(sum(join(ctx.work, file)), hash);
  }
  const prior = read(join(dir, "progress.json")).tasks.filter(
    (t) => t.role === "extract" && t.output,
  );
  const pending = [];
  const sessions = new Set();
  for (const t of ctx.tasks.filter((t) => t.role === "extract" && !t.output)) {
    const p = prior.find((p) => p.chapter === t.chapter);
    if (!p) continue;
    same(p.blocks, t.blocks);
    same(p.input, digest([basename(dir), "extract", t.chapter, t.blocks]));
    same(p.file, "extract/" + t.chapter + "-" + p.input + ".json");
    const path = join(dir, p.file),
      row = read(path);
    same(sum(path), p.output);
    same(read(path + ".sha256.json").output, p.output);
    same(row.completed, true);
    same(row.input, p.input);
    same(row.blocks.slice().sort(), t.blocks.slice().sort());
    same(row.ids, []);
    for (const key of [
      "session",
      "cli",
      "model",
      "version",
      "summary",
      "proof",
    ])
      ok(text(row[key]));
    ok(!sessions.has(row.session) && !row.reusedFrom);
    sessions.add(row.session);
    ok(!/^(unknown|不明|未確認)$/i.test(row.model));
    if (row.cli !== "codex") ok(text(row.consent) && text(row.unavailable));
    ok(t.blocks.every((b) => text(row.claims[b])));
    const proof = realpathSync(resolve(dir, row.proof));
    ok(proof.startsWith(realpathSync(dir) + sep));
    if (preview) {
      pending.push(t.chapter);
      continue;
    }
    const target = join(ctx.dir, t.file);
    ok(!existsSync(target) && !existsSync(target + ".sha256.json"));
    pending.push([
      target,
      {
        ...row,
        input: t.input,
        proof: relative(ctx.dir, proof),
        reusedFrom: {
          version,
          input: p.input,
          output: p.output,
          file: relative(ctx.dir, path),
          proofHash: sum(proof),
        },
      },
    ]);
  }
  if (preview) return pending;
  for (const [file, row] of pending) save(file, row);
  return pending.length;
}
