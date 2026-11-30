/**
 * Clean KENKOU ERP - システムバージョン定義
 * 
 * 仕様: 機能追加・修正・デプロイごとにこのバージョン番号およびビルド日付をインクリメントします。
 * 画面上のヘッダー、モバイル表示、AI見積モーダルに常時表示され、
 * クライアントのキャッシュ状態を即座に確認できます。
 */

export const APP_VERSION = 'v1.4.1'
export const APP_BUILD_DATE = '2026.11.30-14:45'
export const APP_DESCRIPTION = 'セキュリティ・バグ・軽量化監査対応（xlsxオンデマンド動的ロードによる447kB削減・CSV/Excel数式インジェクション防止・一括upsert最適化・デッドコード整理）'
