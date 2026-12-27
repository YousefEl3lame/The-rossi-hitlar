import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pino from 'pino'
import NodeCache from 'node-cache'
import { Boom } from '@hapi/boom'
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore
} from '@whiskeysockets/baileys'
import {
  initAuthStore,
  useSQLiteAuthState,
  hasAuthSession,
  listAuthSessions,
  deleteAuthSession,
  writeRawKey
} from './authStore.js'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const activeSubUnits = new Map()
const activePairings = new Set()
const SILENT_LOGGER = pino({ level: 'silent' })
const FATAL_LOGGER = pino({ level: 'fatal' })

let kernelRef = null
let cachedWaVersion = null
let waVersionPromise = null
let isReconnectingAll = false

const DEFAULT_MAX_SUBUNITS = 100
const DEFAULT_MAX_CONCURRENT_PAIRINGS = 3
const MAX_RECONNECT_ATTEMPTS = 5
const STAGGER_DELAY_MS = 500

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function cleanPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '')
  if (/^01[0125]\d{8}$/.test(digits)) return `2${digits}`
  return digits.length >= 7 && digits.length <= 15 ? digits : null
}

function getMaxSubUnits(kernel) {
  return Number(kernel?.config?.subunits?.max || DEFAULT_MAX_SUBUNITS)
}

function getMaxConcurrentPairings(kernel) {
  return Number(kernel?.config?.subunits?.maxConcurrentPairings || DEFAULT_MAX_CONCURRENT_PAIRINGS)
}

async function getWaVersion() {
  if (cachedWaVersion) return cachedWaVersion
  if (!waVersionPromise) {
    waVersionPromise = fetchLatestBaileysVersion()
      .then(({ version }) => {
        cachedWaVersion = version
        return version
      })
      .finally(() => {
        waVersionPromise = null
      })
  }
  return waVersionPromise
}

function autoMigrateLegacyFolders(subSessionsDir) {
  if (!fs.existsSync(subSessionsDir)) return 0
  const entries = fs.readdirSync(subSessionsDir, { withFileTypes: true })
  let migrated = 0

  for (const dir of entries) {
    if (!dir.isDirectory()) continue
    const phone = dir.name
    if (hasAuthSession(phone)) continue

    const dirPath = path.join(subSessionsDir, phone)
    const credsFile = path.join(dirPath, 'creds.json')
    if (!fs.existsSync(credsFile)) continue

    const files = fs.readdirSync(dirPath).filter((f) => f.endsWith('.json'))
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(dirPath, file), 'utf8')
        const keyId = file.slice(0, -5).replace(/__/g, '/')
        writeRawKey(phone, keyId, raw)
      } catch {}
    }
    migrated++
  }

  return migrated
}

function destroyEntryResources(entry) {
  if (!entry) return
  if (entry.reconnectTimer) {
    clearTimeout(entry.reconnectTimer)
    entry.reconnectTimer = null
  }
  if (entry.pairTimer) {
    clearTimeout(entry.pairTimer)
    entry.pairTimer = null
  }
  if (entry.sock) {
    try { entry.sock.ev?.removeAllListeners?.() } catch {}
    try { entry.sock.ws?.close?.() } catch {}
    entry.sock = null
  }
  // نغلق كاش signal الخاص بالبوت الفرعي فقط (أما retry و devices فمشتركة مع الـ Kernel)
  if (entry.caches) {
    try { entry.caches.signal?.close?.() } catch {}
    entry.caches = null
  }
}

