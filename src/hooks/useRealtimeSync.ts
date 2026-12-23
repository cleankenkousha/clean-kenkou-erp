import { useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'

interface UseRealtimeSyncOptions {
  /** 監視対象のテーブル一覧（単一チャンネルでまとめて購読） */
  tables: string[]
  /** 変更検知・復帰・定期同期時に実行する裏側再取得コールバック */
  onSync: () => void | Promise<void>
  /** バックグラウンド定期同期の間隔（ミリ秒、デフォルト30秒） */
  pollIntervalMs?: number
}

const FOCUS_THROTTLE_MS = 3000
const EVENT_DEBOUNCE_MS = 250
const RECONNECT_DELAY_MS = 5000

/**
 * Supabase Realtime 購読 ＋ 切断時自動再接続 ＋ タブ復帰/フォーカス再取得 ＋ 軽量定期同期
 * を1つにまとめた共通フック。
 * F5 リロードなしで外部連携（公式LINE/GAS等）や他端末の更新を確実に画面へ反映する。
 */
export const useRealtimeSync = ({
  tables,
  onSync,
  pollIntervalMs = 30000,
}: UseRealtimeSyncOptions) => {
  const onSyncRef = useRef(onSync)
  onSyncRef.current = onSync

  const tablesKey = tables.join(',')

  useEffect(() => {
    let isMounted = true
    let activeChannel: ReturnType<typeof supabase.channel> | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let lastSyncAt = Date.now()
    let hasConnectedOnce = false

    const tableList = tablesKey.split(',').filter(Boolean)

    const runSync = (force = false) => {
      if (!isMounted) return
      const now = Date.now()
      if (!force && now - lastSyncAt < FOCUS_THROTTLE_MS) return
      lastSyncAt = now
      try {
        void onSyncRef.current()
      } catch (err) {
        console.error('[useRealtimeSync] sync error:', err)
      }
    }

    const scheduleDebouncedSync = () => {
      if (!isMounted) return
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        runSync(true)
      }, EVENT_DEBOUNCE_MS)
    }

    const cleanupChannel = () => {
      if (activeChannel) {
        try {
          supabase.removeChannel(activeChannel)
        } catch {
          // ignore
        }
        activeChannel = null
      }
    }

    const subscribeChannel = () => {
      if (!isMounted) return
      cleanupChannel()

      try {
        const channelId = `erp_sync_${tableList.join('_')}_${crypto.randomUUID()}`
        let ch = supabase.channel(channelId)

        for (const table of tableList) {
          ch = ch.on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table,
            },
            () => {
              scheduleDebouncedSync()
            }
          )
        }

        ch.subscribe((status) => {
          if (!isMounted) return
          if (status === 'SUBSCRIBED') {
            if (hasConnectedOnce) {
              // 再接続に成功した際は、切断中の取りこぼしを回収するため同期する
              runSync(true)
            }
            hasConnectedOnce = true
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            if (reconnectTimer) clearTimeout(reconnectTimer)
            reconnectTimer = setTimeout(() => {
              if (isMounted) subscribeChannel()
            }, RECONNECT_DELAY_MS)
          }
        })

        activeChannel = ch
      } catch (subErr) {
        console.warn('[useRealtimeSync] subscription warning:', subErr)
      }
    }

    subscribeChannel()

    // タブ復帰・ウィンドウフォーカス・ネットワーク復帰時に自動で最新化
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        runSync(false)
      }
    }
    const handleFocus = () => {
      runSync(false)
    }
    const handleOnline = () => {
      runSync(true)
      subscribeChannel()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleFocus)
    window.addEventListener('online', handleOnline)

    // 表示中タブのみ軽量な定期同期（Realtime 瞬断時の保険）
    const pollTimer = setInterval(() => {
      if (!isMounted || document.visibilityState !== 'visible') return
      if (Date.now() - lastSyncAt >= Math.min(pollIntervalMs - 2000, 10000)) {
        runSync(true)
      }
    }, pollIntervalMs)

    return () => {
      isMounted = false
      if (reconnectTimer) clearTimeout(reconnectTimer)
      if (debounceTimer) clearTimeout(debounceTimer)
      clearInterval(pollTimer)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('online', handleOnline)
      cleanupChannel()
    }
  }, [tablesKey, pollIntervalMs])
}
