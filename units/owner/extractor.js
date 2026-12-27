import crypto from 'node:crypto'
import {
  proto,
  generateMessageIDV2,
  generateWAMessageFromContent,
  downloadContentFromMessage
} from '@whiskeysockets/baileys'

const MAX_MSG_STORE = 120
const MAX_NODE_STORE = 200
const STORE_TTL_MS = 30 * 60 * 1000 // 30 دقيقة للبوت الأساسي فقط
const MAX_RAW_PROTO_BYTES = 32 * 1024 // 32KB حد أقصى لنسخة البروتو الخام
const PROTO_SPY_TTL_MS = 5 * 60 * 1000 // فحص البروتو يعمل 5 دقايق فقط ثم يغلق تلقائياً
const MAX_NODE_BYTES = 64 * 1024
const INLINE_CODE_LIMIT = 14000
const MAX_MEDIA_SEND = 10

const messageStore = new Map() // key: id -> { message, rawBytes, key, pushName, ts }
const nodeStore = new Map()    // key: id -> { nodes, attrs, ts }
const rawProtoWeakMap = new WeakMap() // يمتلئ فقط أثناء تفعيل وضع فحص البروتو يدوياً
const boundSockets = new WeakSet()

let origProtoDecode = null
let protoSpyUntil = 0
let protoSpyTimer = null

const SKIP_CAPTURE_TYPES = new Set([
  'protocolMessage',
  'senderKeyDistributionMessage',
  'historySyncNotification',
  'appStateSyncKeyShare',
  'initialSecurityNotificationSettingSync',
  'peerDataOperationRequestResponseMessage',
  'reactionMessage'
])

const IGNORED_STANZA_TAGS = new Set([
  'enc',
  'reporting',
  'tctoken',
  'device-identity',
  'participants',
  'verified_name',
  'skmsg',
  'frskmsg',
  'plaintext'
])

const WRAPPER_KEYS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
  'botInvokeMessage',
  'botForwardedMessage',
  'associatedChildMessage',
  'groupStatusMessage',
  'groupStatusMessageV2',
  'audioStickerMessage'
]

const MEDIA_KEY_MAP = Object.freeze({
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  stickerMessage: 'sticker',
  documentMessage: 'document',
  ptvMessage: 'video'
})

const NATIVE_FLOW_FALLBACK = Object.freeze({
  tag: 'biz',
  attrs: {},
  content: [
    {
      tag: 'interactive',
      attrs: { type: 'native_flow', v: '1' },
      content: [
        {
          tag: 'native_flow',
          attrs: { v: '9', name: 'mixed' }
        }
      ]
    }
  ]
})

// ═══════════════════════════════════════════════════════════════
// 1) فحص Protobuf الخام عند الطلب فقط (معطل افتراضياً لتوفير الرام)
// ═══════════════════════════════════════════════════════════════

function isProtoSpyActive() {
  return Boolean(origProtoDecode) && Date.now() < protoSpyUntil
}

function disableProtoSpy() {
  if (protoSpyTimer) {
    clearTimeout(protoSpyTimer)
    protoSpyTimer = null
  }
  protoSpyUntil = 0
  if (origProtoDecode && proto?.Message) {
    proto.Message.decode = origProtoDecode
    origProtoDecode = null
  }
}

function enableProtoSpy(durationMs = PROTO_SPY_TTL_MS) {
  const M = proto?.Message
  if (!M) return false

  protoSpyUntil = Date.now() + durationMs
  if (protoSpyTimer) clearTimeout(protoSpyTimer)
  protoSpyTimer = setTimeout(disableProtoSpy, durationMs)
  protoSpyTimer.unref?.()

  if (origProtoDecode) return true

  origProtoDecode = M.decode
  M.decode = function (reader, length) {
    if (Date.now() > protoSpyUntil) {
      const fn = origProtoDecode
      disableProtoSpy()
      return fn.call(this, reader, length)
    }

    let rawSlice = null
    try {
      if (reader instanceof Uint8Array) {
        if (reader.length > 0 && reader.length <= MAX_RAW_PROTO_BYTES) {
          rawSlice = Buffer.from(reader)
        }
      } else if (reader && reader.buf instanceof Uint8Array) {
        const start = reader.pos
        const end = length === undefined ? reader.len : reader.pos + length
        const size = end - start
        if (size > 0 && size <= MAX_RAW_PROTO_BYTES) {
          rawSlice = Buffer.from(reader.buf.subarray(start, end))
        }
      }
    } catch {}

    const decoded = origProtoDecode.call(this, reader, length)
    if (rawSlice && decoded && typeof decoded === 'object') {
      rawProtoWeakMap.set(decoded, rawSlice)
    }
    return decoded
  }

  return true
}

setInterval(() => {
  const now = Date.now()
  for (const [k, v] of messageStore) {
    if (now - v.ts > STORE_TTL_MS) messageStore.delete(k)
  }
  for (const [k, v] of nodeStore) {
    if (now - v.ts > STORE_TTL_MS) nodeStore.delete(k)
  }
}, 5 * 60 * 1000).unref?.()

function setWithCap(map, key, val, maxSize) {
  if (map.has(key)) map.delete(key)
  map.set(key, val)
  if (map.size > maxSize) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

function isBinary(val) {
  return Buffer.isBuffer(val) || val instanceof Uint8Array
}

function isSkippedMessage(msgObj) {
  if (!msgObj || typeof msgObj !== 'object') return true
  const keys = Object.keys(msgObj)
  if (!keys.length) return true
  return keys.every((k) => SKIP_CAPTURE_TYPES.has(k) || k === 'messageContextInfo')
}

function deepCloneValue(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val
  if (isBinary(val)) return Buffer.from(val)
  if (Array.isArray(val)) return val.map(deepCloneValue)
  const out = {}
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) out[k] = deepCloneValue(v)
  }
  return out
}

