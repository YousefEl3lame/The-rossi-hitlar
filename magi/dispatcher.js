import chalk from 'chalk'
import urlRegexSafe from 'url-regex-safe'
import { extractNumber, formatDuration, normalizeJid, pickRandom } from './socket.js'
import { getSubBotMode } from './subbotSettings.js'
import { containsBadWord } from './badwords.js'
import { generateMemberCard } from '../units/toggles/welcome.js'
import { cacheMessageForAntiDelete, handleAntiDelete } from '../units/toggles/antidelete.js'

const INTERACTIVE_TYPES = new Set([
  'buttonsResponseMessage',
  'templateButtonReplyMessage',
  'listResponseMessage',
  'interactiveResponseMessage'
])

const IGNORED_BOT_ID_PREFIXES = ['EVO', 'Lyru-', 'EvoGlobalBot-', 'B24E', 'FizzxyTheGreat-']
const SILENT_LOG_TYPES = new Set([
  'protocolMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
  'reactionMessage'
])

const MEDIA_LABELS = Object.freeze({
  imageMessage: 'IMAGE',
  videoMessage: 'VIDEO',
  audioMessage: 'AUDIO',
  stickerMessage: 'STICKER',
  documentMessage: 'DOC'
})

const URL_PATTERN = urlRegexSafe({ strict: false })
const WA_LINK_PATTERN = /(?:https?:\/\/)?(?:chat\.whatsapp\.com\/[A-Za-z0-9]{10,}|(?:www\.)?whatsapp\.com\/channel\/[A-Za-z0-9_-]{10,})/i
const cooldownMap = new Map()
const pendingGroupFetch = new Map()

function clearGroupCache(kernel, chatJid) {
  const groupsCache = kernel?.caches?.groups
  if (!groupsCache || !chatJid) return
  if (typeof groupsCache.delete === 'function') groupsCache.delete(chatJid)
  else if (typeof groupsCache.del === 'function') groupsCache.del(chatJid)
}

function isBotInParticipants(sock, participants = []) {
  if (!sock?.user || !Array.isArray(participants) || !participants.length) return false
  const botIds = new Set(
    [
      normalizeJid(sock.user.jid),
      normalizeJid(sock.user.id),
      normalizeJid(sock.user.lid)
    ].filter(Boolean)
  )
  const botNum = extractNumber(sock.user.jid || sock.user.id)

  return participants.some((entry) => {
    const rawIds = typeof entry === 'string'
      ? [entry]
      : [entry?.id, entry?.jid, entry?.lid]
    return rawIds.some((val) => {
      const norm = normalizeJid(val || '')
      if (!norm) return false
      return botIds.has(norm) || (botNum && extractNumber(norm) === botNum)
    })
  })
}

function getEnabledProtections(chatData, lang) {
  const list = []
  if (chatData?.antilink) list.push(lang === 'en' ? 'Anti-Link' : 'منع الروابط')
  if (chatData?.antiwa) list.push(lang === 'en' ? 'Anti-WhatsApp Links' : 'منع روابط واتساب')
  if (chatData?.antichannel) list.push(lang === 'en' ? 'Anti-Channel Forward' : 'منع توجيه القنوات')
  if (chatData?.antibadwords) list.push(lang === 'en' ? 'Anti-Badwords' : 'منع الألفاظ المسيئة')
  return list
}

function logIncomingMessage(envelope, kernel, sock) {
  if (kernel?.isSubUnit || sock?.isSubUnit) return
  if (kernel.config.public?.logMessages === false) return
  if (SILENT_LOG_TYPES.has(envelope.type)) return
  if (!envelope.text && !envelope.media) return

  const mediaTag = envelope.media ? `[${MEDIA_LABELS[envelope.media.type] || 'MEDIA'}]` : ''
  const rawText = String(envelope.text || '').replace(/\s+/g, ' ').trim()
  const preview = rawText.length > 140 ? `${rawText.slice(0, 137)}...` : rawText
  const content = [mediaTag, preview].filter(Boolean).join(' ')
  if (!content) return

  const time = new Date().toLocaleTimeString('en-GB', { hour12: false })
  const senderLabel = envelope.pushName || envelope.senderNumber || 'Unknown'
  const scopeTag = envelope.isGroup
    ? `GROUP:${envelope.groupMetadata?.subject || envelope.chat.split('@')[0]}`
    : 'PRIVATE'

  console.log(
    `${chalk.hex('#64748B')(time)} ` +
    `${chalk.hex('#7DD3FC')('[MAIN]')} ` +
    `${chalk.hex('#38BDF8')(`[${scopeTag}]`)} ` +
    `${chalk.hex('#E2E8F0').bold(senderLabel)}${chalk.hex('#64748B')(':')} ` +
    `${chalk.hex('#F8FAFC')(content)}`
  )
}

