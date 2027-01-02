const { Markup } = require('telegraf');
const store = require('./store');
const config = require('./config');

function registerPaymentReview(bot) {
  bot.on('photo', async (ctx, next) => {
    const user = store.getUser(ctx.from.id);
    if (user.pendingFlow?.step !== 'await_receipt') return next();
    const photo = ctx.message.photo[ctx.message.photo.length - 1];
    const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || 'بدون اسم';
    const ref = 'RH-' + Date.now() + '-' + ctx.from.id;
    const payment = {
      ref, userId: ctx.from.id, name,
      username: ctx.from.username ? '@' + ctx.from.username : 'لا يوجد يوزر',
      wallet: user.pendingFlow.wallet, phone: user.pendingFlow.phone,
      amountEgp: config.plans.pro.priceEgp, fileId: photo.file_id,
      note: ctx.message.caption || '', status: 'pending_review', createdAt: Date.now()
    };
    store.db.payments[ref] = payment;
    user.pendingFlow = null;
    store.save();
    await ctx.reply('وصل الإيصال ✅ تم إرساله للإدارة للمراجعة. الاشتراك لن يتفعل إلا بعد الموافقة.');
    if (!config.adminIds.length) return ctx.reply('تنبيه: لم يتم ضبط ADMIN_IDS، لذلك لم تصل الصورة لأي أدمن.');
    const caption = [
      '🧾 طلب مراجعة دفع جديد',
      'الاسم: ' + payment.name,
      'اليوزر: ' + payment.username,
      'Telegram ID: ' + payment.userId,
      'المحفظة: ' + payment.wallet,
      'رقم المحفظة: ' + payment.phone,
      'المبلغ: ' + payment.amountEgp + ' جنيه',
      'المرجع: ' + ref,
      payment.note ? 'ملاحظة: ' + payment.note : ''
    ].filter(Boolean).join('\n');
    for (const adminId of config.adminIds) {
      try {
        await bot.telegram.sendPhoto(adminId, photo.file_id, {
          caption,
          reply_markup: Markup.inlineKeyboard([[
            Markup.button.callback('✅ قبول الدفع', 'payment_approve:' + ref),
            Markup.button.callback('❌ رفض الدفع', 'payment_reject:' + ref)
          ]]).reply_markup
        });
      } catch (error) {
        console.error('Receipt forwarding failed for admin ' + adminId + ':', error.message);
      }
    }
  });

  bot.action(/^payment_approve:(.+)$/, async (ctx) => {
    if (!config.adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('غير مسموح', { show_alert: true });
    const ref = ctx.match[1];
    const payment = store.db.payments[ref];
    if (!payment || payment.status !== 'pending_review') return ctx.answerCbQuery('تمت مراجعة الطلب بالفعل أو غير موجود', { show_alert: true });
    store.activatePro(payment.userId, ref);
    await ctx.answerCbQuery('تم قبول الإيصال');
    await ctx.editMessageCaption((ctx.callbackQuery.message.caption || '') + '\n\n✅ تمت الموافقة بواسطة: ' + ctx.from.id, { reply_markup: Markup.inlineKeyboard([]).reply_markup });
    await bot.telegram.sendMessage(payment.userId, '✅ تمت الموافقة على إيصالك وتفعيل ROSSI & HITLAR PRO لمدة 30 يومًا.');
  });

  bot.action(/^payment_reject:(.+)$/, async (ctx) => {
    if (!config.adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('غير مسموح', { show_alert: true });
    const ref = ctx.match[1];
    const payment = store.db.payments[ref];
    if (!payment || payment.status !== 'pending_review') return ctx.answerCbQuery('تمت مراجعة الطلب بالفعل أو غير موجود', { show_alert: true });
    payment.status = 'rejected';
    payment.reviewedAt = Date.now();
    payment.reviewedBy = ctx.from.id;
    store.save();
    await ctx.answerCbQuery('تم رفض الإيصال');
    await ctx.editMessageCaption((ctx.callbackQuery.message.caption || '') + '\n\n❌ تم الرفض بواسطة: ' + ctx.from.id, { reply_markup: Markup.inlineKeyboard([]).reply_markup });
    await bot.telegram.sendMessage(payment.userId, '❌ لم تتم الموافقة على إيصال الدفع. تواصل مع الإدارة إذا كنت تعتقد أن هناك خطأ.');
  });
}
module.exports = { registerPaymentReview };
