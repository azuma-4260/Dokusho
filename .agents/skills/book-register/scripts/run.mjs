import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "pg";
import { checkApproval } from "../../../../cli/approval.ts";
import { checkLimit } from "../../../../cli/capacity.ts";
import { importBook } from "../../../../cli/import.ts";
import { logicalCycles } from "../../../../cli/logical-cycles.ts";
import { reviewSources, sha256 } from "../../../../cli/source-review.ts";
import { validateBook } from "../../../../cli/validate.ts";

const REVIEW_SCRIPT = fileURLToPath(
  new URL("../../book-review/scripts/run.mjs", import.meta.url),
);

class StageError extends Error {
  constructor(stage, message, extra = {}) {
    super(message);
    this.stage = stage;
    this.extra = extra;
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isStrictSubpath(parentReal, targetReal) {
  const rel = relative(parentReal, targetReal);
  return (
    rel.length > 0 &&
    rel !== ".." &&
    !rel.startsWith(".." + sep) &&
    !isAbsolute(rel)
  );
}

function inspectTree(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) {
    throw new StageError("locate", "対象フォルダ内にシンボリックリンクがあります。");
  }
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) {
      inspectTree(join(path, name));
    }
    return;
  }
  if (!stat.isFile() || stat.nlink !== 1) {
    throw new StageError(
      "locate",
      "対象フォルダ内にハードリンクまたは特殊ファイルがあります。",
    );
  }
}

export function parseArgs(argv) {
  let title = null;
  let mode = null;
  let expectedId = null;
  let expectedVersion = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run" || arg === "--commit") {
      const nextMode = arg === "--commit" ? "commit" : "dry-run";
      if (mode !== null && mode !== nextMode) {
        throw new StageError(
          "args",
          "--dry-run と --commit は同時に指定できません。",
        );
      }
      mode = nextMode;
    } else if (arg === "--id") {
      const val = argv[++i];
      if (!isNonEmptyString(val) || !/^[a-z][a-z0-9_-]{0,63}$/.test(val)) {
        throw new StageError("args", "--id に正しい書籍IDを指定してください。");
      }
      expectedId = val;
    } else if (arg === "--version") {
      const raw = argv[++i];
      const num = Number(raw);
      if (!raw || !/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(num)) {
        throw new StageError(
          "args",
          "--version に正の整数を指定してください。",
        );
      }
      expectedVersion = num;
    } else if (arg.startsWith("-")) {
      throw new StageError("args", `不明なオプションです: ${arg}`);
    } else if (title === null) {
      title = arg;
    } else {
      throw new StageError("args", "書名は1つだけ指定してください。");
    }
  }

  if (!isNonEmptyString(title)) {
    throw new StageError(
      "args",
      "使い方: node .agents/skills/book-register/scripts/run.mjs <書名またはフォルダ名> [--dry-run|--commit] [--id <書籍ID>] [--version <版>]",
    );
  }

  return {
    title,
    mode: mode ?? "dry-run",
    expectedId,
    expectedVersion,
  };
}

export function locateBook(title, cwd = process.cwd()) {
  const booksDir = join(cwd, "books");
  if (!existsSync(booksDir) || lstatSync(booksDir).isSymbolicLink()) {
    throw new StageError(
      "locate",
      "books/ が見つからないか、シンボリックリンクです。",
    );
  }

  const ignored = spawnSync("git", ["check-ignore", "-q", "books/"], { cwd });
  const tracked = execFileSync("git", ["ls-files", "--", "books/"], {
    cwd,
    encoding: "utf8",
  });
  if (ignored.status !== 0 || tracked.trim().length > 0) {
    throw new StageError(
      "locate",
      "books/ が Git の追跡対象外になっていません。",
    );
  }

  const dirs = readdirSync(booksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const normalized = title.normalize();
  const exact = dirs.filter((name) => name.normalize() === normalized);
  const matches = exact.length
    ? exact
    : dirs.filter(
        (name) => name.replace(/^\d{8}_/, "").normalize() === normalized,
      );

  if (matches.length === 0) {
    throw new StageError("locate", "書名に一致するフォルダが見つかりません。");
  }
  if (matches.length > 1) {
    throw new StageError(
      "locate",
      "同名の候補フォルダが複数あります。フォルダ名を指定して再実行してください。",
      { candidates: matches.slice().sort() },
    );
  }

  const folder = matches[0];
  const base = join(booksDir, folder);
  inspectTree(base);
  return { folder, base };
}

function readJsonFile(filePath, stage, label) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    throw new StageError(stage, `${label} の読み込みに失敗しました。`);
  }
}

