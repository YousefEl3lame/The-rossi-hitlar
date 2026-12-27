import { defineUnit } from '../../magi/unit.js'
import {
  deleteAuthSession,
  exportAuthSession,
  hasAuthSession,
  listAuthSessions,
  writeRawKeysBatch
} from '../../magi/authStore.js'
import { extractNumber, normalizeJid } from '../../magi/socket.js'

const pendingPromotions = new Map()
const MAIN_SESSION_ID = 'main'

function cleanPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '')
  if (/^01[0125]\d{8}$/.test(digits)) return `2${digits}`
  return digits.length >= 7 && digits.length <= 15 ? digits : null
}

function resolveRealPhone(ctx, meta, subunitsService) {
  const argPhone = cleanPhone(ctx.args[0])
  if (argPhone && !String(ctx.args[0] || '').includes('@')) return argPhone

  const rawJid = normalizeJid(
    ctx.mentions?.[0] ||
    ctx.quoted?.sender ||
    (ctx.args[0]?.includes('@') ? ctx.args[0] : '')
  )
  if (!rawJid) return null

  if (rawJid.endsWith('@s.whatsapp.net')) {
    return cleanPhone(extractNumber(rawJid))
  }

  const targetNum = extractNumber(rawJid)

  for (const phone of listAuthSessions()) {
    const entry = subunitsService?.getSubUnit?.(phone)
    const u = entry?.sock?.user
    if (!u) continue
    const ids = [normalizeJid(u.lid || ''), normalizeJid(u.id || ''), normalizeJid(u.jid || '')].filter(Boolean)
    if (ids.includes(rawJid) || ids.some((id) => extractNumber(id) === targetNum)) {
      return phone
    }
  }

  const participants = meta?.participants || []
  const matched = participants.find((p) => {
    const pid = normalizeJid(p.id || '')
    const pjid = normalizeJid(p.jid || '')
    const plid = normalizeJid(p.lid || '')
    return (
      pid === rawJid ||
      pjid === rawJid ||
      plid === rawJid ||
      extractNumber(plid) === targetNum ||
      extractNumber(pid) === targetNum
    )
  })

  if (matched) {
    for (const candidate of [matched.phoneNumber, matched.jid, matched.id]) {
      const clean = normalizeJid(candidate || '')
      if (clean && !clean.endsWith('@lid')) {
        const phone = cleanPhone(extractNumber(clean))
        if (phone) return phone
      }
    }
  }

  return null
}

function findGroupSubBots(participants, subunitsService) {
  const participantIds = new Set()
  const participantNums = new Set()

  for (const p of participants || []) {
    for (const rawId of [p.id, p.jid, p.lid, p.phoneNumber]) {
      const clean = normalizeJid(rawId || '')
      if (!clean) continue
      participantIds.add(clean)
      const num = extractNumber(clean)
      if (num) participantNums.add(num)
    }
  }

  const savedPhones = listAuthSessions()
  const matched = []

  for (const phone of savedPhones) {
    const entry = subunitsService?.getSubUnit?.(phone) || null
    const sockUser = entry?.sock?.user
    const subIds = [
      normalizeJid(sockUser?.jid || ''),
      normalizeJid(sockUser?.id || ''),
      normalizeJid(sockUser?.lid || '')
    ].filter(Boolean)

    const inGroup =
      participantNums.has(phone) ||
      subIds.some((id) => participantIds.has(id) || participantNums.has(extractNumber(id)))

    if (inGroup) {
      matched.push({
        phone,
        status: entry?.status === 'open' ? 'open' : 'offline'
      })
    }
  }

  return matched
}

function archiveMainToSubUnit(kernel) {
  const mainStore = kernel.mainAuthStore
  const mainPhone = cleanPhone(
    kernel.socket?.user?.id?.split(':')[0]?.split('@')[0] ||
    kernel.socket?.user?.jid?.split('@')[0]
  )

  if (!mainPhone || !mainStore?.hasAuthSession(MAIN_SESSION_ID)) return null

  const rows = mainStore.exportAuthSession(MAIN_SESSION_ID)
  if (!rows.length) return null

  const batch = rows.map((row) => [row.key_id, row.value])
  writeRawKeysBatch(mainPhone, batch)
  return mainPhone
}

