# Dokusho（仮称「文脈」）

著者が何を根拠に、どんな条件で何を主張したかを図でたどる、本人専用の読書アプリです。読者が画面を閉じた後に、論証の流れと、前提を疑ったときにどの結論が影響を受けるかを説明できることを目指します。

現在は設計と試作の段階です。[試作画面](prototype/prototype.html) はブラウザで開いて操作できます。読解への効果はまだ測定していません。

- [製品仕様](docs/PRD.md) に初版の範囲と読解の評価方法を記載しています。
- [初見の章を読んで説明する試験](docs/READING.md) に採点手順と初版のリリース判断を記録しています。
- PCで[書籍を構造化](docs/STRUCTURING.md)し、[独立レビューと検査](docs/REVIEW.md)を経て登録します。
- Codex の利用枠を使い切った場合は、[Claude Code または agy でレビューを再開](docs/BOOK-REVIEW-RESUME.md)できます。
- [実装設計案](docs/ARCHITECTURE.md) では、本人確認後にWebで閲覧し、メモと読書位置を端末間で同期します。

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

[開発手順](AGENTS.md) に従います。Codexでこのディレクトリを開き、新しいセッションで次のように依頼できます。

    $poteto-mode docs/REVIEW.md 第3節に沿って、書籍JSONの形式と内部参照を検査するTypeScript CLIを作ってください。

[Codex対応版のpstack](https://github.com/painhardcore/pstack/tree/af212355c0a8f21d2545f20042628f3911048a4f) の skills 全体を .agents/skills に収録しています。[MITライセンス](.agents/pstack-LICENSE)も同梱しています。更新時は参照する版とスキル一式を一緒に更新してください。

## 書籍JSONの形式を検査する

リポジトリの直下で `npm ci` を実行した後、検査するファイルを指定します。

```sh
npm run validate -- examples/sample-book.json
```

形式、ID、内部参照、詳細化の検査に通ると終了コードは0です。複数の親は同じ子を共有できます。祖先に戻る詳細化や入口から到達できない命題がある場合、その他の検査で問題がある場合も、CLI は該当項目の位置（例 `/nodes/0/origin`）と原因を標準エラーに出し、終了コード1を返します。原文との一致と登録の可否は別途確認します。

Issue #3 では架空のサンプルが通ることを確認しました。`npm test` では、このサンプルから必須項目を削除し、未知の項目、不正な列挙値、空文字を加えた場合に、それぞれの問題を検出できることも確認します。

書籍の形式を変更するときは `schemas/data-schema.json` を編集し、`npm run generate:book-type` で TypeScript の型を更新します。`npm run typecheck` は生成結果とリポジトリの型が一致することも確認します。

## 登録前の容量確認と復元試験

登録用の環境変数と、原本・DBを別々に保管する手順は[容量確認とバックアップ](docs/BACKUP.md)を参照してください。