function resolveTargetFromEnvelope(envelope, sock, cfg, args = [], argIndex = 0) {
  const argDigits = String(args[argIndex] || '').replace(/\D/g, '')
  const rawCandidate =
    envelope.mentions[0] ||
    envelope.quoted?.sender ||
    (argDigits.length >= 7 ? `${argDigits}@s.whatsapp.net` : '')

  const clean = normalizeJid(rawCandidate)
  const digits = extractNumber(clean)
  if (!digits) return null

  const participants = envelope.groupMetadata?.participants || []
  const matched = participants.find((p) => {
    const pid = normalizeJid(p.id || '')
    const pjid = normalizeJid(p.jid || '')
    const plid = normalizeJid(p.lid || '')
    return (
      pid === clean ||
      pjid === clean ||
      plid === clean ||
      extractNumber(pid) === digits ||
      extractNumber(pjid) === digits ||
      extractNumber(plid) === digits
    )
  })

  const jid = normalizeJid(matched?.id || matched?.jid || clean)
  const ids = [...new Set(
    [clean, matched?.id, matched?.jid, matched?.lid]
      .map((x) => normalizeJid(x || ''))
      .filter(Boolean)
  )]

  const botIds = new Set(
    [
      normalizeJid(sock.user?.jid),
      normalizeJid(sock.user?.id),
      normalizeJid(sock.user?.lid)
    ].filter(Boolean)
  )
  const botNum = extractNumber(sock.user?.jid || sock.user?.id)
  const ownerNums = new Set((cfg.owners || []).map((n) => String(n).replace(/\D/g, '')))

  let protectedReason = null
  if (ids.some((id) => botIds.has(id) || (botNum && extractNumber(id) === botNum))) {
    protectedReason = 'bot'
  } else if (ids.some((id) => ownerNums.has(extractNumber(id)))) {
    protectedReason = 'owner'
  } else if (matched?.admin === 'superadmin') {
    protectedReason = 'creator'
  }

  return {
    jid,
    number: extractNumber(jid),
    ids,
    participant: matched || null,
    isAdmin: Boolean(matched?.admin === 'admin' || matched?.admin === 'superadmin'),
    isCreator: matched?.admin === 'superadmin',
    protectedReason
  }
}

function containsUrl(text) {
  if (!text) return false
  URL_PATTERN.lastIndex = 0
  return URL_PATTERN.test(text)
}

function containsWhatsAppLink(text) {
  return Boolean(text && WA_LINK_PATTERN.test(text))
}

function isChannelForward(raw) {
  const msg = raw?.message
  if (!msg || typeof msg !== 'object') return false
  const inner =
    msg.ephemeralMessage?.message ||
    msg.viewOnceMessage?.message ||
    msg.viewOnceMessageV2?.message ||
    msg
  for (const val of Object.values(inner)) {
    if (val && typeof val === 'object' && val.contextInfo?.forwardedNewsletterMessageInfo) {
      return true
    }
  }
  return false
}

function isIgnoredMessageId(id) {
  if (!id) return false
  if (IGNORED_BOT_ID_PREFIXES.some((p) => id.startsWith(p))) return true
  if (id.startsWith('BAE5') && id.length === 16) return true
  if (id.startsWith('8SCO') && id.length === 20) return true
  return false
}

function interpolate(template, vars) {
  if (!vars || typeof vars !== 'object') return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => {
    return name in vars && vars[name] !== undefined && vars[name] !== null
      ? String(vars[name])
      : match
  })
}

