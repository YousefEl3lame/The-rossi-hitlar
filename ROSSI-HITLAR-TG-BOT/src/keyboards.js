const { Markup } = require('telegraf');
const config = require('./config');

function mainKeyboard(isAdmin = false) {
  const rows = [
    [Markup.button.callback('الجلسة', 'noop')],
    [Markup.button.callback('➕ ربط رقم جديد', 'link_number')],
    [Markup.button.callback('⚙️ لوحة التحكم', 'panel'), Markup.button.callback('🗑 حذف الجلسة', 'delete_session')],
    [Markup.button.callback('الاشتراك والدفع', 'noop')],
    [Markup.button.callback('⚡ اشترك الآن (50 ج.م)', 'buy_pro')],
    [Markup.button.callback('💳 حالة اشتراكي', 'sub_status'), Markup.button.callback('📋 الخطط', 'plans')]
  ];
  if (isAdmin) rows.push([Markup.button.callback('💸 سحب إلى ' + config.withdrawWallet, 'admin_withdraw')]);
  return Markup.inlineKeyboard(rows);
}
function walletsKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('أورانج كاش', 'wallet:أورانج كاش'), Markup.button.callback('فودافون كاش', 'wallet:فودافون كاش')],
    [Markup.button.callback('وي باي', 'wallet:وي باي'), Markup.button.callback('اتصالات كاش', 'wallet:اتصالات كاش')],
    [Markup.button.callback('↩️ رجوع', 'back_main')]
  ]);
}
module.exports = { mainKeyboard, walletsKeyboard };
