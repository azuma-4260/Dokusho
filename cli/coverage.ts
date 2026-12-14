import type { Block, Extraction } from "./structure.ts";

type Row = Extraction["coverage"][number];

function nonblank(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}

export function reviewCoverage(blocks: Block[], rows: Row[], phase: "抽出" | "照合" = "照合") {
  const ledger = new Map<string, Row[]>();
  const errors: string[] = [];
  for (const { block } of blocks) {
    if (ledger.has(block)) errors.push(`${block} の段落IDが重複しています`);
    ledger.set(block, []);
  }
  for (const row of rows) {
    const entries = ledger.get(row.block);
    if (entries) entries.push(row);
    else errors.push(`${row.block} は原文の範囲外です`);
  }

  let processed = 0;
  for (const [block, entries] of ledger) {
    if (!entries.length) {
      errors.push(`${block} の処置がありません`);
      continue;
    }
    if (entries.length > 1) {
      errors.push(`${block} の処置が重複しています`);
      continue;
    }
    const { status, ids, why } = entries[0];
    const before = errors.length;
    if (!["採用", "重複", "余談", "非本文", "保留"].includes(status)) {
      errors.push(`${block} の処置が不明です`);
      continue;
    }
    if (status !== "採用" && !nonblank(why)) errors.push(`${block} の処置に理由が必要です`);
    if ((status === "採用" || status === "重複") &&
        (!Array.isArray(ids) || !ids.length || !ids.every(nonblank))) {
      errors.push(`${block} の${status === "重複" ? "統合先" : "採用先"}が必要です`);
    }
    if (status === "保留") {
      if (phase === "照合") errors.push(`${block} は保留です`);
    } else if (errors.length === before) {
      processed++;
    }
  }
  return { processed, errors };
}