function lookupUnitMessage(unit, lang, key, defaultLang) {
  const msgs = unit?.messages
  if (!msgs || typeof msgs !== 'object') return undefined
  const order = [lang, defaultLang, 'ar', 'en']
  const parts = String(key).split('.')

  for (const code of order) {
    const dict = msgs[code]
    if (!dict || typeof dict !== 'object') continue
    if (typeof dict[key] === 'string') return dict[key]
    let cursor = dict
    for (const part of parts) {
      if (cursor == null || typeof cursor !== 'object' || !(part in cursor)) {
        cursor = undefined
        break
      }
      cursor = cursor[part]
    }
    if (typeof cursor === 'string') return cursor
  }
  return undefined
}

function createHybridTranslator(unit, lang, i18n, defaultLang) {
  const fn = (key, vars = {}) => {
    const localTemplate = lookupUnitMessage(unit, lang, key, defaultLang)
    if (localTemplate !== undefined) {
      return interpolate(localTemplate, vars)
    }
    return i18n.translate(lang, key, vars)
  }
  fn.lang = lang
  return fn
}

function parseCommandInput(text, type, cfg) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return null

  const prefixes = Array.isArray(cfg.prefixes) && cfg.prefixes.length ? cfg.prefixes : ['.']
  const wakeWords = Array.isArray(cfg.wakeWords) ? cfg.wakeWords : []

  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      const body = trimmed.slice(prefix.length).trim()
      if (!body) return null
      const parts = body.split(/\s+/)
      return {
        prefix,
        rawCommand: parts[0],
        args: parts.slice(1),
        text: body.slice(parts[0].length).trim(),
        explicit: true
      }
    }
  }

  if (INTERACTIVE_TYPES.has(type)) {
    const parts = trimmed.split(/\s+/)
    return {
      prefix: prefixes[0],
      rawCommand: parts[0],
      args: parts.slice(1),
      text: trimmed.slice(parts[0].length).trim(),
      explicit: true
    }
  }

  const lower = trimmed.toLowerCase()
  for (const word of wakeWords) {
    const cleanWord = String(word || '').toLowerCase().trim()
    if (!cleanWord) continue
    if (lower.startsWith(`${cleanWord} `)) {
      const body = trimmed.slice(cleanWord.length).trim()
      if (!body) return null
      const parts = body.split(/\s+/)
      return {
        prefix: prefixes[0],
        rawCommand: parts[0],
        args: parts.slice(1),
        text: body.slice(parts[0].length).trim(),
        explicit: false
      }
    }
  }

  return null
}

function checkCooldown(sender, unit, user, cfg) {
  const baseSeconds = unit.access.cooldown ?? cfg.public.cooldownSeconds ?? 3
  if (!baseSeconds || baseSeconds <= 0) return 0
  const reduction = (user?.syncRatio || 15) >= 70 ? 0.7 : 1
  const durationMs = Math.max(1000, Math.round(baseSeconds * 1000 * reduction))
  const key = `${sender}:${unit.id}`
  const now = Date.now()
  const expiresAt = cooldownMap.get(key) || 0

  if (expiresAt > now) {
    return Math.ceil((expiresAt - now) / 1000)
  }

  cooldownMap.set(key, now + durationMs)
  if (cooldownMap.size > 5000) {
    for (const [k, exp] of cooldownMap.entries()) {
      if (exp <= now) cooldownMap.delete(k)
    }
  }
  return 0
}

function updateSyncRatio(user) {
  if (!user) return
  const now = Date.now()
  if (user.syncRatio < 100 && now - (user.syncLastGain || 0) >= 60_000) {
    user.syncRatio = Math.min(100, (user.syncRatio || 15) + 1)
    user.syncLastGain = now
  }
}

async function ensureGroupMetadata(sock, kernel, chatJid) {
  const cached = kernel.caches.groups.get(chatJid)
  if (cached) return cached
  if (pendingGroupFetch.has(chatJid)) return pendingGroupFetch.get(chatJid)

  const req = sock.groupMetadata(chatJid)
    .then((meta) => {
      if (meta) kernel.caches.groups.set(chatJid, meta)
      return meta
    })
    .catch(() => null)
    .finally(() => pendingGroupFetch.delete(chatJid))

  pendingGroupFetch.set(chatJid, req)
  return req
}

