import { defineUnit } from '../../magi/unit.js'

const SUPPORTED_EMOJIS = [
  '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '🥲', '🥹',
  '☺️', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘',
  '😗', '😙', '😚', '😋', '😛', '😝', '😜', '🤪', '🤨', '🧐',
  '🤓', '😎', '🥸', '🤩', '🥳', '😏', '😒', '😞', '😔', '😟',
  '😕', '🙁', '☹️', '😣', '😖', '😫', '😩', '🥺', '😢', '😭',
  '😮‍💨', '😤', '😠', '😡', '🤬', '🤯', '😳', '🥵', '🥶', '😱',
  '😨', '😰', '😥', '😓', '🫣', '🤗', '🫡', '🤔', '🫢', '🤭',
  '🤫', '🤥', '😶', '😶‍🌫️', '😐', '😑', '😬', '🫨', '🫠', '🙄',
  '😯', '😦', '😧', '😮', '😲', '🥱', '😴', '🤤', '😪', '😵',
  '😵‍💫', '🫥', '🤐', '🥴', '🤢', '🤮', '🤧', '😷', '🤒', '🤕',
  '🤑', '🤠', '😈', '👿', '👹', '👺', '🤡', '💩', '👻', '💀',
  '☠️', '👽', '👾', '🤖', '🎃', '😺', '😸', '😹', '😻', '😼',
  '😽', '🙀', '😿', '😾', '❤️', '🧡', '💛', '💚', '💙', '💜',
  '🖤', '🤍', '🤎', '💔', '❤️‍🔥', '❤️‍🩹', '❣️', '💕', '💞', '💓',
  '💗', '💖', '💘', '💝', '💟', '♥️', '♡', '💌', '💋', '💯',
  '💢', '💥', '💫', '💦', '💨', '🕳️', '💬', '👁️‍🗨️', '🗨️', '🗯️',
  '💭', '💤', '👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏',
  '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️',
  '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲',
  '🤝', '🙏', '✍️', '💪', '🦾', '⭐', '🌟', '✨', '⚡', '🔥',
  '🌈', '☀️', '🌙', '🌸', '🌹', '🌺', '🌻', '🌼', '🌷', '🍀',
  '🎵', '🎶', '🏆', '🥇', '🥈', '🥉', '🏅', '⚽', '🏀', '🏈',
  '⚾', '🎾', '🚗', '✈️', '🚀', '🛸', '🚁', '⛵', '🗿', '🗽',
  '🗼', '🏰', '⌚', '📱', '💻', '📷', '📸', '🎥', '📺', '⏰',
  '⌛', '⏳', '💰', '💎', '🔑', '🔔', '🔴', '🟠', '🟡', '🟢',
  '🔵', '🟣', '⚫', '⚪', '🟤', '✅', '❌', '❎'
]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BATCH_SIZE = 5

function getRandomEmoji() {
  return SUPPORTED_EMOJIS[Math.floor(Math.random() * SUPPORTED_EMOJIS.length)]
}

