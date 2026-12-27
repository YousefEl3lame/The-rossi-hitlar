import { defineUnit } from '../../magi/unit.js'
import { extractNumber, normalizeJid } from '../../magi/socket.js'

const ON_WORDS = new Set(['on', '1', 'true', 'enable', 'تفعيل', 'تشغيل', 'نعم'])
const OFF_WORDS = new Set(['off', '0', 'false', 'disable', 'ايقاف', 'إيقاف', 'تعطيل', 'لا'])

const MAX_CACHED_MESSAGES = 1500
const messageStore = new Map()

function unwrapInnerMessage(raw) {
  const outer = raw?.message
  if (!outer || typeof outer !== 'object') return null
  return (
    outer.ephemeralMessage?.message ||
    outer.viewOnceMessage?.message ||
    outer.viewOnceMessageV2?.message ||
    outer
  )
}

/**
 * حفظ الرسالة الواردة مؤقتاً لاسترجاعها لو اتمسحت
 */
export function cacheMessageForAntiDelete(raw) {
  const id = raw?.key?.id
  const chat = raw?.key?.remoteJid
  if (!id || !chat || chat === 'status@broadcast' || chat.endsWith('@newsletter')) return
  if (raw.key.fromMe) return

  const inner = unwrapInnerMessage(raw)
  if (!inner || inner.protocolMessage || inner.reactionMessage || inner.senderKeyDistributionMessage) return

  messageStore.set(id, {
    raw,
    chat,
    sender: normalizeJid(raw.key.participant || raw.participant || chat),
    pushName: raw.pushName || '',
    timestamp: Date.now()
  })

  if (messageStore.size > MAX_CACHED_MESSAGES) {
    const oldestKey = messageStore.keys().next().value
    if (oldestKey) messageStore.delete(oldestKey)
  }
}

/**
 * اكتشاف رسالة محذوفة (REVOKE) وإرسالها في الجروب وفي الخاص بتاع البوت
 * @returns {Promise<boolean>} true إذا كانت الرسالة حدث حذف وتم التعامل معه
 */
export async function handleAntiDelete(kernel, raw, sock) {
  const inner = unwrapInnerMessage(raw)
  const protoMsg = inner?.protocolMessage
  // type === 0 هو حدث حذف الرسالة للجميع (REVOKE)
  if (!protoMsg || protoMsg.type !== 0) return false

  const targetId = protoMsg.key?.id
  if (!targetId) return true

  const cached = messageStore.get(targetId)
  if (!cached) return true
  messageStore.delete(targetId)

  const chat = raw.key?.remoteJid || cached.chat
  if (!chat || !chat.endsWith('@g.us')) return true

  const db = kernel.services.get('database')
  const i18n = kernel.services.get('i18n')
  if (!db) return true

  const chatData = db.getChat(chat)
  if (!chatData?.antidelete) return true

  const lang = i18n ? i18n.resolveLanguage({ chat: chatData }) : 'ar'
  const deleterJid = normalizeJid(raw.key?.participant || raw.participant || cached.sender)
  const senderJid = cached.sender
  const deleterTag = `@${extractNumber(deleterJid)}`
  const senderTag = `@${extractNumber(senderJid)}`

  const groupMeta = kernel.caches?.groups?.get(chat)
  const groupName = groupMeta?.subject || chat.split('@')[0]
  const timeStr = new Date().toLocaleTimeString('en-GB', { hour12: false })

  const groupHeader = lang === 'en'
    ? `🗑️ *Anti-Delete*\n👤 *Sender:* ${senderTag}\n🧹 *Deleted by:* ${deleterTag}\n🕒 *Time:* ${timeStr}`
    : `🗑️ *كشف رسالة محذوفة*\n👤 *المرسل:* ${senderTag}\n🧹 *حُذفت بواسطة:* ${deleterTag}\n🕒 *الوقت:* ${timeStr}`

  const privateHeader = lang === 'en'
    ? `🗑️ *Anti-Delete Log*\n👥 *Group:* ${groupName}\n👤 *Sender:* ${senderTag}\n🧹 *Deleted by:* ${deleterTag}\n🕒 *Time:* ${timeStr}`
    : `🗑️ *سجل رسالة محذوفة*\n👥 *الجروب:* ${groupName}\n👤 *المرسل:* ${senderTag}\n🧹 *حُذفت بواسطة:* ${deleterTag}\n🕒 *الوقت:* ${timeStr}`

  const mentions = [...new Set([senderJid, deleterJid].filter(Boolean))]
  const botPrivateJid = normalizeJid(sock.user?.jid || sock.user?.id || '')

  // 1) الإرسال في الجروب اللي اتمسحت فيه الرسالة
  await sock.sendMessage(chat, { text: groupHeader, mentions }).catch(() => {})
  await sock.sendMessage(chat, { forward: cached.raw }).catch(() => {})

  // 2) الإرسال في الخاص بتاع البوت
  if (botPrivateJid) {
    await sock.sendMessage(botPrivateJid, { text: privateHeader, mentions }).catch(() => {})
    await sock.sendMessage(botPrivateJid, { forward: cached.raw }).catch(() => {})
  }

  return true
}

export default defineUnit({
  id: 'toggles.antidelete',
  category: 'group',
  description: {
    ar: 'تفعيل أو إيقاف كشف الرسائل المحذوفة في الجروب والخاص',
    en: 'Toggle anti-delete message recovery in group and bot private chat'
  },
  access: {
    scope: 'group',
    role: 'admin',
    botAdmin: false,
    cooldown: 2
  },
  actions: {
    default: {
      triggers: {
        ar: ['مضاد_حذف', 'كشف_حذف', 'منع_حذف'],
        en: ['antidelete', 'antidel']
      }
    }
  },
  messages: {
    ar: {
      toggled: 'تم تحديث *كشف الرسائل المحذوفة*: *{state}*',
      on: 'مفعّل ✅',
      off: 'معطّل ❌'
    },
    en: {
      toggled: 'Updated *Anti-Delete*: *{state}*',
      on: 'ON ✅',
      off: 'OFF ❌'
    }
  },
  async execute(ctx) {
    const arg = String(ctx.args[0] || '').toLowerCase()
    let next = !ctx.chatData.antidelete
    if (ON_WORDS.has(arg)) next = true
    else if (OFF_WORDS.has(arg)) next = false

    ctx.chatData.antidelete = next
    ctx.db?.markDirty?.()

    return ctx.reply(
      ctx.t('toggled', { state: next ? ctx.t('on') : ctx.t('off') })
    )
  }
})