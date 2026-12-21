# 本人確認と端末の管理

サーバーで `auth(db, origin, oidc(config, origin))` を一度組み立てます。戻り値は標準の Request を受け取り、Response を返す非同期関数です。HTTPS の同じオリジンで下記の経路に接続し、複数の Set-Cookie ヘッダーを個別に転送します。

- `db` は [スキーマ](../db/schema.sql) を適用した PostgreSQL の接続です。事前に owners に本人の発行者と subject（発行者が割り当てた本人の識別子）を登録します。
- `origin` は末尾にスラッシュを付けない HTTPS のオリジンです。サーバー側で固定します。
- `config` は信頼する発行者とクライアントの情報から作った openid-client の Configuration です。コールバック先は同じオリジンの `/auth/callback` です。秘密値はサーバーの環境変数で管理します。

## 使い方

`GET /auth/login` で今回だけログインするか、ログインを保持するかを選びます。フォームは `POST /auth/login` に送信されます。本人確認後は `GET /auth/devices` でログアウトや別端末の失効ができ、「本棚へ戻る」で `/` の本棚に移れます。

保持を選ぶと無操作で30日、初回から最長180日で失効します。利用時に24時間以上経過していれば Cookie を更新します。今回だけのログインは無操作で30分、最長8時間です。ブラウザがセッションを復元することがあるため、共有端末では必ずログアウトしてください。

`GET /api/session` は本人の端末一覧と現在のセッション ID、保持の選択、所有者 ID、CSRF トークンを返します。アプリから `POST /api/logout` または `POST /api/revoke?id=対象のセッションID` を呼ぶときは、同じオリジンから直近の応答の csrf を X-CSRF-Token ヘッダーで送ります。

## ローカルでの検証記録

`npm ci` の後に `node --test server/auth.test.mjs server/oidc.test.ts` を実行します。架空の認証応答と、一時的な PostgreSQL 環境（PGlite）を使います。

- 未認証、Cookie 削除、期限切れ、更新前の Cookie、失効後の照会は 401 になりました。期限は DB の初回日時と最終利用日時を過去に設定して確認しました。
- 未登録者は 403 になりました。別の所有者の端末は一覧に含まれず、失効もできませんでした。本人の登録情報を変更すると以前のセッションが無効になりました。
- 署名や認証要求との対応が不正な応答を拒否しました。ログアウトのフォーム送信後は Cookie を削除する応答を確認しました。

実際の認証サービスとの接続、実機でのブラウザ再起動、オフライン閲覧は検証していません。

## #52 隔離HTTPS環境の構築

Vercelは既存のTypeScript製Webを静的配信し、`api/handler.ts` の1関数に `/api/*` と `/auth/*` を接続する。Next.jsへの移行は不要。認証と本棚の処理は `auth` と `oidc` をそのまま利用し、サーバーが受け取ったURLのオリジンを環境変数と照合する。接続・認証サービスのエラーは詳細を返さず503とし、次回に初期化を再試行する。

### 設定手順

