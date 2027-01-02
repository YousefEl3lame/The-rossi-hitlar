const { Markup } = require('telegraf');
const store = require('./store');
const config = require('./config');

function userLabel(from) {
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'بدون اسم';
  const username = from.username ? '@' + from.username : 'لا يوجد يوزر';
  return { name, username };
}

function registerPaymentReview(bot) {
  bot.on('photo', async (ctx, next) => {
    const user = store.getUser(ctx.from.id);
    if (user.pendingFlow?.step !== 'await_receipt') return next();

    const receipt = ctx.message.photo[ctx.message.photo.length - 1];
    const caption = ctx.message.caption || '';
    const { name, username } = userLabel(ctx.from);
    const ref = 'RH-' + Date.now() + '-' + ctx.from.id;

    store.db.payments[ref] = {
      ref,
      userId: ctx.from.id,
      name,
      username,
      wallet: user.pendingFlow.wallet,
      phone: user.pendingFlow.phone,
      amountEgp: config.plans.pro.priceEgp,
      fileId: receipt.file_id,
      caption,
      status: 'pending_review',
      createdAt: Date.now()
    };
    user.pendingFlow = null;
    store.save();

    await ctx.reply('وصلت صورة الإيصال، وهي الآن قيد مراجعة الأدمن. لن يتفعل الاشتراك إلا بعد الموافقة.');
    const adminIds = config.adminIds;
    if (!adminIds.length) {
      await ctx.reply('تعذر إرسال الإيصال للمراجعة لأن ADMIN_IDS غير مضبوط في إعدادات البوت.');
      return;
    }

    const details = [
      '🧾 طلب مراجعة دفع جديد',
      'الاسم: ' + name,
      'اليوزر: ' + username,
      'Telegram ID: ' + ctx.from.id,
      'المحفظة: ' + store.db.payments[ref].wallet,
      'رقم المحفظة: ' + store.db.payments[ref].phone,
      'المبلغ: ' + config.plans.pro.priceEgp + ' جنيه',
      'المرجع: ' + ref,
      caption ? 'ملاحظة المستخدم: ' + caption : ''
    ].filter(Boolean).join('\n');

    for (const adminId of adminIds) {
      try {
        await bot.telegram.sendPhoto(adminId, receipt.file_id, {
          caption: details,
          reply_markup: Markup.inlineKeyboard([
            [
              Markup.button.callback('✅ قبول الدفع', 'payment_approve:' + ref),
              Markup.button.callback('❌ رفض الدفع', 'payment_reject:' + ref)
            ]
          ]).reply_markup
        });
      } catch (error) {
        console.error('Failed to forward receipt to admin', adminId, error.message);
      }
    }
  });

  bot.action(/^payment_approve:(.+)$/, async (ctx) => {
    if (!config.adminIds.includes(ctx.from.id)) {
      return ctx.answerCbQuery('غير مسموح', { show_alert: true });
    }
    const ref = ctx.match[1];
    const payment = store.db.payments[ref];
    if (!payment || payment.status !== 'pending_review') {
      return ctx.answerCbQuery('الطلب غير متاح أو تمت مراجعته بالفعل', { show_alert: true });
    }
    store.activatePro(payment.userId, ref);
    await ctx.answerCbQuery('تم قبول الطلب');
    await ctx.editMessageCaption((ctx.callbackQuery.message.caption || '') + '\n\n✅ تمت الموافقة بواسطة ' + ctx.from.id, {
      reply_markup: Markup.inlineKeyboard([])
    });
    await bot.telegram.sendMessage(payment.userId, '✅ تمت الموافقة على إيصالك وتفعيل باقة ROSSI & HITLAR PRO لمدة 30 يومًا.');
  });

  bot.action(/^payment_reject:(.+)$/, async (ctx) => {
    if (!config.adminIds.includes(ctx.from.id)) {
      return ctx.answerCbQuery('غير مسموح', { show_alert: true });
    }
    const ref = ctx.match[1];
    const payment = store.db.payments[ref];
    if (!payment || payment.status !== 'pending_review') {
      return ctx.answerCbQuery('الطلب غير متاح أو تمت مراجعته بالفعل', { show_alert: true });
    }
    payment.status = 'rejected';
    payment.reviewedAt = Date.now();
    payment.reviewedBy = ctx.from.id;
    store.save();
    await ctx.answerCbQuery('تم رفض الطلب');
    await ctx.editMessageCaption((ctx.callbackQuery.message.caption || '') + '\n\n❌ تم رفض الطلب بواسطة ' + ctx.from.id, {
      reply_markup: Markup.inlineKeyboard([])
    });
    await bot.telegram.sendMessage(payment.userId, '❌ لم تتم الموافقة على إيصال الدفع. تواصل مع الإدارة إذا كنت تعتقد أن هناك خطأ.');
  });
}

module.exports = { registerPaymentReview };