function clearPending(phone) {
  const existing = pendingPromotions.get(phone)
  if (existing) {
    clearTimeout(existing.timer)
    pendingPromotions.delete(phone)
    return true
  }
  return false
}

async function performSwapToMain(ctx, targetPhone, { keepOldMain = true } = {}) {
  clearPending(targetPhone)

  const mainStore = ctx.kernel.mainAuthStore
  const subunits = ctx.kernel.services.get('subunits')
  const rows = exportAuthSession(targetPhone)
  if (!rows.length) {
    await ctx.reply(ctx.t('empty', { phone: targetPhone }))
    return false
  }

  if (subunits?.stopSubUnit) {
    await subunits.stopSubUnit(targetPhone, { removeSession: false })
  }

  const oldMainPhone = keepOldMain ? archiveMainToSubUnit(ctx.kernel) : null

  mainStore.deleteAuthSession(MAIN_SESSION_ID)
  mainStore.writeRawKeysBatch(
    MAIN_SESSION_ID,
    rows.map((row) => [row.key_id, row.value])
  )

  deleteAuthSession(targetPhone)

  const msgKey = !keepOldMain
    ? 'successDeletedOld'
    : oldMainPhone
      ? 'successSwapped'
      : 'success'

  await ctx.reply(ctx.t(msgKey, { phone: targetPhone, oldMain: oldMainPhone || '', keys: rows.length }))

  setTimeout(() => {
    ctx.kernel.terminate('PROMOTE_SUBUNIT', 0)
  }, 1500)

  return true
}

async function initiatePromotion(ctx, targetPhone) {
  const rows = exportAuthSession(targetPhone)
  if (!rows.length) {
    return ctx.reply(ctx.t('empty', { phone: targetPhone }))
  }

  clearPending(targetPhone)

  const hasOldMain = Boolean(ctx.kernel.mainAuthStore?.hasAuthSession(MAIN_SESSION_ID))
  if (!hasOldMain) {
    return performSwapToMain(ctx, targetPhone, { keepOldMain: false })
  }

  try {
    await ctx.interactive()
      .setTitle(ctx.t('confirmTitle'))
      .setBody(ctx.t('confirmBody', { phone: targetPhone }))
      .addReply(ctx.t('deleteOldBtn'), `${ctx.prefix}${ctx.command} ${targetPhone} delete`)
      .addReply(ctx.t('keepOldBtn'), `${ctx.prefix}${ctx.command} ${targetPhone} keep`)
      .send(ctx.chat, { quoted: ctx.msg })
  } catch {
    await ctx.reply(ctx.t('confirmBody', { phone: targetPhone })).catch(() => {})
  }

  const timer = setTimeout(() => {
    if (!pendingPromotions.has(targetPhone)) return
    pendingPromotions.delete(targetPhone)
    performSwapToMain(ctx, targetPhone, { keepOldMain: true }).catch(() => {})
  }, 20_000)

  pendingPromotions.set(targetPhone, { timer })
}

