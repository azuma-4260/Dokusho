# Claude Code または agy から書籍レビューを再開する

Codex の残量にかかわらず、進行役は Claude Code と agy のどちらでも務められます。新しいタブは不要です。リポジトリ直下で Node.js 24.2 以上を使います。スキル定義は Codex と agy からは `.agents/skills/book-review/`、Claude Code からは `.claude/skills/book-review/` で同じ内容を参照できます。

## 進行役に渡す依頼文

> 『具体と抽象』の独立レビューを再開してください。docs/BOOK-REVIEW-RESUME.md と .agents/skills/book-review/SKILL.md を読み、Codex を起動せず、まず件数を確認してください。送信先と代替担当について私が許可した範囲で、未完了の作業だけを実行してください。原稿や指摘、ログを画面に表示しないでください。登録はしません。

## 進行役が実行するコマンド

書名だけを渡すと、既存の検査を再実行して件数を表示します。モデルは呼び出しません。構造化が済んでいれば初回の作業記録も作成します。終了コード 0 は、このコマンドが正常に終了したことだけを表します。登録の可否は元のレビュー手順で判定します。

```sh
node scripts/book-review.mjs '具体と抽象'
```

[記録と再開の手順](../.agents/skills/book-review/references/files.md)に従い、版ごとの availability.json に実際の推論先、認証と送信許可の確認結果を記録します。契約内で使えることを確認してください。コマンドは契約残量や追加課金の設定を判定できません。CLI の利用許可と、別の担当を代行することへの同意は別々に扱います。CLI の利用可否と版の確認や、`availability.json` の初期化は機械実行できます（本人の明示許可を受けた CLI だけを `--authorize` に渡してください）。

```sh
node scripts/book-review.mjs --probe
node scripts/book-review.mjs '具体と抽象' --init-availability --authorize claude,agy
```

次の例はそれぞれ、指定した担当の未完了分を **1件だけ** 実行します。同じコマンドで次の1件に進みます。`--all` を付けると、指定した担当で現在開放されている段階の未完了分を、1件ごとに独立セッションと検証を保ったまま連続実行します（途中で失敗した場合はその時点で停止し、完了済みの結果はそのまま残ります）。さらに `--route` を使うと、許可済みの担当割り当てに従って `extract` → `reading` → 骨格照合の全段階を1コマンドで連続進行できます（各担当の推論深さは `--effort-map`、モデルは `--model-map` で指定可能）。実行ごとに独立したセッションを作り、トークン使用量と入力バイト数の数値記録を `usage.jsonl` に保存します。書籍ごとに進行役は一人に限り、元のコマンドと並行して実行しません。

```sh
node scripts/book-review.mjs '具体と抽象' --cli agy --role reading
node scripts/book-review.mjs '具体と抽象' --cli claude --role extract --consent "$REVIEW_CONSENT"
node scripts/book-review.mjs '具体と抽象' --cli agy --role antigravity --all
node scripts/book-review.mjs '具体と抽象' \
  --route extract=agy,reading=agy,codex=claude,claude=claude,antigravity=agy,reader=agy \
  --effort-map extract=low,reading=low,default=medium \
  --consent "$REVIEW_CONSENT"
```

モデルを固定したい場合は `--model` を付けられます。未指定のときは各 CLI の既定モデルを使います。指定する場合は表示名ではなく CLI が受け付けるモデル ID（`agy models` の左列など）を渡してください。推論の深さを変えたい場合は `--effort` を付けられます。未指定のときは各 CLI の既定値を使い、実行結果 JSON に実効の `effort`（指定値または `default`）を記録します。指定できる値は `claude` が `low`・`medium`・`high`・`xhigh`・`max`、`agy` はそれらに `none` を加えた6種類です。実行時は Claude Code には `--restricted`・`--safe-mode`・専用の短い `--system-prompt` と、画像がない担当には `--tools ""`（画像がある担当には `--tools Read`）を渡し、agy には `--sandbox` を渡します。原文は起動引数に含めません。画像のない Claude Code にはプロンプトキャッシュが効きやすいよう共通データ（`book.json`・`blocks.jsonl`・`coverage.jsonl` 等）を先頭、固有データ（`task.json`・先行結果）を末尾に揃えて標準入力で渡し、画像がある場合と agy では専用フォルダを読ませます。親の会話を引き継ぐ環境変数は取り除きます。

Codex の自動承認審査を有効にしている場合は、リポジトリ直下の `.codex/rules/book-review.rules` でレビュー用スクリプトと認証・残量確認コマンドを許可対象にしています。会話内で外部送信の明示承認が必要になった場合は、1件ごとではなく対象版の独立レビュー全体（全送信先と全データ種別）をまとめて1回で確認してください。

REVIEW_CONSENT には本人が代替を認めた記録を指す値を設定します。未設定なら代替を実行できません。実際の CLI 名とモデルは結果に残ります。

|段階|担当を指定する値|利用できる CLI|
|---|---|---|
|原文抽出|extract|本人が代替に同意した claude または agy|
|グラフ読解|reading|claude または agy|
|原文との照合|codex|本人が代替に同意した claude または agy|
|論証の検査|claude|claude|
|骨格と構成の照合|antigravity|agy|
|四問の採点|reader|claude または agy|

全章グループの原文抽出（`extract`）、骨格の初読（`reading`）、A・B・C・Dによる骨格の独立照合の順に進めます。骨格の照合は各担当が1回ずつ行います。codex の照合を代行する場合は同じ CLI と同意記録で統一します。

