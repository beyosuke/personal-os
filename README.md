# Personal OS 習慣記録の自動化（Google Apps Script）

Notion の Daily データベースに、次を自動記録します。

- **🏋 Gym**：iPhone がエニタイムの Wi-Fi に接続したら GAS の Webhook に通知 → その日（JST、0:00 区切り）を 1。当日の Daily ができる前の深夜の通知は、その朝の確定処理で 1。翌朝、未判定の前日を 0 に確定。
- **GitHub Contributions**：草グラフの日別件数を毎朝取得し、直近14日を反映（非公開リポジトリ分を含む）。

| ドキュメント | 内容 |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | 設計（状態管理・判定表・同時実行・エラー処理・セキュリティ） |
| [docs/SETUP.md](docs/SETUP.md) | Notion接続、GitHub設定、GAS設定・デプロイ、定期実行、iPhoneショートカット |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | 初回確認（草グラフとの照合）、日々の運用、失敗時の確認、手動修正、漏えい時の対応 |

## 構成

```
src/            Apps Script に配置するファイル（appsscript.json と *.gs）
test/           モックを使ったテスト（Node.js、依存パッケージなし）
docs/           設計・設定・運用の手順
```

## テスト

Node.js 18 以上で実行します。

```bash
npm test
```

Apps Script のサービス（PropertiesService / LockService / UrlFetchApp など）と Notion・GitHub をメモリ上のモックに置き換え、`src/*.gs` をそのまま読み込んで検証します。外部への通信は行いません。

## 秘密情報

`NOTION_TOKEN` / `GITHUB_TOKEN` / `WEBHOOK_SECRET` は Apps Script のスクリプト プロパティにだけ保存します。コードやこのリポジトリには含めません（テストで検査しています）。
