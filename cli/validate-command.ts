import { readFileSync } from "node:fs";
import { logicalCycles } from "./logical-cycles.ts";
import { validateBook } from "./validate.ts";

function run(path: string): number {
  try {
    const input: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (validateBook(input)) {
      for (const { scope, nodes, edges } of logicalCycles(input.edges)) {
        console.warn(`要確認：範囲 ${scope} で論理が循環しています。命題 ${nodes.join(", ")}、接続 ${edges.join(", ")}。`);
      }
      console.log("書籍JSONの形式と内部参照の検査に通りました。");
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

if (process.argv.length === 3) {
  process.exitCode = run(process.argv[2]);
} else {
  console.error("使い方: npm run validate -- 書籍.json");
  process.exitCode = 1;
}
