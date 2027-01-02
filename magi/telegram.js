import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const USER_COOLDOWN_MS = 20_000

let running = false
let pollAbort = null
let pollOffset = 0
let botToken = ''
let kernelRef = null

const userCooldowns = new Map()

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function toWesternDigits(str = '') {
  return String(str)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
}

function cleanPhone(raw) {
  const digits = toWesternDigits(raw).replace(/\D/g, '')
  if (/^01[0125]\d{8}$/.test(digits)) return `2${digits}`
  return digits.length >= 7 && digits.length <= 15 ? digits : null
}

function escapeHtml(text = '') {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

async function tgRequest(method, payload = {}, { signal, timeoutMs = 35_000 } = {}) {
  const url = `https://api.telegram.org/bot${botToken}/${method}`
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()

  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    const data = await res.json().catch(() => null)
    if (!data?.ok) {
      throw new Error(data?.description || `Telegram HTTP ${res.status}`)
    }
    return data.result
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
  }
}

async function tgSendMessage(chatId, text, extra = {}) {
  return tgRequest('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...extra
  })
}

async function tgSendPhoto(chatId, photoSource, caption, replyMarkup = null) {
  const url = `https://api.telegram.org/bot${botToken}/sendPhoto`

  if (/^https?:\/\//i.test(photoSource)) {
    return tgRequest('sendPhoto', {
      chat_id: chatId,
      photo: photoSource,
      caption,
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    })
  }

  const fileBuf = await fsp.readFile(photoSource)
  const ext = path.extname(photoSource).toLowerCase()
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'

  const form = new FormData()
  form.append('chat_id', String(chatId))
  form.append('caption', caption)
  form.append('parse_mode', 'HTML')
  if (replyMarkup) {
    form.append('reply_markup', JSON.stringify(replyMarkup))
  }
  form.append('photo', new Blob([fileBuf], { type: mime }), path.basename(photoSource))

  const res = await fetch(url, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(30_000)
  })
  const data = await res.json().catch(() => null)
  if (!data?.ok) {
    throw new Error(data?.description || `Telegram Photo HTTP ${res.status}`)
  }
  return data.result
}

async function tgSendVideo(chatId, videoSource, caption, replyMarkup = null) {
  const url = `https://api.telegram.org/bot${botToken}/sendVideo`

  if (/^https?:\/\//i.test(videoSource)) {
    return tgRequest('sendVideo', {
      chat_id: chatId,
      video: videoSource,
      caption,
      parse_mode: 'HTML',
      supports_streaming: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    })
  }

  const fileBuf = await fsp.readFile(videoSource)
  const form = new FormData()
  form.append('chat_id', String(chatId))
  form.append('caption', caption)
  form.append('parse_mode', 'HTML')
  form.append('supports_streaming', 'true')
  if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup))
  form.append('video', new Blob([fileBuf], { type: 'video/mp4' }), path.basename(videoSource))

  const res = await fetch(url, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60_000)
  })
  const data = await res.json().catch(() => null)
  if (!data?.ok) {
    throw new Error(data?.description || `Telegram Video HTTP ${res.status}`)
  }
  return data.result
}