function isMainBotInGroup(kernel, groupMetadata) {
  const mainSock = kernel?.socket
  if (!mainSock?.user?.id || kernel.state !== 'SYNCHRONIZED') return false

  const participants = groupMetadata?.participants
  if (!Array.isArray(participants) || !participants.length) return false

  const mainIds = new Set(
    [
      normalizeJid(mainSock.user.jid),
      normalizeJid(mainSock.user.id),
      normalizeJid(mainSock.user.lid)
    ].filter(Boolean)
  )
  const mainNum = extractNumber(mainSock.user.jid || mainSock.user.id)

  return participants.some((p) => {
    const pid = normalizeJid(p.id || '')
    const pjid = normalizeJid(p.jid || '')
    const plid = normalizeJid(p.lid || '')
    return (
      mainIds.has(pid) ||
      mainIds.has(pjid) ||
      mainIds.has(plid) ||
      (mainNum && (extractNumber(pid) === mainNum || extractNumber(pjid) === mainNum))
    )
  })
}

function unwrapEditedMessage(raw) {
  const outer = raw?.message
  if (!outer || typeof outer !== 'object') return raw

  const msg = outer.ephemeralMessage?.message || outer
  const protoMsg =
    msg.protocolMessage?.type === 14
      ? msg.protocolMessage
      : msg.editedMessage?.message?.protocolMessage?.type === 14
        ? msg.editedMessage.message.protocolMessage
        : null

  if (!protoMsg?.editedMessage) return raw

  return {
    ...raw,
    key: {
      ...(raw.key || {}),
      ...(protoMsg.key || {}),
      remoteJid: protoMsg.key?.remoteJid || raw.key?.remoteJid,
      participant: protoMsg.key?.participant || raw.key?.participant || raw.participant
    },
    message: protoMsg.editedMessage,
    _isEdited: true
  }
}

