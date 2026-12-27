import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const UNITS_DIR = path.join(ROOT_DIR, 'units')
const CONFIRM_TTL_MS = 45 * 1000 // مهلة التأكيد 45 ثانية
const MAX_PENDING = 20

// ملفات أساسية محمية من الحذف عبر واتساب
const PROTECTED_REL_PATHS = new Set([
  'units/owner/delcmd.js',
  'units/owner/eval.js'
])

const pendingDeletes = new Map() // key: `${chat}:${sender}` -> { fullPath, relPath, id, size, lines, expiresAt }

function prunePending() {
  const now = Date.now()
  for (const [k, v] of pendingDeletes) {
    if (now > v.expiresAt) pendingDeletes.delete(k)
  }
}

function isInsideUnitsDir(fullPath) {
  const rel = path.relative(UNITS_DIR, fullPath)
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function stripLeadingPrefix(input, prefixes = ['.']) {
  let s = String(input || '').trim()
  for (const p of prefixes) {
    if (p && s.startsWith(p)) {
      s = s.slice(p.length).trim()
      break
    }
  }
  return s
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

async function scanUnitFiles(dir = UNITS_DIR, list = []) {
  let entries = []
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return list
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await scanUnitFiles(full, list)
    } else if (entry.isFile() && /\.(m?js|cjs)$/i.test(entry.name)) {
      list.push(full)
    }
  }
  return list
}

