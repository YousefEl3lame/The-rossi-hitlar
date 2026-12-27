import { defineUnit } from '../../magi/unit.js'

const INITIAL_REACT_DELAY_MIN_MS = 2500
const INITIAL_REACT_DELAY_MAX_MS = 4500
const BETWEEN_BOTS_MIN_MS = 500
const BETWEEN_BOTS_MAX_MS = 1000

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

const state = {
  enabled: true,
  attachedSock: null,
  upsertHandler: null,
  lastReacted: new Map(),
  inFlight: new Set()
}

function getRandomEmoji() {
  return SUPPORTED_EMOJIS[Math.floor(Math.random() * SUPPORTED_EMOJIS.length)]
}

function normalizeChannelJid(val) {
  const s = String(val || '').trim()
  if (!s) return null
  if (s.endsWith('@newsletter')) return s
  if (/^\d{10,}$/.test(s)) return `${s}@newsletter`
  return null
}

function getVisibleChannelsCount(kernel) {
  const cfgJid = normalizeChannelJid(kernel?.config?.channel?.jid)
  return cfgJid ? 1 : 0
}

function getTargetChannels(kernel, sock) {
  const channels = new Set()

  const cfgJid = normalizeChannelJid(kernel?.config?.channel?.jid)
  if (cfgJid) channels.add(cfgJid)

  const targetSock = sock || kernel?.socket
  if (Array.isArray(targetSock?._ch)) {
    for (const item of targetSock._ch) {
      const jid = normalizeChannelJid(item)
      if (jid) channels.add(jid)
    }
  }

  return [...channels]
}

