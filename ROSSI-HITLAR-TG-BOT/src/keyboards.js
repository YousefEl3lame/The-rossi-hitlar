const { Markup } = require('telegraf');

function mainKeyboard(isAdmin = false) {
  const rows = [
    [Markup.button.callback('👤 حسابي', 'sub_status')],
    [Markup.button.callback('📱 أرقام واتساب', 'panel'), Markup.button.callback('➕ ربط رقم', 'link_number')],
    [Markup.button.callback('🗑 إدارة الجلسات', 'delete_session')],
    [Markup.button.callback('💳 الاشتراك والخطط', 'plans'), Markup.button.callback('⚡ اشترك الآن', 'buy_pro')]
  ];
  if (isAdmin) rows.push([Markup.button.callback('👑 لوحة المطور', 'admin_panel')]);
  return Markup.inlineKeyboard(rows);
}

function walletsKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🔴 فودافون كاش', 'wallet:فودافون كاش')],
    [Markup.button.callback('🟠 أورانج كاش', 'wallet:أورانج كاش')],
    [Markup.button.callback('🔵 اتصالات كاش', 'wallet:اتصالات كاش')],
    [Markup.button.callback('🟣 وي باي', 'wallet:وي باي')],
    [Markup.button.callback('↩️ رجوع', 'back_main')]
  ]);
}

module.exports = { mainKeyboard, walletsKeyboard };
