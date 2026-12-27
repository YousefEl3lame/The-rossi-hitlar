import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePhoneNumber } from 'awesome-phonenumber'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HTML_PATH = path.join(ROOT_DIR, 'web', 'index.html')

const IP_RATE_LIMIT_MS = 60_000
const PAIR_TIMEOUT_MS = 25_000

const ipLimits = new Map()
let server = null
let cachedHtml = null

const WEB_MESSAGES = {
  ar: {
    disabled: 'نظام التنصيب غير مفعّل حالياً.',
    rateLimit: 'برجاء الانتظار {seconds} ثانية قبل المحاولة مجدداً.',
    invalidBody: 'بيانات الطلب غير صالحة.',
    invalidPhone: 'رقم الهاتف غير صالح. اكتب رقم واتساب صحيح مع كود الدولة (مثال: 2010xxxxxxxx).',
    timeout: 'انتهى وقت انتظار كود الربط، حاول مجدداً.',
    pairFailed: 'فشل استخراج كود الربط. تأكد من الرقم وحاول لاحقاً.',
    startFailed: 'تعذّر بدء التنصيب.',
    notFound: 'المسار غير موجود.'
  },
  en: {
    disabled: 'Sub-bot installer is currently disabled.',
    rateLimit: 'Please wait {seconds} seconds before trying again.',
    invalidBody: 'Invalid request payload.',
    invalidPhone: 'Invalid phone number. Enter a valid WhatsApp number with country code (e.g. 2010xxxxxxxx).',
    timeout: 'Pairing code request timed out. Please try again.',
    pairFailed: 'Failed to generate pairing code. Check the number and try again.',
    startFailed: 'Could not start pairing.',
    notFound: 'Not Found'
  }
}

function resolveWebLang(req, bodyLang = null) {
  const explicit = String(bodyLang || req?.headers?.['x-lang'] || '').toLowerCase().trim()
  if (explicit === 'ar' || explicit === 'en') return explicit
  const accept = String(req?.headers?.['accept-language'] || '').toLowerCase()
  return accept.includes('ar') ? 'ar' : 'en'
}

function wt(lang, key, vars = {}) {
  const dict = WEB_MESSAGES[lang] || WEB_MESSAGES.en
  let text = dict[key] || WEB_MESSAGES.en[key] || key
  for (const [k, v] of Object.entries(vars)) {
    text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
  }
  return text
}

function cleanPhone(raw) {
  const base = String(raw || '').split('@')[0].split(':')[0]
  const digits = base.replace(/\D/g, '')
  if (/^01[0125]\d{8}$/.test(digits)) return `2${digits}`
  return digits.length >= 7 && digits.length <= 15 ? digits : null
}

function isValidPhone(digits) {
  if (!digits || digits.length < 8 || digits.length > 15) return false
  try {
    const pn = parsePhoneNumber(`+${digits}`)
    return Boolean(pn?.valid && pn?.regionCode)
  } catch {
    return false
  }
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for']
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim()
  return req.socket?.remoteAddress || 'unknown'
}

function checkIpLimit(ip) {
  const now = Date.now()
  const exp = ipLimits.get(ip) || 0
  if (exp > now) return Math.ceil((exp - now) / 1000)
  ipLimits.set(ip, now + IP_RATE_LIMIT_MS)
  if (ipLimits.size > 1000) {
    for (const [k, v] of ipLimits.entries()) {
      if (v <= now) ipLimits.delete(k)
    }
  }
  return 0
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new Error('Payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('Invalid JSON'))
      }
    })
    req.on('error', reject)
  })
}

