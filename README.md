# Dokusho
# Dokusho

## 開発を始める

Node.js 24 以上と npm を用意し、リポジトリの直下で次の順に実行します。

```sh
npm ci
npm run typecheck
npm test
```

`npm ci` は `package-lock.json` に記録した版の依存パッケージをインストールします。`npm run typecheck` は `cli/` を Node.js 用、`web/` をブラウザ用の型定義で順に検査します。

`npm test` は両ディレクトリの `*.test.ts` を Node.js 上で実行します。ブラウザの画面操作は対象外です。

Issue #1 の検証では、ローカルに新しくクローンした環境（Node.js 26.14.0、npm 11.21.3）で上の3コマンドを実行しました。依存関係の復元と型検査に成功し、CLI と Web のテストが各1件通りました。さらに、CLI で `document`、Web で `process` を参照するコードを一時的に追加し、それぞれ型検査でエラーになることを確認しました。

### プルリクエストの自動検査

GitHub Actions はプルリクエストの作成時と更新時に Node.js 24 で上の3コマンドを実行します。検査に実書籍やサービスの認証情報は不要です。

Issue #2 では、一時ディレクトリに展開したソースで依存関係を復元し、次の変更を一つずつ試しました。表の結果はローカルの Node.js 26.14.0 で確認したものです。

| 一時的な変更 | 型検査 | テスト |
| --- | --- | --- |
| `cli/probe.ts` に `const invalid: number = "example";` を追加 | 文字列を数値に代入できず失敗（TS2322、終了コード2） | 2件成功 |
| 上のファイルを外し、CLI テストで `process.release.name` の期待値を `"example"` に変更 | 成功 | 実際の値 `"node"` と一致せず1件失敗（終了コード1） |
| 期待値を `"node"` に戻す | 成功 | 2件成功 |
