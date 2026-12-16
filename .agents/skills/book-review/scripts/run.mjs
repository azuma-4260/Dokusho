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
const lean = process.argv[3] === "--lean";
function criteria() {
  return digest(
    [
      ...(lean
        ? [
            "../../../../scripts/review-evidence.mjs",
            "../../../../scripts/book-review.mjs",
            "../../../../scripts/review-reuse.mjs",
          ]
        : []),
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
  const names = new Set(blocks.map((b) => b.block));
  let current = {
    book: read(work + "/book.json"),
    coverage: rows(work + "/coverage.jsonl"),
  };
  let previous = null;
  const history = new Map(),
    visited = new Set(),
    pastSessions = new Map();
  for (let n = 0; ; n++) {
    const { book, coverage } = current;
    const id = digest(current);
    ok(!visited.has(id));
    visited.add(id);
    const round = dir + "/r" + n;
    const hashes = snapshot(round, book, coverage, source);
    validate(round);
    const scope = plan(book, blocks, coverage, chapters);
    const assignments = lean ? leanPlan(scope, book, blocks, coverage) : null;
    const graph = {
      ...book,
      issues: book.issues.filter((x) => x.kind !== "批判"),
      sources: book.sources.map(({ id }) => ({ id })),
    };
    save(round + "/graph.json", graph);
    save(root + "/status.json", { state: "機械検証済み", dir, round, hashes });
    const group = collect(dir, scope, seed, names, previous, assignments);
    save(round + "/progress.json", read(dir + "/progress.json"));
    const { phase, count, done, findings, signature, reports } = group;
    const key = digest([id, signature, previous]);
    for (const [session, file] of group.sessions) {
      if (pastSessions.has(session)) same(pastSessions.get(session), file);
      pastSessions.set(session, file);
    }
    const status = (state) => {
      save(root + "/status.json", {
        state,
        dir,
        round,
        hashes,
        key,
        count,
        done,
      });
      console.log(state, done + "/" + count, round);
      if (state !== "登録可") process.exitCode = 1;
    };
    if (phase !== "統合") return status(phase);
    save(round + "/findings.json", { key, findings });
    const decisionFile = round + "/decision.json";
    if (!existsSync(decisionFile)) return status("修正・再検査待ち");
    const decision = read(decisionFile);
    same(decision.key, key);
    fields(decision, "editor rationale");
    ok(!group.sessions.has(decision.editor));
    pastSessions.set(decision.editor, null);
    same(decision.sourceChecked, true);
    same(decision.warningsChecked, true);
    same(decision.mappingChecked, true);
    same(decision.unresolved, []);

    same(
      decision.items.map((x) => x.id).sort(),
      findings.map((f) => f.id).sort(),
    );
    const fixes = [];
    let blocked = false;
    for (const f of findings) {
      const item = decision.items.find((x) => x.id === f.id);
      fields(item, "reason severity");
      ok(["critical", "major", "minor"].includes(item.severity));
      ok(["accept", "reject", "hold", "retain"].includes(item.action));
      if (
        item.action === "hold" ||
        (item.action === "retain" &&
          [item.severity, f.severity].some((s) => s !== "minor"))
      )
        blocked = true;
      if (item.action === "accept") {
        fields(item, "diff");
        ok(
          Array.isArray(item.affected) &&
            item.affected.length &&
            item.affected.every(text),
        );
        fixes.push(item.id);
      }
      const old = history.get(f.id);
      if (old) same(old.report, f);
      history.set(f.id, {
        report: f,
        id: f.id,
        severity: item.severity,
        reason: item.reason,
        state: item.action === "retain" ? "open" : "resolved",
      });
    }
    if (blocked) return status("未解決事項による保留");
    const seal = round + "/sealed.json";
    const commit = digest([key, decision]);
    if (existsSync(seal)) same(read(seal), commit);
    if (fixes.length) {
      const next = decision.next;
      same(Object.keys(next).sort(), ["book", "coverage"]);
      same(next.book.book.id, book.book.id);
      same(next.book.book.version, book.book.version);
      same(next.book.book.fictional, book.book.fictional);
      const changes = delta(current, next);
      ok(changes.length);
      ok(!visited.has(digest(next)));
      validateNext(next, source, dir);
      const updated = plan(next.book, blocks, next.coverage, chapters);
      const affected = Object.keys(scope).filter(
        (c) => scope[c].key !== updated[c].key,
      );
      ok(affected.includes("cross"));
      save(round + "/changes.json", { changes, affected, fixes });
      if (!existsSync(seal)) save(seal, commit);
      previous = { fixes, editor: decision.editor, commit };
      current = next;
      continue;
    }
    ok(!decision.next);
    const roster = read(dir + "/availability.json");
    const reviews = {};
    for (const role of ["codex", "claude", "antigravity"]) {
      const info = roster[role];
      const assigned = reports.filter((r) => r.role === role);
      same(assigned.length, assignments?.[role].length ?? chapters.length + 1);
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
      hashes,
      sourceChecked: true,
      reviews,
      findings: [...history.values()].map(({ report, ...item }) => item),
    };
    const temp = round + "/proposed.json";
    save(temp, record);
    validate(round, temp);
    same(verify(base), checked);
    same(seed, digest([fingerprint, criteria()]));
    same(snapshot(round, book, coverage, source), hashes);
    same(
      collect(dir, scope, seed, names, previous, assignments).signature,
      signature,
    );
    same(commit, digest([key, read(decisionFile)]));
    same(read(dir + "/availability.json"), roster);
    const approval = root + "/approval.json";
    renameSync(temp, approval);
    save(ready, {
      round,
      approval,
      hashes,
      seed,
      commit,
      availability: digest(roster),
      approvalHash: sum(approval),
    });
    status("登録可");
    return;
  }
}
function validateNext(next, source, dir) {
  const path = dir + "/proposal-" + digest(next);
  snapshot(path, next.book, next.coverage, source);
  validate(path);
}
function main() {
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
