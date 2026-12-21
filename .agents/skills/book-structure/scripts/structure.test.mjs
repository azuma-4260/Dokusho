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

test("最適化パイプライン: --scan/--map/--pack/--draft/--pack-merge/--merge/--reading/--estimate が完結し verify() と新版自動previousに整合する", async (t) => {
  const { locate, verify } = await import("../../book-review/scripts/input.mjs");
  const cwd = mkdtempSync(join(tmpdir(), "structure-opt-"));
  const originalCwd = process.cwd();
  t.after(() => {
    process.chdir(originalCwd);
    rmSync(cwd, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(join(cwd, ".gitignore"), "/books/\n");
  const base = join(cwd, "books/20261221_最適化架空");
  const put = (name, value) =>
    writeFileSync(
      join(base, name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const get = (name) => JSON.parse(readFileSync(join(base, name), "utf8"));
  for (const dir of ["PNG", "OCR/checked"])
    mkdirSync(join(base, dir), { recursive: true });

  const runCli = (args, stdin) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("run.mjs", import.meta.url)), "最適化架空", ...args],
      { cwd, encoding: "utf8", input: stdin },
    );

  const page1 = "第一章\n青い種は\n寒さに強い。冬でも育つ。\n\n著者の近況についての雑談。";
  const page2 = "第二章\n青い種は寒さに強い。\n\n北の畑に青い種をまく。";
  const pageTexts = [page1, page2];
  let cursor = 0;
  const images = pageTexts.map((text, i) => {
    const source = `${i + 1}.png`;
    put(`PNG/${source}`, source);
    const sha256 = createHash("sha256").update(source).digest("hex");
    put(`OCR/checked/${sha256}.json`, {
      source,
      sha256,
      text,
      notes: i === 0 ? ["[図1] 発芽温度表"] : [],
      corrections: [],
      unresolved: [],
      status: "checked",
    });
    const separator_before = i ? "\n\n" : "";
    cursor += separator_before.length;
    const start = cursor;
    cursor += [...text].length;
    return { source, sha256, start, end: cursor, separator_before };
  });
  put("OCR/text.txt", pageTexts.join("\n\n"));
  put("OCR/source-map.json", {
    unit: "Unicode code point",
    origin: 0,
    end_exclusive: true,
    images,
  });

  // 1. --scan writes scan.txt without leaking book text to stdout
  const scanRes = runCli(["--scan"]);
  assert.equal(scanRes.status, 0, scanRes.stderr);
  assert.doesNotMatch(scanRes.stdout + scanRes.stderr, /青い種/);
  const scanFile = readFileSync(join(base, "work/scan.txt"), "utf8");
  assert.match(scanFile, /notes:1/);
  const scanNotesRes = runCli(["--scan", "--notes"]);
  assert.equal(scanNotesRes.status, 0, scanNotesRes.stderr);
  assert.match(readFileSync(join(base, "work/scan.txt"), "utf8"), /\[図1\] 発芽温度表/);

  // 2. --map builds map.json from image specs and generates blocks/locations
  const mapSpec = {
    id: "opt",
    version: 1,
    chapters: [
      { id: "c01", title: "第一章", parts: [{ image: 1, section: "序", page: "1" }] },
      { id: "c02", title: "第二章", parts: [{ image: 2, section: "実践", page: "2" }], context: ["c01"] },
    ],
  };
  const mapRes = runCli(["--map"], JSON.stringify(mapSpec));
  assert.equal(mapRes.status, 0, mapRes.stderr);
  assert.doesNotMatch(mapRes.stdout + mapRes.stderr, /青い種/);
  assert.equal(get("map.json").chapters[1].parts[0].start, images[1].start);

  // 3. --pack generates compact chapter packets
  const packRes = runCli(["--pack"]);
  assert.equal(packRes.status, 0, packRes.stderr);
  assert.doesNotMatch(packRes.stdout + packRes.stderr, /青い種/);
  const workV1 = "work/opt/v1";
  const pkt1 = readFileSync(join(base, workV1, "packets/c01.txt"), "utf8");
  assert.match(pkt1, /\[図1\] 発芽温度表/);
  assert.match(pkt1, /B1:/);
  assert.match(pkt1, /B2:/);

  // 4. --draft compiles compact drafts (auto sources, auto coverage, auto input hash)
  const draft1Res = runCli(
    ["--draft", "c01"],
    JSON.stringify({
      claims: [
        { id: "c01a", title: "耐寒性", text: "青い種は寒さに強い。", origin: "explicit", refs: ["B1:1"] },
      ],
      unresolved: ["q1"],
      coverage: [{ block: "B2", status: "余談", why: "近況の雑談" }],
    }),
  );
  assert.equal(draft1Res.status, 0, draft1Res.stderr);
  assert.doesNotMatch(draft1Res.stdout + draft1Res.stderr, /青い種/);

  const draft2Res = runCli(
    ["--draft", "c02"],
    JSON.stringify({
      claims: [
        { id: "c02a", title: "耐寒性再掲", text: "青い種は寒さに強い。", origin: "explicit", refs: ["B1"] },
        { id: "c02b", title: "寒冷地播種", text: "北の畑に青い種をまく。", origin: "explicit", refs: ["B2"] },
      ],
      relations: [
        {
          id: "c02r1",
          scope: "root",
          kind: "手段",
          parents: ["c02a"],
          target: "c02b",
          origin: "synthesis",
          reason: "耐寒性があるため北の畑で育つ。",
          refs: ["B1", "B2"],
        },
      ],
    }),
  );
  assert.equal(draft2Res.status, 0, draft2Res.stderr);

  // 5. --pack-merge builds compact merge digest
  const packMergeRes = runCli(["--pack-merge"]);
  assert.equal(packMergeRes.status, 0, packMergeRes.stderr);
  assert.doesNotMatch(packMergeRes.stdout + packMergeRes.stderr, /青い種/);
  const mergePkt = readFileSync(join(base, workV1, "packets/merge.txt"), "utf8");
  assert.match(mergePkt, /q1/);

  // 6. --merge applies aliases mechanically (rewriting c02r1 & c02 coverage!), assembles & validates!
  const mergeRes = runCli(
    ["--merge"],
    JSON.stringify({
      book: {
        title: "最適化架空",
        author: "著者",
        edition: "初版",
        categories: ["農業"],
        overview: "耐寒種の栽培",
        thesis: "青い種は北の畑に適する",
        fictional: true,
        cover: null,
      },
      roots: ["c01a", "c02b"],
      aliases: { c02a: "c01a" },
      resolutions: { c01: { q1: "c02.s01.p01.b02で確認" } },
      issues: [
        {
          id: "i1",
          targets: ["c02b"],
          kind: "批判",
          text: "土壌条件が未検討",
          refs: ["c02.s01.p01.b02"],
        },
      ],
    }),
  );
  assert.equal(mergeRes.status, 0, mergeRes.stderr);
  assert.match(mergeRes.stdout, /handoff/);
  assert.doesNotMatch(mergeRes.stdout + mergeRes.stderr, /青い種/);

  // Downstream book-review verify() passes 100%!
  process.chdir(cwd);
  const v1Verified = verify(locate("最適化架空"));
  assert.match(v1Verified.fingerprint, /^[a-f0-9]{64}$/);
  process.chdir(originalCwd);

  // 7. --reading hides 批判 issues and strips source quotes
  const readingRes = runCli(["--reading"]);
  assert.equal(readingRes.status, 0, readingRes.stderr);
  assert.doesNotMatch(readingRes.stdout + readingRes.stderr, /青い種/);
  const readingTxt = readFileSync(join(base, workV1, "packets/reading.txt"), "utf8");
  assert.doesNotMatch(readingTxt, /土壌条件が未検討/);
  assert.match(readingTxt, /耐寒性/);

  // 8. --estimate returns non-leaking numeric comparison JSON
  const estRes = runCli(["--estimate"]);
  assert.equal(estRes.status, 0, estRes.stderr);
  assert.doesNotMatch(estRes.stdout + estRes.stderr, /青い種/);
  const est = JSON.parse(estRes.stdout);
  assert.ok(est.input.optimizedBytes < est.input.legacyBytes);
  assert.ok(est.output.optimizedBytes < est.output.legacyBytes);

  // 9. v2 update automatically generates previous from v1/book.json
  const mapV2 = { ...get("map.json"), version: 2 };
  put("map.json", mapV2);
  assert.equal(runCli(["--blocks-only"]).status, 0);
  assert.equal(
    runCli(
      ["--draft", "c01"],
      JSON.stringify({
        claims: [
          { id: "c01a", title: "耐寒性", text: "青い種は寒さに強い。", origin: "explicit", refs: ["B1:1"] },
        ],
        coverage: [{ block: "B2", status: "余談", why: "近況の雑談" }],
      }),
    ).status,
    0,
  );
  assert.equal(
    runCli(
      ["--draft", "c02"],
      JSON.stringify({
        claims: [
          { id: "c02a", title: "耐寒性再掲", text: "青い種は寒さに強い。", origin: "explicit", refs: ["B1"] },
          { id: "c02b", title: "寒冷地播種", text: "北の畑に青い種をまく。", origin: "explicit", refs: ["B2"] },
        ],
        relations: [
          {
            id: "c02r1",
            scope: "root",
            kind: "手段",
            parents: ["c02a"],
            target: "c02b",
            origin: "synthesis",
            reason: "耐寒性があるため北の畑で育つ。",
            refs: ["B1", "B2"],
          },
        ],
      }),
    ).status,
    0,
  );
  const mergeV2Res = runCli(
    ["--merge"],
    JSON.stringify({
      book: {
        title: "最適化架空",
        author: "著者",
        edition: "初版",
        categories: ["農業"],
        overview: "耐寒種の栽培",
        thesis: "青い種は北の畑に適する",
        fictional: true,
        cover: null,
      },
      roots: ["c01a", "c02b"],
      aliases: { c02a: "c01a" },
      previousOverrides: [
        { oldId: "i1", candidates: [], decision: "削除", reason: "v2で批判整理" },
      ],
    }),
  );
  assert.equal(mergeV2Res.status, 0, mergeV2Res.stderr);
  const v2Merge = get("work/opt/v2/merge.json");
  assert.ok(v2Merge.previous.length >= 6);
  process.chdir(cwd);
  const v2Verified = verify(locate("最適化架空"));
  assert.match(v2Verified.fingerprint, /^[a-f0-9]{64}$/);
});

test("境界保証: 段落0件の空章を拒否し、--draft/--merge --no-run 更新時は ready を false に戻す", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "structure-boundary-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(join(cwd, ".gitignore"), "/books/\n");
  const base = join(cwd, "books/20261221_境界確認");
  const put = (name, value) =>
    writeFileSync(
      join(base, name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  const get = (name) => JSON.parse(readFileSync(join(base, name), "utf8"));
  for (const dir of ["PNG", "OCR/checked"])
    mkdirSync(join(base, dir), { recursive: true });

  const runCli = (args, stdin) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("run.mjs", import.meta.url)), "境界確認", ...args],
      { cwd, encoding: "utf8", input: stdin },
    );

  const page1 = "青い種は寒さに強い。";
  const page2 = "寒い畑には青い種をまく。";
  const images = [page1, page2].map((text, i) => {
    const source = `${i + 1}.png`;
    put(`PNG/${source}`, source);
    const sha256 = createHash("sha256").update(source).digest("hex");
    put(`OCR/checked/${sha256}.json`, {
      source,
      sha256,
      text,
      notes: [],
      corrections: [],
      unresolved: [],
      status: "checked",
    });
    const separator_before = i ? "\n\n" : "";
    const start = i ? [...page1].length + 2 : 0;
    return {
      source,
      sha256,
      start,
      end: start + [...text].length,
      separator_before,
    };
  });
  put("OCR/text.txt", `${page1}\n\n${page2}`);
  put("OCR/source-map.json", {
    unit: "Unicode code point",
    origin: 0,
    end_exclusive: true,
    images,
  });

  put("map.json", {
    id: "emptytest",
    version: 1,
    chapters: [
      { id: "c01", title: "第一章", parts: [{ start: 0 }] },
      { id: "c02", title: "空章", parts: [{ start: [...page1].length }] },
      { id: "c03", title: "第二章", parts: [{ start: images[1].start }] },
    ],
  });
  const emptyBlocksRes = runCli(["--blocks-only"]);
  assert.notEqual(emptyBlocksRes.status, 0);
  assert.match(emptyBlocksRes.stderr + emptyBlocksRes.stdout, /段落|c02/);

  put("map.json", {
    id: "readytest",
    version: 1,
    chapters: [
      { id: "c01", title: "第一章", parts: [{ start: 0 }] },
      { id: "c02", title: "第二章", parts: [{ start: images[1].start }] },
    ],
  });
  assert.equal(runCli(["--blocks-only"]).status, 0);
  assert.equal(
    runCli(
      ["--draft", "c01"],
      JSON.stringify({
        claims: [
          { id: "n1", title: "耐寒", text: "青い種は寒さに強い。", origin: "explicit", refs: ["B1"] },
        ],
      }),
    ).status,
    0,
  );
  assert.equal(
    runCli(
      ["--draft", "c02"],
      JSON.stringify({
        claims: [
          { id: "n2", title: "播種", text: "寒い畑には青い種をまく。", origin: "explicit", refs: ["B1"] },
        ],
      }),
    ).status,
    0,
  );
  const mergeBody = {
    book: {
      title: "境界確認",
      author: "著者",
      edition: "初版",
      categories: ["農業"],
      overview: "概要",
      thesis: "中心",
      fictional: true,
      cover: null,
    },
    roots: ["n1", "n2"],
    edges: [
      {
        id: "e1",
        scope: "root",
        kind: "手段",
        parents: ["n1"],
        target: "n2",
        origin: "explicit",
        reason: "寒さに強いからまく。",
        refs: ["c01.s01.p01.b01", "c02.s01.p01.b01"],
      },
    ],
  };
  assert.equal(runCli(["--merge"], JSON.stringify(mergeBody)).status, 0);
  assert.equal(get("structure-status.json").ready, true);
  assert.equal(get("work/readytest/v1/handoff.json").ready, true);

  assert.equal(
    runCli(
      ["--draft", "c01"],
      JSON.stringify({
        claims: [
          { id: "n1", title: "耐寒性改", text: "青い種は寒さに強い。", origin: "explicit", refs: ["B1"] },
        ],
      }),
    ).status,
    0,
  );
  assert.equal(get("structure-status.json").ready, false);
  assert.equal(get("work/readytest/v1/handoff.json").ready, false);

  assert.equal(runCli(["--merge"], JSON.stringify(mergeBody)).status, 0);
  assert.equal(get("structure-status.json").ready, true);
  assert.equal(runCli(["--merge", "--no-run"], JSON.stringify(mergeBody)).status, 0);
  assert.equal(get("structure-status.json").ready, false);
  assert.equal(get("work/readytest/v1/handoff.json").ready, false);
});
