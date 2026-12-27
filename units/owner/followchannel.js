const CHANNEL_URL_RE = /whatsapp\.com\/channel\/([0-9A-Za-z_-]{10,40})/i
const NEWSLETTER_JID_RE = /(\d{8,25}@newsletter)/i
const STAGGER_MS = 350

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function extractChannelTarget(text = '') {
  const s = String(text || '')
  const jidMatch = s.match(NEWSLETTER_JID_RE)
  if (jidMatch) return { kind: 'jid', value: jidMatch[1] }

  const urlMatch = s.match(CHANNEL_URL_RE)
  if (urlMatch) return { kind: 'invite', value: urlMatch[1] }

  return null
}

function collectAllOnlineSockets(ctx) {
  const list = []
  const seen = new Set()

  const add = (sock, label, isMain) => {
    if (!sock || seen.has(sock)) return
    if (typeof sock.newsletterFollow !== 'function') return
    seen.add(sock)
    list.push({ sock, label, isMain })
  }

  if (ctx.kernel?.socket && ctx.kernel?.state === 'SYNCHRONIZED') {
    const mainNum = ctx.kernel.socket.user?.id?.split(':')[0] || 'Main'
    add(ctx.kernel.socket, mainNum, true)
  }

  const subunits = ctx.kernel?.services?.get('subunits')
  if (subunits?.listSubUnits && subunits?.getSubUnit) {
    try {
      for (const item of subunits.listSubUnits()) {
        if (item.status !== 'open') continue
        const entry = subunits.getSubUnit(item.phone)
        if (entry?.sock) {
          add(entry.sock, item.phone, false)
        }
      }
    } catch {}
  }

  if (ctx.sock && !seen.has(ctx.sock)) {
    const num = ctx.sock.user?.id?.split(':')[0] || 'Current'
    add(ctx.sock, num, !ctx.sock.isSubUnit)
  }

  return list
}

async function resolveChannelMetadata(sockets, target) {
  if (target.kind === 'jid') {
    for (const { sock } of sockets) {
      if (typeof sock.newsletterMetadata !== 'function') continue
      const meta = await sock.newsletterMetadata('jid', target.value).catch(() => null)
      if (meta?.id || meta?.name || meta?.thread_metadata) {
        return {
          jid: meta.id || target.value,
          name: meta.name || meta.thread_metadata?.name?.text || target.value
        }
      }
    }
    return { jid: target.value, name: target.value }
  }

  for (const { sock } of sockets) {
    if (typeof sock.newsletterMetadata !== 'function') continue
    const meta = await sock.newsletterMetadata('invite', target.value).catch(() => null)
    const jid = meta?.id || meta?.jid || ''
    if (jid) {
      return {
        jid,
        name: meta.name || meta.thread_metadata?.name?.text || jid
      }
    }
  }

  return null
}