function toPlainProtoObject(message, { bytes = Buffer } = {}) {
  const inst = message instanceof proto.Message ? message : proto.Message.fromObject(message)
  return proto.Message.toObject(inst, {
    enums: Number,
    longs: Number,
    bytes,
    defaults: false,
    arrays: true,
    objects: true,
    oneofs: false
  })
}

function cloneStanzaNode(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return node
  const out = {
    tag: String(node.tag || ''),
    attrs: node.attrs && typeof node.attrs === 'object' ? { ...node.attrs } : {}
  }
  if (Array.isArray(node.content)) {
    out.content = node.content.slice(0, 30).map((c) => cloneStanzaNode(c, depth + 1))
  } else if (isBinary(node.content)) {
    out.content = node.content.length <= MAX_NODE_BYTES ? Buffer.from(node.content) : Buffer.alloc(0)
  } else if (node.content !== undefined) {
    out.content = node.content
  }
  return out
}

function captureRawMessage(raw) {
  const id = raw?.key?.id
  if (!id || !raw?.message || isSkippedMessage(raw.message)) return

  try {
    const rawBytes = isProtoSpyActive() ? (rawProtoWeakMap.get(raw.message) || null) : null
    const obj = toPlainProtoObject(raw.message, { bytes: Buffer })
    if (!obj || isSkippedMessage(obj)) return
    setWithCap(
      messageStore,
      id,
      { message: obj, rawBytes, key: raw.key, pushName: raw.pushName || '', ts: Date.now() },
      MAX_MSG_STORE
    )
  } catch {}
}

