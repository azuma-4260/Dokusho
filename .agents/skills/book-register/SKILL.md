---
name: book-register
description: Dokusho で独立レビューを終えた一冊を本棚に登録する。新版への更新、登録前の容量やメモの移行の確認、同じ版が登録済みかの確認にも使う。
---

# 承認された版を本棚に登録する

リポジトリ直下で [scripts/run.mjs](scripts/run.mjs) だけを実行する。通常時は他の資料や `books/` 内を開かず、照合コマンドや `npm run validate` / `npm run import` を個別に実行しない。原稿、メモ、指摘、ログ、認証情報は表示せず、外部のモデルに送らない。

```sh
node .agents/skills/book-register/scripts/run.mjs '書名またはフォルダ名'            # 事前確認のみ（既定）
node .agents/skills/book-register/scripts/run.mjs '書名またはフォルダ名' --commit   # 登録実行
```

- 依頼で書籍 ID や版が指定されたら `--id <ID>` や `--version <版>` を付ける。
- 利用者から接続先・所有者・無料枠上限の指定がある場合は、`DOKUSHO_DATABASE_URL`、`DOKUSHO_OWNER_ID`、`DOKUSHO_DB_LIMIT_BYTES` と一致することを確認してから実行する。容量やバックアップの詳細手順が必要なときだけ [BACKUP.md](../../../docs/BACKUP.md) を参照する。
- スクリプトが対象特定、ロック（`.book-review.lock`・`.review-resume.lock`）不在確認、`book-review` 再実行、実パスと4種ハッシュの照合、検証、DB 事前確認、`--commit` 時の再照合・登録・事後確認（通信切断時の状態確認を含む）まで一括実行し、結果を1行の JSON で返す。

## 結果の報告

`status` に応じて次を伝える。

- `dry_run`: 事前確認のみ。
- `already_registered`: 容量警告にかかわらず登録済み。
- `hold`: 無料枠の 85% 以上で保留（`--commit` でも未登録）。
- `registered`: 登録完了。`commit_interrupted: true` なら応答前に通信が途切れたが再確認で登録済みと一致した旨と移行実績件数が未取得である旨を添える。
- `unverified`: 再登録せず結果未確認と原因を報告して止める。
- `error`: 原因を報告して止める。`candidates` があればフォルダ名の特定を依頼する。`next: "book-review"` なら [book-review](../book-review/SKILL.md) に戻す。

報告には書名、版、登録結果、容量の見込みと上限（索引などの増加は含まない旨）、警告、メモの移行件数（`inherited` / `oldOnly` / `pending` と予定・実績の別）を含める。本棚の画面を開いていない場合は表示まで確認したと書かない。
