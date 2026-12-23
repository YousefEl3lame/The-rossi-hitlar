
module.exports = {
  id: 'group.zarf',
  category: 'group',

  triggers: {
    ar: ['زرف'],
    en: ['zarf']
  },

  access: {
    scope: 'group',
    role: 'admin',
    botAdmin: true,
    cooldown: 10
  },

  async execute(ctx) {
    try {
      const groupName = '𓆩 rossi&hitar 𓆪';

      const groupDescription = `𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑯𝒆𝒓𝒆 𓆪

𝑻𝒉𝒆 𝑫𝒂𝒓𝒌 𝑷𝒍𝒂𝒄𝒆...

انت هنا ليه؟
أكيد بتسأل ليه حصل كده...
عايز تنصب البوت؟
ولا عايز تفهم حصل ايه وتاخد حقك؟ 👇

𖤓 𝑰𝒏𝒔𝒕𝒂𝒍𝒍 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑩𝒐𝒕
↬ the-rossi-hitlar-production.up.railway.app

𖤓 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑪𝒉𝒂𝒏و𝒆𝒍
↬ https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336

𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑾𝒂𝒔 𝑯𝒆𝒓𝒆...`;

      const firstMessage = '𓆩 rossi&hitar 𓆪';

      const secondMessage = `𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑯𝒆𝒓𝒆 𓆪

𝑻𝒉𝒆 𝑫𝒂𝒓𝒌 𝑷𝒍𝒂𝒄𝒆...

𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑾𝒂𝒔 𝑯𝒆𝒓𝒆...`;

      if (!ctx.chat?.endsWith('@g.us')) {
        return ctx.reply('❌ الأمر ده خاص بالجروبات فقط.');
      }

      await ctx.sock.groupUpdateSubject(ctx.chat, groupName);
      await ctx.sock.groupUpdateDescription(ctx.chat, groupDescription);

      await ctx.sock.sendMessage(ctx.chat, {
        text: firstMessage
      });

      await ctx.sock.sendMessage(ctx.chat, {
        text: secondMessage
      });

    } catch (error) {
      console.error('[ZARF ERROR]', error);
      return ctx.reply('❌ حصل خطأ أثناء تنفيذ أمر الزرف. تأكد أن البوت مشرف.');
    }
  }
};