export function bindExtractorSocket(sock, isSubUnit = false) {
  // ربط بالبوت الأساسي فقط — تجاهل كل البوتات الفرعية نهائياً
  if (!sock || isSubUnit || sock.isSubUnit || boundSockets.has(sock)) return
  boundSockets.add(sock)

  // 1) التقاط الرسائل الواردة الجديدة فقط (type === 'notify')
  sock.ev?.on?.('messages.upsert', (packet) => {
    if (packet?.type !== 'notify' || !Array.isArray(packet.messages)) return
    for (const msg of packet.messages) captureRawMessage(msg)
  })

  // 2) التقاط نودات XMPP الخام للرسائل الواردة
  if (typeof sock.ws?.on === 'function') {
    sock.ws.on('CB:message', (stanza) => {
      try {
        const id = stanza?.attrs?.id
        if (!id) return
        const content = Array.isArray(stanza.content) ? stanza.content : []
        const nodes = content
          .filter((n) => n?.tag && !IGNORED_STANZA_TAGS.has(n.tag))
          .slice(0, 20)
          .map((n) => cloneStanzaNode(n, 0))

        const attrs = stanza.attrs ? { ...stanza.attrs } : {}
        if (nodes.length > 0 || attrs.type || attrs.category) {
          setWithCap(nodeStore, id, { nodes, attrs, ts: Date.now() }, MAX_NODE_STORE)
        }
      } catch {}
    })
  }

  // 3) التقاط الرسائل الصادرة من البوت الأساسي فقط (بطاقات الكود، الريتش، الأزرار، الملصقات الصوتية)
  if (typeof sock.relayMessage === 'function') {
    const origRelay = sock.relayMessage.bind(sock)
    sock.relayMessage = async function (jid, message, opts = {}) {
      const msgId = await origRelay(jid, message, opts)
      const finalId = msgId || opts?.messageId
      if (finalId && message && !isSkippedMessage(message)) {
        captureRawMessage({
          key: { id: finalId, remoteJid: jid, fromMe: true },
          message
        })
        if (Array.isArray(opts?.additionalNodes) && opts.additionalNodes.length > 0) {
          setWithCap(
            nodeStore,
            finalId,
            {
              nodes: opts.additionalNodes.slice(0, 20).map((n) => cloneStanzaNode(n, 0)),
              attrs: { fromMe: true },
              ts: Date.now()
            },
            MAX_NODE_STORE
          )
        }
      }
      return msgId
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 2) محلل Wire-Format لاكتشاف Unknown Protobuf Tags وتوليد Patch
// ═══════════════════════════════════════════════════════════════

function readVarintBig(buf, state, end) {
  let result = 0n
  let shift = 0n
  while (state.pos < end) {
    const b = buf[state.pos++]
    result |= BigInt(b & 0x7f) << shift
    if ((b & 0x80) === 0) return result
    shift += 7n
    if (shift > 64n) return null
  }
  return null
}

function isPrintableUtf8(buf) {
  if (!buf.length) return false
  const str = buf.toString('utf8')
  if (str.includes('\uFFFD')) return false
  let printable = 0
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    if (c === 9 || c === 10 || c === 13 || (c >= 32 && c !== 127)) printable++
  }
  return printable / str.length >= 0.92
}

function parseWireFields(buf, depth = 0) {
  if (!isBinary(buf) || !buf.length) return null
  const data = Buffer.from(buf)
  const state = { pos: 0 }
  const end = data.length
  const fields = []

  while (state.pos < end) {
    const tagBig = readVarintBig(data, state, end)
    if (tagBig === null || tagBig <= 0n || tagBig > 0xffffffffn) return null

    const tag = Number(tagBig)
    const fieldNumber = tag >>> 3
    const wireType = tag & 7
    if (fieldNumber <= 0) return null

    if (wireType === 0) {
      const val = readVarintBig(data, state, end)
      if (val === null) return null
      fields.push({ fieldNumber, wireType, tag, value: val <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(val) : val.toString() })
    } else if (wireType === 1) {
      if (state.pos + 8 > end) return null
      const slice = data.subarray(state.pos, state.pos + 8)
      state.pos += 8
      fields.push({ fieldNumber, wireType, tag, bytes: 8, hex: slice.toString('hex') })
    } else if (wireType === 2) {
      const lenBig = readVarintBig(data, state, end)
      if (lenBig === null || lenBig < 0n || state.pos + Number(lenBig) > end) return null
      const len = Number(lenBig)
      const slice = data.subarray(state.pos, state.pos + len)
      state.pos += len

      const entry = { fieldNumber, wireType, tag, bytes: len }
      if (len > 0 && isPrintableUtf8(slice)) {
        entry.utf8 = slice.toString('utf8').slice(0, 300)
      } else if (depth < 2 && len >= 2) {
        const nested = parseWireFields(slice, depth + 1)
        if (nested && nested.length > 0) {
          entry.nested = nested
        } else {
          entry.base64 = slice.subarray(0, 96).toString('base64')
        }
      } else if (len > 0) {
        entry.base64 = slice.subarray(0, 96).toString('base64')
      }
      fields.push(entry)
    } else if (wireType === 5) {
      if (state.pos + 4 > end) return null
      const slice = data.subarray(state.pos, state.pos + 4)
      state.pos += 4
      fields.push({ fieldNumber, wireType, tag, bytes: 4, hex: slice.toString('hex') })
    } else {
      return null
    }
  }

  return state.pos === end ? fields : null
}

function analyzeProtobufWire(rawBytes, messageObj) {
  if (!rawBytes || !rawBytes.length) {
    return { available: false, totalFields: 0, unknownFields: [], allFields: [] }
  }

  const rawFields = parseWireFields(rawBytes, 0) || []
  let knownFieldNums = new Set()

  try {
    const reencoded = proto.Message.encode(proto.Message.fromObject(messageObj)).finish()
    const reFields = parseWireFields(reencoded, 0) || []
    knownFieldNums = new Set(reFields.map((f) => f.fieldNumber))
  } catch {}

  const unknownFields = rawFields.filter((f) => !knownFieldNums.has(f.fieldNumber))
  return {
    available: true,
    rawSize: rawBytes.length,
    totalFields: rawFields.length,
    knownFieldNumbers: [...knownFieldNums],
    unknownFields,
    allFields: rawFields
  }
}

function buildUnknownTagPatchSnippet(unknownFields) {
  const lines = [
    `// Auto-generated Protobuf Patch for Unknown Tags`,
    `const UNKNOWN_TAGS = [`
  ]
  for (const f of unknownFields) {
    lines.push(`  { fieldNumber: ${f.fieldNumber}, wireType: ${f.wireType}, tag: ${f.tag}, bytes: ${f.bytes ?? 0} },`)
  }
  lines.push(`]`)
  return lines.join('\n')
}

// ═══════════════════════════════════════════════════════════════
// 3) أدوات فك JSON والبحث العميق عن كل الوسائط
// ═══════════════════════════════════════════════════════════════

function tryParseJsonString(str) {
  if (typeof str !== 'string') return null
  const s = str.trim()
  if (s.length < 2) return null
  if (!((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']')))) return null
  try {
    const parsed = JSON.parse(s)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function tryDecodeBase64Json(str) {
  if (typeof str !== 'string') return null
  const s = str.trim()
  if (s.length < 16 || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null
  try {
    const decoded = Buffer.from(s, 'base64').toString('utf8')
    return tryParseJsonString(decoded)
  } catch {
    return null
  }
}

function inspectStructure(msgObj) {
  const wrappers = []
  let curr = msgObj

  for (let depth = 0; depth < 8 && curr && typeof curr === 'object'; depth++) {
    const foundWrapper = WRAPPER_KEYS.find((w) => curr[w]?.message)
    if (!foundWrapper) break
    wrappers.push(foundWrapper)
    curr = curr[foundWrapper].message
  }

  const keys = curr && typeof curr === 'object'
    ? Object.keys(curr).filter((k) => k !== 'messageContextInfo' && k !== 'senderKeyDistributionMessage')
    : []

  const innerType = keys[0] || Object.keys(msgObj || {})[0] || 'unknown'
  const innerContent = curr?.[innerType] || null
  const isInteractive = Boolean(
    curr?.interactiveMessage ||
    curr?.buttonsMessage ||
    curr?.listMessage ||
    curr?.templateMessage
  )

  return { wrappers, innerType, innerContent, isInteractive }
}

function collectMediaItems(msgObj) {
  const items = []
  const thumbs = []
  const seen = new Set()

  function walk(node, pathStr) {
    if (!node || typeof node !== 'object' || isBinary(node)) return

    if (Array.isArray(node)) {
      node.forEach((el, idx) => walk(el, `${pathStr}[${idx}]`))
      return
    }

    for (const [k, v] of Object.entries(node)) {
      if (!v || typeof v !== 'object') continue
      const nextPath = pathStr ? `${pathStr}.${k}` : k

      if (MEDIA_KEY_MAP[k] && (v.url || v.directPath) && v.mediaKey) {
        const dedupeKey = `${k}:${v.directPath || v.url}`
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey)
          items.push({
            kind: MEDIA_KEY_MAP[k],
            field: k,
            path: nextPath,
            content: v,
            mimetype: v.mimetype || '',
            fileLength: Number(v.fileLength || 0),
            seconds: Number(v.seconds || 0),
            width: Number(v.width || 0),
            height: Number(v.height || 0),
            fileName: v.fileName || '',
            isAnimated: Boolean(v.isAnimated),
            ptt: Boolean(v.ptt)
          })
        }
      }

      if ((k === 'jpegThumbnail' || k === 'thumbnail') && isBinary(v) && v.length > 200) {
        const sig = `thumb:${v.length}:${Buffer.from(v.subarray(0, 12)).toString('hex')}`
        if (!seen.has(sig)) {
          seen.add(sig)
          thumbs.push({ path: nextPath, buffer: Buffer.from(v) })
        }
        continue
      }

      if (!isBinary(v)) {
        walk(v, nextPath)
      }
    }
  }

  walk(msgObj, '')
  return { items, thumbs }
}

async function downloadMediaItem(item) {
  const stream = await downloadContentFromMessage(item.content, item.kind)
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function formatBytes(bytes) {
  if (!bytes) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1048576).toFixed(2)} MB`
}

// ═══════════════════════════════════════════════════════════════
// 4) توليد كود JS و JSON نظيف + بطاقة كود بدون تحذير الأمان في واتساب
// ═══════════════════════════════════════════════════════════════

function formatJsValue(value, opts, indent = 0) {
  const pad = ' '.repeat(indent)
  const nextPad = ' '.repeat(indent + 2)

  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)

  if (isBinary(value)) {
    const buf = Buffer.from(value)
    if (buf.length >= 2 && (buf[0] === 0x7b || buf[0] === 0x5b)) {
      const parsed = tryParseJsonString(buf.toString('utf8'))
      if (parsed) {
        return `Buffer.from(\n${nextPad}JSON.stringify(${formatJsValue(parsed, opts, indent + 2)}, null, 2),\n${nextPad}'utf8'\n${pad})`
      }
    }
    if (opts.compact && buf.length > 512) {
      return `Buffer.alloc(0) /* ${buf.length}B omitted — use "ملف" for full bytes */`
    }
    return `Buffer.from(${JSON.stringify(buf.toString('base64'))}, 'base64')`
  }

  if (typeof value === 'string') {
    if (opts.expandJson) {
      const parsed = tryParseJsonString(value)
      if (parsed) {
        return `JSON.stringify(${formatJsValue(parsed, opts, indent)})`
      }
      const b64Json = tryDecodeBase64Json(value)
      if (b64Json) {
        return `Buffer.from(\n${nextPad}JSON.stringify(${formatJsValue(b64Json, opts, indent + 2)}),\n${nextPad}'utf8'\n${pad}).toString('base64')`
      }
    }
    if (opts.compact && value.length > 900) {
      return `${JSON.stringify(value.slice(0, 120) + '...')} /* +${value.length - 120} chars — use "ملف" */`
    }
    return JSON.stringify(value)
  }

  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    return `[\n${value.map((item) => `${nextPad}${formatJsValue(item, opts, indent + 2)}`).join(',\n')}\n${pad}]`
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (!entries.length) return '{}'
    const lines = entries.map(([k, v]) => {
      const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k)
      return `${nextPad}${safeKey}: ${formatJsValue(v, opts, indent + 2)}`
    })
    return `{\n${lines.join(',\n')}\n${pad}}`
  }

  return JSON.stringify(String(value))
}

function buildJsonExport(value, { expandJson = true } = {}) {
  if (value === null || value === undefined) return value
  if (isBinary(value)) {
    const buf = Buffer.from(value)
    if (expandJson && buf.length >= 2 && (buf[0] === 0x7b || buf[0] === 0x5b)) {
      const parsed = tryParseJsonString(buf.toString('utf8'))
      if (parsed) return { __encoding: 'utf8-json-buffer', parsed }
    }
    return { __type: 'Buffer', bytes: buf.length, base64: buf.toString('base64') }
  }
  if (typeof value === 'string' && expandJson) {
    const parsed = tryParseJsonString(value)
    if (parsed) return { __encoding: 'json-string', parsed }
    const b64Json = tryDecodeBase64Json(value)
    if (b64Json) return { __encoding: 'base64-json', parsed: b64Json }
    return value
  }
  if (Array.isArray(value)) return value.map((v) => buildJsonExport(v, { expandJson }))
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = buildJsonExport(v, { expandJson })
    }
    return out
  }
  return value
}

function buildRunnableJs(messageObj, additionalNodes, opts) {
  const cleaned = { ...messageObj }
  delete cleaned.senderKeyDistributionMessage

  const msgCode = formatJsValue(cleaned, opts, 2)
  const hasNodes = Array.isArray(additionalNodes) && additionalNodes.length > 0
  const nodesCode = hasNodes ? formatJsValue(additionalNodes, { ...opts, compact: false }, 4) : ''

  return [
    `import { proto, generateMessageIDV2 } from '@whiskeysockets/baileys'`,
    ``,
    `const msgPayload = proto.Message.fromObject(${msgCode})`,
    ``,
    `await sock.relayMessage(`,
    `  jid,`,
    `  msgPayload,`,
    `  {`,
    `    messageId: generateMessageIDV2(sock.user?.id),`,
    hasNodes ? `    additionalNodes: ${nodesCode}` : `    // No custom additionalNodes required`,
    `  }`,
    `)`
  ].join('\n')
}

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
  'delete', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
  'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return', 'static', 'switch',
  'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while'
])

