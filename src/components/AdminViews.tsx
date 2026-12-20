import { useEffect, useState, type FormEvent } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Ban,
  Bot,
  CheckCircle2,
  Eye,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api, formatCairoDate, sessionStatusMeta } from '../lib/api';
import type {
  AuthUser,
  CommandCatalogItem,
  PaymentRequest,
  PlatformSettings,
  TelegramStatus,
  WhatsappSession,
} from '../types';
import { ProofModal } from './ProofModal';
import { ApiSnippetsPanel } from './ApiSnippetsPanel';

export type AdminTab =
  | 'admin_overview'
  | 'admin_payments'
  | 'admin_users'
  | 'admin_sessions'
  | 'admin_settings'
  | 'admin_commands'
  | 'admin_developers'
  | 'admin_tickets'
  | 'admin_logs'
  | 'admin_api';

interface AdminViewsProps {
  tab: AdminTab;
  currentUser: AuthUser;
}

export function AdminViews({ tab, currentUser }: AdminViewsProps) {
  switch (tab) {
    case 'admin_overview':
      return <AdminOverviewPanel />;
    case 'admin_payments':
      return <AdminPaymentsPanel />;
    case 'admin_users':
      return <AdminUsersPanel />;
    case 'admin_sessions':
      return <AdminSessionsPanel />;
    case 'admin_settings':
      return <AdminSettingsPanel />;
    case 'admin_commands':
      return <AdminCommandsPanel />;
    case 'admin_developers':
      return <AdminDevelopersPanel currentUser={currentUser} />;
    case 'admin_tickets':
      return <AdminTicketsPanel />;
    case 'admin_logs':
      return <AdminLogsPanel />;
    case 'admin_api':
      return <ApiSnippetsPanel />;
  }
}

