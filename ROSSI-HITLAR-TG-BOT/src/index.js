const fs = require('fs');
const { Telegraf, Markup } = require('telegraf');
const config = require('./config');
const store = require('./store');
const { mainKeyboard, walletsKeyboard } = require('./keyboards');
const { registerPaymentReview } = require('./payment-review');

if (!config.botToken) {
  console.error('BOT_TOKEN is missing in .env');
  process.exit(1);
}

const bot = new Telegraf(config.botToken);
let cachedStartVideo = null;

function normalizeWhatsappPhone(raw) {
  let digits = String(raw || '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '');
  if (/^01[0125]\d{8}$/.test(digits)) digits = '2' + digits;
  return /^\d{10,15}$/.test(digits) ? digits : null;
}

async function requestWhatsappPairing(ctx, rawPhone) {
  if (!config.backendUrl || !config.installerSecret) {
    return ctx.reply('⚠️ ربط الأرقام يحتاج ضبط ROSSI_BACKEND_URL و TELEGRAM_INSTALLER_SECRET في إعدادات الاستضافة.');
  }

  const phone = normalizeWhatsappPhone(rawPhone);
  if (!phone) return ctx.reply('❌ رقم واتساب غير صحيح. أرسله بكود الدولة، مثال: 201012345678.');

  const account = store.getUser(ctx.from.id);
  const plan = store.getPlanConfig(ctx.from.id);
  if (!account.numbers.includes(phone) && account.numbers.length >= plan.maxNumbers) {
    return ctx.reply('⚠️ وصلت للحد الأقصى لخطتك (' + plan.maxNumbers + ' أرقام). احذف جلسة قديمة أو رقِّ اشتراكك لإضافة رقم جديد.');
  }

  await ctx.reply('⏳ جاري الاتصال بخدمة ROSSI واستخراج كود الربط...');
  try {
    const response = await fetch(config.backendUrl + '/api/telegram/installer/pairing', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Installer-Secret': config.installerSecret
      },
      body: JSON.stringify({
        telegramId: String(ctx.from.id),
        username: ctx.from.username || '',
        firstName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
        phone
      }),
      signal: AbortSignal.timeout(60_000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'تعذر بدء الربط.');

    if (result.alreadyConnected) {
      const number = result.phone || phone;
      const user = store.getUser(ctx.from.id);
      if (!user.numbers.includes(number)) user.numbers.push(number);
      store.save();
      return ctx.reply('✅ الرقم +' + number + ' مربوط بالفعل ويعمل على ROSSI & HITLAR.');
    }

    if (result.pairingCode) {
      const rawCode = String(result.pairingCode).replace(/[^A-Z0-9]/gi, '');
      const user = store.getUser(ctx.from.id);
      if (!user.numbers.includes(phone)) user.numbers.push(phone);
      store.save();
      return ctx.reply(
        '🔑 <b>كود ربط واتساب</b>\n\n📱 الرقم: <code>+' + phone + '</code>\n🔐 الكود: <code>' +
          String(result.pairingCode).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') +
          '</code>\n\nافتح واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف، ثم أدخل الكود.',
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: '📋 نسخ كود الربط', copy_text: { text: rawCode } }]]
          }
        }
      );
    }

    return ctx.reply('⏳ طلب الربط ما زال قيد التجهيز. أعد إرسال نفس الرقم بعد لحظات للحصول على الكود.');
  } catch (error) {
    console.error('[PAIRING] Request failed:', error.message);
    return ctx.reply('❌ ' + (error.message || 'تعذر استخراج كود الربط حالياً.'));
  }
}

function isAdmin(ctx) {
  return config.adminIds.includes(ctx.from?.id);
}

