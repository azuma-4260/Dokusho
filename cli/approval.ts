type Hashes = { book: string; blocks: string; coverage: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function checkApproval(record: unknown, hashes: Hashes): void {
  if (!isRecord(record)) throw Error("承認記録が不正です");
  for (const key of ["book", "blocks", "coverage"] as const) {
    if (!isRecord(record.hashes) || record.hashes[key] !== hashes[key]) {
      throw Error(`${key} のハッシュが承認記録と一致しません`);
    }
  }

  if (record.sourceChecked !== true) throw Error("原文の確認が済んでいません");
  for (const role of ["codex", "claude", "antigravity"]) {
    const review = isRecord(record.reviews) && record.reviews[role];
    if (!isRecord(review) || review.completed !== true) throw Error(`${role} の検査が未完了です`);
    if (review.mainArgumentsChecked !== true) throw Error(`${role} が主要論証を確認していません`);
  }

  if (!Array.isArray(record.findings)) throw Error("指摘の一覧が必要です");
  for (const finding of record.findings) {
    if (!isRecord(finding) || typeof finding.id !== "string" || !finding.id.trim()) {
      throw Error("指摘にIDが必要です");
    }
    const { id, severity, state, reason } = finding;
    if (severity !== "critical" && severity !== "major" && severity !== "minor") {
      throw Error(`指摘 ${id} の重大度が不正です`);
    }
    if (state !== "open" && state !== "resolved") throw Error(`指摘 ${id} の状態が不正です`);
    if (state === "open" && severity !== "minor") throw Error(`指摘 ${id}（${severity}）が未解決です`);
    if (typeof reason !== "string" || !reason.trim()) throw Error(`指摘 ${id} の処置に理由が必要です`);
  }
}
