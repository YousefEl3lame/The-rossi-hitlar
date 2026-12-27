import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { downloadContentFromMessage } from '@whiskeysockets/baileys'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const UNITS_DIR = path.join(ROOT_DIR, 'units')
const KNOWN_FOLDERS = new Set(['system', 'group', 'download', 'media', 'tools', 'ai', 'fun', 'owner'])

function isInsideUnitsDir(fullPath) {
  const rel = path.relative(UNITS_DIR, fullPath)
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function sanitizeSegment(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
}

function unwrapRawMessage(msg) {
  let cur = msg
  const wrappers = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'botForwardedMessage'
  ]
  for (let i = 0; i < 6 && cur && typeof cur === 'object'; i++) {
    const w = wrappers.find((k) => cur[k]?.message)
    if (!w) break
    cur = cur[w].message
  }
  return cur || null
}

function stripCodeFences(text) {
  const trimmed = String(text || '').trim()
  const match = trimmed.match(/^```(?:[a-zA-Z0-9_-]+)?\r?\n([\s\S]*?)\r?\n```$/)
  return match ? match[1] : trimmed
}

async function extractCodeFromQuoted(quoted) {
  const rawMsg = quoted?.raw?.message || quoted?.message || null
  const inner = unwrapRawMessage(rawMsg)

  const docMsg = inner?.documentMessage || rawMsg?.documentWithCaptionMessage?.message?.documentMessage || null
  if (docMsg) {
    let buffer = null
    if (typeof quoted.download === 'function') {
      buffer = await quoted.download().catch(() => null)
    }
    if (!buffer) {
      const stream = await downloadContentFromMessage(docMsg, 'document')
      const chunks = []
      for await (const chunk of stream) chunks.push(chunk)
      buffer = Buffer.concat(chunks)
    }
    return {
      code: buffer.toString('utf8'),
      docFileName: docMsg.fileName || ''
    }
  }

  const richSub = inner?.richResponseMessage?.submessages
  if (Array.isArray(richSub)) {
    const codeParts = []
    for (const sub of richSub) {
      const blocks = sub?.codeMetadata?.codeBlocks
      if (Array.isArray(blocks) && blocks.length) {
        codeParts.push(blocks.map((b) => b.codeContent || '').join(''))
      }
    }
    if (codeParts.length) {
      return { code: codeParts.join('\n'), docFileName: '' }
    }
  }

  const plainText =
    quoted?.text ||
    quoted?.body ||
    inner?.conversation ||
    inner?.extendedTextMessage?.text ||
    ''

  return {
    code: stripCodeFences(plainText),
    docFileName: ''
  }
}

