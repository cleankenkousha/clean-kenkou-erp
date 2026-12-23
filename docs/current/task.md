# Clean KENKOU ERP - 作業進捗および次回残課題ログ

**最終更新日時**: 2026-12-23 11:06

**現在のバージョン**: v1.5.5

**ステータス**:
**リアルタイム自動反映強化（`v1.5.5`：`useRealtimeSync` 導入による切断時自動再接続・タブ復帰再取得・30秒定期同期・`customers` テーブル Realtime 有効化）**を実装・本番デプロイ完了。

---

## 0. 本日の作業進捗（2026-12-11 / v1.5.0〜v1.5.1）

1. **公式LINE・Googleフォーム連携用 Webhook Edge Function (`ingest-line-form` Version 2)**:
   * `public.webhook_secrets` テーブル（RLS有効・`anon`/`authenticated`全権限剥奪）に `line_form_webhook` の SHA-256 ハッシュを保持し、`X-Webhook-Secret` ヘッダーで安全に認証（`verify_jwt: false`）。
   * 個人（12列）・法人（18列）を自動判別し、法人案件は `会社・店舗名` を顧客名として `customers` に名寄せ/新規登録し、`【LINE・法人】` / `【LINE・個人】` タイトルで `jobs`（`status: 'received'`, `scheduled_date: null`）を自動起票。
2. **Google Apps Script (GAS) 連携テンプレート (`docs/integrations/line_form_gas.gs`)・本番導入完了**:
   * 重複見出し（`業種`・`ごみの種類` の2列）の空値上書き防止マージと複数シート自動判定に対応。
   * 個人スプレッドシート・法人スプレッドシートそれぞれ（パターンA）へスクリプト設置、スクリプトプロパティ登録、`onFormSubmit` トリガー設定を完了。個人シートから本番DB（`customers`・`jobs`）への自動登録を確認済み。
   * なお、トリガー設定後は Google クラウド側で常時待機するため、スプレッドシートやPCを閉じていても自動連携される。
