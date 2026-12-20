# 記録と再開の手順

## 開始

進行役だけがコマンドを実行する。書名の完全一致を優先し、次に先頭の年月日と下線を除いて探す。候補の確認にはフォルダ名だけを使う。実行中は構造化や他の進行役を同時に動かさない。異常終了で対象書直下の空ディレクトリ `.book-review.lock` が残った場合は、実行中の進行役がいないことを確認してからその空ディレクトリだけを取り除く。

[構造化の形式](../../book-structure/references/files.md)に従い、スクリプトが structure-status.json、handoff.json、manifest.json、原画像、照合記録、入力と成果物を検査する。章案と統合案を一時領域で再結合し、出力と対応表を照合する。構造化時の work/書籍ID/v版番号 を W と呼ぶ。W/reviews/ を作った版は凍結する。OCRや章案に戻す場合は版を増やし、過去の修正も新しい章案・統合案に反映して再構造化する。

終了コード0だけが登録可。例外が起きたときは対象書直下の review-error.json に残る詳細を非公開で確認する。それ以外では作業を続ける。W/reviews/status.json の dir が今回の記録先、round が現在の候補（r0、r1…）。パスはリポジトリ直下からの相対パス。入力と基準のハッシュが変わると別の dir になる。基準変更時には以前の changes.json と修正案を進行役が保存しておき、新しい一次判定後に全件を再照合する。古い承認や完了記録を移植しない。前版の原文抽出だけは、抽出基準が同じであれば、[再利用の手順](../../../../docs/BOOK-REVIEW-RESUME.md)で検証して取り込める。構造化の不一致は手元の出力を書き換えて通さない。

## 担当への依頼

dir/progress.json の tasks を読み、missing にある作業だけを行う。先に CLI ごとの利用可否、版、送信許可、利用できない理由、対象、代替の本人判断を dir/availability.json に記録する。codex、claude、antigravity をキーに、各値に available（指定CLIで実行できるか）、version（実行版）、destination（推論先）、authorized（実際の実行先が許可済みか）を入れる。可否は真偽値にする。代替時は available を false とし、reason、consent、replacement（代替CLI名）を加える。本人の決定を指す consent は各担当の記録とそろえる。許可がない場合は該当作業を未完のまま保留する。読解担当は利用可能な許可済み環境で別に起動する。出力先は dir からの相対パス file。各担当に自分の作業だけを渡し、渡した入力以外にアクセスさせない。会話履歴を継承させない。作業ごとに別のセッションを使う。