function verifyHandover(
  base,
  cwd,
  { expectedId, expectedVersion, checkHashesAndValidate, previous, stage },
) {
  const errorStage = stage ?? "handover";
  const readyPath = join(base, "review-ready.json");
  if (!existsSync(readyPath)) {
    throw new StageError(
      "review-ready",
      "review-ready.json がないため未承認です。book-review を完了してください。",
      { next: "book-review" },
    );
  }

  const ready = readJsonFile(readyPath, errorStage, "review-ready.json");
  if (
    !isRecord(ready) ||
    !isNonEmptyString(ready.round) ||
    !isNonEmptyString(ready.approval)
  ) {
    throw new StageError(
      errorStage,
      "review-ready.json に round または approval がありません。",
    );
  }

  const resolveExisting = (target, label) => {
    const abs = isAbsolute(target) ? target : resolve(cwd, target);
    if (!existsSync(abs)) {
      throw new StageError(errorStage, `${label} が見つかりません。`);
    }
    return realpathSync(abs);
  };

  const roundReal = resolveExisting(ready.round, "round ディレクトリ");
  const approvalReal = resolveExisting(ready.approval, "承認記録");
  const bookJsonReal = resolveExisting(join(roundReal, "book.json"), "book.json");
  const blocksReal = resolveExisting(
    join(roundReal, "blocks.jsonl"),
    "blocks.jsonl",
  );
  const coverageReal = resolveExisting(
    join(roundReal, "coverage.jsonl"),
    "coverage.jsonl",
  );

  const bookBytes = readFileSync(bookJsonReal);
  let doc;
  try {
    doc = JSON.parse(bookBytes.toString("utf8"));
  } catch {
    throw new StageError(errorStage, "book.json の形式が不正です。");
  }

  const meta = isRecord(doc) && isRecord(doc.book) ? doc.book : null;
  if (
    !meta ||
    !isNonEmptyString(meta.id) ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(meta.id) ||
    !Number.isSafeInteger(meta.version) ||
    meta.version <= 0 ||
    !isNonEmptyString(meta.title)
  ) {
    throw new StageError(errorStage, "book.json の書誌IDまたは版が不正です。");
  }

  if (expectedId !== null && meta.id !== expectedId) {
    throw new StageError(
      errorStage,
      `書籍IDが指定と一致しません（期待: ${expectedId}、実際: ${meta.id}）。`,
    );
  }
  if (expectedVersion !== null && meta.version !== expectedVersion) {
    throw new StageError(
      errorStage,
      `版が指定と一致しません（期待: v${expectedVersion}、実際: v${meta.version}）。`,
    );
  }

  const reviewsRootPath = join(
    base,
    "work",
    meta.id,
    "v" + meta.version,
    "reviews",
  );
  if (!existsSync(reviewsRootPath)) {
    throw new StageError(
      errorStage,
      "対象書の該当版の reviews ディレクトリが見つかりません。",
    );
  }
  const reviewsRootReal = realpathSync(reviewsRootPath);
  const expectedApprovalReal = resolveExisting(
    join(reviewsRootReal, "approval.json"),
    "対象版の approval.json",
  );

  for (const target of [
    roundReal,
    approvalReal,
    bookJsonReal,
    blocksReal,
    coverageReal,
  ]) {
    if (!isStrictSubpath(reviewsRootReal, target)) {
      throw new StageError(
        errorStage,
        "引き渡し対象に対象書の同じ版の reviews 外のファイルが含まれています。",
      );
    }
  }
  if (approvalReal !== expectedApprovalReal) {
    throw new StageError(
      errorStage,
      "承認記録が対象版の現在の approval.json を指していません。",
    );
  }

  if (previous) {
    if (
      meta.id !== previous.book.id ||
      meta.version !== previous.book.version
    ) {
      throw new StageError(
        errorStage,
        "確認の前後で対象書のIDまたは版が変わりました。最初から確認してください。",
      );
    }
    if (
      previous.strictMatch &&
      (roundReal !== previous.roundReal || approvalReal !== previous.approvalReal)
    ) {
      throw new StageError(
        errorStage,
        "事前確認の後に引き渡し先が変わりました。最初から確認してください。",
      );
    }
  }

  const hashes = {
    book: sha256(bookBytes),
    blocks: sha256(readFileSync(blocksReal)),
    coverage: sha256(readFileSync(coverageReal)),
    approval: sha256(readFileSync(approvalReal)),
  };

  const warnings = [];
  if (checkHashesAndValidate) {
    if (
      !isRecord(ready.hashes) ||
      ready.hashes.book !== hashes.book ||
      ready.hashes.blocks !== hashes.blocks ||
      ready.hashes.coverage !== hashes.coverage ||
      ready.approvalHash !== hashes.approval
    ) {
      throw new StageError(
        errorStage,
        "引き渡しファイルのハッシュが review-ready.json と一致しません。",
      );
    }

    if (previous?.strictMatch) {
      for (const key of ["book", "blocks", "coverage", "approval"]) {
        if (hashes[key] !== previous.hashes[key]) {
          throw new StageError(
            errorStage,
            "事前確認の後に対象ファイルが変更されました。最初から確認してください。",
          );
        }
      }
    }

    if (!validateBook(doc)) {
      throw new StageError(
        errorStage,
        "書籍JSONの形式または内部参照の検査に失敗しました。",
      );
    }

    let sourceReview;
    try {
      sourceReview = reviewSources(doc, roundReal);
    } catch (error) {
      throw new StageError(
        errorStage,
        error instanceof Error ? error.message : "原文との照合に失敗しました。",
      );
    }
    if (sourceReview.errors.length > 0) {
      throw new StageError(
        errorStage,
        `原文照合で ${sourceReview.errors.length} 件の誤りが検出されました。`,
      );
    }

    const approvalDoc = readJsonFile(approvalReal, errorStage, "approval.json");
    try {
      checkApproval(approvalDoc, { book: hashes.book, ...sourceReview.hashes });
    } catch (error) {
      throw new StageError(
        errorStage,
        error instanceof Error ? error.message : "承認記録の検査に失敗しました。",
      );
    }

    const cycles = logicalCycles(doc.edges);
    if (cycles.length > 0) {
      warnings.push(`論理循環が ${cycles.length} 件あります。`);
    }
    for (const warning of sourceReview.warnings) {
      warnings.push(warning);
    }
  }

  return {
    roundReal,
    approvalReal,
    bookJsonReal,
    hashes,
    book: { id: meta.id, version: meta.version, title: meta.title },
    reviewScope: isNonEmptyString(ready.reviewScope) ? ready.reviewScope : null,
    warnings,
  };
}

