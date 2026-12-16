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
export function collect(
  dir,
  scope,
  seed,
  blocks,
  previous,
  assignments = null,
) {
  const tasks = [],
    findings = [],
    sessions = new Map(),
    models = new Map();
  const initial = {},
    seen = new Set(),
    reports = [];
  let waiting = false;
  function task(role, chapter, key, items) {
    const input = digest([seed, role, chapter, key]);
    const file = role + "/" + chapter + "-" + input + ".json";
    const path = dir + "/" + file;
    const job = { role, chapter, input, file, ...items };
    if (chapter === "cross" && previous) job.recheck = previous.fixes;
    tasks.push(job);
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) return;
    const data = readFileSync(path);
    const row = JSON.parse(data.toString());
    if (row.completed !== true) return;
    same(row.input, input);
    fields(row, "session model cli version proof summary");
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
    same(row.blocks.slice().sort(), items.blocks.slice().sort());
    same(row.ids.slice().sort(), items.ids.slice().sort());
    if (role === "reading") ok(four(row.answers));
    else if (role === "extract") {
      for (const b of items.blocks) ok(text(row.claims[b]));
    } else {
      same(row.sourceChecked, true);
      same(row.mainArgumentsChecked, true);
      same(row.unchecked, []);
      ok(Array.isArray(row.findings));
      if (role === "reader" && chapter !== "cross") {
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
        if (row.grades.includes("未確認")) waiting = true;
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
            f.blocks.every((b) => blocks.has(b)),
        );
        findings.push({
          ...f,
          role,
          chapter,
          model: row.model,
          session: row.session,
        });
      }
      if (previous && chapter === "cross") {
        ok(row.session !== previous.editor);
        same(row.retests.map((r) => r.id).sort(), [...previous.fixes].sort());
        for (const check of row.retests) {
          fields(check, "method result");
          ok(typeof check.passed === "boolean");
          if (!check.passed) waiting = true;
        }
      }
      reports.push({ ...row, chapter, role });
    }
    if (!existsSync(seal))
      save(seal, { output, acceptedAt: new Date().toISOString() });
    job.output = output;
    return output;
  }
  const pending = () => tasks.filter((j) => !j.output);
  function result(phase) {
    const index = {
      phase,
      tasks,
      missing: pending().map((j) => j.file),
      models: Object.fromEntries(models),
    };
    save(dir + "/progress.json", index);
    return {
      sessions,
      phase,
      count: tasks.length,
      done: tasks.length - pending().length,
      findings,
      reports,
      signature: digest(index),
    };
  }
  for (const [chapter, item] of Object.entries(scope)) {
    if (chapter === "cross") continue;
    const a = task("extract", chapter, item.blocks, {
      blocks: item.blocks,
      ids: [],
    });
    const d = task("reading", chapter, item.key, { blocks: [], ids: item.ids });
    initial[chapter] = [a, d];
  }
  if (pending().length) return result("機械検証済み・独立レビュー実施中");
  if (assignments) {
    for (const role of roles) {
      for (const item of assignments[role]) {
        const prior =
          item.chapter === "cross"
            ? initial
            : item.chapters.map((c) => initial[c]);
        task(
          role,
          item.chapter,
          [item.key, prior, item.chapter === "cross" ? previous : null],
          item,
        );
      }
    }
  } else
    for (const [chapter, item] of Object.entries(scope)) {
      for (const role of roles) {
        const prior = chapter === "cross" ? initial : initial[chapter];
        task(
          role,
          chapter,
          [item.key, prior, chapter === "cross" ? previous : null],
          item,
        );
      }
    }
  if (pending().length) return result("独立レビュー実施中");
  return result(waiting ? "未解決事項による保留" : "統合");
}
