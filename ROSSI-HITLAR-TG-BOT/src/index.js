const fs = require('fs');
const { Telegraf, Markup } = require('telegraf');
const config = require('./config');
const store = require('./store');
const { mainKeyboard, walletsKeyboard } = require('./keyboards');
const { registerPaymentReview } = require('./payment-review');
const backend = require('./backend');

if (!config.botToken) {
  console.error('BOT_TOKEN is missing in .env');
  process.exit(1);
}

const bot = new Telegraf(config.botToken);
let cachedStartVideoFileId = null;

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

  let account;
  try {
    account = await backend.getAccount(ctx);
  } catch (error) {
    return ctx.reply('❌ تعذر قراءة اشتراكك من السيرفر الرئيسي: ' + error.message);
  }
  const existingPhone = account.sessions.some((session) =>
    session.connected_phone === phone || session.pairing_phone === phone
  );
  if (!existingPhone && account.quota.sessionsTotal >= account.quota.maxSessions) {
    return ctx.reply('⚠️ وصلت للحد الأقصى لخطتك (' + account.quota.maxSessions + ' أرقام). احذف جلسة من لوحة الموقع أو رقِّ اشتراكك.');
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
      return ctx.reply('✅ الرقم +' + number + ' مربوط بالفعل ويعمل على ROSSI & HITLAR.');
    }

    if (result.pairingCode) {
      const rawCode = String(result.pairingCode).replace(/[^A-Z0-9]/gi, '');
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

function subscriptionKeyboard() {
  const rows = config.requiredChannels.map((channel) => [
    Markup.button.url(channel.title, channel.url)
  ]);
  rows.push([Markup.button.callback('✅ تحققت من الاشتراك', 'force_sub_check')]);
  return Markup.inlineKeyboard(rows);
}

async function checkRequiredSubscriptions(ctx) {
  if (!config.privateRequiredChannelId) {
    return { ready: false, setupMissing: true, missing: [] };
  }
  const channels = config.requiredChannels.map((channel) => ({
    title: channel.title,
    chatId: channel.chatId
  })).concat([{
    title: 'القناة الخاصة',
    chatId: config.privateRequiredChannelId
  }]);

  const missing = [];
  for (const channel of channels) {
    try {
      const member = await ctx.telegram.getChatMember(channel.chatId, ctx.from.id);
      const active = ['creator', 'administrator', 'member'].includes(member.status) ||
        (member.status === 'restricted' && member.is_member === true);
      if (!active) missing.push(channel);
    } catch (error) {
      console.error('[FORCE-SUB] Membership check failed for', channel.title, error.message);
      return { ready: false, checkError: true, missing: [channel] };
    }
  }
  return { ready: missing.length === 0, missing };
}

async function enforceRequiredSubscriptions(ctx, next) {
  const action = ctx.callbackQuery?.data;
  if (action === 'force_sub_check') {
    await ctx.answerCbQuery('جاري التحقق...');
    const result = await checkRequiredSubscriptions(ctx);
    if (result.ready) return sendHome(ctx);
    const message = result.setupMissing
      ? '⚠️ الاشتراك الإجباري لم يكتمل إعداده. أرسل للمطور معرّف القناة الخاصة (Chat ID) بعد إضافة البوت إليها كمشرف.'
      : result.checkError
        ? '❌ تعذر التحقق من إحدى القنوات. تأكد أن البوت مشرف فيها ثم حاول مجددًا.'
        : '❌ لم يكتمل اشتراكك في كل القنوات المطلوبة. اشترك ثم اضغط تحقق.';
    return ctx.reply(message, subscriptionKeyboard());
  }

  const result = await checkRequiredSubscriptions(ctx);
  if (result.ready) return next();

  const message = result.setupMissing
    ? '⚠️ الاشتراك الإجباري قيد الإعداد. يجب ضبط معرّف القناة الخاصة وإضافة البوت إليها كمشرف.'
    : result.checkError
      ? '❌ لا أستطيع التحقق من الاشتراك حاليًا. تأكد أن البوت مشرف في القنوات المطلوبة.'
      : '🔒 لازم تشترك في كل قنوات ROSSI & HITLAR قبل استخدام البوت.';
  return ctx.reply(message, subscriptionKeyboard());
}

async function homeText(ctx) {
  const account = await backend.getAccount(ctx);
  const user = account.user;
  const quota = account.quota;
  const expires = user.vipExpiresAt ? new Date(user.vipExpiresAt).toLocaleDateString('ar-EG') : 'دائم / مجاني';
  return [
    '✦ *' + config.brandName + '* ✦',
    'كل إعداداتك من مكان واحد — @' + (ctx.from.username || ctx.from.id),
    '',
    '• الاشتراك: ' + (user.plan === 'vip' ? 'VIP' : 'Free'),
    '• الأرقام: ' + quota.sessionsTotal + '/' + quota.maxSessions,
    '• الانتهاء: ' + expires,
    '• الحالة: Online'
  ].join('\n');
}

async function sendHome(ctx, edit = false) {
  const extra = { parse_mode: 'Markdown', ...mainKeyboard(isAdmin(ctx)) };

  if (edit) {
    let text;
    try {
      text = await homeText(ctx);
    } catch (error) {
      text = '✦ *' + config.brandName + '* ✦\nتعذر تحميل بيانات حسابك من السيرفر الرئيسي.\n' + error.message;
    }
    return ctx.editMessageCaption(text, extra).catch(() => ctx.editMessageText(text, extra)).catch(() => ctx.reply(text, extra));
  }

  const displayName = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ') || 'صديقي';
  const safeDisplayName = displayName.replace(/([_*\[\]`])/g, '\\$1');
  const mention = ctx.from?.id ? '[' + safeDisplayName + '](tg://user?id=' + ctx.from.id + ')' : safeDisplayName;
  const instantCaption = [
    '✦ *' + config.brandName + '* ✦',
    'أهلاً ' + mention + ' 👋',
    '',
    'جاري تجهيز لوحة حسابك...'
  ].join('\n');

  // Upload the bundled local video immediately; do not wait for the website API
  // or a remote media download before answering /start.
  if (config.startVideoPath && fs.existsSync(config.startVideoPath)) {
    try {
      const media = cachedStartVideoFileId || { source: config.startVideoPath, filename: 'banner.mp4' };
      const sent = await ctx.replyWithVideo(media, {
        caption: instantCaption,
        supports_streaming: true,
        ...extra
      });
      if (!cachedStartVideoFileId && sent.video?.file_id) cachedStartVideoFileId = sent.video.file_id;

      // Refresh account details after the welcome video and menu are already visible.
      homeText(ctx).then((caption) => ctx.telegram.editMessageCaption(
        ctx.chat.id, sent.message_id, undefined, caption, extra
      )).catch((error) => {
        console.error('[START] Account caption refresh failed:', error.message);
      });
      return sent;
    } catch (error) {
      console.error('[START] Local video banner send failed:', error.message);
    }
  }

  // Never block /start on a remote video download.
  return ctx.reply(instantCaption, extra);
}

bot.use(enforceRequiredSubscriptions);

bot.start(async (ctx) => sendHome(ctx));

bot.command('web', async (ctx) => {
  try {
    const result = await backend.createWebLoginCode(ctx);
    return ctx.reply(
      '🌐 كود الدخول للموقع صالح لمدة 10 دقائق:\n\n' + result.code +
      '\n\nافتح الموقع ← تسجيل الدخول ← اختر «كود تيليجرام» وأدخل الكود.',
    );
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
});

bot.action('noop', (ctx) => ctx.answerCbQuery());
bot.action('back_main', (ctx) => sendHome(ctx, true));

bot.action('plans', async (ctx) => {
  try {
    const account = await backend.getAccount(ctx);
    return ctx.reply(
      '📋 *خطط ' + config.brandName + '*\n• Free: حسب حدود المنصة الحالية.\n• VIP: ' +
      account.pricing.vipPriceEgp + ' جنيه لمدة ' + account.pricing.vipDurationDays +
      ' يومًا، وحد الأرقام ' + account.quota.maxSessions + ' لحسابك الحالي.',
      { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('⚡ اشترك الآن', 'buy_pro')]]) }
    );
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
});

bot.action('sub_status', async (ctx) => {
  try {
    const account = await backend.getAccount(ctx);
    const q = account.quota;
    return ctx.reply([
      '💳 *حالة اشتراكك*',
      '• الخطة: ' + (account.user.plan === 'vip' ? 'VIP' : 'Free'),
      '• الأرقام: ' + q.sessionsTotal + '/' + q.maxSessions,
      '• الانتهاء: ' + (account.user.vipExpiresAt ? new Date(account.user.vipExpiresAt).toLocaleDateString('ar-EG') : '—'),
      account.pendingPayment ? '• طلب الدفع: ' + account.pendingPayment.order_code + ' (قيد المراجعة)' : ''
    ].filter(Boolean).join('\n'), { parse_mode: 'Markdown' });
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
});

bot.action('buy_pro', async (ctx) => {
  try {
    const account = await backend.getAccount(ctx);
    return ctx.reply(
      '💳 *طلب اشتراك VIP*\nالمبلغ: ' + account.pricing.vipPriceEgp + ' جنيه\nرقم الاستلام: ' +
      account.pricing.receiverNumber + '\nاختر المحفظة التي ستحول منها، ثم أرسل رقم المحفظة وصورة الإيصال. التفعيل بعد مراجعة الإدارة.',
      { parse_mode: 'Markdown', ...walletsKeyboard() }
    );
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
});

bot.action(/^wallet:(.+)$/, (ctx) => {
  const user = store.getUser(ctx.from.id);
  user.pendingFlow = { step: 'await_wallet_phone', wallet: ctx.match[1] };
  store.save();
  return ctx.reply('📱 اكتب رقم المحفظة التي ستحول منها:');
});

bot.action('admin_panel', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('غير مسموح', { show_alert: true });
  }
  await ctx.answerCbQuery();
  try {
    const summary = await backend.getAdminSummary(ctx);
    return ctx.reply([
      '👑 *لوحة إدارة ' + config.brandName + '*',
      '• معرف الأدمن: ' + ctx.from.id,
      '• طلبات الدفع المعلقة: ' + summary.payments.pending,
      '• عمليات الدفع المقبولة: ' + summary.payments.approved,
      '• الطلبات المرفوضة: ' + summary.payments.rejected,
      '• قيمة VIP: ' + summary.pricing.vipPriceEgp + ' جنيه / ' + summary.pricing.vipDurationDays + ' يوم',
      '• محفظة الاستلام: ' + summary.pricing.receiverNumber
    ].join('\n'), { parse_mode: 'Markdown' });
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
});

bot.action('link_number', async (ctx) => {
  await ctx.answerCbQuery();
  const user = store.getUser(ctx.from.id);
  user.pendingFlow = { step: 'await_whatsapp_number' };
  store.save();
  return ctx.reply('🔑 ابعت رقم واتساب اللي عايز تربطه مع كود الدولة.\nمثال مصر: 201012345678 أو 01012345678');
});
bot.action('delete_session', async (ctx) => {
  await ctx.answerCbQuery();
  try {
    const account = await backend.getAccount(ctx);
    if (!account.sessions.length) return ctx.reply('لا توجد جلسات واتساب في حسابك لحذفها.');
    const rows = account.sessions.map((session) => {
      const phone = session.connected_phone || session.pairing_phone || 'رقم غير محدد';
      return [Markup.button.callback('🗑 حذف +' + phone + ' (' + session.status + ')', 'delete_session:' + session.id)];
    });
    return ctx.reply('اختر جلسة واتساب التي تريد حذفها. الحذف سيزيل الجلسة من حسابك نهائيًا:', Markup.inlineKeyboard(rows));
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
});

bot.action(/^delete_session:(.+)$/, async (ctx) => {
  await ctx.answerCbQuery();
  try {
    const result = await backend.deleteSession(ctx, ctx.match[1]);
    await ctx.editMessageText('✅ ' + result.message).catch(() => ctx.reply('✅ ' + result.message));
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
});
bot.action('panel', async (ctx) => {
  try {
    const account = await backend.getAccount(ctx);
    const lines = account.sessions.map((s) => '• +' + (s.connected_phone || s.pairing_phone || 'رقم غير محدد') + ' — ' + s.status);
    return ctx.reply(lines.length ? lines.join('\n') : 'لا توجد أرقام مسجلة.');
  } catch (error) {
    return ctx.reply('❌ ' + error.message);
  }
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
