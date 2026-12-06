# 設定手順

所要時間の目安：60〜90分。認証・デプロイ・本番データの更新はすべてご自身の操作で行います。
**トークンやシークレットの値は、チャット・メール・スクリーンショット・Git リポジトリに貼らないでください。** 保存先は Apps Script のスクリプト プロパティだけです。

全体の順番：

1. Notion インテグレーション
2. GitHub の設定とトークン
3. GAS プロジェクトの作成とコード配置
4. スクリプト プロパティ
5. 接続確認（`checkSetup`）
6. Web アプリとしてデプロイ
7. 定期実行トリガー
8. iPhone ショートカット
9. 初回確認（→ [OPERATIONS.md](OPERATIONS.md) §1）
10. 本番運用へ切り替え

---

## 1. Notion インテグレーション

1. https://www.notion.so/profile/integrations を開き「新しいインテグレーション」。
2. 種類：**内部（Internal）**。ワークスペース：Daily があるもの。名前の例：`Personal OS Habits (GAS)`。
3. 「機能（Capabilities）」は次だけにする。
   - コンテンツを読み取る：ON
   - コンテンツを更新する：ON
   - コンテンツを挿入する：OFF（ページを作らないため不要）
   - コメント：OFF、ユーザー情報：なし
4. 「内部インテグレーションシークレット」を控える（次の §4 でスクリプト プロパティに直接貼る。他所に保存しない）。
5. Notion で Daily データベースを開き、右上「•••」→「接続（Connections）」→ 作成したインテグレーションを追加。
   - **Daily だけ**に接続します。親ページに接続すると配下すべてにアクセスできてしまうので避けます。
6. データソースIDの確認：Daily の「•••」→ データソースの管理 → データソースIDのコピー が `a9b295ea-263b-4333-bb2d-2f70410d2e2a` であること（データベースIDとは別物です）。
7. プロパティを確認：`Date`（日付）、`🏋 Gym`（数値）、`GitHub Contributions`（数値）。Notion 側の追加プロパティは不要です。

## 2. GitHub の設定とトークン

非公開リポジトリのコントリビューションを件数に含める方法は2つあります。**A を推奨**します。

### A（推奨）：プロフィールで非公開コントリビューションを表示 + 最小権限トークン

1. GitHub にログインし、自分のプロフィール（https://github.com/beyosuke ）の草グラフ右上「Contribution settings」→ **「Private contributions」にチェック**。
   - これで非公開リポジトリ分が、**詳細（リポジトリ名など）を伏せた件数として**草グラフに含まれ、他の人からも件数は見えるようになります。
2. トークンを作成：Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
   - Resource owner：`beyosuke`
   - Expiration：1年以内（期限切れ前に作り直す。カレンダーに登録しておく）
   - Repository access：**Public repositories (read-only)**
   - Permissions：何も追加しない
3. 生成されたトークン（`github_pat_` で始まる）を控え、§4 で `GITHUB_TOKEN` に入れる。

### B：プロフィールでは非公開分を隠したい場合

非公開分を公開プロフィールに出さずに取得するには、本人のトークンで非公開リポジトリへのアクセス権が必要になる見込みです（classic トークンの `repo` スコープなど）。このトークンは全リポジトリへの書き込みもできてしまう強い権限なので、漏えいしたときの影響が大きくなります。A で困る場合だけ検討し、初回照合で件数が合うか必ず確かめてください。

### 共通の注意

- 組織（Organization）の非公開リポジトリへのコミットは、組織側の設定（SAML SSO 等）で数えられないことがあります。
- コミットが数えられるのは、GitHub アカウントに登録したメールアドレスでのコミット・デフォルトブランチ等の条件を満たす場合だけです（GitHub 側の仕様）。草グラフに出ないものは、この仕組みでも取れません。
- 上記 A/B の挙動は作成時に公式ドキュメントで再確認できていません。**初回照合（OPERATIONS.md §1.3）で実際のグラフと一致することを確認してから本番運用にしてください。**

## 3. GAS プロジェクトの作成とコード配置

### 方法1：ブラウザで貼り付け

1. https://script.google.com/ →「新しいプロジェクト」。名前の例：`Personal OS Habits`。
2. 左の「プロジェクトの設定（⚙）」→「『appsscript.json』マニフェスト ファイルをエディタで表示する」をON。
3. エディタで `appsscript.json` を開き、`src/appsscript.json` の内容で置き換える。
4. `src/` の各 `.gs` ファイルと同じ名前のスクリプトファイルを作り（＋ → スクリプト）、内容を貼り付ける：
   `Config` `Util` `State` `Notion` `GitHub` `Gym` `GitHubSync` `Main`
   （最初からある `コード.gs` は削除）
