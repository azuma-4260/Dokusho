import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("架空の二章を中断、再開、修正し、検証した版だけを渡す", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "structure-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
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
      [fileURLToPath(new URL("run.mjs", import.meta.url)), "架空"],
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
  const images = map.map((row, i) => ({
    ...row,
    separator_before: i ? "\n\n" : "",
    start: row.start + 2 * i,
    end: row.end + 2 * i,
  }));
  const wrapped = {
    unit: "Unicode code point",
    origin: 0,
    end_exclusive: true,
    images,
  };
  put("OCR/source-map.json", wrapped);
  put("OCR/text.txt", texts.join("\n\n"));
  run(1, /\/map\.json/);
  put("map.json", {
    id: "wrapped",
    version: 1,
    chapters: images.map(({ start }, i) => ({ id: "c" + i, parts: [{ start }] })),
  });
  run(1, /c0/);
  const second = JSON.parse(
    readFileSync(join(base, "work/wrapped/v1/locations.jsonl"), "utf8")
      .trim().split("\n")[1],
  );
  assert.equal(second.start, texts[0].length + 2);
  assert.deepEqual(second.images, ["2.png"]);
  put("OCR/text.txt", texts.join("\nX"));
  run(1, /source-map/);
  images[1].separator_before = "\nX";
  put("OCR/source-map.json", wrapped);
  run(1, /source-map/);
  put("OCR/text.txt", texts.join(""));
  put("OCR/source-map.json", map);
  put("map.json", {
    id: "demo",
    version: 1,
    chapters: map.map(({ start }, i) => ({ id: "c" + i, parts: [{ start }] })),
  });
  run(1, /c0/);
  const locations = readFileSync(join(base, work, "locations.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(locations[1], {
    block: "c1.s01.p01.b01",
    start: texts[0].length,
    end: texts.join("").length,
    images: ["2.png"],
  });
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
  assert.equal(get(work + "/handoff.json").ready, true);
  assert.equal(get(work + "/book.json").edges[0].origin, "interpretation");
  const before = get(work + "/manifest.json");
  run(0, /handoff/);
  assert.deepEqual(get(work + "/manifest.json"), before);
  save("merge", {
    ...merge,
    input: get(work + "/merge.json").input,
    edges: [...merge.edges, ...merge.edges],
  });
  run(1, /重複/);
  put(work + "/merge.json", {
    ...get(work + "/merge.json"),
    edges: merge.edges,
  });
  const chapter = get(work + "/c1.json");
  chapter.sources[0].quote = "青い種ではない";
  put(work + "/c1.json", chapter);
  run(1, /merge/);
  assert.equal(get(work + "/handoff.json").ready, false);
  save("merge", merge);
  run(1, /validate/);
  assert.deepEqual(
    get(work + "/manifest.json").stages["chapters/c0.json"],
    before.stages["chapters/c0.json"],
  );
  const path = "OCR/checked/" + map[1].sha256 + ".json";
  put(path, { ...get(path), notes: ["図あり"] });
  run(1, /c1/);
  assert.deepEqual(Object.keys(get(work + "/pending.json")), ["c1"]);
  put(path, { ...get(path), unresolved: ["?"] });
  run(1, /checked/);
  put("OCR/source-map.json", map.slice(1));
  run(1, /source-map/);
  symlinkSync(cwd, join(base, "work/link"));
  run(1, /リンク/);
  git("add", "-f", "books/20261216_架空/map.json");
  run(1, /Git/);
});

