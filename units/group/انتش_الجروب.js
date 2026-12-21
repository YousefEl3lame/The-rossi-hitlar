
module.exports = {
  id: 'group.انتش_الجروب',
  category: 'group',

  triggers: {
    ar: ['انتش_الجروب'],
    en: ['clear_members']
  },

  access: {
    scope: 'group',
    role: 'admin',
    botAdmin: true,
    cooldown: 30
  },

  async execute(ctx) {
    try {
      if (!ctx.chat?.endsWith('@g.us')) {
        return ctx.reply('❌ الأمر ده خاص بالجروبات فقط.');
      }

      if (!ctx.isAdmin && !ctx.isOwner) {
        return ctx.reply('❌ الأمر ده للمشرفين فقط.');
      }

      const metadata = await ctx.sock.groupMetadata(ctx.chat);
      const participants = metadata.participants || [];

      const botId = ctx.sock.user?.id?.split(':')[0]?.split('@')[0];

      const targets = participants
        .filter(p => {
          const jid = (p.id || '').split(':')[0];
          const number = jid.split('@')[0];

          // استثناء المشرفين والبوت
          if (p.admin) return false;
          if (number === botId) return false;

          return true;
        })
        .map(p => p.id);

      if (!targets.length) {
        return ctx.reply('✅ مفيش أعضاء عاديين للطرد.');
      }

      let removed = 0;
      let failed = 0;

      // الطرد على دفعات لتقليل أخطاء واتساب
      for (let i = 0; i < targets.length; i += 5) {
        const batch = targets.slice(i, i + 5);

        try {
          await ctx.sock.groupParticipantsUpdate(
            ctx.chat,
            batch,
            'remove'
          );
          removed += batch.length;
        } catch (error) {
          failed += batch.length;
        }

        if (i + 5 < targets.length) {
          await new Promise(resolve => setTimeout(resolve, 1500));
        }
      }

      ctx.kernel?.caches?.groups?.del(ctx.chat);

      return ctx.reply(
        `⚡ *𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹*\n\n` +
        `✅ تم إرسال طلبات الطرد لـ ${removed} عضو.\n` +
        `❌ فشل: ${failed}\n` +
        `👑 المشرفون لم يتم استهدافهم.`
      );

    } catch (error) {
      console.error('[انتش_الجروب]', error);
      return ctx.reply('❌ حصل خطأ أثناء تنفيذ الأمر.');
    }
  }
};
