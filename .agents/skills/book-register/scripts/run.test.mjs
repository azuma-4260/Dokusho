import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { fixture } from "../../book-review/scripts/fixture.mjs";
import { registerBook } from "./run.mjs";

const REVIEW_SCRIPT = fileURLToPath(
  new URL("../../book-review/scripts/run.mjs", import.meta.url),
);
const STRUCTURE_SCRIPT = fileURLToPath(
  new URL("../../book-structure/scripts/run.mjs", import.meta.url),
);
const REGISTER_SCRIPT = fileURLToPath(new URL("./run.mjs", import.meta.url));
const SCHEMA_SQL = readFileSync(
  fileURLToPath(new URL("../../../../db/schema.sql", import.meta.url)),
  "utf8",
);

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) =>
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

function approveFixture(cwd, folder = "20261216_架空", version = 1) {
  const base = join(cwd, "books", folder);
  const work = join(base, "work/demo", "v" + version);
  const root = join(work, "reviews");
  const runReview = () =>
    spawnSync(process.execPath, [REVIEW_SCRIPT, folder], {
      cwd,
      encoding: "utf8",
    });

  let res = runReview();
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const status = () => readJson(join(root, "status.json"));
  const dir = join(cwd, status().dir);
  const progress = () => readJson(join(dir, "progress.json"));

  const fill = () => {
    for (const j of progress().tasks.filter((task) => !task.output)) {
      writeJson(join(dir, j.file), {
        ...j,
        model: "fixture",
        cli: j.role === "extract" ? "codex" : j.role,
        version: "1",
        proof: "fixture",
        session: j.input,
        completed: true,
        sourceChecked: true,
        mainArgumentsChecked: true,
        unchecked: [],
        summary: "架空",
        claims: Object.fromEntries(j.blocks.map((b) => [b, "抽出"])),
        answers: ["1", "2", "3", "4"],
        grades: Array(4).fill("正確"),
        misattributed: 0,
        checks: (j.watchItems ?? []).map((id) => ({
          id,
          verdict: "ok",
          block: "c0.s01.p01.b01",
          quoteRange: [0, 3],
          note: "原文照合済み",
        })),
        findings: [],
      });
    }
  };

  fill();
  runReview();
  fill();
  runReview();
  fill();
  runReview();

  writeJson(join(dir, "r0/decision.json"), {
    key: status().key,
    editor: "editor-" + version,
    rationale: "原文と照合した",
    sourceChecked: true,
    warningsChecked: true,
    mappingChecked: true,
    unresolved: [],
    items: [],
  });
  const service = {
    available: true,
    authorized: true,
    destination: "local",
    version: "1",
  };
  writeJson(join(dir, "availability.json"), {
    codex: service,
    claude: service,
    antigravity: service,
  });

  res = runReview();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /登録可/);
  assert.ok(existsSync(join(base, "review-ready.json")));
  return { base, work, root, ready: readJson(join(base, "review-ready.json")) };
}

function buildVersion2(cwd, folder = "20261216_架空") {
  const base = join(cwd, "books", folder);
  const map = readJson(join(base, "map.json"));
  map.version = 2;
  writeJson(join(base, "map.json"), map);

  const runStruct = (expected) => {
    const r = spawnSync(process.execPath, [STRUCTURE_SCRIPT, folder], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(r.status, expected, r.stdout + r.stderr);
  };
  runStruct(1);

  const work = join(base, "work/demo/v2");
  const pending = readJson(join(work, "pending.json"));
  const v1c0 = readJson(join(base, "work/demo/v1/c0.json"));
  const v1c1 = readJson(join(base, "work/demo/v1/c1.json"));
  const v1merge = readJson(join(base, "work/demo/v1/merge.json"));

  writeJson(join(work, "c0.json"), { ...v1c0, input: pending.c0 });
  const c1Next = structuredClone(v1c1);
  c1Next.claims[0].title = "改訂した見出し";
  writeJson(join(work, "c1.json"), { ...c1Next, input: pending.c1 });

  const mergeNext = structuredClone(v1merge);
  mergeNext.book.version = 2;
  mergeNext.book.edition = "第2版";
  writeJson(join(work, "merge.json"), {
    ...mergeNext,
    input: readJson(join(work, "pending.json")).merge,
  });
  runStruct(1);
  writeJson(join(work, "merge.json"), {
    ...mergeNext,
    input: readJson(join(work, "pending.json")).merge,
  });
  runStruct(0);
  return approveFixture(cwd, folder, 2);
}

async function createTestDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(SCHEMA_SQL);
  await db.exec("INSERT INTO owners VALUES ('me','issuer','subject')");
  return db;
}