function tokenizeCodeForWA(code, lang = 'javascript') {
  const tokens = []
  const push = (content, type) => {
    if (!content) return
    const last = tokens[tokens.length - 1]
    if (last && last.highlightType === type) last.codeContent += content
    else tokens.push({ codeContent: content, highlightType: type })
  }

  let i = 0
  const len = code.length
  while (i < len) {
    const c = code[i]
    if (/\s/.test(c)) {
      const s = i
      while (i < len && /\s/.test(code[i])) i++
      push(code.slice(s, i), 0)
      continue
    }
    if (c === '/' && code[i + 1] === '/') {
      const s = i
      while (i < len && code[i] !== '\n') i++
      push(code.slice(s, i), 5)
      continue
    }
    if (c === '/' && code[i + 1] === '*') {
      const s = i
      i += 2
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i++
      if (i < len) i += 2
      push(code.slice(s, i), 5)
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const s = i
      const q = c
      i++
      while (i < len) {
        if (code[i] === '\\' && i + 1 < len) i += 2
        else if (code[i] === q) { i++; break }
        else i++
      }
      push(code.slice(s, i), 3)
      continue
    }
    if (/[0-9]/.test(c)) {
      const s = i
      while (i < len && /[0-9._xXa-fA-Fn]/.test(code[i])) i++
      push(code.slice(s, i), 4)
      continue
    }
    if (/[a-zA-Z_$]/.test(c)) {
      const s = i
      while (i < len && /[a-zA-Z0-9_$]/.test(code[i])) i++
      const word = code.slice(s, i)
      let type = 0
      if (lang === 'json') {
        type = word === 'true' || word === 'false' || word === 'null' ? 1 : 0
      } else if (JS_KEYWORDS.has(word)) {
        type = 1
      } else {
        let j = i
        while (j < len && /\s/.test(code[j])) j++
        if (code[j] === '(') type = 2
      }
      push(word, type)
      continue
    }
    push(c, 0)
    i++
  }

  return tokens
}

