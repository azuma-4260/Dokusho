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
