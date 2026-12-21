module.exports = {
  id: 'group.number',
  category: 'group',

  description: {
    ar: 'معرفة رقم عضو وإرساله في الخاص',
    en: 'Get a member number privately'
  },

  triggers: {
    ar: ['رقمه'],
    en: ['number']
  },

  access: {
    scope: 'all',
    role: 'user',
    cooldown: 3
  },

  async execute(ctx) {
    try {
      const input = String(ctx.args?.[0] || '').trim();

      // تحديد الشخص من المنشن أو الرد أو الرقم المكتوب
      let target = ctx.resolveTarget?.();

      if (!target && input) {
        const digits = input.replace(/\\D/g, '');

        if (digits.length >= 7) {
          target = {
            jid: `${digits}@s.whatsapp.net`,
            number: digits
          };
        }
      }

      if (!target?.jid) {
        return ctx.reply(
          '❌ استخدم الأمر بمنشن الشخص أو الرد على رسالته أو كتابة رقمه.'
        );
      }

      const number = String(
        target.number || target.jid.split('@')[0].split(':')[0]
      ).replace(/\\D/g, '');

      if (!number) {
        return ctx.reply('❌ لم أستطع استخراج رقم الشخص.');
      }

      const report =
        `𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𓆪\\n\\n` +
        `📱 رقم واتساب:\\n+${number}\\n\\n` +
        `🆔 JID:\\n${target.jid}`;

      // إرسال التقرير إلى صاحب الأمر
      await ctx.sock.sendMessage(ctx.sender, {
        text: report
      });

      // تأكيد داخل الجروب فقط
      if (ctx.chat?.endsWith('@g.us')) {
        return ctx.reply('✅ تم إرسال التقرير خاص.');
      }
    } catch (error) {
      console.error('[رقمه ERROR]', error);
      return ctx.reply(
        '❌ تعذر إرسال التقرير. تأكد أن البوت يستطيع مراسلتك في الخاص.'
      );
    }
  }
};
