import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  '.npm',
  '.cache',
  'sessions',
  'session',
  'subsessions',
  'backups',
  'data',
  'database',
  'tmp',
  'temp',
  'logs'
])

const MEDIA_DIRS = new Set(['videos', 'image', 'images', 'media'])

const EXCLUDED_FILES = new Set([
  '.env',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  '.ds_store'
])

const EXCLUDED_EXTS = new Set([
  '.db',
  '.db-wal',
  '.db-shm',
  '.sqlite',
  '.sqlite3',
  '.zip',
  '.tar',
  '.gz',
  '.7z',
  '.rar',
  '.log'
])

const MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024 // تجاهل أي ملف فردي أكبر من 20MB

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function toDosTimeDate(date) {
  const year = Math.max(1980, date.getFullYear())
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f)
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f)
  return { dosTime, dosDate }
}

function buildExcludedAbsDirs(cfg) {
  const set = new Set()
  const sessionDirs = [
    cfg?.session?.mainDir,
    cfg?.session?.subDir,
    cfg?.session?.backupDir
  ].filter(Boolean)

  for (const rel of sessionDirs) {
    set.add(path.resolve(ROOT_DIR, rel))
  }
  return set
}

async function collectFiles(dir, { excludeAbsDirs, codeOnly }, results = [], skipped = { count: 0 }) {
  let entries = []
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return results
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    const lower = entry.name.toLowerCase()

    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(lower) || excludeAbsDirs.has(fullPath)) continue
      if (codeOnly && MEDIA_DIRS.has(lower)) continue
      await collectFiles(fullPath, { excludeAbsDirs, codeOnly }, results, skipped)
      continue
    }

    if (!entry.isFile()) continue
    if (EXCLUDED_FILES.has(lower) || lower.startsWith('.env.')) continue

    const ext = path.extname(lower)
    if (EXCLUDED_EXTS.has(ext) || lower.endsWith('.db-journal')) continue

    const stat = await fsp.stat(fullPath).catch(() => null)
    if (!stat) continue
    if (stat.size > MAX_SINGLE_FILE_BYTES) {
      skipped.count++
      continue
    }

    const relPath = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/')
    results.push({ fullPath, relPath, size: stat.size, mtime: stat.mtime })
  }

  return results
}