1. VercelのHobbyチームに専用試験プロジェクトを作る。GitHubのDokushoだけを接続する。Framework PresetはOther、Node.jsは24系。ビルド設定は `vercel.json` のとおりにする。試験用URLを確定し、本番の書籍を送らない。
2. Google Cloudに隔離試験用のOAuthクライアントを作る。Web applicationを選び、テストユーザーとして本人を指定する。承認済みリダイレクトURIは `https://試験用ホスト/auth/callback` の1件。要求するスコープは `openid` のみ。課金アカウントを作成・接続しない。 [GoogleのOIDC設定](https://developers.google.com/identity/openid-connect/openid-connect) を参照。
3. #51の隔離DBの管理接続で、本人が確認したGoogleの `sub` を使い、試験用の所有者を登録する。`issuer` は `https://accounts.google.com`。Googleでログインして取得した本人の識別子を管理操作で照合し、メールアドレスや初回アクセスでは登録しない。架空所有者と試験証跡は変更しない。新しい試験用所有者・架空書籍IDを使う。
4. [DB初期化手順](../db/README.md) に従い、専用の制限ログインを作る。Webは `dokusho_web` だけ、CLIは `dokusho_import` だけを継承することを確認する。Vercelに管理用URLやCLI用URLを設定しない。
5. 以下をVercelの試験プロジェクトのサーバー環境変数に設定する。識別子・秘密値はコードや記録に書かない。接続URLは `sslmode=verify-full` を指定する。

| 変数名 | 値 |
|---|---|
| `DOKUSHO_ORIGIN` | 末尾のスラッシュがない固定のHTTPS試験オリジン |
| `DOKUSHO_WEB_DATABASE_URL` | 隔離DBのWeb用制限接続URL |
| `GOOGLE_CLIENT_ID` | Googleの試験用クライアントID |
| `GOOGLE_CLIENT_SECRET` | 同クライアントの秘密値 |

6. 試験用URLで、Cookieなしの `/api/session`、`/api/shelf`、書籍・メモの直接取得が401になることを確認する。Googleで本人と未登録者を別々に試し、未登録者は403になることを確認する。本人ログイン時の303応答に独立したSet-Cookieが2本あること、CSRF不一致は403になること、非公開応答が `private, no-store` であることを確認する。
7. PCのCLIから許可された架空書籍を登録する。登録前後の本棚、版一覧、manifestのハッシュ、全チャンクを照合する。再デプロイはしない。
8. 静的配信物・ビルドログ・実行ログに書籍・秘密値が含まれないことを確認する。不一致、公開データ、利用枠不足があればデプロイを停止し、試験用の接続ログインとOAuthクライアントを無効化する。既存の#51DBとバックアップを保持する。

### 検証状況

ローカルでは `node --test server/deployment.test.mjs` により、架空の認証応答と一時DBで固定オリジン、401、CSRFの403、2本のCookie、非キャッシュ、本棚取得、初期化失敗時の503と再試行を確認した。

### DBの準備に使うスクリプト

どちらもリポジトリのルートで実行する。#51の隔離DBの管理用直接接続URLは非表示入力で渡し、子プロセスには渡さない。

- `zsh db/issue52-web-login.sh`：本人のGoogleの `sub` を `issue52-owner`（issuer `https://accounts.google.com`）として登録し、`dokusho_web` だけを継承する `dokusho_web_issue52`（30日で失効）を作る。パスワードはDB内で生成し、実際に接続して書籍の参照ができること、所有者の追加と表の作成が拒否されることを確かめる。Web用の接続URL（プーリング経由、`sslmode=verify-full`）は表示せず、クリップボードにだけコピーする。作成済みなら作り直さない。作り直すときは管理接続で `DROP ROLE dokusho_web_issue52;` を実行してから再実行し、Vercelの値も差し替えて再デプロイする。
- `zsh db/issue52-import.sh`：`dokusho_import` だけを継承する1時間のログインを作り、実際のCLIで架空の書籍 `issue52-choice`（`examples/sample-book.json` のIDだけ変更）を `issue52-owner` に登録する。事前確認、登録、同じ版の再送を行い、終了時にログインを削除する。

### 実測の記録（2026-12-21）

試験用URLは `https://dokusho-issue52-test.vercel.app`（VercelのHobby、GitHubの `main` から自動デプロイ）。Googleの試験用プロジェクト「Dokusho Issue52 Test」のWebクライアントを使い、承認済みリダイレクトURIは `/auth/callback` の1件。DBは#51の `dokusho-issue51-test` / `dokusho_test`。

- 環境変数4つを設定して再デプロイする前は、`/api/session` が503を返した。設定後は401になった。
- Cookieなしでは `/api/session`、`/api/shelf`、版一覧・manifest・本文チャンク、読書位置、保留メモがすべて401、`Cache-Control: private, no-store`。別Originからのログイン開始は403、Cookieなしのコールバックは401。
- ログイン開始は303でGoogleへ移り、`scope=openid`、戻り先は試験用URLの `/auth/callback`、PKCEはS256。ログイン試行のCookieは `__Host-` 接頭辞付きで `Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`。
- 本人のGoogleアカウントでログインし、端末一覧に移った。`/api/session` は200で端末1台、`/api/shelf` は200、どちらも `private, no-store`。ログアウトの要求は、CSRFの値が違う場合も無い場合も403で、セッションは残った。
- `zsh db/issue52-import.sh` で架空書籍を登録した。事前確認で版は増えず、登録後の再送は「登録済み」で版は1つのまま。再デプロイせずに本棚に「選び直す自由」1冊が表示された。Webから取得した本文チャンク（1個、2918バイト）を展開したSHA-256は、manifestとCLIの記録した値 `ceff9e89cefb7f08b3ddf5a6f6d6c13fdb3c6b8917e80667c4f0a3b96ce58ab3` と一致した。
- 画面のログアウト後は、セッション・本棚・本文チャンクが401になった。
- 配信しているHTML・JS・CSS・マニフェスト・Service Worker（13ファイル）に、DBの接続先、Googleのクライアント情報、環境変数名、書籍の書名・著者は含まれない。`/server/auth.ts`、`/api/handler.ts`、`/package.json`、`/.env`、`/examples/sample-book.json` は404。Gitの追跡ファイルにもクライアントIDや接続先は含まれない。
- ビルドログに秘密値は出ていない。実行ログは確認時点で0件。ビルドログには、Vercelによる関数の型検査で TS5097（`.ts` 拡張子付きのimport）が4件出る。ルートに `tsconfig.json` がないためで、ビルド・デプロイ・関数の動作には影響していない。

- コールバック応答のヘッダーは `zsh server/issue52-cookie-check.sh` で確かめた。curlでログインを始めてログイン試行のCookieを保持し、Googleの画面だけをブラウザーで通す。ブラウザー側のコールバックはCookieがないため401になり、認可コードは使われない。そのURLを非表示入力でスクリプトに渡すと、保持したCookieでコールバックを開く。結果は303、`private, no-store`、Set-Cookieは独立した2本だった。`__Host-session`（`Path=/; Secure; HttpOnly; SameSite=Lax`、「今回だけ」なのでMax-Ageなし）と、ログイン試行を消す `__Host-login`（`Max-Age=0`）。続く `/api/session` は200、CSRF付きのログアウトは204、その後の `/api/session` は401。

完了条件から外した項目と対象外:

- 登録していないGoogleアカウントのログインが403になることは、実環境では確かめていない。利用者の判断で#52の完了条件から外した。Googleが既存の許可を覚えていて、同じブラウザーではアカウント選択が出なかった。ローカルの `server/auth.test.mjs` では、未登録の識別子が403になることを確認している。
- iPhoneからのログインは#49で行う。

### 停止と復旧

不一致や公開データ、利用枠の不足が見つかった場合は、次の順で止める。

1. Vercelの試験プロジェクトで `DOKUSHO_WEB_DATABASE_URL` を削除して再デプロイする。APIは503になり、DBに接続しなくなる。
2. 隔離DBの管理接続で `DROP ROLE dokusho_web_issue52;` を実行する。期限前でもWebからは接続できなくなる。
3. 必要ならGoogle Cloudの試験用OAuthクライアントを削除する。
4. #51のDB・架空所有者・復元先・バックアップは残す。

復旧するときは、`zsh db/issue52-web-login.sh` を再実行して新しいURLを設定し、再デプロイする。
