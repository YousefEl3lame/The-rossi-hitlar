import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  Bot,
  Code2,
  CreditCard,
  Crown,
  Headphones,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  Smartphone,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { AdminViews, type AdminTab } from './components/AdminViews';
import { AuthView } from './components/AuthView';
import { ClientViews, type ClientTab } from './components/ClientViews';
import { LandingPage } from './components/LandingPage';
import { api, ASSET_CREST_URL } from './lib/api';
import type { AuthUser, ClientDashboardData, PublicOverview } from './types';

type AppTab = ClientTab | AdminTab;

export default function App() {
  const [overview, setOverview] = useState<PublicOverview | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [dashboard, setDashboard] = useState<ClientDashboardData | null>(null);
  const [view, setView] = useState<'loading' | 'landing' | 'auth' | 'app'>('loading');
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'claim'>('login');
  const [activeTab, setActiveTab] = useState<AppTab>('overview');
  const [pendingQuickSessionId, setPendingQuickSessionId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const loadSessionAndDashboard = useCallback(async () => {
    try {
      const ov = await api.getOverview();
      setOverview(ov);
    } catch {
      // ignore overview failure
    }

    try {
      const dash = await api.getClientDashboard();
      setUser(dash.user);
      setDashboard(dash);
      setActiveTab((prev) =>
        prev === 'overview' && dash.user.role === 'client' ? 'sessions' : prev,
      );
      setView('app');
    } catch {
      setUser(null);
      setDashboard(null);
      setView('landing');
    }
  }, []);

  const refreshDashboard = useCallback(async () => {
    const dash = await api.getClientDashboard();
    setUser(dash.user);
    setDashboard(dash);
  }, []);

  useEffect(() => {
    void loadSessionAndDashboard();
  }, [loadSessionAndDashboard]);

  async function handleLogout() {
    await api.logout();
    setUser(null);
    setDashboard(null);
    setPendingQuickSessionId(null);
    setActiveTab('overview');
    setView('landing');
  }

  if (view === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm font-black text-[#111111]">
        <div className="rh-surface px-6 py-4">جارٍ تحميل منصة 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹...</div>
      </div>
    );
  }

  if (view === 'landing') {
    return (
      <LandingPage
        overview={overview}
        onNavigateAuth={(mode) => {
          setAuthMode(mode);
          setView('auth');
        }}
        onQuickLinked={async (loggedIn, sessionId) => {
          setUser(loggedIn);
          setPendingQuickSessionId(sessionId);
          setActiveTab('sessions');
          await refreshDashboard();
          setView('app');
        }}
      />
    );
  }

  if (view === 'auth' || !user || !dashboard) {
    return (
      <AuthView
        initialMode={authMode}
        needsOwnerSetup={Boolean(overview?.needsOwnerSetup)}
        onBack={() => setView('landing')}
        onSuccess={async (loggedIn) => {
          setUser(loggedIn);
          setActiveTab(loggedIn.role === 'owner' || loggedIn.role === 'admin' ? 'admin_overview' : 'sessions');
          await refreshDashboard();
          setView('app');
        }}
      />
    );
  }

  const isAdmin = user.role === 'owner' || user.role === 'admin';
  const unreadCount = dashboard.notifications.filter((n) => n.is_read === 0).length;

  const clientNav: Array<{ id: ClientTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'نظرة عامة', icon: LayoutDashboard },
    { id: 'sessions', label: 'جلسات واتساب (كود + QR)', icon: Smartphone },
    { id: 'vip', label: 'اشتراك VIP', icon: Crown },
    { id: 'commands', label: 'الأوامر والمحاكي', icon: Terminal },
    { id: 'notifications', label: unreadCount > 0 ? `الإشعارات (${unreadCount})` : 'الإشعارات', icon: Bell },
    { id: 'support', label: 'الدعم الفني', icon: Headphones },
  ];

  const adminNav: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'admin_overview', label: 'إحصائيات الإدارة', icon: Activity },
    { id: 'admin_payments', label: 'مراجعة الدفعات', icon: CreditCard },
    { id: 'admin_users', label: 'المستخدمون والحصص', icon: Users },
    { id: 'admin_sessions', label: 'كل الجلسات', icon: Smartphone },
    { id: 'admin_settings', label: 'إعدادات المنصة وتيليجرام', icon: Settings },
    { id: 'admin_commands', label: 'إدارة الأوامر', icon: Code2 },
    { id: 'admin_api', label: 'مكتبة API ومشاركة الأكواد', icon: Code2 },
    { id: 'admin_developers', label: 'المطورون', icon: ShieldCheck },
    { id: 'admin_tickets', label: 'التذاكر والإشعارات', icon: Headphones },
    { id: 'admin_logs', label: 'سجلات الأمان', icon: Terminal },
  ];

  const renderSidebar = () => (
    <div className="flex h-full flex-col justify-between p-4">
      <div className="space-y-5">
        <div className="flex items-center gap-3 border-b-[2.5px] border-[#111111] pb-4">
          <img
            src={ASSET_CREST_URL}
            alt="شعار"
            className="h-10 w-10 rounded-xl border-[2.5px] border-[#111111] object-cover"
          />
          <div>
            <div className="text-sm font-black text-[#111111]">𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹</div>
            <div className="text-[11px] font-bold text-[#4b5563]">{user.displayName}</div>
          </div>
        </div>

        <nav className="space-y-1.5">
          <div className="px-2 pb-1 text-[11px] font-black text-[#4b5563]">مساحة العميل</div>
          {clientNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-xl border-2 px-3 py-2 text-xs font-black transition ${
                  active
                    ? 'border-[#111111] bg-[#ffd21f] text-[#111111] shadow-[2.5px_2.5px_0px_#111111]'
                    : 'border-transparent text-[#374151] hover:bg-[#f3f4f6] hover:text-[#111111]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}

          {isAdmin && (
            <>
              <div className="px-2 pb-1 pt-4 text-[11px] font-black text-[#111111]">لوحة المطور والمالك</div>
              {adminNav.filter((item) => item.id !== 'admin_api' || user.role === 'owner').map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-xl border-2 px-3 py-2 text-xs font-black transition ${
                      active
                        ? 'border-[#111111] bg-[#ffd21f] text-[#111111] shadow-[2.5px_2.5px_0px_#111111]'
                        : 'border-transparent text-[#374151] hover:bg-[#f3f4f6] hover:text-[#111111]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </>
          )}
        </nav>
      </div>

      <button
        type="button"
        onClick={handleLogout}
        className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl border-[2.5px] border-[#111111] bg-[#fee2e2] py-2.5 text-xs font-black text-[#991b1b] shadow-[2.5px_2.5px_0px_#111111] hover:bg-[#fecaca]"
      >
        <LogOut className="h-4 w-4" />
        <span>تسجيل الخروج</span>
      </button>
    </div>
  );

  return (
    <div className="min-h-screen text-[#111111] lg:flex">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-l-[3px] border-[#111111] bg-white lg:block">
        {renderSidebar()}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex bg-black/60 lg:hidden" onClick={() => setMobileMenuOpen(false)}>
          <aside className="w-72 border-l-[3px] border-[#111111] bg-white" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-end p-3">
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="rh-btn-gold rounded-lg p-1.5">
                <X className="h-4 w-4 text-[#111111]" />
              </button>
            </div>
            {renderSidebar()}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1">
        <div className="rh-marquee-bar">
          <div className="rh-marquee-track">
            ★ 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹 ★ WHATSAPP BOT &amp; VIP ★ FAST OTP ★ 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹 ★ WHATSAPP BOT &amp; VIP ★
          </div>
        </div>

        <header className="sticky top-0 z-20 flex items-center justify-between border-b-[3px] border-[#111111] bg-white px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rh-btn-gold rounded-lg p-1.5 lg:hidden"
              aria-label="القائمة"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="text-sm font-black text-[#111111] sm:text-base">
              {[...clientNav, ...adminNav].find((n) => n.id === activeTab)?.label || 'لوحة التحكم'}
            </h1>
          </div>

          <div className="flex items-center gap-2.5 text-xs">
            {dashboard.telegram.username && (
              <a
                href={`https://t.me/${dashboard.telegram.username}`}
                target="_blank"
                rel="noreferrer"
                className="rh-status-pill flex items-center gap-1.5 px-2.5 py-1 text-xs"
              >
                <Bot className="h-3.5 w-3.5" />
                <span>@{dashboard.telegram.username}</span>
              </a>
            )}
            <span
              className={`rounded-full border-2 border-[#111111] px-2.5 py-0.5 font-black ${
                user.plan === 'vip' ? 'bg-[#ffd21f] text-[#111111]' : 'bg-[#f3f4f6] text-[#111111]'
              }`}
            >
              {user.plan === 'vip' ? '👑 VIP' : 'الباقة المجانية'}
            </span>
          </div>
        </header>

        <main className="mx-auto max-w-6xl p-4 sm:p-6">
          {activeTab.startsWith('admin_') && isAdmin ? (
            <AdminViews tab={activeTab as AdminTab} currentUser={user} />
          ) : (
            <ClientViews
              tab={(activeTab.startsWith('admin_') ? 'overview' : activeTab) as ClientTab}
              data={dashboard}
              initialSessionId={pendingQuickSessionId}
              onRefresh={refreshDashboard}
              onSelectTab={(t) => setActiveTab(t)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
