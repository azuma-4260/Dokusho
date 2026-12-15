import { Client } from "pg";
import { importBook } from "./import.ts";

const [path, dir, flag, review, mode] = process.argv.slice(2);
const { DOKUSHO_DATABASE_URL, DOKUSHO_OWNER_ID } = process.env;
if (process.argv.length !== 7 || flag !== "--review" || (mode !== "--dry-run" && mode !== "--commit")) {
  console.error("使い方: npm run import -- 書籍.json 作業ディレクトリ --review 承認.json --dry-run|--commit");
  process.exitCode = 1;
} else if (!DOKUSHO_DATABASE_URL || !DOKUSHO_OWNER_ID) {
  console.error("DOKUSHO_DATABASE_URL と DOKUSHO_OWNER_ID を指定してください。");
  process.exitCode = 1;
} else {
  const db = new Client({ connectionString: DOKUSHO_DATABASE_URL });
  try {
    await db.connect();
    const result = await importBook(db, DOKUSHO_OWNER_ID, path, dir, review, mode);
    console.log(result.already_registered ? "登録済み" : mode === "--commit" ? "登録完了" : "事前確認のみ", result);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "登録に失敗しました。");
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