async function processSingleMessage(kernel, raw, customSock = null) {
  if (!raw || !raw.message) return
  const sock = customSock || kernel.socket
  if (!sock) return

  // Anti-Delete: التقاط الحذف أولاً، وإلا حفظ الرسالة في الكاش
  if (await handleAntiDelete(kernel, raw, sock)) return
  cacheMessageForAntiDelete(raw)

  const effectiveRaw = unwrapEditedMessage(raw)
  const envelope = sock.wrapMessage(effectiveRaw)
  if (!envelope.chat || envelope.isStatus || envelope.isNewsletter) return
  if (envelope.isBotMessage || isIgnoredMessageId(envelope.id)) return

  const cfg = kernel.config
  logIncomingMessage(envelope, kernel, sock)

  const db = kernel.services.get('database')
  const i18n = kernel.services.get('i18n')
  const loader = kernel.services.get('loader')
  if (!db || !i18n || !loader) return

  const isSubUnit = Boolean(kernel?.isSubUnit || sock?.isSubUnit)

  // Anti-spam: if main bot is online and in the same group, sub-bot stays silent
  if (isSubUnit && envelope.isGroup) {
    const meta = envelope.groupMetadata || (await ensureGroupMetadata(sock, kernel, envelope.chat))
    if (isMainBotInGroup(kernel, meta)) return
  }

  const owners = new Set((cfg.owners || []).map((n) => String(n).replace(/\D/g, '')))
  const isOwner = owners.has(envelope.senderNumber)
  const subUnitPhone = String(sock?.subUnitPhone || '').replace(/\D/g, '')
  const isSubOwner = isSubUnit && (envelope.fromMe || (Boolean(subUnitPhone) && envelope.senderNumber === subUnitPhone))

  // Sub-bot access mode (all / admin / owner)
  if (isSubUnit && !isOwner && !isSubOwner) {
    const subMode = getSubBotMode(subUnitPhone)
    if (subMode === 'owner') return
    if (subMode === 'admin') {
      if (!envelope.isGroup) return
      if (!envelope.groupMetadata) {
        await ensureGroupMetadata(sock, kernel, envelope.chat)
      }
      if (!envelope.isAdmin) return
    }
  }

  const chatData = envelope.isGroup ? db.getChat(envelope.chat) : null

  if (envelope.isGroup && !isOwner) {
    const needsBlacklist = db.isBlacklisted(envelope.sender)
    const needsMute = Array.isArray(chatData?.muted) && chatData.muted.includes(envelope.sender)
    const needsAntilink = Boolean(chatData?.antilink) && containsUrl(envelope.text)
    const needsAntiWa = Boolean(chatData?.antiwa) && containsWhatsAppLink(envelope.text)
    const needsAntiChannel = Boolean(chatData?.antichannel) && isChannelForward(effectiveRaw)
    const needsAntiBadwords = Boolean(chatData?.antibadwords) && containsBadWord(envelope.text, chatData?.customBadwords)

    if (needsBlacklist || needsMute || needsAntilink || needsAntiWa || needsAntiChannel || needsAntiBadwords) {
      if (!envelope.groupMetadata) {
        await ensureGroupMetadata(sock, kernel, envelope.chat)
      }

      const modUser = db.getUser(envelope.sender, envelope.pushName)
      const modLang = i18n.resolveLanguage({ user: modUser, chat: chatData, senderNumber: envelope.senderNumber })
      const modT = i18n.createTranslator(modLang)

      if (needsBlacklist && envelope.isBotAdmin && !envelope.isAdmin) {
        await sock.groupParticipantsUpdate(envelope.chat, [envelope.sender], 'remove').catch(() => {})
        await sock.sendMessage(envelope.chat, {
          text: modT('group.blacklistKick'),
          mentions: [envelope.sender]
        }).catch(() => {})
        return
      }

      if (needsMute && !envelope.isAdmin) {
        if (envelope.isBotAdmin) await envelope.remove().catch(() => {})
        return
      }

      if ((needsAntilink || needsAntiWa || needsAntiChannel || needsAntiBadwords) && !envelope.isAdmin) {
        // لو فشل جلب بيانات الجروب مؤقتاً لا تتصرف بشكل خاطئ
        if (!envelope.groupMetadata) return

        // لو البوت مش أدمن: إيقاف مؤقت للحماية بدون مسح أو عدّ تحذيرات
        if (!envelope.isBotAdmin) {
          if (chatData.protectionPaused) return

          chatData.protectionPaused = true
          db?.markDirty?.()

          const activeProtections = getEnabledProtections(chatData, modLang)
          const listStr = activeProtections.join(modLang === 'en' ? ', ' : '، ')

          const notice = modLang === 'en'
            ? `⚠️ *Protection Paused Automatically*\n\nThe bot is no longer an admin and cannot delete violating messages.\nActive protection (*${listStr}*) has been paused until the bot is promoted to admin again.`
            : `⚠️ *تم إيقاف الحماية مؤقتاً*\n\nتم إزالة البوت من الإشراف (الأدمن)، وبالتالي لا يستطيع حذف الرسائل المخالفة.\nسوف يتم إيقاف الحماية (*${listStr}*) مؤقتاً إلى حين رجوع البوت للأدمن مرة أخرى.`

          await sock.sendMessage(envelope.chat, { text: notice }).catch(() => {})
          return
        }

        // لو البوت رجع أدمن بالفعل وكانت الحماية متوقفة مؤقتاً، أعد تفعيلها تلقائياً
        if (chatData.protectionPaused) {
          chatData.protectionPaused = false
          db?.markDirty?.()
        }

        await envelope.remove().catch(() => {})

        const mentionJid = envelope.sender
        const mentionTag = `@${extractNumber(mentionJid)}`
        const maxWarnings = Number(chatData?.maxWarnings) || 3

        if (!chatData.warnings || typeof chatData.warnings !== 'object') {
          chatData.warnings = {}
        }

        const nextCount = (Number(chatData.warnings[mentionJid]) || 0) + 1
        chatData.warnings[mentionJid] = nextCount
        db?.markDirty?.()

        const reason = needsAntiBadwords
          ? { ar: 'استخدام ألفاظ غير لائقة', en: 'Using profanity' }
          : needsAntiChannel
            ? { ar: 'إعادة التوجيه من القنوات', en: 'Forwarding from channels' }
            : needsAntiWa
              ? { ar: 'إرسال روابط واتساب', en: 'Posting WhatsApp links' }
              : { ar: 'إرسال روابط ممنوعة', en: 'Posting prohibited links' }

        if (nextCount >= maxWarnings && envelope.isBotAdmin) {
          delete chatData.warnings[mentionJid]
          db?.markDirty?.()

          const kickText = modLang === 'en'
            ? `🚫 ${mentionTag} reached *${maxWarnings}/${maxWarnings}* warnings (${reason.en}) and has been removed from the group.`
            : `🚫 العضو ${mentionTag} وصل للحد الأقصى من التحذيرات (*${maxWarnings}/${maxWarnings}*) بسبب *${reason.ar}* وتم طرده من الجروب.`

          await sock.sendMessage(envelope.chat, {
            text: kickText,
            mentions: [mentionJid]
          }).catch(() => {})

          await sock.groupParticipantsUpdate(envelope.chat, [mentionJid], 'remove').catch(() => {})
          return
        }

        const warnText = modLang === 'en'
          ? `⚠️ *Warning (${nextCount}/${maxWarnings})*\n👤 ${mentionTag}\n📌 Reason: ${reason.en}\n\nReaching ${maxWarnings} warnings results in an automatic kick.`
          : `⚠️ *تحذير (${nextCount}/${maxWarnings})*\n👤 ${mentionTag}\n📌 السبب: ${reason.ar}\n\nعند الوصول إلى ${maxWarnings} تحذيرات سيتم الطرد تلقائياً.`

        const warn = await sock.sendMessage(envelope.chat, {
          text: warnText,
          mentions: [mentionJid]
        }).catch(() => null)

        if (warn?.key) {
          setTimeout(() => {
            sock.sendMessage(envelope.chat, { delete: warn.key }).catch(() => {})
          }, 8000)
        }
        return
      }
    }
  }

  if (effectiveRaw._isEdited) return

  if (cfg.public.autoRead) {
    sock.readMessages([envelope.key]).catch(() => {})
  }

  const passiveUnits = loader.getPassiveUnits()
  const parsed = parseCommandInput(envelope.text, envelope.type, cfg)
  if (!parsed && passiveUnits.length === 0) return

  const resolved = parsed ? loader.resolveTrigger(parsed.rawCommand) : null
  if (!resolved && passiveUnits.length === 0 && !parsed?.explicit) return

  const user = db.getUser(envelope.sender, envelope.pushName)
  const lang = i18n.resolveLanguage({ user, chat: chatData, senderNumber: envelope.senderNumber })
  const baseT = i18n.createTranslator(lang)
  const isPremium = isOwner || Boolean(user.premium && (!user.premiumUntil || user.premiumUntil > Date.now()))

  const buildContext = (unit = null, extra = {}) => {
    const t = unit ? createHybridTranslator(unit, lang, i18n, cfg.languages.default) : baseT
    const cmdArgs = extra.args || []
    return {
      kernel,
      sock,
      isSubUnit,
      isSubOwner,
      config: cfg,
      db,
      i18n,
      loader,
      msg: envelope,
      raw,
      id: envelope.id,
      chat: envelope.chat,
      sender: envelope.sender,
      senderNumber: envelope.senderNumber,
      pushName: envelope.pushName || user.name || envelope.senderNumber,
      isGroup: envelope.isGroup,
      isAdmin: envelope.isAdmin,
      isBotAdmin: envelope.isBotAdmin,
      isOwner,
      isPremium,
      user,
      chatData,
      lang,
      t,
      quoted: envelope.quoted,
      media: envelope.media,
      mentions: envelope.mentions,
      latency: Math.max(1, Date.now() - envelope.timestamp),
      normalizeJid,
      extractNumber,
      formatDuration,
      pickRandom,
      resolveTarget: (argIndex = 0) => resolveTargetFromEnvelope(envelope, sock, cfg, cmdArgs, argIndex),
      reply: (text, opts = {}) => envelope.reply(text, opts),
      react: (emoji) => envelope.react(emoji),
      send: (content, opts = {}) => sock.sendMessage(envelope.chat, content, opts),
      sendMedia: (src, opts = {}) => sock.sendMedia(envelope.chat, src, { quoted: envelope, ...opts }),
      interactive: () => sock.interactive(),
      buttonV2: () => sock.buttonV2(),
      rich: (opts) => sock.rich(opts),
      ...extra
    }
  }

  if (passiveUnits.length > 0) {
    if (envelope.isGroup && !envelope.groupMetadata) {
      await ensureGroupMetadata(sock, kernel, envelope.chat)
    }
    for (const passiveUnit of passiveUnits) {
      try {
        const stop = await passiveUnit.hooks.passive(buildContext(passiveUnit))
        if (stop === true) return
      } catch (err) {
        console.error(`[Passive Error] ${passiveUnit.id}:`, err.message)
      }
    }
  }

  if (!parsed) return

  if (!resolved) {
    if (parsed.explicit && !user.banned && !chatData?.banned) {
      const suggestion = loader.suggestTrigger(parsed.rawCommand, lang)
      if (suggestion) {
        await envelope.reply(baseT('guard.didYouMean', { suggestion: `${parsed.prefix}${suggestion}` })).catch(() => {})
      }
    }
    return
  }

  if (envelope.isGroup && !envelope.groupMetadata) {
    await ensureGroupMetadata(sock, kernel, envelope.chat)
  }

  const { unit, action } = resolved

  if (user.banned && !isOwner) {
    await envelope.reply(baseT('guard.banned')).catch(() => {})
    return
  }

  if (chatData?.banned && !isOwner && unit.id !== 'admin.banchat') {
    return
  }

  if (chatData?.adminOnly && envelope.isGroup && !isOwner && !envelope.isAdmin) {
    return
  }

  if (unit.access.role === 'owner' && !isOwner) {
    await envelope.reply(baseT('guard.ownerOnly')).catch(() => {})
    return
  }

  if (unit.access.scope === 'group' && !envelope.isGroup) {
    await envelope.reply(baseT('guard.groupOnly')).catch(() => {})
    return
  }

  if (unit.access.scope === 'private' && envelope.isGroup) {
    await envelope.reply(baseT('guard.privateOnly')).catch(() => {})
    return
  }

  if (unit.access.botAdmin && envelope.isGroup && !envelope.isBotAdmin) {
    await envelope.reply(baseT('guard.botAdmin')).catch(() => {})
    return
  }

  if (unit.access.role === 'admin' && envelope.isGroup && !envelope.isAdmin && !isOwner) {
    await envelope.reply(baseT('guard.adminOnly')).catch(() => {})
    return
  }

  if (unit.access.premium && !isPremium) {
    await envelope.reply(baseT('guard.premiumOnly')).catch(() => {})
    return
  }

  if (!isOwner) {
    const waitSec = checkCooldown(envelope.sender, unit, user, cfg)
    if (waitSec > 0) {
      await envelope.reply(baseT('guard.cooldown', { seconds: waitSec })).catch(() => {})
      return
    }
  }

  const ctx = buildContext(unit, {
    prefix: parsed.prefix,
    command: parsed.rawCommand,
    action,
    args: parsed.args,
    text: parsed.text
  })

  try {
    if (unit.hooks.before) {
      const proceed = await unit.hooks.before(ctx)
      if (proceed === false) return
    }

    if (unit.execute) {
      await unit.execute(ctx)
    }

    db.recordCommandStat(unit.id)
    user.commandsUsed = (user.commandsUsed || 0) + 1
    updateSyncRatio(user)

    if (unit.hooks.after) {
      await unit.hooks.after(ctx)
    }
  } catch (err) {
    console.error(`[Unit Error] ${unit.id}:`, err)
    await envelope.reply(baseT('guard.error')).catch(() => {})
  }
}