function detectTargetLocation(code, docFileName, explicitArg) {
  let folder = ''
  let fileName = ''

  const arg = String(explicitArg || '').trim().replace(/\\/g, '/')
  if (arg) {
    const cleaned = arg.replace(/^\/+/, '').replace(/^units\//i, '')
    const parts = cleaned.split('/').filter(Boolean)
    if (parts.length >= 2) {
      folder = sanitizeSegment(parts[0])
      fileName = sanitizeSegment(parts[parts.length - 1].replace(/\.(m?js|cjs)$/i, ''))
    } else if (parts.length === 1) {
      const only = parts[0]
      if (/\.(m?js|cjs)$/i.test(only)) {
        fileName = sanitizeSegment(only.replace(/\.(m?js|cjs)$/i, ''))
      } else if (KNOWN_FOLDERS.has(only.toLowerCase())) {
        folder = sanitizeSegment(only)
      } else {
        fileName = sanitizeSegment(only)
      }
    }
  }

  const headerPath = code.match(/File:\s*units\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\.(?:m?js|cjs)/i)
  if (headerPath) {
    if (!folder) folder = sanitizeSegment(headerPath[1])
    if (!fileName) fileName = sanitizeSegment(headerPath[2])
  }

  const catMatch = code.match(/\bcategory\s*:\s*['"`]([a-zA-Z0-9_-]+)['"`]/)
  const idMatch = code.match(/\bid\s*:\s*['"`]([a-zA-Z0-9_.-]+)['"`]/)

  if (!folder && catMatch?.[1]) {
    folder = sanitizeSegment(catMatch[1])
  }

  if (idMatch?.[1]) {
    const idParts = idMatch[1].split('.').filter(Boolean)
    if (!folder && idParts.length >= 2) folder = sanitizeSegment(idParts[0])
    if (!fileName && idParts.length >= 1) fileName = sanitizeSegment(idParts[idParts.length - 1])
  }

  if (!fileName && docFileName) {
    fileName = sanitizeSegment(path.basename(docFileName).replace(/\.(m?js|cjs)$/i, ''))
  }

  if (!fileName) {
    const enBlock = code.match(/\ben\s*:\s*\[\s*['"`]([a-zA-Z0-9_-]+)['"`]/)
    if (enBlock?.[1]) fileName = sanitizeSegment(enBlock[1])
  }

  if (!folder) folder = 'tools'
  if (!fileName) fileName = `cmd_${Date.now().toString(36)}`

  return {
    folder,
    fileName: `${fileName}.js`,
    unitId: idMatch?.[1] || `${folder}.${fileName}`
  }
}

function validateEsmSyntax(code) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, ['--check', '--input-type=module'], {
      stdio: ['pipe', 'ignore', 'pipe']
    })
    let stderr = ''
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    proc.once('error', () => resolve({ ok: true }))
    proc.once('close', (exitCode) => {
      if (exitCode === 0) resolve({ ok: true })
      else resolve({ ok: false, error: stderr.trim().split('\n').slice(0, 4).join('\n') })
    })
    proc.stdin.end(code)
  })
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

export default {
  id: 'owner.addcmd',
  category: 'owner',
  description: {
    ar: 'إضافة أو تحديث ملف أمر في البوت مباشرة من واتساب مع التعرف التلقائي على المجلد والاسم',
    en: 'Add or update a bot command file directly from WhatsApp with auto folder & filename detection'
  },
  triggers: {
    ar: ['اضافة', 'إضافة', 'اضافه', 'اضف_امر', 'اضف'],
    en: ['addcmd', 'addunit', 'savecmd']
  },
  messages: {
    ar: {
      help: [
        '➕ *إضافة أمر جديد من واتساب*',
        '',
        'رد على رسالة فيها الكود أو ملف `.js` أو جدول كود واكتب:',
        '• `{prefix}{cmd}` — يتعرف تلقائياً على المجلد واسم الملف من جوه الكود',
        '• `{prefix}{cmd} fun/mycmd.js` — لتحديد المجلد والاسم يدوياً'
      ].join('\n'),
      empty: '❌ الرسالة اللي ردّيت عليها مفيهاش كود صالح.',
      invalidPath: '🔒 المسار ده غير مسموح به، الحفظ متاح داخل مجلد `units/` فقط.',
      syntaxErr: '❌ *الكود فيه خطأ برمجي (Syntax Error) وماتحفظش:*\n\n```{err}```',
      error: '❌ فشل حفظ الملف: {err}'
    },
    en: {
      help: [
        '➕ *Add Command from WhatsApp*',
        '',
        'Reply to a code message, `.js` document, or code card and type:',
        '• `{prefix}{cmd}` — Auto-detects folder & filename from the code',
        '• `{prefix}{cmd} fun/mycmd.js` — Set folder & filename manually'
      ].join('\n'),
      empty: '❌ The replied message does not contain valid code.',
      invalidPath: '🔒 Invalid path. Files can only be saved inside `units/`.',
      syntaxErr: '❌ *Syntax error detected — file was NOT saved:*\n\n```{err}```',
      error: '❌ Failed to save file: {err}'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 2
  },
  async execute(ctx) {
    const cmd = ctx.command || (ctx.lang === 'en' ? 'addcmd' : 'اضافة')
    const quoted = ctx.quoted || ctx.msg?.quoted
    if (!quoted) {
      return await ctx.reply(ctx.t('help', { prefix: ctx.prefix, cmd }))
    }

    try {
      await ctx.react('⏳').catch(() => {})

      const { code, docFileName } = await extractCodeFromQuoted(quoted)
      if (!code || code.trim().length < 15) {
        await ctx.react('❌').catch(() => {})
        return await ctx.reply(ctx.t('empty'))
      }

      const syntax = await validateEsmSyntax(code)
      if (!syntax.ok) {
        await ctx.react('❌').catch(() => {})
        return await ctx.reply(ctx.t('syntaxErr', { err: syntax.error || 'Invalid JS syntax' }))
      }

      const explicitArg = String(ctx.text || '').trim()
      const { folder, fileName, unitId } = detectTargetLocation(code, docFileName, explicitArg)

      const targetDir = path.join(UNITS_DIR, folder)
      const fullPath = path.join(targetDir, fileName)

      if (!isInsideUnitsDir(fullPath)) {
        await ctx.react('❌').catch(() => {})
        return await ctx.reply(ctx.t('invalidPath'))
      }

      const relPath = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/')
      const existed = Boolean(await fsp.stat(fullPath).catch(() => null))

      await fsp.mkdir(targetDir, { recursive: true })
      await fsp.writeFile(fullPath, code, 'utf8')

      let reloaded = false
      try {
        if (typeof ctx.loader?.loadUnit === 'function') {
          await ctx.loader.loadUnit(fullPath)
          reloaded = true
        } else if (typeof ctx.loader?.reload === 'function') {
          await ctx.loader.reload(ctx.kernel)
          reloaded = true
        } else if (typeof ctx.loader?.initUnits === 'function') {
          await ctx.loader.initUnits(ctx.kernel)
          reloaded = true
        }
      } catch {}

      const isEn = ctx.lang === 'en'
      const linesCount = code.split('\n').length
      const byteSize = Buffer.byteLength(code, 'utf8')
      const statusText = reloaded
        ? (isEn ? 'Loaded into memory immediately ✅' : 'تم تحميله وتفعيله فوراً ✅')
        : (isEn ? 'Saved to disk (active on watcher sync or restart)' : 'تم حفظه على السيرفر (هيتفعّل مع الـ watcher أو الريستارت)')

      const report = isEn
        ? [
            existed ? '✏️ *Command Updated Successfully*' : '✅ *Command Added Successfully*',
            '',
            `📂 *Folder:* \`units/${folder}/\``,
            `📄 *File:* \`${fileName}\``,
            `📍 *Path:* \`${relPath}\``,
            `🆔 *Unit ID:* \`${unitId}\``,
            `📏 *Size:* ${formatBytes(byteSize)} (${linesCount} lines)`,
            `⚡ *Status:* ${statusText}`
          ]
        : [
            existed ? '✏️ *تم تحديث الأمر بنجاح*' : '✅ *تمت إضافة الأمر بنجاح*',
            '',
            `📂 *المجلد:* \`units/${folder}/\``,
            `📄 *اسم الملف:* \`${fileName}\``,
            `📍 *المسار:* \`${relPath}\``,
            `🆔 *المعرّف:* \`${unitId}\``,
            `📏 *الحجم:* ${formatBytes(byteSize)} (${linesCount} سطر)`,
            `⚡ *الحالة:* ${statusText}`
          ]

      await ctx.react('✅').catch(() => {})
      await ctx.reply(report.join('\n'))
    } catch (err) {
      await ctx.react('❌').catch(() => {})
      await ctx.reply(ctx.t('error', { err: err?.message || String(err) }))
    }
  }
}