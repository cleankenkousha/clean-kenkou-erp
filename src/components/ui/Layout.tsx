import React, { useState, useEffect, useMemo, useRef } from 'react'
import { NavLink, useNavigate, useLocation } from 'react-router-dom'
import {
  LayoutDashboard,
  Users,
  Briefcase,
  Settings,
  User,
  Activity,
  LogOut,
  Smartphone,
  Monitor,
  TrendingUp,
  Calendar,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { recordActivityLog } from '../../lib/activityLogger'
import { useProfiles } from '../../hooks/useProfiles'
import { useViewMode } from '../../hooks/useViewMode'
import { PwaInstallControl } from '../features/PwaInstallControl'
import { APP_VERSION, APP_BUILD_DATE } from '../../version'

interface LayoutProps {
  children: React.ReactNode
}

interface NavItem {
  label: string
  path: string
  icon: React.ComponentType<{ className?: string }>
}

const pcNavItems: NavItem[] = [
  { label: 'ダッシュボード', path: '/', icon: LayoutDashboard },
  { label: 'スケジュール', path: '/schedule', icon: Calendar },
  { label: '案件一覧', path: '/jobs', icon: Briefcase },
  { label: '顧客管理', path: '/customers', icon: Users },
  { label: '売上管理', path: '/sales', icon: TrendingUp },
  { label: '設定', path: '/settings', icon: Settings },
]

const mobileNavItems: NavItem[] = [
  { label: 'スケジュール', path: '/schedule', icon: Calendar },
  { label: '案件一覧', path: '/jobs', icon: Briefcase },
  { label: '顧客管理', path: '/customers', icon: Users },
  { label: '設定・品目', path: '/settings', icon: Settings },
]

export const Layout: React.FC<LayoutProps> = ({ children }) => {
  const navigate = useNavigate()
  const location = useLocation()
  const { isMobileMode, toggleViewMode } = useViewMode()
  const { profiles } = useProfiles()

  // パスワード変更モーダル状態
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false)
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)
  const [currentUserEmail, setCurrentUserEmail] = useState<string | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordMsg, setPasswordMsg] = useState<{ text: string; isError: boolean } | null>(null)
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false)
  const passwordModalTimerRef = useRef<number | null>(null)

  const closePasswordModal = () => {
    if (passwordModalTimerRef.current !== null) {
      window.clearTimeout(passwordModalTimerRef.current)
      passwordModalTimerRef.current = null
    }
    setIsPasswordModalOpen(false)
    setPasswordMsg(null)
  }

  // ログインユーザー情報の取得
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (data.user) {
        setCurrentUserId(data.user.id)
        setCurrentUserEmail(data.user.email || null)
      }
    })
    return () => {
      if (passwordModalTimerRef.current !== null) {
        window.clearTimeout(passwordModalTimerRef.current)
      }
    }
  }, [])

  // ログイン中のスタッフプロフィール特定
  const currentStaffProfile = useMemo(() => {
    if (!currentUserId && !currentUserEmail) return null
    return (
      profiles.find((p) => p.auth_user_id === currentUserId) ||
      profiles.find((p) => p.id === currentUserId) ||
      (currentUserEmail
        ? profiles.find((p) => p.email?.toLowerCase() === currentUserEmail.toLowerCase())
        : undefined) ||
      null
    )
  }, [profiles, currentUserId, currentUserEmail])

  const handleLogout = async () => {
    try {
      await recordActivityLog({
        actionType: 'logout',
        description: 'システムからログアウトしました',
        profileId: currentStaffProfile?.id || null,
        staffName: currentStaffProfile?.display_name || null,
        staffEmail: currentUserEmail,
      })
      await supabase.auth.signOut()
      navigate('/login', { replace: true })
    } catch (err) {
      console.error('Logout error:', err)
    }
  }

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    setPasswordMsg(null)

    const normalizePw = (s: string) =>
      s
        .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/\u3000/g, ' ')
        .trim()
    const cleanNew = normalizePw(newPassword)
    const cleanConfirm = normalizePw(confirmPassword)

    if (cleanNew.length < 6) {
      setPasswordMsg({ text: 'パスワードは6文字以上で入力してください。', isError: true })
      return
    }
    if (cleanNew !== cleanConfirm) {
      setPasswordMsg({ text: '新しいパスワードが一致しません。', isError: true })
      return
    }

    setIsUpdatingPassword(true)
    try {
      const { error } = await supabase.auth.updateUser({ password: cleanNew })
      if (error) {
        setPasswordMsg({ text: `変更に失敗しました: ${error.message}`, isError: true })
      } else {
        await recordActivityLog({
          actionType: 'account_update',
          description: '自身のログインパスワードを変更しました',
          profileId: currentStaffProfile?.id || null,
          staffName: currentStaffProfile?.display_name || null,
          staffEmail: currentUserEmail,
        })
        setPasswordMsg({ text: '✅ パスワードを正常に変更しました！', isError: false })
        setNewPassword('')
        setConfirmPassword('')
        if (passwordModalTimerRef.current !== null) {
          window.clearTimeout(passwordModalTimerRef.current)
        }
        passwordModalTimerRef.current = window.setTimeout(() => {
          closePasswordModal()
        }, 2000)
      }
    } catch (err: any) {
      setPasswordMsg({ text: `例外エラー: ${err.message || String(err)}`, isError: true })
    } finally {
      setIsUpdatingPassword(false)
    }
  }

  // モード切り替え時にスマートにリダイレクト
  const handleToggleViewMode = () => {
    const nextIsMobile = !isMobileMode
    toggleViewMode()

    // モバイルモードへ切り替えた際、ダッシュボード(/)にいた場合は /jobs へ移動
    if (nextIsMobile && location.pathname === '/') {
      navigate('/jobs')
    }
  }

  const navItems = isMobileMode ? mobileNavItems : pcNavItems

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-surface font-sans antialiased">

      {/* Header (上部ナビゲーション: 高さ 56px, bg-white backdrop-blur-sm) */}
      <header className="h-14 flex-shrink-0 bg-white border-t-[3px] border-t-brand-main border-b border-border px-3 md:px-6 flex items-center justify-between z-10">
        <div className="flex items-center space-x-3 md:space-x-6">
          {/* App Brand Header */}
          <div className="flex items-center space-x-2">
            <div className="p-1.5 bg-brand-main text-white rounded-md shadow-xs">
              <Activity className="w-4 h-4" />
            </div>
            <span className="font-bold text-main tracking-tight text-sm md:text-base">
              Clean KENKOU ERP
            </span>
            {isMobileMode && (
              <span className="text-[10px] bg-brand-soft text-brand-text border border-brand-border px-1.5 py-0.5 rounded font-bold">
                携帯・タブレット版
              </span>
            )}
          </div>

          {/* PC表示時のトップナビゲーション */}
          {!isMobileMode && (
            <nav className="hidden md:flex items-center space-x-1">
              {pcNavItems.map((item) => {
                const Icon = item.icon

                return (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    end={item.path === '/'}
                    className={({ isActive }) =>
                      `flex items-center space-x-2 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                        isActive
                          ? 'bg-brand-main text-white shadow-sm'
                          : 'text-sub hover:bg-brand-soft hover:text-brand-text'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4 flex-shrink-0" />
                    <span>{item.label}</span>
                  </NavLink>
                )
              })}
            </nav>
          )}
        </div>

        {/* User Info, 表示モード切替 & ログアウトボタン (右端) */}
        <div className="flex items-center space-x-2 md:space-x-3">
          {/* 📲 PWAインストール / アイコン・カラー最新化ボタン */}
          <PwaInstallControl variant="header" />

          {/* 💻 PC / 📱 モバイル 表示切り替えボタン */}
          <button
            type="button"
            onClick={handleToggleViewMode}
            className={`flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all border shadow-sm ${
              isMobileMode
                ? 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100'
                : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
            }`}
            title={isMobileMode ? 'PCモード表示へ切替' : '携帯・タブレット表示へ切替'}
          >
            {isMobileMode ? (
              <>
                <Monitor className="w-4 h-4 text-purple-600" />
                <span className="hidden sm:inline">PC表示へ</span>
              </>
            ) : (
              <>
                <Smartphone className="w-4 h-4 text-blue-600" />
                <span className="hidden sm:inline">携帯・タブレット表示へ</span>
              </>
            )}
          </button>

          {/* バージョン表示バッジ (スマホ・タブレット・PC全対応) */}
          <div
            className="flex items-center space-x-1 px-2 py-1 bg-slate-100 text-slate-700 border border-slate-200 rounded-md text-[11px] font-mono font-bold cursor-default"
            title={`システムバージョン: ${APP_VERSION} (ビルド: ${APP_BUILD_DATE})`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
            <span>{APP_VERSION}</span>
          </div>

          <div className="hidden lg:flex flex-col text-right text-xs">
            <span className="font-bold text-main">
              {currentStaffProfile?.display_name
                ? `${currentStaffProfile.display_name} さん`
                : currentUserEmail || '有限会社クリーン健康社'}
            </span>
            <span className="text-[10px] text-sub font-mono">
              {currentUserEmail || `${APP_VERSION} (${APP_BUILD_DATE})`}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setIsPasswordModalOpen(true)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-main hover:bg-slate-200 transition-colors border border-border min-h-[36px] flex items-center space-x-1.5 cursor-pointer text-xs font-semibold"
            title="アカウント・パスワード変更"
          >
            <User className="w-4 h-4 text-slate-700" />
            {currentStaffProfile?.display_name && (
              <span className="hidden sm:inline lg:hidden">
                {currentStaffProfile.display_name}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center space-x-1 px-2.5 py-1.5 text-xs font-medium text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-md transition-colors min-h-[36px]"
            title="ログアウト"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">ログアウト</span>
          </button>
        </div>
      </header>

      {/* Main Content Area (スマホ・タブレット時ボトムナビと重ならないよう pb-20 付与) */}
      <main className={`flex-1 overflow-y-auto bg-surface p-3 md:p-6 ${isMobileMode ? 'pb-24' : 'pb-20 md:pb-6'}`}>
        {children}
      </main>

      {/* パスワード変更モーダル */}
      {isPasswordModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white w-full max-w-sm rounded-2xl border border-border shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <h2 className="text-base font-bold text-main">パスワードの変更</h2>
                <p className="text-[11px] text-sub truncate mt-0.5">
                  ログイン中: {currentStaffProfile?.display_name ? `${currentStaffProfile.display_name} (${currentUserEmail})` : currentUserEmail}
                </p>
              </div>
              <button
                type="button"
                onClick={closePasswordModal}
                className="text-slate-400 hover:text-slate-600 text-lg font-bold p-1"
              >
                ✕
              </button>
            </div>

            {passwordMsg && (
              <div
                className={`p-2.5 rounded-lg text-xs font-semibold ${
                  passwordMsg.isError
                    ? 'bg-rose-50 border border-rose-200 text-rose-800'
                    : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                }`}
              >
                {passwordMsg.text}
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-main mb-1">新しいパスワード (6文字以上)</label>
                <input
                  type="password"
                  placeholder="••••••••"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  autoFocus
                  className="w-full p-2 border border-border rounded-lg text-xs bg-white text-main focus:ring-2 focus:ring-brand-main"
                />
              </div>

              <div>
                <label className="block font-semibold text-main mb-1">新しいパスワード (確認再入力)</label>
                <input
                  type="password"
                  placeholder="••••••••"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  className="w-full p-2 border border-border rounded-lg text-xs bg-white text-main focus:ring-2 focus:ring-brand-main"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={closePasswordModal}
                  className="px-3 py-1.5 border border-border rounded-lg text-xs font-semibold text-sub hover:bg-slate-100"
                >
                  キャンセル
                </button>
                <button
                  type="submit"
                  disabled={isUpdatingPassword}
                  className="px-3 py-1.5 bg-brand-main hover:bg-brand-hover text-white rounded-lg text-xs font-bold shadow-xs disabled:opacity-50"
                >
                  {isUpdatingPassword ? '変更中...' : 'パスワードを変更'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* スマホ・タブレット用固定ボトムナビゲーション */}
      <nav className={`${isMobileMode ? 'flex' : 'md:hidden flex'} fixed bottom-0 left-0 right-0 h-16 bg-white/95 backdrop-blur-md border-t border-border items-center justify-around z-40 px-1 shadow-lg`}>
        {navItems.map((item) => {
          const Icon = item.icon

          return (
            <NavLink
              key={item.path}
              to={item.path}
              end={item.path === '/'}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center py-1 px-2.5 rounded-lg text-[10px] font-medium transition-all min-h-[44px] min-w-[48px] ${
                  isActive
                    ? 'text-brand-text font-bold bg-brand-soft'
                    : 'text-sub hover:text-main'
                }`
              }
            >
              <Icon className="w-5 h-5 mb-0.5" />
              <span className="truncate max-w-[64px]">{item.label}</span>
            </NavLink>
          )
        })}
      </nav>
    </div>
  )
}