async function sendSubWelcomeMessage(kernel, sock, selfNum, selfJid) {
  if (!selfNum || selfNum === 'unknown') return

  try {
    const cfg = kernel.config || {}
    const db = kernel.services.get('database')
    const i18n = kernel.services.get('i18n')

    const lidNum = sock.user?.lid?.split(':')[0]?.split('@')[0]
    const selfUser = db?.getUser?.(selfJid)
    const lidUser = lidNum ? db?.getUser?.(`${lidNum}@lid`) : null
    const activeUser = selfUser?.lang ? selfUser : lidUser
    const lang = i18n?.resolveLanguage?.({ user: activeUser, senderNumber: selfNum }) || cfg.languages?.default || 'ar'
    const isEn = lang === 'en'

    const botName = cfg.bot?.name || '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹'
    const prefix = (Array.isArray(cfg.prefixes) && cfg.prefixes[0]) || cfg.bot?.prefix || '.'
    const channelName = cfg.channel?.name || botName

    const lines = isEn
      ? [
          '✅ *Connected Successfully!*',
          '',
          `🤖 *Bot:* ${botName}`,
          `📱 *Number:* +${selfNum}`,
          '⚡ *Status:* Online & Ready',
          '',
          `💡 Type *${prefix}menu* to get started.`
        ]
      : [
          '✅ *تم اتصال البوت بنجاح!*',
          '',
          `🤖 *البوت:* ${botName}`,
          `📱 *الرقم:* +${selfNum}`,
          '⚡ *الحالة:* متصل ويعمل الآن',
          '',
          `💡 اكتب *${prefix}اوامر* أو *${prefix}menu* للبدء.`
        ]

    if (cfg.channel?.enabled && cfg.channel?.jid) {
      lines.push(
        '',
        isEn ? `📢 *Bot Channel:* ${channelName}` : `📢 *قناة البوت:* ${channelName}`
      )
      lines.push(`🔗 ${cfg.channel.url || 'https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336'}`)
    }

    const caption = lines.join('\n')
    const rawImg = cfg.appearance?.bootImage || cfg.appearance?.replyCard?.thumbnail || './image/text.png'
    const resolvedImg = /^https?:\/\//i.test(rawImg) ? rawImg : path.resolve(ROOT_DIR, rawImg)
    const hasImage = /^https?:\/\//i.test(resolvedImg) || fs.existsSync(resolvedImg)

    if (hasImage) {
      await sock.sendMessage(selfJid, {
        image: { url: resolvedImg },
        caption
      })
    } else {
      await sock.sendMessage(selfJid, { text: caption })
    }
  } catch (err) {
    console.error(`[SUB:${selfNum}] Welcome message failed:`, err.message)
  }
}

export function sweepSubUnitCaches() {
  for (const entry of activeSubUnits.values()) {
    try { entry.caches?.signal?._checkData?.(false) } catch {}
  }
}

export async function initSubUnits(kernel) {
  kernelRef = kernel
  await fsp.mkdir(kernel.paths.subSessions, { recursive: true })
  const dbPath = path.join(kernel.paths.subSessions, 'subunits.db')
  initAuthStore(dbPath)

  const migrated = autoMigrateLegacyFolders(kernel.paths.subSessions)
  const totalSaved = listAuthSessions().length
  console.log(
    `[SUB] SQLite ready (${dbPath}) | Migrated: ${migrated} | Saved sessions: ${totalSaved}`
  )

  getWaVersion().catch(() => {})
  return { active: activeSubUnits.size, max: getMaxSubUnits(kernel) }
}

export async function startSubUnit(kernel, rawPhone, callbacks = {}) {
  const k = kernel || kernelRef
  if (!k) throw new Error('Kernel not initialized')

  const phone = cleanPhone(rawPhone)
  if (!phone) throw new Error('Invalid phone number')

  const maxLimit = getMaxSubUnits(k)
  if (!activeSubUnits.has(phone) && activeSubUnits.size >= maxLimit) {
    throw new Error(`Sub-bot limit reached (${maxLimit})`)
  }

  const existing = activeSubUnits.get(phone)
  if (existing && (existing.status === 'open' || existing.status === 'connecting')) {
    return existing
  }

  const isNewPair = !hasAuthSession(phone)

  if (isNewPair) {
    const maxConcurrent = getMaxConcurrentPairings(k)
    if (!activePairings.has(phone) && activePairings.size >= maxConcurrent) {
      throw new Error('السيرفر مشغول بعمليات تنصيب أخرى حالياً، حاول بعد 10 ثواني.')
    }
    activePairings.add(phone)
    setTimeout(() => activePairings.delete(phone), 35_000)
  }

  const entry = existing || {
    phone,
    status: 'connecting',
    attempts: 0,
    connectedAt: null,
    notifiedOpen: false,
    sock: null,
    caches: null,
    reconnectTimer: null,
    pairTimer: null,
    stopped: false
  }

  entry.stopped = false
  entry.status = 'connecting'
  activeSubUnits.set(phone, entry)

  await openSubSocket(k, entry, callbacks)
  return entry
}

