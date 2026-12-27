export default {
  id: 'owner.ban',
  category: 'owner',
  description: {
    ar: 'حظر مستخدم من استخدام أوامر البوت أو فك الحظر عنه',
    en: 'Ban or unban a user from using the bot'
  },
  triggers: {
    ar: ['حظر', 'بان', 'فك_حظر', 'الغاء_حظر', 'إلغاء_حظر'],
    en: ['ban', 'unban']
  },
  messages: {
    ar: {
      usage: 'منشن المستخدم أو رد على رسالته أو اكتب رقمه.\n• `{prefix}حظر @العضو [السبب]`\n• `{prefix}فك_حظر @العضو`',
      protected: 'لا يمكن حظر مطور أو رقم البوت نفسه.',
      banned: '🚫 تم حظر @{num} من استخدام البوت.\n{reasonLine}',
      reasonPrefix: 'السبب: *{reason}*',
      unbanned: '✅ تم فك الحظر عن @{num}.',
      notBanned: 'هذا المستخدم غير محظور أصلاً.'
    },
    en: {
      usage: 'Mention a user, reply to their message, or pass a number.\n• `{prefix}ban @user [reason]`\n• `{prefix}unban @user`',
      protected: 'Cannot ban a bot owner or the bot itself.',
      banned: '🚫 Banned @{num} from using the bot.\n{reasonLine}',
      reasonPrefix: 'Reason: *{reason}*',
      unbanned: '✅ Unbanned @{num}.',
      notBanned: 'This user is not banned.'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 0
  },
  async execute(ctx) {
    const target = ctx.resolveTarget()
    if (!target) return await ctx.reply(ctx.t('usage', { prefix: ctx.prefix }))

    const cmd = ctx.command.toLowerCase()
    const isUnban = cmd === 'unban' || cmd.startsWith('فك') || cmd.startsWith('الغاء') || cmd.startsWith('إلغاء')

    const records = target.ids.map((id) => ctx.db.getUser(id))

    if (isUnban) {
      const wasBanned = records.some((u) => u?.banned)
      if (!wasBanned) return await ctx.reply(ctx.t('notBanned'))
      for (const u of records) {
        if (u) {
          u.banned = false
          delete u.banReason
        }
      }
      return await ctx.reply(ctx.t('unbanned', { num: target.number }), { mentions: [target.jid] })
    }

    if (target.protectedReason === 'bot' || target.protectedReason === 'owner') {
      return await ctx.reply(ctx.t('protected'))
    }

    const reason = ctx.text.replace(/@\d+/g, '').replace(target.number, '').trim()
    for (const u of records) {
      if (u) {
        u.banned = true
        if (reason) u.banReason = reason
      }
    }

    const reasonLine = reason ? ctx.t('reasonPrefix', { reason }) : ''
    await ctx.reply(
      ctx.t('banned', { num: target.number, reasonLine }).trim(),
      { mentions: [target.jid] }
    )
  }
}