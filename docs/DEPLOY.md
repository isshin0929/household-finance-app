# 配置手順（GitHub Pages）

アプリはビルド不要の静的ファイルです。家計データは各端末のブラウザ（IndexedDB）にのみ保存されるため、ホスティングに置くのはコードだけです。リポジトリを Public にしてもコードが見えるだけで、家計データや認証情報は含まれません。

- 本番 URL：**https://isshin0929.github.io/household-finance-app/**
- URL は誰でも開けますが、開いた人のブラウザには何のデータもありません（データは取り込んだ端末の中だけ）。Drive からの取り込みは、OAuth 同意画面のテストユーザー（本人だけ）しか認可できません

## 1. 公開前の確認

リポジトリを Public にする前に、実データや個人情報が含まれていないことを確認します。

```sh
git ls-files | grep -Ei '\.(json|csv|kakeibo|enc)$'   # package*.json / tsconfig.json 以外が出ないこと
git log --all --name-only --format= | sort -u | grep -Ei '(^|/)(mf-|paypay-)'   # 何も出ないこと（履歴も含めて）
```

CI（`.github/workflows/ci.yml`）も、`*.csv` や想定外の `*.json` がコミットされると失敗します。

## 2. GitHub Pages を有効にする

1. GitHub のリポジトリ `isshin0929/household-finance-app` → **Settings** → **General** → 一番下の **Danger Zone** → **Change repository visibility** → **Public**
2. **Settings** → **Pages**
   - Source：**Deploy from a branch**
   - Branch：**main** / **/(root)** → **Save**
3. 1〜2分後に https://isshin0929.github.io/household-finance-app/ で開けるようになる（Actions タブの「pages build and deployment」が緑になれば完了）

以後は `main` に push するたびに自動で更新されます。開いているアプリは次回起動時に新しいコードになります。

### セキュリティヘッダーについて

GitHub Pages はレスポンスヘッダーを設定できないため、次のようにしています。

| 対策 | 方法 |
| --- | --- |
| CSP | `index.html` の `<meta http-equiv="Content-Security-Policy">`。スクリプトは自ドメインと `https://accounts.google.com/gsi/client`（Google 公式のログイン機能）だけ。通信先は自ドメイン・`accounts.google.com/gsi/`・`www.googleapis.com`（Drive API）だけ |
| クリックジャッキング | `<meta>` では `frame-ancestors` が効かないため、`src/app.js` で iframe 内に読み込まれたら動作を止める |
| リファラー | `<meta name="referrer" content="no-referrer">` |
| 検索エンジン | `<meta name="robots" content="noindex, nofollow">` |
| HTTPS | github.io は HTTPS のみ（Settings → Pages の **Enforce HTTPS** がオンであることを確認） |

`.nojekyll` を置き、Jekyll の変換を行わずにファイルをそのまま配信しています。

## 3. Drive 自動取り込みの準備（Google Cloud）

Drive「家計データ連携」フォルダの `mf-*.json` と `paypay-*.csv` を、アプリのボタン1つで取り込めるようにします。

### 3-1. プロジェクトと API

1. https://console.cloud.google.com/ でプロジェクトを作成（例：`kakeibo`）
2. **API とサービス** → **ライブラリ** → **Google Drive API** を有効にする

### 3-2. OAuth 同意画面（テストのまま）

1. **API とサービス** → **OAuth 同意画面**（Google Auth Platform）
2. User Type：**外部**
3. アプリ名（例：家計簿）、サポートメール・デベロッパー連絡先は本人のアドレス
4. **データアクセス（スコープ）**：`https://www.googleapis.com/auth/drive.readonly` と、分類などの自動保存を使う場合は `https://www.googleapis.com/auth/drive.file` を追加（`drive` フルアクセスは追加しない）
5. **対象（Audience）**：公開ステータスは **テスト** のまま。**テストユーザー** に本人の Google アカウントだけを追加する

テストモードでは、テストユーザー以外は認可できません。ログイン時に「Google はこのアプリを確認していません」と表示されますが、自分で作ったアプリなので **続行** を選んでかまいません。