async function sendCleanCodeCard(ctx, { header, code, lang = 'javascript', footer = '' }) {
  const codeBlocks = tokenizeCodeForWA(code, lang)
  const quotedRaw = ctx.raw || ctx.msg?.raw || null
  const botFooter = footer || ctx.config?.bot?.footer || 'MAGI ⦂ UNIT-00'

  const submessages = [
    ...(header ? [{ messageType: 2, messageText: `${header}\n` }] : []),
    {
      messageType: 5,
      codeMetadata: {
        codeLanguage: lang,
        codeBlocks
      }
    },
    ...(botFooter ? [{ messageType: 2, messageText: `\n${botFooter}` }] : [])
  ]

  const msgContent = proto.Message.fromObject({
    botForwardedMessage: {
      message: {
        richResponseMessage: {
          messageType: 1,
          submessages,
          contextInfo: {
            forwardingScore: 2,
            isForwarded: true,
            forwardedAiBotMessageInfo: { botJid: '867051314767696@bot' },
            forwardOrigin: 4,
            ...(quotedRaw?.message
              ? {
                  stanzaId: quotedRaw.key?.id,
                  participant: quotedRaw.key?.participant || ctx.sender || ctx.chat,
                  quotedMessage: quotedRaw.message
                }
              : {})
          }
        }
      }
    }
  })

  const built = generateWAMessageFromContent(ctx.chat, msgContent, {
    userJid: ctx.sock.user?.jid || ctx.sender,
    messageId: generateMessageIDV2(ctx.sock.user?.id)
  })

  await ctx.sock.relayMessage(ctx.chat, built.message, { messageId: built.key.id })
  return built
}

function stripStaleQuotes(obj) {
  if (!obj || typeof obj !== 'object' || isBinary(obj)) return
  if (Array.isArray(obj)) {
    obj.forEach(stripStaleQuotes)
    return
  }
  if (obj.contextInfo && typeof obj.contextInfo === 'object') {
    delete obj.contextInfo.stanzaId
    delete obj.contextInfo.quotedMessage
    delete obj.contextInfo.participant
    delete obj.contextInfo.remoteJid
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object' && !isBinary(val)) stripStaleQuotes(val)
  }
}

function prepareReplayPayload(messageObj, capturedNodes) {
  let base = deepCloneValue(messageObj)
  delete base.senderKeyDistributionMessage
  if (base.ephemeralMessage?.message) {
    base = base.ephemeralMessage.message
  }

  stripStaleQuotes(base)

  if (base.messageContextInfo) {
    base.messageContextInfo = {
      ...base.messageContextInfo,
      messageSecret: crypto.randomBytes(32)
    }
  }

  const info = inspectStructure(base)
  const nodes = Array.isArray(capturedNodes) ? capturedNodes.map((n) => cloneStanzaNode(n, 0)) : []
  if (info.isInteractive && !nodes.some((n) => n.tag === 'biz')) {
    nodes.push(NATIVE_FLOW_FALLBACK)
  }

  return {
    protoMessage: proto.Message.fromObject(base),
    additionalNodes: nodes,
    info
  }
}

function resolveQuotedSource(ctx, quoted) {
  const qId = quoted?.id || quoted?.raw?.key?.id || ''

  if (qId) {
    const live = messageStore.get(qId)
    if (live?.message) {
      return { obj: live.message, rawBytes: live.rawBytes || null, source: 'live-store', qId }
    }
  }

  if (qId && ctx.kernel?.caches?.messages) {
    const cached = ctx.kernel.caches.messages.get(qId)
    if (cached && Object.keys(cached).length > 0) {
      try {
        const rawBytes = isProtoSpyActive() ? (rawProtoWeakMap.get(cached) || null) : null
        return { obj: toPlainProtoObject(cached, { bytes: Buffer }), rawBytes, source: 'kernel-cache', qId }
      } catch {}
    }
  }

  const fallbackRaw = quoted?.raw?.message || quoted?.message || null
  if (fallbackRaw && Object.keys(fallbackRaw).length > 0) {
    try {
      return { obj: toPlainProtoObject(fallbackRaw, { bytes: Buffer }), rawBytes: null, source: 'quoted-fallback', qId }
    } catch {}
  }

  return null
}

function parseMode(cmd, arg) {
  const c = String(cmd || '').trim().toLowerCase()
  const a = String(arg || '').trim().toLowerCase()

  if (c === 'محاكاة' || c === 'replaymsg') return 'replay'
  if (c === 'وسائط' || c === 'extractmedia') return 'media'
  if (c === 'بروتو' || c === 'proto') return 'proto'

  if (['test', 'replay', 'sim', 'forward', 'تجربة', 'تجربه', 'محاكاة', 'محاكاه', 'اختبار', 'توجيه'].includes(a)) return 'replay'
  if (['media', 'assets', 'dl', 'وسائط', 'ميديا', 'تحميل'].includes(a)) return 'media'
  if (['proto', 'tags', 'wire', 'بروتو', 'تاج', 'تاجات'].includes(a)) return 'proto'
  if (['json', 'جيسون'].includes(a)) return 'json'
  if (['raw', 'خام'].includes(a)) return 'raw'
  if (['node', 'nodes', 'نود', 'نودز'].includes(a)) return 'nodes'
  if (['file', 'js', 'ملف', 'كود'].includes(a)) return 'file'
  return 'code'
}

