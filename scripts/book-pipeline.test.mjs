import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { registerBook } from "../.agents/skills/book-register/scripts/run.mjs";

const OCR_SCRIPT = fileURLToPath(
  new URL("../.agents/skills/book-ocr/scripts/ocr.py", import.meta.url),
);
const STRUCTURE_SCRIPT = fileURLToPath(
  new URL("../.agents/skills/book-structure/scripts/run.mjs", import.meta.url),
);
const REVIEW_WRAPPER = fileURLToPath(
  new URL("./book-review.mjs", import.meta.url),
);
const SCHEMA_SQL = readFileSync(
  fileURLToPath(new URL("../db/schema.sql", import.meta.url)),
  "utf8",
);

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) =>
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

function makeNdl(text) {
  const lines = text
    .split("\n")
    .filter((ln) => ln.trim())
    .map((ln) => ({
      text: ln,
      confidence: 0.95,
      boundingBox: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    }));
  return {
    text,
    layout: {
      contents: [lines],
      imginfo: { img_width: 1000, img_height: 1400 },
    },
  };
}

function makeYomi(paragraphs, { figures = [], tables = [] } = {}) {
  return { paragraphs, figures, tables, words: [] };
}

function installFakeReviewClis(cwd, { emitFindingOnV1 = true } = {}) {
  for (const cli of ["claude", "agy"]) {
    writeFileSync(
      join(cwd, cli),
      `#!${process.execPath}
const fs = require("fs");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("${cli}-1.0");
  process.exit(0);
}
const readPayload = () => {
  if (fs.existsSync("task.json")) {
    const task = JSON.parse(fs.readFileSync("task.json", "utf8"));
    const book = fs.existsSync("book.json")
      ? JSON.parse(fs.readFileSync("book.json", "utf8"))
      : null;
    const files = fs.readdirSync(".").sort();
    return { task, book, files };
  }
  const stdin = fs.readFileSync(0, "utf8");
  const section = (name) => {
    const m = stdin.match(new RegExp("--- " + name + " ---\\\\n([\\\\s\\\\S]*?)(?=\\\\n\\\\n--- |$)"));
    return m ? m[1] : null;
  };
  return {
    task: JSON.parse(section("task.json")),
    book: section("book.json") ? JSON.parse(section("book.json")) : null,
    files: [],
  };
};
const { task, book } = readPayload();
const body = { completed: true, summary: "架空レビュー完了" };
if (task.role === "extract") {
  body.claims = Object.fromEntries(task.blocks.map((b) => [b, "原文から主張を抽出"]));
} else if (task.role === "reading") {
  body.answers = ["中心命題", "前提と理由", "具体例の役割", "疑える推論"];
} else {
  body.sourceChecked = true;
  body.mainArgumentsChecked = true;
  body.unchecked = [];
  body.checks = (task.watchItems || []).map((id) => ({
    id,
    verdict: "ok",
    block: "c01.s01.p01.b01",
    quote: "青い種は",
    note: "原文照合済み",
  }));
  body.findings = [];
  if (
    ${JSON.stringify(emitFindingOnV1)} &&
    task.role === "claude" &&
    book &&
    book.book.version === 1
  ) {
    body.findings.push({
      id: "B-skel-1",
      severity: "major",
      target: "n2",
      blocks: ["c02.s01.p01.b01"],
      finding: "見出しをより明確にする",
      evidence: "寒い畑には青い種をまく。",
      fix: "n2のtitleを寒冷地播種へ更新する",
    });
  }
  if (task.role === "reader") {
    body.grades = ["正確", "正確", "原著に例なし", "正確"];
    body.misattributed = 0;
  }
}
const text = JSON.stringify(body);
if (args.includes("--log-file")) {
  fs.writeFileSync(
    args[args.indexOf("--log-file") + 1],
    'Propagating selected model override to backend: label="fake-agy"',
  );
  console.log(
    JSON.stringify({
      event: "result",
      result: { conversation_id: task.input, status: "SUCCESS", response: text },
    }),
  );
} else {
  console.log(
    JSON.stringify({
      session_id: task.input,
      modelUsage: { "fake-claude": {} },
      result: text,
      is_error: false,
    }),
  );
}
`,
      { mode: 0o700 },
    );
  }
}

