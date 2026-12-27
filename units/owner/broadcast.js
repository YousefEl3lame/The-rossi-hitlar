const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export default {
  id: 'owner.broadcast',
  category: 'owner',
  description: {
    ar: 'إرسال رسالة إذاعية لجميع الجروبات المتواجد بها البوت',
    en: 'Broadcast a message to all groups the bot is in'
  },
  triggers: {
    ar: ['اذاعة', 'إذاعة', 'نشر'],
    en: ['broadcast', 'bc', 'bcgc']
  },
  messages: {
    ar: {
      usage: 'اكتب نص الإذاعة بعد الأمر أو رد على رسالة.\nمثال: `{prefix}اذاعة تم تحديث البوت!`',
      empty: 'لا توجد جروبات لإرسال الإذاعة إليها.',
      started: '📡 جاري إرسال الإذاعة إلى *{count}* جروب...',
      done: '✅ اكتملت الإذاعة:\n• نجح: *{sent}*\n• فشل: *{failed}*'
    },
    en: {
      usage: 'Provide the broadcast text or reply to a message.\nExample: `{prefix}bc Bot updated!`',
      empty: 'No groups found to broadcast to.',
      started: '📡 Broadcasting to *{count}* groups...',
      done: '✅ Broadcast complete:\n• Sent: *{sent}*\n• Failed: *{failed}*'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 0
  },
  async execute(ctx) {
    const body = ctx.text || ctx.quoted?.text || ''
    if (!body) return await ctx.reply(ctx.t('usage', { prefix: ctx.prefix }))

    const groupsMap = await ctx.sock.groupFetchAllParticipating().catch(() => ({}))
    const groupIds = Object.keys(groupsMap || {}).filter((id) => id.endsWith('@g.us'))
    if (!groupIds.length) return await ctx.reply(ctx.t('empty'))

    await ctx.reply(ctx.t('started', { count: groupIds.length }))

    let sent = 0
    let failed = 0

    for (const jid of groupIds) {
      try {
        await ctx.sock.sendMessage(jid, { text: body })
        sent += 1
      } catch {
        failed += 1
      }
      await sleep(400)
    }

    await ctx.reply(ctx.t('done', { sent, failed }))
  }
}