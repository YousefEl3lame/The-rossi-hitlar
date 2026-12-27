import { createHash, randomBytes } from 'node:crypto'
import * as Baileys from '@whiskeysockets/baileys'
import { defineUnit } from '../../magi/unit.js'

const {
  proto,
  generateWAMessageFromContent,
  getBinaryNodeChild,
  getBinaryNodeChildren
} = Baileys

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BATCH_SIZE = 5
const SESSION_TTL_MS = 5 * 60 * 1000

const pendingSessions = new Map()
const latestUserToken = new Map()

async function fetchChannelPoll(sock, channelJid, serverId, t) {
  const targetId = String(serverId)
  const beforeId = String(Number(serverId) + 1)

  const res = await sock.query({
    tag: 'iq',
    attrs: { type: 'get', xmlns: 'newsletter', to: 's.whatsapp.net' },
    content: [{
      tag: 'messages',
      attrs: {
        type: 'jid',
        jid: channelJid,
        count: '5',
        before: beforeId
      }
    }]
  })

  const msgsNode = getBinaryNodeChild(res, 'messages')
  const items = msgsNode ? getBinaryNodeChildren(msgsNode, 'message') : []
  const target = items.find((it) => String(it.attrs?.server_id) === targetId)

  if (!target) {
    throw new Error(t('errPostNotFound', { id: targetId }))
  }

  const pt = getBinaryNodeChild(target, 'plaintext')?.content
  if (!pt) {
    throw new Error(t('errUnreadable'))
  }

  const decoded = proto.Message.decode(pt)
  const poll =
    decoded?.pollCreationMessage ||
    decoded?.pollCreationMessageV2 ||
    decoded?.pollCreationMessageV3 ||
    decoded?.pollCreationMessageV4 ||
    decoded?.pollCreationMessageV5

  const options = (poll?.options || [])
    .map((o) => o?.optionName)
    .filter((name) => typeof name === 'string' && name.length > 0)

  if (!poll || !options.length) {
    throw new Error(t('errNotPoll'))
  }

  return {
    question: poll.name || t('defaultQuestion'),
    options
  }
}

