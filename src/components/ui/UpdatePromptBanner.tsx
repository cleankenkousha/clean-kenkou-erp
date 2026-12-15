import React, { useState, useEffect, useCallback, useRef } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { APP_VERSION } from '../../version'

interface RemoteVersionInfo {
  version: string
  buildDate?: string
  description?: string
}

const CHECK_INTERVAL_MS = 10 * 60 * 1000 // 10分おきにチェック
const VISIBILITY_THROTTLE_MS = 60 * 1000 // 画面復帰時の連打チェック防止（最短60秒間隔）

/**
 * 本番環境で新バージョンが公開されたことを検知し、
 * 「新しいバージョンがあります。更新しますか？」バナーを表示するコンポーネント
 */
export const UpdatePromptBanner: React.FC = () => {
  const [availableInfo, setAvailableInfo] = useState<RemoteVersionInfo | null>(null)
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)
  const [isReloading, setIsReloading] = useState(false)
  const lastCheckAtRef = useRef<number>(0)

  const checkForUpdate = useCallback(async (force = false) => {
    // ローカル開発サーバーではチェックしない
    if (import.meta.env.DEV) return

    const now = Date.now()
    if (!force && now - lastCheckAtRef.current < VISIBILITY_THROTTLE_MS) {
      return
    }
    lastCheckAtRef.current = now

    try {
      const res = await fetch(`/version.json?t=${now}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      })
      if (!res.ok) return

      const data = (await res.json()) as RemoteVersionInfo
      if (data && typeof data.version === 'string' && data.version.trim() && data.version !== APP_VERSION) {
        setAvailableInfo(data)
      }
    } catch {
      // オフライン・一時的な通信失敗は無視する
    }
  }, [])

  useEffect(() => {
    if (import.meta.env.DEV) return

    // 初回描画の妨げにならないよう3秒後に初回チェック
    const initialTimer = window.setTimeout(() => {
      void checkForUpdate(true)
    }, 3000)

    const intervalId = window.setInterval(() => {
      void checkForUpdate(false)
    }, CHECK_INTERVAL_MS)

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate(false)
      }
    }

    const handleFocus = () => {
      void checkForUpdate(false)
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleFocus)

    return () => {
      window.clearTimeout(initialTimer)
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleFocus)
    }
  }, [checkForUpdate])

  const handleApplyUpdate = async () => {
    setIsReloading(true)
    try {
      // 古いキャッシュを削除して最新版を確実に取得
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map((key) => caches.delete(key)))
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations()
        await Promise.all(regs.map((reg) => reg.update().catch(() => undefined)))
      }
    } catch {
      // キャッシュ削除失敗時もリロードを続行
    } finally {
      window.location.reload()
    }
  }

  if (!availableInfo || availableInfo.version === dismissedVersion) {
    return null
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="print:hidden sticky top-0 z-[100] bg-emerald-700 text-white border-b border-emerald-800 shadow-md px-3 py-2"
    >
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <RefreshCw className={`w-4 h-4 flex-shrink-0 ${isReloading ? 'animate-spin' : ''}`} />
          <div className="min-w-0">
            <span className="font-bold">
              新しいバージョン（{availableInfo.version}）が公開されています。更新しますか？
            </span>
            {availableInfo.description && (
              <span className="hidden md:inline text-emerald-100 ml-2">
                — {availableInfo.description}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button
            type="button"
            disabled={isReloading}
            onClick={handleApplyUpdate}
            className="px-3 py-1 rounded bg-white text-emerald-800 hover:bg-emerald-50 font-bold text-xs shadow-sm transition-colors disabled:opacity-60"
          >
            {isReloading ? '更新中...' : '今すぐ更新'}
          </button>
          <button
            type="button"
            disabled={isReloading}
            onClick={() => setDismissedVersion(availableInfo.version)}
            className="p-1 rounded hover:bg-emerald-600 text-emerald-100 transition-colors"
            title="あとで更新する"
            aria-label="閉じる"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