async function createZipArchive(files, outPath) {
  const fh = await fsp.open(outPath, 'w')
  const centralEntries = []
  let offset = 0

  try {
    for (const file of files) {
      const raw = await fsp.readFile(file.fullPath)
      const compressed = zlib.deflateRawSync(raw, { level: 6 })
      const nameBuf = Buffer.from(file.relPath, 'utf8')
      const crc = crc32(raw)
      const { dosTime, dosDate } = toDosTimeDate(file.mtime || new Date())

      const localHeader = Buffer.alloc(30)
      localHeader.writeUInt32LE(0x04034b50, 0)
      localHeader.writeUInt16LE(20, 4)
      localHeader.writeUInt16LE(0x0800, 6)
      localHeader.writeUInt16LE(8, 8)
      localHeader.writeUInt16LE(dosTime, 10)
      localHeader.writeUInt16LE(dosDate, 12)
      localHeader.writeUInt32LE(crc, 14)
      localHeader.writeUInt32LE(compressed.length, 18)
      localHeader.writeUInt32LE(raw.length, 22)
      localHeader.writeUInt16LE(nameBuf.length, 26)
      localHeader.writeUInt16LE(0, 28)

      await fh.write(localHeader)
      await fh.write(nameBuf)
      await fh.write(compressed)

      centralEntries.push({
        nameBuf,
        crc,
        compSize: compressed.length,
        uncompSize: raw.length,
        dosTime,
        dosDate,
        localOffset: offset
      })

      offset += localHeader.length + nameBuf.length + compressed.length
    }

    const centralStart = offset
    let centralSize = 0

    for (const entry of centralEntries) {
      const centralHeader = Buffer.alloc(46)
      centralHeader.writeUInt32LE(0x02014b50, 0)
      centralHeader.writeUInt16LE(20, 4)
      centralHeader.writeUInt16LE(20, 6)
      centralHeader.writeUInt16LE(0x0800, 8)
      centralHeader.writeUInt16LE(8, 10)
      centralHeader.writeUInt16LE(entry.dosTime, 12)
      centralHeader.writeUInt16LE(entry.dosDate, 14)
      centralHeader.writeUInt32LE(entry.crc, 16)
      centralHeader.writeUInt32LE(entry.compSize, 20)
      centralHeader.writeUInt32LE(entry.uncompSize, 24)
      centralHeader.writeUInt16LE(entry.nameBuf.length, 28)
      centralHeader.writeUInt16LE(0, 30)
      centralHeader.writeUInt16LE(0, 32)
      centralHeader.writeUInt16LE(0, 34)
      centralHeader.writeUInt16LE(0, 36)
      centralHeader.writeUInt32LE(0, 38)
      centralHeader.writeUInt32LE(entry.localOffset, 42)

      await fh.write(centralHeader)
      await fh.write(entry.nameBuf)
      centralSize += centralHeader.length + entry.nameBuf.length
    }

    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(0, 4)
    eocd.writeUInt16LE(0, 6)
    eocd.writeUInt16LE(centralEntries.length, 8)
    eocd.writeUInt16LE(centralEntries.length, 10)
    eocd.writeUInt32LE(centralSize, 12)
    eocd.writeUInt32LE(centralStart, 16)
    eocd.writeUInt16LE(0, 20)

    await fh.write(eocd)
  } finally {
    await fh.close()
  }

  const stat = await fsp.stat(outPath)
  return stat.size
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1048576).toFixed(2)} MB`
}

function resolvePrivateOwnerJid(ctx) {
  if (!ctx.isGroup && !ctx.chat?.endsWith('@g.us')) return ctx.chat

  const participants = ctx.msg?.groupMetadata?.participants || []
  const senderNum = String(ctx.sender || '').split('@')[0].split(':')[0].replace(/\D/g, '')
  const matched = participants.find((p) => {
    const nums = [p.id, p.jid, p.lid, p.phoneNumber].map((v) =>
      String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '')
    )
    return nums.includes(senderNum)
  })

  if (matched?.jid?.endsWith('@s.whatsapp.net')) return matched.jid
  if (matched?.phoneNumber?.endsWith('@s.whatsapp.net')) return matched.phoneNumber

  const owners = Array.isArray(ctx.config?.owners) ? ctx.config.owners : []
  const pnOwner = owners.find((o) => /^\d{8,15}$/.test(String(o).replace(/\D/g, '')) && !String(o).includes('@lid'))
  if (pnOwner) return `${String(pnOwner).replace(/\D/g, '')}@s.whatsapp.net`

  return ctx.sender
}

export default {
  id: 'owner.myscript',
  category: 'owner',
  description: {
    ar: 'ضغط وإرسال نسخة نظيفة من ملفات سكريبت البوت للمطور (بدون قاعدة البيانات أو جلسات المنصبين)',
    en: 'Zip and send a clean backup of the bot source code to the owner (excludes DB & sessions)'
  },
  triggers: {
    ar: ['سكريبتي', 'سكربتي', 'نسخة_البوت', 'سورس_البوت'],
    en: ['myscript', 'scriptbackup', 'exportbot']
  },
  messages: {
    ar: {
      packing: '⏳ جاري تجهيز وضغط ملفات البوت (بدون الداتا أو جلسات المنصبين)...',
      sentDm: '✅ تم إرسال نسخة السكريبت في *الخاص* حفاظاً على خصوصية ملفات البوت.',
      empty: '❌ لم يتم العثور على ملفات صالحة للضغط.',
      error: '❌ فشل إنشاء نسخة السكريبت: {err}'
    },
    en: {
      packing: '⏳ Packaging bot source files (excluding databases & sub-bot sessions)...',
      sentDm: '✅ Script archive sent to your *private chat* to keep your config safe.',
      empty: '❌ No eligible files found to archive.',
      error: '❌ Failed to create script backup: {err}'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 15
  },
  async execute(ctx) {
    const arg = String(ctx.args?.[0] || '').trim().toLowerCase()
    const codeOnly = ['code', 'nomedia', 'light', 'كود', 'خفيف', 'بدون_ميديا'].includes(arg)
    const isEn = ctx.lang === 'en'

    await ctx.react('⏳').catch(() => {})
    await ctx.reply(ctx.t('packing')).catch(() => {})

    const tmpDir = ctx.kernel?.paths?.temp || path.join(ROOT_DIR, 'tmp')
    await fsp.mkdir(tmpDir, { recursive: true })

    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
    const safeBotName = String(ctx.config?.bot?.name || 'bot')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .toLowerCase()
    const fileName = `${safeBotName}_${codeOnly ? 'code' : 'script'}_${stamp}.zip`
    const zipPath = path.join(tmpDir, `backup_${Date.now()}_${fileName}`)

    try {
      const excludeAbsDirs = buildExcludedAbsDirs(ctx.config)
      const skipped = { count: 0 }
      const files = await collectFiles(ROOT_DIR, { excludeAbsDirs, codeOnly }, [], skipped)

      if (!files.length) {
        await ctx.react('❌').catch(() => {})
        return await ctx.reply(ctx.t('empty'))
      }

      const rawTotal = files.reduce((sum, f) => sum + f.size, 0)
      const zipSize = await createZipArchive(files, zipPath)

      const caption = (isEn
        ? [
            `📦 *${ctx.config?.bot?.name || '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹'} — Script Backup*`,
            '',
            `• *Mode:* ${codeOnly ? 'Code Only (No Media)' : 'Full Script'}`,
            `• *Files:* ${files.length}`,
            `• *Archive Size:* ${formatBytes(zipSize)} (Original: ${formatBytes(rawTotal)})`,
            `• *Excluded:* \`node_modules\`, \`sessions/\`, \`data/\`, \`*.db\`, \`tmp/\`${codeOnly ? ', `image/`, `videos/`' : ''}`,
            ...(skipped.count ? [`• *Skipped (>20MB):* ${skipped.count} file(s)`] : []),
            '',
            `💡 Tip: Use \`${ctx.prefix}${ctx.command} code\` for a lighter code-only zip.`
          ]
        : [
            `📦 *نسخة سكريبت ${ctx.config?.bot?.name || '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹'}*`,
            '',
            `• *النوع:* ${codeOnly ? 'أكواد فقط (بدون صور وفيديوهات)' : 'السكريبت كامل'}`,
            `• *عدد الملفات:* ${files.length} ملف`,
            `• *الحجم بعد الضغط:* ${formatBytes(zipSize)} (الأصلي: ${formatBytes(rawTotal)})`,
            `• *المستبعد:* \`node_modules\`، \`sessions/\`، \`data/\`، \`*.db\`، \`tmp/\`${codeOnly ? '، `image/`، `videos/`' : ''}`,
            ...(skipped.count ? [`• *تم تخطي (أكبر من 20MB):* ${skipped.count} ملف`] : []),
            '',
            `💡 تقدر تستخدم \`${ctx.prefix}${ctx.command} كود\` لنسخة أخف بدون الصور والفيديوهات.`
          ]).join('\n')

      const inGroup = Boolean(ctx.isGroup || ctx.chat?.endsWith('@g.us'))
      const targetJid = resolvePrivateOwnerJid(ctx)

      await ctx.sock.sendMessage(
        targetJid,
        {
          document: { url: zipPath },
          mimetype: 'application/zip',
          fileName,
          caption
        },
        { quoted: inGroup ? undefined : (ctx.raw || ctx.msg?.raw) }
      )

      if (inGroup && targetJid !== ctx.chat) {
        await ctx.reply(ctx.t('sentDm'))
      }

      await ctx.react('✅').catch(() => {})
    } catch (err) {
      await ctx.react('❌').catch(() => {})
      await ctx.reply(ctx.t('error', { err: err?.message || String(err) }))
    } finally {
      if (fs.existsSync(zipPath)) {
        await fsp.unlink(zipPath).catch(() => {})
      }
    }
  }
}