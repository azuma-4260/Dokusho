export function checkLimit(limitBytes: number) {
  if (!Number.isSafeInteger(limitBytes) || limitBytes <= 0) {
    throw new Error("DOKUSHO_DB_LIMIT_BYTES に無料枠のバイト数を正の整数で指定してください。");
  }
}

export function assessCapacity(usedBytes: number, addedBytes: number, limitBytes: number) {
  checkLimit(limitBytes);
  const projected = usedBytes + addedBytes;
  if (!Number.isSafeInteger(usedBytes) || usedBytes < 0 || !Number.isSafeInteger(projected)) {
    throw new Error("DBの使用量を確認できません。");
  }
  const percent = BigInt(projected) * 100n;
  const limit = BigInt(limitBytes);
  const status = percent >= limit * 85n ? "hold" : percent >= limit * 70n ? "warning" : "ok";
  return { status, used_bytes: usedBytes, projected_bytes: projected, limit_bytes: limitBytes } as const;
}