function AdminOverviewPanel() {
  const [data, setData] = useState<{
    totals: Record<string, number>;
    usageSeries: Array<{ date: string; commands: number; images: number; videos: number }>;
    telegram: TelegramStatus;
  } | null>(null);

  useEffect(() => {
    void api.getAdminOverview().then(setData);
  }, []);

  if (!data) {
    return <div className="rh-surface rounded-2xl p-8 text-center text-sm text-[#4b5563]">جارٍ تحميل إحصائيات الإدارة...</div>;
  }

  const t = data.totals;
  const tgReady = data.telegram.state === 'running_polling' || data.telegram.state === 'running_webhook';

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">إجمالي المستخدمين</div>
          <div className="num-tabular mt-1 text-2xl font-bold text-[#111111]">{t.totalUsers}</div>
          <div className="mt-1 text-xs text-[#111111]">VIP نشط: {t.vipUsers}</div>
        </div>
        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">طلبات VIP المعلقة</div>
          <div className="num-tabular mt-1 text-2xl font-bold text-[#b45309]">{t.pendingPayments}</div>
          <div className="mt-1 text-xs text-[#4b5563]">المعتمدة: {t.approvedPayments}</div>
        </div>
        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">إجمالي الإيرادات (VIP)</div>
          <div className="num-tabular mt-1 text-2xl font-bold text-[#15803d]">{t.totalRevenueEgp} ج.م</div>
          <div className="mt-1 text-xs text-[#4b5563]">تذاكر مفتوحة: {t.openTickets}</div>
        </div>
        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">الجلسات المتصلة / تيليجرام</div>
          <div className="num-tabular mt-1 text-2xl font-bold text-[#111111]">
            {t.connectedSessions} / {t.totalSessions}
          </div>
          <div className={`mt-1 text-xs ${tgReady ? 'text-[#15803d]' : 'text-[#b45309]'}`}>
            تيليجرام: {tgReady ? `@${data.telegram.username}` : 'بحاجة لتفعيل التوكن'}
          </div>
        </div>
      </div>

      <div className="rh-surface rounded-2xl p-5">
        <h3 className="mb-4 text-base font-bold text-[#111111]">نشاط الأوامر آخر 7 أيام (بتوقيت القاهرة)</h3>
        <div className="h-64 w-full" dir="ltr">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data.usageSeries}>
              <CartesianGrid stroke="#cbd5e1" strokeDasharray="3 3" />
              <XAxis dataKey="date" stroke="#111111" fontSize={12} />
              <YAxis stroke="#111111" fontSize={12} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#ffffff',
                  border: '2.5px solid #111111',
                  borderRadius: '8px',
                  color: '#111111',
                }}
              />
              <Area type="monotone" dataKey="commands" stroke="#111111" fill="#ffd21f" fillOpacity={0.2} name="الأوامر" />
              <Area type="monotone" dataKey="images" stroke="#2563eb" fill="#60a5fa" fillOpacity={0.25} name="الصور" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function AdminPaymentsPanel() {
  const [payments, setPayments] = useState<PaymentRequest[]>([]);
  const [filter, setFilter] = useState('');
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  async function load() {
    const res = await api.getAdminPayments(filter);
    setPayments(res.payments);
  }

  useEffect(() => {
    void load();
  }, [filter]);

  async function handleAction(id: string, kind: 'approve' | 'reject' | 'cancel') {
    setError('');
    setBusyId(id);
    try {
      if (kind === 'approve') {
        await api.approvePayment(id);
      } else if (kind === 'reject') {
        const reason = window.prompt('سبب الرفض (اختياري):') || '';
        await api.rejectPayment(id, reason);
      } else {
        const reason = window.prompt('سبب إلغاء الاشتراك/الطلب (اختياري):') || '';
        await api.cancelPayment(id, reason);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ القرار.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="rh-surface rounded-2xl p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-[#111111]">مراجعة مدفوعات فودافون كاش (تفعيل يدوي)</h2>
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-1.5 text-xs text-[#111111]"
        >
          <option value="">كل الطلبات</option>
          <option value="Pending">المعلقة (Pending)</option>
          <option value="Approved">المقبولة (Approved)</option>
          <option value="Rejected">المرفوضة (Rejected)</option>
          <option value="Cancelled">الملغاة (Cancelled)</option>
        </select>
      </div>

      {error && (
        <div className="mb-3 rounded-lg border border-[#111111] bg-[#fee2e2] p-3 text-xs text-[#991b1b]">
          {error}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="border-b border-[#111111] text-[#4b5563]">
            <tr>
              <th className="py-2.5">الطلب</th>
              <th className="py-2.5">العميل</th>
              <th className="py-2.5">المبلغ</th>
              <th className="py-2.5">الحالة</th>
              <th className="py-2.5">الإيصال</th>
              <th className="py-2.5">الإجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#111111]/15">
            {payments.map((p) => (
              <tr key={p.id}>
                <td className="py-3">
                  <div className="font-mono-code text-[#111111]">{p.order_code}</div>
                  <div className="text-[11px] text-[#4b5563]">{formatCairoDate(p.created_at)}</div>
                </td>
                <td className="py-3">
                  <div className="text-[#111111]">{p.display_name || p.user_id}</div>
                  <div className="font-mono-code text-[11px] text-[#4b5563]">{p.whatsapp_number || p.sender_phone || '—'}</div>
                </td>
                <td className="num-tabular py-3 font-bold text-[#111111]">{p.amount_egp} ج.م</td>
                <td className="py-3">
                  <div>{p.status}</div>
                  {p.reviewed_by && (
                    <div className="text-[11px] text-[#4b5563]">
                      بواسطة {p.reviewed_by} ({p.reviewed_via})
                    </div>
                  )}
                </td>
                <td className="py-3">
                  <button
                    type="button"
                    onClick={() => setProofUrl(`/api/payments/${p.id}/proof`)}
                    className="flex items-center gap-1 text-[#111111] hover:underline"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>معاينة</span>
                  </button>
                </td>
                <td className="py-3">
                  <div className="flex flex-wrap gap-1.5">
                    {p.status === 'Pending' && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => handleAction(p.id, 'approve')}
                          className="flex items-center gap-1 rounded border border-[#111111] bg-[#dcfce7] px-2.5 py-1 text-[11px] font-bold text-[#15803d]"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>قبول</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => handleAction(p.id, 'reject')}
                          className="flex items-center gap-1 rounded border border-[#111111] bg-[#fee2e2] px-2.5 py-1 text-[11px] font-bold text-[#991b1b]"
                        >
                          <XCircle className="h-3 w-3" />
                          <span>رفض</span>
                        </button>
                      </>
                    )}
                    {(p.status === 'Pending' || p.status === 'Approved') && (
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => handleAction(p.id, 'cancel')}
                        className="rounded border border-[#111111] bg-[#f3f4f6] px-2.5 py-1 text-[11px] text-[#b45309]"
                      >
                        إلغاء الاشتراك
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ProofModal proofUrl={proofUrl} onClose={() => setProofUrl(null)} />
    </div>
  );
}

function AdminUsersPanel() {
  const [users, setUsers] = useState<Awaited<ReturnType<typeof api.getAdminUsers>>['users']>([]);
  const [q, setQ] = useState('');

  async function load(query = q) {
    const res = await api.getAdminUsers(query);
    setUsers(res.users);
  }

  useEffect(() => {
    void load('');
  }, []);

  return (
    <div className="rh-surface rounded-2xl p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-[#111111]">إدارة المستخدمين والحصص</h2>
        <div className="flex gap-2">
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="بحث بالاسم أو البريد أو ID..."
            className="rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-1.5 text-xs text-[#111111]"
          />
          <button
            type="button"
            onClick={() => load(q)}
            className="rh-btn-crimson rounded-lg px-4 py-1.5 text-xs font-bold"
          >
            بحث
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="border-b border-[#111111] text-[#4b5563]">
            <tr>
              <th className="py-2">المستخدم</th>
              <th className="py-2">الباقة</th>
              <th className="py-2">استخدام اليوم</th>
              <th className="py-2">الجلسات</th>
              <th className="py-2">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#111111]/15">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="py-3">
                  <div className="font-bold text-[#111111]">{u.displayName}</div>
                  <div className="font-mono-code text-[11px] text-[#4b5563]">
                    @{u.username} • {u.email}
                  </div>
                </td>
                <td className="py-3">
                  <span className={u.plan === 'vip' ? 'font-bold text-[#111111]' : 'text-[#4b5563]'}>
                    {u.plan === 'vip' ? 'VIP' : 'مجانية'}
                  </span>
                  {u.isBanned && <div className="text-[11px] text-[#991b1b]">محظور</div>}
                </td>
                <td className="num-tabular py-3 text-[#111111]">
                  {u.commandsUsedToday} {u.commandsLimit ? `/ ${u.commandsLimit}` : '(غير محدود)'}
                </td>
                <td className="num-tabular py-3 text-[#111111]">
                  {u.sessionsTotal} / {u.maxSessions}
                </td>
                <td className="py-3">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        const val = window.prompt('أدخل حد الأوامر اليومي المخصص (أو اتركه فارغاً لإرجاعه للافتراضي):');
                        if (val === null) return;
                        const num = val.trim() ? Number.parseInt(val.trim(), 10) : null;
                        await api.updateUserQuota(u.id, { customCommandLimit: num });
                        await load();
                      }}
                      className="rounded border border-[#111111] px-2.5 py-1 text-[11px] text-[#111111]"
                    >
                      تعديل الحصة
                    </button>
                    {u.role !== 'owner' && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (u.isBanned) {
                            await api.unbanUser(u.id);
                          } else {
                            const reason = window.prompt('سبب الحظر:') || 'مخالفة الشروط';
                            await api.banUser(u.id, reason);
                          }
                          await load();
                        }}
                        className="flex items-center gap-1 rounded border border-[#111111] px-2.5 py-1 text-[11px] text-[#991b1b]"
                      >
                        <Ban className="h-3 w-3" />
                        <span>{u.isBanned ? 'فك الحظر' : 'حظر'}</span>
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AdminSessionsPanel() {
  const [sessions, setSessions] = useState<WhatsappSession[]>([]);

  async function load() {
    const res = await api.getAdminSessions();
    setSessions(res.sessions);
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="rh-surface rounded-2xl p-5">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-base font-bold text-[#111111]">مراقبة جميع جلسات واتساب المعزولة</h2>
        <button
          type="button"
          onClick={load}
          className="flex items-center gap-1.5 rounded-lg border border-[#111111] px-3 py-1.5 text-xs text-[#111111]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>تحديث</span>
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="border-b border-[#111111] text-[#4b5563]">
            <tr>
              <th className="py-2">الجلسة</th>
              <th className="py-2">العميل</th>
              <th className="py-2">طريقة الربط</th>
              <th className="py-2">الرقم المربوط</th>
              <th className="py-2">الحالة</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#111111]/15">
            {sessions.map((s) => (
              <tr key={s.id}>
                <td className="py-2.5 text-[#111111]">{s.label}</td>
                <td className="py-2.5 text-[#4b5563]">
                  {s.ownerName} (@{s.ownerUsername})
                </td>
                <td className="py-2.5 text-[#111111]">
                  {s.linkMethod === 'pairing' ? 'كود (Pairing)' : 'QR Code'}
                </td>
                <td className="font-mono-code py-2.5 text-[#111111]">{s.connectedPhoneDisplay}</td>
                <td className={`py-2.5 font-bold ${sessionStatusMeta(s.status).colorClass}`}>
                  {sessionStatusMeta(s.status).label}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AdminSettingsPanel() {
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [telegram, setTelegram] = useState<TelegramStatus | null>(null);
  const [botTokenInput, setBotTokenInput] = useState('');
  const [ownerIdInput, setOwnerIdInput] = useState('');
  const [tgBusy, setTgBusy] = useState(false);
  const [tgMsg, setTgMsg] = useState('');
  const [tgErr, setTgErr] = useState('');
  const [saveMsg, setSaveMsg] = useState('');

  useEffect(() => {
    void api.getAdminOverview().then((res) => {
      setSettings(res.settings);
      setTelegram(res.telegram);
      if (res.telegram.ownerId) setOwnerIdInput(res.telegram.ownerId);
    });
  }, []);

  async function saveTelegram(e: FormEvent) {
    e.preventDefault();
    setTgBusy(true);
    setTgMsg('');
    setTgErr('');
    try {
      const res = await api.updateAdminTelegram({
        botToken: botTokenInput.trim() || undefined,
        ownerId: ownerIdInput.trim() || undefined,
      });
      setTelegram(res.telegram);
      setBotTokenInput('');
      setTgMsg(
        res.telegram.state === 'running_polling' || res.telegram.state === 'running_webhook'
          ? `تم تشغيل بوت تيليجرام بنجاح (@${res.telegram.username || 'bot'}).`
          : res.telegram.lastError || 'تم حفظ الإعدادات.',
      );
    } catch (err) {
      setTgErr(err instanceof Error ? err.message : 'تعذر حفظ إعدادات تيليجرام.');
    } finally {
      setTgBusy(false);
    }
  }

  async function savePlatformSettings(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setSaveMsg('');
    const res = await api.updateSettings(settings);
    setSettings(res.settings);
    setSaveMsg('تم حفظ إعدادات الباقات والحصص بنجاح.');
  }

  if (!settings) {
    return <div className="rh-surface rounded-2xl p-8 text-center text-sm text-[#4b5563]">جارٍ تحميل الإعدادات...</div>;
  }

  return (
    <div className="space-y-6">
      {/* Telegram Bot Runtime Config */}
      <div className="rh-surface-elevated rounded-2xl p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[#111111]">
            <Bot className="h-5 w-5" />
            <h2 className="text-base font-bold">إعداد وتشغيل بوت تيليجرام</h2>
          </div>
          <div className="text-xs">
            الحالة الحالية:{' '}
            <span className="font-mono-code font-bold text-[#111111]">
              {telegram?.state === 'running_polling' || telegram?.state === 'running_webhook'
                ? `متصل (@${telegram.username})`
                : telegram?.state || 'غير مفعل'}
            </span>
          </div>
        </div>
        <p className="mb-4 text-xs text-[#4b5563]">
          يُخزّن توكن البوت مشفّراً بخوارزمية AES-256-GCM داخل قاعدة البيانات ولا يُعرض نصه مرة أخرى أبداً، كما يمكن ضبطه من متغيرات البيئة (Secrets) باسم <span className="font-mono-code text-[#111111]">TELEGRAM_BOT_TOKEN</span>. أونرز تيليجرام المعتمدون تلقائياً هم <span className="font-mono-code text-[#111111]">01019379024</span> (<span className="font-mono-code text-[#111111]">8966037990</span>) و <span className="font-mono-code text-[#111111]">01093685358</span> (<span className="font-mono-code text-[#111111]">8612248611</span>).
        </p>

        {tgMsg && (
          <div className="mb-3 rounded-lg border border-[#111111] bg-[#dcfce7] p-3 text-xs text-[#15803d]">
            {tgMsg}
          </div>
        )}
        {(tgErr || telegram?.lastError) && (
          <div className="mb-3 rounded-lg border border-[#111111] bg-[#fee2e2] p-3 text-xs text-[#991b1b]">
            {tgErr || telegram?.lastError}
          </div>
        )}

        <form onSubmit={saveTelegram} className="grid gap-3 sm:grid-cols-12">
          <div className="sm:col-span-5">
            <label className="mb-1 block text-xs text-[#4b5563]">
              توكن بوت تيليجرام ({telegram?.configured ? 'محفوظ — اكتب فقط للتحديث' : 'غير مضبوط بعد'})
            </label>
            <input
              type="password"
              value={botTokenInput}
              onChange={(e) => setBotTokenInput(e.target.value)}
              placeholder="1234567890:AAF..."
              dir="ltr"
              className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-xs text-[#111111]"
            />
          </div>
          <div className="sm:col-span-4">
            <label className="mb-1 block text-xs text-[#4b5563]">معرف المالك في تيليجرام (Owner ID)</label>
            <input
              type="text"
              value={ownerIdInput}
              onChange={(e) => setOwnerIdInput(e.target.value)}
              placeholder="مثال: 123456789 (استخدم /myid)"
              dir="ltr"
              className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-xs text-[#111111]"
            />
          </div>
          <div className="flex items-end sm:col-span-3">
            <button
              type="submit"
              disabled={tgBusy}
              className="rh-btn-gold w-full rounded-lg py-2.5 text-xs font-bold"
            >
              {tgBusy ? 'جارٍ التشغيل...' : 'حفظ وتشغيل البوت'}
            </button>
          </div>
        </form>
      </div>

      {/* Platform Quotas & VIP Pricing */}
      <form onSubmit={savePlatformSettings} className="rh-surface rounded-2xl p-5">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-bold text-[#111111]">إعدادات باقة VIP والحصص اليومية</h3>
          {saveMsg && <span className="text-xs text-[#15803d]">{saveMsg}</span>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">سعر VIP (جنيه مصري)</label>
            <input
              type="number"
              value={settings.vipPriceEgp}
              onChange={(e) => setSettings({ ...settings, vipPriceEgp: Number(e.target.value) })}
              className="num-tabular w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">مدة اشتراك VIP (بالأيام)</label>
            <input
              type="number"
              value={settings.vipDurationDays}
              onChange={(e) => setSettings({ ...settings, vipDurationDays: Number(e.target.value) })}
              className="num-tabular w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">أقصى أرقام واتساب في VIP</label>
            <input
              type="number"
              value={settings.vipMaxWhatsappSessions}
              onChange={(e) => setSettings({ ...settings, vipMaxWhatsappSessions: Number(e.target.value) })}
              className="num-tabular w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">حد أوامر الباقة المجانية يومياً</label>
            <input
              type="number"
              value={settings.freeDailyCommandLimit}
              onChange={(e) => setSettings({ ...settings, freeDailyCommandLimit: Number(e.target.value) })}
              className="num-tabular w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">رقم فودافون كاش وأونر تيليجرام الرئيسي</label>
            <input
              type="text"
              value={settings.vodafoneCashNumber}
              onChange={(e) => setSettings({ ...settings, vodafoneCashNumber: e.target.value })}
              dir="ltr"
              className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">أرقام أونر تيليجرام (للتفعيل عبر /claimowner)</label>
            <input
              type="text"
              value={(settings.telegramOwnerPhones ?? []).join(', ')}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  telegramOwnerPhones: e.target.value
                    .split(/[\s,;|]+/)
                    .map((v) => v.trim())
                    .filter(Boolean),
                })
              }
              dir="ltr"
              className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">آيديهات أونر تيليجرام (Telegram IDs)</label>
            <input
              type="text"
              value={(settings.telegramOwnerIds ?? []).join(', ')}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  telegramOwnerIds: e.target.value
                    .split(/[\s,;|]+/)
                    .map((v) => v.trim())
                    .filter(Boolean),
                })
              }
              dir="ltr"
              className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">أرقام أونر الواتساب (ملصق 50 ثانية)</label>
            <input
              type="text"
              value={(settings.whatsappOwnerPhones ?? []).join(', ')}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  whatsappOwnerPhones: e.target.value
                    .split(/[\s,;|]+/)
                    .map((v) => v.trim())
                    .filter(Boolean),
                })
              }
              dir="ltr"
              className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[#4b5563]">حماية الاستخدام العادل (VIP أمر/دقيقة)</label>
            <input
              type="number"
              value={settings.vipRateLimitPerMin}
              onChange={(e) => setSettings({ ...settings, vipRateLimitPerMin: Number(e.target.value) })}
              className="num-tabular w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
            />
          </div>
        </div>
        <button type="submit" className="rh-btn-crimson mt-5 rounded-lg px-6 py-2.5 text-sm font-bold">
          حفظ الإعدادات
        </button>
      </form>
    </div>
  );
}

function AdminCommandsPanel() {
  const [commands, setCommands] = useState<CommandCatalogItem[]>([]);

  async function load() {
    const res = await api.getCommands();
    setCommands(res.commands);
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="rh-surface rounded-2xl p-5">
      <h2 className="mb-4 text-base font-bold text-[#111111]">تشغيل وإيقاف الأوامر ({commands.length})</h2>
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {commands.map((c) => (
          <div key={c.name} className="flex items-center justify-between rounded-xl border border-[#111111] bg-[#f8fafc] p-3">
            <div>
              <div className="font-mono-code text-xs font-bold text-[#111111]">.{c.name}</div>
              <div className="text-[11px] text-[#4b5563]">{c.description}</div>
            </div>
            <button
              type="button"
              onClick={async () => {
                await api.toggleCommand(c.name, !c.isEnabled);
                await load();
              }}
              className={`rounded-md px-2.5 py-1 text-[11px] font-bold ${
                c.isEnabled ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#991b1b]'
              }`}
            >
              {c.isEnabled ? 'مفعل' : 'متوقف'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function AdminDevelopersPanel({ currentUser }: { currentUser: AuthUser }) {
  const [devs, setDevs] = useState<Awaited<ReturnType<typeof api.getDevelopers>>['developers']>([]);
  const [name, setName] = useState('');
  const [telegramId, setTelegramId] = useState('');

  async function load() {
    const res = await api.getDevelopers();
    setDevs(res.developers);
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    await api.addDeveloper({ name, telegramId: telegramId.trim() || undefined });
    setName('');
    setTelegramId('');
    await load();
  }

  return (
    <div className="space-y-5">
      <div className="rh-surface rounded-2xl p-5">
        <h2 className="mb-3 text-base font-bold text-[#111111]">إضافة مطور معتمد لصلاحيات تيليجرام ({currentUser.displayName})</h2>
        <form onSubmit={handleAdd} className="grid gap-3 sm:grid-cols-3">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="اسم المطور"
            className="rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-xs text-[#111111]"
          />
          <input
            type="text"
            value={telegramId}
            onChange={(e) => setTelegramId(e.target.value)}
            placeholder="Telegram ID (أرقام)"
            dir="ltr"
            className="font-mono-code rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-xs text-[#111111]"
          />
          <button type="submit" className="rh-btn-crimson flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold">
            <Plus className="h-3.5 w-3.5" />
            <span>إضافة مطور</span>
          </button>
        </form>
      </div>

      <div className="rh-surface rounded-2xl p-5">
        <div className="space-y-2.5">
          {devs.map((d) => (
            <div key={d.id} className="flex items-center justify-between rounded-xl border border-[#111111] bg-[#f8fafc] p-3.5">
              <div>
                <div className="text-sm font-bold text-[#111111]">{d.name}</div>
                <div className="font-mono-code text-xs text-[#4b5563]">
                  {d.role_label} • TG: {d.telegram_id || 'غير محدد'}
                </div>
              </div>
              {d.id !== 'dev_yousef' && d.id !== 'dev_motaz' && (
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteDeveloper(d.id);
                    await load();
                  }}
                  className="text-[#991b1b] hover:text-[#dc2626]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function AdminTicketsPanel() {
  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [title, setTitle] = useState('إشعار من الإدارة');
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcastOk, setBroadcastOk] = useState('');

  async function load() {
    const res = await api.getAdminTickets();
    setTickets(res.tickets);
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-6">
      <div className="rh-surface rounded-2xl p-5">
        <h3 className="mb-3 text-base font-bold text-[#111111]">إرسال إشعار عام لجميع المستخدمين</h3>
        {broadcastOk && <div className="mb-2 text-xs text-[#15803d]">{broadcastOk}</div>}
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-xs text-[#111111] sm:w-56"
          />
          <input
            type="text"
            value={broadcastText}
            onChange={(e) => setBroadcastText(e.target.value)}
            placeholder="اكتب نص الإشعار..."
            className="flex-1 rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-xs text-[#111111]"
          />
          <button
            type="button"
            onClick={async () => {
              const res = await api.broadcast(title, broadcastText);
              setBroadcastText('');
              setBroadcastOk(`تم إرسال الإشعار إلى ${res.count} حساب.`);
            }}
            className="rh-btn-crimson flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold"
          >
            <Send className="h-3.5 w-3.5" />
            <span>إرسال</span>
          </button>
        </div>
      </div>

      <div className="rh-surface rounded-2xl p-5">
        <h3 className="mb-3 text-base font-bold text-[#111111]">تذاكر الدعم الفني (أولوية VIP أولاً)</h3>
        <div className="space-y-3">
          {tickets.map((t) => (
            <div key={String(t.id)} className="rounded-xl border border-[#111111] bg-[#f8fafc] p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-[#111111]">
                  {String(t.subject)} — {String(t.display_name || '')}
                </span>
                <span className={t.priority === 'vip' ? 'font-bold text-[#111111]' : 'text-[#4b5563]'}>
                  {t.priority === 'vip' ? 'أولوية VIP' : 'عادي'} • {String(t.status)}
                </span>
              </div>
              <p className="mt-1 text-xs text-[#4b5563]">{String(t.message)}</p>
              <button
                type="button"
                onClick={async () => {
                  const reply = window.prompt('اكتب الرد على التذكرة:');
                  if (!reply) return;
                  await api.replyTicket(String(t.id), reply);
                  await load();
                }}
                className="mt-2 rounded border border-[#111111] px-3 py-1 text-[11px] text-[#111111]"
              >
                رد على التذكرة
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function AdminLogsPanel() {
  const [logs, setLogs] = useState<{
    auditLogs: Array<Record<string, unknown>>;
    systemLogs: Array<Record<string, unknown>>;
    rateLimitEvents: Array<Record<string, unknown>>;
  } | null>(null);

  useEffect(() => {
    void api.getAdminLogs().then(setLogs);
  }, []);

  if (!logs) {
    return <div className="rh-surface rounded-2xl p-8 text-center text-sm text-[#4b5563]">جارٍ تحميل السجلات...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="rh-surface rounded-2xl p-5">
        <div className="mb-3 flex items-center gap-2 text-[#111111]">
          <ShieldAlert className="h-4 w-4" />
          <h3 className="text-base font-bold">سجل التدقيق والقرارات ({logs.auditLogs.length})</h3>
        </div>
        <div className="max-h-72 space-y-2 overflow-y-auto text-xs">
          {logs.auditLogs.map((a) => (
            <div key={String(a.id)} className="flex items-center justify-between rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2">
              <div>
                <span className="font-mono-code text-[#111111]">{String(a.action)}</span>{' '}
                <span className="text-[#111111]">• {String(a.actor_label)}</span>
              </div>
              <span className="text-[11px] text-[#4b5563]">{formatCairoDate(Number(a.created_at))}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="rh-surface rounded-2xl p-5">
        <h3 className="mb-3 text-base font-bold text-[#111111]">أحداث الحماية ومراقبة النظام</h3>
        <div className="max-h-64 space-y-2 overflow-y-auto text-xs">
          {logs.rateLimitEvents.map((r) => (
            <div key={String(r.id)} className="rounded-lg border border-[#111111] bg-[#fee2e2] px-3 py-2 text-[#991b1b]">
              {String(r.detail)} — {formatCairoDate(Number(r.created_at))}
            </div>
          ))}
          {logs.systemLogs.map((s) => (
            <div key={String(s.id)} className="rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-[#4b5563]">
              [{String(s.level)}] {String(s.source)}: {String(s.message)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
