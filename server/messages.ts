import { BRAND_NAME } from './config.ts';
import { formatCairoDateTime } from './time.ts';

export function buildWelcomeSuccessMessage(connectedWhatsappNumber: string): string {
  return [
    `「 00 」 ${BRAND_NAME}`,
    '───────────────',
    '╔══════════════════════╗',
    '║  𝒀𝑶𝑼𝑺𝑬𝑭 // 𝑴𝑶𝑻𝑨𝒁    ║',
    '╚══════════════════════╝',
    '',
    '✅ تم اتصال البوت بنجاح!',
    '',
    `🤖 البوت: ${BRAND_NAME}`,
    `📱 الرقم: ${connectedWhatsappNumber}`,
    '⚡ الحالة: متصل ويعمل الآن',
    '',
    'اكتب .menu أو .اوامر للبدء.',
    '───────────────',
    '«𝒀𝑶𝑼𝑺𝑬𝑭 ⦂ 𝑴𝑶𝑻𝑨𝒁',
    'من تعديل وتطوير المطور يوسف بيه والمطور معتز بيه»',
  ].join('\n');
}

export interface QuotaMessageInput {
  plan: 'free' | 'vip';
  commandsUsed: number;
  commandsLimit: number | null;
  imagesUsed: number;
  imagesLimit: number | null;
  videosUsed: number;
  videosLimit: number | null;
  activeSessions: number;
  maxSessions: number;
  vipExpiresAt: number | null;
  vipAntiAbuseEnabled: boolean;
  isOwner?: boolean;
  vipImageHourlyRemaining?: number;
  vipImageHourlyLimit?: number;
  vipVideoHourlyRemaining?: number;
  vipVideoHourlyLimit?: number;
  exhaustedReason?: 'command' | 'image' | 'video' | null;
}

export function buildProgressBar(used: number, limit: number, width = 20): { bar: string; percent: number } {
  if (limit <= 0) return { bar: '█'.repeat(width), percent: 100 };
  const ratio = Math.min(1, Math.max(0, used / limit));
  const percent = Math.round(ratio * 100);
  const filled = Math.min(width, Math.max(0, Math.round(ratio * width)));
  return {
    bar: `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`,
    percent,
  };
}

export function buildQuotaMessage(input: QuotaMessageInput): string {
  if (input.isOwner) {
    const cmdLimit = input.commandsLimit ?? 100_000;
    const imgLimit = input.imagesLimit ?? 500;
    const vidLimit = input.videosLimit ?? 500;
    const cmdRemaining = Math.max(0, cmdLimit - input.commandsUsed);
    const imgRemaining = Math.max(0, imgLimit - input.imagesUsed);
    const vidRemaining = Math.max(0, vidLimit - input.videosUsed);
    const { bar, percent } = buildProgressBar(input.commandsUsed, cmdLimit, 20);
    const status = input.exhaustedReason === 'image' && imgRemaining === 0
      ? '⛔ انتهت حصة الصور اليومية.'
      : input.exhaustedReason === 'video' && vidRemaining === 0
        ? '⛔ انتهت حصة الفيديو اليومية.'
        : input.exhaustedReason === 'command' || cmdRemaining === 0
          ? '⛔ انتهت حصة الأوامر اليومية.'
          : '✅ الحصة متاحة وتتجدد يومياً.';
    return [
      '👑 حصتك اليومية — الأونر',
      `📊 [${bar}] ${percent}%`,
      `⚡ الأوامر: ${input.commandsUsed.toLocaleString('en-US')} / ${cmdLimit.toLocaleString('en-US')} (متبقي ${cmdRemaining.toLocaleString('en-US')})`,
      `🎨 الصور: ${input.imagesUsed} / ${imgLimit} (متبقي ${imgRemaining})`,
      `🎬 الفيديوهات: ${input.videosUsed} / ${vidLimit} (متبقي ${vidRemaining})`,
      status,
      '🔄 يتم تجديد الحصص يومياً.',
    ].join('\n');
  }

  if (input.plan === 'vip') {
    const expiry = input.vipExpiresAt ? formatCairoDateTime(input.vipExpiresAt) : 'مفعل';
    const lines = [
      '👑 حصتك اليومية — باقة VIP',
      `♾️ الأوامر: غير محدودة (تم تنفيذ ${input.commandsUsed} أمر اليوم)`,
      `📱 أرقام واتساب: ${input.activeSessions} / ${input.maxSessions}`,
      `🛡️ حماية الاستخدام العادل: ${input.vipAntiAbuseEnabled ? 'مفعلة تلقائياً (دون سقف يومي ثابت)' : 'موقوفة'}`,
    ];
    if (input.vipImageHourlyLimit !== undefined && input.vipImageHourlyRemaining !== undefined) {
      lines.push(`🎨 حماية الصور (بالساعة): ${input.vipImageHourlyRemaining} / ${input.vipImageHourlyLimit} متاح`);
    }
    if (input.vipVideoHourlyLimit !== undefined && input.vipVideoHourlyRemaining !== undefined) {
      lines.push(`🎬 حماية الفيديو (بالساعة): ${input.vipVideoHourlyRemaining} / ${input.vipVideoHourlyLimit} متاح`);
    }
    lines.push('⭐ أولوية الدعم الفني: مفعّلة');
    lines.push(`📅 ينتهي الاشتراك: ${expiry} (توقيت القاهرة)`);
    return lines.join('\n');
  }

  const cmdLimit = input.commandsLimit ?? 80;
  const imgLimit = input.imagesLimit ?? 2;
  const vidLimit = input.videosLimit ?? 2;
  const cmdRemaining = Math.max(0, cmdLimit - input.commandsUsed);
  const imgRemaining = Math.max(0, imgLimit - input.imagesUsed);
  const vidRemaining = Math.max(0, vidLimit - input.videosUsed);
  const { bar, percent } = buildProgressBar(input.commandsUsed, cmdLimit, 20);

  const isExhausted =
    input.exhaustedReason === 'command' ||
    cmdRemaining === 0 ||
    (input.exhaustedReason === 'image' && imgRemaining === 0) ||
    (input.exhaustedReason === 'video' && vidRemaining === 0);

  const statusEmoji = isExhausted ? '🔴' : percent >= 80 ? '🟡' : '🟢';
  let statusNote = '✅ فاضل كويس';
  if (input.exhaustedReason === 'image' && imgRemaining === 0) {
    statusNote = '⛔ انتهت حصتك اليومية للصور.';
  } else if (input.exhaustedReason === 'video' && vidRemaining === 0) {
    statusNote = '⛔ انتهت حصتك اليومية للفيديو.';
  } else if (cmdRemaining === 0 || input.exhaustedReason === 'command') {
    statusNote = '⛔ انتهى استخدامك اليومي من الأوامر. يرجى الانتظار حتى التجديد اليومي أو الترقية لباقة VIP.';
  } else if (percent >= 80) {
    statusNote = '⚠️ اقتربت من إنهاء حصتك اليومية.';
  }

  return [
    `${statusEmoji} حصتك اليومية — الباقة المجانية`,
    `📊 [${bar}] ${percent}%`,
    `✅ المستخدم: ${input.commandsUsed} / ${cmdLimit}`,
    `📌 المتبقي: ${cmdRemaining} أمر`,
    `🎨 الصور: ${imgRemaining} / ${imgLimit} متبقي`,
    `🎬 الفيديو: ${vidRemaining} / ${vidLimit} متبقي`,
    statusNote,
    '💡 الحصة بتتجدد كل يوم تلقائياً.',
    '💎 عايز سقف أعلى + أولوية؟ رقي لباقة مدفوعة.',
  ].join('\n');
}