実行に失敗した場合は、その版の reviews 配下の attempt- で始まるフォルダに記録が残ります。検証に失敗した応答は invalid.json に退避され、その実行で書き換えた availability.json も元に戻します。原因を確認するまで自動で再試行しません。異常終了で対象書直下の .review-resume.lock が残った場合は、進行役と子プロセスの終了を確認してから、その空ディレクトリだけを取り除きます。

登録の可否を確かめるときは `node .agents/skills/book-review/scripts/run.mjs '具体と抽象'` の終了コードを使います。

全員の判定が済んだら、`--triage` で指摘と関連する原文・要素だけをまとめた `r0/triage.json` を機械生成できます。進行役は原文と指摘を照合し、採否と最小パッチを書いた JSON を `--apply-decision` に渡すと、`r0/decision.json` の組み立てから修正後の機械検査・承認検証まで1コマンドで完了します。人による口頭試験とデータベースへの登録は行いません。

```sh
node scripts/book-review.mjs '具体と抽象' --triage
node scripts/book-review.mjs '具体と抽象' --apply-decision /path/to/patch.json
```

## 前版の原文抽出を利用する

まず推論を行わずに初回の予定件数と入力の文字数を確認できます。前版がない場合は `--reuse-extract v1` を省きます。

```sh
node scripts/book-review.mjs '具体と抽象' --estimate --reuse-extract v1
```

`plannedWithQuotes` は再利用分を差し引いた合計、`plannedCalls` は予定実行回数、`payloadBytes` と `estimatedInputTokens` は圧縮後の送信バイト数と入力トークンの概算です。初回の全作業を対象にしています。画像、指示文、抽出回答、追加要求、やり直し、修正後の検査は含めません。料金の見積もりには使えません。

次の操作では、入力が一致する前版の抽出だけを取り込みます。前版の担当・セッション・モデルと検証記録への参照を残します。原画像とOCR注記の記録、位置、全段落、担当範囲、結果のハッシュを照合し、変更があれば取り込みを止めます。前版が旧形式（章単位や旧章グループ単位）で保存されている場合も、該当グループの全段落が揃って検証に通れば合算して取り込めます。前版の読解回答、照合結果、承認、送信許可は移しません。抽出基準が変わった場合は取り込まず、新しく抽出してください。

```sh
node scripts/book-review.mjs '具体と抽象' --reuse-extract v1
node scripts/book-review.mjs '具体と抽象'
```

## 同じ版の骨格レビューを引き継ぐ

同じ版の旧作業先で骨格レビューを終えている場合は、その照合記録を引き継げます。作業先の `reviews/` 直下にある、元の記録フォルダの64桁の16進名を `REVIEW_DIR` に設定します。

```sh
node scripts/book-review.mjs '具体と抽象' --reuse-skeleton "$REVIEW_DIR"
```

コマンドは構造化の入力、照合範囲、担当の完了記録とそのハッシュを確認します。一致した担当記録は、当時の実行者と元の記録を追える形で引き継ぎます。その後は同じ手順で各指摘の扱いを記録し、修正後の機械検査と登録判定を実行します。

## 担当ごとの入力範囲

送信先と本人の同意を確認し、今回の作業先に availability.json を用意した後で、担当を指定します。

```sh
node scripts/book-review.mjs '具体と抽象' --cli agy --role reading
```

- 原文抽出（`extract`）では、`blocks.jsonl` から章グループを決めます。最大10章・180段落・15,000文字が目安です。1章だけでこの目安を超える場合は、その章を一つのグループにします。OCR に未解決（`unresolved`）がないページは原画像（PNG）を添付せず、OCR 注記と原文だけで抽出します（全ページに原画像を添付したい場合だけ `--with-images` を指定します）。Aはグラフを見る前に全グループの抽出を終えます。
- Dの初読（`reading`）に渡す骨格は、最上位命題（`roots`）、最上位範囲の接続（`scope: "root"`）、用語、問題点です（冗長な `sources` 一覧と骨格外の子IDは除きます）。Dはこのグラフから四問に答えます。口頭試験は別途行います。
- A・B・C・Dは、同じ骨格を根拠となる原文と照合します。Aには先に抽出した主張を1つの `claims.json` にまとめて渡し、Dの採点担当には初読の回答を渡します。`blocks.jsonl` は直前行と同一の章・節・ページを省略し、`coverage.jsonl` は採用以外の行だけを渡し、`book.json` の出典は機械検証済みの章・節・ページを省いてトークンを削減します。
- モデル出力では `ids` と `blocks` の全件書き写しと `quoteRange` の手動計算を廃止し、配布範囲と `scopeHash` は実行側が保証します。代わりに要注意項目（`implicit`・`interpretation`・`issues`・複数前提接続）ごとの判定と該当段落 `raw` からの最短連続抜粋 `quote`（`checks` 配列）を出力させ、スクリプトが `quoteRange` を機械算出して原文 `raw` と照合します。
- 例外的な遠方参照で根拠が足りない場合だけ、上限1回まで `completed: false` と `needBlocks` を返せます。上限を超えた要求や `unchecked` が空でない結果は保留（未シール）になり、自動合格させません。
- 修正後の書籍JSONと段落台帳は `r1` に保存します。最終版が機械検査に合格し、全指摘の扱いと理由がそろうと、対象書の直下に `review-ready.json` を作ります。未解決の指摘は、重大度と理由を承認記録に残します。
