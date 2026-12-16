import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "structure-"));
  const git = (...args) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(join(cwd, ".gitignore"), "/books/\n");
  const base = join(cwd, "books/20261216_架空");
  const work = "work/demo/v1";
  const put = (name, value) =>
    writeFileSync(
      join(base, name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const get = (name) => JSON.parse(readFileSync(join(base, name), "utf8"));
  for (const dir of ["PNG", "OCR/checked"])
    mkdirSync(join(base, dir), { recursive: true });
  const run = (status, pattern) => {
    const r = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../../book-structure/scripts/run.mjs", import.meta.url),
        ),
        "架空",
      ],
      { cwd, encoding: "utf8" },
    );
    assert.equal(r.status, status, r.stderr);
    assert.match(r.stdout + r.stderr, pattern);
    assert.doesNotMatch(r.stdout + r.stderr, /青い種/);
  };
  const texts = ["青い種は\n寒さに強い。", "寒い畑には青い種をまく。"];
  const map = texts.map((text, i) => {
    const source = i + 1 + ".png";
    put("PNG/" + source, source);
    const sha256 = createHash("sha256").update(source).digest("hex");
    put("OCR/checked/" + sha256 + ".json", {
      source,
      sha256,
      text,
      notes: [],
      corrections: [],
      unresolved: [],
      status: "checked",
    });
    const start = i ? texts[0].length : 0;
    return { source, sha256, start, end: start + text.length };
  });
  put("OCR/text.txt", texts.join(""));
  put("OCR/source-map.json", map);
  put("map.json", {
    id: "demo",
    version: 1,
    chapters: map.map(({ start }, i) => ({ id: "c" + i, parts: [{ start }] })),
  });
  run(1, /c0/);
  const save = (file, data) =>
    put(work + "/" + file + ".json", {
      input: get(work + "/pending.json")[file],
      ...data,
    });
  const nodes = texts.map((text, i) => ({
    id: "n" + i,
    text,
    title: "種",
    origin: "explicit",
    children: [],
    refs: ["s" + i],
  }));
  for (const [i, node] of nodes.entries()) {
    const block = "c" + i + ".s01.p01.b01";
    save("c" + i, {
      claims: [node],
      relations: [],
      terms: [],
      issues: [],
      unresolved: [],
      sources: [
        {
          id: "s" + i,
          chapter: "章なし",
          section: "節なし",
          page: null,
          block,
          quote: node.text,
        },
      ],
      coverage: [{ block, status: "採用", ids: [node.id] }],
    });
  }
  run(1, /merge/);
  const merge = {
    book: {
      id: "demo",
      version: 1,
      title: "架空",
      author: "架空",
      edition: "初版",
      categories: ["農業"],
      overview: "種",
      thesis: "種",
      fictional: true,
      cover: null,
    },
    roots: ["n0", "n1"],
    edges: [
      {
        id: "e",
        scope: "root",
        kind: "手段",
        parents: ["n0"],
        target: "n1",
        origin: "interpretation",
        reason: "寒さに備える",
        refs: ["s0", "s1"],
      },
    ],
    unresolved: [],
    previous: [],
  };
  save("merge", merge);
  run(0, /handoff/);
  return cwd;
}
