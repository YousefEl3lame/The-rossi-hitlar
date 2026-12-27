import crypto from 'node:crypto'
import os from 'node:os'
import {
  proto,
  generateMessageIDV2,
  generateWAMessageFromContent
} from '@whiskeysockets/baileys'
import { listAuthSessions } from '../../magi/authStore.js'

const MAX_HISTORY = 6
const telemetryHistory = []

function recordSample(onlineSubs = 0) {
  const rssMB = Math.round(process.memoryUsage().rss / 1024 / 1024)
  const now = new Date()
  const label = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`

  telemetryHistory.push({ label, rssMB, onlineSubs })
  if (telemetryHistory.length > MAX_HISTORY) {
    telemetryHistory.shift()
  }
}

// عينة أولية عند تحميل الأمر
recordSample(0)

function formatUptime(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m ${sec % 60}s`
}

async function sendA2UI(ctx, sections) {
  const payload = {
    __typename: 'GenAIUnifiedResponse',
    response_id: crypto.randomUUID(),
    sections: sections.map((sec, i) => {
      const surfaceId = `s${i + 1}`
      return {
        __typename: 'GenAIUnifiedResponseSection',
        view_model: {
          __typename: 'GenAISingleLayoutViewModel',
          primitive: {
            __typename: 'GenAIDeclarativeUIPrimitive',
            format: 'a2ui/1.0',
            version: 2,
            uuid: crypto.randomUUID(),
            is_streaming: 0,
            fallback_text: sec.fallback || 'MAGI Dashboard',
            ui_json: JSON.stringify([
              {
                version: '1.0',
                createSurface: {
                  surfaceId,
                  catalogId: `https://meta.ai/a2ui/catalogs/meta_ai/v${sec.catalog || 5}/catalog.json`
                }
              },
              ...(sec.model ? [{ version: '1.0', updateDataModel: { surfaceId, path: '/', value: sec.model } }] : []),
              { version: '1.0', updateComponents: { surfaceId, components: sec.components } }
            ])
          }
        }
      }
    })
  }

  const msgContent = proto.Message.fromObject({
    botForwardedMessage: {
      message: {
        richResponseMessage: {
          messageType: 1,
          unifiedResponse: { data: Buffer.from(JSON.stringify(payload), 'utf8') },
          contextInfo: {
            forwardingScore: 1,
            isForwarded: true,
            forwardedAiBotMessageInfo: {
              botName: 'Meta AI',
              botJid: '13135550002@s.whatsapp.net',
              creatorName: ''
            },
            pairedMediaType: 0,
            forwardOrigin: 4,
            botMessageSharingInfo: { botEntryPointOrigin: 1, forwardScore: 1 }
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
}

export default {
  id: 'owner.status',
  category: 'owner',
  description: {
    ar: 'عرض داشبورد تفاعلي بالرسم البياني لحالة السيرفر والرام والبوتات الفرعية',
    en: 'Display an interactive A2UI dashboard with live charts for server, RAM, and sub-bots'
  },
  triggers: {
    ar: ['حالة', 'داشبورد', 'السيرفر', 'لوحة'],
    en: ['status', 'dashboard', 'panel']
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 5
  },
  async execute(ctx) {
    const isEn = ctx.lang === 'en'
    const mem = process.memoryUsage()
    const rssMB = Math.round(mem.rss / 1024 / 1024)
    const heapMB = Math.round(mem.heapUsed / 1024 / 1024)
    const totalSysMB = Math.round(os.totalmem() / 1024 / 1024)
    const usedSysMB = Math.round((os.totalmem() - os.freemem()) / 1024 / 1024)
    const sysRamPct = Math.min(100, Math.round((usedSysMB / Math.max(1, totalSysMB)) * 100))

    const subunits = ctx.kernel?.services?.get('subunits')
    const allSubs = subunits?.listSubUnits ? subunits.listSubUnits() : []
    const onlineSubs = allSubs.filter((b) => b.status === 'open').length
    const maxSubs = Number(ctx.config?.subunits?.max || 100)
    let savedSubs = 0
    try { savedSubs = listAuthSessions().length } catch {}

    recordSample(onlineSubs)

    // ضمان وجود نقطتين على الأقل عشان الرسم البياني يظهر بشكل سليم من أول مرة
    const samples = telemetryHistory.length >= 2
      ? telemetryHistory
      : [
          { label: 'Boot', rssMB: Math.max(1, rssMB - 5), onlineSubs },
          ...telemetryHistory
        ]

    const uptime = formatUptime(Date.now() - (ctx.kernel?.startedAt || Date.now()))
    const botName = ctx.config?.bot?.name || '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹'
    const unitCode = ctx.config?.bot?.unitCode || '00'
    const mainOnline = ctx.kernel?.state === 'SYNCHRONIZED'

    const sections = [
      {
        catalog: 5,
        fallback: `${botName} Status: ${onlineSubs}/${maxSubs} Sub-Bots | RAM ${rssMB}MB`,
        components: [
          { id: 'root', component: 'Column', children: ['head', 'hero', 'stats', 'ramChart', 'rings', 'bars', 'call'] },
          {
            id: 'head',
            component: 'Header',
            title: `${botName} // MAGI`,
            subtitle: isEn ? `UNIT-${unitCode} Live Telemetry` : `لوحة تحكم UNIT-${unitCode} المباشرة`
          },
          {
            id: 'hero',
            component: 'Hero',
            value: String(onlineSubs),
            unit: `/ ${maxSubs}`,
            label: isEn ? 'Active Sub-Bots' : 'البوتات الفرعية المتصلة'
          },
          {
            id: 'stats',
            component: 'Stats',
            layout: 'grid',
            items: [
              { label: isEn ? 'Main Bot' : 'البوت الأساسي', value: mainOnline ? 'ONLINE' : 'OFFLINE' },
              { label: isEn ? 'Uptime' : 'مدة التشغيل', value: uptime },
              { label: isEn ? 'Bot RAM (RSS)' : 'رام البوت', value: `${rssMB} MB` },
              { label: isEn ? 'Heap Used' : 'الـ Heap', value: `${heapMB} MB` },
              { label: isEn ? 'Saved DB' : 'جلسات DB', value: String(savedSubs) },
              { label: isEn ? 'CPU Load' : 'ضغط المعالج', value: (os.loadavg?.()[0] || 0).toFixed(2) }
            ]
          },
          {
            id: 'ramChart',
            component: 'Chart',
            kind: 'line',
            labels: samples.map((s) => s.label),
            series: [
              { name: isEn ? 'Bot RAM (MB)' : 'رام البوت (MB)', values: samples.map((s) => s.rssMB) },
              { name: isEn ? 'Sub-Bots' : 'البوتات الفرعية', values: samples.map((s) => s.onlineSubs) }
            ]
          },
          {
            id: 'rings',
            component: 'Rings',
            items: [
              { label: isEn ? 'Heap / RSS' : 'الـ Heap', value: heapMB, max: Math.max(rssMB, heapMB, 1) },
              { label: isEn ? 'Sub-Bots' : 'البوتات', value: onlineSubs, max: maxSubs }
            ]
          },
          {
            id: 'bars',
            component: 'Bars',
            style: 'thick',
            items: [
              { label: isEn ? 'Sub-Bot Slots' : 'استهلاك مقاعد البوتات', value: onlineSubs, max: maxSubs },
              { label: isEn ? 'Server RAM %' : 'استهلاك رام السيرفر %', value: sysRamPct, max: 100 }
            ]
          },
          {
            id: 'call',
            component: 'Callout',
            text: mainOnline
              ? (isEn ? 'All MAGI subsystems are operational.' : 'جميع أنظمة MAGI تعمل بكفاءة.')
              : (isEn ? 'Main unit offline — Sub-bots running independently.' : 'البوت الأساسي مفصول — البوتات الفرعية تعمل باستقلالية.'),
            tone: mainOnline ? 'positive' : 'warning'
          }
        ]
      }
    ]

    try {
      await sendA2UI(ctx, sections)
    } catch {
      await ctx.reply(
        `📊 *${botName} Status*\n• Main: ${mainOnline ? '🟢' : '🔴'}\n• Sub-Bots: ${onlineSubs}/${maxSubs} (DB: ${savedSubs})\n• Bot RAM: ${rssMB} MB | Server: ${sysRamPct}%\n• Uptime: ${uptime}`
      )
    }
  }
}