function makeEnv(limitBytes = 1_000_000_000) {
  return {
    DOKUSHO_DATABASE_URL: "postgres://secret-user:secret-pass@db.example/dokusho",
    DOKUSHO_OWNER_ID: "me",
    DOKUSHO_DB_LIMIT_BYTES: String(limitBytes),
  };
}

function dbConnector(db) {
  return async () => ({
    query: (sql, params) => db.query(sql, params),
    close: async () => {},
  });
}

test("未承認・同名複数候補・ロック残存を安全に拒否する", async (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = await createTestDb(t);

  const unapproved = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(unapproved.exitCode, 1);
  assert.equal(unapproved.report.status, "error");
  assert.equal(unapproved.report.stage, "review-ready");
  assert.equal(unapproved.report.next, "book-review");

  approveFixture(cwd);
  const lockDir = join(cwd, "books/20261216_架空/.book-review.lock");
  mkdirSync(lockDir);
  const locked = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(locked.exitCode, 1);
  assert.equal(locked.report.stage, "lock");
  rmSync(lockDir, { recursive: true, force: true });

  const resumeLockDir = join(cwd, "books/20261216_架空/.review-resume.lock");
  mkdirSync(resumeLockDir);
  const resumeLocked = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(resumeLocked.exitCode, 1);
  assert.equal(resumeLocked.report.stage, "lock");
  rmSync(resumeLockDir, { recursive: true, force: true });

  mkdirSync(join(cwd, "books/20261217_架空"));
  const ambiguous = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(ambiguous.exitCode, 1);
  assert.equal(ambiguous.report.stage, "locate");
  assert.deepEqual(ambiguous.report.candidates, [
    "20261216_架空",
    "20261217_架空",
  ]);
});