async function sendChannelPollVote(sock, channelJid, parentServerId, optionName) {
  if (typeof sock.newsletterSendPollVote === 'function') {
    return await sock.newsletterSendPollVote(channelJid, String(parentServerId), [optionName])
  }

  const queryFn = sock.query || sock.sendNode
  if (typeof queryFn !== 'function') {
    throw new Error('query/sendNode unavailable')
  }

  const messageId = typeof sock.generateMessageTag === 'function'
    ? sock.generateMessageTag()
    : `${Date.now()}.${Math.floor(Math.random() * 10000)}`

  const voteHash = createHash('sha256').update(String(optionName), 'utf-8').digest()

  await queryFn.call(sock, {
    tag: 'message',
    attrs: {
      to: channelJid,
      id: messageId,
      type: 'poll',
      server_id: String(parentServerId)
    },
    content: [
      { tag: 'meta', attrs: { polltype: 'vote' } },
      {
        tag: 'votes',
        attrs: {},
        content: [
          {
            tag: 'vote',
            attrs: {},
            content: voteHash
          }
        ]
      }
    ]
  })

  return { id: messageId }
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

function parsePollLink(text, quotedText = '') {
  const combined = (text || '').trim()
  const linkRegex = /https?:\/\/(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]+)\/(\d+)(?:[?#][^\s]*)?/i
  const jidRegex = /(\d+@newsletter)[\s/:#]+(\d+)/i

  for (const src of [combined, quotedText]) {
    if (!src) continue
    const linkMatch = src.match(linkRegex)
    if (linkMatch) return { code: linkMatch[1], jid: null, serverId: linkMatch[2] }
    const jidMatch = src.match(jidRegex)
    if (jidMatch) return { code: null, jid: jidMatch[1], serverId: jidMatch[2] }
  }
  return { code: null, jid: null, serverId: null }
}

function createSession(data) {
  const token = randomBytes(3).toString('hex')
  const userKey = `${data.chat}:${data.sender}`

  const oldToken = latestUserToken.get(userKey)
  if (oldToken) {
    const old = pendingSessions.get(oldToken)
    if (old?.timer) clearTimeout(old.timer)
    pendingSessions.delete(oldToken)
  }

  const timer = setTimeout(() => {
    pendingSessions.delete(token)
    if (latestUserToken.get(userKey) === token) latestUserToken.delete(userKey)
  }, SESSION_TTL_MS)

  const session = { ...data, token, busy: false, timer }
  pendingSessions.set(token, session)
  latestUserToken.set(userKey, token)
  return session
}

function clearSession(session) {
  if (!session) return
  clearTimeout(session.timer)
  pendingSessions.delete(session.token)
  const userKey = `${session.chat}:${session.sender}`
  if (latestUserToken.get(userKey) === session.token) latestUserToken.delete(userKey)
}

async function executeMassVote(ctx, session, optionIndex) {
  const optionName = session.options[optionIndex]
  if (!optionName) return ctx.reply(ctx.t('invalidOption'))
  if (session.busy) return
  session.busy = true

  const sockets = getConnectedSockets(ctx)
  if (!sockets.length) {
    session.busy = false
    return ctx.reply(ctx.t('noBots'))
  }

  await ctx.react('⏳').catch(() => {})

  let okCount = 0
  let failCount = 0
  const errors = []

  for (let i = 0; i < sockets.length; i += BATCH_SIZE) {
    const batch = sockets.slice(i, i + BATCH_SIZE)

    const results = await Promise.allSettled(
      batch.map(async (s, idx) => {
        const num = String(s.user?.id || '').split(':')[0].split('@')[0]
        if (idx > 0) await sleep(120 * idx)
        try {
          await sendChannelPollVote(s, session.channelJid, session.serverId, optionName)
          return { ok: true, num }
        } catch (e) {
          return { ok: false, num, err: e.message || String(e) }
        }
      })
    )

    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.ok) {
        okCount++
      } else {
        failCount++
        const errText = r.status === 'fulfilled'
          ? `${r.value.num}: ${r.value.err}`
          : r.reason?.message
        if (errText && errors.length < 4) errors.push(errText)
      }
    }

    if (i + BATCH_SIZE < sockets.length) await sleep(300)
  }

  clearSession(session)
  await ctx.react(okCount > 0 ? '✅' : '❌').catch(() => {})

  const errorBlock = errors.length
    ? `\n\n${ctx.t('errorsHeader')}\n${errors.map((e) => `• ${e}`).join('\n')}`
    : ''

  return ctx.reply(
    ctx.t('result', {
      channel: session.channelName,
      serverId: session.serverId,
      question: session.question,
      option: optionName,
      ok: okCount,
      fail: failCount,
      total: sockets.length
    }) + errorBlock
  )
}

async function sendOptionPicker(ctx, session, botsCount) {
  const listText = session.options
    .map((opt, i) => `${i + 1}. ${opt}`)
    .join('\n')

  const bodyText = ctx.t('pickerBody', {
    channel: session.channelName,
    question: session.question,
    botsCount,
    list: listText
  })

  try {
    const buttons = session.options.length <= 3
      ? session.options.map((opt, i) => ({
          name: 'quick_reply',
          buttonParamsJson: JSON.stringify({
            display_text: `🗳️ ${opt.slice(0, 22)}`,
            id: `${ctx.prefix}${ctx.command} --vote ${session.token} ${i}`
          })
        }))
      : [{
          name: 'single_select',
          buttonParamsJson: JSON.stringify({
            title: ctx.t('pickerButton'),
            sections: [{
              title: session.question.slice(0, 40),
              rows: session.options.map((opt, i) => ({
                header: ctx.t('optionHeader', { index: i + 1 }),
                title: opt.slice(0, 40),
                description: ctx.t('optionDesc', { botsCount }),
                id: `${ctx.prefix}${ctx.command} --vote ${session.token} ${i}`
              }))
            }]
          })
        }]

    const msg = generateWAMessageFromContent(
      ctx.chat,
      {
        viewOnceMessage: {
          message: {
            messageContextInfo: {
              deviceListMetadata: {},
              deviceListMetadataVersion: 2
            },
            interactiveMessage: proto.Message.InteractiveMessage.create({
              header: proto.Message.InteractiveMessage.Header.create({
                title: ctx.t('pickerTitle'),
                hasMediaAttachment: false
              }),
              body: proto.Message.InteractiveMessage.Body.create({
                text: bodyText
              }),
              footer: proto.Message.InteractiveMessage.Footer.create({
                text: ctx.config?.bot?.name || 'Channel Poll Voter'
              }),
              nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                buttons
              })
            })
          }
        }
      },
      { quoted: ctx.msg.raw || ctx.raw }
    )

    await ctx.sock.relayMessage(ctx.chat, msg.message, {
      messageId: msg.key.id,
      additionalNodes: [{
        tag: 'biz',
        attrs: {},
        content: [{
          tag: 'interactive',
          attrs: { type: 'native_flow', v: '1' },
          content: [{
            tag: 'native_flow',
            attrs: { v: '9', name: 'mixed' }
          }]
        }]
      }]
    })
  } catch {
    await ctx.reply(bodyText)
  }
}

