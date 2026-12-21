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
  const verifiedCache = new Map();
  function verifyPrior(p) {
    if (verifiedCache.has(p.file)) return verifiedCache.get(p.file);
    same(p.input, digest([basename(dir), "extract", p.chapter, p.blocks]));
    same(p.file, "extract/" + p.chapter + "-" + p.input + ".json");
    const path = join(dir, p.file),
      row = read(path);
    same(sum(path), p.output);
    same(read(path + ".sha256.json").output, p.output);
    same(row.completed, true);
    same(row.input, p.input);
    same(row.blocks.slice().sort(), p.blocks.slice().sort());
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
    ok(p.blocks.every((b) => text(row.claims[b])));
    const proof = realpathSync(resolve(dir, row.proof));
    ok(proof.startsWith(realpathSync(dir) + sep));
    const entry = { p, path, row, proof };
    verifiedCache.set(p.file, entry);
    return entry;
  }
  const byBlock = new Map();
  for (const p of prior) {
    for (const b of p.blocks) {
      if (!byBlock.has(b)) byBlock.set(b, p);
    }
  }
  for (const t of ctx.tasks.filter((t) => t.role === "extract" && !t.output)) {
    const exact = prior.find(
      (p) =>
        p.chapter === t.chapter &&
        p.blocks.length === t.blocks.length &&
        p.blocks.every((b, i) => b === t.blocks[i]),
    );
    let matched = null;
    if (exact) {
      matched = [verifyPrior(exact)];
    } else {
      const contributors = [];
      const seenPrior = new Set();
      let complete = true;
      for (const b of t.blocks) {
        const p = byBlock.get(b);
        if (!p) {
          complete = false;
          break;
        }
        if (!seenPrior.has(p.file)) {
          seenPrior.add(p.file);
          contributors.push(p);
        }
      }
      if (!complete || !contributors.length) continue;
      matched = contributors.map((p) => verifyPrior(p));
    }
    if (preview) {
      pending.push(t.chapter);
      continue;
    }
    const target = join(ctx.dir, t.file);
    ok(!existsSync(target) && !existsSync(target + ".sha256.json"));
    const scopeHash = digest([[], [...t.blocks].sort()]);
    if (matched.length === 1 && matched[0].p.blocks.length === t.blocks.length) {
      const { p, path, row, proof } = matched[0];
      pending.push([
        target,
        {
          ...row,
          blocks: t.blocks,
          ids: [],
          scopeHash,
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
    } else {
      const claims = {};
      const blockToRow = new Map();
      for (const { p, row } of matched) {
        for (const b of p.blocks) blockToRow.set(b, row.claims[b]);
      }
      for (const b of t.blocks) {
        ok(text(blockToRow.get(b)));
        claims[b] = blockToRow.get(b);
      }
      const first = matched[0];
      const sub = matched.find((m) => m.row.cli !== "codex");
      const mergedRow = {
        input: t.input,
        blocks: t.blocks,
        ids: [],
        scopeHash,
        completed: true,
        cli: sub ? sub.row.cli : first.row.cli,
        model: first.row.model,
        version: first.row.version,
        effort: first.row.effort ?? "default",
        session:
          "reused:" +
          version +
          ":" +
          t.chapter +
          ":" +
          digest(matched.map((m) => m.row.session)).slice(0, 16),
        proof: relative(ctx.dir, first.proof),
        summary: matched.map((m) => m.row.summary).join(" / "),
        claims,
        reusedFrom: {
          version,
          sources: matched.map(({ p, path, proof, row }) => ({
            chapter: p.chapter,
            session: row.session,
            input: p.input,
            output: p.output,
            file: relative(ctx.dir, path),
            proofHash: sum(proof),
          })),
        },
      };
      if (sub) {
        mergedRow.unavailable = sub.row.unavailable;
        mergedRow.consent = sub.row.consent;
      }
      pending.push([target, mergedRow]);
    }
  }
  if (preview) return pending;
  for (const [file, row] of pending) save(file, row);
  return pending.length;
}