5. 保存（⌘S）。

### 方法2：clasp（コマンドライン）

```bash
npm install -g @google/clasp
```

```bash
clasp login
```

```bash
cd personal-os-gas && clasp create --type standalone --title "Personal OS Habits" --rootDir src
```

```bash
clasp push
```

（`clasp login` で Google の認証画面が開きます。`.clasprc.json` には認証情報が入るので共有しないでください。初回は https://script.google.com/home/usersettings で「Google Apps Script API」をONにする必要があります。）

## 4. スクリプト プロパティ

「プロジェクトの設定（⚙）」→「スクリプト プロパティ」→「スクリプト プロパティを編集」。

| キー | 値 | 必須 |
|---|---|---|
| `NOTION_TOKEN` | §1 のインテグレーションシークレット | 必須 |
| `GITHUB_TOKEN` | §2 のトークン | 必須 |
| `GYM_START_DATE` | Gym を自動管理する最初の日（例：設定を終える日の翌日 `2026-12-08`）。これより前の日は一切触りません | 必須 |
| `DRY_RUN` | `true`（初回確認が終わるまで。書き込みをせずログだけ出す） | 初回は設定 |
| `WEBHOOK_SECRET` | 次の手順で自動生成 | 必須 |

1. 上の表の `WEBHOOK_SECRET` 以外を入力して保存。
2. エディタで関数 `generateWebhookSecret` を選んで「実行」。初回は権限の承認画面が出ます（「詳細」→「安全ではないページに移動」→ 許可。自分で作ったスクリプトのため出る警告です）。
3. 設定画面を**再読み込み**して、`WEBHOOK_SECRET`（64文字）が増えていることを確認。
   - 再読み込みせずに設定画面で保存すると、生成した値が消えることがあります。

任意の上書き設定（通常は不要）：`NOTION_DATA_SOURCE_ID` `NOTION_DATE_PROPERTY` `NOTION_GYM_PROPERTY` `NOTION_GITHUB_PROPERTY` `GITHUB_LOGIN` `GITHUB_SYNC_DAYS`(14) `GYM_FINALIZE_LOOKBACK_DAYS`(3) `GYM_MAX_EVENT_AGE_DAYS`(7) `GYM_MAX_FUTURE_SKEW_MINUTES`(10) `GYM_LEDGER_RETENTION_DAYS`(60)

## 5. 接続確認

エディタで `checkSetup` を実行し、実行ログを確認します（書き込みはしません）。

- `OK Notion データソースとプロパティ: {...}` … 実際のプロパティ名が表示されます
- `OK Daily 2026-12-0X: 1件` … 直近4日の Daily が各1件か
- `OK GitHub: user=beyosuke tokenの持ち主=beyosuke 非公開分(restricted)=N`
- トリガーはまだ `NG` で正常（§7 で作成）

よくある NG：

| 表示 | 原因 |
|---|---|
| Notion 401 | トークンの貼り間違い・前後の空白 |
| Notion 404 `object_not_found` | Daily にインテグレーションを接続していない／データソースIDではなくデータベースIDを入れた |
| Notion 400 `validation_error` / バージョン関連 | Notion API の仕様変更の可能性。エラー文を確認 |
| プロパティが見つかりません／型が… | プロパティ名・型の違い。`NOTION_GYM_PROPERTY` 等で実名を指定 |
| GitHub 401 | トークンの期限切れ・貼り間違い |

## 6. Web アプリとしてデプロイ

1. 右上「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」。
2. 説明：`v1`、**次のユーザーとして実行：自分**、**アクセスできるユーザー：全員**。
   - 「全員」はショートカットがログインなしで呼ぶために必要です。代わりに本文のシークレットで認証します。
3. 「デプロイ」→ 承認 →「ウェブアプリの URL」（`https://script.google.com/macros/s/…/exec`）を控える。
   - この URL も秘密に準じて扱ってください（シークレットがなければ何もできませんが、公開する理由はありません）。

**コードを更新したとき**：「デプロイ」→「デプロイを管理」→ 鉛筆 →「バージョン：新しいバージョン」→「デプロイ」。URL は変わりません。「新しいデプロイ」を作ると URL が変わるので注意。

