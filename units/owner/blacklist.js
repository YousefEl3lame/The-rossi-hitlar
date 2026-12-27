export default {
  id: 'owner.blacklist',
  category: 'owner',
  description: {
    ar: 'إضافة أو إزالة رقم من القائمة السوداء العامة (طرد تلقائي من كل الجروبات)',
    en: 'Add or remove a user from the global blacklist (auto-kicked from all groups)'
  },
  triggers: {
    ar: ['بلاك', 'القائمة_السوداء', 'رفع_بلاك', 'حذف_بلاك'],
    en: ['blacklist', 'bl', 'unblacklist', 'unbl']
  },
  messages: {
    ar: {
      usage: 'منشن المستخدم أو رد على رسالته أو اكتب رقمه.\n• `{prefix}بلاك @العضو`\n• `{prefix}رفع_بلاك @العضو`',
      protected: 'لا يمكن وضع مطور أو البوت في القائمة السوداء.',
      added: '⛔ تم إدراج @{num} في القائمة السوداء العامة؛ سيتم طرده تلقائياً من أي جروب.',
      removed: '✅ تمت إزالة @{num} من القائمة السوداء.',
      notFound: 'هذا المستخدم غير موجود في القائمة السوداء.'
    },
    en: {
      usage: 'Mention a user, reply to their message, or pass a number.\n• `{prefix}blacklist @user`\n• `{prefix}unblacklist @user`',
      protected: 'Cannot blacklist a bot owner or the bot itself.',
      added: '⛔ Added @{num} to the global blacklist; they will be auto-kicked from groups.',
      removed: '✅ Removed @{num} from the global blacklist.',
      notFound: 'This user is not in the blacklist.'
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
    const isRemove = cmd.startsWith('un') || cmd.startsWith('رفع') || cmd.startsWith('حذف')

    if (isRemove) {
      let removed = false
      for (const id of target.ids) {
        if (ctx.db.isBlacklisted(id)) {
          if (typeof ctx.db.removeBlacklist === 'function') {
            ctx.db.removeBlacklist(id)
          } else if (Array.isArray(ctx.db.data?.blacklist)) {
            ctx.db.data.blacklist = ctx.db.data.blacklist.filter((x) => x !== id)
          }
          removed = true
        }
      }
      if (!removed) return await ctx.reply(ctx.t('notFound'))
      return await ctx.reply(ctx.t('removed', { num: target.number }), { mentions: [target.jid] })
    }

    if (target.protectedReason === 'bot' || target.protectedReason === 'owner') {
      return await ctx.reply(ctx.t('protected'))
    }

    for (const id of target.ids) {
      if (typeof ctx.db.addBlacklist === 'function') {
        ctx.db.addBlacklist(id)
      } else if (Array.isArray(ctx.db.data?.blacklist)) {
        if (!ctx.db.data.blacklist.includes(id)) ctx.db.data.blacklist.push(id)
      }
    }

    if (ctx.isGroup && ctx.isBotAdmin && target.participant) {
      await ctx.sock.groupParticipantsUpdate(ctx.chat, [target.jid], 'remove').catch(() => {})
    }

    await ctx.reply(ctx.t('added', { num: target.number }), { mentions: [target.jid] })
  }
}