function extractQuickMeta(source) {
  const id = source.match(/\bid\s*:\s*['"`]([^'"`]+)['"`]/)?.[1] || ''
  const triggers = []
  const trigBlock = source.match(/\btriggers\s*:\s*\{([\s\S]*?)\}/)
  if (trigBlock) {
    const strRx = /['"`]([^'"`]+)['"`]/g
    let m
    while ((m = strRx.exec(trigBlock[1])) !== null) {
      if (m[1] !== 'ar' && m[1] !== 'en') triggers.push(m[1])
    }
  }
  return { id, triggers: [...new Set(triggers)] }
}

async function buildFileInfo(fullPath) {
  const [content, stat] = await Promise.all([
    fsp.readFile(fullPath, 'utf8'),
    fsp.stat(fullPath)
  ])
  const relPath = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/')
  const meta = extractQuickMeta(content)
  return {
    fullPath,
    relPath,
    folder: path.dirname(relPath),
    fileName: path.basename(relPath),
    size: stat.size,
    lines: content.split('\n').length,
    ...meta
  }
}

async function resolveTarget(ctx, rawInput) {
  const clean = stripLeadingPrefix(rawInput, ctx.config?.prefixes || ['.'])
  if (!clean) return { status: 'empty' }

  // 1) مسار مباشر (مثل units/fun/rps.js أو fun/rps.js)
  const directCandidates = [
    path.resolve(ROOT_DIR, clean),
    path.resolve(UNITS_DIR, clean)
  ]
  for (const cand of directCandidates) {
    const stat = await fsp.stat(cand).catch(() => null)
    if (stat?.isFile()) {
      if (!isInsideUnitsDir(cand) || !/\.(m?js|cjs)$/i.test(cand)) {
        return { status: 'outside' }
      }
      return { status: 'ok', file: await buildFileInfo(cand) }
    }
  }

  const allFiles = await scanUnitFiles(UNITS_DIR)

  // 2) حل الأمر عبر الـ loader عن طريق التريجر
  const resolved = ctx.loader?.resolveTrigger?.(clean) || null
  if (resolved?.unit) {
    const hintPath = resolved.unit.filePath || resolved.unit.file || resolved.unit.__file || ''
    if (hintPath) {
      const fullHint = path.resolve(ROOT_DIR, hintPath)
      const stat = await fsp.stat(fullHint).catch(() => null)
      if (stat?.isFile() && isInsideUnitsDir(fullHint)) {
        return { status: 'ok', file: await buildFileInfo(fullHint) }
      }
    }

    if (resolved.unit.id) {
      const escapedId = resolved.unit.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const idRx = new RegExp(`\\bid\\s*:\\s*['"\`]${escapedId}['"\`]`)
      for (const fp of allFiles) {
        const src = await fsp.readFile(fp, 'utf8').catch(() => '')
        if (idRx.test(src)) {
          return { status: 'ok', file: await buildFileInfo(fp) }
        }
      }
    }
  }

  // 3) البحث باسم الملف أو الـ id داخل مجلد units/
  const lower = clean.toLowerCase()
  const matches = []
  for (const fp of allFiles) {
    const base = path.basename(fp).toLowerCase()
    const noExt = base.replace(/\.(m?js|cjs)$/i, '')
    if (base === lower || noExt === lower) {
      matches.push(fp)
    }
  }

  if (matches.length === 1) {
    return { status: 'ok', file: await buildFileInfo(matches[0]) }
  }
  if (matches.length > 1) {
    return {
      status: 'ambiguous',
      paths: matches.map((fp) => path.relative(ROOT_DIR, fp).replace(/\\/g, '/'))
    }
  }

  return { status: 'not_found', query: clean }
}

export default {
  id: 'owner.delcmd',
  category: 'owner',
  description: {
    ar: 'حذف ملف أي أمر من مجلد units مع خطوة تأكيد قبل الحذف',
    en: 'Delete a command file from units/ with a safety confirmation step'
  },
  triggers: {
    ar: ['حذف_امر', 'حذف_أمر', 'مسح_امر', 'مسح_أمر', 'ازالة_امر'],
    en: ['delcmd', 'rmcmd', 'deletecmd', 'removecmd']
  },
  messages: {
    ar: {
      help: [
        '🗑️ *حذف أوامر البوت (بنظام التأكيد)*',
        '',
        '• `{prefix}{cmd} [اسم الأمر أو المسار]` — معاينة الملف قبل الحذف',
        '• `{prefix}{cmd} تأكيد` — تنفيذ الحذف خلال 45 ثانية',
        '• `{prefix}{cmd} الغاء` — إلغاء عملية الحذف المعلقة',
        '',
        'مثال: `{prefix}{cmd} حجر` أو `{prefix}{cmd} units/fun/rps.js`'
      ].join('\n'),
      outside: '🔒 ممنوع حذف ملفات خارج مجلد `units/` حفاظاً على ملفات النظام.',
      protected: '🛡️ الملف `{path}` محمي ولا يمكن حذفه من واتساب.',
      notFound: '❌ ملقتش أمر أو ملف بالاسم ده: `{query}`\nجرب `{prefix}كشف {query}` عشان تتأكد من اسمه.',
      ambiguous: '⚠️ فيه أكتر من ملف بنفس الاسم — اكتب المسار كامل للتأكيد:\n{list}',
      noPending: 'ℹ️ مفيش عملية حذف معلّقة حالياً (أو انتهت مهلة الـ 45 ثانية).',
      cancelled: '✅ تم إلغاء حذف الملف `{path}`.',
      alreadyGone: 'ℹ️ الملف `{path}` غير موجود أصلاً (تم حذفه مسبقاً).',
      deleted: [
        '✅ *تم حذف ملف الأمر بنجاح*',
        '',
        '• *الملف:* `{path}`',
        '• *المعرّف:* `{id}`',
        '• *الحالة:* {reloadNote}'
      ].join('\n'),
      error: '❌ فشل حذف الملف: {err}'
    },
    en: {
      help: [
        '🗑️ *Delete Bot Command (With Confirmation)*',
        '',
        '• `{prefix}{cmd} [command or path]` — Preview file before deletion',
        '• `{prefix}{cmd} confirm` — Confirm deletion within 45 seconds',
        '• `{prefix}{cmd} cancel` — Cancel pending deletion',
        '',
        'Example: `{prefix}{cmd} rps` or `{prefix}{cmd} units/fun/rps.js`'
      ].join('\n'),
      outside: '🔒 Deletion is restricted to `.js` files inside `units/` only.',
      protected: '🛡️ `{path}` is a protected core owner file and cannot be deleted from WhatsApp.',
      notFound: '❌ Could not find command or file: `{query}`\nTry `{prefix}findcmd {query}` first.',
      ambiguous: '⚠️ Multiple files share that name — specify the exact path:\n{list}',
      noPending: 'ℹ️ No pending deletion found (or the 45s confirmation window expired).',
      cancelled: '✅ Cancelled deletion of `{path}`.',
      alreadyGone: 'ℹ️ `{path}` no longer exists.',
      deleted: [
        '✅ *Command file deleted successfully*',
        '',
        '• *File:* `{path}`',
        '• *Unit ID:* `{id}`',
        '• *Status:* {reloadNote}'
      ].join('\n'),
      error: '❌ Failed to delete file: {err}'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 2
  },
  async execute(ctx) {
    prunePending()

    const cmd = ctx.command || (ctx.lang === 'en' ? 'delcmd' : 'حذف_امر')
    const rawText = String(ctx.text || '').trim()
    if (!rawText) {
      return await ctx.reply(ctx.t('help', { prefix: ctx.prefix, cmd }))
    }

    const pendingKey = `${ctx.chat}:${ctx.sender}`
    const argLower = rawText.toLowerCase()
    const isEn = ctx.lang === 'en'

    // 1) إلغاء الحذف المعلق
    if (['cancel', 'no', 'الغاء', 'إلغاء', 'لا'].includes(argLower)) {
      const pending = pendingDeletes.get(pendingKey)
      if (!pending) return await ctx.reply(ctx.t('noPending'))
      pendingDeletes.delete(pendingKey)
      return await ctx.reply(ctx.t('cancelled', { path: pending.relPath }))
    }

    // 2) تأكيد وتنفيذ الحذف
    if (['confirm', 'yes', 'تأكيد', 'تاكيد', 'نعم'].includes(argLower)) {
      const pending = pendingDeletes.get(pendingKey)
      if (!pending || Date.now() > pending.expiresAt) {
        pendingDeletes.delete(pendingKey)
        return await ctx.reply(ctx.t('noPending'))
      }

      pendingDeletes.delete(pendingKey)

      if (!isInsideUnitsDir(pending.fullPath) || PROTECTED_REL_PATHS.has(pending.relPath)) {
        return await ctx.reply(ctx.t('protected', { path: pending.relPath }))
      }

      try {
        const exists = await fsp.stat(pending.fullPath).catch(() => null)
        if (!exists?.isFile()) {
          return await ctx.reply(ctx.t('alreadyGone', { path: pending.relPath }))
        }

        await fsp.unlink(pending.fullPath)

        // محاولة تحديث الـ loader لو بيدعم التحديث الحي
        let reloaded = false
        try {
          if (typeof ctx.loader?.removeUnit === 'function') {
            await ctx.loader.removeUnit(pending.fullPath)
            reloaded = true
          } else if (typeof ctx.loader?.unloadUnit === 'function') {
            await ctx.loader.unloadUnit(pending.fullPath)
            reloaded = true
          } else if (typeof ctx.loader?.reload === 'function') {
            await ctx.loader.reload(ctx.kernel)
            reloaded = true
          }
        } catch {}

        const reloadNote = reloaded
          ? (isEn ? 'Unloaded from memory immediately' : 'تمت إزالته من الذاكرة فوراً')
          : (isEn ? 'Deleted from disk (takes effect on watcher sync or restart)' : 'تم حذفه من السيرفر (هيتشال من الذاكرة مع تحديث الـ watcher أو الريستارت)')

        await ctx.react('✅').catch(() => {})
        return await ctx.reply(
          ctx.t('deleted', {
            path: pending.relPath,
            id: pending.id || '—',
            reloadNote
          })
        )
      } catch (err) {
        await ctx.react('❌').catch(() => {})
        return await ctx.reply(ctx.t('error', { err: err?.message || String(err) }))
      }
    }

    // 3) الخطوة الأولى: فحص الهدف وطلب التأكيد
    const result = await resolveTarget(ctx, rawText)

    if (result.status === 'outside') {
      return await ctx.reply(ctx.t('outside'))
    }
    if (result.status === 'not_found') {
      return await ctx.reply(ctx.t('notFound', { query: result.query, prefix: ctx.prefix }))
    }
    if (result.status === 'ambiguous') {
      const list = result.paths.map((p, i) => `${i + 1}. \`${p}\``).join('\n')
      return await ctx.reply(ctx.t('ambiguous', { list }))
    }
    if (result.status !== 'ok') {
      return await ctx.reply(ctx.t('help', { prefix: ctx.prefix, cmd }))
    }

    const file = result.file
    if (PROTECTED_REL_PATHS.has(file.relPath)) {
      return await ctx.reply(ctx.t('protected', { path: file.relPath }))
    }

    if (pendingDeletes.size >= MAX_PENDING) {
      const oldest = pendingDeletes.keys().next().value
      if (oldest) pendingDeletes.delete(oldest)
    }

    pendingDeletes.set(pendingKey, {
      fullPath: file.fullPath,
      relPath: file.relPath,
      id: file.id,
      expiresAt: Date.now() + CONFIRM_TTL_MS
    })

    const trigPreview = file.triggers.length ? file.triggers.slice(0, 6).join(' ، ') : '—'

    const warnLines = isEn
      ? [
          '⚠️ *Confirm Command Deletion*',
          '',
          `📂 *Folder:* \`${file.folder}/\``,
          `📄 *File:* \`${file.fileName}\``,
          `📍 *Path:* \`${file.relPath}\``,
          `🆔 *Unit ID:* \`${file.id || '—'}\``,
          `📏 *Size:* ${formatBytes(file.size)} (${file.lines} lines)`,
          `⚡ *Triggers:* ${trigPreview}`,
          '',
          `⏳ Reply within *45s* to confirm:`,
          `• Confirm: \`${ctx.prefix}${cmd} confirm\``,
          `• Cancel: \`${ctx.prefix}${cmd} cancel\``
        ]
      : [
          '⚠️ *تأكيد حذف ملف أمر*',
          '',
          `📂 *المجلد:* \`${file.folder}/\``,
          `📄 *اسم الملف:* \`${file.fileName}\``,
          `📍 *المسار:* \`${file.relPath}\``,
          `🆔 *المعرّف (ID):* \`${file.id || '—'}\``,
          `📏 *الحجم:* ${formatBytes(file.size)} (${file.lines} سطر)`,
          `⚡ *الأوامر:* ${trigPreview}`,
          '',
          `⏳ معاك *45 ثانية* للتأكيد:`,
          `• للتأكيد: \`${ctx.prefix}${cmd} تأكيد\``,
          `• للإلغاء: \`${ctx.prefix}${cmd} الغاء\``
        ]

    await ctx.reply(warnLines.join('\n'))
  }
}