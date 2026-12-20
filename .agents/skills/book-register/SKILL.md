---
name: book-register
description: Dokusho で独立レビューを終えた一冊を本棚に登録する。新版への更新、登録前の容量やメモの移行の確認、同じ版が登録済みかの確認にも使う。
---

# 承認された版を本棚に登録する

リポジトリのルートで作業する。実データは Git 管理外の books/ 内に置く。原稿、メモ、指摘、ログ、認証情報は表示せず、外部のモデルに送らない。

## 登録する版を確かめる

1. 書名と指定された版から対象を一冊に絞る。同名の候補があればフォルダ名で特定してから進む。[引き渡し手順](../book-review/references/files.md)に従い、構造化やレビューと同時に作業しない。対象書直下に review-ready.json がなければ、未承認として止め、[book-review](../book-review/SKILL.md) に戻す。
2. 再実行前にも手順3で対象を照合する。対象フォルダの正確な名前を title に設定し、`node .agents/skills/book-review/scripts/run.mjs "$title"` を実行する。終了コードが 0 で「登録可」の場合だけ、更新後の review-ready.json を読む。未解決の指摘が残っていても、この判定に従う。人による口頭試験の合否は別に扱う。
3. Node.js の JSON.parse と realpathSync を使い、記録の round と approval を同名の変数に読み込む。JSON をシェルで評価しない。両方と手順4の全ファイルの実パスが対象書の同じ版の reviews 内にあり、book.json の book.id と book.version が依頼に合うことを確認する。修正前の版や作業中のファイルを代用しない。
4. [sum](../book-review/scripts/jobs.mjs) で round 内の book.json、blocks.jsonl、coverage.jsonl と承認ファイルを読み、順に hashes.book、hashes.blocks、hashes.coverage、approvalHash と照合する。不一致や検査失敗があれば登録を止める。

```sh
npm run validate -- "$round/book.json" "$round" --review "$approval"
```

## 登録前に確認する

[容量確認とバックアップ](../../../docs/BACKUP.md)に従い、DOKUSHO_DATABASE_URL と DOKUSHO_OWNER_ID が利用者の指定または設定済みの登録先と所有者を指し、DOKUSHO_DB_LIMIT_BYTES が無料枠のうち使える上限をバイト単位で示すことを確認する。確認できなければ止める。事前確認でも DB に接続する。

```sh
npm run import -- "$round/book.json" "$round" --review "$approval" --dry-run
```

- 失敗したら原因を報告して止める。already_registered が真なら容量警告にかかわらず「登録済み」として終了する。
- 初回も新版も、未登録の版では capacity.status が hold（85%以上）なら保留する。warning（70%以上85%未満）なら警告を伝える。見込みには索引などの増加を含まない。
- 新版では previous_version と migration を確認する。引き継ぐメモ（inherited）、旧版だけに残すメモ（oldOnly）、判断を保留するメモ（pending）の件数を分けて伝える。
- 確認だけの依頼なら「事前確認のみ」と報告して終了する。

## 登録して結果を確かめる

登録を依頼された場合だけ、同じ入力と接続先で次を実行する。直前に手順4の照合を繰り返す。入力や接続先が変わった場合は最初から確認する。

```sh
npm run import -- "$round/book.json" "$round" --review "$approval" --commit
```

終了コードと出力を確認する。「登録完了」の後は同じ事前確認を再実行し、対象の id と version が一致し、already_registered が真であることを確かめる。通信が途切れた場合も、再登録の前に同じ方法で状態を調べる。一致しない場合や確認できない場合は再登録せず、結果は未確認と伝える。

書名、版、登録結果、容量の見込みと上限、警告、メモの移行件数を報告する。移行件数には登録時の結果を使い、確認だけなら予定と明記する。本棚の画面を開いていない場合は表示まで確認したと書かない。
