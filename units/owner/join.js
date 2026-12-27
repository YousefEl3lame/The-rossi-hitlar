const GROUP_INVITE_RE = /chat\.whatsapp\.com\/(?:invite\/)?([0-9A-Za-z]{20,26})/i

function extractInviteCode(text = '') {
  const match = String(text || '').match(GROUP_INVITE_RE)
  return match ? match[1].trim() : ''
}

export default {
  id: 'owner.join',
  category: 'owner',
  description: {
    ar: 'جعل البوت ينضم إلى مجموعة عبر رابط الدعوة',
    en: 'Make the bot join a WhatsApp group via invite link'
  },
  triggers: {
    ar: ['انضم', 'دخول', 'ادخل'],
    en: ['join', 'joingroup']
  },
  messages: {
    ar: {
      noLink: '❌ ابعت رابط دعوة الجروب بعد الأمر أو رد على رسالة فيها الرابط.\nمثال: `{prefix}{cmd} https://chat.whatsapp.com/...`',
      joined: [
        '✅ *تم الانضمام للمجموعة بنجاح!*',
        '',
        '• *الاسم:* {name}',
        '• *الأعضاء:* {size}',
        '• *المعرّف:* `{jid}`'
      ].join('\n'),
      pending: '⏳ *تم إرسال طلب الانضمام للمجموعة* ({name}) وبانتظار موافقة المشرفين.',
      alreadyIn: 'ℹ️ البوت موجود بالفعل في المجموعة ({name}).',
      expired: '❌ رابط الدعوة منتهي الصلاحية أو تم إلغاؤه.',
      forbidden: '❌ لا يمكن الانضمام (قد يكون البوت محظوراً/مطروداً من هذه المجموعة).',
      failed: '❌ فشل الانضمام للمجموعة: {err}'
    },
    en: {
      noLink: '❌ Provide a group invite link or reply to a message containing one.\nExample: `{prefix}{cmd} https://chat.whatsapp.com/...`',
      joined: [
        '✅ *Joined the group successfully!*',
        '',
        '• *Name:* {name}',
        '• *Members:* {size}',
        '• *JID:* `{jid}`'
      ].join('\n'),
      pending: '⏳ *Join request sent* to ({name}) — waiting for admin approval.',
      alreadyIn: 'ℹ️ The bot is already in this group ({name}).',
      expired: '❌ This invite link is invalid or has been revoked.',
      forbidden: '❌ Cannot join (the bot may have been removed from this group).',
      failed: '❌ Failed to join group: {err}'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 3
  },
  async execute(ctx) {
    const cmd = ctx.command || (ctx.lang === 'en' ? 'join' : 'انضم')
    const code = extractInviteCode(ctx.text) || extractInviteCode(ctx.quoted?.text || '')

    if (!code) {
      return await ctx.reply(ctx.t('noLink', { prefix: ctx.prefix, cmd }))
    }

    await ctx.react('⏳').catch(() => {})

    const info = await ctx.sock.groupGetInviteInfo?.(code).catch(() => null)
    const groupName = info?.subject || (ctx.lang === 'en' ? 'Unknown Group' : 'مجموعة بدون اسم')
    const groupSize = info?.size ? String(info.size) : '—'

    try {
      const joinedJid = await ctx.sock.groupAcceptInvite(code)
      await ctx.react('✅').catch(() => {})

      if (!joinedJid) {
        return await ctx.reply(ctx.t('pending', { name: groupName }))
      }

      return await ctx.reply(
        ctx.t('joined', {
          name: groupName,
          size: groupSize,
          jid: joinedJid
        })
      )
    } catch (err) {
      const status = err?.data || err?.output?.statusCode || 0
      const msg = String(err?.message || '')

      if (status === 409 || /already/i.test(msg)) {
        await ctx.react('ℹ️').catch(() => {})
        return await ctx.reply(ctx.t('alreadyIn', { name: groupName }))
      }
      if (status === 410 || status === 404 || /gone|not-found|expired/i.test(msg)) {
        await ctx.react('❌').catch(() => {})
        return await ctx.reply(ctx.t('expired'))
      }
      if (status === 403 || /forbidden/i.test(msg)) {
        await ctx.react('❌').catch(() => {})
        return await ctx.reply(ctx.t('forbidden'))
      }

      await ctx.react('❌').catch(() => {})
      return await ctx.reply(ctx.t('failed', { err: msg || String(status) }))
    }
  }
}