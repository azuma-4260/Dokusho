# 書籍の版と個人データの検証

`npm ci` の後に `npm test` を実行すると、空の PGlite で SQL を検証する。DB 試験だけなら `node --test db/schema.test.mjs` を使う。

## PostgreSQL で直接試す

リポジトリのルートで、PostgreSQL の一時環境を作る `pg_virtualenv` が使える場合は次を実行する。

```sh
pg_virtualenv psql -X -v ON_ERROR_STOP=1 -f db/schema.sql -f db/test.sql
```

ほかの環境では、空の試験用データベースを用意し、次のように接続先を指定する。

```sh
psql -X -d dokusho_test -v ON_ERROR_STOP=1 -f db/schema.sql -f db/test.sql
```

初めて書籍を登録するときは、書籍と初版を同じトランザクションで作る。
`db/test.sql` では、両方を挿入するまで現行版の参照先の検査を待ち、挿入後すぐに検査する。
以後は版を追加して `books.current_version` を切り替える。メモと閲覧履歴には、それぞれが参照する版番号を残す。

試験は架空のデータだけを使う。最後の `ROLLBACK` まで進み、終了コードが 0 なら成功。
試験データは残らない。テーブルは残るため、再試験には空のデータベースを使う。

## 検証結果

空の PGlite 0.6.3（PostgreSQL 19.0）で両ファイルを順に実行し、試験が完了した。
同じ書籍の版番号の重複、存在しない版や別の所有者の書籍への参照、登録済みの版の変更と削除は拒否された。
第2版に切り替えた後も、初版のメモ本文と閲覧履歴を取得できた。

## CLI で書籍を登録する

空の PostgreSQL に `db/schema.sql` を適用し、本人の情報を `owners` に登録しておく。
CLI を実行する端末で、登録用の接続先を環境変数 `DOKUSHO_DATABASE_URL` に、本人の `owner_id` を `DOKUSHO_OWNER_ID` に設定する。
接続先や原稿はリポジトリに保存しない。次のパスは手元のファイルに置き換える。

```sh
npm run import -- ../book.json ../work --review ../approval.json --dry-run
npm run import -- ../book.json ../work --review ../approval.json --commit
```

事前確認では書籍ID、現行版と登録予定の版番号、書影キー、圧縮後のバイト数、メモ件数を確認できる。
確定時にも書籍、作業ディレクトリの原文と段落台帳、承認記録を検査する。
同じ版番号で書籍ファイルのハッシュが一致すれば登録済みとして終了する。空白だけの変更でもハッシュが変われば拒否する。
メモの移行には未対応のため、その書籍にメモが1件でもあれば新版への更新を止める。

`node --test db/import.test.mjs` で架空の書籍を使って検証した。
事前確認では書籍が増えず、同じ版を再送しても1版だけ残った。同じ版番号で書名を変えると拒否された。
DBの制約で現行版の切り替えを失敗させると、新版の情報と圧縮データは残らず、旧版の書名と版番号を取得できた。
制約を外すと新版を登録できた。メモを追加した後の更新は止まり、メモの参照先も変わらなかった。