test("ocr -> structure -> review(r1修正含む) -> register(v1) -> v2構造化(r1基準) -> review -> register(v2) の全境界が途切れず接続する", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "book-pipeline-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  execFileSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, ".gitignore"), "/books/\n");

  const folder = "20261221_貫通テスト";
  const base = join(cwd, "books", folder);
  const pngDir = join(base, "PNG");
  const ndlDir = join(base, "OCR/dual-v1/ndl");
  const yomiDir = join(base, "OCR/dual-v1/yomi");
  for (const dir of [pngDir, ndlDir, yomiDir]) {
    mkdirSync(dir, { recursive: true });
  }

  const rawPages = [
    [
      "page-01.PNG",
      Buffer.from("png-1"),
      makeNdl("第一章 1\n青い種は寒さに強い。"),
      makeYomi([
        { order: 1, role: "page_header", contents: "第一章 1" },
        { order: 2, role: null, contents: "青い種は寒さに強い。" },
      ]),
    ],
    ["page-02.PNG", Buffer.from("png-2"), makeNdl(""), makeYomi([])],
    [
      "page-03.PNG",
      Buffer.from("png-3"),
      makeNdl("第二章 3\n寒い畑には青い種をまく。"),
      makeYomi([
        { order: 1, role: "page_header", contents: "第二章 3" },
        { order: 2, role: null, contents: "寒い畑には青い種をまく。" },
      ]),
    ],
  ];
  for (const [name, content, ndlData, yomiData] of rawPages) {
    writeFileSync(join(pngDir, name), content);
    const sha = createHash("sha256").update(content).digest("hex");
    writeJson(join(ndlDir, `${sha}.json`), ndlData);
    writeJson(join(yomiDir, `${sha}.json`), yomiData);
  }

  const ocrRes = spawnSync("python3", [OCR_SCRIPT, "貫通テスト"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(ocrRes.status, 0, ocrRes.stdout + ocrRes.stderr);
  assert.equal(
    readFileSync(join(base, "OCR/text.txt"), "utf8"),
    "青い種は寒さに強い。\n\n寒い畑には青い種をまく。",
  );

  const runStructure = (args, stdin) =>
    spawnSync(process.execPath, [STRUCTURE_SCRIPT, "貫通テスト", ...args], {
      cwd,
      encoding: "utf8",
      input: stdin,
    });

  assert.equal(runStructure(["--scan"]).status, 0);
  const mapRes = runStructure(
    ["--map"],
    JSON.stringify({
      id: "pipe",
      version: 1,
      chapters: [
        { id: "c01", title: "第一章", parts: [{ image: 1, section: "序", page: "1" }] },
        { id: "c02", title: "第二章", parts: [{ image: 3, section: "実践", page: "3" }] },
      ],
    }),
  );
  assert.equal(mapRes.status, 0, mapRes.stderr + mapRes.stdout);
  assert.equal(runStructure(["--pack"]).status, 0);
  assert.equal(
    runStructure(
      ["--draft", "c01"],
      JSON.stringify({
        claims: [
          {
            id: "n1",
            title: "耐寒性",
            text: "青い種は寒さに強い。",
            origin: "explicit",
            refs: ["B1"],
          },
        ],
      }),
    ).status,
    0,
  );
  assert.equal(
    runStructure(
      ["--draft", "c02"],
      JSON.stringify({
        claims: [
          {
            id: "n2",
            title: "初期見出し",
            text: "寒い畑には青い種をまく。",
            origin: "explicit",
            refs: ["B1"],
          },
        ],
      }),
    ).status,
    0,
  );
  assert.equal(runStructure(["--pack-merge"]).status, 0);
  const mergeV1Res = runStructure(
    ["--merge"],
    JSON.stringify({
      book: {
        title: "貫通テスト",
        author: "架空著者",
        edition: "初版",
        categories: ["農業"],
        overview: "耐寒種の利用",
        thesis: "青い種は寒い畑に適する",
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
          origin: "interpretation",
          reason: "寒さに強いため寒い畑で育つ。",
          refs: ["c01.s01.p01.b01", "c02.s01.p01.b01"],
        },
      ],
    }),
  );
  assert.equal(mergeV1Res.status, 0, mergeV1Res.stderr + mergeV1Res.stdout);
  assert.equal(runStructure(["--reading"]).status, 0);

  installFakeReviewClis(cwd, { emitFindingOnV1: true });
  const reviewEnv = {
    ...process.env,
    PATH: `${cwd}:${process.env.PATH}`,
  };
  const runReview = (args) =>
    spawnSync(process.execPath, [REVIEW_WRAPPER, "貫通テスト", ...args], {
      cwd,
      encoding: "utf8",
      env: reviewEnv,
    });

  assert.equal(
    runReview(["--init-availability", "--authorize", "claude,agy"]).status,
    0,
  );
  const routeRes = runReview([
    "--route",
    "extract=agy,reading=agy,codex=claude,claude=claude,antigravity=agy,reader=agy",
    "--with-images",
    "--consent",
    "本人が代替に同意",
  ]);
  assert.equal(routeRes.status, 0, routeRes.stdout + routeRes.stderr);

  const triageRes = runReview(["--triage"]);
  assert.equal(triageRes.status, 0, triageRes.stdout + triageRes.stderr);

  const v1Book = readJson(join(base, "work/pipe/v1/book.json"));
  const updatedN2 = {
    ...v1Book.nodes.find((n) => n.id === "n2"),
    title: "寒冷地播種",
  };
  const patchFile = join(cwd, "v1-patch.json");
  writeJson(patchFile, {
    editor: "pipeline-editor-v1",
    rationale: "指摘を採用してn2の見出しを明確化した",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [
      {
        id: "B-skel-1",
        severity: "major",
        action: "accept",
        reason: "原文に即した見出しへ改善",
        diff: "初期見出し -> 寒冷地播種",
        affected: ["n2"],
      },
    ],
    patch: {
      upsert: {
        nodes: [updatedN2],
      },
    },
  });
  const applyRes = runReview(["--apply-decision", patchFile]);
  assert.equal(applyRes.status, 0, applyRes.stdout + applyRes.stderr);
  const applyJson = JSON.parse(applyRes.stdout.trim().split("\n").at(-1));
  assert.equal(applyJson.state, "登録可");
  assert.ok(existsSync(join(base, "review-ready.json")));
  const v1Ready = readJson(join(base, "review-ready.json"));
  assert.match(v1Ready.round, /\/r1$/);

  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(SCHEMA_SQL);
  await db.exec("INSERT INTO owners VALUES ('me','issuer','subject')");
  const dbEnv = {
    DOKUSHO_DATABASE_URL: "postgres://user:pass@db.example/dokusho",
    DOKUSHO_OWNER_ID: "me",
    DOKUSHO_DB_LIMIT_BYTES: "1000000000",
  };
  const connectDb = async () => ({
    query: (sql, params) => db.query(sql, params),
    close: async () => {},
  });

  const dryV1 = await registerBook(
    { title: "貫通テスト", mode: "dry-run", cwd, env: dbEnv },
    { connectDb },
  );
  assert.equal(dryV1.exitCode, 0, JSON.stringify(dryV1.report));
  assert.equal(dryV1.report.status, "dry_run");

  const commitV1 = await registerBook(
    { title: "貫通テスト", mode: "commit", cwd, env: dbEnv },
    { connectDb },
  );
  assert.equal(commitV1.exitCode, 0, JSON.stringify(commitV1.report));
  assert.equal(commitV1.report.status, "registered");
  assert.equal(commitV1.report.verified_after_commit, true);

  await db.query(
    "SELECT append_memo('me','/api/memos/pipe/1/node/n1','pipe',1,'node','n1',NULL,'n1メモ',gen_random_uuid())",
  );
  await db.query(
    "SELECT append_memo('me','/api/memos/pipe/1/node/n2','pipe',1,'node','n2',NULL,'n2メモ',gen_random_uuid())",
  );

  const v2Map = { ...readJson(join(base, "map.json")), version: 2 };
  writeJson(join(base, "map.json"), v2Map);
  assert.equal(runStructure(["--blocks-only"]).status, 0);
  assert.equal(
    runStructure(
      ["--draft", "c01"],
      JSON.stringify({
        claims: [
          {
            id: "n1",
            title: "耐寒性",
            text: "青い種は寒さに強い。",
            origin: "explicit",
            refs: ["B1"],
          },
        ],
      }),
    ).status,
    0,
  );
  assert.equal(
    runStructure(
      ["--draft", "c02"],
      JSON.stringify({
        claims: [
          {
            id: "n2",
            title: "寒冷地播種",
            text: "寒い畑には青い種をまく。",
            origin: "explicit",
            refs: ["B1"],
          },
        ],
      }),
    ).status,
    0,
  );
  assert.equal(runStructure(["--pack-merge"]).status, 0);
  const v2MergePacket = readFileSync(
    join(base, "work/pipe/v2/packets/merge.txt"),
    "utf8",
  );
  assert.doesNotMatch(v2MergePacket, /- n2 \(nodes\): title/);

  const mergeV2Res = runStructure(
    ["--merge"],
    JSON.stringify({
      book: {
        title: "貫通テスト",
        author: "架空著者",
        edition: "改訂版",
        categories: ["農業"],
        overview: "耐寒種の利用",
        thesis: "青い種は寒い畑に適する",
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
          origin: "interpretation",
          reason: "寒さに強いため寒い畑で育つ。",
          refs: ["c01.s01.p01.b01", "c02.s01.p01.b01"],
        },
      ],
    }),
  );
  assert.equal(mergeV2Res.status, 0, mergeV2Res.stderr + mergeV2Res.stdout);
  const v2Previous = readJson(join(base, "work/pipe/v2/merge.json")).previous;
  const n2Prev = v2Previous.find((p) => p.oldId === "n2");
  assert.equal(n2Prev.reason, "前版と同一");

  assert.equal(
    runReview(["--init-availability", "--authorize", "claude,agy"]).status,
    0,
  );
  assert.equal(
    runReview([
      "--route",
      "extract=agy,reading=agy,codex=claude,claude=claude,antigravity=agy,reader=agy",
      "--consent",
      "本人が代替に同意",
    ]).status,
    0,
  );
  const v2PatchFile = join(cwd, "v2-patch.json");
  writeJson(v2PatchFile, {
    editor: "pipeline-editor-v2",
    rationale: "v2に指摘なし",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [],
  });
  const applyV2Res = runReview(["--apply-decision", v2PatchFile]);
  assert.equal(applyV2Res.status, 0, applyV2Res.stdout + applyV2Res.stderr);

  const commitV2 = await registerBook(
    { title: "貫通テスト", mode: "commit", expectedVersion: 2, cwd, env: dbEnv },
    { connectDb },
  );
  assert.equal(commitV2.exitCode, 0, JSON.stringify(commitV2.report));
  assert.equal(commitV2.report.status, "registered");
  assert.deepEqual(commitV2.report.migration, {
    inherited: 2,
    oldOnly: 0,
    pending: 0,
    kind: "applied",
  });
});
