# 文脈｜実装設計案
v1.0 ・ 2026-12-14 ・ 未デプロイ。以下のCLI名、経路、期限、容量予算は初期設計値。動作済みのサービスや実装済みコマンドを示すものではない。

## 1　全体構成

|場所|責務|保持するデータ|
|---|---|---|
|本人のPC|Codexで生成・レビューを統括。TypeScript CLIで検証・登録|原本、正規化本文、章別成果、レビュー記録、最終JSON、バックアップ|
|Vercel Hobby|Next.js / TypeScript のアプリと同一オリジンAPI。本人確認、所有者判定、版の取得、同期|公開可能なアプリ外枠のみ静的配信。秘密値はサーバー環境変数|
|Neon Free|PostgreSQL。本文と個人データを分離し、版単位で確定|書誌、圧縮グラフ、書影、メモ、履歴、端末、版対応|
|ブラウザ / PWA|React、SVG接続線、DOM命題カード、IndexedDB|信頼端末だけに開いた版、閲覧状態、期限情報|

Webのリポジトリ、public ディレクトリ、ビルド生成物、解析ログ、エラー通知に本物の本文や書影を含めない。外部LLMのAPIキーはWebに置かない。CLIと本番読み取りは別権限。書籍を追加してもWebを再ビルドしない。

## 2　本人だけが、毎回ログインせずに使う

初回はGoogle等のOIDCで本人確認する。事前に登録した発行者と本人の subject の組に一致した場合のみ許可する。最初にアクセスした第三者を自動登録しない。認証ライブラリで state、nonce、PKCE とコールバック先を検証する。すべての非公開APIで所有者とセッションをサーバー側から確定する。

|場面|期待する体験|
|---|---|
|自分の端末で初回|「この端末でログイン状態を保持」を選ぶ。一度だけ本人確認し、開いた書籍のオフライン保存について説明する。|
|翌日やブラウザ再起動後|有効なCookieで直接再開。表示前に短いセッション照会を行い、利用時に期限を自動延長する。毎回のメール、パスワード、端末認証は要求しない。|
|共有端末|永続化を選ばなければセッションCookieのみ。端末保存・オフライン閲覧を停止。終了時の明示ログアウトを案内。|
|端末変更・失効・Cookie消去|オンラインで再確認。ブラウザとホーム画面版で認証領域が分かれる場合は各環境で初回確認が必要。|
|紛失|別端末の設定から対象セッションを失効。次の通信時にキャッシュ削除。通信のない端末を即時消去できない。|

**提案値**　信頼端末は最終利用から30日間、初回本人確認から最長180日間。更新は利用中に最大1日1回で、操作を求めない。共有端末は無操作30分、最長8時間。短期の通信断をログアウト扱いにしない。期限はクライアントとサーバー双方で扱い、サーバー側を正とする。

Cookie は __Host- 接頭辞、Secure、HttpOnly、SameSite=Lax、Path=/、Domain指定なし。ランダムな不透明トークンのハッシュだけをDBに保持する。本人確認、権限変更、更新時に回転し、失効した値の再利用を拒否。書き込みはOriginとCSRFトークンを検証。認証トークンを localStorage に置かない。CSPを設定し、Markdownは生HTML・外部画像を禁止、許可したリンクだけをレンダリングする。

**限界**　ログイン維持とオフライン閲覧を許す以上、ロック解除済みの本人端末を操作できる人は内容を読める。端末ロックを前提にし、共有機には保存しない。ブラウザ保存は完全な複製防止やバックアップにはならない。

## 3　DBの論理モデル

すべて非公開。所有者をまたぐ参照を禁止する。時刻は UTC、画面は端末の現地時刻。個人規模ではグラフ全体を版ごとにまとめて取得し、ノードごとのDB往復を避ける。

|テーブル|キーと主要列|制約|
|---|---|---|
|owners / sessions|owner_id, issuer, subject / session_id, token_hash, owner_id, device_id, last_seen, expires_at, absolute_expiry, revoked_at|issuer と subject の組は一意。失効確認必須|
|books|owner_id, book_id, current_version, metadata, normalized_search, cover_key|検索列は書誌・概要・中心命題だけ|
|editions|book_id, version, format, digest, compressed_bytes, review_digest, created_at|版は不変。複合主キー。公開切替は単一トランザクション|
|chunks / covers|book_id, version, ordinal, payload / cover_key, payload, mime|圧縮版を順序付き分割。書影は検証済み小型画像に限定|
|positions|owner_id, book_id, version, device_id, path, expanded, anchor, scale, mode, revision, updated_at|画面座標と意味上の位置を区別|
|events|owner_id, event_id, device_id, book_id, version, entity_id, path, visited_at|イベントIDで再送を排除|
|notes / note_revisions|owner_id, note_id, target_kind, book_id, version, target_id / note_id, revision, body_md, base_revision, deleted_at|競合時に両案保持。対象は book,node,edge,term|
|mappings / pending|book_id, from_version, to_version, kind, old_id, new_id, status, evidence / note_id, reason, original_ref|確定対応のみ自動移行。旧履歴の参照は残す|

書籍IDはこの個人環境で一意。書籍リンクは [[book_id@version/entity_id]]、同書内は [[entity_id]] を受け付ける。安定した内部IDで解決し、対象が旧版なら旧版と明示。非公開APIと書影に Cache-Control: private, no-store を指定し、共有キャッシュを通さない。