function validateEnv(env) {
  const url = env.DOKUSHO_DATABASE_URL;
  const ownerId = env.DOKUSHO_OWNER_ID;
  if (!isNonEmptyString(url) || !isNonEmptyString(ownerId)) {
    throw new StageError(
      "env",
      "DOKUSHO_DATABASE_URL と DOKUSHO_OWNER_ID を設定してください。",
    );
  }
  const limitBytes = Number(env.DOKUSHO_DB_LIMIT_BYTES);
  try {
    checkLimit(limitBytes);
  } catch (error) {
    throw new StageError(
      "env",
      error instanceof Error
        ? error.message
        : "DOKUSHO_DB_LIMIT_BYTES を正の整数で指定してください。",
    );
  }
  return { url, ownerId, limitBytes };
}

function defaultConnectDb(url) {
  return async () => {
    const client = new Client({ connectionString: url });
    await client.connect();
    return {
      query: (sql, params) => client.query(sql, params),
      close: async () => {
        try {
          await client.end();
        } catch {}
      },
    };
  };
}

async function withDb(connectDb, fn) {
  const conn = await connectDb();
  try {
    return await fn(conn);
  } finally {
    await conn.close();
  }
}

function sanitizeDbError(error, secretUrl) {
  const raw = error instanceof Error ? error.message : "DB操作に失敗しました。";
  if (secretUrl && raw.includes(secretUrl)) {
    return "DB接続または登録処理に失敗しました。";
  }
  if (/postgres(?:ql)?:\/\//i.test(raw)) {
    return "DB接続または登録処理に失敗しました。";
  }
  return raw;
}