function getConnectedSockets(kernel, currentSock) {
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

  const candidates = [currentSock, kernel?.socket, ...subSockets]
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

async function reactToMessage(sock, jid, message, emoji) {
  const serverId = message.key?.server_id
  const keyId = message.key?.id

  if (serverId && typeof sock.newsletterReactMessage === 'function') {
    try {
      await sock.newsletterReactMessage(jid, String(serverId), emoji)
      return true
    } catch {}
  }

  if (keyId && typeof sock.newsletterReactMessage === 'function') {
    try {
      await sock.newsletterReactMessage(jid, String(keyId), emoji)
      return true
    } catch {}
  }

  if (keyId) {
    try {
      await sock.sendMessage(
        jid,
        { react: { text: emoji, key: { remoteJid: jid, fromMe: false, id: String(keyId) } } },
        { newsletter: true }
      )
      return true
    } catch {}
  }

  return false
}

async function handleIncomingChannelMessage(kernel, mainSock, msg) {
  if (!state.enabled) return
  const jid = msg?.key?.remoteJid
  if (!jid || !jid.endsWith('@newsletter')) return

  const targetChannels = getTargetChannels(kernel, mainSock)
  if (!targetChannels.includes(jid)) return

  const stateKey = String(msg.key?.server_id || msg.key?.id || '')
  if (!stateKey) return

  const dedupKey = `${jid}:${stateKey}`
  if (state.lastReacted.get(jid) === stateKey || state.inFlight.has(dedupKey)) return
  state.inFlight.add(dedupKey)

  try {
    const initialDelay =
      INITIAL_REACT_DELAY_MIN_MS +
      Math.random() * (INITIAL_REACT_DELAY_MAX_MS - INITIAL_REACT_DELAY_MIN_MS)
    await sleep(initialDelay)

    if (!state.enabled || state.lastReacted.get(jid) === stateKey) return

    const sockets = getConnectedSockets(kernel, mainSock)
    let successCount = 0

    for (const sock of sockets) {
      if (!state.enabled) break
      const emoji = getRandomEmoji()
      const ok = await reactToMessage(sock, jid, msg, emoji)
      if (ok) successCount++
      await sleep(BETWEEN_BOTS_MIN_MS + Math.random() * (BETWEEN_BOTS_MAX_MS - BETWEEN_BOTS_MIN_MS))
    }

    if (successCount > 0) {
      state.lastReacted.set(jid, stateKey)
    }
  } catch {} finally {
    state.inFlight.delete(dedupKey)
  }
}

export function attachAutoChannelReact(kernel) {
  const sock = kernel?.socket
  if (!sock?.ev) return false

  if (state.attachedSock === sock) return true

  if (state.attachedSock?.ev && state.upsertHandler) {
    try {
      state.attachedSock.ev.off('messages.upsert', state.upsertHandler)
    } catch {}
  }

  state.upsertHandler = async ({ messages }) => {
    if (!state.enabled || !Array.isArray(messages)) return
    for (const msg of messages) {
      handleIncomingChannelMessage(kernel, sock, msg).catch(() => {})
    }
  }

  sock.ev.on('messages.upsert', state.upsertHandler)
  state.attachedSock = sock
  return true
}

export default defineUnit({
  id: 'owner.auto_channel_react',
  category: 'owner',
  description: {
    ar: 'تفعيل أو إيقاف التفاعل التلقائي على منشورات القنوات بكل البوتات المتصلة',
    en: 'Start, stop, or check status of auto-reacting to channel posts with all connected bots'
  },
  access: {
    role: 'owner',
    scope: 'all',
    cooldown: 2
  },
  actions: {
    default: {
      triggers: {
        ar: ['تشغيل_تفاعل', 'ايقاف_تفاعل', 'إيقاف_تفاعل', 'حالة_تفاعل', 'تفاعل_تلقائي'],
        en: ['autoreact', 'startreact', 'stopreact', 'reactstatus']
      }
    }
  },
  messages: {
    ar: {
      started: '✅ *تم تشغيل التفاعل التلقائي على القنوات.*\n📢 *عدد القنوات:* {channels}\n🤖 *البوتات المتصلة:* {bots}',
      stopped: '🛑 *تم إيقاف التفاعل التلقائي على القنوات.*',
      status: '📊 *حالة التفاعل التلقائي:*\n\n• *الحالة:* {state}\n• *عدد القنوات:* {channels}\n• *البوتات المتصلة:* {bots}',
      on: 'يعمل ✅',
      off: 'متوقف ❌'
    },
    en: {
      started: '✅ *Auto channel reaction started.*\n📢 *Channels:* {channels}\n🤖 *Connected Bots:* {bots}',
      stopped: '🛑 *Auto channel reaction stopped.*',
      status: '📊 *Auto Channel Reaction Status:*\n\n• *Status:* {state}\n• *Channels:* {channels}\n• *Connected Bots:* {bots}',
      on: 'Running ✅',
      off: 'Stopped ❌'
    }
  },
  hooks: {
    async passive(ctx) {
      if (state.enabled && ctx.kernel?.socket && state.attachedSock !== ctx.kernel.socket) {
        attachAutoChannelReact(ctx.kernel)
      }
      return false
    }
  },
  async execute(ctx) {
    const cmd = ctx.command.toLowerCase()
    const arg = String(ctx.args[0] || '').toLowerCase()

    const visibleChannels = getVisibleChannelsCount(ctx.kernel)
    const bots = getConnectedSockets(ctx.kernel, ctx.sock).length

    if (
      cmd === 'ايقاف_تفاعل' ||
      cmd === 'إيقاف_تفاعل' ||
      cmd === 'stopreact' ||
      ['off', 'stop', '0', 'ايقاف', 'إيقاف', 'تعطيل'].includes(arg)
    ) {
      state.enabled = false
      return ctx.reply(ctx.t('stopped'))
    }

    if (
      cmd === 'تشغيل_تفاعل' ||
      cmd === 'startreact' ||
      ['on', 'start', '1', 'تشغيل', 'تفعيل'].includes(arg)
    ) {
      state.enabled = true
      attachAutoChannelReact(ctx.kernel)
      return ctx.reply(ctx.t('started', { channels: visibleChannels, bots }))
    }

    if (state.enabled) attachAutoChannelReact(ctx.kernel)

    return ctx.reply(
      ctx.t('status', {
        state: state.enabled ? ctx.t('on') : ctx.t('off'),
        channels: visibleChannels,
        bots
      })
    )
  }
})