# 記録と再開の手順

## 開始

進行役だけがコマンドを実行する。書名の完全一致を優先し、次に先頭の年月日と下線を除いて探す。候補の確認にはフォルダ名だけを使う。実行中は構造化や他の進行役を同時に動かさない。異常終了で対象書直下の空ディレクトリ `.book-review.lock` が残った場合は、実行中の進行役がいないことを確認してからその空ディレクトリだけを取り除く。

[構造化の形式](../../book-structure/references/files.md)に従い、スクリプトが structure-status.json、handoff.json、manifest.json、原画像、照合記録、入力と成果物を検査する。章案と統合案を一時領域で再結合し、出力と対応表を照合する。構造化時の work/書籍ID/v版番号 を W と呼ぶ。W/reviews/ を作った版は凍結する。OCRや章案に戻す場合は版を増やし、過去の修正も新しい章案・統合案に反映して再構造化する。

終了コード0だけが登録可。例外が起きたときは対象書直下の review-error.json に残る詳細を非公開で確認する。それ以外では作業を続ける。W/reviews/status.json の dir が今回の記録先、round が現在の候補（r0、r1…）。パスはリポジトリ直下からの相対パス。入力と基準のハッシュが変わると別の dir になる。基準変更時には以前の changes.json と修正案を進行役が保存しておき、新しい一次判定後に全件を再照合する。古い承認や完了記録を移植しない。構造化の不一致は手元の出力を書き換えて通さない。

## 担当への依頼

dir/progress.json の tasks を読み、missing にある作業だけを行う。先に CLI ごとの利用可否、版、送信許可、利用できない理由、対象、代替の本人判断を dir/availability.json に記録する。codex、claude、antigravity をキーに、各値に available（指定CLIで実行できるか）、version（実行版）、destination（推論先）、authorized（実際の実行先が許可済みか）を入れる。可否は真偽値にする。代替時は available を false とし、reason、consent、replacement（代替CLI名）を加える。本人の決定を指す consent は各担当の記録とそろえる。許可がない場合は該当作業を未完のまま保留する。読解担当は利用可能な許可済み環境で別に起動する。出力先は dir からの相対パス file。各担当に自分の作業だけを渡し、渡した入力以外にアクセスさせない。会話履歴を継承させない。作業ごとに別のセッションを使う。

1. extract には W/blocks.jsonl の対象原文、前後の境界、locations.jsonl、対応画像とOCR注記だけを渡す。map.json、章案、候補、台帳を渡さない。reading には round/graph.json と読む範囲だけを渡す。出典本文と批判は取り除いてある。章の選択には当該章を出典とする命題と接続を使う。
2. 完了後に再実行する。codex、claude、antigravity、reader が順に A、B、C、D に対応する。A と D にはそれぞれ自身の初回記録だけを追加で渡す。全担当が round の book.json、blocks.jsonl、coverage.jsonl を照合する。章別の ids は自章の直接エンティティと、そこに直接つながる論理関係・用語・問題点を含み、出典と原文は自章側の参照分と前後境界に絞って渡す（他章側の出典と全章横断の照合は cross で行う）。段落、出典、命題、接続、用語、問題点を確認する。cross は全体を横断する作業で、全IDと全段落を論点別に分けて照合する。検査対象が多い場合は file ごとに専用の .parts/ ディレクトリを用意し、節や論証ごとの入力ハッシュ、担当、確認したID、結果を保存する。同じ入力で完了した分を再利用する。最終的に確認した集合だけを集計する。
3. 変更時は前回の changes.json の affected にある章と cross を再検査する。変更した箇所から出典、詳細、前提、帰結、用語、問題点を双方向にたどっている。同じ論点がリンクなしで他章に現れる場合も cross で照合する。再検査担当には指摘IDと調べる範囲・方法を渡し、先に独立して判定させる。cross の完了記録には前回採用した指摘すべての再検査を含める。

各担当には次の形式も渡す。JSONを一時ファイルに書き終えてから file に移す。未完は completed を false とする。完了したファイルの SHA-256 を隣に保存するため、受理後は上書きしない。異常時は未完成のファイルだけをやり直す。保留を解消できない場合は理由と範囲を dir/hold.json に残す。

```json
{
  "input":"担当作業のinput", "session":"新規セッションの固有ID", "cli":"codex",
  "version":"実行版", "model":"実際のモデルID", "proof":"モデルを確認した記録の所在",
  "completed":true, "blocks":[], "ids":[], "summary":"確認した論点と根拠",
  "sourceChecked":true, "mainArgumentsChecked":true, "unchecked":[],
  "findings":[{"id":"A-c01-1","severity":"major","target":"接続ID",
    "blocks":["段落ID"],"finding":"誤りの説明","evidence":"原文の短い根拠",
    "fix":"最小修正案","retest":"再検査方法"}]
}
```

- blocks と ids には実際に確認したIDを入れる。担当作業の両集合と一致するまで完了しない。範囲外の参照箇所は summary に記録する。cli は codex、claude、antigravity（agy）または代替の実名。代替時は unavailable に元の担当が使えなかった理由、consent に本人の決定の記録を加える。未実施の代替を記入しない。progress.json の models で同一モデルの担当を確認する。
- extract と reading は sourceChecked 以降の代わりに、前者は claims（段落IDから抽出内容への対応。主張なしなら理由）、後者は answers（四問順の文字列配列）を入れる。
- reader の章別記録には grades（四問順の判定配列。第三問に限り「原著に例なし」も可）と misattributed（誤帰属数）を追加する。未達と誤帰属は指摘に含める。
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