export function buildVipInfoMessage(params: {
  priceEgp: number;
  durationDays: number;
  maxSessions: number;
  vodafoneCashNumber: string;
}): string {
  return [
    `👑 الاشتراك في باقة VIP — ${BRAND_NAME}`,
    '───────────────',
    `💰 سعر الاشتراك: ${params.priceEgp} جنيه مصري`,
    `⏳ مدة الاشتراك: ${params.durationDays} يومًا (تبدأ من لحظة موافقة المطور)`,
    `💳 وسيلة الدفع الوحيدة: Vodafone Cash`,
    `📞 رقم التحويل: ${params.vodafoneCashNumber}`,
    '',
    '✨ المزايا:',
    '• أوامر غير محدودة (مع حماية من السبام وإساءة الاستخدام)',
    `• ربط حتى ${params.maxSessions} أرقام واتساب`,
    '• أولوية في الدعم الفني',
    '• إدارة كاملة للاشتراك من الموقع وتيليجرام',
    '',
    '📸 طريقة التفعيل:',
    `1. حوّل ${params.priceEgp} ج.م عبر فودافون كاش إلى ${params.vodafoneCashNumber}.`,
    '2. أرسل صورة إثبات الدفع (Screenshot) هنا مع الأمر .vip أو ارفعها من صفحة الاشتراك بالموقع أو من بوت تيليجرام.',
    '3. يتم مراجعة الطلب يدويًا وتفعيل الاشتراك فور موافقة المطور (لا يتم التفعيل تلقائيًا بمجرد رفع الصورة).',
  ].join('\n');
}

export function buildOwnerVipRequestMessage(params: {
  orderCode: string;
  userName: string;
  whatsappNumber: string;
  senderPhone?: string | null;
  userId: string;
  amountEgp: number;
  statusLabel: string;
  source: string;
  note?: string | null;
}): string {
  const lines = [
    '👑 ROSSI & HITLAR — NEW VIP REQUEST',
    `👤 المستخدم: ${params.userName}`,
    `📱 رقم واتساب: ${params.whatsappNumber}`,
    `🆔 معرف الحساب: ${params.userId}`,
    `🧾 رقم الطلب: ${params.orderCode}`,
    `💰 المبلغ: ${params.amountEgp} EGP`,
    '💳 طريقة الدفع: Vodafone Cash',
  ];
  if (params.senderPhone) {
    lines.push(`📲 المحول منه: ${params.senderPhone}`);
  }
  lines.push(`🌐 المصدر: ${params.source}`);
  lines.push(`📌 الحالة: ${params.statusLabel}`);
  if (params.note) {
    lines.push(`📝 ملاحظة: ${params.note}`);
  }
  return lines.join('\n');
}
