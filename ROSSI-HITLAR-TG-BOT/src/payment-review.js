const { Markup } = require('telegraf');
const config = require('./config');
const backend = require('./backend');

function registerPaymentReview(bot) {
  bot.on('photo', async (ctx, next) => {
    const user = require('./store').getUser(ctx.from.id);
    if (user.pendingFlow?.step !== 'await_receipt') return next();

    const pending = user.pendingFlow;
    try {
      const result = await backend.submitPaymentProof(ctx, {
        paymentMethod: pending.wallet,
        senderPhone: pending.phone
      });
      user.pendingFlow = null;
      require('./store').save();
      await ctx.reply(
        'وصل الإيصال ✅\nرقم الطلب: ' + result.payment.orderCode +
        '\nالمبلغ: ' + result.payment.amountEgp + ' جنيه\nتم تسجيله في حسابك المشترك، والتفعيل بعد مراجعة الإدارة.'
      );

      const photo = ctx.message.photo[ctx.message.photo.length - 1];
      const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || 'بدون اسم';
      const caption = [
        '🧾 طلب مراجعة دفع جديد',
        'الاسم: ' + name,
        'اليوزر: ' + (ctx.from.username ? '@' + ctx.from.username : 'لا يوجد يوزر'),
        'Telegram ID: ' + ctx.from.id,
        'المحفظة المُحوِّل منها: ' + pending.wallet,
        'رقم المحفظة: ' + pending.phone,
        'المبلغ: ' + result.payment.amountEgp + ' جنيه',
        'المرجع: ' + result.payment.orderCode
      ].join('\n');

      for (const adminId of config.adminIds) {
        try {
          await bot.telegram.sendPhoto(adminId, photo.file_id, {
            caption,
            reply_markup: Markup.inlineKeyboard([[
              Markup.button.callback('✅ قبول الدفع', 'payment_approve:' + result.payment.id),
              Markup.button.callback('❌ رفض الدفع', 'payment_reject:' + result.payment.id)
            ]]).reply_markup
          });
        } catch (error) {
          console.error('Receipt forwarding failed for admin ' + adminId + ':', error.message);
        }
      }
    } catch (error) {
      console.error('[PAYMENT] Shared backend submission failed:', error.message);
      return ctx.reply('❌ ' + error.message + '\nلم يتم تسجيل الإيصال؛ حاول مرة أخرى.');
    }
  });

  bot.action(/^payment_approve:(.+)$/, async (ctx) => {
    if (!config.adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('غير مسموح', { show_alert: true });
    try {
      const result = await backend.decidePayment(ctx, 'approve', ctx.match[1]);
      await ctx.answerCbQuery('تم قبول الدفع');
      await ctx.editMessageCaption((ctx.callbackQuery.message.caption || '') + '\n\n✅ ' + result.message, {
        reply_markup: Markup.inlineKeyboard([]).reply_markup
      });
    } catch (error) {
      await ctx.answerCbQuery(error.message || 'تعذر قبول الدفع', { show_alert: true });
    }
  });

  bot.action(/^payment_reject:(.+)$/, async (ctx) => {
    if (!config.adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('غير مسموح', { show_alert: true });
    try {
      const result = await backend.decidePayment(ctx, 'reject', ctx.match[1]);
      await ctx.answerCbQuery('تم رفض الدفع');
      await ctx.editMessageCaption((ctx.callbackQuery.message.caption || '') + '\n\n❌ ' + result.message, {
        reply_markup: Markup.inlineKeyboard([]).reply_markup
      });
    } catch (error) {
      await ctx.answerCbQuery(error.message || 'تعذر رفض الدفع', { show_alert: true });
    }
  });
}
module.exports = { registerPaymentReview };