test("Unit 4: --blocks-only で段落生成のみ正常停止し、map.json の暫定骨格を検証・循環なしで章ハッシュに反映し verify() と整合する", async (t) => {
  const { locate, verify } = await import("../../book-review/scripts/input.mjs");
  const cwd = mkdtempSync(join(tmpdir(), "structure-skeleton-"));
  const originalCwd = process.cwd();
  t.after(() => {
    process.chdir(originalCwd);
    rmSync(cwd, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(join(cwd, ".gitignore"), "/books/\n");
  const base = join(cwd, "books/20261216_骨格");
  const work = "work/skel/v1";
  const put = (name, value) =>
    writeFileSync(
      join(base, name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const get = (name) => JSON.parse(readFileSync(join(base, name), "utf8"));
  for (const dir of ["PNG", "OCR/checked"])
    mkdirSync(join(base, dir), { recursive: true });
  const run = (status, pattern, ...extra) => {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("run.mjs", import.meta.url)), "骨格", ...extra],
      { cwd, encoding: "utf8" },
    );
    assert.equal(r.status, status, r.stderr + r.stdout);
    assert.match(r.stdout + r.stderr, pattern);
  };
  const texts = ["青い種は寒さに強い。", "寒い畑には青い種をまく。"];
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
  const baseMap = {
    id: "skel",
    version: 1,
    chapters: map.map(({ start }, i) => ({ id: "c" + i, parts: [{ start }] })),
  };
  put("map.json", baseMap);

  run(0, /段落生成完了/, "--blocks-only");
  assert.equal(get(work + "/manifest.json").complete, false);
  const locLines = readFileSync(join(base, work, "locations.jsonl"), "utf8")
    .trim()
    .split("\n");
  assert.equal(locLines.length, 2);

  const badSkeleton = {
    roots: [
      {
        id: "r0",
        title: "耐寒性",
        text: "青い種は寒さに強い。",
        chapters: ["c0"],
        blocks: ["c0.s99.p99.b99"],
      },
    ],
    terms: [{ name: "青い種", chapters: ["c0", "c1"], usage: "耐寒品種" }],
    chapters: [
      { id: "c0", role: "特性提示", roots: ["r0"] },
      { id: "c1", role: "適用", roots: [] },
    ],
  };
  put("map.json", { ...baseMap, skeleton: badSkeleton });
  run(1, /骨格/);

  const goodSkeleton = {
    roots: [
      {
        id: "r0",
        title: "耐寒性",
        text: "青い種は寒さに強い。",
        chapters: ["c0"],
        blocks: ["c0.s01.p01.b01"],
      },
      {
        id: "r1",
        title: "寒冷地栽培",
        text: "寒い畑には青い種をまく。",
        chapters: ["c1"],
        blocks: ["c1.s01.p01.b01"],
      },
    ],
    terms: [{ name: "青い種", chapters: ["c0", "c1"], usage: "耐寒品種" }],
    chapters: [
      { id: "c0", role: "特性提示", roots: ["r0"] },
      { id: "c1", role: "適用", roots: ["r1"] },
    ],
  };
  put("map.json", { ...baseMap, skeleton: goodSkeleton });
  run(1, /c0/);
  const pending1 = get(work + "/pending.json");

  const updatedSkeleton = structuredClone(goodSkeleton);
  updatedSkeleton.roots[0].text = "青い種は厳冬でも強い。";
  updatedSkeleton.terms[0].usage = "厳冬耐性品種";
  put("map.json", { ...baseMap, skeleton: updatedSkeleton });
  run(1, /c0/);
  const pending2 = get(work + "/pending.json");
  assert.notEqual(pending1.c0, pending2.c0);
  assert.equal(pending1.c1, pending2.c1);

  const save = (file, data) =>
    put(work + "/" + file + ".json", {
      input: get(work + "/pending.json")[file],
      ...data,
    });
  for (const [i, text] of texts.entries()) {
    const block = "c" + i + ".s01.p01.b01";
    save("c" + i, {
      claims: [
        {
          id: "n" + i,
          text,
          title: "種" + i,
          origin: "explicit",
          children: [],
          refs: ["s" + i],
        },
      ],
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
          quote: text,
        },
      ],
      coverage: [{ block, status: "採用", ids: ["n" + i] }],
    });
  }
  run(1, /merge/);
  save("merge", {
    book: {
      id: "skel",
      version: 1,
      title: "骨格",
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
        origin: "explicit",
        reason: "寒さに備える",
        refs: ["s0", "s1"],
      },
    ],
    unresolved: [],
    previous: [],
  });
  run(0, /handoff/);
  process.chdir(cwd);
  const verified = verify(locate("骨格"));
  assert.match(verified.fingerprint, /^[a-f0-9]{64}$/);
  const tampered = structuredClone(updatedSkeleton);
  tampered.roots[0].blocks = ["c0.s99.p99.b99"];
  put("map.json", { ...baseMap, skeleton: tampered });
  assert.throws(() => verify(locate("骨格")));
});