function getConnectedSockets(ctx) {
  const kernel = ctx.kernel
  const subService =
    kernel?.services?.get?.('subunits') ||
    kernel?.services?.get?.('subUnits') ||
    kernel?.services?.get?.('subbots') ||
    kernel?.services?.get?.('subBots')

  const subSockets = []
  if (subService && typeof subService.listSubUnits === 'function' && typeof subService.getSubUnit === 'function') {
    for (const item of subService.listSubUnits()) {
      if (item?.status !== 'open') continue
      const entry = subService.getSubUnit(item.phone)
      if (entry?.sock) subSockets.push(entry.sock)
    }
  }

  const candidates = [ctx.sock, kernel?.socket, ...subSockets]
  const seen = new Set()

  return candidates.filter((s) => {
    if (!s?.user) return false
    if (s.ws && s.ws.readyState !== undefined && s.ws.readyState !== 1) return false
    const key = String(s.user?.id || s.user?.jid || '').split(':')[0].split('@')[0]
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function parseChannelLink(args, quotedText = '') {
  const linkRegex = /https?:\/\/(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]+)\/(\d+)(?:[?#][^\s]*)?/i
  const jidRegex = /(\d+@newsletter)[\s/:#]+(\d+)/i

  const firstArg = String(args[0] || '').trim()
  const linkMatch = firstArg.match(linkRegex)
  if (linkMatch) {
    return {
      code: linkMatch[1],
      jid: null,
      serverId: linkMatch[2],
      emoji: args[1] || null
    }
  }

  const jidMatch = firstArg.match(jidRegex)
  if (jidMatch) {
    return {
      code: null,
      jid: jidMatch[1],
      serverId: jidMatch[2],
      emoji: args[1] || null
    }
  }

  if (quotedText) {
    const qLink = quotedText.match(linkRegex)
    if (qLink) {
      return {
        code: qLink[1],
        jid: null,
        serverId: qLink[2],
        emoji: firstArg || null
      }
    }
    const qJid = quotedText.match(jidRegex)
    if (qJid) {
      return {
        code: null,
        jid: qJid[1],
        serverId: qJid[2],
        emoji: firstArg || null
      }
    }
  }

  return { code: null, jid: null, serverId: null, emoji: null }
}

async function sendChannelReactNoFollow(sock, channelJid, serverId, emoji) {
  if (typeof sock.newsletterReactMessage === 'function') {
    await sock.newsletterReactMessage(channelJid, String(serverId), emoji)
    return
  }

  const queryFn = sock.query || sock.sendNode
  if (typeof queryFn === 'function') {
    const messageId = typeof sock.generateMessageTag === 'function'
      ? sock.generateMessageTag()
      : `${Date.now()}.${Math.floor(Math.random() * 10000)}`

    await queryFn.call(sock, {
      tag: 'message',
      attrs: {
        to: channelJid,
        id: messageId,
        type: 'reaction',
        server_id: String(serverId)
      },
      content: [{
        tag: 'reaction',
        attrs: { code: emoji }
      }]
    })
    return
  }

  await sock.sendMessage(
    channelJid,
    { react: { text: emoji, key: { remoteJid: channelJid, fromMe: false, id: String(serverId) } } },
    { newsletter: true }
  )
}

export default defineUnit({
  id: 'owner.channel_react',
  category: 'owner',
  description: {
    ar: 'التفاعل على منشور في قناة واتساب بكل البوتات المتصلة بدون متابعة',
    en: 'React to a WhatsApp channel post using all connected bots without following'
  },
  access: {
    role: 'owner',
    scope: 'all',
    cooldown: 3
  },
  actions: {
    default: {
      triggers: {
        ar: ['تفاعل', 'تفاعل_قناة', 'تفاعل_قناه'],
        en: ['react', 'chreact', 'channel_react']
      }
    }
  },
  messages: {
    ar: {
      usage: '❌ يرجى إرسال رابط الرسالة من القناة\n\n📌 مثال: {prefix}{command} https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336/123\n💡 مع إيموجي: {prefix}{command} https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336/123 🔥\n💡 أو رد على رسالة فيها الرابط بالأمر (مع أو بدون إيموجي)',
      noBots: '❌ لا توجد بوتات متصلة حالياً.',
      loading: '⏳ *جاري جلب معلومات المنشور وبدء التفاعل بدون متابعة...*{emojiLine}',
      emojiLine: '\n\n🎯 *الإيموجي:* {emoji}',
      metaError: '❌ تعذر الوصول لمعلومات القناة.',
      unknownChannel: 'قناة غير معروفة',
      report: '📊 *تقرير التفاعل على القناة:*\n\n• *اسم القناة:* {channel}\n• *المنشور:* #{serverId}\n• *عدد البوتات:* {total}\n• *الناجحة:* {ok}\n• *الفاشلة:* {fail}\n• *الإيموجيز:* {emojis}'
    },
    en: {
      usage: '❌ Please provide a channel post link\n\n📌 Example: {prefix}{command} https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336/123\n💡 With emoji: {prefix}{command} https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336/123 🔥\n💡 Or reply to a message containing the link (with or without an emoji)',
      noBots: '❌ No connected bots available right now.',
      loading: '⏳ *Fetching post info and starting reactions without following...*{emojiLine}',
      emojiLine: '\n\n🎯 *Emoji:* {emoji}',
      metaError: '❌ Failed to fetch channel metadata.',
      unknownChannel: 'Unknown Channel',
      report: '📊 *Channel Reaction Report:*\n\n• *Channel:* {channel}\n• *Post:* #{serverId}\n• *Total Bots:* {total}\n• *Success:* {ok}\n• *Failed:* {fail}\n• *Emojis:* {emojis}'
    }
  },
  async execute(ctx) {
    const quotedText = ctx.quoted?.text || ''
    const { code, jid: directJid, serverId, emoji: customEmoji } = parseChannelLink(ctx.args, quotedText)

    if ((!code && !directJid) || !serverId) {
      return ctx.reply(ctx.t('usage', { prefix: ctx.prefix, command: ctx.command }))
    }

    const sockets = getConnectedSockets(ctx)
    if (!sockets.length) {
      return ctx.reply(ctx.t('noBots'))
    }

    await ctx.react('⏳').catch(() => {})

    const emojiLine = customEmoji ? ctx.t('emojiLine', { emoji: customEmoji }) : ''
    const statusMsg = await ctx.send(
      { text: ctx.t('loading', { emojiLine }) },
      { quoted: ctx.msg.raw || ctx.raw }
    ).catch(() => null)

    let channelJid = directJid
    let channelName = directJid || ctx.t('unknownChannel')

    if (code) {
      const channelInfo = await ctx.sock.newsletterMetadata('invite', code).catch(() => null)
      if (!channelInfo?.id) {
        await ctx.react('❌').catch(() => {})
        if (statusMsg?.key) {
          return ctx.send({ text: ctx.t('metaError'), edit: statusMsg.key })
        }
        return ctx.reply(ctx.t('metaError'))
      }
      channelJid = channelInfo.id
      channelName = channelInfo.name || channelInfo.subject || channelInfo.thread_metadata?.name?.text || ctx.t('unknownChannel')
    }

    let okCount = 0
    let failCount = 0
    const usedEmojis = []

    for (let i = 0; i < sockets.length; i += BATCH_SIZE) {
      const batch = sockets.slice(i, i + BATCH_SIZE)

      const results = await Promise.allSettled(
        batch.map(async (s, idx) => {
          if (idx > 0) await sleep(150 * idx)
          const emoji = customEmoji || getRandomEmoji()
          try {
            await sendChannelReactNoFollow(s, channelJid, serverId, emoji)
            return { ok: true, emoji }
          } catch {
            return { ok: false, emoji }
          }
        })
      )

      for (const r of results) {
        if (r.status === 'fulfilled' && r.value.ok) {
          okCount++
          usedEmojis.push(r.value.emoji)
        } else {
          failCount++
        }
      }

      if (i + BATCH_SIZE < sockets.length) await sleep(350)
    }

    await ctx.react(okCount > 0 ? '✅' : '❌').catch(() => {})

    const finalReport = ctx.t('report', {
      channel: channelName,
      serverId,
      total: sockets.length,
      ok: okCount,
      fail: failCount,
      emojis: usedEmojis.length ? usedEmojis.join(' ') : '-'
    })

    if (statusMsg?.key) {
      return ctx.send({ text: finalReport, edit: statusMsg.key })
    }
    return ctx.reply(finalReport)
  }
})