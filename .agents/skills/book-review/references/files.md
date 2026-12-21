# 記録と再開の手順

## 開始

進行役だけがコマンドを実行する。書名の完全一致を優先し、次に先頭の年月日と下線を除いて探す。候補の確認にはフォルダ名だけを使う。実行中は構造化や他の進行役を同時に動かさない。異常終了で対象書直下の空ディレクトリ `.book-review.lock` が残った場合は、実行中の進行役がいないことを確認してからその空ディレクトリだけを取り除く。

[構造化の形式](../../book-structure/references/files.md)に従い、スクリプトが structure-status.json、handoff.json、manifest.json、原画像、照合記録、入力と成果物を検査する。章案と統合案を一時領域で再結合し、出力と対応表を照合する。構造化時の work/書籍ID/v版番号 を W と呼ぶ。W/reviews/ を作った版は凍結する。OCRや章案に戻す場合は版を増やし、過去の修正も新しい章案・統合案に反映して再構造化する。

終了コード0だけが登録可。例外が起きたときは対象書直下の review-error.json に残る詳細を非公開で確認する。それ以外では作業を続ける。W/reviews/status.json の dir が今回の記録先、round が現在の候補（r0、r1…）。パスはリポジトリ直下からの相対パス。入力と基準のハッシュが変わると別の dir になる。旧版の承認と変更記録は保存する。同じ版で修正前の書籍・原文・台帳と担当範囲が一致する場合は、`--reuse-skeleton` で封印済みの骨格レビュー記録を取り込める。過去の承認を流用せず、採否と修正を記録して改めて発行する。前版の原文抽出だけは、抽出基準が同じであれば、[再利用の手順](../../../../docs/BOOK-REVIEW-RESUME.md)で検証して取り込める。構造化の不一致は手元の出力を書き換えて通さない。

## 担当への依頼

dir/progress.json の tasks を読み、missing にある作業だけを行う。先に CLI ごとの利用可否、版、送信許可、利用できない理由、対象、代替の本人判断を dir/availability.json に記録する。codex、claude、antigravity をキーに、各値に available（指定CLIで実行できるか）、version（実行版）、destination（推論先）、authorized（実際の実行先が許可済みか）を入れる。可否は真偽値にする。代替時は available を false とし、reason、consent、replacement（代替CLI名）を加える。本人の決定を指す consent は各担当の記録とそろえる。許可がない場合は該当作業を未完のまま保留する。読解担当は利用可能な許可済み環境で別に起動する。出力先は dir からの相対パス file。各担当に自分の作業だけを渡し、渡した入力以外にアクセスさせない。会話履歴を継承させない。作業ごとに別のセッションを使う。

1. 原文抽出（`extract`）は `blocks.jsonl` から決定論的に決まる章グループ（最大10章・180段落・15,000字目安、単独超過は1章）単位で実行し、W/blocks.jsonl の対象原文（省略した章・節・ページは直前行と同一）、前後境界、OCR注記だけを渡す。原画像（PNG）はOCRに未解決（`unresolved`）があるページか明示指定（`--with-images`）があるときだけ添付する。map.json、章案、候補、台帳を渡さない。`extract` が全件完了するまで以降は開放しない。
2. グラフ初読（`reading`）では、D が `r0/graph.json` の骨格（冗長な `sources` 一覧と骨格外の子IDを除いた軽量版）だけを読んで四問に答える（`findings` なし）。
3. 骨格の独立照合（`skeleton`）では、A・B・C・D が最上位命題、最上位接続、用語、問題点を各1回ずつ原文と照合する。A には全章グループの抽出を1つの `claims.json` にまとめて渡し、D の採点には初読の回答を渡す。`coverage.jsonl` は採用以外の行だけを渡し、長い本では骨格の出典段落とその前後を渡す。原文や原画像の追加取得（`needBlocks`）は1回まで。上限を超えたり `unchecked` が残ったりした回は保留とする。
4. 全員の照合が完了したら `--triage` で指摘関連データだけを抽出した `r0/triage.json` を確認し、採否と修正案を `r0/decision.json` に保存する（`--apply-decision` で最小パッチから自動生成できる）。修正がある場合は修正後の書籍JSONと段落台帳を `r1` に保存して機械検証を通し、独立再検査は行わずに承認へ進む。

各担当には次の形式も渡す。JSONを一時ファイルに書き終えてから file に移す。未完は completed を false とする。完了したファイルの SHA-256 を隣に保存するため、受理後は上書きしない。異常時は未完成のファイルだけをやり直す。保留を解消できない場合は理由と範囲を dir/hold.json に残す。

