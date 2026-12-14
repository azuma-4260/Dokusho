import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BookDocument } from "./book.d.ts";
import { reviewCoverage } from "./coverage.ts";
import type { Block } from "./structure.ts";

export function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readRows(path: string) {
  if (!existsSync(path)) throw Error(`${path} がないため、原文と処置は未検査です`);
  const bytes = readFileSync(path);
  const rows = bytes.toString("utf8").split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      const row = JSON.parse(line);
      if (typeof row?.block === "string" && row.block.trim()) return [row];
    } catch {
      throw Error(`${path} の ${index + 1} 行目が正しいJSONではありません`);
    }
    throw Error(`${path} の ${index + 1} 行目に段落IDがありません`);
  });
  return { rows, hash: sha256(bytes) };
}

export function reviewSources(book: BookDocument, dir: string) {
  const manifest = join(dir, "manifest.json");
  if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).complete !== true) {
    throw Error("構造化が完了していないため、原文は未検査です");
  }
  const { rows: blocks, hash: blocksHash } = readRows(join(dir, "blocks.jsonl"));
  if (!blocks.length) throw Error("段落がないため、原文は未検査です");
  const index = new Map<string, Block>();
  for (const row of blocks) {
    if (index.has(row.block)) throw Error(`段落ID ${row.block} が重複しています`);
    if (typeof row.raw !== "string" || !row.raw.trim()) throw Error(`${row.block} に原文がないため、未検査です`);
    index.set(row.block, row);
  }

  const coverage = readRows(join(dir, "coverage.jsonl"));
  const { processed, errors } = reviewCoverage(blocks, coverage.rows);
  for (const source of book.sources) {
    const label = `出典 ${source.id}（${source.block}）`;
    const row = index.get(source.block);
    if (!row) {
      errors.push(`${label} の段落がありません`);
      continue;
    }
    if (!row.raw.includes(source.quote)) errors.push(`${label} の引用が原文の連続した箇所と一致しません`);
    if (source.chapter !== row.chapter) errors.push(`${label} の章が一致しません`);
    if (source.section !== row.section) errors.push(`${label} の節が一致しません`);
    if (source.page !== row.page) errors.push(`${label} のページが一致しません`);
  }
  return { processed, total: blocks.length, errors, hashes: { blocks: blocksHash, coverage: coverage.hash } };
}
