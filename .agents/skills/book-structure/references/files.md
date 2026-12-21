# ファイルの受け渡し

## 入力

対象は books/ 直下の書名または YYYYMMDD_書名。Gitで除外した実ディレクトリを使う。
- PNG/ の画像は末尾番号が1から連続する。OCR/text.txt は UTF-8。位置は改行を含むUnicodeコードポイント数で、0始まり、end は含めない。白紙は長さ0にする。
- OCR/source-map.json は次の2形式を受け付ける。どちらも画像順に並べ、各画像に source、sha256、start、end を記録する。
  - 配列形式では、画像ごとの本文に接続用の改行を含め、全体を隙間なく覆う。
  - オブジェクト形式では `{"unit":"Unicode code point","origin":0,"end_exclusive":true,"images":[…]}` の images に配列を置く。各画像の separator_before に直前の接続用の改行を記録する。先頭は空文字列、以降は空文字列または改行（LF）1〜2個とする。前の end から今回の start までの文字列と一致させる。この改行は画像ごとの本文には含めない。
- OCR/checked/画像のSHA-256.json は同じ source、sha256、該当範囲と一致する text、配列 notes、corrections、空配列 unresolved、status が checked または照合済み。OCRの比較用に正規化した位置は使わない。形式や接続処理が異なり照合できないときは止める。状態の書き換えで通さない。
- 注記の位置と本文を突き合わせる。図表、吹き出し、脚注が論証に必要で引用可能な文字が本文になければ、OCR担当に原画像との再照合と転記を戻す。注記から引用を創作しない。

## 対象フォルダの map.json

```json
{"id":"demo","version":1,"chapters":[
  {"id":"c01","title":"第一章","parts":[{"start":0,"section":"序","page":"3"},{"start":80,"page":null}]},
  {"id":"c02","parts":[{"start":130}],"context":["c01"]}
]}
```

例の位置を本文に合わせる。最初は0、次の start または末尾までを一部分とする。節、紙面ページ、段落境界が空行で表されない箇所で分ける。ページ不明は null。画像番号から推測しない。章IDは c と数字で固定し、長章の分割にも別IDを使う。章題は共通でよい。context には抽出時に参照した他の範囲のIDを列挙する。任意の revision でその章だけ再抽出できる。問い、暫定命題、話者、用語候補も map.json に残す。

`--blocks-only` を付けてスクリプトを実行すると、章案の抽出を行わず `raw.txt`・`blocks.jsonl`・`locations.jsonl` の生成だけで終了コード0で停止する。詳細作成前に暫定骨格を凍結する場合は、`map.json` に `skeleton` オブジェクト（`roots`: `id`/`title`/`text`/`chapters`/`blocks`、`terms`: `name`/`chapters`/`usage`、`chapters`: `id`/`role`/`roots`）を記述する（`backbone` と `nonBodyOnly` は必須としない）。`skeleton` がある場合、スクリプトは詳細作成前とレビュー入力検証時に実在する章ID・段落ID・仮IDを機械検証し、各章の入力ハッシュにはその章に割り当てた `roots` の `{id, title, text}` だけを含める。`handoff.json` 確定後は骨格を生成時の記録として固定し、レビュー中は `book.json` だけを正とする。

初版は安定した英小文字始まりの書籍IDと版番号1を使う。作業先は対象フォルダの work/書籍ID/v版番号/。レビューを開始した版は固定し、更新時は版を増やす。旧版を残し、必要な章案を新しい作業先へコピーして再検査する。

## 機械補助コマンド（トークン最適化経路）

`node .agents/skills/book-structure/scripts/run.mjs '書名'` に次のフラグを渡すと、手作業の転記や文字位置計算を機械処理へ移しつつ、標準形式の `map.json`・`cXX.json`・`merge.json` を生成できる（生成物は従来の通常実行・`book-review` の `verify()` と完全互換）。本文は既定では標準出力に出さず、`books/` 配下の作業ファイルへ保存する。

