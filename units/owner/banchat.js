export default {
  id: 'admin.banchat',
  category: 'owner',
  description: {
    ar: 'إيقاف أو إعادة تفعيل استجابة البوت داخل الجروب الحالي',
    en: 'Mute or unmute the bot inside the current group'
  },
  triggers: {
    ar: ['حظر_جروب', 'تعطيل_البوت', 'فك_حظر_جروب', 'تفعيل_البوت'],
    en: ['banchat', 'unbanchat']
  },
  messages: {
    ar: {
      banned: '🔇 تم تعطيل البوت في هذا الجروب — لن يستجيب لأي أوامر إلا من المطور.',
      unbanned: '🔊 تم إعادة تفعيل البوت في هذا الجروب بنجاح.'
    },
    en: {
      banned: '🔇 Bot muted in this group — commands are disabled for non-owners.',
      unbanned: '🔊 Bot re-enabled in this group.'
    }
  },
  access: {
    scope: 'group',
    role: 'owner',
    cooldown: 0
  },
  async execute(ctx) {
    const cmd = ctx.command.toLowerCase()
    const isUnban = cmd === 'unbanchat' || cmd.startsWith('فك') || cmd.startsWith('تفعيل')

    ctx.chatData.banned = !isUnban
    await ctx.reply(ctx.t(isUnban ? 'unbanned' : 'banned'))
  }
}