function homeText(ctx) {
  const user = store.getUser(ctx.from.id);
  const plan = store.getPlanConfig(ctx.from.id);
  const used = plan.dailyCommands === Infinity ? 'غير محدود' : user.dailyUsage.count + '/' + plan.dailyCommands;
  const expires = user.expiresAt ? new Date(user.expiresAt).toLocaleDateString('ar-EG') : 'دائم / مجاني';
  return [
    '✦ *' + config.brandName + '* ✦',
    'كل إعداداتك من مكان واحد — @' + (ctx.from.username || ctx.from.id),
    '',
    '“ أرقامك، إعداداتك، واشتراكك — كل شيء من مكان واحد. ”',
    '',
    '┏━━━━━━━━━━━━━━┓',
    '┃ *الاشتراك:* ' + plan.label,
    '┃ *الأرقام:* ' + user.numbers.length + '/' + plan.maxNumbers,
    '┃ *الوضع:* ' + (plan.id === 'pro' ? 'PRO' : 'عام (مجاني)'),
    '┃ *الحالة:* Online',
    '┗━━━━━━━━━━━━━━┛',
    '',
    '⌃ *الجلسة والربط*',
    '⌄ *الاشتراك والدفع*'
  ].join('\n');
}

async function sendHome(ctx, edit = false) {
  const text = homeText(ctx);
  const extra = { parse_mode: 'Markdown', ...mainKeyboard(isAdmin(ctx)) };

  // Telegram cannot edit a message into a video. When returning to the home
  // screen from an inline button, keep the current message and show the menu.
  if (edit) {
    return ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
  }

  // Send the local MP4 first so /start does not wait for a remote download.
  // The welcome text, buttons and video are delivered together as one Telegram message.
  if (config.startVideoPath && fs.existsSync(config.startVideoPath)) {
    try {
      return await ctx.replyWithVideo(
        { source: config.startVideoPath, filename: 'banner.mp4' },
        { caption: text, supports_streaming: true, ...extra }
      );
    } catch (error) {
      console.error('[START] Local video banner send failed:', error.message);
    }
  }

  // If the service image does not contain the local asset, download the public MP4
  // with a bounded timeout and keep it cached for later /start requests.
  if (config.startVideoUrl) {
    try {
      if (!cachedStartVideo) {
        const response = await fetch(config.startVideoUrl, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new Error('Video download HTTP ' + response.status);
        cachedStartVideo = Buffer.from(await response.arrayBuffer());
        if (!cachedStartVideo.length) throw new Error('Downloaded video is empty');
      }
      return await ctx.replyWithVideo(
        { source: cachedStartVideo, filename: 'banner.mp4' },
        { caption: text, supports_streaming: true, ...extra }
      );
    } catch (error) {
      cachedStartVideo = null;
      console.error('[START] Remote video banner send failed:', error.message);
    }
  }

  if (config.startMediaPath && fs.existsSync(config.startMediaPath)) {
    try {
      return await ctx.replyWithPhoto({ source: config.startMediaPath }, { caption: text, ...extra });
    } catch (error) {
      console.error('[START] Fallback photo send failed:', error.message);
    }
  }

  return ctx.reply(text, extra);
}

bot.start(async (ctx) => {
  const check = store.consumeCommand(ctx.from.id);
  if (!check.allowed) return ctx.reply('⚠️ انتهى حد الأوامر اليومي. اشترك في PRO لأوامر غير محدودة.');
  return sendHome(ctx);
});

bot.action('admin_panel', async (ctx) => {
  if (!isAdmin(ctx)) return ctx.answerCbQuery('غير مسموح', { show_alert: true });
  await ctx.answerCbQuery();
  const users = Object.keys(store.db.users || {}).length;
  const payments = Object.values(store.db.payments || {});
  const pending = payments.filter((payment) => payment.status === 'pending_review');
  const paid = payments.filter((payment) => payment.status === 'paid');
  const total = payments.reduce((sum, payment) => sum + Number(payment.amountEgp || 0), 0);
  return ctx.reply([
    '⚙️ *لوحة إدارة ' + config.brandName + '*',
    '',
    '👥 المستخدمون: ' + users,
    '🧾 طلبات الدفع المعلقة: ' + pending.length,
    '✅ عمليات الدفع المقبولة: ' + paid.length,
    '💰 إجمالي قيمة الطلبات: ' + total + ' جنيه',
    '',
    pending.length ? 'راجع صور الإيصالات المرسلة إليك للموافقة أو الرفض.' : 'لا توجد طلبات دفع معلقة حالياً.'
  ].join('\n'), { parse_mode: 'Markdown' });
});

bot.action('noop', (ctx) => ctx.answerCbQuery());
bot.action('back_main', (ctx) => sendHome(ctx, true));

bot.action('plans', (ctx) => ctx.reply(
  '📋 *خطط ' + config.brandName + '*\n• Free: 3 أرقام + 80 أمر يومياً.\n• PRO: 10 أرقام + أوامر غير محدودة لمدة 30 يوماً مقابل 50 جنيه.',
  { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('⚡ اشترك الآن', 'buy_pro')]]) }
));

