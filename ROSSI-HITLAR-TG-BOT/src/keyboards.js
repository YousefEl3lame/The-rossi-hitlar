const { Markup } = require('telegraf');
const config = require('./config');

function mainKeyboard(isAdmin = false) {
  const rows = [
    [Markup.button.callback('⌃  الجلسة والربط  ⛨', 'noop')],
    [Markup.button.callback('الجلسة', 'noop')],
    [Markup.button.callback('⇄  ربط رقم جديد', 'link_number')],
    [Markup.button.callback('⌫  حذف الجلسة', 'delete_session'), Markup.button.callback('⬡  أرقامي', 'panel')],
    [Markup.button.callback('⌄  الاشتراك والدفع  ◈', 'noop')],
    [Markup.button.callback('التفعيل', 'noop')],
    [Markup.button.callback('♟  اشترك الآن', 'buy_pro')],
    [Markup.button.callback('الخطط ◈', 'plans'), Markup.button.callback('حالة اشتراكي ◉', 'sub_status')]
  ];
  if (isAdmin) {
    rows.push([Markup.button.callback('⚙️ لوحة الأدمن', 'admin_panel')]);
    rows.push([Markup.button.callback('💸 سحب إلى ' + config.withdrawWallet, 'admin_withdraw')]);
  }
  return Markup.inlineKeyboard(rows);
}

function walletsKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('فودافون كاش', 'wallet:فودافون كاش'), Markup.button.callback('أورانج كاش', 'wallet:أورانج كاش')],
    [Markup.button.callback('اتصالات كاش', 'wallet:اتصالات كاش'), Markup.button.callback('وي باي', 'wallet:وي باي')],
    [Markup.button.callback('محفظة أخرى', 'wallet:محفظة أخرى')],
    [Markup.button.callback('↩️ رجوع', 'back_main')]
  ]);
}
module.exports = { mainKeyboard, walletsKeyboard };