function resolvePairImage(cfg) {
  const candidates = [
    cfg?.appearance?.pairImage,
    cfg?.appearance?.bootImage,
    cfg?.appearance?.replyCard?.thumbnail,
    './image/banner.png',
    './image/text.png'
  ].filter(Boolean)

  for (const raw of candidates) {
    if (/^https?:\/\//i.test(raw)) return raw
    const full = path.resolve(ROOT_DIR, raw)
    if (fs.existsSync(full)) return full
  }
  return null
}

function buildCopyKeyboard(rawCode, isEn) {
  return {
    inline_keyboard: [
      [
        {
          text: isEn ? '📋 Copy Pairing Code' : '📋 نسخ كود الربط',
          copy_text: { text: rawCode }
        }
      ]
    ]
  }
}

function resolveWelcomeVideo(cfg) {
  const candidates = [
    cfg?.appearance?.welcomeVideo,
    cfg?.appearance?.bannerVideo,
    './assets/banner.mp4'
  ].filter(Boolean)

  for (const raw of candidates) {
    if (/^https?:\/\//i.test(raw)) return raw
    const full = path.resolve(ROOT_DIR, raw)
    if (fs.existsSync(full)) return full
  }
  return null
}

async function sendWelcome(chatId, cfg, isEn) {
  const caption = buildWelcomeText(cfg, isEn)
  const welcomeVideo = resolveWelcomeVideo(cfg)

  if (welcomeVideo) {
    try {
      await tgSendVideo(chatId, welcomeVideo, caption)
      return
    } catch (err) {
      console.error('[TG] Welcome video failed:', err?.message || err)
    }
  } else {
    console.error('[TG] Welcome video not found: assets/banner.mp4')
  }

  const welcomeImage = resolvePairImage(cfg)
  if (welcomeImage) {
    try {
      await tgSendPhoto(chatId, welcomeImage, caption)
      return
    } catch (err) {
      console.error('[TG] Welcome photo fallback failed:', err?.message || err)
    }
  }

  await tgSendMessage(chatId, caption).catch(() => {})
}

function buildWelcomeText(cfg, isEn) {
  const botName = escapeHtml(cfg?.bot?.name || '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹')
  if (isEn) {
    return [
      `🤖 <b>${botName} — Sub-Bot Installer</b>`,
      '',
      'Send the command followed by your WhatsApp number (with country code):',
      '• <code>pair 2010xxxxxxxx</code>',
      '• <code>تنصيب 2010xxxxxxxx</code>'
    ].join('\n')
  }
  return [
    `🤖 <b>${botName} — تنصيب بوت فرعي</b>`,
    '',
    'ابعت كلمة <b>تنصيب</b> وبعدها رقم واتساب بكود الدولة:',
    '• <code>تنصيب 2010xxxxxxxx</code>',
    '• <code>pair 2010xxxxxxxx</code>'
  ].join('\n')
}

async function handlePairCommand(chatId, userId, phoneRaw, isEn) {
  const cfg = kernelRef?.config || {}
  const subunits = kernelRef?.services?.get('subunits')

  if (!subunits?.startSubUnit) {
    await tgSendMessage(
      chatId,
      isEn ? '❌ Sub-bot service is currently unavailable.' : '❌ خدمة التنصيب غير متاحة حالياً.'
    ).catch(() => {})
    return
  }

  const phone = cleanPhone(phoneRaw)
  if (!phone) {
    await tgSendMessage(
      chatId,
      isEn
        ? '❌ Invalid phone number.\nExample: <code>pair 2010xxxxxxxx</code>'
        : '❌ رقم الهاتف غير صحيح.\nمثال: <code>تنصيب 2010xxxxxxxx</code>'
    ).catch(() => {})
    return
  }

  const existing = subunits.getSubUnit?.(phone)
  if (existing?.status === 'open') {
    await tgSendMessage(
      chatId,
      isEn
        ? `ℹ️ Number <code>+${phone}</code> is already connected!`
        : `ℹ️ الرقم <code>+${phone}</code> متصل بالفعل وشغال!`
    ).catch(() => {})
    return
  }

  if (existing?.status === 'connecting') {
    await tgSendMessage(
      chatId,
      isEn
        ? `⏳ A pairing request is already running for <code>+${phone}</code>.`
        : `⏳ فيه عملية تنصيب شغالة حالياً للرقم <code>+${phone}</code>، استنى ثواني.`
    ).catch(() => {})
    return
  }

  const now = Date.now()
  const lastUse = userCooldowns.get(userId) || 0
  if (now - lastUse < USER_COOLDOWN_MS) {
    const left = Math.ceil((USER_COOLDOWN_MS - (now - lastUse)) / 1000)
    await tgSendMessage(
      chatId,
      isEn ? `⏳ Please wait ${left}s before trying again.` : `⏳ استنى ${left} ثانية قبل ما تحاول تاني.`
    ).catch(() => {})
    return
  }
  userCooldowns.set(userId, now)

  await tgSendMessage(
    chatId,
    isEn
      ? `⏳ Generating pairing code for <code>+${phone}</code>...`
      : `⏳ جاري استخراج كود الربط للرقم <code>+${phone}</code>...`
  ).catch(() => {})

  let codeDelivered = false
  let finished = false

  try {
    await subunits.startSubUnit(kernelRef, phone, {
      onCode: async (formatted, rawCode) => {
        if (codeDelivered) return
        codeDelivered = true

        const cleanRaw = String(rawCode || formatted || '').replace(/[^A-Z0-9]/gi, '')
        const botName = escapeHtml(cfg?.bot?.name || '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹')

        const caption = (isEn
          ? [
              `🤖 <b>${botName} — Pairing Code</b>`,
              '',
              `📱 <b>Number:</b> <code>+${phone}</code>`,
              `🔑 <b>Code:</b> <code>${escapeHtml(formatted)}</code>`,
              '',
              '📌 <b>Steps:</b>',
              '1. Open WhatsApp → Linked Devices',
              '2. Link a Device → Link with phone number',
              '3. Tap the Copy button below and paste the code'
            ]
          : [
              `🤖 <b>${botName} — كود ربط البوت</b>`,
              '',
              `📱 <b>الرقم:</b> <code>+${phone}</code>`,
              `🔑 <b>الكود:</b> <code>${escapeHtml(formatted)}</code>`,
              '',
              '📌 <b>طريقة الربط:</b>',
              '1. افتح واتساب ← الأجهزة المرتبطة',
              '2. ربط جهاز ← الربط برقم الهاتف',
              '3. اضغط زر النسخ بالأسفل والصق الكود'
            ]).join('\n')

        const replyMarkup = buildCopyKeyboard(cleanRaw, isEn)
        const pairImg = resolvePairImage(cfg)

        try {
          if (pairImg) {
            await tgSendPhoto(chatId, pairImg, caption, replyMarkup)
          } else {
            await tgSendMessage(chatId, caption, { reply_markup: replyMarkup })
          }
        } catch {
          try {
            if (pairImg) {
              await tgSendPhoto(chatId, pairImg, caption)
            } else {
              await tgSendMessage(chatId, caption)
            }
          } catch {
            await tgSendMessage(chatId, caption).catch(() => {})
          }
        }
      },
      onOpen: async () => {
        if (finished) return
        finished = true
        await tgSendMessage(
          chatId,
          isEn
            ? `✅ <b>Connected successfully!</b>\n📱 Number: <code>+${phone}</code>`
            : `✅ <b>تم ربط البوت بنجاح!</b>\n📱 الرقم: <code>+${phone}</code>`
        ).catch(() => {})
      },
      onClose: async (reason) => {
        if (finished) return
        finished = true
        if (!codeDelivered || reason === 'pair_error') {
          await tgSendMessage(
            chatId,
            isEn
              ? `❌ Failed to pair <code>+${phone}</code>. Make sure the number is correct and try again.`
              : `❌ فشل استخراج كود الربط للرقم <code>+${phone}</code>، تأكد من الرقم وحاول تاني.`
          ).catch(() => {})
        }
      }
    })
  } catch (err) {
    await tgSendMessage(chatId, `❌ ${escapeHtml(err?.message || 'Pairing failed')}`).catch(() => {})
  }
}

async function handleIncomingMessage(msg) {
  const chatId = msg?.chat?.id
  const userId = msg?.from?.id || chatId
  const rawText = String(msg?.text || '').trim()
  if (!chatId || !rawText) return

  if (/^\/?(?:start|help|مساعدة|بدء)(?:@\S+)?$/i.test(rawText)) {
    const isEn = /^\/?(?:start|help)/i.test(rawText) && !/مساعدة|بدء/.test(rawText)
    await sendWelcome(chatId, kernelRef?.config, isEn)
    return
  }

  const pairMatch = rawText.match(/^\/?(تنصيب|ربط|توصيل|pair|install|connect|link)(?:@\S+)?(?:\s+([\s\S]+))?$/i)
  if (!pairMatch) return

  const trigger = pairMatch[1].toLowerCase()
  const phoneArg = (pairMatch[2] || '').trim()
  const isEn = /^[a-z]+$/i.test(trigger)

  if (!phoneArg) {
    await sendWelcome(chatId, kernelRef?.config, isEn)
    return
  }

  await handlePairCommand(chatId, userId, phoneArg, isEn)
}

async function pollLoop() {
  while (running) {
    pollAbort = new AbortController()
    try {
      const updates = await tgRequest(
        'getUpdates',
        {
          offset: pollOffset,
          timeout: 25,
          allowed_updates: ['message']
        },
        { signal: pollAbort.signal, timeoutMs: 35_000 }
      )

      if (Array.isArray(updates)) {
        for (const upd of updates) {
          if (typeof upd.update_id === 'number') {
            pollOffset = upd.update_id + 1
          }
          if (upd.message) {
            handleIncomingMessage(upd.message).catch((err) => {
              console.error('[TG] Message error:', err.message)
            })
          }
        }
      }
    } catch (err) {
      if (!running) break
      if (err?.name !== 'AbortError') {
        console.error('[TG] Poll error:', err.message)
        await delay(4000)
      }
    } finally {
      pollAbort = null
    }
  }
}

export async function initTelegramBot(kernel) {
  kernelRef = kernel
  const tgCfg = kernel?.config?.telegram || {}
  botToken = String(tgCfg.token || process.env.TELEGRAM_BOT_TOKEN || '').trim()

  if (!tgCfg.enabled || !botToken) {
    console.log('[TG] Telegram installer skipped (disabled or missing token).')
    return false
  }

  if (running) return true

  try {
    const me = await tgRequest('getMe', {}, { timeoutMs: 15_000 })
    await tgRequest('deleteWebhook', { drop_pending_updates: true }, { timeoutMs: 15_000 }).catch(() => {})

    running = true
    pollOffset = 0
    pollLoop().catch(() => {})

    console.log(`[TG] Telegram installer online: @${me?.username || me?.id}`)
    return true
  } catch (err) {
    console.error('[TG] Failed to initialize Telegram bot:', err.message)
    running = false
    return false
  }
}

export function stopTelegramBot() {
  running = false
  if (pollAbort) {
    try { pollAbort.abort() } catch {}
    pollAbort = null
  }
  userCooldowns.clear()
}

export default {
  initTelegramBot,
  stopTelegramBot
}