export async function dispatch(kernel, packet, customSock = null) {
  const messages = packet?.messages
  if (!Array.isArray(messages) || messages.length === 0) return
  await Promise.allSettled(messages.map((raw) => processSingleMessage(kernel, raw, customSock)))
}

export async function onParticipantsUpdate(kernel, event, customSock = null) {
  const sock = customSock || kernel.socket
  const db = kernel.services.get('database')
  const i18n = kernel.services.get('i18n')
  if (!sock || !db || !i18n || !event?.id) return

  if (event.action === 'promote' || event.action === 'demote') {
    clearGroupCache(kernel, event.id)
  }

  if ((kernel?.isSubUnit || sock?.isSubUnit) && event.id.endsWith('@g.us')) {
    const meta = kernel.caches.groups.get(event.id) || (await ensureGroupMetadata(sock, kernel, event.id))
    if (isMainBotInGroup(kernel, meta)) return
  }

  const chatData = db.getChat(event.id)
  const participants = Array.isArray(event.participants) ? event.participants : []
  const lang = i18n.resolveLanguage({ chat: chatData })

  // استئناف الحماية تلقائياً بمجرد رجوع البوت للأدمن
  if (event.action === 'promote' && chatData.protectionPaused && isBotInParticipants(sock, participants)) {
    chatData.protectionPaused = false
    db?.markDirty?.()

    const activeProtections = getEnabledProtections(chatData, lang)
    if (activeProtections.length > 0) {
      const listStr = activeProtections.join(lang === 'en' ? ', ' : '، ')
      const resumeMsg = lang === 'en'
        ? `✅ *Protection Resumed Automatically*\n\nThe bot is an admin again. Active protection (*${listStr}*) is now back online.`
        : `✅ *تمت إعادة تفعيل الحماية تلقائياً*\n\nرجع البوت أدمن تاني، وتم استئناف أوامر الحماية المفعّلة (*${listStr}*).`

      await sock.sendMessage(event.id, { text: resumeMsg }).catch(() => {})
    }
  }

  if (!chatData.welcome && !chatData.detect) return
  if (!participants.length) return

  const t = i18n.createTranslator(lang)

  let groupName = ''
  if (event.action === 'add' && chatData.welcome) {
    const meta = await ensureGroupMetadata(sock, kernel, event.id)
    groupName = meta?.subject || ''
  }

  for (const entry of participants) {
    const jid = normalizeJid(typeof entry === 'string' ? entry : entry?.id || entry?.jid || '')
    if (!jid) continue
    const mentionTag = `@${extractNumber(jid)}`
    let text = ''

    if (event.action === 'add' && chatData.welcome) {
      text = chatData.welcomeText
        ? chatData.welcomeText.replace(/@user/gi, mentionTag).replace(/@group/gi, groupName)
        : t('group.welcome', { user: mentionTag, group: groupName })
    } else if (event.action === 'remove' && chatData.welcome) {
      text = chatData.byeText
        ? chatData.byeText.replace(/@user/gi, mentionTag)
        : t('group.bye', { user: mentionTag })
    } else if (event.action === 'promote' && chatData.detect) {
      text = chatData.promoteText
        ? chatData.promoteText.replace(/@user/gi, mentionTag)
        : t('group.promote', { user: mentionTag })
    } else if (event.action === 'demote' && chatData.detect) {
      text = chatData.demoteText
        ? chatData.demoteText.replace(/@user/gi, mentionTag)
        : t('group.demote', { user: mentionTag })
    }

    if (text) {
      if ((event.action === 'add' || event.action === 'remove') && chatData.welcome) {
        const cardType = event.action === 'add' ? 'welcome' : 'bye'
        const card = await generateMemberCard(sock, jid, { type: cardType, lang }).catch(() => null)
        if (card) {
          await sock.sendMessage(event.id, { image: card, caption: text, mentions: [jid] }).catch(() => {})
          continue
        }
      }
      await sock.sendMessage(event.id, { text, mentions: [jid] }).catch(() => {})
    }
  }
}

export async function onGroupsUpdate() {
  return
}

export default {
  dispatch,
  onParticipantsUpdate,
  onGroupsUpdate
}