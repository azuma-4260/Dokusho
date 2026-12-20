import { deepStrictEqual as same, ok } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  input,
  prepare,
  assemble,
  digest,
  indexBlocks,
  structure,
  validateSkeleton,
} from "../../book-structure/scripts/run.mjs";
export { locate } from "../../book-structure/scripts/run.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

export function verify(base) {
  const plan = read(join(base, "map.json"));
  ok(
    typeof plan.id === "string" &&
      /^[a-z][a-z0-9_-]{0,63}$/.test(plan.id) &&
      Number.isSafeInteger(plan.version) &&
      plan.version > 0,
  );
  const work = join(base, "work", plan.id, "v" + plan.version);
  const file = (name) => join(work, name);
  const marker = read(join(base, "structure-status.json"));
  same(marker, { ready: true, work, handoff: hash(file("handoff.json")) });
  const handoff = read(file("handoff.json"));
  same(handoff.ready, true);
  same(handoff.reviewed, false);
  same(read(file("pending.json")), {});
  same(read(file("validate.json")).status, 0);
  const names = [
    "book.json",
    "blocks.jsonl",
    "coverage.jsonl",
    "locations.jsonl",
    "integrations/book.json",
    "validate.json",
  ];
  same(
    handoff.hashes,
    Object.fromEntries(names.map((name) => [name, hash(file(name))])),
  );
  const source = input(base);
  same(source.pages, handoff.pages);
  if (plan.skeleton !== undefined) {
    const blocks = readFileSync(file("blocks.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    validateSkeleton(plan, blocks);
  }
  const units = prepare(plan, source);
  const drafts = new Map();
  const chapters = units.map((unit) => {
    ok(/^c[0-9]+$/.test(unit.id));
    const context = unit.context.map((id) => units.find((c) => c.id === id));
    ok(context.every(Boolean));
    const draft = read(file(unit.id + ".json"));
    same(draft.input, digest([unit, context]));
    drafts.set(unit.id, draft);
    return { ...unit, revision: digest(draft) };
  });
  const merge = read(file("merge.json"));
  same(merge.input, digest([plan, source.pages, [...drafts]]));
  same(handoff.input, merge.input);
  const manifest = read(file("manifest.json"));
  same(manifest.complete, true);
  const scratch = mkdtempSync(join(base, ".review-"));
  const temp = (name) => join(scratch, name);
  try {
    structure(scratch, chapters, "Codex", (id) => drafts.get(id), [
      {
        id: "book",
        chapters: units.map((c) => c.id),
        revision: digest(merge),
        run: (inputs) => assemble(plan, inputs, merge),
      },
    ]);
    const stages = read(temp("manifest.json")).stages;
    same(Object.keys(manifest.stages).sort(), Object.keys(stages).sort());
    for (const [name, stage] of Object.entries(stages)) {
      same(hash(file(name)), stage.outputHash);
      const original = manifest.stages[name];
      ok(Number.isFinite(Date.parse(original.executedAt)));
      same(original, { ...stage, executedAt: original.executedAt });
    }
    indexBlocks(temp, source);
    same(hash(temp("locations.jsonl")), handoff.hashes["locations.jsonl"]);
    same(read(file("book.json")), read(temp("integrations/book.json")).result);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const files = [
    "structure-status.json",
    "map.json",
    "OCR/source-map.json",
    "OCR/text.txt",
    ...source.pages.map((p) => "OCR/checked/" + p.sha256 + ".json"),
  ];
  const local = [
    "manifest.json",
    "pending.json",
    "merge.json",
    ...units.map((u) => u.id + ".json"),
  ];
  return {
    work,
    fingerprint: digest([
      files.map((name) => hash(join(base, name))),
      local.map((name) => hash(file(name))),
    ]),
  };
}
