import { ok, deepStrictEqual as same } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  readFileSync,
  existsSync,
  renameSync,
  readdirSync,
  mkdirSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { locate, verify } from "./input.mjs";
import { leanPlan } from "../../../../scripts/review-evidence.mjs";
import { plan, digest } from "./plan.mjs";
import { collect, save, sum, read, fields, text } from "./jobs.mjs";

const local = (name) => fileURLToPath(new URL(name, import.meta.url));
const cli = local("../../../../cli/validate-command.ts");

function criteria() {
  return digest(
    [
      "../../../../scripts/review-evidence.mjs",
      "../../../../scripts/book-review.mjs",
      "../../../../scripts/review-reuse.mjs",
      "../SKILL.md",
      "../references/checks.md",
      "../references/files.md",
      "plan.mjs",
      "jobs.mjs",
      "input.mjs",
      "run.mjs",
      ...["PRD", "READING", "REVIEW", "STRUCTURING"].map(
        (n) => "../../../../docs/" + n + ".md",
      ),
      "../../../../schemas/data-schema.json",
    ].map((n) => sum(local(n))),
  );
}
const rows = (file) =>
  readFileSync(file, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
function validate(dir, record) {
  const args = [cli, dir + "/book.json", dir];
  if (record) args.push("--review", record);
  const r = spawnSync(process.execPath, args, { encoding: "utf8" });
  save(dir + (record ? "/final.json" : "/validate.json"), {
    status: r.status,
    output: r.stdout,
    diagnostics: r.stderr,
  });
  same(r.status, 0);
}
function snapshot(dir, book, coverage, source) {
  mkdirSync(dir, { recursive: true });
  const files = {
    "book.json": JSON.stringify(book, null, 2) + "\n",
    "coverage.jsonl": coverage.map((x) => JSON.stringify(x)).join("\n") + "\n",
    "blocks.jsonl": source,
  };
  for (const [name, content] of Object.entries(files)) {
    const path = dir + "/" + name;
    if (existsSync(path)) same(readFileSync(path, "utf8"), content);
    else {
      writeFileSync(path + ".tmp", content, { mode: 0o600 });
      renameSync(path + ".tmp", path);
    }
  }
  return {
    book: sum(dir + "/book.json"),
    blocks: sum(dir + "/blocks.jsonl"),
    coverage: sum(dir + "/coverage.jsonl"),
  };
}
function delta(before, after) {
  const index = ({ book, coverage }) =>
    new Map([
      ["book", book.book],
      ["roots", book.roots],
      ...["nodes", "edges", "terms", "issues", "sources"].flatMap((k) =>
        book[k].map((x) => [k + "/" + x.id, x]),
      ),
      ...coverage.map((x) => ["coverage/" + x.block, x]),
    ]);
  const a = index(before),
    b = index(after);
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((k) => JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k)))
    .map((key) => ({
      key,
      before: a.get(key) ?? null,
      after: b.get(key) ?? null,
    }));
}
function review(base, ready) {
  const checked = verify(base);
  const { work, fingerprint } = checked;
  const seed = digest([fingerprint, criteria()]);
  const root = work + "/reviews";
  const dir = root + "/" + seed;
  save(root + "/status.json", { state: "検証中", dir });
  mkdirSync(dir, { recursive: true });
  const chapters = read(base + "/map.json").chapters.map((x) => x.id);
  const source = readFileSync(work + "/blocks.jsonl", "utf8");
  const blocks = rows(work + "/blocks.jsonl");
  const current = {
    book: read(work + "/book.json"),
    coverage: rows(work + "/coverage.jsonl"),
  };
  const { book, coverage } = current;
  const id = digest(current);
  const round = dir + "/r0";
  const hashes = snapshot(round, book, coverage, source);
  validate(round);
  const scope = plan(book, blocks, coverage, chapters);
  const assignments = leanPlan(scope, book, blocks, coverage);
  const graph = {
    ...book,
    issues: book.issues.filter((x) => x.kind !== "批判"),
    sources: book.sources.map(({ id }) => ({ id })),
  };
  save(round + "/graph.json", graph);
  save(root + "/status.json", { state: "機械検証済み", dir, round, hashes });
  const group = collect(dir, seed, blocks, assignments);
  save(round + "/progress.json", read(dir + "/progress.json"));
  const { phase, stage, count, done, findings, signature, reports } = group;
  const key = digest([id, stage, signature]);
  const status = (state, targetRound = round, targetHashes = hashes) => {
    save(root + "/status.json", {
      state,
      dir,
      round: targetRound,
      stage,
      hashes: targetHashes,
      key,
      count,
      done,
    });
    console.log(state, done + "/" + count, targetRound);
    if (state !== "登録可") process.exitCode = 1;
  };
  if (phase !== "統合") return status(phase);
  save(round + "/findings.json", { key, stage, findings });
  const decisionFile = round + "/decision.json";
  if (!existsSync(decisionFile)) return status("修正待ち");
  const decision = read(decisionFile);
  same(decision.key, key);
  fields(decision, "editor rationale");
  ok(!group.sessions.has(decision.editor));
  same(decision.sourceChecked, true);
  same(decision.warningsChecked, true);
  same(decision.mappingChecked, true);
  ok(Array.isArray(decision.unresolved) && decision.unresolved.every(text));

  same(
    decision.items.map((x) => x.id).sort(),
    findings.map((f) => f.id).sort(),
  );
  const fixes = [];
  const reviewedFindings = [];
  for (const f of findings) {
    const item = decision.items.find((x) => x.id === f.id);
    fields(item, "reason severity");
    ok(["critical", "major", "minor"].includes(item.severity));
    ok(["accept", "reject", "hold", "retain"].includes(item.action));
    if (item.action === "accept") {
      fields(item, "diff");
      ok(
        Array.isArray(item.affected) &&
          item.affected.length &&
          item.affected.every(text),
      );
      fixes.push(item.id);
    }
    reviewedFindings.push({
      id: f.id,
      severity: item.severity,
      reason: item.reason,
      state: ["hold", "retain"].includes(item.action) ? "open" : "resolved",
    });
  }
  const seal = round + "/sealed.json";
  const commit = digest([key, decision]);
  if (existsSync(seal)) same(read(seal), commit);

  let finalRound = round;
  let finalHashes = hashes;
  let finalBook = book;
  let finalCoverage = coverage;
  if (fixes.length) {
    const next = decision.next;
    same(Object.keys(next).sort(), ["book", "coverage"]);
    same(next.book.book.id, book.book.id);
    same(next.book.book.version, book.book.version);
    same(next.book.book.fictional, book.book.fictional);
    const changes = delta(current, next);
    ok(changes.length);
    finalRound = dir + "/r1";
    finalHashes = snapshot(finalRound, next.book, next.coverage, source);
    validate(finalRound);
    save(round + "/changes.json", { changes, fixes });
    finalBook = next.book;
    finalCoverage = next.coverage;
  } else {
    ok(!decision.next);
  }
  if (!existsSync(seal)) save(seal, commit);

  const roster = read(dir + "/availability.json");
  const reviews = {};
  const allEntityIds = [
    ...book.nodes,
    ...book.edges,
    ...book.terms,
    ...book.issues,
    ...book.sources,
  ]
    .map((x) => x.id)
    .sort();
  const allBlockIds = blocks.map((b) => b.block).sort();
  for (const role of ["codex", "claude", "antigravity"]) {
    const info = roster[role];
    const assigned = reports.filter((r) => r.role === role);
    same(assigned.length, assignments[role].length);
    const coveredIds = [...new Set(assigned.flatMap((r) => r.ids))].sort();
    const coveredBlocks = [
      ...new Set(assigned.flatMap((r) => r.blocks)),
    ].sort();
    same(coveredIds, allEntityIds);
    same(coveredBlocks, allBlockIds);
    ok(assigned.some((r) => r.chapter === "cross"));
    fields(info, "destination version");
    same(info.authorized, true);
    if (info.available !== true) {
      fields(info, "reason consent replacement");
      ok(
        assigned.every(
          (r) =>
            r.cli === info.replacement &&
            r.cli !== role &&
            r.consent === info.consent,
        ),
      );
    } else ok(assigned.every((r) => r.cli === role));
    reviews[role] = {
      completed: true,
      mainArgumentsChecked: true,
      executors: [...new Set(assigned.map((r) => r.cli))],
    };
  }
  const record = {
    hashes: finalHashes,
    sourceChecked: true,
    reviews,
    findings: reviewedFindings,
  };
  const temp = finalRound + "/proposed.json";
  save(temp, record);
  validate(finalRound, temp);
  same(verify(base), checked);
  same(seed, digest([fingerprint, criteria()]));
  same(snapshot(finalRound, finalBook, finalCoverage, source), finalHashes);
  same(collect(dir, seed, blocks, assignments).signature, signature);
  same(commit, digest([key, read(decisionFile)]));
  same(read(dir + "/availability.json"), roster);
  const approval = root + "/approval.json";
  renameSync(temp, approval);
  save(ready, {
    round: finalRound,
    approval,
    hashes: finalHashes,
    seed,
    commit,
    availability: digest(roster),
    approvalHash: sum(approval),
  });
  status("登録可", finalRound, finalHashes);
}
function main() {
  ok(process.argv.length === 3);
  const base = locate(process.argv[2]);
  const lock = base + "/.book-review.lock";
  mkdirSync(lock);
  try {
    const ready = base + "/review-ready.json";
    if (existsSync(ready)) {
      renameSync(ready, base + "/review-previous.json");
    }
    if (existsSync(base + "/work")) {
      for (const book of readdirSync(base + "/work", { withFileTypes: true })) {
        if (!book.isDirectory()) continue;
        const folder = base + "/work/" + book.name;
        for (const version of readdirSync(folder, { withFileTypes: true })) {
          if (!version.isDirectory()) continue;
          if (!/^v[1-9][0-9]*$/.test(version.name)) continue;
          const root = folder + "/" + version.name + "/reviews/";
          if (existsSync(root + "approval.json"))
            renameSync(root + "approval.json", root + "previous-approval.json");
        }
      }
    }
    try {
      review(base, ready);
    } catch (error) {
      save(base + "/review-error.json", {
        state: "保留",
        detail: String(error),
        stack: error.stack,
      });
      throw error;
    }
  } finally {
    rmdirSync(lock);
  }
}
try {
  main();
} catch {
  console.error("未解決事項による保留。対象・入力・記録を確認");
  process.exitCode = 1;
}