async function openSubSocket(kernel, entry, callbacks = {}) {
  if (entry.stopped) return

  destroyEntryResources(entry)

  const { state, saveCreds } = useSQLiteAuthState(entry.phone)
  const version = await getWaVersion()
  const needsPair = !state.creds.registered

  // كاش معزول لمفاتيح signal بدون maxKeys لتجنب ECACHEFULL، ومشاركة retry/devices من الـ Kernel
  const signalCache = new NodeCache({
    stdTTL: 180,
    checkperiod: 120,
    useClones: false
  })
  entry.caches = { signal: signalCache }

  const sock = makeWASocket({
    version,
    logger: SILENT_LOGGER,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, FATAL_LOGGER, signalCache)
    },
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    generateHighQualityLinkPreview: false,
    shouldIgnoreJid: (jid) => jid === 'status@broadcast' || jid?.endsWith('@newsletter'),
    msgRetryCounterCache: kernel.caches.retry,
    userDevicesCache: kernel.caches.devices,
    defaultQueryTimeoutMs: 45_000,
    connectTimeoutMs: 30_000,
    keepAliveIntervalMs: 30_000,
    cachedGroupMetadata: async (jid) => kernel.caches.groups.get(jid),
    getMessage: async (key) => {
      if (!key?.id) return undefined
      return kernel.caches.messages?.get(key.id) || undefined
    }
  })

  sock.isSubUnit = true
  sock.subUnitPhone = entry.phone

  const socketExt = kernel.services.get('socketExt')
  if (socketExt?.attachSocketHelpers) {
    socketExt.attachSocketHelpers(sock, kernel)
  }

  entry.sock = sock

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('messages.upsert', async (packet) => {
    if (packet.type !== 'notify') return
    if (Array.isArray(packet.messages) && kernel.caches.messages) {
      for (const m of packet.messages) {
        if (m?.key?.id && m?.message) {
          kernel.caches.messages.set(m.key.id, m.message)
        }
      }
    }
    const dispatcher = kernel.services.get('dispatcher')
    if (dispatcher?.dispatch) {
      await dispatcher.dispatch(kernel, packet, sock).catch((err) => {
        console.error(`[SUB:${entry.phone}] Dispatch Error:`, err.message)
      })
    }
  })

  sock.ev.on('messages.update', async (updates) => {
    const dispatcher = kernel.services.get('dispatcher')
    if (!dispatcher?.dispatch || !Array.isArray(updates) || !updates.length) return

    const syntheticMessages = []
    for (const item of updates) {
      const editedMsg =
        item?.update?.message?.editedMessage?.message?.protocolMessage?.editedMessage ||
        item?.update?.message?.protocolMessage?.editedMessage ||
        item?.update?.message?.editedMessage?.message ||
        item?.update?.message
      if (!item?.key?.id || !editedMsg) continue

      kernel.caches.messages?.set(item.key.id, editedMsg)
      syntheticMessages.push({
        key: item.key,
        message: {
          protocolMessage: {
            type: 14,
            key: item.key,
            editedMessage: editedMsg
          }
        },
        messageTimestamp: Math.floor(Date.now() / 1000)
      })
    }

    if (syntheticMessages.length) {
      await dispatcher.dispatch(kernel, { type: 'notify', messages: syntheticMessages }, sock).catch((err) => {
        console.error(`[SUB:${entry.phone}] Edit Dispatch Error:`, err.message)
      })
    }
  })

  sock.ev.on('group-participants.update', async (event) => {
    if (event?.id) kernel.caches.groups.del(event.id)
    const dispatcher = kernel.services.get('dispatcher')
    if (dispatcher?.onParticipantsUpdate) {
      await dispatcher.onParticipantsUpdate(kernel, event, sock).catch(() => {})
    }
  })

  sock.ev.on('groups.update', (updates) => {
    for (const item of updates) {
      if (item?.id) kernel.caches.groups.del(item.id)
    }
  })

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (entry.stopped) return

    if (connection === 'open') {
      activePairings.delete(entry.phone)
      entry.attempts = 0
      entry.status = 'open'
      entry.connectedAt = Date.now()

      const selfNum = sock.user?.id?.split(':')[0]?.split('@')[0] || entry.phone
      const selfJid = `${selfNum}@s.whatsapp.net`
      if (sock.user) sock.user.jid = selfJid

      console.log(`[SUB:${entry.phone}] Connected as +${selfNum}`)

      if (!entry.notifiedOpen) {
        entry.notifiedOpen = true
        setTimeout(() => {
          sendSubWelcomeMessage(kernel, sock, selfNum, selfJid).catch(() => {})
        }, 1500)
      }

      setTimeout(() => sock.syncChannels?.(), 4000)

      if (typeof callbacks.onOpen === 'function') {
        callbacks.onOpen(sock, entry)
      }
      return
    }

    if (connection === 'close') {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode
      const isLoggedOut =
        code === DisconnectReason.loggedOut ||
        code === DisconnectReason.badSession ||
        code === 401

      if (isLoggedOut) {
        activePairings.delete(entry.phone)
        await stopSubUnit(entry.phone, { removeSession: true })
        if (typeof callbacks.onClose === 'function') {
          callbacks.onClose('logged_out', code)
        }
        return
      }

      entry.attempts += 1
      if (entry.attempts > MAX_RECONNECT_ATTEMPTS) {
        activePairings.delete(entry.phone)
        await stopSubUnit(entry.phone, { removeSession: false })
        if (typeof callbacks.onClose === 'function') {
          callbacks.onClose('max_attempts', code)
        }
        return
      }

      entry.status = 'reconnecting'
      const waitMs = Math.min(20_000, 1500 * Math.pow(2, entry.attempts - 1))
      entry.reconnectTimer = setTimeout(() => {
        entry.reconnectTimer = null
        openSubSocket(kernel, entry, callbacks).catch(() => {})
      }, waitMs)
    }
  })

  if (needsPair) {
    entry.pairTimer = setTimeout(async () => {
      entry.pairTimer = null
      if (entry.stopped || sock.authState.creds.registered) {
        activePairings.delete(entry.phone)
        return
      }
      try {
        const custom = kernel.config?.bot?.customPairingCode
        let code
        try {
          code = custom && /^[A-Z0-9]{8}$/i.test(custom)
            ? await sock.requestPairingCode(entry.phone, custom)
            : await sock.requestPairingCode(entry.phone)
        } catch {
          code = await sock.requestPairingCode(entry.phone)
        }

        activePairings.delete(entry.phone)
        const formatted = code?.match(/.{1,4}/g)?.join('-') || code
        if (typeof callbacks.onCode === 'function') {
          callbacks.onCode(formatted, code)
        }
      } catch (err) {
        activePairings.delete(entry.phone)
        await stopSubUnit(entry.phone, { removeSession: true })
        if (typeof callbacks.onClose === 'function') {
          callbacks.onClose('pair_error', err.message)
        }
      }
    }, 1500)
  }
}

