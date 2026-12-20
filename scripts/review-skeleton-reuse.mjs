import { ok, deepStrictEqual as same } from "node:assert";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { read, save, sum, text } from "../.agents/skills/book-review/scripts/jobs.mjs";
import { digest } from "../.agents/skills/book-review/scripts/plan.mjs";

const revision = /^[a-f0-9]{64}$/;
const roles = ["extract", "reading", "codex", "claude", "antigravity", "reader"];
const taskKey = ({ role, chapter }) => role + "/" + chapter;

function checkedFile(root, file) {
  const path = realpathSync(file);
  ok(path.startsWith(realpathSync(root) + sep) && statSync(path).isFile());
  return path;
}

export function reuseSkeleton(ctx, from, assignments) {
  ok(revision.test(from) && from !== basename(ctx.dir));
  const root = join(ctx.work, "reviews");
  const archive = join(root, from);
  same(dirname(realpathSync(archive)), realpathSync(root));
  same(basename(realpathSync(archive)), from);
  for (const name of ["book.json", "blocks.jsonl", "coverage.jsonl"]) {
    same(sum(checkedFile(archive, join(archive, "r0", name))), sum(join(ctx.dir, "r0", name)));
  }
  const roster = read(checkedFile(archive, join(archive, "availability.json")));
  const progress = read(checkedFile(archive, join(archive, "r0", "progress.json")));
  const expected = roles.flatMap((role) => assignments[role].map((task) => ({ ...task, role })));
  const archived = new Map();
  const sessions = new Set();
  for (const task of expected) {
    const key = taskKey(task);
    const matching = progress.tasks.filter((row) => taskKey(row) === key && row.stage === task.stage);
    same(matching.length, 1);
    const old = matching[0];
    ok(old.output && !old.waiting && revision.test(old.input));
    same(old.file, key + "-" + old.input + ".json");
    for (const name of ["stage", "chapters", "blocks", "ids", "quotes", "watchItems"]) {
      same(old[name], task[name]);
    }
    if (task.role === "extract" || task.role === "reading") {
      same(old.input, digest([from, task.role, task.chapter, task.key ?? task.blocks]));
    } else {
      same(old.key, task.key);
    }
    const file = checkedFile(archive, join(archive, old.file));
    const hash = sum(file);
    same(hash, old.output);
    same(read(checkedFile(archive, file + ".sha256.json")).output, hash);
    const row = read(file);
    same(row.input, old.input);
    same(row.completed, true);
    same(row.ids, old.ids);
    same(row.blocks, old.blocks);
    same(row.scopeHash, digest([old.ids.toSorted(), old.blocks.toSorted()]));
    ok(text(row.session) && text(row.model) && text(row.version) && text(row.summary));
    ok(!sessions.has(row.session) && roster[row.cli]?.authorized === true);
    if (["codex", "claude", "antigravity"].includes(task.role)) {
      const role = roster[task.role];
      ok(role?.authorized === true);
      if (role.available === true) same(row.cli, task.role);
      else {
        same(row.cli, role.replacement);
        ok(row.cli !== task.role && text(role.consent));
        same(row.consent, role.consent);
      }
    }
    sessions.add(row.session);
    const proof = checkedFile(dirname(ctx.work), join(archive, row.proof));
    archived.set(key, { row, file, hash, proof });
  }
  const targetRoster = join(ctx.dir, "availability.json");
  if (existsSync(targetRoster)) same(read(targetRoster), roster);
  const targets = ctx.tasks.map((task) => {
    const old = archived.get(taskKey(task));
    ok(old);
    same(task.ids, old.row.ids);
    same(task.blocks, old.row.blocks);
    const legacy = { ...old.row };
    delete legacy.reusedFrom;
    const row = {
      ...legacy,
      input: task.input,
      proof: relative(ctx.dir, old.proof),
      reusedFromSkeleton: {
        input: old.row.input,
        file: relative(ctx.dir, old.file),
        output: old.hash,
        proofHash: sum(old.proof),
      },
    };
    const path = join(ctx.dir, task.file);
    if (existsSync(path)) {
      same(read(path), row);
      return null;
    }
    return { path, row };
  }).filter(Boolean);
  if (!existsSync(targetRoster)) save(targetRoster, roster);
  for (const { path, row } of targets) save(path, row);
  return targets.length;
}