bot.action('sub_status', (ctx) => {
  const user = store.getUser(ctx.from.id);
  const plan = store.getPlanConfig(ctx.from.id);
  return ctx.reply([
    '💳 *حالة اشتراكك*',
    '• الخطة: ' + plan.label,
    '• الأرقام: ' + user.numbers.length + '/' + plan.maxNumbers,
    '• أوامر اليوم: ' + (plan.dailyCommands === Infinity ? 'غير محدود' : user.dailyUsage.count + '/' + plan.dailyCommands),
    '• الانتهاء: ' + (user.expiresAt ? new Date(user.expiresAt).toLocaleDateString('ar-EG') : '—')
  ].join('\n'), { parse_mode: 'Markdown' });
});

bot.action('buy_pro', (ctx) => ctx.reply(
  '💳 *طلب اشتراك PRO*\nالمبلغ: 50 جنيه\nاختر المحفظة التي ستحول منها، ثم أرسل رقم المحفظة وصورة الإيصال. التفعيل بعد مراجعة الإدارة.',
  { parse_mode: 'Markdown', ...walletsKeyboard() }
));

bot.action(/^wallet:(.+)$/, (ctx) => {
  const user = store.getUser(ctx.from.id);
  user.pendingFlow = { step: 'await_wallet_phone', wallet: ctx.match[1] };
  store.save();
  return ctx.reply('📱 اكتب رقم المحفظة التي ستحول منها:');
});

bot.action('admin_withdraw', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('غير مسموح', { show_alert: true });
  }
  await ctx.answerCbQuery();
  return ctx.reply('💸 محفظة السحب المحددة للإدارة:\n' + config.withdrawWallet);
});

bot.action('link_number', async (ctx) => {
  await ctx.answerCbQuery();
  const user = store.getUser(ctx.from.id);
  user.pendingFlow = { step: 'await_whatsapp_number' };
  store.save();
  return ctx.reply('🔑 ابعت رقم واتساب اللي عايز تربطه مع كود الدولة.\nمثال مصر: 201012345678 أو 01012345678');
});
bot.action('delete_session', (ctx) => {
  const user = store.getUser(ctx.from.id);
  user.numbers = [];
  store.save();
  return ctx.reply('تم مسح قائمة الأرقام المسجلة من حسابك.');
});
bot.action('panel', (ctx) => {
  const user = store.getUser(ctx.from.id);
  return ctx.reply(user.numbers.length ? user.numbers.join('\n') : 'لا توجد أرقام مسجلة.');
});

bot.on('text', async (ctx, next) => {
  const text = ctx.message.text.trim();
  if (text.startsWith('/')) return next();
  const user = store.getUser(ctx.from.id);
  if (user.pendingFlow?.step === 'await_whatsapp_number') {
    user.pendingFlow = null;
    store.save();
    return requestWhatsappPairing(ctx, text);
  }
  if (user.pendingFlow?.step === 'await_wallet_phone') {
    const phone = text.replace(/\D/g, '');
    if (!/^\d{10,15}$/.test(phone)) return ctx.reply('❌ اكتب رقم محفظة صحيح.');
    user.pendingFlow = { step: 'await_receipt', wallet: user.pendingFlow.wallet, phone };
    store.save();
    return ctx.reply('📸 ابعت صورة Screenshot واضحة لإيصال التحويل هنا. يمكنك إضافة رقم مرجع العملية في وصف الصورة.');
  }
  return next();
});

registerPaymentReview(bot);

bot.launch().then(() => {
  console.log(config.brandName + ' Telegram bot is running.');
}).catch((error) => {
  console.error('Failed to launch Telegram bot:', error);
  process.exit(1);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
