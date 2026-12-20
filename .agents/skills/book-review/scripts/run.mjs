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
import { plan, digest, computeImpact } from "./plan.mjs";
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
  let current = {
    book: read(work + "/book.json"),
    coverage: rows(work + "/coverage.jsonl"),
  };
  let previous = null;
  let skeletonClearedId = null;
  const history = new Map(),
    visited = new Set(),
    pastSessions = new Map(),
    acceptedFixes = new Map(),
    retestHistory = new Map();
  for (let n = 0; ; n++) {
    const { book, coverage } = current;
    const id = digest(current);
    const skeletonCleared = skeletonClearedId === id;
    const stateKey = id + ":" + (skeletonCleared ? "detail" : "skeleton");
    ok(!visited.has(stateKey));
    visited.add(stateKey);
    const round = dir + "/r" + n;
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
    const group = collect(dir, seed, blocks, previous, assignments, {
      skeletonCleared,
    });
    save(round + "/progress.json", read(dir + "/progress.json"));
    const { phase, stage, count, done, findings, signature, reports, retestRecords } = group;
    const key = digest([id, stage, signature, previous]);
    for (const rec of retestRecords ?? []) {
      if (!retestHistory.has(rec.id)) retestHistory.set(rec.id, new Map());
      retestHistory.get(rec.id).set(rec.role, { ...rec, round: "r" + n });
    }
    for (const [session, file] of group.sessions) {
      if (pastSessions.has(session)) same(pastSessions.get(session), file);
      pastSessions.set(session, file);
    }
    const status = (state) => {
      save(root + "/status.json", {
        state,
        dir,
        round,
        stage,
        hashes,
        key,
        count,
        done,
      });
      console.log(state, done + "/" + count, round);
      if (state !== "登録可") process.exitCode = 1;
    };
    if (phase !== "統合") return status(phase);
    save(round + "/findings.json", { key, stage, findings });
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
      const impact = computeImpact(
        current,
        next,
        blocks,
        assignments.groups,
        fixes,
        findings,
      );
      ok(
        impact.affectedGroups.length > 0 ||
          impact.skeletonAffected ||
          impact.crossAffected,
      );
      save(round + "/changes.json", { changes, impact, fixes });
      if (!existsSync(seal)) save(seal, commit);
      for (const fixId of fixes) {
        acceptedFixes.set(fixId, { editor: decision.editor, round: "r" + n });
      }
      previous = {
        fixes,
        editor: decision.editor,
        commit,
        stage,
        impact,
      };
      skeletonClearedId = null;
      current = next;
      continue;
    }
    ok(!decision.next);
    if (stage === "skeleton") {
      if (!existsSync(seal)) save(seal, commit);
      skeletonClearedId = id;
      continue;
    }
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
    const completionLedger = {
      round: "r" + n,
      hashes,
      roles: {},
      retests: {},
    };
    for (const role of ["codex", "claude", "antigravity"]) {
      const info = roster[role];
      const assigned = reports.filter((r) => r.role === role);
      same(assigned.length, assignments[role].length + 1);
      const coveredIds = [...new Set(assigned.flatMap((r) => r.ids))].sort();
      const coveredBlocks = [
        ...new Set(assigned.flatMap((r) => r.blocks)),
      ].sort();
      same(coveredIds, allEntityIds);
      same(coveredBlocks, allBlockIds);
      ok(assigned.some((r) => r.chapter === "skeleton"));
      ok(assigned.some((r) => r.chapter === "cross"));
      completionLedger.roles[role] = {
        tasks: assigned.length,
        entitiesCovered: coveredIds.length,
        blocksCovered: coveredBlocks.length,
        skeletonChecked: true,
        crossLightChecked: true,
      };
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
    for (const [fixId, meta] of acceptedFixes) {
      const byRole = retestHistory.get(fixId);
      ok(byRole, "採用指摘の再検査記録がありません: " + fixId);
      completionLedger.retests[fixId] = {};
      for (const role of ["codex", "claude", "antigravity"]) {
        const rec = byRole.get(role);
        ok(
          rec && rec.passed === true && rec.session !== meta.editor,
          "独立再検査が未合格です: " + fixId + " " + role,
        );
        completionLedger.retests[fixId][role] = {
          round: rec.round,
          chapter: rec.chapter,
          session: rec.session,
          passed: rec.passed,
        };
      }
    }
    save(round + "/completion-ledger.json", completionLedger);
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
      collect(dir, seed, blocks, previous, assignments, {
        skeletonCleared,
      }).signature,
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