export async function stopSubUnit(rawPhone, { removeSession = false } = {}) {
  const phone = cleanPhone(rawPhone) || String(rawPhone || '').replace(/\D/g, '')
  activePairings.delete(phone)
  const entry = activeSubUnits.get(phone)
  if (entry) {
    entry.stopped = true
    entry.status = 'closed'
    destroyEntryResources(entry)
    activeSubUnits.delete(phone)
  }

  if (removeSession && phone) {
    try { deleteAuthSession(phone) } catch {}
  }
  return Boolean(entry)
}

export async function reconnectAll(kernel) {
  if (isReconnectingAll) return
  isReconnectingAll = true
  const k = kernel || kernelRef

  try {
    if (!k) return
    const phones = listAuthSessions()
    const maxLimit = getMaxSubUnits(k)

    for (const phone of phones) {
      if (activeSubUnits.size >= maxLimit) break
      await startSubUnit(k, phone).catch((err) => {
        console.error(`[SUB:${phone}] Reconnect failed:`, err.message)
      })
      await delay(STAGGER_DELAY_MS)
    }
  } finally {
    isReconnectingAll = false
  }
}

export function listSubUnits() {
  return Array.from(activeSubUnits.values()).map((e) => ({
    phone: e.phone,
    status: e.status,
    connectedAt: e.connectedAt
  }))
}

export function getSubUnit(rawPhone) {
  const phone = cleanPhone(rawPhone)
  return phone ? activeSubUnits.get(phone) || null : null
}

export default {
  initSubUnits,
  startSubUnit,
  stopSubUnit,
  reconnectAll,
  listSubUnits,
  getSubUnit,
  sweepSubUnitCaches
}