export default defineUnit({
  id: 'owner.channel_poll_vote',
  category: 'owner',
  description: {
    ar: 'التصويت على استطلاعات قنوات واتساب بكل البوتات المتصلة بدون متابعة',
    en: 'Mass-vote on WhatsApp channel polls using all connected bots without following'
  },
  access: {
    role: 'owner',
    scope: 'all',
    cooldown: 3
  },
  actions: {
    default: {
      triggers: {
        ar: ['تصويت_قناة', 'تصويت_قناه', 'صوت_قناة', 'صوت_قناه'],
        en: ['chpoll', 'nlvote', 'pollvote']
      }
    }
  },
  messages: {
    ar: {
      usage: '🗳️ *التصويت على استطلاع قناة بكل البوتات*\n\n• *الاستخدام:*\n{prefix}{command} https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336/POST_ID\n\n• *أو رد على رسالة فيها رابط الاستطلاع بـ:*\n{prefix}{command}\n\n_سيقرأ البوت خيارات الاستطلاع تلقائياً ويعرضها كأزرار بدون عمل متابعة للقناة._',
      sessionExpired: '⌛ انتهت صلاحية الجلسة، أرسل رابط الاستطلاع من جديد.',
      notSessionOwner: '⚠️ هذا الاختيار خاص بمن طلب الأمر فقط.',
      noBots: '❌ لا توجد بوتات متصلة حالياً.',
      invalidOption: '❌ رقم الخيار غير صحيح.',
      defaultQuestion: 'استطلاع قناة',
      errPostNotFound: 'لم يتم العثور على المنشور #{id} في القناة',
      errUnreadable: 'تعذر قراءة محتوى المنشور (قد لا يكون استطلاعاً)',
      errNotPoll: 'هذا المنشور ليس استطلاعاً أو لا يحتوي على خيارات',
      errChannelMeta: 'تعذر استخراج معرف القناة من الرابط',
      readFailed: '❌ *فشل قراءة الاستطلاع:*\n{error}',
      pickerTitle: 'تصويت استطلاع قناة',
      pickerButton: '🗳️ اختر خيار التصويت',
      optionHeader: 'خيار #{index}',
      optionDesc: 'تصويت بـ {botsCount} بوت بدون متابعة',
      pickerBody: '🗳️ *اختر خيار التصويت*\n\n• *القناة:* {channel}\n• *السؤال:* {question}\n• *البوتات الجاهزة:* {botsCount}\n\n{list}\n\n_اضغط على الزر بالأسفل أو أرسل رقم الخيار (تنتهي الجلسة خلال 5 دقائق)_',
      errorsHeader: '⚠️ *أخطاء:*',
      result: '📢 *القناة:* {channel}\n📌 *المنشور:* #{serverId}\n❓ *السؤال:* {question}\n🗳️ *الخيار المختار:* {option}\n✅ *نجح:* {ok} | ❌ *فشل:* {fail} (إجمالي: {total})'
    },
    en: {
      usage: '🗳️ *Mass-Vote on WhatsApp Channel Poll*\n\n• *Usage:*\n{prefix}{command} https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336/POST_ID\n\n• *Or reply to a message containing the poll link with:*\n{prefix}{command}\n\n_The bot will fetch poll options automatically and display them as buttons without following the channel._',
      sessionExpired: '⌛ Session expired. Please send the poll link again.',
      notSessionOwner: '⚠️ This selection belongs only to the command requester.',
      noBots: '❌ No connected bots available right now.',
      invalidOption: '❌ Invalid option number.',
      defaultQuestion: 'Channel Poll',
      errPostNotFound: 'Post #{id} was not found in the channel',
      errUnreadable: 'Unable to read post content (it may not be a poll)',
      errNotPoll: 'This post is not a poll or has no options',
      errChannelMeta: 'Failed to extract channel ID from the link',
      readFailed: '❌ *Failed to read poll:*\n{error}',
      pickerTitle: 'Channel Poll Vote',
      pickerButton: '🗳️ Choose Poll Option',
      optionHeader: 'Option #{index}',
      optionDesc: 'Vote with {botsCount} bots without following',
      pickerBody: '🗳️ *Choose a Poll Option*\n\n• *Channel:* {channel}\n• *Question:* {question}\n• *Ready Bots:* {botsCount}\n\n{list}\n\n_Tap a button below or reply with the option number (expires in 5 minutes)_',
      errorsHeader: '⚠️ *Errors:*',
      result: '📢 *Channel:* {channel}\n📌 *Post:* #{serverId}\n❓ *Question:* {question}\n🗳️ *Selected:* {option}\n✅ *Success:* {ok} | ❌ *Failed:* {fail} (Total: {total})'
    }
  },
  hooks: {
    async passive(ctx) {
      if (!ctx.isOwner) return false
      const txt = String(ctx.msg?.text || '').trim()
      if (!/^\d+$/.test(txt)) return false

      const userKey = `${ctx.chat}:${ctx.sender}`
      const token = latestUserToken.get(userKey)
      if (!token) return false

      const session = pendingSessions.get(token)
      if (!session) return false

      const index = Number(txt) - 1
      if (index < 0 || index >= session.options.length) return false

      await executeMassVote(ctx, session, index)
      return true
    }
  },
  async execute(ctx) {
    const rawText = (ctx.text || '').trim()

    const voteMatch = rawText.match(/^--vote\s+([a-f0-9]+)\s+(\d+)$/i)
    if (voteMatch) {
      const [, token, idxStr] = voteMatch
      const session = pendingSessions.get(token)
      if (!session) return ctx.reply(ctx.t('sessionExpired'))
      if (session.sender !== ctx.sender) return ctx.reply(ctx.t('notSessionOwner'))
      return executeMassVote(ctx, session, Number(idxStr))
    }

    const quotedText = ctx.quoted?.text || ''
    const { code, jid: directJid, serverId } = parsePollLink(rawText, quotedText)

    if ((!code && !directJid) || !serverId) {
      return ctx.reply(ctx.t('usage', { prefix: ctx.prefix, command: ctx.command }))
    }

    const sockets = getConnectedSockets(ctx)
    if (!sockets.length) return ctx.reply(ctx.t('noBots'))

    await ctx.react('🔍').catch(() => {})

    try {
      let channelJid = directJid
      let channelName = directJid

      if (code) {
        const info = await ctx.sock.newsletterMetadata('invite', code)
        if (!info?.id) throw new Error(ctx.t('errChannelMeta'))
        channelJid = info.id
        channelName = info.name || info.thread_metadata?.name?.text || info.id
      }

      const { question, options } = await fetchChannelPoll(ctx.sock, channelJid, serverId, ctx.t)

      const session = createSession({
        chat: ctx.chat,
        sender: ctx.sender,
        channelJid,
        channelName,
        serverId,
        question,
        options
      })

      await sendOptionPicker(ctx, session, sockets.length)
    } catch (e) {
      console.error('[owner.channel_poll_vote]', e)
      await ctx.react('❌').catch(() => {})
      return ctx.reply(ctx.t('readFailed', { error: e.message || e }))
    }
  }
})