```json
{
  "input":"担当作業のinput", "session":"新規セッションの固有ID", "cli":"codex",
  "version":"実行版", "model":"実際のモデルID", "effort":"実効推論度", "proof":"モデルを確認した記録の所在",
  "completed":true, "scopeHash":"配布範囲ハッシュ", "summary":"確認した論点と根拠",
  "sourceChecked":true, "mainArgumentsChecked":true, "unchecked":[],
  "checks":[{"id":"要注意ID","verdict":"ok","block":"段落ID","quoteRange":[0,12],"note":"照合根拠"}],
  "findings":[{"id":"A-c01-1","severity":"major","target":"接続ID",
    "blocks":["段落ID"],"finding":"誤りの説明","evidence":"原文の短い根拠",
    "fix":"最小修正案"}]
}
```

- 配布範囲（`blocks`・`ids`・`scopeHash`）は実行側が記録・検証する。モデルに全件IDの書き写しや `quoteRange` のUTF-16位置計算は求めず、要注意項目（`implicit`・`interpretation`・`issues`・複数前提接続）ごとの判定と該当段落 `raw` からの最短連続抜粋 `quote` を `checks` 配列で出力させ、スクリプトが `quoteRange` を機械算出して原文 `raw` と照合する（`quoteRange` を直接返した場合も同様に検証する）。`unchecked` が空でない場合や `checks` に `unchecked` がある場合は未シールの保留とし、追加確認後に再実行して復帰する。cli は codex、claude、antigravity（agy）または代替の実名。代替時は unavailable に元の担当が使えなかった理由、consent に本人の決定の記録を加える。未実施の代替を記入しない。progress.json の models で同一モデルの担当を確認する。
- extract と reading は sourceChecked 以降および findings を出力せず、前者は claims（段落IDから抽出内容への対応。主張なしなら理由）、後者は answers（四問順の文字列配列）を入れる。
- reader の章グループ記録には grades（四問順の判定配列。第三問に限り「原著に例なし」も可）と misattributed（誤帰属数）を追加する。未達と誤帰属は指摘に含める。
- 指摘IDは全担当で一意にする。重大度は critical、major、minor。指摘なしは空配列。

## 統合と修正

全員が完了したら再実行し、r0/findings.json の key と全指摘を受け取る。警告は r0/validate.json、統合前後の対応は W/integrations/book.json の mapping と previous、章案は W/chapters/、除外理由は台帳で確認する。旧版があれば分割・統合・削除先と保留の有無を確認する。メモ移行やDBの検査は登録工程に残す。判断は r0/decision.json に保存する。

```json
{
  "key":"findings.jsonのkey","editor":"統合・修正者のセッションID",
  "sourceChecked":true,"warningsChecked":true,"mappingChecked":true,
  "rationale":"主要論証、論理循環、対応表、四問を原文で確認した結果","unresolved":[],
  "items":[{"id":"A-c01-1","severity":"major","action":"accept","reason":"採否と重大度の根拠",
            "diff":"変更前と変更後","affected":["関連ID"]}]
}
```

全指摘に一件ずつ答える。accept は採用、reject は根拠を添えた却下、hold は保留、retain は理由を記録して残す処置。hold や retain を選んだ指摘（重大度を問わない）は承認記録に未解決（`open`）として理由付きで残り、登録可否は止めない。unresolved に未解決事項のメモが残っていても登録は止めない。採用した場合だけ、同じJSONの next に book（修正後の書籍JSON全体）と coverage（修正後の台帳行の配列）を入れる。書籍ID・版を維持し、ID変更と旧対応表との差も記録する。変更のない指摘は理由にその旨を記す。指摘がなければ items は空配列とする。

再実行するとスクリプトが修正案を機械検証し、修正がある場合は r0/changes.json に変更前後を保存したうえで修正後の最終版を r1 に固定し、承認記録（approval.json）と review-ready.json を生成して完了する。承認記録と review-ready.json の `reviewScope` に `skeleton` を記録する。生成済みのファイルを直接変更しない。

## 引き渡し

対象書直下の review-ready.json が唯一の引き渡し記録。後続工程は直前に同じコマンドを再実行し、終了コード0、現在の版、ハッシュ、記録が指す round と approval を確認する。検証コマンドは `npm run validate -- "$round/book.json" "$round" --review "$approval"`。出力は非公開で扱う。W 直下の生成物や過去の承認、途中のログを登録に使わない。CLIの三ファイルの照合だけでは評価基準の変更やレビュー実施の真偽は分からない。
