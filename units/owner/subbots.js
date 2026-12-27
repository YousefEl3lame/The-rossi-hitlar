import { listAuthSessions } from '../../magi/authStore.js'

function formatUptime(ms, isEn) {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(totalSec / 86400)
  const h = Math.floor((totalSec % 86400) / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60

  if (isEn) {
    if (d > 0) return `${d}d ${h}h`
    if (h > 0) return `${h}h ${m}m`
    if (m > 0) return `${m}m ${s}s`
    return `${s}s`
  }

  if (d > 0) return `${d}ي ${h}س`
  if (h > 0) return `${h}س ${m}د`
  if (m > 0) return `${m}د ${s}ث`
  return `${s}ث`
}

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '')
  if (/^01[0125]\d{8}$/.test(digits)) return `2${digits}`
  return digits
}

export default {
  id: 'owner.subbots',
  category: 'owner',
  description: {
    ar: 'عرض عدد وحالة البوتات الفرعية المتصلة وإدارتها للمطور',
    en: 'View connected sub-bots count, status, and manage them'
  },
  triggers: {
    ar: ['بوتات', 'البوتات', 'فرعيات', 'الفرعيات'],
    en: ['subbots', 'bots', 'subunits']
  },
  messages: {
    ar: {
      unavailable: '❌ خدمة البوتات الفرعية (`subunits`) غير مفعّلة حالياً.',
      noPhone: '⚠️ اكتب الرقم بعد الأمر.\nمثال: `{prefix}{cmd} فصل 2010xxxxxxxx`',
      stopped: '✅ تم فصل البوت الفرعي `+{phone}` (مع الاحتفاظ بالجلسة).',
      removed: '🗑️ تم فصل البوت الفرعي `+{phone}` وحذف جلسته من القاعدة نهائياً.',
      notFound: '❌ الرقم `+{phone}` غير موجود ضمن البوتات النشطة.',
      reconnecting: '🔄 جاري إعادة توصيل الجلسات المحفوظة في الخلفية...'
    },
    en: {
      unavailable: '❌ Sub-units service is currently unavailable.',
      noPhone: '⚠️ Please provide a phone number.\nExample: `{prefix}{cmd} stop 2010xxxxxxxx`',
      stopped: '✅ Stopped sub-bot `+{phone}` (session kept).',
      removed: '🗑️ Stopped sub-bot `+{phone}` and deleted its saved session.',
      notFound: '❌ Number `+{phone}` is not currently active.',
      reconnecting: '🔄 Reconnecting saved sessions in the background...'
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 3
  },
  async execute(ctx) {
    const subunits = ctx.kernel?.services?.get('subunits')
    if (!subunits?.listSubUnits) {
      return await ctx.reply(ctx.t('unavailable'))
    }

    const cmd = ctx.command || (ctx.lang === 'en' ? 'subbots' : 'بوتات')
    const action = String(ctx.args?.[0] || '').trim().toLowerCase()
    const isEn = ctx.lang === 'en'

    // 1) فصل بوت فرعي (أو حذفه نهائياً)
    if (['stop', 'disconnect', 'فصل', 'ايقاف', 'إيقاف', 'del', 'delete', 'remove', 'حذف', 'مسح'].includes(action)) {
      const removeSession = ['del', 'delete', 'remove', 'حذف', 'مسح'].includes(action)
      const phone = normalizePhone(ctx.args?.slice(1).join('') || '')
      if (!phone) {
        return await ctx.reply(ctx.t('noPhone', { prefix: ctx.prefix, cmd }))
      }

      const stopped = await subunits.stopSubUnit(phone, { removeSession })
      if (!stopped && !removeSession) {
        return await ctx.reply(ctx.t('notFound', { phone }))
      }
      return await ctx.reply(ctx.t(removeSession ? 'removed' : 'stopped', { phone }))
    }

    // 2) إعادة توصيل الجلسات المحفوظة
    if (['reconnect', 'sync', 'توصيل', 'تحديث', 'اعادة'].includes(action)) {
      subunits.reconnectAll(ctx.kernel).catch(() => {})
      return await ctx.reply(ctx.t('reconnecting'))
    }

    // 3) عرض إحصائيات وقائمة البوتات الفرعية
    const all = subunits.listSubUnits()
    const maxLimit = Number(ctx.config?.subunits?.max || 100)

    let savedCount = 0
    try {
      savedCount = listAuthSessions().length
    } catch {}

    const online = all.filter((b) => b.status === 'open')
    const connecting = all.filter((b) => b.status === 'connecting' || b.status === 'reconnecting')
    const mainOnline = ctx.kernel?.state === 'SYNCHRONIZED'
    const now = Date.now()

    const headerLines = isEn
      ? [
          '🤖 *Sub-Bots Status Report*',
          '',
          `• *Main Bot:* ${mainOnline ? '🟢 Online' : '🔴 Offline'}`,
          `• *Connected Now:* *${online.length}* / ${maxLimit}`,
          `• *Connecting / Reconnecting:* ${connecting.length}`,
          `• *Saved Sessions (DB):* ${savedCount}`,
          `• *Free Slots:* ${Math.max(0, maxLimit - all.length)}`
        ]
      : [
          '🤖 *تقرير حالة البوتات الفرعية*',
          '',
          `• *البوت الأساسي:* ${mainOnline ? '🟢 متصل' : '🔴 مفصول'}`,
          `• *المتصل حالياً:* *${online.length}* / ${maxLimit}`,
          `• *جاري الاتصال:* ${connecting.length}`,
          `• *الجلسات المحفوظة (DB):* ${savedCount}`,
          `• *الأماكن المتاحة:* ${Math.max(0, maxLimit - all.length)}`
        ]

    if (all.length > 0) {
      const sorted = [...all].sort((a, b) => {
        if (a.status === 'open' && b.status !== 'open') return -1
        if (a.status !== 'open' && b.status === 'open') return 1
        return (a.connectedAt || 0) - (b.connectedAt || 0)
      })

      headerLines.push('', isEn ? '📋 *Active List:*' : '📋 *القائمة النشطة:*')

      sorted.forEach((b, idx) => {
        const icon = b.status === 'open' ? '🟢' : '🟡'
        const up = b.connectedAt ? formatUptime(now - b.connectedAt, isEn) : (isEn ? 'linking...' : 'بيتصل...')
        headerLines.push(`${idx + 1}. ${icon} +${b.phone} — \`${up}\``)
      })
    } else {
      headerLines.push('', isEn ? '_No active sub-bots right now._' : '_لا توجد بوتات فرعية متصلة حالياً._')
    }

    headerLines.push(
      '',
      isEn
        ? `💡 \`${ctx.prefix}${cmd} stop <num>\` | \`${ctx.prefix}${cmd} del <num>\` | \`${ctx.prefix}${cmd} reconnect\``
        : `💡 \`${ctx.prefix}${cmd} فصل <رقم>\` | \`${ctx.prefix}${cmd} حذف <رقم>\` | \`${ctx.prefix}${cmd} توصيل\``
    )

    await ctx.reply(headerLines.join('\n'))
  }
}