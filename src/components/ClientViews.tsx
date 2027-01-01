import { useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  Bot,
  Check,
  Copy,
  Crown,
  Headphones,
  KeyRound,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Smartphone,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, ASSET_VIP_BANNER_URL, formatCairoDate, sessionStatusMeta } from '../lib/api';
import type {
  ClientDashboardData,
  CommandCatalogItem,
  LinkMethod,
  SessionLinkPayload,
} from '../types';
import { ProofModal } from './ProofModal';

export type ClientTab = 'overview' | 'sessions' | 'vip' | 'commands' | 'notifications' | 'support';

interface ClientViewsProps {
  tab: ClientTab;
  data: ClientDashboardData;
  initialSessionId?: string | null;
  onRefresh: () => Promise<void>;
  onSelectTab: (tab: ClientTab) => void;
}

export function ClientViews({ tab, data, initialSessionId, onRefresh, onSelectTab }: ClientViewsProps) {
  switch (tab) {
    case 'overview':
      return <ClientOverviewView data={data} onSelectTab={onSelectTab} />;
    case 'sessions':
      return <ClientSessionsView data={data} initialSessionId={initialSessionId} onRefresh={onRefresh} />;
    case 'vip':
      return <ClientVipView data={data} onRefresh={onRefresh} />;
    case 'commands':
      return <ClientCommandsView data={data} onRefresh={onRefresh} />;
    case 'notifications':
      return <ClientNotificationsView data={data} onRefresh={onRefresh} />;
    case 'support':
      return <ClientSupportView data={data} onRefresh={onRefresh} />;
  }
}

