import { assessCapacity } from "./capacity.ts";
import { planMigration } from "./migration.ts";
import { readFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import type { Client } from "pg";
import { checkApproval } from "./approval.ts";
import { reviewSources, sha256 } from "./source-review.ts";
import { validateBook } from "./validate.ts";

type Plan = {
  previous_version: number | null;
  already_registered: boolean;
  note_count: number;
};

async function restore(db: Pick<Client, "query">, id: string, version: number, digest: string) {
  const { rows } = await db.query<{ payload: Buffer }>(
    "SELECT payload FROM edition_chunks WHERE book_id=$1 AND version=$2 ORDER BY part", [id, version]);
  const restored = gunzipSync(Buffer.concat(rows.map(row => row.payload)));
  if (sha256(restored) !== digest) throw new Error("保存した書籍のハッシュが一致しません。");
  return restored;
}

export async function importBook(db: Pick<Client, "query">, owner: string,
  path: string, dir: string, review: string, mode: "--dry-run" | "--commit", limitBytes: number) {
  const bytes = readFileSync(path);
  const doc: unknown = JSON.parse(bytes.toString("utf8"));
  if (!validateBook(doc)) throw new Error("書籍の形式または参照が不正です。npm run validate で確認してください。");
  const { errors, hashes } = reviewSources(doc, dir);
  if (errors.length) throw new Error(errors.join("\n"));
  const approval = readFileSync(review);
  const digest = sha256(bytes);
  checkApproval(JSON.parse(approval.toString("utf8")), { book: digest, ...hashes });

  const { id, version, title, author, edition, categories, overview, thesis, cover } = doc.book;
  const compressed = gzipSync(bytes);
  await db.query("BEGIN");
  try {
    const { rows: [plan] } = await db.query<Plan>("SELECT * FROM plan_import($1,$2,$3,$4)",
      [owner, id, version, digest]);
    if (mode === "--commit" && !plan.already_registered) {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('dokusho.capacity'), 0)");
    }
    const { rows: [usage] } = await db.query<{ bytes: string }>(
      "SELECT pg_database_size(current_database()) AS bytes");
    const capacity = assessCapacity(Number(usage.bytes), plan.already_registered ? 0 : compressed.length, limitBytes);
    if (mode === "--commit" && !plan.already_registered && capacity.status === "hold") {
      throw new Error(`登録保留。予測使用量が無料枠の85%以上です（${capacity.projected_bytes} / ${limitBytes} バイト）。`);
    }
    let migration;
    if (plan.previous_version !== null && !plan.already_registered) {
      const {rows: [previous]} = await db.query<{digest: string}>(
        "SELECT digest FROM editions WHERE book_id=$1 AND version=$2 FOR UPDATE", [id, plan.previous_version]);
      const saved = await restore(db, id, plan.previous_version, previous.digest);
      migration = await planMigration(db, owner, JSON.parse(saved.toString("utf8")), doc);
    }
    const result = { ...plan, id, version, cover, capacity, compressed_bytes: compressed.length,
      migration: migration?.counts };
    if (mode !== "--commit" || plan.already_registered) {
      await db.query("ROLLBACK");
      return result;
    }
    if (plan.previous_version === null) {
      await db.query("SET CONSTRAINTS books_current_edition DEFERRED");
      await db.query("INSERT INTO books(book_id,owner_id,current_version) VALUES ($1,$2,$3)",
        [id, owner, version]);
    }
    await db.query(`INSERT INTO editions(book_id,version,format,digest,compressed_bytes,review_digest)
      VALUES ($1,$2,$3,$4,$5,$6)`, [id, version, doc.format, digest, compressed.length, sha256(approval)]);
    const chunkSize = 256 * 1024;
    for (let offset = 0; offset < compressed.length; offset += chunkSize) {
      await db.query("INSERT INTO edition_chunks(book_id,version,part,payload) VALUES ($1,$2,$3,$4)",
        [id, version, offset / chunkSize, compressed.subarray(offset, offset + chunkSize)]);
    }
    await restore(db, id, version, digest);
    await migration?.apply();
    const search = [title, author, edition, ...categories, overview, thesis]
      .join("\n").normalize("NFKC").toLowerCase();
    await db.query(`UPDATE books SET current_version=$2, metadata=$3, normalized_search=$4, cover_key=$5
      WHERE book_id=$1`, [id, version, JSON.stringify(doc.book), search, cover]);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