function formatCapacity(result) {
  return {
    status: result.capacity.status,
    used_bytes: result.capacity.used_bytes,
    projected_bytes: result.capacity.projected_bytes,
    limit_bytes: result.capacity.limit_bytes,
    compressed_bytes: result.compressed_bytes,
    excludes_indexes: true,
  };
}

function formatMigration(migration, kind) {
  if (!migration) return null;
  return {
    inherited: migration.inherited,
    oldOnly: migration.oldOnly,
    pending: migration.pending,
    kind,
  };
}

function buildWarnings(baseWarnings, result) {
  const warnings = [...baseWarnings];
  if (!result.already_registered) {
    if (result.capacity.status === "hold") {
      warnings.push(
        "予測使用量が無料枠の85%以上に達するため、新規登録を保留します（索引などの増加は含みません）。",
      );
    } else if (result.capacity.status === "warning") {
      warnings.push(
        "予測使用量が無料枠の70%以上に達します（索引などの増加は含みません）。",
      );
    }
  }
  return warnings;
}

export async function registerBook(options, deps = {}) {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const mode = options.mode ?? "dry-run";
  const expectedId = options.expectedId ?? null;
  const expectedVersion = options.expectedVersion ?? null;
  const runReview =
    deps.runReview ??
    ((folder, workDir) => {
      const r = spawnSync(process.execPath, [REVIEW_SCRIPT, folder], {
        cwd: workDir,
        encoding: "utf8",
      });
      return { status: r.status, output: r.stdout ?? "" };
    });

  let folder = null;
  let bookMeta = null;
  let reviewScope = null;

  try {
    const located = locateBook(options.title, cwd);
    folder = located.folder;
    const base = located.base;

    for (const lockName of [".book-review.lock", ".review-resume.lock"]) {
      if (existsSync(join(base, lockName))) {
        throw new StageError(
          "lock",
          `対象書に ${lockName} が残っています。構造化やレビューと同時に実行しないでください。`,
        );
      }
    }

    const preReview = verifyHandover(base, cwd, {
      expectedId,
      expectedVersion,
      checkHashesAndValidate: false,
      stage: "handover",
    });
    bookMeta = preReview.book;
    reviewScope = preReview.reviewScope;

    const gate = runReview(folder, cwd);
    if (gate.status !== 0 || !gate.output.includes("登録可")) {
      throw new StageError(
        "review",
        "独立レビューの再確認で登録可になりませんでした。book-review で状態を確認してください。",
        { next: "book-review" },
      );
    }

    const postReview = verifyHandover(base, cwd, {
      expectedId,
      expectedVersion,
      checkHashesAndValidate: true,
      previous: preReview,
      stage: "handover",
    });
    bookMeta = postReview.book;
    reviewScope = postReview.reviewScope;

    const { url, ownerId, limitBytes } = validateEnv(env);
    const connectDb = deps.connectDb ?? defaultConnectDb(url);

    let dryResult;
    try {
      dryResult = await withDb(connectDb, (db) =>
        importBook(
          db,
          ownerId,
          postReview.bookJsonReal,
          postReview.roundReal,
          postReview.approvalReal,
          "--dry-run",
          limitBytes,
        ),
      );
    } catch (error) {
      throw new StageError("dry-run", sanitizeDbError(error, url));
    }

    const baseReport = {
      mode,
      folder,
      book: postReview.book,
      reviewScope,
      already_registered: dryResult.already_registered,
      previous_version: dryResult.previous_version,
      capacity: formatCapacity(dryResult),
      migration: formatMigration(dryResult.migration, "planned"),
      warnings: buildWarnings(postReview.warnings, dryResult),
    };

    if (dryResult.already_registered) {
      return {
        exitCode: 0,
        report: {
          status: "already_registered",
          ...baseReport,
          migration: null,
        },
      };
    }

    if (dryResult.capacity.status === "hold") {
      return {
        exitCode: mode === "commit" ? 1 : 0,
        report: {
          status: "hold",
          ...baseReport,
        },
      };
    }

    if (mode === "dry-run") {
      return {
        exitCode: 0,
        report: {
          status: "dry_run",
          ...baseReport,
        },
      };
    }

    verifyHandover(base, cwd, {
      expectedId,
      expectedVersion,
      checkHashesAndValidate: true,
      previous: { ...postReview, strictMatch: true },
      stage: "reverify",
    });

    let commitResult = null;
    let commitError = null;
    try {
      commitResult = await withDb(connectDb, (db) =>
        importBook(
          db,
          ownerId,
          postReview.bookJsonReal,
          postReview.roundReal,
          postReview.approvalReal,
          "--commit",
          limitBytes,
        ),
      );
    } catch (error) {
      commitError = error;
    }

    let postCheck = null;
    let postCheckError = null;
    try {
      postCheck = await withDb(connectDb, (db) =>
        importBook(
          db,
          ownerId,
          postReview.bookJsonReal,
          postReview.roundReal,
          postReview.approvalReal,
          "--dry-run",
          limitBytes,
        ),
      );
    } catch (error) {
      postCheckError = error;
    }

    const verified =
      postCheck !== null &&
      postCheck.id === postReview.book.id &&
      postCheck.version === postReview.book.version &&
      postCheck.already_registered === true;

    if (commitError !== null) {
      if (verified) {
        return {
          exitCode: 0,
          report: {
            status: "registered",
            mode,
            folder,
            book: postReview.book,
            reviewScope,
            already_registered: true,
            previous_version: dryResult.previous_version,
            capacity: formatCapacity(postCheck),
            migration: null,
            warnings: [
              ...postReview.warnings,
              "登録応答の受信前に通信が途切れましたが、再確認で登録済みと一致しました。移行件数の実績は未取得です。",
            ],
            verified_after_commit: true,
            commit_interrupted: true,
          },
        };
      }
      return {
        exitCode: 1,
        report: {
          status: "unverified",
          stage: "commit",
          mode,
          folder,
          book: postReview.book,
          reviewScope,
          verified_after_commit: false,
          message:
            "登録中にエラーが発生し、事後確認で登録完了を確認できませんでした。再登録は実行していません。",
          detail: sanitizeDbError(postCheckError ?? commitError, url),
        },
      };
    }

    if (!verified) {
      return {
        exitCode: 1,
        report: {
          status: "unverified",
          stage: "verify-after-commit",
          mode,
          folder,
          book: postReview.book,
          reviewScope,
          verified_after_commit: false,
          message:
            "登録後の確認で対象ID・版の一致と登録済みを確認できませんでした。再登録は実行していません。",
          ...(postCheckError
            ? { detail: sanitizeDbError(postCheckError, url) }
            : {}),
        },
      };
    }

    return {
      exitCode: 0,
      report: {
        status: "registered",
        mode,
        folder,
        book: postReview.book,
        reviewScope,
        already_registered: true,
        previous_version: commitResult.previous_version,
        capacity: formatCapacity(commitResult),
        migration: formatMigration(commitResult.migration, "applied"),
        warnings: buildWarnings(postReview.warnings, commitResult),
        verified_after_commit: true,
      },
    };
  } catch (error) {
    const stage = error instanceof StageError ? error.stage : "unexpected";
    const extra = error instanceof StageError ? error.extra : {};
    const message =
      error instanceof StageError
        ? error.message
        : sanitizeDbError(error, env.DOKUSHO_DATABASE_URL);
    return {
      exitCode: 1,
      report: {
        status: "error",
        stage,
        mode,
        ...(folder ? { folder } : {}),
        ...(bookMeta ? { book: bookMeta } : {}),
        ...(reviewScope ? { reviewScope } : {}),
        message,
        ...extra,
      },
    };
  }
}

async function main() {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    const { exitCode, report } = await registerBook(parsed);
    console.log(JSON.stringify(report));
    process.exitCode = exitCode;
  } catch (error) {
    const stage = error instanceof StageError ? error.stage : "args";
    const message =
      error instanceof StageError
        ? error.message
        : "引数の解析に失敗しました。";
    console.log(JSON.stringify({ status: "error", stage, message }));
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
