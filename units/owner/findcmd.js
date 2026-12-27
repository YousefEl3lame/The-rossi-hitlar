import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const UNITS_DIR = path.join(ROOT_DIR, 'units')

async function scanUnitFiles(dir = UNITS_DIR, list = []) {
  let entries = []
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return list
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await scanUnitFiles(fullPath, list)
    } else if (entry.isFile() && /\.(m?js|cjs)$/i.test(entry.name)) {
      list.push(fullPath)
    }
  }
  return list
}

function extractMetaFromSource(source) {
  const idMatch = source.match(/\bid\s*:\s*['"`]([^'"`]+)['"`]/)
  const catMatch = source.match(/\bcategory\s*:\s*['"`]([^'"`]+)['"`]/)
  const roleMatch = source.match(/\brole\s*:\s*['"`]([^'"`]+)['"`]/)
  const scopeMatch = source.match(/\bscope\s*:\s*['"`]([^'"`]+)['"`]/)

  const triggers = []
  const trigBlock = source.match(/\btriggers\s*:\s*\{([\s\S]*?)\}/)
  if (trigBlock) {
    const strRx = /['"`]([^'"`]+)['"`]/g
    let m
    while ((m = strRx.exec(trigBlock[1])) !== null) {
      if (m[1] !== 'ar' && m[1] !== 'en') triggers.push(m[1])
    }
  }

  return {
    id: idMatch?.[1] || '',
    category: catMatch?.[1] || '',
    role: roleMatch?.[1] || 'user',
    scope: scopeMatch?.[1] || 'all',
    triggers: [...new Set(triggers)]
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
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

function collectUnitTriggers(unit) {
  if (!unit?.triggers) return { ar: [], en: [] }
  if (Array.isArray(unit.triggers)) return { ar: unit.triggers, en: [] }
  return {
    ar: Array.isArray(unit.triggers.ar) ? unit.triggers.ar : [],
    en: Array.isArray(unit.triggers.en) ? unit.triggers.en : []
  }
}

async function indexAllUnits() {
  const files = await scanUnitFiles(UNITS_DIR)
  const records = []

  for (const fullPath of files) {
    try {
      const [content, stat] = await Promise.all([
        fsp.readFile(fullPath, 'utf8'),
        fsp.stat(fullPath)
      ])
      const relPath = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/')
      const folder = path.dirname(relPath)
      const fileName = path.basename(relPath)
      const baseName = fileName.replace(/\.(m?js|cjs)$/i, '')
      const meta = extractMetaFromSource(content)

      records.push({
        fullPath,
        relPath,
        folder,
        fileName,
        baseName,
        size: stat.size,
        lines: content.split('\n').length,
        ...meta
      })
    } catch {}
  }

  return records
}

export default {
  id: 'owner.findcmd',
  category: 'owner',
  description: {
    ar: 'كشف مكان ملف ومجلد أي أمر في البوت لتسهيل تعديله أو حذفه',
    en: 'Locate the exact file and folder of any bot command'
  },
  triggers: {
    ar: ['كشف', 'كشف_امر', 'كشف_أمر', 'فين', 'مكان_الامر', 'بحث_امر'],
    en: ['findcmd', 'wherecmd', 'locate', 'whichcmd']
  },
  messages: {
    ar: {
      help: [
        '🔎 *كشف مكان الأوامر والملفات*',
        '',
        '• `{prefix}{cmd} [اسم الأمر]` — يجيبلك الملف والمجلد بتاع الأمر بالظبط',
        '• `{prefix}{cmd} [اسم المجلد]` — يعرض كل الملفات اللي جوه مجلد معين (مثل: `fun` أو `media` أو `owner`)',
        '',
        'مثال: `{prefix}{cmd} حب` أو `{prefix}{cmd} xo`'
      ].join('\n'),
      notFound: '❌ ملقتش أي أمر أو ملف مطابق لـ `{query}`.'
    },
    en: {
      help: [
        '🔎 *Command & File Locator*',
        '',
        '• `{prefix}{cmd} [command]` — Find the exact file and folder of a command',
        '• `{prefix}{cmd} [folder]` — List all command files inside a folder (e.g. `fun`, `media`, `owner`)',
        '',
        'Example: `{prefix}{cmd} love` or `{prefix}{cmd} xo`'
      ].join('\n'),
      notFound: '❌ No command or file matched `{query}`.'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 2
  },
  async execute(ctx) {
    const cmd = ctx.command || (ctx.lang === 'en' ? 'findcmd' : 'كشف')
    const rawQuery = String(ctx.text || '').trim()
    if (!rawQuery) {
      return await ctx.reply(ctx.t('help', { prefix: ctx.prefix, cmd }))
    }

    const query = stripLeadingPrefix(rawQuery, ctx.config?.prefixes || ['.'])
    const qLower = query.toLowerCase()
    const isEn = ctx.lang === 'en'

    const records = await indexAllUnits()

    // 1) البحث المباشر عبر الـ loader عن طريق التريجر
    const resolved = ctx.loader?.resolveTrigger?.(query) || null
    let exactRecord = null

    if (resolved?.unit) {
      const unitId = resolved.unit.id
      const hintPath = resolved.unit.filePath || resolved.unit.file || resolved.unit.__file || ''

      if (hintPath) {
        const normHint = path.relative(ROOT_DIR, path.resolve(ROOT_DIR, hintPath)).replace(/\\/g, '/')
        exactRecord = records.find((r) => r.relPath === normHint) || null
      }
      if (!exactRecord && unitId) {
        exactRecord = records.find((r) => r.id === unitId) || null
      }
    }

    // 2) البحث باسم الملف أو الـ id مباشرة
    if (!exactRecord) {
      exactRecord = records.find(
        (r) =>
          r.baseName.toLowerCase() === qLower ||
          r.fileName.toLowerCase() === qLower ||
          r.relPath.toLowerCase() === qLower ||
          r.id.toLowerCase() === qLower ||
          r.triggers.some((t) => t.toLowerCase() === qLower)
      ) || null
    }

    if (exactRecord) {
      const unit = resolved?.unit
      const trigObj = unit ? collectUnitTriggers(unit) : { ar: exactRecord.triggers, en: [] }
      const arList = trigObj.ar.length ? trigObj.ar.join(' ، ') : '—'
      const enList = trigObj.en.length ? trigObj.en.join(', ') : '—'
      const role = unit?.access?.role || exactRecord.role || 'user'
      const scope = unit?.access?.scope || exactRecord.scope || 'all'
      const category = unit?.category || exactRecord.category || path.basename(exactRecord.folder)

      const lines = isEn
        ? [
            '🔎 *Command Location Found*',
            '',
            `📂 *Folder:* \`${exactRecord.folder}/\``,
            `📄 *File:* \`${exactRecord.fileName}\``,
            `📍 *Full Path:* \`${exactRecord.relPath}\``,
            `🆔 *Unit ID:* \`${unit?.id || exactRecord.id || '—'}\``,
            `🏷️ *Category:* \`${category}\` | *Role:* \`${role}\` | *Scope:* \`${scope}\``,
            `📏 *Size:* ${formatBytes(exactRecord.size)} (${exactRecord.lines} lines)`,
            `⚡ *Triggers (EN):* ${enList}`,
            `⚡ *Triggers (AR):* ${arList}`,
            '',
            `💡 View code: \`${ctx.prefix}code ${exactRecord.relPath}\``
          ]
        : [
            '🔎 *تم العثور على مكان الأمر*',
            '',
            `📂 *المجلد:* \`${exactRecord.folder}/\``,
            `📄 *اسم الملف:* \`${exactRecord.fileName}\``,
            `📍 *المسار الكامل:* \`${exactRecord.relPath}\``,
            `🆔 *المعرّف (ID):* \`${unit?.id || exactRecord.id || '—'}\``,
            `🏷️ *القسم:* \`${category}\` | *الصلاحية:* \`${role}\` | *النطاق:* \`${scope}\``,
            `📏 *الحجم:* ${formatBytes(exactRecord.size)} (${exactRecord.lines} سطر)`,
            `⚡ *أوامر عربي:* ${arList}`,
            `⚡ *أوامر إنجليزي:* ${enList}`,
            '',
            `💡 لعرض كود الملف: \`${ctx.prefix}كود ${exactRecord.relPath}\``
          ]

      return await ctx.reply(lines.join('\n'))
    }

    // 3) لو كتب اسم مجلد (مثلاً: fun أو units/fun)
    const folderMatches = records.filter(
      (r) =>
        r.folder.toLowerCase() === qLower ||
        r.folder.toLowerCase() === `units/${qLower}` ||
        path.basename(r.folder).toLowerCase() === qLower
    )

    if (folderMatches.length > 0) {
      const folderName = folderMatches[0].folder
      const listLines = folderMatches
        .sort((a, b) => a.fileName.localeCompare(b.fileName))
        .map((r, i) => {
          const sample = r.triggers.slice(0, 3).join(' / ') || r.baseName
          return `${i + 1}. \`${r.fileName}\` — (${sample})`
        })

      const header = isEn
        ? `📂 *Folder:* \`${folderName}/\` (${folderMatches.length} files)\n`
        : `📂 *محتويات المجلد:* \`${folderName}/\` (${folderMatches.length} ملف)\n`

      return await ctx.reply(`${header}\n${listLines.join('\n')}`)
    }

    // 4) بحث جزئي (Fuzzy) في أسماء الملفات والتريجرز
    const partial = records.filter(
      (r) =>
        r.relPath.toLowerCase().includes(qLower) ||
        r.id.toLowerCase().includes(qLower) ||
        r.triggers.some((t) => t.toLowerCase().includes(qLower))
    ).slice(0, 12)

    if (partial.length > 0) {
      const items = partial.map(
        (r, i) => `${i + 1}. \`${r.relPath}\` (${r.triggers.slice(0, 3).join(' / ') || r.id || r.baseName})`
      )
      const msg = isEn
        ? `🔎 *Closest matches for* \`${query}\`:\n\n${items.join('\n')}`
        : `🔎 *أقرب نتائج لـ* \`${query}\`:\n\n${items.join('\n')}`
      return await ctx.reply(msg)
    }

    await ctx.reply(ctx.t('notFound', { query }))
  }
}