1. Stage 0（`extract`）は `blocks.jsonl` から決定論的に決まる章グループ（最大3章・72段落・6,000字目安、単独超過は1章）単位で実行し、W/blocks.jsonl の対象原文、前後境界、locations.jsonl、対応画像とOCR注記だけを渡す。map.json、章案、候補、台帳を渡さない。Stage 0 が全件完了するまで Stage 1 以降は開放しない。
2. Stage 1（`skeleton`）では `book.json` の上位部分（`roots` ノード、`scope === "root"` 接続、`terms`、`issues`）を対象に、まず D の最上位読解（`reading`、`round/graph.json` の上位部分のみで `findings` なし）を行い、続いて A・B・C・D が骨格を照合する。骨格に未解決の `critical`/`major` 指摘がある間は Stage 2 を開放せず、`round/decision.json` で修正または却下して骨格を確定する。
3. Stage 2（`detail` と `cross-light`）では、読解対象がある章グループの `reading` 完了後に、A・B・C・D が共通の章グループ単位で詳細照合し、A・B・C の3担当が軽量横断（`cross-light`：複数章の `relative` 要素、グループ境界接続、全用語 `stages`、全AI補完、`issues`、`roots`）を照合する。章グループの照合にはグループ内全段落・前後境界1段落・境界参照の他章段落（`raw`）を最初から全件渡し、C には担当グループの全ページ原画像を添付する。遠方参照の追加取得（`needBlocks`）は1回を上限とし、超過時や `unchecked` が空でない結果は未シールの保留とする。
4. 変更時は修正前後の両グラフから `computeImpact` で推移的な影響範囲（削除ID、前提→帰結、詳細化親子、共有命題、用語 `stages`、台帳処置変更、`critical` 派生結論）を算出し、`changes.json` に保存する。影響のない章グループは以前の結果を再利用し、影響のある章グループ・骨格・軽量横断だけを再検査する。再検査担当には指摘IDと調べる範囲・方法を渡し、修正者以外のセッションで独立して判定させる。承認直前にはラウンドをまたいだ完了台帳（`completion-ledger.json`）で、最終版の全対象カバーと全採用指摘の独立再検査合格を機械検証する。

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
    "fix":"最小修正案","retest":"再検査方法"}]
}
```

- 配布範囲（`blocks`・`ids`・`scopeHash`）は実行側が記録・検証する。モデルに全件IDの書き写しは求めず、代わりに要注意項目（`implicit`・`interpretation`・`issues`・複数前提接続）ごとの判定と `quoteRange` を `checks` 配列で必須出力させ、スクリプトが原文 `raw` と照合する。`unchecked` が空でない場合や `checks` に `unchecked` がある場合は未シールの保留とし、追加確認後に再実行して復帰する。cli は codex、claude、antigravity（agy）または代替の実名。代替時は unavailable に元の担当が使えなかった理由、consent に本人の決定の記録を加える。未実施の代替を記入しない。progress.json の models で同一モデルの担当を確認する。
- extract と reading は sourceChecked 以降および findings を出力せず、前者は claims（段落IDから抽出内容への対応。主張なしなら理由）、後者は answers（四問順の文字列配列）を入れる。
- reader の骨格・章グループ記録には grades（四問順の判定配列。第三問に限り「原著に例なし」も可）と misattributed（誤帰属数）を追加する。未達と誤帰属は指摘に含める。
- 指摘IDは全担当・全ラウンドで一意にする。重大度は critical、major、minor。指摘なしは空配列。再検査は retests に `{"id":"旧指摘ID","method":"手順","result":"照合結果と根拠","passed":true}` を並べる。失敗なら false とし、再発を保留する。

## 統合と修正

全員が完了したら再実行し、round/findings.json の key と全指摘を受け取る。警告は round/validate.json、統合前後の対応は W/integrations/book.json の mapping と previous、章案は W/chapters/、除外理由は台帳で確認する。旧版があれば分割・統合・削除先と保留の有無を確認する。メモ移行やDBの検査は登録工程に残す。判断は round/decision.json に保存する。

```json
{
  "key":"findings.jsonのkey","editor":"統合・修正者のセッションID",
  "sourceChecked":true,"warningsChecked":true,"mappingChecked":true,
  "rationale":"主要論証、論理循環、対応表、四問を原文で確認した結果","unresolved":[],
  "items":[{"id":"A-c01-1","severity":"major","action":"accept","reason":"採否と重大度の根拠",
            "diff":"変更前と変更後","affected":["関連ID"]}]
}
```

全指摘に一件ずつ答える。accept は採用、reject は根拠を添えた却下、hold は保留、retain は理由を記録して残す minor。採用した場合だけ、同じJSONの next に book（修正後の書籍JSON全体）と coverage（修正後の台帳行の配列）を入れる。書籍ID・版を維持し、ID変更と旧対応表との差も記録する。変更のない指摘は理由にその旨を記す。重大な問題を軽微に読み替えて残さない。指摘がなければ items は空配列とする。

再実行するとスクリプトが修正案を検証し、changes.json に実際の変更前後と影響範囲を保存する。受理した修正案を固定し、次の round を自動生成する。生成済みのファイルを直接変更しない。新しい指摘は同じ手順で処理する。

## 引き渡し

対象書直下の review-ready.json が唯一の引き渡し記録。後続工程は直前に同じコマンドを再実行し、終了コード0、現在の版、ハッシュ、記録が指す round と approval を確認する。検証コマンドは `npm run validate -- "$round/book.json" "$round" --review "$approval"`。出力は非公開で扱う。W 直下の生成物や過去の承認、途中のログを登録に使わない。CLIの三ファイルの照合だけでは評価基準の変更やレビュー実施の真偽は分からない。
