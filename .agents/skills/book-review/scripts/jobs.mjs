import { ok, deepStrictEqual as same } from "node:assert";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { digest, hash } from "./plan.mjs";

export const read = (file) => JSON.parse(readFileSync(file, "utf8"));
export function save(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
  });
  renameSync(file + ".tmp", file);
}
export const sum = (file) => hash(readFileSync(file));
export const text = (s) => typeof s === "string" && s.trim().length > 0;
export function fields(row, names) {
  for (const name of names.split(" ")) ok(text(row[name]));
}
const roles = ["codex", "claude", "antigravity", "reader"];
const four = (a) => Array.isArray(a) && a.length === 4 && a.every(text);
function uncheckedIds(list) {
  ok(Array.isArray(list));
  const ids = [];
  for (const entry of list) {
    if (text(entry)) ids.push(entry);
    else {
      ok(entry && typeof entry === "object" && !Array.isArray(entry));
      fields(entry, "id reason");
      ids.push(entry.id);
    }
  }
  return ids;
}
export function collect(
  dir,
  seed,
  blocks,
  previous,
  assignments,
  options = {},
) {
  const blockRawMap = new Map(blocks.map((b) => [b.block, b.raw]));
  const tasks = [],
    findings = [],
    sessions = new Map(),
    models = new Map();
  const initial = {},
    seen = new Set(),
    reports = [],
    retestRecords = [];
  let waiting = false;
  function task(role, chapter, key, items, recheckFixes = null) {
    const input = digest([seed, role, chapter, key]);
    const file = role + "/" + chapter + "-" + input + ".json";
    const path = dir + "/" + file;
    const job = { role, chapter, input, file, ...items };
    if (recheckFixes && recheckFixes.length) job.recheck = recheckFixes;
    tasks.push(job);
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) return;
    const data = readFileSync(path);
    const row = JSON.parse(data.toString());
    if (row.completed !== true) return;
    same(row.input, input);
    fields(row, "session model cli version proof summary");
    if (row.effort !== undefined) ok(text(row.effort));
    ok(!/^(unknown|不明|未確認)$/i.test(row.model));
    if (
      role !== "reader" &&
      role !== "reading" &&
      row.cli !== (role === "extract" ? "codex" : role)
    ) {
      fields(row, "unavailable consent");
    }
    ok(!sessions.has(row.session));
    sessions.set(row.session, file);
    models.set(row.model, [
      ...new Set([...(models.get(row.model) ?? []), role + "@" + row.cli]),
    ]);
    const seal = path + ".sha256.json";
    const output = hash(data);
    if (existsSync(seal)) same(read(seal).output, output);
    const expectedBlocks = items.blocks.slice().sort();
    const expectedIds = items.ids.slice().sort();
    const expectedScopeHash = digest([expectedIds, expectedBlocks]);
    if (row.blocks !== undefined) same(row.blocks.slice().sort(), expectedBlocks);
    if (row.ids !== undefined) same(row.ids.slice().sort(), expectedIds);
    if (row.blocks === undefined || row.ids === undefined) {
      same(row.scopeHash, expectedScopeHash);
    } else if (row.scopeHash !== undefined) {
      same(row.scopeHash, expectedScopeHash);
    }
    let taskWaiting = false;
    if (role === "reading") ok(four(row.answers));
    else if (role === "extract") {
      for (const b of items.blocks) ok(text(row.claims[b]));
    } else {
      same(row.sourceChecked, true);
      same(row.mainArgumentsChecked, true);
      const pendingUnchecked = uncheckedIds(row.unchecked);
      if (pendingUnchecked.length) {
        waiting = true;
        taskWaiting = true;
      }
      ok(Array.isArray(row.findings));
      if (role === "reader") {
        ok(
          row.grades.indexOf("原著に例なし") === -1 ||
            row.grades.every((g, i) => g !== "原著に例なし" || i === 2),
        );
        ok(
          four(row.grades) &&
            row.grades.every((x) =>
              ["正確", "部分的", "欠落", "原著に例なし", "未確認"].includes(x),
            ),
        );
        ok(Number.isSafeInteger(row.misattributed) && row.misattributed >= 0);
        if (row.grades.includes("未確認")) {
          waiting = true;
          taskWaiting = true;
        }
        if (
          row.grades.some((x) => ["部分的", "欠落"].includes(x)) ||
          row.misattributed
        )
          ok(row.findings.length);
      }
      for (const f of row.findings) {
        fields(f, "id severity target finding evidence fix retest");
        ok(["critical", "major", "minor"].includes(f.severity));
        ok(!seen.has(f.id));
        seen.add(f.id);
        ok(
          Array.isArray(f.blocks) &&
            f.blocks.length &&
            f.blocks.every((b) => blockRawMap.has(b)),
        );
        findings.push({
          ...f,
          role,
          chapter,
          model: row.model,
          session: row.session,
        });
      }
      const watchItems = items.watchItems ?? [];
      if (watchItems.length) {
        ok(Array.isArray(row.checks));
        same(
          row.checks.map((c) => c.id).sort(),
          watchItems.slice().sort(),
        );
        for (const check of row.checks) {
          fields(check, "id note");
          ok(["ok", "issue", "unchecked"].includes(check.verdict));
          if (check.verdict === "unchecked") {
            ok(pendingUnchecked.includes(check.id));
            waiting = true;
            taskWaiting = true;
          } else {
            ok(text(check.block) && blockRawMap.has(check.block));
            ok(
              Array.isArray(check.quoteRange) && check.quoteRange.length === 2,
            );
            const [start, end] = check.quoteRange;
            ok(
              Number.isSafeInteger(start) &&
                Number.isSafeInteger(end) &&
                start >= 0 &&
                start < end,
            );
            const raw = blockRawMap.get(check.block);
            ok(end <= raw.length && text(raw.slice(start, end)));
            if (check.quote !== undefined)
              same(raw.slice(start, end), check.quote);
            if (check.verdict === "issue") {
              ok(
                row.findings.some(
                  (f) =>
                    f.target === check.id || f.blocks.includes(check.block),
                ),
              );
            }
          }
        }
      }
      if (job.recheck) {
        ok(row.session !== previous.editor);
        ok(Array.isArray(row.retests));
        same(row.retests.map((r) => r.id).sort(), [...job.recheck].sort());
        for (const check of row.retests) {
          fields(check, "method result");
          ok(typeof check.passed === "boolean");
          retestRecords.push({
            id: check.id,
            role,
            chapter,
            session: row.session,
            method: check.method,
            result: check.result,
            passed: check.passed,
          });
          if (!check.passed) {
            waiting = true;
            taskWaiting = true;
          }
        }
      }
      reports.push({ ...row, chapter, role });
    }
    if (!taskWaiting && !existsSync(seal))
      save(seal, { output, acceptedAt: new Date().toISOString() });
    job.output = output;
    if (taskWaiting) job.waiting = true;
    return output;
  }
  const pending = () => tasks.filter((j) => !j.output);
  function result(phase, stage) {
    const index = {
      phase,
      stage,
      tasks,
      missing: pending().map((j) => j.file),
      models: Object.fromEntries(models),
    };
    save(dir + "/progress.json", index);
    return {
      sessions,
      phase,
      stage,
      count: tasks.length,
      done: tasks.length - pending().length,
      findings,
      reports,
      retestRecords,
      signature: digest(index),
    };
  }
  function verifyRechecks(fixes) {
    if (!fixes?.length) return;
    for (const fixId of fixes) {
      for (const role of ["codex", "claude", "antigravity"]) {
        const matched = retestRecords.filter(
          (r) => r.id === fixId && r.role === role,
        );
        ok(matched.length > 0);
        if (matched.some((r) => !r.passed)) waiting = true;
      }
    }
  }

  const extractOutputs = {};
  for (const item of assignments.extract) {
    const a = task("extract", item.chapter, item.blocks, {
      stage: "extract",
      chapters: item.chapters,
      blocks: item.blocks,
      ids: [],
    });
    extractOutputs[item.chapter] = a;
    initial[item.chapter] = [a];
  }
  if (pending().length) return result("機械検証済み・独立レビュー実施中", "extract");

  const recheckInSkeleton = Boolean(
    previous?.fixes?.length &&
      (previous.stage === "skeleton" ||
        (previous.impact.skeletonAffected &&
          !previous.impact.crossAffected &&
          !previous.impact.affectedGroups.length)),
  );
  const recheckInCross = Boolean(
    previous?.fixes?.length &&
      !recheckInSkeleton &&
      previous.impact.crossAffected,
  );
  const recheckInGroups = Boolean(
    previous?.fixes?.length && !recheckInSkeleton && !recheckInCross,
  );

  const skReadItem = assignments.skeleton.reading;
  const skReadOut = task("reading", skReadItem.chapter, skReadItem.key, {
    stage: "skeleton",
    chapters: skReadItem.chapters,
    blocks: [],
    ids: skReadItem.ids,
  });
  if (pending().length) return result("独立レビュー実施中", "skeleton");

  for (const role of roles) {
    const skItem = assignments.skeleton[role];
    const prior = role === "reader" ? [skReadOut] : extractOutputs;
    const recheckFixes =
      recheckInSkeleton && role !== "reader" ? previous.fixes : null;
    const bump =
      previous &&
      (previous.stage === "skeleton" || previous.impact.skeletonAffected)
        ? previous.commit
        : null;
    task(
      role,
      skItem.chapter,
      [skItem.key, prior, recheckFixes ? previous : bump],
      skItem,
      recheckFixes,
    );
  }
  if (pending().length) return result("独立レビュー実施中", "skeleton");

  const skeletonBlocker = findings.some(
    (f) =>
      f.chapter === "skeleton" &&
      (f.severity === "critical" || f.severity === "major"),
  );
  if (skeletonBlocker && !options.skeletonCleared) {
    if (recheckInSkeleton) verifyRechecks(previous.fixes);
    return result(waiting ? "未解決事項による保留" : "統合", "skeleton");
  }

  for (const readItem of assignments.reading) {
    const r = task("reading", readItem.chapter, readItem.key, {
      stage: "detail",
      chapters: readItem.chapters,
      blocks: [],
      ids: readItem.ids,
    });
    initial[readItem.chapter] = [...initial[readItem.chapter], r];
  }
  if (pending().length) return result("独立レビュー実施中", "reading");

  for (const role of roles) {
    for (const item of assignments[role]) {
      const isCross = item.chapter === "cross";
      const prior = isCross ? initial : initial[item.chapter];
      const groupAffected = Boolean(
        previous?.impact.affectedGroups.includes(item.chapter),
      );
      const crossAffected = Boolean(previous?.impact.crossAffected);
      const recheckFixes =
        role === "reader"
          ? null
          : isCross && recheckInCross
            ? previous.fixes
            : !isCross && recheckInGroups && groupAffected
              ? previous.fixes
              : null;
      const bump =
        !isCross && groupAffected
          ? previous.commit
          : isCross && crossAffected
            ? previous.commit
            : null;
      task(
        role,
        item.chapter,
        [item.key, prior, recheckFixes ? previous : bump],
        item,
        recheckFixes,
      );
    }
  }
  if (pending().length) return result("独立レビュー実施中", "detail");
  if (previous?.fixes?.length) verifyRechecks(previous.fixes);
  return result(waiting ? "未解決事項による保留" : "統合", "detail");
}