export default defineUnit({
  id: 'owner.promote_sub',
  category: 'owner',
  description: {
    ar: 'تحويل بوت فرعي (أو ربط رقم جديد) ليصبح البوت الأساسي مع خيار نقل القديم كبوت فرعي أو حذفه',
    en: 'Promote a sub-bot (or link a new number) to main bot, with option to keep or delete the old main session'
  },
  access: {
    role: 'owner',
    scope: 'any',
    cooldown: 3
  },
  actions: {
    promote: {
      triggers: {
        ar: ['ترقية_بوت', 'تحويل_اساسي'],
        en: ['promotesub', 'setmain']
      }
    }
  },
  messages: {
    ar: {
      groupOrPhone: 'استخدم الأمر داخل جروب لعرض البوتات الفرعية، أو منشن/اكتب الرقم مباشرة.\nمثال: {prefix}{command} 201012345678',
      noSubInGroup: '❌ لا يوجد أي بوت فرعي منصب داخل هذا الجروب حالياً.\nيمكنك منشن رقم جديد أو كتابته مباشرة لربطه كبوت أساسي.',
      cantResolveLid: '❌ لم أتمكن من استخراج رقم الهاتف الحقيقي من المنشن (حساب محمي بـ LID).\nاكتب الرقم مباشرة: {prefix}{command} 201012345678',
      alreadyMain: '⚠️ الرقم +{phone} هو البوت الأساسي بالفعل!',
      listTitle: 'تحويل بوت فرعي لأساسي',
      listBody: 'اختر البوت الفرعي الموجود في هذا الجروب لتحويله إلى البوت الأساسي:',
      listBtn: 'اختر البوت',
      listSection: 'البوتات الفرعية في الجروب ({count})',
      statusOnline: '🟢 متصل الآن — اضغط للتحويل للبوت الأساسي',
      statusOffline: '⚪ غير متصل — اضغط للتحويل للبوت الأساسي',
      confirmTitle: 'جاري التحويل للبوت الأساسي',
      confirmBody: '⏳ جاري التحويل إلى الرقم *+{phone}*...\n\nهل تريد *حذف جلسة البوت الأساسي القديم* نهائياً؟\n⏱️ لديك *20 ثانية* للاختيار، وإذا لم يأتِ رد سيتم تحويل البوت الأساسي القديم إلى بوت فرعي تلقائياً.',
      deleteOldBtn: '🗑️ حذف جلسة الأساسي القديم',
      keepOldBtn: '🤖 تحويله لبوت فرعي الآن',
      pairingStart: '⏳ الرقم +{phone} غير منصب حالياً.\nجاري استخراج كود الربط لتحويله إلى البوت الأساسي...',
      pairingCodeTitle: 'كود ربط البوت الأساسي الجديد',
      pairingCodeBody: '📱 *الرقم:* +{phone}\n🔑 *كود الربط:* `{code}`\n\nافتح واتساب ← الأجهزة المرتبطة ← ربط برقم الهاتف.\nبمجرد الربط سيتم التحويل تلقائياً.',
      copyBtn: 'نسخ الكود',
      pairingFailed: '❌ فشل ربط الرقم +{phone}: {reason}',
      empty: '❌ جلسة الرقم +{phone} فارغة أو تالفة.',
      success: '✅ تم نقل جلسة +{phone} ({keys} مفتاح) لتصبح البوت الأساسي.\n🔄 جاري إعادة تشغيل النظام الآن...',
      successSwapped: '✅ تم التحويل بنجاح!\n\n👑 *البوت الأساسي الجديد:* +{phone}\n🤖 *تم نقل الأساسي القديم كبوت فرعي:* +{oldMain}\n🔄 جاري إعادة تشغيل النظام الآن...',
      successDeletedOld: '✅ تم التحويل بنجاح!\n\n👑 *البوت الأساسي الجديد:* +{phone}\n🗑️ *تم حذف جلسة البوت الأساسي القديم نهائياً.*\n🔄 جاري إعادة تشغيل النظام الآن...'
    },
    en: {
      groupOrPhone: 'Use this command in a group to list its sub-bots, or mention/provide a phone number directly.\nExample: {prefix}{command} 201012345678',
      noSubInGroup: '❌ No installed sub-bots were found in this group.\nYou can mention or type a new phone number to link it as the main bot.',
      cantResolveLid: '❌ Could not extract the real phone number from this mention (LID-protected).\nType the number directly: {prefix}{command} 201012345678',
      alreadyMain: '⚠️ +{phone} is already the main bot!',
      listTitle: 'Promote Sub-Bot to Main',
      listBody: 'Select a sub-bot from this group to promote as the main bot:',
      listBtn: 'Select Bot',
      listSection: 'Sub-Bots in Group ({count})',
      statusOnline: '🟢 Online — Tap to promote as main bot',
      statusOffline: '⚪ Offline — Tap to promote as main bot',
      confirmTitle: 'Switching Main Bot',
      confirmBody: '⏳ Switching main bot to *+{phone}*...\n\nDo you want to *permanently delete* the old main bot session?\n⏱️ You have *20 seconds* to choose, otherwise the old main bot will automatically become a sub-bot.',
      deleteOldBtn: '🗑️ Delete Old Main Session',
      keepOldBtn: '🤖 Move to Sub-Bot Now',
      pairingStart: '⏳ +{phone} is not installed yet.\nRequesting a pairing code to link it as the new main bot...',
      pairingCodeTitle: 'New Main Bot Pairing Code',
      pairingCodeBody: '📱 *Number:* +{phone}\n🔑 *Pairing Code:* `{code}`\n\nOpen WhatsApp -> Linked Devices -> Link with phone number.\nOnce linked, the switch will proceed automatically.',
      copyBtn: 'Copy Code',
      pairingFailed: '❌ Failed to link +{phone}: {reason}',
      empty: '❌ Session for +{phone} is empty or corrupted.',
      success: '✅ Session +{phone} ({keys} keys) promoted to main bot.\n🔄 Restarting kernel now...',
      successSwapped: '✅ Swap complete!\n\n👑 *New Main Bot:* +{phone}\n🤖 *Previous Main moved to Sub-Bots:* +{oldMain}\n🔄 Restarting kernel now...',
      successDeletedOld: '✅ Swap complete!\n\n👑 *New Main Bot:* +{phone}\n🗑️ *Previous main bot session deleted permanently.*\n🔄 Restarting kernel now...'
    }
  },
  async execute(ctx) {
    const subunits = ctx.kernel.services.get('subunits')
    const hasTargetInput = Boolean(ctx.args[0] || ctx.mentions?.length || ctx.quoted)
    const meta = ctx.isGroup
      ? (ctx.msg.groupMetadata || (await ctx.sock.groupMetadata(ctx.chat).catch(() => null)))
      : null

    if (!hasTargetInput) {
      if (!ctx.isGroup) {
        return ctx.reply(ctx.t('groupOrPhone', { prefix: ctx.prefix, command: ctx.command }))
      }

      const found = findGroupSubBots(meta?.participants, subunits)
      if (!found.length) {
        return ctx.reply(ctx.t('noSubInGroup'))
      }

      const builder = ctx.interactive()
        .setTitle(ctx.t('listTitle'))
        .setBody(ctx.t('listBody'))
        .addSelection(ctx.t('listBtn'))
        .makeSection(ctx.t('listSection', { count: found.length }))

      for (const bot of found) {
        builder.makeRow(
          '',
          `+${bot.phone}`,
          bot.status === 'open' ? ctx.t('statusOnline') : ctx.t('statusOffline'),
          `${ctx.prefix}${ctx.command} ${bot.phone}`
        )
      }

      return builder.send(ctx.chat, { quoted: ctx.msg })
    }

    const phone = resolveRealPhone(ctx, meta, subunits)
    if (!phone) {
      return ctx.reply(ctx.t('cantResolveLid', { prefix: ctx.prefix, command: ctx.command }))
    }

    const mode = String(ctx.args[1] || '').toLowerCase()
    if (mode === 'delete' || mode === 'keep') {
      return performSwapToMain(ctx, phone, { keepOldMain: mode !== 'delete' })
    }

    const currentMainPhone = cleanPhone(
      ctx.kernel.socket?.user?.id?.split(':')[0]?.split('@')[0] ||
      ctx.kernel.socket?.user?.jid?.split('@')[0]
    )
    if (currentMainPhone && phone === currentMainPhone) {
      return ctx.reply(ctx.t('alreadyMain', { phone }))
    }

    if (hasAuthSession(phone)) {
      return initiatePromotion(ctx, phone)
    }

    await ctx.reply(ctx.t('pairingStart', { phone }))

    let handled = false
    try {
      await subunits.startSubUnit(ctx.kernel, phone, {
        onCode: async (formatted, rawCode) => {
          try {
            await ctx.interactive()
              .setTitle(ctx.t('pairingCodeTitle'))
              .setBody(ctx.t('pairingCodeBody', { phone, code: formatted }))
              .addCopy(ctx.t('copyBtn'), rawCode || formatted.replace(/-/g, ''))
              .send(ctx.chat, { quoted: ctx.msg })
          } catch {
            await ctx.reply(ctx.t('pairingCodeBody', { phone, code: formatted })).catch(() => {})
          }
        },
        onOpen: async () => {
          if (handled) return
          handled = true
          setTimeout(() => {
            initiatePromotion(ctx, phone).catch(() => {})
          }, 2000)
        },
        onClose: async (reason, detail) => {
          if (handled) return
          await ctx.reply(
            ctx.t('pairingFailed', { phone, reason: detail || reason || 'timeout' })
          ).catch(() => {})
        }
      })
    } catch (err) {
      await ctx.reply(ctx.t('pairingFailed', { phone, reason: err.message }))
    }
  }
})