> テストモードのアプリは、許可が7日で失効することがあります。このアプリはトークンを保存せず、取り込みのたびに許可を求めるので影響はありません。

### 3-3. OAuth クライアント ID

1. **API とサービス** → **認証情報** → **認証情報を作成** → **OAuth クライアント ID**
2. アプリケーションの種類：**ウェブ アプリケーション**
3. **承認済みの JavaScript 生成元**：`https://isshin0929.github.io` **だけ**（パスは付けない。localhost などは追加しない）
4. **承認済みのリダイレクト URI**：空欄（トークンモデルでは使わない）
5. 作成すると `〜.apps.googleusercontent.com` のクライアント ID が表示される。**クライアントシークレットは使わない**（アプリにもリポジトリにも入れない）

クライアント ID は秘密情報ではありません（ブラウザに渡る値で、生成元とテストユーザーの制限で守られます）。

### 3-4. クライアント ID をアプリに設定する

次のどちらかで設定します。

- **A（推奨）コードに書く**：`src/config.js` の `googleClientId: ''` にクライアント ID を入れて `main` に push する。すべての端末で設定不要になる
- **B 端末ごとに入れる**：アプリの「データ」画面 →「Google Drive から取り込み」→「設定」にクライアント ID を入力して保存（その端末のブラウザ内に保存される）

### 3-5. 取り込み

1. 「データ」画面（またはホーム）の **Drive から取り込む** を押す
2. Google のログイン画面で本人のアカウントを選び、Drive の読み取りを許可する
3. 「家計データ連携」フォルダの中で、前回から追加・更新されたファイルだけが取り込まれる（同じファイルを何度取り込んでも重複しない）

動作の詳細：

- Google Identity Services のトークンモデル。アクセストークンはメモリにだけ保持し、ページを閉じれば消える（localStorage 等に保存しない。リフレッシュトークンは扱わない）
- 取り込みのスコープは `drive.readonly`。読むのは「家計データ連携」フォルダ直下で、名前が `mf-` / `paypay-` で始まる `.json` / `.csv` だけ
- 同じ名前のフォルダが複数ある場合は、「設定」でフォルダ ID（Drive でフォルダを開いた URL の `folders/` 以降）を指定する
- 読み込めなかったファイルは、次の取り込みでもう一度試す。アプリで削除したファイルは自動では戻らない（「設定」の「すべて読み込み直す」で戻せる）
- 「ログアウト（許可を取り消す）」で、トークンを破棄し Google 側の許可も取り消す

### 3-6. 分類などの自動保存（任意）

1. Google Cloud の **Google Auth Platform** → **データアクセス** → **スコープを追加または削除** で `https://www.googleapis.com/auth/drive.file` を追加して保存する
2. アプリの「データ」画面 →「分類などを Drive に自動保存」→ **自動保存を始める** を押し、ログイン画面で追加の許可にもチェックを入れる
3. マイドライブに「家計アプリ_保存データ」フォルダができ、`家計アプリ設定_最新.json` と月ごとの控えが保存される

- `drive.file` で読み書きできるのは、このアプリが作ったファイルだけ。「家計データ連携」フォルダのファイルは変更できない
- 保存するのは「Drive から取り込む」を押したときと、その後ログインが有効な間（約1時間）に変更したとき。アプリを閉じている間は保存されない
- 別の端末では「自動保存を始める」を押すと、Drive の内容を使うか選べる。使わなかった方も控えとして残る

## 4. 確認方法

- Android の Chrome で本番 URL を開き、メニュー →「ホーム画面に追加」→ アプリとしてインストールされること
- 機内モードでホーム画面のアイコンから起動でき、データが表示されること
- PayPay の CSV やファイルアプリから「共有」→「家計簿」で取り込めること
- 「Drive から取り込む」で、ログイン後にフォルダ内の新しいファイルが取り込まれること

## 5. 運用

- データは端末ごとに独立しています。スマホと PC の両方で使う場合は、それぞれで取り込むか、「データ」画面のバックアップ（パスワード付き推奨）で移してください
- ブラウザのサイトデータを消すと家計データも消えます。定期的なバックアップを推奨します
- バックアップファイルには家計データが含まれます。共有の場所に置く場合はパスワードを付けてください
