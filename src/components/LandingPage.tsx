import { useState, type FormEvent } from 'react';
import { ArrowLeft, Bot, Crown, KeyRound, QrCode, ShieldCheck, Smartphone, Sparkles, Terminal } from 'lucide-react';
import { api, ASSET_CREST_URL, ASSET_VIP_BANNER_URL } from '../lib/api';
import type { AuthUser, LinkMethod, PublicOverview } from '../types';

interface LandingPageProps {
  overview: PublicOverview | null;
  onNavigateAuth: (mode: 'login' | 'register' | 'claim') => void;
  onQuickLinked: (user: AuthUser, sessionId: string) => Promise<void>;
}

export function LandingPage({ overview, onNavigateAuth, onQuickLinked }: LandingPageProps) {
  const [quickMethod, setQuickMethod] = useState<LinkMethod>('pairing');
  const [pairingPhone, setPairingPhone] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickErr, setQuickErr] = useState('');
  const [quickStep, setQuickStep] = useState<1 | 2 | 3 | 4>(1);
  const [insultReplies, setInsultReplies] = useState<boolean | null>(null);
  const [botNickname, setBotNickname] = useState('');

  async function handleQuickLink(e: FormEvent) {
    e.preventDefault();
    setQuickErr('');

    if (quickStep === 1) {
      if (quickMethod === 'pairing' && !pairingPhone.trim()) {
        setQuickErr('اكتب رقم واتساب الأول علشان نكمل.');
        return;
      }
      setQuickStep(2);
      return;
    }

    if (quickStep === 2) {
      if (insultReplies === null) {
        setQuickErr('اختار أيوه أو لا الأول.');
        return;
      }
      setQuickStep(3);
      return;
    }

    if (quickStep === 3) {
      if (!botNickname.trim()) {
        setQuickErr('اكتب اسم البوت الأول.');
        return;
      }
      setQuickStep(4);
      return;
    }

    setQuickBusy(true);
    try {
      const res = await api.quickPair({
        linkMethod: quickMethod,
        pairingPhone: quickMethod === 'pairing' ? pairingPhone.trim() : undefined,
        insultReplies: insultReplies === true,
        botNickname: botNickname.trim(),
      });
      await onQuickLinked(res.user, res.session.id);
    } catch (err) {
      setQuickErr(err instanceof Error ? err.message : 'تعذر بدء الربط بالكود.');
    } finally {
      setQuickBusy(false);
    }
  }

  const free = overview?.freePlan ?? {
    dailyCommands: 80,
    dailyImages: 2,
    dailyVideos: 2,
    maxWhatsappSessions: 1,
  };
  const vip = overview?.vipPlan ?? {
    priceEgp: 50,
    durationDays: 30,
    commandLimit: 'UNLIMITED' as const,
    maxWhatsappSessions: 3,
    supportPriority: true,
    antiAbuseProtection: true,
    autoRenew: false,
    paymentMethod: 'Vodafone Cash',
    vodafoneCashNumber: '01019379024',
  };

  return (
    <div className="min-h-screen text-[#111111]">
      {/* Top Yellow Marquee */}
      <div className="rh-marquee-bar">
        <div className="rh-marquee-track">
          ★ 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹 ★ WHATSAPP BOT &amp; VIP ★ FAST OTP &amp; PAIRING CODE ★ 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹 ★ WHATSAPP BOT &amp; VIP ★ FAST OTP ★
        </div>
      </div>

      {/* Floating Pill Header */}
      <div className="mx-auto max-w-6xl px-4 pt-4 sm:px-6">
        <header className="rh-pill-header flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
          <div className="flex items-center gap-3">
            <img
              src={ASSET_CREST_URL}
              alt="شعار ROSSI & HITLAR"
              className="h-10 w-10 rounded-full border-[2.5px] border-[#111111] object-cover"
            />
            <div>
              <div className="text-base font-black tracking-wide text-[#111111]">
                𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹
              </div>
              <p className="text-[11px] font-bold text-[#4b5563]">تطوير يوسف بيه • معتز بيه</p>
            </div>
            <div className="rh-status-pill hidden items-center gap-1.5 px-2.5 py-0.5 text-[11px] sm:flex">
              <span className="rh-status-dot" />
              <span>متصل</span>
            </div>
          </div>

          <nav className="hidden items-center gap-5 text-sm font-black text-[#111111] md:flex">
            <a href="#linking" className="hover:underline">
              طرق الربط
            </a>
            <a href="/pair" className="font-black text-[#b91c1c] hover:underline">صفحة الربط UNIT-01</a>
            <a href="#plans" className="hover:underline">
              الباقات
            </a>
            <a href="#commands" className="hover:underline">
              الأوامر
            </a>
          </nav>

          <div className="flex items-center gap-2">
            {overview?.needsOwnerSetup && (
              <button
                type="button"
                onClick={() => onNavigateAuth('claim')}
                className="rh-btn-crimson rounded-full px-3.5 py-1.5 text-xs"
              >
                إعداد المالك
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigateAuth('login')}
              className="rh-btn-gold rounded-full px-3.5 py-1.5 text-xs"
            >
              تسجيل الدخول
            </button>
          </div>
        </header>
      </div>

      {/* Hero Section */}
      <section className="mx-auto max-w-6xl px-4 pb-12 pt-8 sm:px-6 lg:pt-12">
        <div className="grid items-center gap-8 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-full border-[2.5px] border-[#111111] bg-[#ffd21f] px-3.5 py-1 text-xs font-black shadow-[2.5px_2.5px_0px_#111111]">
              <Sparkles className="h-3.5 w-3.5" />
              <span>منصة SaaS متكاملة لإدارة بوتات واتساب وتيليجرام</span>
            </div>
            <h1 className="text-3xl leading-tight font-black text-[#111111] sm:text-5xl">
              تنصيب وإدارة بوت{' '}
              <span className="inline-block rounded-xl border-[3px] border-[#111111] bg-[#ffd21f] px-2.5 py-0.5 shadow-[4px_4px_0px_#111111]">
                𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹
              </span>{' '}
              بجلسات معزولة بالكود و QR
            </h1>
            <p className="max-w-2xl text-base leading-relaxed font-bold text-[#1f2937]">
              ابدأ بربط واتساب بالكود أو QR أولاً، وبعد نجاح الاتصال أنشئ حسابك بكود تحقق يُرسل إلى نفس الرقم. بعدها تتحكم في إعدادات نسختك من لوحة التحكم، مع {overview?.totalCommands ?? 151} أمراً احترافياً.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <a
                href="#quick-install"
                className="rh-btn-crimson inline-flex items-center gap-2 rounded-[14px] px-5 py-3 text-sm"
              >
                <Smartphone className="h-4 w-4" />
                🚀 تنصيب البوت الآن
              </a>
              <button
                type="button"
                onClick={() => onNavigateAuth('login')}
                className="rh-btn-gold rounded-[14px] px-5 py-3 text-sm"
              >
                🔐 دخول بالرقم أو كود تيليجرام (/web)
              </button>
              {overview?.telegram.username && (
                <a
                  href={`https://t.me/${overview.telegram.username}`}
                  target="_blank"
                  rel="noreferrer"
                  className="rh-btn-gold flex items-center gap-2 rounded-[14px] px-4 py-3 text-sm"
                >
                  <Bot className="h-4 w-4" />
                  <span>بوت تيليجرام (@{overview.telegram.username})</span>
                </a>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3 pt-2">
              <div className="rh-surface p-3.5 text-center">
                <div className="num-tabular text-2xl font-black text-[#111111]">{overview?.totalCommands ?? 151}</div>
                <div className="text-xs font-bold text-[#4b5563]">أمر فعّال</div>
              </div>
              <div className="rh-surface bg-[#ffd21f] p-3.5 text-center">
                <div className="num-tabular text-2xl font-black text-[#111111]">{vip.priceEgp} ج.م</div>
                <div className="text-xs font-bold text-[#111111]">باقة VIP / {vip.durationDays} يوماً</div>
              </div>
              <div className="rh-surface p-3.5 text-center">
                <div className="text-xl font-black text-[#111111]">كود + QR</div>
                <div className="text-xs font-bold text-[#4b5563]">ربط فوري مباشر</div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div id="quick-install" className="rh-surface-elevated overflow-hidden scroll-mt-24">
              <div className="border-b-[3px] border-[#111111] bg-[#ffd21f] px-5 py-3">
                <div className="flex items-center justify-between text-xs font-black text-[#111111]">
                  <span>🚀 تنصيب البوت مباشرة من الموقع</span>
                  <span className="font-mono-code">PAIRING CODE + QR</span>
                </div>
              </div>

              <div className="space-y-3.5 p-5">
                <div className="rounded-xl border-[2.5px] border-[#111111] bg-[#fff7cc] p-3 text-center">
                  <div className="text-sm font-black text-[#111111]">ابدأ تنصيب ROSSI &amp; HITLAR من هنا</div>
                  <p className="mt-1 text-xs font-bold leading-relaxed text-[#374151]">اكتب رقم واتساب الخاص بك أو اختر QR، وسيتم إنشاء جلسة البوت وربطها من الموقع مباشرة — بدون GitHub أو Termux.</p>
                </div>
                <div className="grid grid-cols-2 gap-2 rounded-[14px] border-[2.5px] border-[#111111] bg-[#f3f4f6] p-1">
                  <button
                    type="button"
                    onClick={() => setQuickMethod('pairing')}
                    className={`flex items-center justify-center gap-1.5 rounded-[10px] py-2 text-xs font-black transition ${
                      quickMethod === 'pairing'
                        ? 'border-2 border-[#111111] bg-[#ffd21f] text-[#111111] shadow-[2px_2px_0px_#111111]'
                        : 'text-[#4b5563] hover:text-[#111111]'
                    }`}
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>ربط بالكود</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickMethod('qr')}
                    className={`flex items-center justify-center gap-1.5 rounded-[10px] py-2 text-xs font-black transition ${
                      quickMethod === 'qr'
                        ? 'border-2 border-[#111111] bg-[#ffd21f] text-[#111111] shadow-[2px_2px_0px_#111111]'
                        : 'text-[#4b5563] hover:text-[#111111]'
                    }`}
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    <span>ربط بـ QR</span>
                  </button>
                </div>

                {quickErr && (
                  <div className="rounded-xl border-[2.5px] border-[#111111] bg-[#fee2e2] px-3 py-2 text-xs font-black text-[#991b1b]">
                    {quickErr}
                  </div>
                )}

                <form onSubmit={handleQuickLink} className="space-y-3">
                  {quickStep === 1 ? (
                    <>
                      {quickMethod === 'pairing' ? (
                        <div>
                          <label className="mb-1.5 block text-xs font-black text-[#111111]">
                            الخطوة 1: اكتب رقم الواتساب
                          </label>
                          <input
                            type="text"
                            required
                            value={pairingPhone}
                            onChange={(e) => setPairingPhone(e.target.value)}
                            placeholder="01012345678 أو 201012345678"
                            dir="ltr"
                            className="rh-input font-mono-code h-12 w-full px-3.5 text-sm"
                          />
                        </div>
                      ) : (
                        <p className="text-xs leading-relaxed font-bold text-[#4b5563]">
                          الخطوة 1: سيتم إنشاء جلسة QR مستقلة، وبعدها تختار شخصية البوت.
                        </p>
                      )}
                      <button type="submit" className="rh-btn-crimson flex h-12 w-full items-center justify-center gap-2 rounded-[14px] text-sm">
                        <span>التالي</span>
                        <ArrowLeft className="h-4 w-4" />
                      </button>
                    </>
                  ) : quickStep === 2 ? (
                    <>
                      <div className="rounded-xl border-[2.5px] border-[#111111] bg-[#fff7cc] p-3 text-center">
                        <div className="text-sm font-black text-[#111111]">الخطوة 2: شخصية البوت</div>
                        <p className="mt-1 text-xs font-bold text-[#374151]">هل تريد أن يرد البوت على الشتائم بالعربي والإنجليزي؟</p>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => setInsultReplies(true)}
                          className={`rounded-xl border-[2.5px] px-4 py-4 text-sm font-black transition ${insultReplies === true ? 'border-[#111111] bg-[#ffd21f] text-[#111111] shadow-[3px_3px_0px_#111111]' : 'border-[#9ca3af] bg-white text-[#374151]'}`}
                        >
                          أيوه، يرد ❤️
                        </button>
                        <button
                          type="button"
                          onClick={() => setInsultReplies(false)}
                          className={`rounded-xl border-[2.5px] px-4 py-4 text-sm font-black transition ${insultReplies === false ? 'border-[#111111] bg-[#ffd21f] text-[#111111] shadow-[3px_3px_0px_#111111]' : 'border-[#9ca3af] bg-white text-[#374151]'}`}
                        >
                          لا، يتجاهلها
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button type="button" onClick={() => setQuickStep(1)} className="rounded-xl border-2 border-[#111111] bg-white py-3 text-xs font-black">رجوع</button>
                        <button type="submit" className="rh-btn-crimson rounded-xl py-3 text-xs font-black">التالي</button>
                      </div>
                    </>
                  ) : quickStep === 3 ? (
                    <>
                      <div className="rounded-xl border-[2.5px] border-[#111111] bg-[#fff7cc] p-3 text-center">
                        <div className="text-sm font-black text-[#111111]">الخطوة 3: اختار اسم البوت</div>
                        <p className="mt-1 text-xs font-bold text-[#374151]">الاسم اللي هيظهر لما البوت يعرّف نفسه.</p>
                      </div>
                      <input
                        type="text"
                        required
                        maxLength={24}
                        value={botNickname}
                        onChange={(e) => setBotNickname(e.target.value)}
                        placeholder="اكتب اسم البوت (مثال: ROSSI)"
                        className="rh-input h-12 w-full px-3.5 text-sm"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <button type="button" onClick={() => setQuickStep(2)} className="rounded-xl border-2 border-[#111111] bg-white py-3 text-xs font-black">رجوع</button>
                        <button type="submit" className="rh-btn-crimson rounded-xl py-3 text-xs font-black">التالي</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="rounded-xl border-[2.5px] border-[#111111] bg-[#f3f4f6] p-4 text-center">
                        <div className="text-sm font-black text-[#111111]">الخطوة 4: جاهز لتوليد كود الربط</div>
                        <p className="mt-2 text-xs font-bold text-[#374151]">
                          اسم البوت: <span className="font-black text-[#111111]">{botNickname.trim()}</span>
                        </p>
                        <p className="mt-2 text-xs font-bold text-[#374151]">
                          الرد على الشتائم: <span className="font-black text-[#111111]">{insultReplies ? 'مفعّل — عربي وإنجليزي' : 'متوقف'}</span>
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button type="button" onClick={() => setQuickStep(3)} className="rounded-xl border-2 border-[#111111] bg-white py-3 text-xs font-black">رجوع</button>
                        <button
                          type="submit"
                          disabled={quickBusy}
                          className="rh-btn-crimson flex h-12 items-center justify-center gap-2 rounded-[14px] text-sm disabled:opacity-60"
                        >
                          <KeyRound className="h-4 w-4" />
                          <span>{quickBusy ? 'جارٍ توليد الكود...' : quickMethod === 'pairing' ? 'توليد كود الربط' : 'توليد QR'}</span>
                        </button>
                      </div>
                    </>
                  )}
                </form>

                <div className="border-t-2 border-[#111111]/15 pt-3 text-center text-xs font-bold text-[#4b5563]">
                  عندك حساب بالفعل؟{' '}
                  <button
                    type="button"
                    onClick={() => onNavigateAuth('login')}
                    className="font-black text-[#111111] underline"
                  >
                    سجل دخولك بالرقم أو كود تيليجرام
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Linking Methods */}
      <section id="linking" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="mb-6">
          <h2 className="text-2xl font-black text-[#111111]">طرق الربط والتسجيل المعتمدة</h2>
          <p className="text-sm font-bold text-[#374151]">اختر التسجيل بكود واتساب OTP أو الربط المباشر بالكود أو QR</p>
        </div>

        <div className="grid gap-5 md:grid-cols-3">
          <div className="rh-surface p-6">
            <KeyRound className="mb-3 h-7 w-7 text-[#111111]" />
            <h3 className="mb-1.5 text-lg font-black text-[#111111]">الربط بالكود (Pairing Code)</h3>
            <p className="text-sm leading-relaxed font-semibold text-[#374151]">
              أدخل رقم واتساب مع كود الدولة للحصول على كود من 8 خانات تُدخله في واتساب تحت «الأجهزة المرتبطة ← الربط برقم الهاتف».
            </p>
          </div>
          <div className="rh-surface p-6">
            <QrCode className="mb-3 h-7 w-7 text-[#111111]" />
            <h3 className="mb-1.5 text-lg font-black text-[#111111]">الربط بـ QR Code</h3>
            <p className="text-sm leading-relaxed font-semibold text-[#374151]">
              استعرض رمز QR المحدّث لحظياً في المتصفح أو استلمه كصورة فورية من بوت تيليجرام وامسحه بكاميرا واتساب.
            </p>
          </div>
          <div className="rh-surface p-6">
            <ShieldCheck className="mb-3 h-7 w-7 text-[#111111]" />
            <h3 className="mb-1.5 text-lg font-black text-[#111111]">توثيق سريع عبر واتساب OTP</h3>
            <p className="text-sm leading-relaxed font-semibold text-[#374151]">
              استلم كود التحقق المكون من 6 أرقام في شات الواتساب مباشرة وأنشئ حسابك بكلمة مرور لتسجيل الدخول لاحقاً.
            </p>
          </div>
        </div>
      </section>

      {/* Plans Comparison */}
      <section id="plans" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="mb-6">
          <h2 className="text-2xl font-black text-[#111111]">باقات التشغيل والحصص اليومية</h2>
          <p className="text-sm font-bold text-[#374151]">تتجدد الحصة اليومية تلقائياً منتصف الليل بتوقيت القاهرة</p>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rh-surface flex flex-col justify-between p-6">
            <div>
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-xl font-black text-[#111111]">الباقة المجانية</h3>
                  <p className="text-xs font-bold text-[#4b5563]">مناسبة للتجربة والاستخدام اليومي الخفيف</p>
                </div>
                <Smartphone className="h-6 w-6 text-[#111111]" />
              </div>
              <div className="num-tabular mb-5 text-3xl font-black text-[#111111]">0 ج.م</div>
              <ul className="space-y-3 border-t-2 border-[#111111]/15 pt-4 text-sm font-bold text-[#374151]">
                <li>• {free.dailyCommands} أمراً يومياً</li>
                <li>• {free.dailyImages} صور يومياً + {free.dailyVideos} فيديو يومياً</li>
                <li>• ربط رقم واتساب واحد ({free.maxWhatsappSessions}) بالكود أو QR</li>
                <li>• أمر <span className="font-mono-code text-[#111111]">.حصتي</span> لمتابعة المتبقي لحظياً</li>
              </ul>
            </div>
            <button
              type="button"
              onClick={() => onNavigateAuth('register')}
              className="rh-btn-gold mt-6 w-full rounded-[14px] py-3 text-sm"
            >
              ابدأ مجاناً (إنشاء حساب OTP)
            </button>
          </div>

          <div className="rh-surface-elevated flex flex-col justify-between overflow-hidden">
            <img src={ASSET_VIP_BANNER_URL} alt="VIP" className="h-36 w-full border-b-[3px] border-[#111111] object-cover" />
            <div className="flex flex-1 flex-col justify-between p-6">
              <div>
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h3 className="text-xl font-black text-[#111111]">باقة VIP الاحترافية</h3>
                    <p className="text-xs font-bold text-[#4b5563]">تفعيل يدوي مؤمن عبر فودافون كاش</p>
                  </div>
                  <div className="rounded-full border-2 border-[#111111] bg-[#ffd21f] p-2">
                    <Crown className="h-5 w-5 text-[#111111]" />
                  </div>
                </div>
                <div className="num-tabular mb-4 text-3xl font-black text-[#111111]">
                  {vip.priceEgp} <span className="text-sm font-bold text-[#4b5563]">ج.م / {vip.durationDays} يوماً</span>
                </div>
                <ul className="space-y-3 border-t-2 border-[#111111]/15 pt-4 text-sm font-bold text-[#111111]">
                  <li className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[#111111]" />
                    <span>أوامر غير محدودة يومياً (مع حماية الاستخدام العادل)</span>
                  </li>
                  <li>• ربط حتى {vip.maxWhatsappSessions} أرقام واتساب مستقلين</li>
                  <li>• أولوية قصوى في تذاكر الدعم الفني</li>
                  <li>
                    • الدفع عبر فودافون كاش على:{' '}
                    <span className="font-mono-code rounded border border-[#111111] bg-[#ffd21f] px-1.5 py-0.5">
                      {vip.vodafoneCashNumber}
                    </span>
                  </li>
                </ul>
              </div>
              <button
                type="button"
                onClick={() => onNavigateAuth('register')}
                className="rh-btn-crimson mt-6 w-full rounded-[14px] py-3 text-sm"
              >
                اشترك في VIP الآن
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Commands Overview */}
      <section id="commands" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="mb-6 flex items-center gap-3">
          <div className="rounded-xl border-[2.5px] border-[#111111] bg-[#ffd21f] p-2 shadow-[2.5px_2.5px_0px_#111111]">
            <Terminal className="h-6 w-6 text-[#111111]" />
          </div>
          <div>
            <h2 className="text-2xl font-black text-[#111111]">مكتبة الأوامر الكاملة ({overview?.totalCommands ?? 151})</h2>
            <p className="text-sm font-bold text-[#374151]">متاحة في واتساب وتيليجرام ومحاكي الأوامر داخل لوحة العميل</p>
          </div>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {(overview?.categories ?? []).map((cat) => (
            <div key={cat.name} className="rh-surface flex items-center justify-between px-4 py-3.5">
              <span className="text-sm font-black text-[#111111]">{cat.name}</span>
              <span className="num-tabular font-mono-code rounded-full border-2 border-[#111111] bg-[#ffd21f] px-2.5 py-0.5 text-xs font-black text-[#111111]">
                {cat.count} أمر
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Footer + Checker Strip */}
      <footer className="mt-10 bg-white border-t-[3px] border-[#111111]">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-4 py-6 text-xs font-black text-[#111111] sm:flex-row sm:px-6">
          <div>
            منصة 𝑹𝑶𝑺𝑺𝑰&amp;𝑯𝑰𝑻𝑳𝑨𝑹 — تطوير المطور يوسف بيه والمطور معتز بيه
          </div>
          <div className="font-mono-code rounded-full border-2 border-[#111111] bg-[#ffd21f] px-3 py-1">
            فودافون كاش والدعم الرسمي: {vip.vodafoneCashNumber}
          </div>
        </div>
        <div className="rh-checker-strip" />
      </footer>
    </div>
  );
}