- `--scan [--pages 1-6,125-128] [--notes] [--stdout]`: `OCR/text.txt`・`source-map.json`・`checked/*.json` を走査し、`work/scan.txt` にページ別の文字位置範囲・冒頭抜粋・見出し候補・注記件数を出す。`--pages` 指定ページだけ全文を展開し、`--notes` で全注記一覧を含める。
- `--map [--in <file>]`: 標準入力またはファイルから短縮マップ仕様（`image` 1始まり、`anchor`、または検証済み `images:[from,to]` + `pages:{"5":"3"}`）を読み、正確な Unicode コードポイント `start` を計算して `map.json` を書き出し、`--blocks-only` まで実行する。ページ番号が未指定の区間は `page: null` となり、画像番号から推測しない。
- `--pack [c01,c02] [--stdout]`: 未作成または更新が必要な章（指定時はその章）について、重複ヘッダと `raw`/`clean` 二重出力を省いた圧縮章パケットを `work/書籍ID/v版番号/packets/cXX.txt` に生成する。段落は `B1`..`Bn`、複数文は文番号 `1:`..`k:` で出力し、該当画像の OCR `notes`・割当 `skeleton`・`context` 章の要旨だけを添付する。
- `--draft cXX [--in <file>]`: 短縮章案 JSON を読み込み、標準形式の `cXX.json` を生成して即時検査する。`input` ハッシュは自動計算し、`children: []` や空配列は補完する。`refs` には `"B3"`（段落全体）・`"B3:1-2"`（文番号範囲）・`"B3@開始語..終了語"` / `"B3@抜粋"`（改行跨ぎ対応の原文切り出し）・`"c01.s01.p01.b01:2"`（他章参照）を使え、`sources`（`chapter`/`section`/`page`/`quote`）を重複排除して自動生成する。`coverage` は引用された自章段落を自動で `採用` にするため、非採用段落（`重複`/`余談`/`非本文`/`保留`）だけを記載すればよい（処置漏れ・形式誤り・長文転記警告はその場で検出する）。
- `--pack-merge [--stdout]`: 全章案から出典本文と台帳を除いた圧縮統合ダイジェスト（未解決参照・最上位候補・重複用語・新版時の前版差分）を `packets/merge.txt` に生成する。
- `--merge [--in <file>] [--no-run]`: 短縮統合 JSON から標準形式の `merge.json` を生成し、既定でそのまま最終統合・`validate`・`handoff.json` 生成まで完了する。`book.id`/`version` と `input` ハッシュを自動補完し、`nodes`/`edges`/`terms`/`issues` に既存 ID を書いた場合は変更項目だけ渡す部分パッチとして章案と合成する。`aliases` を渡すと参照先・統合先出典・該当章案の `coverage.ids` まで機械的に書き換える。`version > 1` で前版 `book.json` がある場合は、維持・統合された旧 ID の `previous` を自動生成し、前版から消えた ID だけ `previousOverrides` を必須要求する。
- `--reading [r1,r2] [--stdout]`: `book.json` から `批判` を非表示にし出典本文を省いた読解点検用グラフを `packets/reading.txt` に出力する。
- `--estimate`: 従来経路と最適化経路の入出力バイト数を原文を出さずに JSON で比較出力する。

## 作業先で Codex が書くもの（標準形式）

pending.json は作成または更新が必要なファイルの拡張子を除いた名前と入力ハッシュの対応。各案の input に対応する値を入れる。変更時は以前の案との差を原文と照合してから更新する。ハッシュだけを付け替えない。手修正を保存し、途中の案は別名で書き終えてから置き換える。

章案 c01.json の最小例を示す。各配列の要素は書籍スキーマに従い、claims は nodes、relations は edges に対応する。全章で重ならないIDを使う。出典は blocks.jsonl の raw の連続部分から主張や接続の裏付けに必要な最短範囲だけを抜粋し、長い段落の全文転記を避ける（離れた引用は分ける）。段落IDの p は部分の通し番号。locations.jsonl の各行で段落IDから本文中の start、end と該当する画像名 images を引ける。

```json
{"input":"…","claims":[{"id":"c01a","title":"耐寒性","text":"青い種は寒さに強い。","children":[],"origin":"explicit","refs":["c01s"]}],
 "sources":[{"id":"c01s","chapter":"第一章","section":"序","page":"3","block":"c01.s01.p01.b01","quote":"青い種は寒さに強い。"}],
 "relations":[],"issues":[],"terms":[],"unresolved":[],"coverage":[{"block":"c01.s01.p01.b01","status":"採用","ids":["c01a"]}]}
```

coverage の ids は確定先。採用・重複にはID、採用以外には why を付ける。保留は検証で止まる。unresolved は章間で解決すべき参照の識別子の配列。担当と実行記録も章案に追記できる。

merge.json には input、書籍スキーマの book と roots、unresolved 配列、previous 配列を入れる。実書は fictional=false、書影なしなら cover=null。previous は初版なら空、新版なら旧IDごとに新ID候補、分割・統合・保留の判断と根拠を残す。

- 章案の各配列は自動で結合する。追加と修正だけ nodes、edges、terms、sources、issues に書く。同じIDの要素は丸ごと置き換わる。章間の接続もここに足す。
- 同一内容に統合するときは `"aliases":{"c02a":"c01a"}` で旧候補を除く。残す要素に出典を集め、参照元と台帳のIDは自分で確定先に直す。章案を直したら先に再実行する。章間参照の解決根拠は `"resolutions":{"c01":{"q1":"照合した段落IDと判断"}}` に残す。解決できなければ unresolved に残す。
- 出力の chapters/、integrations/、manifest.json、book.json、blocks.jsonl、locations.jsonl、coverage.jsonl は直接編集しない。失敗したら原因を直して同じコマンドを実行する。中断中は古い出力が混在する。

## レビューの開始前

最新の実行が終了コード0で、対象フォルダの structure-status.json が示す work と handoff.json の SHA-256 が一致し、両方の ready と manifest.complete が true のときだけ使う。handoff.json の hashes と各ファイルも再照合する。integrations/book.json の mapping と previous が対応表。validate.json は既存の検証CLIに書籍と作業先を渡した結果。警告は diagnostics に残る。変更後は必ず再実行し、以前の判定を流用しない。