export default {
  id: 'owner.extractor',
  category: 'owner',
  description: {
    ar: 'مستخرج هياكل ووسائط رسائل واتساب (البوت الأساسي فقط - استهلاك رام منخفض)',
    en: 'WhatsApp message & media extractor (Main bot only - low RAM footprint)'
  },
  triggers: {
    ar: ['استخراج', 'فحص_رسالة', 'محاكاة', 'وسائط', 'بروتو', '-->'],
    en: ['extract', 'inspect', 'replaymsg', 'extractmedia', 'proto']
  },
  messages: {
    ar: {
      help: [
        '🛠️ *مستخرج الوسائط وهياكل الرسائل (البوت الأساسي فقط)*',
        '',
        'رد على أي رسالة (أزرار، كاروسيل، ريتش، جدول كود، مرة واحدة، ملصق بصوت، قناة):',
        '• `{prefix}{cmd}` — استخراج كود JS متلوّن وجاهز للتشغيل',
        '• `{prefix}{cmd} وسائط` — استخراج كل الوسائط المخفية والمدمجة',
        '• `{prefix}{cmd} تجربة` — محاكاة وإعادة إرسال الرسالة بنفس هيكلها والـ Nodes',
        '• `{prefix}بروتو تشغيل` — تشغيل فحص البروتو الخام لمدة 5 دقائق (ثم يغلق تلقائياً)',
        '• `{prefix}بروتو ايقاف` — إيقاف فحص البروتو الخام فوراً',
        '• `{prefix}{cmd} بروتو` — فحص بايتات Protobuf واكتشاف التاجات المجهولة',
        '• `{prefix}{cmd} json` — تصدير الهيكل كامل كملف JSON مفكوك',
        '• `{prefix}{cmd} نود` — عرض XMPP `additionalNodes` والـ Stanza',
        '• `{prefix}{cmd} ملف` — تصدير الكود كامل كملف `.js` بدون اختصار',
        '• `{prefix}{cmd} خام` — تصدير الخام بدون فك JSON الداخلي'
      ].join('\n'),
      mainOnly: 'ℹ️ الالتقاط الحي وفحص البروتو مفعّل على البوت الأساسي فقط حفاظاً على الرام.',
      spyOn: '✅ تم تشغيل فحص Protobuf الخام لمدة 5 دقائق (بعدها يرجع يتقفل تلقائياً).\nابعت الرسالة اللي عايز تفحصها ورد عليها بـ `{prefix}بروتو`.',
      spyOff: '🛑 تم إيقاف فحص Protobuf الخام وإرجاع الدالة الأصلية.',
      notFound: '❌ ماقدرتش ألاقي بيانات الرسالة الأصلية.',
      noNodes: 'ℹ️ مفيش `additionalNodes` مخصصة للرسالة دي.',
      noMedia: 'ℹ️ الرسالة دي مفيهاش أي وسائط أو صور مصغرة قابلة للاستخراج.',
      noProtoBytes: 'ℹ️ بايتات Protobuf الخام مش متوفرة للرسالة دي.\nفحص البروتو مقفول افتراضياً عشان الرام — شغّله بـ `{prefix}بروتو تشغيل` وبعدها ابعت الرسالة ورد عليها.',
      replayOk: '✅ تمت المحاكاة بنجاح | النوع: `{type}` | Nodes: `{nodes}` | المصدر: `{source}`',
      replayFallbackNote: '\n⚠️ الرسالة دي مكانتش في الكاش الحي، فواتساب بعتها مختصرة في الرد. ابعتها تاني وجرب `.محاكاة` عليها.',
      error: '❌ حصل خطأ: {err}'
    },
    en: {
      help: [
        '🛠️ *Message & Media Extractor (Main Bot Only)*',
        '',
        'Reply to any message:',
        '• `{prefix}{cmd}` — Extract clean runnable JS code',
        '• `{prefix}{cmd} media` — Deep-extract all media assets & thumbnails',
        '• `{prefix}{cmd} test` — Replay/simulate the exact message with its nodes',
        '• `{prefix}proto on` — Enable raw Protobuf spy for 5 min (auto-off)',
        '• `{prefix}proto off` — Disable raw Protobuf spy immediately',
        '• `{prefix}{cmd} proto` — Inspect wire-level Protobuf & unknown tags',
        '• `{prefix}{cmd} json` — Export full decoded JSON structure',
        '• `{prefix}{cmd} nodes` — Inspect XMPP `additionalNodes` & stanza attrs',
        '• `{prefix}{cmd} file` — Force full `.js` file export without truncating bytes',
        '• `{prefix}{cmd} raw` — Export untouched raw JSON'
      ].join('\n'),
      mainOnly: 'ℹ️ Live capture and Protobuf spy are enabled on the main bot only to keep RAM low.',
      spyOn: '✅ Raw Protobuf spy enabled for 5 minutes (auto-disables after).\nSend the target message and reply with `{prefix}proto`.',
      spyOff: '🛑 Raw Protobuf spy disabled and original decoder restored.',
      notFound: '❌ Could not locate the original message structure.',
      noNodes: 'ℹ️ No custom `additionalNodes` captured for this message.',
      noMedia: 'ℹ️ No downloadable media or embedded thumbnails found in this message.',
      noProtoBytes: 'ℹ️ Raw Protobuf bytes unavailable.\nThe spy is off by default to save RAM — run `{prefix}proto on`, resend the message, then reply to it.',
      replayOk: '✅ Replay succeeded | Type: `{type}` | Nodes: `{nodes}` | Source: `{source}`',
      replayFallbackNote: '\n⚠️ Message was not in live store, so WhatsApp flattened it in the reply. Resend it and replay again.',
      error: '❌ Error: {err}'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 2
  },
  hooks: {
    async passive(ctx) {
      if (ctx.isSubUnit || ctx.sock?.isSubUnit) return false
      bindExtractorSocket(ctx.sock, false)
      return false
    }
  },
  async execute(ctx) {
    const isSub = Boolean(ctx.isSubUnit || ctx.sock?.isSubUnit)
    if (!isSub) {
      bindExtractorSocket(ctx.sock, false)
    }

    const cmd = ctx.command || (ctx.lang === 'en' ? 'extract' : 'استخراج')
    const mode = parseMode(cmd, ctx.args?.[0])
    const subArg = String(
      (cmd === 'بروتو' || cmd === 'proto' ? ctx.args?.[0] : ctx.args?.[1]) || ''
    ).trim().toLowerCase()

    if (mode === 'proto' && ['on', 'start', 'تشغيل', 'فتح'].includes(subArg)) {
      if (isSub) return await ctx.reply(ctx.t('mainOnly'))
      enableProtoSpy(PROTO_SPY_TTL_MS)
      return await ctx.reply(ctx.t('spyOn', { prefix: ctx.prefix }))
    }

    if (mode === 'proto' && ['off', 'stop', 'ايقاف', 'إيقاف', 'قفل'].includes(subArg)) {
      disableProtoSpy()
      return await ctx.reply(ctx.t('spyOff'))
    }

    const quoted = ctx.quoted || ctx.msg?.quoted
    if (!quoted) {
      return await ctx.reply(ctx.t('help', { prefix: ctx.prefix, cmd }))
    }

    const resolved = resolveQuotedSource(ctx, quoted)
    if (!resolved) {
      return await ctx.reply(ctx.t('notFound'))
    }

    const { obj: messageObj, rawBytes, source, qId } = resolved
    const nodeEntry = qId ? nodeStore.get(qId) : null
    const additionalNodes = nodeEntry?.nodes || []
    const stanzaAttrs = nodeEntry?.attrs || null
    const info = inspectStructure(messageObj)
    const { items: mediaItems, thumbs } = collectMediaItems(messageObj)
    const wireReport = analyzeProtobufWire(rawBytes, messageObj)
    const isEn = ctx.lang === 'en'
    const quotedRaw = ctx.raw || ctx.msg?.raw || undefined

    const sourceLabel =
      source === 'live-store'
        ? (isEn ? 'Live Capture (Full)' : 'التقاط حي (كامل)')
        : source === 'kernel-cache'
          ? (isEn ? 'Kernel Cache' : 'كاش البوت')
          : (isEn ? 'Quoted Fallback (Trimmed by WA)' : 'نسخة الرد (مختصرة من واتساب)')

    const summaryLines = [
      `🛠️ *MAGI // Inspector*`,
      `• *Type:* \`${info.innerType}\``,
      ...(info.wrappers.length ? [`• *Wrappers:* \`${info.wrappers.join(' -> ')}\``] : []),
      `• *Media Found:* \`${mediaItems.length}\`${thumbs.length ? ` (+${thumbs.length} thumb)` : ''}`,
      `• *Nodes:* \`${additionalNodes.length ? additionalNodes.map((n) => n.tag).join(', ') : 'none'}\``,
      ...(wireReport.unknownFields.length
        ? [`• *Unknown Proto Tags:* \`${wireReport.unknownFields.map((f) => `${f.fieldNumber} (wire:${f.wireType})`).join(', ')}\` ⚠️`]
        : []),
      `• *Source:* ${sourceLabel}`
    ]

    try {
      await ctx.react('⚙️').catch(() => {})

      if (mode === 'media') {
        if (!mediaItems.length && !thumbs.length) {
          await ctx.react('ℹ️').catch(() => {})
          return await ctx.reply(ctx.t('noMedia'))
        }

        const reportLines = [...summaryLines, '']
        mediaItems.forEach((m, idx) => {
          const meta = [
            m.mimetype || m.kind,
            m.fileLength ? formatBytes(m.fileLength) : null,
            m.width && m.height ? `${m.width}x${m.height}` : null,
            m.seconds ? `${m.seconds}s` : null,
            m.isAnimated ? 'animated' : null
          ].filter(Boolean).join(' | ')
          reportLines.push(`${idx + 1}. \`${m.path}\` — ${meta}`)
        })
        await ctx.reply(reportLines.join('\n'))

        let sent = 0
        for (const item of mediaItems.slice(0, MAX_MEDIA_SEND)) {
          try {
            const buf = await downloadMediaItem(item)
            if (!buf?.length) continue

            const caption = `📦 \`${item.path}\`\n• *Type:* ${item.kind} (${item.mimetype || 'unknown'})\n• *Size:* ${formatBytes(buf.length)}`

            if (item.kind === 'image') {
              await ctx.sock.sendMessage(ctx.chat, { image: buf, caption }, { quoted: quotedRaw })
            } else if (item.kind === 'video') {
              await ctx.sock.sendMessage(ctx.chat, { video: buf, mimetype: item.mimetype || 'video/mp4', caption }, { quoted: quotedRaw })
            } else if (item.kind === 'audio') {
              await ctx.sock.sendMessage(
                ctx.chat,
                { audio: buf, mimetype: item.mimetype || 'audio/mp4', ptt: false },
                { quoted: quotedRaw }
              )
            } else if (item.kind === 'sticker') {
              await ctx.sock.sendMessage(
                ctx.chat,
                {
                  document: buf,
                  mimetype: 'image/webp',
                  fileName: `sticker_${qId.slice(0, 8) || Date.now()}.webp`,
                  caption
                },
                { quoted: quotedRaw }
              )
            } else {
              await ctx.sock.sendMessage(
                ctx.chat,
                {
                  document: buf,
                  mimetype: item.mimetype || 'application/octet-stream',
                  fileName: item.fileName || `extracted_${sent + 1}.bin`,
                  caption
                },
                { quoted: quotedRaw }
              )
            }
            sent++
          } catch (e) {
            await ctx.reply(`⚠️ فشل تحميل \`${item.path}\`: ${e.message}`).catch(() => {})
          }
        }

        if (sent === 0 && thumbs.length > 0) {
          for (const th of thumbs.slice(0, 3)) {
            await ctx.sock.sendMessage(
              ctx.chat,
              { image: th.buffer, caption: `🖼️ *Embedded Thumbnail*\n• \`${th.path}\` (${formatBytes(th.buffer.length)})` },
              { quoted: quotedRaw }
            ).catch(() => {})
          }
        }

        await ctx.react('✅').catch(() => {})
        return
      }

      if (mode === 'proto') {
        if (!wireReport.available) {
          await ctx.react('ℹ️').catch(() => {})
          return await ctx.reply(ctx.t('noProtoBytes', { prefix: ctx.prefix }))
        }

        const protoJson = JSON.stringify(
          {
            messageId: qId,
            rawSizeBytes: wireReport.rawSize,
            knownFieldNumbers: wireReport.knownFieldNumbers,
            unknownFieldsCount: wireReport.unknownFields.length,
            unknownFields: wireReport.unknownFields,
            allTopLevelFields: wireReport.allFields
          },
          null,
          2
        )

        const extraPatch = wireReport.unknownFields.length
          ? `\n\n${buildUnknownTagPatchSnippet(wireReport.unknownFields)}`
          : ''

        const fullOutput = `${protoJson}${extraPatch}`
        if (fullOutput.length <= INLINE_CODE_LIMIT) {
          await sendCleanCodeCard(ctx, {
            header: summaryLines.join('\n'),
            code: fullOutput,
            lang: 'json'
          })
        } else {
          await ctx.sock.sendMessage(
            ctx.chat,
            {
              document: Buffer.from(fullOutput, 'utf8'),
              mimetype: 'application/json',
              fileName: `proto_${qId.slice(0, 10) || Date.now()}.json`,
              caption: summaryLines.join('\n')
            },
            { quoted: quotedRaw }
          )
        }
        await ctx.react('✅').catch(() => {})
        return
      }

      if (mode === 'replay') {
        const { protoMessage, additionalNodes: replayNodes } = prepareReplayPayload(messageObj, additionalNodes)
        await ctx.sock.relayMessage(ctx.chat, protoMessage, {
          messageId: generateMessageIDV2(ctx.sock.user?.id),
          additionalNodes: replayNodes
        })
        await ctx.react('✅').catch(() => {})
        const baseMsg = ctx.t('replayOk', {
          type: info.innerType,
          nodes: replayNodes.length ? replayNodes.map((n) => n.tag).join(', ') : 'none',
          source: sourceLabel
        })
        await ctx.reply(source === 'quoted-fallback' ? baseMsg + ctx.t('replayFallbackNote') : baseMsg)
        return
      }

      if (mode === 'nodes') {
        if (!additionalNodes.length && !stanzaAttrs) {
          await ctx.react('ℹ️').catch(() => {})
          return await ctx.reply(ctx.t('noNodes'))
        }
        const payload = JSON.stringify(
          {
            messageId: qId,
            stanzaAttrs,
            additionalNodes: buildJsonExport(additionalNodes, { expandJson: true })
          },
          null,
          2
        )
        if (payload.length <= INLINE_CODE_LIMIT) {
          await sendCleanCodeCard(ctx, {
            header: summaryLines.join('\n'),
            code: payload,
            lang: 'json'
          })
        } else {
          await ctx.sock.sendMessage(
            ctx.chat,
            {
              document: Buffer.from(payload, 'utf8'),
              mimetype: 'application/json',
              fileName: `nodes_${qId.slice(0, 10) || 'msg'}.json`,
              caption: summaryLines.join('\n')
            },
            { quoted: quotedRaw }
          )
        }
        await ctx.react('✅').catch(() => {})
        return
      }

      if (mode === 'json' || mode === 'raw') {
        const exportObj = {
          meta: {
            id: qId,
            source,
            innerType: info.innerType,
            wrappers: info.wrappers,
            mediaCount: mediaItems.length,
            unknownProtoFields: wireReport.unknownFields,
            stanzaAttrs
          },
          additionalNodes: buildJsonExport(additionalNodes, { expandJson: mode === 'json' }),
          message: buildJsonExport(messageObj, { expandJson: mode === 'json' })
        }
        const jsonStr = JSON.stringify(exportObj, null, 2)
        await ctx.sock.sendMessage(
          ctx.chat,
          {
            document: Buffer.from(jsonStr, 'utf8'),
            mimetype: 'application/json',
            fileName: `${mode}_${info.innerType}_${qId.slice(0, 8) || Date.now()}.json`,
            caption: `${summaryLines.join('\n')}\n• *Size:* \`${jsonStr.length} chars\``
          },
          { quoted: quotedRaw }
        )
        await ctx.react('✅').catch(() => {})
        return
      }

      const fullCode = buildRunnableJs(messageObj, additionalNodes, {
        compact: false,
        expandJson: true
      })

      if (mode === 'file' || fullCode.length > INLINE_CODE_LIMIT) {
        const previewCode = buildRunnableJs(messageObj, additionalNodes, {
          compact: true,
          expandJson: true
        })

        if (mode !== 'file' && previewCode.length <= INLINE_CODE_LIMIT) {
          await sendCleanCodeCard(ctx, {
            header: summaryLines.join('\n'),
            code: previewCode,
            lang: 'javascript',
            footer: isEn
              ? `💡 Use "${ctx.prefix}${cmd} file" for full bytes | "${ctx.prefix}${cmd} media" for assets`
              : `💡 استخدم "${ctx.prefix}${cmd} ملف" للكود كامل | "${ctx.prefix}${cmd} وسائط" لاستخراج الوسائط`
          })
          await ctx.react('✅').catch(() => {})
          return
        }

        await ctx.sock.sendMessage(
          ctx.chat,
          {
            document: Buffer.from(fullCode, 'utf8'),
            mimetype: 'text/javascript',
            fileName: `extract_${info.innerType}_${qId.slice(0, 8) || Date.now()}.js`,
            caption: `${summaryLines.join('\n')}\n• *Size:* \`${fullCode.length} chars\``
          },
          { quoted: quotedRaw }
        )
        await ctx.react('✅').catch(() => {})
        return
      }

      await sendCleanCodeCard(ctx, {
        header: summaryLines.join('\n'),
        code: fullCode,
        lang: 'javascript'
      })
      await ctx.react('✅').catch(() => {})
    } catch (err) {
      console.error('[EXTRACTOR ERROR]', err)
      await ctx.react('❌').catch(() => {})
      await ctx.reply(ctx.t('error', { err: err?.message || String(err) }))
    }
  }
}