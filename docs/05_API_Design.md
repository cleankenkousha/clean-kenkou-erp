# 05_API Design

## 第1章：API設計思想 (API Philosophy)

### 1.1 Supabase SDKの基本利用

* 本システムでは、自前でREST APIサーバーを構築せず、フロントエンド（React）から **Supabase Client SDK (`@supabase/supabase-js`)** を直接呼び出してデータ操作（CRUD）を行うことを基本とする。
* これにより、開発スピードを大幅に向上させるとともに、通信の記述をシンプルに保つ。

### 1.2 セキュリティと Edge Functions の活用

* フロントエンドから直接SDKを叩くため、データアクセスの権限チェックはデータベース側（RLS: Row Level Security）に完全に委ねる。
* **例外処理** : OpenAI APIへのアクセスや、複雑なデータ加工、外部システム（牛若丸など）との連携といった「フロントエンドに秘密鍵（APIキー）を持たせたくない処理」や「重い処理」は、Supabaseの **Edge Functions** を中継APIとして構築し、そこを経由して実行する。

## 第2章：データ操作ルール (Data Operations)

### 2.1 顧客管理 (Customers)

* **検索** : 電話受付時のサジェスト表示のため、`name`（名前）および `phone`（電話番号）での「あいまい検索（`ilike`）」を多用する。
* **作成/更新** : 新規受付時、存在しない顧客の場合は即座に `insert` し、ID（UUID）を返す。

### 2.2 案件管理 (Jobs - 最重要)

* **一覧取得** : ダッシュボードのカンバンボード表示用に、ステータス（`status`）ごとのデータ取得を行う。未完了の案件を優先的に取得する。
* **ステータス更新** : カンバン上で案件がドラッグ＆ドロップされた際、対象案件の `status` と `updated_at` のみを部分更新（`update`）する。
* **担当者アサイン** : 案件に担当者を割り当てる際、`assigned_to` カラムを更新する。

## 第3章：リアルタイム通信 (Realtime Subscriptions)

### 3.1 ダッシュボードの同期

複数人が同時にシステムを操作する業務環境を考慮し、Supabaseの **Realtime機能** を活用する。

* **対象** : `jobs`（案件）テーブルの変更。
* **挙動** : 誰かが案件のステータスを変更したり、新しい電話受付（新規案件）を作成した瞬間、画面を再読み込み（リロード）することなく、**全オペレーターのダッシュボード（カンバンボード）に即座に変更が反映される**ようにする。

## 第4章：AI機能および管理向けAPI (Edge Functions)

電話要約やサジェストなど、AI機能や管理者向けアカウント操作を利用するための専用APIエンドポイント（Edge Functions）を定義する。

### 4.1 `/ai-suggest` (AI入力補助)

* **役割** : 顧客情報や過去の履歴（直近のSpot Collectionsなど）をOpenAIに渡し、「今回の回収品目や希望時間の予測」を生成して返す。
* **通信** : フロントエンド → Edge Function → OpenAI API → (結果) → フロントエンド

### 4.2 `/ai-analyze-unbilled` (請求漏れ検知)

* **役割** : 定期的にデータベースをスキャンし、「回収完了だが請求されていない案件」をリストアップして、ダッシュボードへの警告（アラート）データを生成する。

### 4.3 `/manage-staff-auth` (スタッフ認証アカウント発行・パスワード管理)

* **役割** : システム設定画面から、架空メールアドレス（例: `chiba@kenkou.co.jp`）を含む社内スタッフのログインアカウント作成（メール確認自動完了: `email_confirm: true`）およびパスワード直接変更を Supabase Admin API 経由で実行する。
* **通信** : フロントエンド（Settings） → Edge Function (`manage-staff-auth`) → Supabase Auth Admin API & `public.profiles` 更新 → フロントエンド

#### 4.4 `POST /ingest-line-form` (`verify_jwt: false` / `X-Webhook-Secret` 認証)
* **用途** : 公式LINE → Googleフォーム → Googleスプレッドシート（GAS `onFormSubmit` / 一括同期）から送信される受付データ（個人12項目・法人18項目の別シート運用を自動判別）を受信し、`customers` への名寄せ・新規登録と `jobs`（`status: 'received'`）の自動起票を行う。
* **法人重複ヘッダー＆複数シート対応** : 法人フォームでセクション分岐により発生する同名列（`業種`・`ごみの種類` 等）は GAS 側で空値上書きを防ぎ `' / '` で自動統合する。顧客名は法人時は `会社・店舗名` を優先登録し、確定作業日未定のため `scheduled_date` は `NULL` のまま `receptionNote` へ補足項目を保存する。
* **名寄せ・既定欄反映＆メモ重複排除** : 電話番号一致でリピーター判定を行い、最新住所・電話番号があれば既定の顧客欄へ自動反映する。お名前が一致しても既存顧客に別電話番号が登録済みの場合は同姓同名の別顧客として新規登録する。名前・電話番号・住所は既定の顧客欄へ転記するため、`receptionNote` からは重複記載を省き補足項目（LINE表示名・メール・ごみの種類・品目・数量・ご担当者名・希望事項等）のみを記録する。
* **認証方式** : HTTPヘッダー `X-Webhook-Secret` の値を SHA-256 ハッシュ化し、`public.webhook_secrets` (`key = 'line_form_webhook'`) のハッシュ値と定数時間比較で検証する（認証失敗時は HTTP 401）。
* **冪等性・重複防止** : 入力情報から一意の `[LINE受付ID: LINE-...]` を生成して `jobs.notes` 内を検索し、同一送信が既に登録済みの場合は重複作成せず `duplicated: true` を返す。
* **通信** : Google Apps Script (`docs/integrations/line_form_gas.gs`) → Edge Function (`ingest-line-form`) → `public.customers` / `public.jobs` / `public.activity_logs`
