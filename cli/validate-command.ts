import { checkApproval } from "./approval.ts";
import { readFileSync } from "node:fs";
import { logicalCycles } from "./logical-cycles.ts";
import { reviewSources, sha256 } from "./source-review.ts";
import { validateBook } from "./validate.ts";

function run(path: string, dir?: string, approval?: string): number {
  try {
    const book = readFileSync(path);
    const input: unknown = JSON.parse(book.toString("utf8"));
    if (validateBook(input)) {
      for (const { scope, nodes, edges } of logicalCycles(input.edges)) {
        console.warn(`要確認：範囲 ${scope} で論理が循環しています。命題 ${nodes.join(", ")}、接続 ${edges.join(", ")}。`);
      }
      console.log("書籍JSONの形式と内部参照の検査に通りました。");
      if (dir === undefined) {
        console.log("原文との照合と段落の処置は未検査です。");
        return 0;
      }
      const { processed, total, errors, warnings, hashes } = reviewSources(input, dir);
      for (const warning of warnings) console.warn(warning);
      console.log(`処置済みの段落は ${processed}/${total} 件です。`);
      for (const error of errors) console.error(error);
      if (errors.length) return 1;
      if (approval !== undefined) {
        const record: unknown = JSON.parse(readFileSync(approval, "utf8"));
        checkApproval(record, { book: sha256(book), ...hashes });
        console.log("登録可。機械検査と独立レビューの承認記録を確認しました。");
        return 0;
      }
      console.log("引用と位置が原文に一致しました。意味の網羅性と登録の可否は未判定です。");
      return 0;
    }
    for (const error of validateBook.errors ?? []) {
      const field = error.params.missingProperty ?? error.params.additionalProperty;
      const pointer = field === undefined ? error.instancePath :
        error.instancePath + "/" + field.replaceAll("~", "~0").replaceAll("/", "~1");
      console.error(JSON.stringify(pointer), error.message);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
  return 1;
}

if (process.argv.length === 3 || process.argv.length === 4) {
  process.exitCode = run(process.argv[2], process.argv[3]);
} else if (process.argv.length === 6 && process.argv[4] === "--review") {
  process.exitCode = run(process.argv[2], process.argv[3], process.argv[5]);
} else {
  console.error("使い方: npm run validate -- 書籍.json [作業ディレクトリ [--review 承認.json]]");
  process.exitCode = 1;
}
