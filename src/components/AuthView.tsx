import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, KeyRound, MessageSquareCode, Shield } from 'lucide-react';
import { api } from '../lib/api';
import type { AuthUser } from '../types';

interface AuthViewProps {
  initialMode: 'login' | 'register' | 'claim';
  needsOwnerSetup: boolean;
  onSuccess: (user: AuthUser) => void;
  onBack: () => void;
}

export function AuthView({ initialMode, needsOwnerSetup, onSuccess, onBack }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'wa_otp' | 'register' | 'claim' | 'tgcode'>(
    needsOwnerSetup ? 'claim' : initialMode === 'register' ? 'wa_otp' : initialMode,
  );
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [telegramId, setTelegramId] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [telegramCode, setTelegramCode] = useState('');
  const [otpPhone, setOtpPhone] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpPassword, setOtpPassword] = useState('');
  const [otpDisplayName, setOtpDisplayName] = useState('');
  const [otpSentMsg, setOtpSentMsg] = useState('');
  const [otpSending, setOtpSending] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = setInterval(() => {
      setOtpCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, [otpCooldown]);

  async function handleSendOtp() {
    setError('');
    setOtpSentMsg('');
    if (!otpPhone.trim()) {
      setError('أدخل رقم الواتساب أولاً (مثال: 201234567890).');
      return;
    }
    setOtpSending(true);
    try {
      const res = await api.sendRegisterOtp(otpPhone.trim());
      setOtpSentMsg(res.message);
      setOtpCooldown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال كود التحقق.');
    } finally {
      setOtpSending(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'claim') {
        const res = await api.claimAdmin({
          username: username.trim(),
          email: email.trim(),
          displayName: displayName.trim(),
          password,
          telegramId: telegramId.trim() || undefined,
          phone: phone.trim() || undefined,
        });
        onSuccess(res.user);
      } else if (mode === 'wa_otp') {
        const res = await api.verifyRegisterOtp({
          phone: otpPhone.trim(),
          code: otpCode.trim(),
          password: otpPassword,
          displayName: otpDisplayName.trim() || undefined,
        });
        onSuccess(res.user);
      } else if (mode === 'register') {
        const res = await api.register({
          username: username.trim(),
          email: email.trim(),
          displayName: displayName.trim(),
          password,
          phone: phone.trim() || undefined,
        });
        onSuccess(res.user);
      } else if (mode === 'tgcode') {
        const res = await api.loginWithTelegramCode(telegramCode.trim());
        onSuccess(res.user);
      } else {
        const res = await api.login(identifier.trim(), password);
        onSuccess(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إتمام العملية.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen pb-28 text-[#111111]">
      <div className="rh-marquee-bar">
        <div className="rh-marquee-track">
          ★ 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹 ★ VERIFY ACCOUNT ★ FAST OTP ★ 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹 ★ VERIFY ACCOUNT ★ FAST OTP ★
        </div>
      </div>

      <div className="mx-auto mt-3.5 max-w-[480px] px-3.5">
        <header className="rh-pill-header mb-4 flex items-center justify-between px-3.5 py-2">
          <div className="rh-status-pill flex items-center gap-1.5 px-3 py-1 text-xs">
            <span className="rh-status-dot" />
            <span>متصل</span>
          </div>
          <div className="text-[15px] font-black">𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹</div>
          <button
            type="button"
            onClick={onBack}
            title="العودة للرئيسية"
            className="flex h-9 w-9 items-center justify-center rounded-full border-[2.5px] border-[#111111] bg-white font-black shadow-[2.5px_2.5px_0px_#111111] active:translate-x-[1px] active:translate-y-[1px]"
          >
            <ArrowRight className="h-4 w-4" />
          </button>
        </header>

        <section className="rh-surface-elevated p-5 sm:p-6">
          <h1 className="mb-1 text-center text-[22px] font-black text-[#111111]">
            {mode === 'claim'
              ? 'إعداد المالك الرئيسي للمنصة'
              : mode === 'wa_otp'
                ? 'إنشاء حساب جديد'
                : mode === 'tgcode'
                  ? 'الدخول بكود تيليجرام'
                  : mode === 'register'
                    ? 'إنشاء حساب بالبريد'
                    : 'تسجيل الدخول'}
          </h1>
          <p className="mb-4 text-center text-xs font-bold text-[#4b5563]">
            {mode === 'claim'
              ? 'يظهر هذا الإعداد لمرة واحدة فقط لتأمين لوحة المطور'
              : 'منصة 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 — تطوير يوسف بيه ومعتز بيه'}
          </p>

          {error && (
            <div className="mb-4 rounded-xl border-[2.5px] border-[#111111] bg-[#fee2e2] px-3.5 py-2.5 text-center text-xs font-black text-[#991b1b] shadow-[2.5px_2.5px_0px_#111111]">
              {error}
            </div>
          )}

          {mode === 'wa_otp' && otpSentMsg && (
            <div className="mb-4 rounded-xl border-[2.5px] border-[#111111] bg-[#dcfce7] px-3.5 py-2.5 text-center text-xs font-black text-[#15803d] shadow-[2.5px_2.5px_0px_#111111]">
              {otpSentMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === 'wa_otp' ? (
              <>
                <div>
                  <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                    رقم الواتساب (مع رمز الدولة)
                  </label>
                  <input
                    type="tel"
                    required
                    value={otpPhone}
                    onChange={(e) => setOtpPhone(e.target.value)}
                    placeholder="201234567890"
                    dir="ltr"
                    className="rh-input font-mono-code h-12 w-full px-3 text-[15px]"
                  />
                </div>

                <button
                  type="button"
                  disabled={otpSending || otpCooldown > 0}
                  onClick={handleSendOtp}
                  className="rh-btn-crimson flex h-12 w-full items-center justify-center rounded-[14px] text-[15px] disabled:opacity-60"
                >
                  {otpSending
                    ? 'جاري إرسال كود التحقق...'
                    : otpCooldown > 0
                      ? `إعادة الإرسال بعد ${otpCooldown} ثانية`
                      : 'إرسال كود التحقق إلى الشات'}
                </button>

                <div className="pt-1">
                  <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                    كود التحقق (6 أرقام)
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    dir="ltr"
                    className="rh-input font-mono-code h-12 w-full px-3 text-center text-lg tracking-widest"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                    الاسم المعروض (اختياري)
                  </label>
                  <input
                    type="text"
                    value={otpDisplayName}
                    onChange={(e) => setOtpDisplayName(e.target.value)}
                    placeholder="اسمك الكريم"
                    className="rh-input h-12 w-full px-3 text-[15px]"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                    كلمة المرور (6 أحرف على الأقل)
                  </label>
                  <input
                    type="password"
                    required
                    value={otpPassword}
                    onChange={(e) => setOtpPassword(e.target.value)}
                    placeholder="••••••"
                    dir="ltr"
                    className="rh-input font-mono-code h-12 w-full px-3 text-[15px]"
                  />
                </div>
              </>
            ) : mode === 'tgcode' ? (
              <div>
                <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                  كود الدخول من بوت تيليجرام (أرسل /web في البوت)
                </label>
                <input
                  type="text"
                  required
                  value={telegramCode}
                  onChange={(e) => setTelegramCode(e.target.value)}
                  placeholder="482910"
                  dir="ltr"
                  className="rh-input font-mono-code h-12 w-full px-3 text-center text-lg tracking-widest"
                />
              </div>
            ) : mode === 'login' ? (
              <div>
                <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                  رقم الواتساب أو اسم المستخدم أو البريد
                </label>
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="201234567890"
                  className="rh-input h-12 w-full px-3 text-[15px]"
                />
              </div>
            ) : (
              <>
                <div>
                  <label className="mb-1.5 block text-[13px] font-black text-[#111111]">الاسم المعروض</label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={mode === 'claim' ? 'يوسف بيه / معتز بيه' : 'اسمك الكريم'}
                    className="rh-input h-12 w-full px-3 text-[15px]"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-[13px] font-black text-[#111111]">اسم المستخدم</label>
                    <input
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="user_name"
                      dir="ltr"
                      className="rh-input font-mono-code h-12 w-full px-3 text-[15px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[13px] font-black text-[#111111]">رقم الهاتف (اختياري)</label>
                    <input
                      type="text"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="01012345678"
                      dir="ltr"
                      className="rh-input font-mono-code h-12 w-full px-3 text-[15px]"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1.5 block text-[13px] font-black text-[#111111]">البريد الإلكتروني</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@domain.com"
                    dir="ltr"
                    className="rh-input font-mono-code h-12 w-full px-3 text-[15px]"
                  />
                </div>
                {mode === 'claim' && (
                  <div>
                    <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                      معرف المالك في تيليجرام (اختياري)
                    </label>
                    <input
                      type="text"
                      value={telegramId}
                      onChange={(e) => setTelegramId(e.target.value)}
                      placeholder="8966037990"
                      dir="ltr"
                      className="rh-input font-mono-code h-12 w-full px-3 text-[15px]"
                    />
                  </div>
                )}
              </>
            )}

            {mode !== 'tgcode' && mode !== 'wa_otp' && (
              <div>
                <label className="mb-1.5 block text-[13px] font-black text-[#111111]">
                  كلمة المرور {mode === 'claim' ? '(8 أحرف على الأقل)' : '(6 أحرف على الأقل)'}
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••"
                  dir="ltr"
                  className="rh-input font-mono-code h-12 w-full px-3 text-[15px]"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className={`${
                mode === 'wa_otp' ? 'rh-btn-gold' : 'rh-btn-crimson'
              } flex h-12 w-full items-center justify-center gap-2 rounded-[14px] text-[15px] disabled:opacity-60`}
            >
              {mode === 'claim' ? (
                <Shield className="h-4 w-4" />
              ) : mode === 'wa_otp' ? (
                <MessageSquareCode className="h-4 w-4" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              <span>
                {loading
                  ? 'جارٍ التنفيذ...'
                  : mode === 'claim'
                    ? 'حفظ وتفعيل حساب المالك'
                    : mode === 'wa_otp'
                      ? 'تأكيد وإنشاء الحساب'
                      : mode === 'register'
                        ? 'إنشاء الحساب والدخول'
                        : 'دخول'}
              </span>
            </button>
          </form>
        </section>
      </div>

      {!needsOwnerSetup && mode !== 'claim' && (
        <div className="fixed right-0 bottom-0 left-0 z-50">
          <nav className="mx-auto mb-2.5 grid max-w-[460px] grid-cols-4 gap-1.5 rounded-[20px] border-[3px] border-[#111111] bg-white p-1.5 shadow-[4px_4px_0px_#111111]">
            <button
              type="button"
              onClick={() => {
                setMode('wa_otp');
                setError('');
              }}
              className={`rounded-[14px] border-2 px-1 py-2 text-[11px] font-black transition ${
                mode === 'wa_otp'
                  ? 'border-[#111111] bg-[#ffd21f] shadow-[2.5px_2.5px_0px_#111111]'
                  : 'border-transparent bg-transparent hover:bg-[#f3f4f6]'
              }`}
            >
              📝 كود واتساب
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`rounded-[14px] border-2 px-1 py-2 text-[11px] font-black transition ${
                mode === 'login'
                  ? 'border-[#111111] bg-[#ffd21f] shadow-[2.5px_2.5px_0px_#111111]'
                  : 'border-transparent bg-transparent hover:bg-[#f3f4f6]'
              }`}
            >
              🔐 دخول
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('tgcode');
                setError('');
              }}
              className={`rounded-[14px] border-2 px-1 py-2 text-[11px] font-black transition ${
                mode === 'tgcode'
                  ? 'border-[#111111] bg-[#ffd21f] shadow-[2.5px_2.5px_0px_#111111]'
                  : 'border-transparent bg-transparent hover:bg-[#f3f4f6]'
              }`}
            >
              ✈️ تيليجرام
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
              }}
              className={`rounded-[14px] border-2 px-1 py-2 text-[11px] font-black transition ${
                mode === 'register'
                  ? 'border-[#111111] bg-[#ffd21f] shadow-[2.5px_2.5px_0px_#111111]'
                  : 'border-transparent bg-transparent hover:bg-[#f3f4f6]'
              }`}
            >
              ✉️ بالبريد
            </button>
          </nav>
          <div className="rh-checker-strip" />
        </div>
      )}
    </div>
  );
}