## 7. 定期実行トリガー

1. エディタで `setupTriggers` を実行（何度実行しても重複しません）。
   - `runGymFinalize`：毎日 5時台（前日の Gym 確定）
   - `runGitHubSync`：毎日 6時台（直近14日の GitHub 反映）
2. 左の「トリガー（⏰）」で2つあることを確認。
3. 各トリガーの鉛筆 →「エラー通知設定」→ **「今すぐ通知を受け取る」** に変更して保存。エラーがあるとメールが届きます。
4. `checkSetup` を再実行し、トリガーが `OK` になることを確認。

## 8. iPhone ショートカット

iOS 17 以降を想定。画面の文言は iOS のバージョンで少し違うことがあります。

### 8.1 オートメーションを作る

1. ショートカット App →「オートメーション」→「＋」→「Wi-Fi」。
2. 「ネットワーク」で **エニタイムの Wi-Fi（SSID）** を選択（通う店舗の SSID が違う場合は複数選択）。「接続時」にチェック。
3. **「すぐに実行」**を選び、「実行時に通知」は任意。→「次へ」→「新規の空のオートメーション」。

### 8.2 アクション

上から順に追加します。

1. **現在の日付**
2. **日付をフォーマット**：日付＝「現在の日付」、日付フォーマット＝**ISO 8601**、「ISO 8601 時刻を含める」＝ON
   （結果は `2026-12-06T07:15:32+09:00` の形式。接続した瞬間の時刻を記録するため、待機より前に置きます）
3. **待機**：10秒（接続直後は通信できないことがあるため）
4. **URLの内容を取得**
   - URL：§6 のウェブアプリ URL
   - 方法：**POST**
   - ヘッダー：なし
   - 本文を要求：**JSON**、項目を3つ追加
     - `secret`（テキスト）：§4 の `WEBHOOK_SECRET` の値
     - `event`（テキスト）：`gym_checkin`
     - `timestamp`（テキスト）：変数「フォーマットされた日付」
5. **通知を表示**：本文に「URLの内容を取得」の結果（最初は毎回表示して動作確認）
   - 慣れたら「辞書の値を取得（キー：ok）」→「if」で ok が真でないときだけ通知、に変えてもよい。

### 8.3 注意

- シークレットはショートカットの中に平文で保存されます。**このショートカットを他人に共有しない**でください（共有リンクに値が含まれます）。
- エニタイムの Wi-Fi にログイン画面（キャプティブポータル）がある場合、接続直後は外部へ通信できず「URLの内容を取得」が失敗することがあります。その場合は待機を長くする、または失敗の通知を見て、**その日のうちに**このショートカットを手動実行してください（手動実行時は実行時刻が送られます）。日付をまたいだら Notion で手で 1 にしてください。
- 応答の意味：`ok:true` + `action:"write"`（1にした）/ `"none"`（すでに1）/ `"queued"`（混雑。翌朝反映）/ `"skip"` + `reason:"manual_override"`（手動値を尊重）。`ok:false` はエラー（OPERATIONS.md §3）。

### 8.4 手元での動作確認（任意・Mac）

シークレットをコマンド履歴に残さないため、本文はファイルにして送ります。確認後はファイルを削除します。

```bash
cat > /tmp/gym.json
```

（上を実行したら `{"secret":"<WEBHOOK_SECRET>","event":"gym_checkin","timestamp":"2026-12-08T07:00:00+09:00"}` を貼り付け、Enter → Ctrl+D）

```bash
curl -sS -L -H 'Content-Type: application/json' --data-binary @/tmp/gym.json 'https://script.google.com/macros/s/<デプロイID>/exec'
```

```bash
rm /tmp/gym.json
```

- `-X POST` は付けないでください。Apps Script はリダイレクトを返し、`-X POST` があるとリダイレクト先にも POST して失敗します。
- `DRY_RUN=true` の間は `action:"dry_run"` が返り、Notion は変わりません。

## 9. 初回確認

[OPERATIONS.md](OPERATIONS.md) §1 の手順で、Gym・GitHub の両方を確認します。

## 10. 本番運用へ切り替え

1. 初回確認がすべて OK なら、スクリプト プロパティの `DRY_RUN` を削除（または `false`）。
2. `GYM_START_DATE` が意図した日付か再確認。
3. 翌朝、Notion の前日の `🏋 Gym` と、直近14日の `GitHub Contributions` が入っていることを確認。