export default {
  id: 'owner.followchannel',
  category: 'owner',
  description: {
    ar: 'جعل البوت الأساسي وجميع البوتات الفرعية تتابع (أو تلغي متابعة) قناة واتساب',
    en: 'Make the main bot and all connected sub-bots follow (or unfollow) a WhatsApp channel'
  },
  triggers: {
    ar: ['متابعة', 'متابعه', 'تابع', 'فولو_قناة'],
    en: ['follow', 'followch', 'followchannel']
  },
  messages: {
    ar: {
      help: [
        '📢 *متابعة قناة بكل البوتات (الأساسي + الفرعية)*',
        '',
        '• `{prefix}{cmd} [رابط القناة أو JID]` — متابعة القناة بجميع البوتات المتصلة',
        '• `{prefix}{cmd} الغاء [رابط القناة]` — إلغاء المتابعة بجميع البوتات',
        '',
        'مثال: `{prefix}{cmd} https://whatsapp.com/channel/...`'
      ].join('\n'),
      noBots: '❌ مفيش أي بوت متصل حالياً لتنفيذ الأمر.',
      notFound: '❌ تعذّر جلب بيانات القناة، تأكد إن الرابط صحيح وإن القناة عامة.',
      starting: '⏳ جاري {verb} القناة *{name}* عبر *{count}* بوت (الأساسي + الفرعية)...'
    },
    en: {
      help: [
        '📢 *Mass Channel Follow (Main + All Sub-Bots)*',
        '',
        '• `{prefix}{cmd} [channel link or JID]` — Follow channel across all online bots',
        '• `{prefix}{cmd} unfollow [channel link]` — Unfollow channel across all online bots',
        '',
        'Example: `{prefix}{cmd} https://whatsapp.com/channel/...`'
      ].join('\n'),
      noBots: '❌ No online bots available right now.',
      notFound: '❌ Could not resolve channel metadata. Make sure the invite link is valid.',
      starting: '⏳ {verb} *{name}* across *{count}* online bot(s)...'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 10
  },
  async execute(ctx) {
    const cmd = ctx.command || (ctx.lang === 'en' ? 'follow' : 'متابعة')
    const args = Array.isArray(ctx.args) ? [...ctx.args] : []
    const isEn = ctx.lang === 'en'

    let unfollow = false
    const firstLower = String(args[0] || '').toLowerCase()
    if (['unfollow', 'off', 'stop', 'الغاء', 'إلغاء', 'الغاء_المتابعة'].includes(firstLower)) {
      unfollow = true
      args.shift()
    }

    const searchText = args.join(' ') || ctx.quoted?.text || ''
    const target = extractChannelTarget(searchText)
    if (!target) {
      return await ctx.reply(ctx.t('help', { prefix: ctx.prefix, cmd }))
    }

    const sockets = collectAllOnlineSockets(ctx)
    if (!sockets.length) {
      return await ctx.reply(ctx.t('noBots'))
    }

    await ctx.react('⏳').catch(() => {})

    const channel = await resolveChannelMetadata(sockets, target)
    if (!channel?.jid) {
      await ctx.react('❌').catch(() => {})
      return await ctx.reply(ctx.t('notFound'))
    }

    if (sockets.length >= 5) {
      const verb = unfollow
        ? (isEn ? 'Unfollowing' : 'إلغاء متابعة')
        : (isEn ? 'Following' : 'متابعة')
      await ctx.reply(ctx.t('starting', { verb, name: channel.name, count: sockets.length })).catch(() => {})
    }

    let mainStatus = isEn ? '⚪ Offline' : '⚪ غير متصل'
    let subOk = 0
    let subFail = 0

    for (let i = 0; i < sockets.length; i++) {
      const { sock, isMain } = sockets[i]
      try {
        if (unfollow) {
          await sock.newsletterUnfollow(channel.jid)
        } else {
          await sock.newsletterFollow(channel.jid)
        }

        if (isMain) mainStatus = isEn ? '✅ Done' : '✅ تم'
        else subOk++
      } catch {
        if (isMain) mainStatus = isEn ? '❌ Failed' : '❌ فشل'
        else subFail++
      }

      if (i < sockets.length - 1) {
        await delay(STAGGER_MS)
      }
    }

    const totalOk = (mainStatus.startsWith('✅') ? 1 : 0) + subOk
    const lines = isEn
      ? [
          unfollow ? '🔕 *Mass Channel Unfollow Complete*' : '📢 *Mass Channel Follow Complete*',
          '',
          `• *Channel:* ${channel.name}`,
          `• *JID:* \`${channel.jid}\``,
          `• *Main Bot:* ${mainStatus}`,
          `• *Sub-Bots Succeeded:* ${subOk}`,
          `• *Sub-Bots Failed:* ${subFail}`,
          `• *Total:* ${totalOk} / ${sockets.length}`
        ]
      : [
          unfollow ? '🔕 *تم إلغاء متابعة القناة*' : '📢 *تمت متابعة القناة بنجاح*',
          '',
          `• *القناة:* ${channel.name}`,
          `• *المعرّف:* \`${channel.jid}\``,
          `• *البوت الأساسي:* ${mainStatus}`,
          `• *البوتات الفرعية (نجح):* ${subOk}`,
          `• *البوتات الفرعية (فشل):* ${subFail}`,
          `• *الإجمالي:* ${totalOk} / ${sockets.length}`
        ]

    await ctx.react('✅').catch(() => {})
    await ctx.reply(lines.join('\n'))
  }
}