async function handlePairRequest(kernel, req, res) {
  let lang = resolveWebLang(req)

  const subunits = kernel.services.get('subunits')
  if (!subunits?.startSubUnit) {
    return sendJson(res, 503, { ok: false, error: wt(lang, 'disabled') })
  }

  const ip = getClientIp(req)
  const waitSec = checkIpLimit(ip)
  if (waitSec > 0) {
    return sendJson(res, 429, { ok: false, error: wt(lang, 'rateLimit', { seconds: waitSec }) })
  }

  let body
  try {
    body = await readJsonBody(req)
  } catch {
    ipLimits.delete(ip)
    return sendJson(res, 400, { ok: false, error: wt(lang, 'invalidBody') })
  }

  lang = resolveWebLang(req, body?.lang)

  const phone = cleanPhone(body.phone)
  if (!phone || !isValidPhone(phone)) {
    ipLimits.delete(ip)
    return sendJson(res, 400, { ok: false, error: wt(lang, 'invalidPhone') })
  }

  const [waCheck] = (await kernel.socket?.onWhatsApp?.(`${phone}@s.whatsapp.net`).catch(() => [])) || []
  if (waCheck && !waCheck.exists) {
    ipLimits.delete(ip)
    return sendJson(res, 400, { ok: false, error: wt(lang, 'invalidPhone') })
  }

  const existing = subunits.getSubUnit(phone)
  if (existing && existing.status === 'open') {
    ipLimits.delete(ip)
    return sendJson(res, 200, { ok: true, alreadyConnected: true, phone })
  }

  await subunits.stopSubUnit(phone, { removeSession: true }).catch(() => {})

  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(wt(lang, 'timeout')))
      }, PAIR_TIMEOUT_MS)

      subunits.startSubUnit(kernel, phone, {
        onCode: (formatted, rawCode) => {
          clearTimeout(timer)
          resolve({ formatted, rawCode })
        },
        onOpen: () => {
          clearTimeout(timer)
          resolve({ alreadyConnected: true })
        },
        onClose: (reason) => {
          if (reason === 'pair_error') {
            clearTimeout(timer)
            reject(new Error(wt(lang, 'pairFailed')))
          }
        }
      }).catch((err) => {
        clearTimeout(timer)
        reject(err)
      })
    })

    if (result.alreadyConnected) {
      return sendJson(res, 200, { ok: true, alreadyConnected: true, phone })
    }

    return sendJson(res, 200, {
      ok: true,
      phone,
      code: result.formatted,
      rawCode: result.rawCode
    })
  } catch (err) {
    ipLimits.delete(ip)
    return sendJson(res, 500, { ok: false, error: err.message || wt(lang, 'startFailed') })
  }
}

export async function initWebInstaller(kernel) {
  const webCfg = kernel.config?.web
  if (webCfg && webCfg.enabled === false) return null

  const port = Number(kernel.port || webCfg?.port || process.env.SERVER_PORT || process.env.PORT || 3000)
  const host = webCfg?.host || '0.0.0.0'

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)

    if (req.method === 'GET' && url.pathname === '/') {
      if (!cachedHtml && fs.existsSync(HTML_PATH)) {
        cachedHtml = fs.readFileSync(HTML_PATH, 'utf8')
      }
      if (!cachedHtml) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        return res.end('web/index.html not found')
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(cachedHtml)
    }

    if (req.method === 'GET' && url.pathname.startsWith('/image/')) {
      const safeName = path.basename(decodeURIComponent(url.pathname.slice('/image/'.length)))
      const filePath = path.join(kernel.paths.image, safeName)
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(safeName).toLowerCase()
        const types = {
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.webp': 'image/webp',
          '.gif': 'image/gif'
        }
        res.writeHead(200, {
          'Content-Type': types[ext] || 'application/octet-stream',
          'Cache-Control': 'public, max-age=3600'
        })
        return fs.createReadStream(filePath).pipe(res)
      }
      res.writeHead(404)
      return res.end('Not found')
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const subunits = kernel.services.get('subunits')
      const list = subunits?.listSubUnits?.() || []
      return sendJson(res, 200, {
        ok: true,
        botName: kernel.config?.bot?.name || '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹',
        channelUrl: kernel.config?.channel?.url || 'https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336',
        active: list.filter((s) => s.status === 'open').length,
        max: Number(kernel.config?.subunits?.max || 30)
      })
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/check/')) {
      const phone = cleanPhone(url.pathname.slice('/api/check/'.length))
      const subunits = kernel.services.get('subunits')
      const entry = phone ? subunits?.getSubUnit?.(phone) : null
      return sendJson(res, 200, {
        ok: true,
        status: entry?.status || 'offline',
        connected: entry?.status === 'open'
      })
    }

    if (req.method === 'POST' && url.pathname === '/api/pair') {
      return handlePairRequest(kernel, req, res)
    }

    const lang = resolveWebLang(req)
    sendJson(res, 404, { ok: false, error: wt(lang, 'notFound') })
  })

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      console.log(`[WebInstaller] Online at http://${host}:${port}`)
      resolve(server)
    })
  })
}

export function closeWebInstaller() {
  if (server) {
    try { server.close() } catch {}
    server = null
  }
}

export default { initWebInstaller, closeWebInstaller }