## 4　生成から登録まで

CLIはPCから書き込み専用のDBロールで接続する。ブラウザへ接続文字列を渡さない。CLIの例は実装用のインターフェース案。

    bunmyaku validate book.json --blocks blocks.jsonl --review reviews/
    bunmyaku import book.json --dry-run
    bunmyaku import book.json --commit
    bunmyaku rollback choice --version 1

1. JSON Schemaと参照規則、出典、レビュー判定とハッシュを照合。書影キー、版番号、旧版との差分、予測容量、保留予定数を dry-run で報告。
2. 書籍単位で排他制御。同じ版と同じハッシュなら成功済みとして終了。同じ版で異なる内容は拒否。圧縮・分割したデータを仮登録し、再結合後のハッシュを確認する。
3. ID一致だけで移行を決めない。出典、主語、条件、極性を照合し、接続では文脈・両端・種類も比較する。内容不変または確認済みの一対一だけ対応付ける。分割・統合・削除は保留。旧版へのリンクを保持する。
4. 各端末の展開経路は全要素が対応するときだけ写す。欠損時は最も近い確定済み祖先へ戻す。保留メモの件数と対象を提示する。
5. 検証済み版、対応表、メモ参照、検索列、現行版ポインタをまとめて確定。失敗時はロールバック。旧版を残し、旧版へ戻す際も新しいメモを消さない。原本とDBバックアップを分け、定期的に復元試験を行う。

## 5　配信・同期・オフライン

- GET /api/shelf で本人の現行書誌を取得し、端末で NFKC・小文字化・空白AND検索。GET /api/books/{id}/versions で版一覧、同じ配下の /{v}/manifest および /{v}/chunks/{n} で必要な版だけを取得する。チャンクは目標512KiB。復元サイズに上限を設け検証後に表示する。
- GET /api/sync?after=カーソル と POST /api/sync で差分同期。ページ復帰、前景化、操作後の短い待機、終了時に集約し、常時ポーリングはしない。メモは明示保存で即時送信。受領前は未同期と表示する。
- position は端末別に保存し、他端末の最後の明示操作を再開候補にする。サーバー採番の更新順を用い、古いオフライン再送では他端末を上書きしない。画面幅が違えば命題と経路を優先して再配置。履歴はIDでマージ。メモは楽観ロックと更新IDを使い、競合時は両案を提示する。
- manifest、アイコン、HTTPS、Service Worker を用意する。Cache Storage には版付きのアプリ外枠だけを保存。信頼端末のIndexedDBに限って開いた版、抜粋、用語、既取得メモと最小の書誌を保存する。全チャンクとハッシュ確認後に「オフライン可」。更新途中の旧キャッシュを消さない。
- オフライン閲覧期限の提案はオンライン本人確認済みセッションの最終照会から7日以内、かつセッション期限内。ネットワーク到達不能の場合だけ保存版へ移行。401/403を受けた場合は移行せずロック。端末時計を信頼する期限は強固な防御ではない。明示ログアウトでローカル個人データを消去し、オンラインではセッションも即時失効。通信断なら再接続時に失効を完了させるまで再開を止める。
- 容量不足・ブラウザによる消去があれば「再取得が必要」と案内。未保存書籍は表示不可。オフライン中はメモを読み取り専用にし、閲覧位置と履歴は再接続時に同期する。

## 6　描画

論理グラフと詳細化グラフを別に持つ。描画キーは版＋出現経路、内容とメモは命題ID。共同前提には描画用の合流点を作り、単独推論とは区別する。論理の閉路は強連結成分ごとに一時集約して順位を決め、内部の戻り線は元の向きで描く。DOMの測定値を使い、内枠から外枠へ再配置する。展開前後で選択カードの画面座標差を相殺。大規模な配置計算はWorkerで行い、非表示の下位階層を事前描画しない。読解モードは同じインデックスから前後関係と出現経路を参照する。

## 7　費用と検証

2026-12-14 に確認した公開情報を基にした設計。Vercel Hobby は個人の非商用利用を想定。Neon Free は価格表の表示で1プロジェクトあたりストレージ1 GB、月100 CU時間、転送5 GB。料金表と実際の管理画面が異なる場合は小さい方を採用し、契約前に再確認する。独自ドメイン、有料分析、有料の常駐処理は採用しない。

想定例として一版が圧縮後2 MB、100冊が各2版なら本体だけで400 MB。DBの索引、書影、履歴等は別に必要。全版一括同期はしない。無料枠の70%で警告、85%で新規登録を保留する設計値とし、超過時に有料へ自動変更しない。月0円は設計制約であり、無料枠内での無停止を保証しない。

実装順は①スキーマと検証CLI、②本人確認と非公開データ配信、③グラフと読解、④メモ・同期・移行、⑤PWAと失効試験。受入ではPCと実機iPhoneでブラウザ再起動、ホーム画面起動、30日無操作の模擬時計、通信断、失効、Cookie削除、二端末同時編集、上限超過を確認する。

### 参照先

- [Vercel Hobby](https://vercel.com/docs/plans/hobby)
- [Neon 料金表](https://neon.com/pricing)
- [OWASP セッション管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [MDN ブラウザ保存領域と消去](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