test("領域外パス・版不一致・改ざんを拒否する", async (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = await createTestDb(t);
  const { base, ready } = approveFixture(cwd);

  const wrongVersion = await registerBook(
    { title: "架空", mode: "dry-run", expectedVersion: 2, cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(wrongVersion.exitCode, 1);
  assert.equal(wrongVersion.report.stage, "handover");

  const wrongId = await registerBook(
    { title: "架空", mode: "dry-run", expectedId: "other", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(wrongId.exitCode, 1);
  assert.equal(wrongId.report.stage, "handover");

  const readyPath = join(base, "review-ready.json");
  writeJson(readyPath, { ...ready, round: join(base, "work/demo/v1") });
  const outsideReviews = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(outsideReviews.exitCode, 1);
  assert.equal(outsideReviews.report.stage, "handover");

  writeJson(readyPath, ready);
  const tamperedBook = join(cwd, ready.round, "book.json");
  const originalBook = readFileSync(tamperedBook, "utf8");
  writeFileSync(tamperedBook, originalBook + "\n");
  const tampered = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(tampered.exitCode, 1);
  assert.equal(tampered.report.status, "error");
});

test("事前確認・初回登録・冪等再送・容量警告/保留・機密非出力を1コマンドで処理する", async (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = await createTestDb(t);
  approveFixture(cwd);

  const dry = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(dry.exitCode, 0, JSON.stringify(dry.report));
  assert.equal(dry.report.status, "dry_run");
  assert.equal(dry.report.already_registered, false);
  assert.equal(dry.report.previous_version, null);
  assert.equal(dry.report.book.id, "demo");
  assert.equal(dry.report.book.version, 1);
  assert.equal(dry.report.book.title, "架空");
  assert.equal(dry.report.capacity.excludes_indexes, true);
  assert.equal(dry.report.migration, null);
  const serialized = JSON.stringify(dry.report);
  assert.doesNotMatch(serialized, /青い種|secret-pass|secret-user|postgres:/);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM books")).rows[0].n, 0);

  const currentBytes = Number(
    (await db.query("SELECT pg_database_size(current_database()) AS bytes")).rows[0].bytes,
  );
  const holdLimit = Math.max(1, Math.floor((currentBytes + dry.report.capacity.compressed_bytes) / 0.9));
  const dryHold = await registerBook(
    { title: "架空", mode: "dry-run", cwd, env: makeEnv(holdLimit) },
    { connectDb: dbConnector(db) },
  );
  assert.equal(dryHold.exitCode, 0);
  assert.equal(dryHold.report.status, "hold");
  assert.equal(dryHold.report.capacity.status, "hold");

  const commitHold = await registerBook(
    { title: "架空", mode: "commit", cwd, env: makeEnv(holdLimit) },
    { connectDb: dbConnector(db) },
  );
  assert.equal(commitHold.exitCode, 1);
  assert.equal(commitHold.report.status, "hold");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM books")).rows[0].n, 0);

  const warnLimit = Math.floor((currentBytes + dry.report.capacity.compressed_bytes) / 0.75);
  const committed = await registerBook(
    { title: "架空", mode: "commit", cwd, env: makeEnv(warnLimit) },
    { connectDb: dbConnector(db) },
  );
  assert.equal(committed.exitCode, 0, JSON.stringify(committed.report));
  assert.equal(committed.report.status, "registered");
  assert.equal(committed.report.verified_after_commit, true);
  assert.equal(committed.report.capacity.status, "warning");
  assert.ok(committed.report.warnings.some((w) => w.includes("70%")));

  const repeatUnderHold = await registerBook(
    { title: "架空", mode: "commit", cwd, env: makeEnv(holdLimit) },
    { connectDb: dbConnector(db) },
  );
  assert.equal(repeatUnderHold.exitCode, 0);
  assert.equal(repeatUnderHold.report.status, "already_registered");
  assert.equal(repeatUnderHold.report.already_registered, true);
});

test("新版更新でメモ移行件数（予定と実績）を正確に返し、事後確認で消えない", async (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = await createTestDb(t);
  approveFixture(cwd);

  const v1 = await registerBook(
    { title: "架空", mode: "commit", cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(v1.exitCode, 0);

  await db.query(
    "SELECT append_memo('me','/api/memos/demo/1/node/n0','demo',1,'node','n0',NULL,'引き継ぐメモ',gen_random_uuid())",
  );
  await db.query(
    "SELECT append_memo('me','/api/memos/demo/1/node/n1','demo',1,'node','n1',NULL,'保留するメモ',gen_random_uuid())",
  );

  buildVersion2(cwd);

  const dryV2 = await registerBook(
    { title: "架空", mode: "dry-run", expectedVersion: 2, cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(dryV2.exitCode, 0, JSON.stringify(dryV2.report));
  assert.equal(dryV2.report.status, "dry_run");
  assert.equal(dryV2.report.previous_version, 1);
  assert.deepEqual(dryV2.report.migration, {
    inherited: 1,
    oldOnly: 0,
    pending: 1,
    kind: "planned",
  });

  const commitV2 = await registerBook(
    { title: "架空", mode: "commit", expectedVersion: 2, cwd, env: makeEnv() },
    { connectDb: dbConnector(db) },
  );
  assert.equal(commitV2.exitCode, 0, JSON.stringify(commitV2.report));
  assert.equal(commitV2.report.status, "registered");
  assert.equal(commitV2.report.verified_after_commit, true);
  assert.equal(commitV2.report.previous_version, 1);
  assert.deepEqual(commitV2.report.migration, {
    inherited: 1,
    oldOnly: 0,
    pending: 1,
    kind: "applied",
  });
});

test("コミット直前の改ざんを検知して登録を止め、通信切断時は再登録せず未確認を返す", async (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = await createTestDb(t);
  const { ready } = approveFixture(cwd);

  let calls = 0;
  const tamperAfterDryRun = await registerBook(
    { title: "架空", mode: "commit", cwd, env: makeEnv() },
    {
      connectDb: async () => {
        calls++;
        return {
          query: (sql, params) => db.query(sql, params),
          close: async () => {
            if (calls === 1) {
              const target = join(cwd, ready.round, "book.json");
              writeFileSync(target, readFileSync(target, "utf8") + "\n");
            }
          },
        };
      },
    },
  );
  assert.equal(tamperAfterDryRun.exitCode, 1);
  assert.equal(tamperAfterDryRun.report.stage, "reverify");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM books")).rows[0].n, 0);

  const cwd2 = fixture();
  t.after(() => rmSync(cwd2, { recursive: true, force: true }));
  approveFixture(cwd2);
  let connectCount = 0;
  const disconnected = await registerBook(
    { title: "架空", mode: "commit", cwd: cwd2, env: makeEnv() },
    {
      connectDb: async () => {
        connectCount++;
        if (connectCount === 2) {
          return {
            query: async () => {
              throw new Error("connection terminated unexpectedly");
            },
            close: async () => {},
          };
        }
        return {
          query: (sql, params) => db.query(sql, params),
          close: async () => {},
        };
      },
    },
  );
  assert.equal(disconnected.exitCode, 1);
  assert.equal(disconnected.report.status, "unverified");
  assert.equal(connectCount, 3);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM books")).rows[0].n, 0);

  let interruptConnect = 0;
  const committedBeforeDisconnect = await registerBook(
    { title: "架空", mode: "commit", cwd: cwd2, env: makeEnv() },
    {
      connectDb: async () => {
        interruptConnect++;
        if (interruptConnect === 2) {
          return {
            query: async (sql, params) => {
              const res = await db.query(sql, params);
              if (sql === "COMMIT") {
                throw new Error("connection reset after commit");
              }
              return res;
            },
            close: async () => {},
          };
        }
        return {
          query: (sql, params) => db.query(sql, params),
          close: async () => {},
        };
      },
    },
  );
  assert.equal(committedBeforeDisconnect.exitCode, 0);
  assert.equal(committedBeforeDisconnect.report.status, "registered");
  assert.equal(committedBeforeDisconnect.report.commit_interrupted, true);
  assert.equal(committedBeforeDisconnect.report.verified_after_commit, true);
  assert.equal(committedBeforeDisconnect.report.migration, null);

  const db2 = await createTestDb(t);
  let verifyFailConnect = 0;
  const postVerifyFailed = await registerBook(
    { title: "架空", mode: "commit", cwd: cwd2, env: makeEnv() },
    {
      connectDb: async () => {
        verifyFailConnect++;
        if (verifyFailConnect === 3) {
          throw new Error("connection refused");
        }
        return {
          query: (sql, params) => db2.query(sql, params),
          close: async () => {},
        };
      },
    },
  );
  assert.equal(postVerifyFailed.exitCode, 1);
  assert.equal(postVerifyFailed.report.status, "unverified");
  assert.equal(postVerifyFailed.report.stage, "verify-after-commit");
  assert.equal(verifyFailConnect, 3);
});

test("CLI 経由で環境変数欠落や不正引数を安全なJSONで拒否する", (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  approveFixture(cwd);

  const missingEnv = spawnSync(process.execPath, [REGISTER_SCRIPT, "架空"], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  });
  assert.equal(missingEnv.status, 1);
  const parsed = JSON.parse(missingEnv.stdout);
  assert.equal(parsed.status, "error");
  assert.equal(parsed.stage, "env");
  assert.match(parsed.message, /DOKUSHO_DATABASE_URL/);

  const badArg = spawnSync(
    process.execPath,
    [REGISTER_SCRIPT, "架空", "--dry-run", "--commit"],
    { cwd, encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  assert.equal(badArg.status, 1);
  assert.equal(JSON.parse(badArg.stdout).stage, "args");

  const symlinkDir = join(cwd, "books/20261216_架空/evil-link");
  symlinkSync("/tmp", symlinkDir);
  const hasSymlink = spawnSync(process.execPath, [REGISTER_SCRIPT, "架空"], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...makeEnv() },
  });
  assert.equal(hasSymlink.status, 1);
  assert.equal(JSON.parse(hasSymlink.stdout).stage, "locate");
});
