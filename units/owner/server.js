import os from 'node:os'

function fmtMb(bytes) {
  const mb = bytes / (1024 * 1024)
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

export default {
  id: 'owner.server',
  category: 'owner',
  description: {
    ar: 'عرض إحصائيات السيرفر أو إعادة تحميل الأوامر أو إعادة تشغيل البوت',
    en: 'View server stats, reload commands, or restart the bot'
  },
  triggers: {
    ar: ['سيرفر', 'السيرفر', 'تحديث_الاوامر', 'ريستارت', 'اعادة_تشغيل'],
    en: ['server', 'stats', 'reload', 'restart']
  },
  messages: {
    ar: {
      reloaded: '♻️ تم تحديث الأوامر بنجاح:\n• الوحدات: *{units}*\n• الاختصارات: *{triggers}*',
      restarting: '🔄 جاري حفظ البيانات وإعادة تشغيل البوت...',
      panel: [
        '🖥️ *حالة السيرفر والنظام:*',
        '• *وقت التشغيل:* {uptime}',
        '• *رام البوت (RSS):* {rss} (Heap: {heap})',
        '• *رام السيرفر:* {usedMem} / {totalMem}',
        '• *المعالج:* {cores} نواة | Load: {load}',
        '• *الوحدات النشطة:* {units} وحدة ({triggers} أمر)',
        '• *قاعدة البيانات:* {users} مستخدم | {chats} جروب',
        '• *النظام:* {platform} | Node {node}'
      ].join('\n')
    },
    en: {
      reloaded: '♻️ Commands reloaded:\n• Units: *{units}*\n• Triggers: *{triggers}*',
      restarting: '🔄 Flushing database and restarting bot...',
      panel: [
        '🖥️ *Server & Runtime Stats:*',
        '• *Uptime:* {uptime}',
        '• *Bot RAM (RSS):* {rss} (Heap: {heap})',
        '• *Server RAM:* {usedMem} / {totalMem}',
        '• *CPU:* {cores} cores | Load: {load}',
        '• *Loaded Units:* {units} units ({triggers} triggers)',
        '• *Database:* {users} users | {chats} groups',
        '• *Runtime:* {platform} | Node {node}'
      ].join('\n')
    }
  },
  access: {
    scope: 'all',
    role: 'owner',
    cooldown: 0
  },
  async execute(ctx) {
    const cmd = ctx.command.toLowerCase()

    if (cmd === 'reload' || cmd.startsWith('تحديث')) {
      const res = await ctx.loader.initUnits()
      return await ctx.reply(ctx.t('reloaded', res))
    }

    if (cmd === 'restart' || cmd === 'ريستارت' || cmd.startsWith('اعادة')) {
      await ctx.reply(ctx.t('restarting'))
      await ctx.kernel.terminate('OWNER_RESTART', 0)
      return
    }

    const mem = process.memoryUsage()
    const totalMem = os.totalmem()
    const usedMem = totalMem - os.freemem()
    const counts = ctx.db.getCounts?.() || { users: 0, chats: 0 }
    const allUnits = ctx.loader.getAllUnits?.() || []

    await ctx.reply(
      ctx.t('panel', {
        uptime: ctx.formatDuration(Date.now() - ctx.kernel.startedAt),
        rss: fmtMb(mem.rss),
        heap: fmtMb(mem.heapUsed),
        usedMem: fmtMb(usedMem),
        totalMem: fmtMb(totalMem),
        cores: (os.cpus() || []).length,
        load: os.loadavg?.()[0]?.toFixed(2) ?? '0.00',
        units: allUnits.length,
        triggers: allUnits.reduce((acc, u) => {
          for (const a of Object.values(u.actions || {})) {
            for (const list of Object.values(a.triggers || {})) acc += list.length
          }
          return acc
        }, 0),
        users: counts.users,
        chats: counts.chats,
        platform: `${os.platform()} ${os.arch()}`,
        node: process.version
      })
    )
  }
}