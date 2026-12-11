# Clean KENKOU ERP - 作業進捗および次回残課題ログ

**最終更新日時**: 2026-12-11 13:05

**現在のバージョン**: v1.5.0

**ステータス**:
**公式LINE・Googleフォーム受付自動連携（v1.5.0）**を実装し、Edge Function `ingest-line-form` デプロイ・GASテンプレート作成・`LINE`バッジ＆受付メモ表示対応・本番ビルド検証を完了。

---

## 0. 本日のアップデート（2026-12-11 / v1.5.0）

1. **公式LINE・Googleフォーム連携用 Webhook Edge Function (`ingest-line-form`)**:
   * `public.webhook_secrets` テーブル（RLS有効・`anon`/`authenticated`全権限剥奪）に `line_form_webhook` の SHA-256 ハッシュを保持し、`X-Webhook-Secret` ヘッダーで安全に認証（`verify_jwt: false`）。
   * 12列のフォーム項目を受信し、`[LINE受付ID: ...]` による重複スキップ、`customers` への電話番号/顧客名名寄せ（`deleted_at IS NULL` 対象）＆不足情報補完・新規顧客登録、`jobs` への `status: 'received'` 登録（`jobNotes.ts` 互換 JSON）、`activity_logs` 記録を実行。
2. **Google Apps Script (GAS) 連携テンプレート (`docs/integrations/line_form_gas.gs`)**:
   * `onFormSubmit` 自動送信、管理メニュー（最新行テスト送信・未連携行一括同期・シークレットプロパティ保存）、スプレッドシート末尾3列への連携ステータス自動記録に対応。
3. **ERP画面 UI 対応**:
   * `KanbanBoard.tsx` / `Jobs.tsx` に `#06C755` の `LINE` バッジを追加し、`TaskDetailModal.tsx` に `受付メモ・フォーム回答内容` セクションを追加。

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
| データベース（Supabase PostgreSQL） | 稼働中（最新） | 全ERPテーブル `{authenticated}` RLS 保護済 |
| Edge Function `manage-staff-auth` | Version 3 稼働中 | `verify_jwt: true` |
| Edge Function `gemini-analyze` | Version 12 稼働中 | `verify_jwt: true` |
| Edge Function `ingest-line-form` | Version 1 稼働中 | `verify_jwt: false`（`X-Webhook-Secret` 認証） |
| フロントエンド（Netlify 本番環境） | **v1.5.0 反映済** | 公式LINE・Googleフォーム自動連携対応済 |

### 今後の運用確認タスク
1. **D日報用 `daily_report_*` テーブルの RLS 方針確認**: 同居する `daily_report_*` 6テーブルは D日報アプリ側の通信維持のため `{anon, authenticated}` のまま維持中。
2. **未設定スタッフの個別パスワード発行**: `設定 ＞ 担当者・スタッフ管理`。

---

*記録者: Antigravity AI Assistant*
