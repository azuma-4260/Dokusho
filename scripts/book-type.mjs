import { readFile, writeFile } from "node:fs/promises";
import { compile } from "json-schema-to-typescript";

const schema = JSON.parse(await readFile(new URL("../schemas/data-schema.json", import.meta.url), "utf8"));
const output = new URL("../cli/book.d.ts", import.meta.url);
const declaration = await compile({ ...schema, title: "BookDocument" }, "BookDocument");
if (process.argv.includes("--check")) {
  if (declaration !== await readFile(output, "utf8")) {
    throw new Error("書籍の型を更新してください (npm run generate:book-type)");
  }
} else {
  await writeFile(output, declaration);
}