function ClientOverviewView({
  data,
  onSelectTab,
}: {
  data: ClientDashboardData;
  onSelectTab: (t: ClientTab) => void;
}) {
  const { quota, sessions, vipOffer } = data;
  const isVip = quota.plan === 'vip';

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">الباقة الحالية</div>
          <div className="mt-1 flex items-center gap-2 text-xl font-bold text-[#111111]">
            {isVip ? <Crown className="h-5 w-5" /> : <Smartphone className="h-5 w-5" />}
            <span>{isVip ? 'باقة VIP' : 'الباقة المجانية'}</span>
          </div>
          <div className="mt-1 text-xs text-[#4b5563]">
            {isVip ? `ينتهي ${formatCairoDate(quota.vipExpiresAt)}` : 'تجديد يومي بتوقيت القاهرة'}
          </div>
        </div>

        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">أوامر اليوم ({quota.quotaDateCairo})</div>
          <div className="num-tabular mt-1 text-2xl font-bold text-[#111111]">
            {quota.commandsUsed}{' '}
            <span className="text-sm font-normal text-[#4b5563]">
              {quota.commandsLimit === null ? '/ غير محدود' : `/ ${quota.commandsLimit}`}
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#e5e7eb]">
            <div
              className="h-full bg-[#ffd21f]"
              style={{ width: `${quota.commandsLimit === null ? 100 : Math.min(100, quota.commandsPercent)}%` }}
            />
          </div>
        </div>

        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">حصص الصور والفيديو اليوم</div>
          <div className="num-tabular mt-1 text-lg font-bold text-[#111111]">
            صور: {quota.imagesUsed}
            {quota.imagesLimit === null ? ' (حماية ساعية)' : `/${quota.imagesLimit}`}
          </div>
          <div className="num-tabular mt-0.5 text-sm text-[#4b5563]">
            فيديو: {quota.videosUsed}
            {quota.videosLimit === null ? ' (حماية ساعية)' : `/${quota.videosLimit}`}
          </div>
        </div>

        <div className="rh-surface rounded-xl p-4">
          <div className="text-xs text-[#4b5563]">جلسات واتساب المربوطة</div>
          <div className="num-tabular mt-1 text-2xl font-bold text-[#111111]">
            {quota.sessionsTotal} <span className="text-sm font-normal text-[#4b5563]">/ {quota.maxSessions}</span>
          </div>
          <div className="mt-1 text-xs text-[#15803d]">{quota.sessionsConnected} متصل الآن</div>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="rh-surface rounded-2xl p-5 lg:col-span-7">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-bold text-[#111111]">معاينة رد الأمر .حصتي</h2>
            <button
              type="button"
              onClick={() => onSelectTab('sessions')}
              className="text-xs font-semibold text-[#111111] hover:underline"
            >
              إدارة جلسات واتساب ←
            </button>
          </div>
          <pre className="whitespace-pre-wrap rounded-xl border border-[#111111] bg-[#fffbeb] p-4 text-xs leading-relaxed text-[#111111]">
            {quota.formattedMessage}
          </pre>
        </div>

        <div className="rh-surface-elevated flex flex-col justify-between rounded-2xl p-5 lg:col-span-5">
          <div>
            <h2 className="text-base font-bold text-[#111111]">حالة الربط وبوت تيليجرام</h2>
            <p className="mt-1 text-xs text-[#4b5563]">
              يمكنك ربط واتساب بالكود (Pairing Code) أو بـ QR Code من صفحة الجلسات أو من بوت تيليجرام مباشرة.
            </p>
            <div className="mt-4 space-y-2 rounded-xl border border-[#111111] bg-[#f8fafc] p-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#4b5563]">حالة بوت تيليجرام:</span>
                <span className="font-mono-code text-[#111111]">
                  {data.telegram.state === 'running_polling' || data.telegram.state === 'running_webhook'
                    ? `نشط (@${data.telegram.username || 'bot'})`
                    : 'غير مفعل بعد'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#4b5563]">فودافون كاش الرسمي:</span>
                <span className="font-mono-code text-[#111111]">{vipOffer.vodafoneCashNumber}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#4b5563]">إجمالي الجلسات المسجلة:</span>
                <span className="num-tabular text-[#111111]">{sessions.length}</span>
              </div>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => onSelectTab('sessions')}
              className="rh-btn-crimson rounded-lg py-2.5 text-xs font-bold transition"
            >
              ربط رقم (كود / QR)
            </button>
            <button
              type="button"
              onClick={() => onSelectTab('vip')}
              className="rounded-lg border border-[#111111] bg-[#f3f4f6] py-2.5 text-xs font-bold text-[#111111] transition hover:border-[#111111]"
            >
              الترقية إلى VIP
            </button>
          </div>
          {data.telegram.username && (
            <a
              href={`https://t.me/${data.telegram.username}`}
              target="_blank"
              rel="noreferrer"
              className="mt-2.5 flex items-center justify-center gap-2 rounded-lg border border-[#111111] bg-[#f8fafc] py-2 text-xs font-semibold text-[#111111] transition hover:border-[#111111]"
            >
              <Bot className="h-3.5 w-3.5" />
              <span>فتح بوت التنصيب في تيليجرام (@{data.telegram.username})</span>
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

function ClientSessionsView({
  data,
  initialSessionId,
  onRefresh,
}: {
  data: ClientDashboardData;
  initialSessionId?: string | null;
  onRefresh: () => Promise<void>;
}) {
  const [label, setLabel] = useState('');
  const [linkMethod, setLinkMethod] = useState<LinkMethod>('pairing');
  const [pairingPhone, setPairingPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [activeSessionId, setActiveSessionId] = useState<string | null>(initialSessionId ?? null);
  const [linkState, setLinkState] = useState<SessionLinkPayload | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const [switchPhoneTarget, setSwitchPhoneTarget] = useState<string | null>(null);
  const [switchPhoneValue, setSwitchPhoneValue] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (initialSessionId) setActiveSessionId(initialSessionId);
  }, [initialSessionId]);

  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await api.getSessionLinkState(activeSessionId);
        if (!cancelled) {
          setLinkState(res);
          if (res.status === 'connected') {
            await onRefresh();
          }
        }
      } catch {
        // ignore poll glitch
      }
    };
    void poll();
    const id = setInterval(poll, 2200);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [activeSessionId, onRefresh]);

  async function handleCreateSession(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api.createSession({
        label: label.trim() || undefined,
        linkMethod,
        pairingPhone: linkMethod === 'pairing' ? pairingPhone.trim() : undefined,
      });
      setLabel('');
      setPairingPhone('');
      await onRefresh();
      setActiveSessionId(res.session.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الجلسة.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReconnect(sessionId: string, method: LinkMethod, phone?: string) {
    setError('');
    try {
      await api.reconnectSession(sessionId, {
        linkMethod: method,
        pairingPhone: phone,
      });
      setSwitchPhoneTarget(null);
      setSwitchPhoneValue('');
      await onRefresh();
      setActiveSessionId(sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعادة الاتصال.');
    }
  }

  async function handleDeleteSession(sessionId: string) {
    if (deletingId) return;
    setError('');
    setDeletingId(sessionId);
    try {
      await api.deleteSession(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setLinkState(null);
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الجلسة.');
      await onRefresh().catch(() => undefined);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleCopyPairingCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-6">
      <AccountActivationCard data={data} onRefresh={onRefresh} />

      {/* Live QR / Pairing Code Panel (Shown right at the top when active) */}
      {activeSessionId && linkState && (
        <div className="rh-surface-elevated rounded-2xl p-5">
          <div className="mb-3 flex items-center justify-between border-b border-[#111111] pb-3">
            <div>
              <h3 className="text-base font-bold text-[#111111]">
                {linkState.linkMethod === 'pairing' ? 'ربط واتساب بالكود المباشر' : 'ربط واتساب عبر QR Code'}
              </h3>
              <p className="text-xs text-[#4b5563]">{sessionStatusMeta(linkState.status).label}</p>
            </div>
            <button
              type="button"
              onClick={() => setActiveSessionId(null)}
              className="rounded-lg border border-[#111111] px-3 py-1 text-xs text-[#4b5563] hover:text-[#111111]"
            >
              إغلاق
            </button>
          </div>

          {linkState.status === 'connected' ? (
            <div className="rounded-xl border border-[#111111] bg-[#dcfce7] p-4 text-center text-sm text-[#15803d]">
              ✅ تم ربط الرقم <span className="font-mono-code font-bold">{linkState.connectedPhone}</span> بنجاح وإرسال رسالة الترحيب الرسمية!
            </div>
          ) : linkState.linkMethod === 'pairing' ? (
            <div className="flex flex-col items-center gap-4 py-4 text-center">
              {linkState.pairingCode ? (
                <>
                  <div className="text-xs text-[#4b5563]">
                    الكود المخصص للرقم <span className="font-mono-code text-[#111111]">+{linkState.pairingPhone}</span>
                  </div>
                  <div className="flex items-center gap-3 rounded-xl border border-[#111111] bg-[#fffbeb] px-6 py-4">
                    <span className="font-mono-code text-3xl font-bold tracking-[0.22em] text-[#111111]" dir="ltr">
                      {linkState.pairingCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyPairingCode(linkState.pairingCode!)}
                      className="rounded-lg border border-[#111111] bg-white p-2 text-[#111111] hover:border-[#111111]"
                      title="نسخ الكود"
                    >
                      {copiedCode ? <Check className="h-4 w-4 text-[#15803d]" /> : <Copy className="h-4 w-4" />}
                    </button>
                  </div>
                  <p className="max-w-md text-xs leading-relaxed text-[#4b5563]">
                    افتح واتساب على هاتفك ← القائمة ← الأجهزة المرتبطة ← ربط جهاز ← اختر «الربط برقم الهاتف بدلاً من ذلك» ← أدخل الكود أعلاه.
                  </p>
                </>
              ) : (
                <div className="py-6 text-sm text-[#4b5563]">
                  {linkState.lastError ? `⚠️ ${linkState.lastError}` : '⏳ جارٍ الاتصال بخادم واتساب لاستخراج كود الربط...'}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 py-4 text-center">
              {linkState.qrDataUrl ? (
                <>
                  <img
                    src={linkState.qrDataUrl}
                    alt="WhatsApp QR Code"
                    className="h-60 w-60 rounded-xl border-4 border-white bg-white p-1"
                  />
                  <p className="text-xs text-[#4b5563]">
                    افتح واتساب ← الأجهزة المرتبطة ← ربط جهاز ← امسح الرمز الظاهر.
                  </p>
                </>
              ) : (
                <div className="py-6 text-sm text-[#4b5563]">
                  {linkState.lastError ? `⚠️ ${linkState.lastError}` : '⏳ جارٍ توليد رمز QR...'}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="rh-surface-elevated rounded-2xl p-5">
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-bold text-[#111111]">إنشاء جلسة واتساب جديدة مستقلة</h2>
            <p className="text-xs text-[#4b5563]">
              المتاح لحسابك: <span className="num-tabular text-[#111111]">{data.quota.sessionsTotal} / {data.quota.maxSessions}</span> جلسة معزولة
            </p>
          </div>
          <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-[#111111] bg-[#f8fafc] p-1">
            <button
              type="button"
              onClick={() => setLinkMethod('pairing')}
              className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${
                linkMethod === 'pairing' ? 'bg-[#ffd21f] text-[#111111]' : 'text-[#4b5563] hover:text-[#111111]'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>ربط بالكود (Pairing)</span>
            </button>
            <button
              type="button"
              onClick={() => setLinkMethod('qr')}
              className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${
                linkMethod === 'qr' ? 'bg-[#ffd21f] text-[#111111]' : 'text-[#4b5563] hover:text-[#111111]'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" />
              <span>ربط بـ QR Code</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-3 rounded-lg border border-[#111111] bg-[#fee2e2] px-3 py-2 text-xs text-[#991b1b]">
            {error}
          </div>
        )}

        <form onSubmit={handleCreateSession} className="grid gap-3 sm:grid-cols-12">
          <div className={linkMethod === 'pairing' ? 'sm:col-span-4' : 'sm:col-span-8'}>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="اسم الجلسة (مثال: بوت المتجر)"
              className="w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:outline-none"
            />
          </div>
          {linkMethod === 'pairing' && (
            <div className="sm:col-span-4">
              <input
                type="text"
                required
                value={pairingPhone}
                onChange={(e) => setPairingPhone(e.target.value)}
                placeholder="رقم الواتساب بكود الدولة (مثال: 01012345678)"
                dir="ltr"
                className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3.5 py-2.5 text-sm text-[#111111] focus:border-[#111111] focus:outline-none"
              />
            </div>
          )}
          <div className="sm:col-span-4">
            <button
              type="submit"
              disabled={busy}
              className="rh-btn-crimson flex w-full items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-bold transition disabled:opacity-60"
            >
              <Plus className="h-4 w-4" />
              <span>
                {busy
                  ? 'جارٍ التجهيز...'
                  : linkMethod === 'pairing'
                    ? 'استخراج كود الربط'
                    : 'إنشاء وتوليد QR'}
              </span>
            </button>
          </div>
        </form>
      </div>

      {/* Sessions List */}
      <div className="grid gap-4 md:grid-cols-2">
        {data.sessions.length === 0 ? (
          <div className="rh-surface col-span-2 rounded-2xl p-8 text-center text-sm text-[#4b5563]">
            لا توجد جلسات مسجلة بعد. أنشئ أول جلسة لك بالكود أو بـ QR Code من الأعلى.
          </div>
        ) : (
          data.sessions.map((s) => {
            const meta = sessionStatusMeta(s.status);
            return (
              <div key={s.id} className="rh-surface flex flex-col justify-between rounded-xl p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-[#111111]">{s.label}</h3>
                    <span className={`text-xs font-bold ${meta.colorClass}`}>{meta.label}</span>
                  </div>
                  <div className="mt-2 space-y-1 text-xs text-[#4b5563]">
                    <div>
                      طريقة الربط: <span className="text-[#111111]">{s.linkMethod === 'pairing' ? 'كود (Pairing Code)' : 'QR Code'}</span>
                    </div>
                    <div>
                      الرقم المربوط:{' '}
                      <span className="font-mono-code text-[#111111]">
                        {s.connectedPhone ? s.connectedPhoneDisplay : s.pairingPhone ? `+${s.pairingPhone} (قيد الربط)` : 'غير مربوط بعد'}
                      </span>
                    </div>
                    {s.pairingCode && s.status === 'pairing_ready' && (
                      <div>
                        الكود الحالي: <span className="font-mono-code font-bold text-[#111111]">{s.pairingCode}</span>
                      </div>
                    )}
                    {s.lastError && <div className="text-[#991b1b]">ملاحظة: {s.lastError}</div>}
                  </div>
                </div>

                <SessionSettingsPanel sessionId={s.id} onRefresh={onRefresh} />

                {switchPhoneTarget === s.id && (
                  <div className="mt-3 flex gap-2">
                    <input
                      type="text"
                      value={switchPhoneValue}
                      onChange={(e) => setSwitchPhoneValue(e.target.value)}
                      placeholder="رقم الواتساب بكود الدولة"
                      dir="ltr"
                      className="font-mono-code flex-1 rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-1.5 text-xs text-[#111111]"
                    />
                    <button
                      type="button"
                      onClick={() => handleReconnect(s.id, 'pairing', switchPhoneValue)}
                      className="rh-btn-crimson rounded-lg px-3 py-1.5 text-xs font-bold"
                    >
                      توليد الكود
                    </button>
                  </div>
                )}

                <div className="mt-4 flex flex-wrap gap-2 border-t border-[#111111] pt-3">
                  <button
                    type="button"
                    onClick={() => setActiveSessionId(s.id)}
                    className="rounded-lg border border-[#111111] bg-[#f3f4f6] px-3 py-1.5 text-xs font-semibold text-[#111111] hover:border-[#111111]"
                  >
                    {s.linkMethod === 'pairing' ? 'عرض الكود' : 'عرض QR'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (s.pairingPhone) {
                        void handleReconnect(s.id, 'pairing', s.pairingPhone);
                      } else {
                        setSwitchPhoneTarget(switchPhoneTarget === s.id ? null : s.id);
                      }
                    }}
                    className="flex items-center gap-1 rounded-lg border border-[#111111] bg-white px-3 py-1.5 text-xs text-[#111111] hover:border-[#111111]"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>ربط بكود</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleReconnect(s.id, 'qr')}
                    className="flex items-center gap-1 rounded-lg border border-[#111111] bg-white px-3 py-1.5 text-xs text-[#111111] hover:border-[#111111]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>ربط بـ QR</span>
                  </button>
                  <button
                    type="button"
                    disabled={deletingId === s.id}
                    onClick={() => void handleDeleteSession(s.id)}
                    className="flex items-center gap-1 rounded-lg border border-[#111111] px-3 py-1.5 text-xs text-[#991b1b] hover:bg-[#fee2e2] disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{deletingId === s.id ? 'جارٍ الحذف...' : 'حذف'}</span>
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function AccountActivationCard({ data, onRefresh }: { data: ClientDashboardData; onRefresh: () => Promise<void> }) {
  const provisional = data.user.email.endsWith('@web.local');
  const userPhoneDigits = data.user.phone?.replace(/\D/g, '') || '';
  const connectedSession = data.sessions.find((session) =>
    session.status === 'connected' &&
    (!userPhoneDigits || session.connectedPhone?.replace(/\D/g, '') === userPhoneDigits),
  );
  const linkedPhone = connectedSession?.connectedPhone || data.user.phone || '';
  const [phone, setPhone] = useState(linkedPhone);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    setPhone(linkedPhone);
  }, [linkedPhone]);

  if (!provisional) return null;

  async function handleSendCode() {
    setBusy(true);
    setMessage('');
    try {
      const result = await api.sendRegisterOtp(phone.trim());
      setSent(true);
      setMessage(result.message);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'تعذر إرسال كود التحقق.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      await api.verifyRegisterOtp({
        phone: phone.trim(),
        code: code.trim(),
        password,
        displayName: data.user.displayName,
      });
      setMessage('تم تأكيد الحساب بنجاح.');
      await onRefresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'تعذر تأكيد الحساب.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rh-surface-elevated rounded-2xl border-2 border-[#111111] p-5">
      <h2 className="text-base font-black text-[#111111]">الخطوة الثانية: تأكيد حسابك</h2>
      <p className="mt-1 text-xs leading-relaxed text-[#4b5563]">
        تم إنشاء جلسة التنصيب. بعد اتصال واتساب، اطلب كود التحقق على نفس الرقم، ثم اختر كلمة مرور لحسابك.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-bold">
        <span className={connectedSession ? 'text-[#15803d]' : 'text-[#b45309]'}>
          {connectedSession ? '● واتساب متصل' : '● في انتظار اكتمال ربط واتساب'}
        </span>
        {linkedPhone && <span className="font-mono-code text-[#111111]" dir="ltr">{linkedPhone}</span>}
      </div>
      {message && <p className="mt-3 rounded-lg border border-[#111111] bg-[#f8fafc] p-2 text-xs font-bold">{message}</p>}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <input
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="رقم واتساب المرتبط"
          dir="ltr"
          className="rh-input h-11 w-full px-3 text-sm"
        />
        <button
          type="button"
          disabled={busy || !connectedSession || !phone.trim()}
          onClick={() => void handleSendCode()}
          className="rh-btn-crimson rounded-lg px-4 py-2.5 text-sm font-black disabled:opacity-50"
        >
          {busy ? 'جارٍ الإرسال...' : sent ? 'إعادة إرسال كود التحقق' : 'إرسال كود التحقق'}
        </button>
      </div>
      <form onSubmit={handleVerify} className="mt-3 grid gap-3 sm:grid-cols-3">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="كود التحقق"
            inputMode="numeric"
            maxLength={6}
            required
            className="rh-input h-11 px-3 text-center font-mono-code tracking-widest"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="كلمة مرور (6 أحرف على الأقل)"
            minLength={6}
            required
            className="rh-input h-11 px-3 text-sm"
          />
          <button
            type="submit"
            disabled={busy || code.length !== 6 || password.length < 6}
            className="rh-btn-gold rounded-lg px-4 py-2.5 text-sm font-black disabled:opacity-50"
          >
            تأكيد الحساب
          </button>
      </form>
    </section>
  );
}

function SessionSettingsPanel({ sessionId, onRefresh }: { sessionId: string; onRefresh: () => Promise<void> }) {
  const [zarfGroupName, setZarfGroupName] = useState('');
  const [zarfGroupDescription, setZarfGroupDescription] = useState('');
  const [insultReplies, setInsultReplies] = useState(false);
  const [loading, setLoading] = useState(true);
  const [canEditSettings, setCanEditSettings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.getSessionSettings(sessionId)
      .then((settings) => {
        if (cancelled) return;
        setZarfGroupName(settings.zarfGroupName);
        setZarfGroupDescription(settings.zarfGroupDescription);
        setInsultReplies(settings.insultReplies);
        setCanEditSettings(true);
      })
      .catch((err) => {
        if (!cancelled) setMessage(err instanceof Error ? err.message : 'تعذر تحميل إعدادات الجلسة.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  if (!loading && !canEditSettings) return null;

  async function handleInsultVote(enabled: boolean) {
    setSaving(true);
    setMessage('');
    try {
      const saved = await api.updateSessionSettings(sessionId, { insultReplies: enabled });
      setInsultReplies(saved.insultReplies);
      setMessage(enabled ? '✅ تم تفعيل ردود الشتائم لهذه الجلسة.' : 'تم إيقاف ردود الشتائم لهذه الجلسة.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'تعذر حفظ اختيار شخصية البوت.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage('');
    try {
      const saved = await api.updateSessionSettings(sessionId, {
        zarfGroupName: zarfGroupName.trim(),
        zarfGroupDescription: zarfGroupDescription.trim(),
        insultReplies,
      });
      setZarfGroupName(saved.zarfGroupName);
      setZarfGroupDescription(saved.zarfGroupDescription);
      setInsultReplies(saved.insultReplies);
      setMessage('✅ تم حفظ إعدادات الجلسة فقط.');
      await onRefresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'تعذر حفظ إعدادات الجلسة.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="mt-3 rounded-xl border border-[#111111] bg-[#f8fafc] p-3">
      <summary className="cursor-pointer text-sm font-black text-[#111111]">⚙️ إعدادات البوت لهذه الجلسة</summary>
      {loading ? (
        <p className="mt-3 text-xs text-[#4b5563]">جارٍ تحميل الإعدادات...</p>
      ) : (
        <form onSubmit={handleSave} className="mt-3 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-black text-[#111111]">اسم المجموعة عند تنفيذ .زرف</label>
            <input
              value={zarfGroupName}
              onChange={(e) => setZarfGroupName(e.target.value)}
              maxLength={25}
              placeholder="اتركه فارغاً لاستخدام الاسم الافتراضي"
              className="rh-input h-10 w-full px-3 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-black text-[#111111]">وصف المجموعة عند تنفيذ .زرف</label>
            <textarea
              value={zarfGroupDescription}
              onChange={(e) => setZarfGroupDescription(e.target.value)}
              maxLength={512}
              rows={4}
              placeholder="اتركه فارغاً لاستخدام الوصف الافتراضي"
              className="rh-input w-full resize-y px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-2 block text-xs font-black text-[#111111]">شخصية البوت — الرد على الشتائم</label>
            <p className="mb-2 text-[11px] text-[#4b5563]">اختار هل البوت يرد على الكلمات المسيئة بالعربي والإنجليزي.</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleInsultVote(true)}
                disabled={saving}
                className={`rounded-lg border-2 px-3 py-2.5 text-xs font-black ${insultReplies ? 'border-[#111111] bg-[#ffd21f] text-[#111111]' : 'border-[#9ca3af] bg-white text-[#4b5563]'}`}
              >
                أيوه، يرد
              </button>
              <button
                type="button"
                onClick={() => void handleInsultVote(false)}
                disabled={saving}
                className={`rounded-lg border-2 px-3 py-2.5 text-xs font-black ${!insultReplies ? 'border-[#111111] bg-[#ffd21f] text-[#111111]' : 'border-[#9ca3af] bg-white text-[#4b5563]'}`}
              >
                لا، يتجاهل
              </button>
            </div>
          </div>
          <p className="text-[11px] leading-relaxed text-[#4b5563]">
            التعديلات دي بتتطبق على جلسة واتساب المرتبطة بالرقم ده فقط، ومش بتأثر على أي جلسة تانية في حسابك.
          </p>
          {message && <p className="text-xs font-bold text-[#15803d]">{message}</p>}
          <button
            type="submit"
            disabled={saving}
            className="rh-btn-crimson rounded-lg px-4 py-2 text-xs font-black disabled:opacity-50"
          >
            {saving ? 'جارٍ الحفظ...' : 'حفظ إعدادات الجلسة'}
          </button>
        </form>
      )}
    </details>
  );
}

function ClientVipView({ data, onRefresh }: { data: ClientDashboardData; onRefresh: () => Promise<void> }) {
  const [senderPhone, setSenderPhone] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState(data.user.phone || '');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file) {
      setErr('يرجى اختيار صورة إثبات التحويل أولاً.');
      return;
    }
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const fd = new FormData();
      fd.append('proof', file);
      if (senderPhone.trim()) fd.append('senderPhone', senderPhone.trim());
      if (whatsappNumber.trim()) fd.append('whatsappNumber', whatsappNumber.trim());
      const res = await api.submitVipProof(fd);
      setMsg(`تم استلام طلبك (${res.payment.order_code}) بحالة Pending. سيتم التفعيل فور موافقة المطور.`);
      setFile(null);
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'تعذر رفع الإثبات.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rh-surface-elevated overflow-hidden rounded-2xl lg:col-span-5">
          <img src={ASSET_VIP_BANNER_URL} alt="VIP" className="h-40 w-full object-cover" />
          <div className="space-y-3 p-5">
            <h2 className="text-lg font-bold text-[#111111]">تفاصيل باقة VIP</h2>
            <div className="num-tabular text-2xl font-bold text-[#111111]">
              {data.vipOffer.priceEgp} ج.م <span className="text-xs text-[#4b5563]">/ {data.vipOffer.durationDays} يوماً</span>
            </div>
            <ul className="space-y-2 text-xs text-[#4b5563]">
              <li>• أوامر غير محدودة يومياً (مع حماية من السبام)</li>
              <li>• ربط حتى {data.vipOffer.maxWhatsappSessions} أرقام واتساب</li>
              <li>• أولوية الدعم الفني: {data.vipOffer.supportPriority ? 'مفعّلة' : 'قياسية'}</li>
              <li>• الدفع الحصري عبر فودافون كاش إلى:</li>
            </ul>
            <div className="rounded-lg border border-[#111111] bg-[#fffbeb] p-3 text-center font-mono-code text-lg font-bold text-[#111111]">
              {data.vipOffer.vodafoneCashNumber}
            </div>
          </div>
        </div>

        <div className="rh-surface rounded-2xl p-5 lg:col-span-7">
          <h2 className="mb-1 text-base font-bold text-[#111111]">رفع إثبات الدفع (Screenshot)</h2>
          <p className="mb-4 text-xs text-[#4b5563]">
            لا يتم تفعيل الاشتراك تلقائياً بمجرد رفع الصورة؛ تُراجع الطلبات يدوياً عبر المطور على الموقع أو تيليجرام.
          </p>

          {msg && (
            <div className="mb-4 rounded-lg border border-[#111111] bg-[#dcfce7] px-3.5 py-2.5 text-xs text-[#15803d]">
              {msg}
            </div>
          )}
          {err && (
            <div className="mb-4 rounded-lg border border-[#111111] bg-[#fee2e2] px-3.5 py-2.5 text-xs text-[#991b1b]">
              {err}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-[#4b5563]">الرقم المحول منه (اختياري)</label>
                <input
                  type="text"
                  value={senderPhone}
                  onChange={(e) => setSenderPhone(e.target.value)}
                  placeholder="010..."
                  dir="ltr"
                  className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#4b5563]">رقم واتساب للتنبيهات</label>
                <input
                  type="text"
                  value={whatsappNumber}
                  onChange={(e) => setWhatsappNumber(e.target.value)}
                  placeholder="2010..."
                  dir="ltr"
                  className="font-mono-code w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#4b5563]">صورة إثبات التحويل (PNG / JPG / WEBP — بحد أقصى 5MB)</label>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="w-full rounded-lg border border-dashed border-[#111111] bg-[#f8fafc] p-3 text-xs text-[#4b5563]"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="rh-btn-crimson flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-bold disabled:opacity-60"
            >
              <Upload className="h-4 w-4" />
              <span>{busy ? 'جارٍ الرفع...' : 'إرسال طلب الترقية للمراجعة'}</span>
            </button>
          </form>
        </div>
      </div>

      <div className="rh-surface rounded-2xl p-5">
        <h3 className="mb-3 text-base font-bold text-[#111111]">سجل طلبات الاشتراك</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="border-b border-[#111111] text-[#4b5563]">
              <tr>
                <th className="py-2">رقم الطلب</th>
                <th className="py-2">المبلغ</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">التاريخ</th>
                <th className="py-2">الإيصال</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#111111]/15">
              {data.payments.map((p) => (
                <tr key={p.id}>
                  <td className="font-mono-code py-2.5 text-[#111111]">{p.order_code}</td>
                  <td className="num-tabular py-2.5 text-[#111111]">{p.amount_egp} ج.م</td>
                  <td className="py-2.5">
                    {p.status}
                    {p.rejection_reason ? ` (${p.rejection_reason})` : ''}
                  </td>
                  <td className="py-2.5 text-[#4b5563]">{formatCairoDate(p.created_at)}</td>
                  <td className="py-2.5">
                    <button
                      type="button"
                      onClick={() => setPreviewUrl(`/api/payments/${p.id}/proof`)}
                      className="text-[#111111] hover:underline"
                    >
                      عرض الصورة
                    </button>
                  </td>
                </tr>
              ))}
              {data.payments.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-[#4b5563]">
                    لا توجد طلبات دفع مسجلة حتى الآن.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ProofModal proofUrl={previewUrl} onClose={() => setPreviewUrl(null)} />
    </div>
  );
}

function ClientCommandsView({ data, onRefresh }: { data: ClientDashboardData; onRefresh: () => Promise<void> }) {
  const [commands, setCommands] = useState<CommandCatalogItem[]>([]);
  const [search, setSearch] = useState('');
  const [simInput, setSimInput] = useState('.حصتي');
  const [simOutput, setSimOutput] = useState('');
  const [simBusy, setSimBusy] = useState(false);

  useEffect(() => {
    void api.getCommands().then((res) => setCommands(res.commands));
  }, []);

  async function runSimulator(e: FormEvent) {
    e.preventDefault();
    setSimBusy(true);
    try {
      const res = await api.simulateCommand(simInput, data.sessions[0]?.id ?? null);
      setSimOutput(res.reply);
      await onRefresh();
    } catch (err) {
      setSimOutput(err instanceof Error ? err.message : 'تعذر التنفيذ.');
    } finally {
      setSimBusy(false);
    }
  }

  const filtered = commands.filter(
    (c) =>
      !search.trim() ||
      c.name.includes(search.trim()) ||
      c.description.includes(search.trim()) ||
      c.category.includes(search.trim()),
  );

  return (
    <div className="space-y-6">
      <div className="rh-surface-elevated rounded-2xl p-5">
        <div className="mb-3 flex items-center gap-2 text-[#111111]">
          <Terminal className="h-5 w-5" />
          <h2 className="text-base font-bold">محاكي أوامر البوت المباشر</h2>
        </div>
        <form onSubmit={runSimulator} className="flex flex-col gap-2.5 sm:flex-row">
          <input
            type="text"
            value={simInput}
            onChange={(e) => setSimInput(e.target.value)}
            placeholder="مثال: .menu أو .حصتي أو .vip أو .احسب 25*4"
            className="font-mono-code flex-1 rounded-lg border border-[#111111] bg-[#f8fafc] px-3.5 py-2.5 text-sm text-[#111111]"
          />
          <button
            type="submit"
            disabled={simBusy}
            className="rh-btn-crimson flex items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-bold"
          >
            <Send className="h-4 w-4" />
            <span>{simBusy ? 'جارٍ التنفيذ...' : 'تشغيل الأمر'}</span>
          </button>
        </form>
        {simOutput && (
          <pre className="mt-4 whitespace-pre-wrap rounded-xl border border-[#111111] bg-[#fffbeb] p-4 text-xs leading-relaxed text-[#111111]">
            {simOutput}
          </pre>
        )}
      </div>

      <div className="rh-surface rounded-2xl p-5">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-base font-bold text-[#111111]">كتالوج الأوامر ({filtered.length})</h3>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث باسم الأمر أو القسم..."
            className="rounded-lg border border-[#111111] bg-[#f8fafc] px-3.5 py-2 text-xs text-[#111111] sm:w-72"
          />
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((cmd) => (
            <button
              key={cmd.name}
              type="button"
              onClick={() => setSimInput(cmd.usage)}
              className="rounded-xl border border-[#111111] bg-[#f8fafc] p-3 text-right transition hover:border-[#111111]"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono-code text-sm font-bold text-[#111111]">{cmd.usage}</span>
                <span className="text-[11px] text-[#4b5563]">{cmd.isEnabled ? 'مفعل' : 'متوقف'}</span>
              </div>
              <p className="mt-1 text-xs text-[#111111]">{cmd.description}</p>
              <p className="mt-1 text-[11px] text-[#4b5563]">{cmd.category}</p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ClientNotificationsView({ data, onRefresh }: { data: ClientDashboardData; onRefresh: () => Promise<void> }) {
  return (
    <div className="rh-surface rounded-2xl p-5">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-[#111111]" />
          <h2 className="text-base font-bold text-[#111111]">سجل الإشعارات</h2>
        </div>
        <button
          type="button"
          onClick={async () => {
            await api.markNotificationsRead();
            await onRefresh();
          }}
          className="text-xs font-semibold text-[#111111] hover:underline"
        >
          تحديد الكل كمقروء
        </button>
      </div>
      <div className="space-y-2.5">
        {data.notifications.length === 0 ? (
          <p className="py-8 text-center text-sm text-[#4b5563]">لا توجد إشعارات حالياً.</p>
        ) : (
          data.notifications.map((n) => (
            <div key={n.id} className="rounded-xl border border-[#111111] bg-[#f8fafc] p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#111111]">{n.title}</h3>
                <span className="text-[11px] text-[#4b5563]">{formatCairoDate(n.created_at)}</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[#4b5563]">{n.body}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function ClientSupportView({ data, onRefresh }: { data: ClientDashboardData; onRefresh: () => Promise<void> }) {
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [okMsg, setOkMsg] = useState('');

  async function submitTicket(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setOkMsg('');
    try {
      await api.createTicket(subject, message);
      setSubject('');
      setMessage('');
      setOkMsg('تم إرسال تذكرة الدعم الفني بنجاح.');
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <div className="rh-surface rounded-2xl p-5 lg:col-span-5">
        <div className="mb-3 flex items-center gap-2 text-[#111111]">
          <Headphones className="h-5 w-5" />
          <h2 className="text-base font-bold">فتح تذكرة دعم فني</h2>
        </div>
        <p className="mb-4 text-xs text-[#4b5563]">
          {data.quota.vipSupportPriority
            ? '⭐ حسابك يتمتع بأولوية الدعم الفوري لباقة VIP.'
            : 'التذاكر العادية؛ الترقية إلى VIP تمنحك أولوية قصوى في الرد.'}
        </p>
        {okMsg && (
          <div className="mb-3 rounded-lg border border-[#111111] bg-[#dcfce7] p-3 text-xs text-[#15803d]">
            {okMsg}
          </div>
        )}
        <form onSubmit={submitTicket} className="space-y-3">
          <input
            type="text"
            required
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="موضوع التذكرة"
            className="w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
          />
          <textarea
            required
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="اشرح استفسارك أو المشكلة بالتفصيل..."
            className="w-full rounded-lg border border-[#111111] bg-[#f8fafc] px-3 py-2 text-sm text-[#111111]"
          />
          <button type="submit" disabled={busy} className="rh-btn-crimson w-full rounded-lg py-2.5 text-sm font-bold">
            {busy ? 'جارٍ الإرسال...' : 'إرسال التذكرة'}
          </button>
        </form>
      </div>

      <div className="rh-surface rounded-2xl p-5 lg:col-span-7">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold text-[#111111]">تذاكر الدعم السابقة</h3>
          {data.telegram.username && (
            <a
              href={`https://t.me/${data.telegram.username}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 text-xs text-[#111111] hover:underline"
            >
              <Bot className="h-3.5 w-3.5" />
              <span>@{data.telegram.username}</span>
            </a>
          )}
        </div>
        <div className="space-y-3">
          {data.tickets.length === 0 ? (
            <p className="py-6 text-center text-sm text-[#4b5563]">لم تقم بإنشاء تذاكر دعم بعد.</p>
          ) : (
            data.tickets.map((t) => (
              <div key={t.id} className="rounded-xl border border-[#111111] bg-[#f8fafc] p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[#111111]">{t.subject}</span>
                  <span className="text-xs text-[#111111]">{t.status}</span>
                </div>
                <p className="mt-1 text-xs text-[#4b5563]">{t.message}</p>
                {t.admin_reply && (
                  <div className="mt-2 rounded-lg border border-[#111111] bg-[#f3f4f6] p-2.5 text-xs text-[#111111]">
                    رد المطور: {t.admin_reply}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