3. **ERP画面 UI 対応**:
   * [jobNotes.ts](file:///c:/Users/有限会社山鹿健康社/Desktop/ちばG/AI/Clean%20KENKOU%20ERP/src/lib/jobNotes.ts) に `getLineReceptionBadge` を追加し、`KanbanBoard.tsx` / `Jobs.tsx` / `TaskDetailModal.tsx` で `LINE法人`・`LINE個人`・`LINE` バッジおよび `receptionNote` フォーム回答表示を実装（`v1.5.1` まで Netlify 反映用に `main` へプッシュ済み：`25ace89`）。
4. **ルートフォルダ整理（ローカルコミット `fca9807`）**:
   * 普段の業務で不要な開発・説明用補助ファイル（`開発サーバー起動.bat`, `start.bat`, `GitHubへ送信.bat`, `スライド発表_開始.bat`, `.docx` 2件）を [開発動作確認用](file:///c:/Users/有限会社山鹿健康社/Desktop/ちばG/AI/Clean%20KENKOU%20ERP/開発動作確認用/README.md) フォルダへ移動し、`.bat` の相対パス補正（`%~dp0..`）を実施。

### 次回やるべき残課題（優先順）
1. **法人用Googleスプレッドシートからの本番テスト送信確認**: 法人フォーム／テストメニューから1件送信し、ERP画面で `LINE法人` バッジ・`【LINE・法人】` タイトル・`receptionNote` 18項目表示・`scheduled_date: NULL` を最終確認する。
2. **動作確認用テストデータの整理**: 個人テスト送信で登録された顧客（例：`あり`）および法人テスト送信で登録されるテスト案件・テスト顧客をERPまたはDBから削除する。
3. **ローカルコミット分の GitHub プッシュ**: `開発動作確認用/` フォルダ整理および本 `task.md` 更新分のローカルコミットを、次回機能改修時とまとめて（または希望時に）`git push` する。
4. **実運用フィードバックに基づくLINE連携調整**: 実際の問い合わせ内容を見ながら、案件タイトル表記・受付メモの項目順・担当通知や運用フローの調整を検討する。
5. **継続確認タスク**: 同居 `daily_report_*` 6テーブルの RLS 方針確認（D日報側の通信維持）、未設定スタッフの個別パスワード発行（`設定 ＞ 担当者・スタッフ管理`）。

---

## 1. 過去の監査・修正サマリー（2026-11-30 / v1.4.1〜v1.4.2）

1. **バンドル大幅軽量化（`xlsx` 447 kB のオンデマンド動的ロード化）**:
   * `ExcelImportModal.tsx` および `ExportModal.tsx` のトップレベル静的 `import * as XLSX from 'xlsx'` を廃止し、ファイル読込時・Excel出力実行時のみ `await import('xlsx')` で動的ロードする構成へ刷新（通常画面での 447 kB チャンク読み込みを解消）。
   * あわせて `ExcelImportModal.tsx` に 10MB ファイルサイズ上限・拡張子検証を追加。
2. **CSV / Excel 数式インジェクション（Formula Injection）対策**:
   * `src/lib/csvSanitizer.ts`（`sanitizeSpreadsheetCell` / `formatCsvCell`）を新設し、`Jobs.tsx`（CSV出力）、`Settings.tsx`（全件バックアップCSV）、`ExportModal.tsx`（Excel集計出力）のすべての自由入力セルに適用。
3. **バグ防止・耐障害性強化**:
   * `useCompanySettings.ts` の `localStorage` JSONパース破損時フォールバック（`try/catch`）とクラウド保存失敗時の `false` 返却＋`Settings.tsx` でのエラー通知を実装。
   * `Jobs.tsx` の新規受付・詳細保存における UUID 文字列スタッフ誤登録防止、`handleCreateNewTask` の `Promise<boolean>` 化、スケジュール連携エラー時のアラート通知を `Dashboard.tsx` と統一。
   * `Layout.tsx`・`JobReceptionForm.tsx`・`PwaInstallControl.tsx` の `setTimeout` を `useRef` で管理し、モーダル閉鎖・アンマウント時に `clearTimeout` するよう改善。
4. **通信効率化・デッドコード＆未使用依存パッケージ削除**:
   * `useProfiles.ts` の `syncAllProfiles` を N+1 直列ループから単一バルク `.upsert(toUpsert, { onConflict: 'id' })`（1リクエスト）へ最適化。
   * `activityLogger.ts` でローカルプロファイルキャッシュを優先参照し、毎回の `profiles` 全件 SELECT を削減。
   * 未使用パッケージ `@dnd-kit/sortable`, `@dnd-kit/utilities` および未使用コンポーネント `src/components/features/QuotePrintModal.tsx` を削除。
   * 旧補助 SQL ファイル（`create_staff_schedules.sql`, `fix_profiles_constraints.sql`）の RLS 記述を `{authenticated}` 限定へ統一。

---

## 2. 過去の作業（v1.3.0〜v1.4.0）

* **v1.4.0**: 実施日ベース（`jobs.scheduled_date`）の月別見積金額 vs 売上金額ダッシュボード、予想見積金額（`jobs.estimated_amount`）入力対応。
* **v1.3.1 (Phase 2)**: AI見積 `gemini-analyze` (v12)、スタッフ認証管理 `manage-staff-auth` (v3)、ログインスタッフRPC `get_login_staff_list()`、受付・スケジュール・PWA改善。
* **v1.3.0 (Phase 1)**: Critical 12件（C-1〜C-12）および主要 High バグ一括解消。

---

## 3. システムの現状・確認事項

| 機能・コンポーネント | 状況 | 備考 |
| :--- | :--- | :--- |
| データベース（Supabase PostgreSQL） | 稼働中（最新） | 全ERPテーブル `{authenticated}` RLS 保護済・`jobs` & `customers` Realtime 有効 |
| Edge Function `manage-staff-auth` | Version 3 稼働中 | `verify_jwt: true` |
| Edge Function `gemini-analyze` | Version 14 稼働中 | `verify_jwt: true`（`gemini-3.5-flash-lite` 最優先・25秒タイムアウト・動的フォールバック対応） |
| Edge Function `ingest-line-form` | Version 3 稼働中 | `verify_jwt: false`（`X-Webhook-Secret` 認証・個人/法人自動判別・名寄せ厳格化＆メモ重複整理済） |
| フロントエンド（Netlify 本番環境） | **v1.5.5 反映済** | Realtime自動再接続・タブ復帰/30秒定期同期・LINE連携・AI見積高速化対応済 |

---

*記録者: Antigravity AI Assistant*
