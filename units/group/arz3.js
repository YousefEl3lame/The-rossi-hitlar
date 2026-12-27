import { generateWAMessageFromContent, proto } from '@whiskeysockets/baileys'

const BOT_NAME = '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹'
const CHANNEL_URL = 'https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336'
const MAX_BATCH_NUMBERS = 450
const BATCH_SIZE = 10
const BATCH_DELAY_MS = 3000

const pendingArz3 = new Map()

function getRandomNumbers(count) {
  if (typeof globalThis.getRandomNumbers === 'function') {
    const res = globalThis.getRandomNumbers(count)
    if (Array.isArray(res)) return res.map(String).slice(0, count)
  }
  const set = new Set()
  while (set.size < count) {
    const suffix = Math.floor(100000000 + Math.random() * 899999999)
    set.add(`201${suffix}@s.whatsapp.net`)
  }
  return [...set]
}

async function fetchGroups(sock) {
  if (typeof sock?.groupFetchAllParticipating !== 'function') return []
  const groupsData = await sock.groupFetchAllParticipating()
  return Object.entries(groupsData || {}).map(([id, group], index) => ({
    index: index + 1,
    id,
    subject: group?.subject || 'بدون اسم',
    memberCount: Array.isArray(group?.participants) ? group.participants.length : 0
  }))
}

async function sendInteractive(sock, jid, quoted, body, footer, buttons) {
  const msgContent = {
    viewOnceMessage: {
      message: {
        messageContextInfo: {
          deviceListMetadata: {},
          deviceListMetadataVersion: 2
        },
        interactiveMessage: proto.Message.InteractiveMessage.create({
          body: proto.Message.InteractiveMessage.Body.create({ text: body }),
          footer: proto.Message.InteractiveMessage.Footer.create({ text: footer || BOT_NAME }),
          nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: buttons.map((btn) => ({
              name: btn.name,
              buttonParamsJson: JSON.stringify(btn.params)
            }))
          })
        })
      }
    }
  }

  const prepared = generateWAMessageFromContent(jid, msgContent, { quoted })
  if (!prepared?.message) {
    await sock.sendMessage(jid, { text: `${body}\n\n${footer || BOT_NAME}` }, { quoted })
    return
  }
  await sock.relayMessage(jid, prepared.message, { messageId: prepared.key?.id })
}

export default {
  id: 'group.arz3',
  category: 'group',
  access: {
    role: 'owner', // غيّرها لـ 'user' لو عايز الكل يستخدمه
    cooldown: 5
  },
  actions: {
    run: {
      triggers: {
        ar: ['ارزع', 'arz3']
      },
      async execute(ctx) {
        const { sock, raw, chat, sender, args = [], prefix = '.' } = ctx
        const sessionKey = sender || chat
        const groups = await fetchGroups(sock)
        const firstArg = String(args[0] || '').trim()

        if (firstArg === 'confirm_yes' || firstArg === 'confirm_no') {
          const session = pendingArz3.get(sessionKey)
          pendingArz3.delete(sessionKey)

          if (!session) {
            return ctx.reply('❌ لا يوجد طلب تأكيد نشط.')
          }
          if (firstArg === 'confirm_no') {
            return ctx.reply('❌ تم إلغاء العملية.')
          }

          const numbers = getRandomNumbers(MAX_BATCH_NUMBERS)
          await ctx.reply(`⏳ تم التأكيد. جاري إضافة *${numbers.length}* رقم إلى *${session.groupName}*...`)

          for (let i = 0; i < numbers.length; i += BATCH_SIZE) {
            const batch = numbers.slice(i, i + BATCH_SIZE)
            try {
              await sock.groupParticipantsUpdate(session.groupId, batch, 'add')
            } catch (err) {
              console.error('arz3 batch error:', err)
            }
            if (i + BATCH_SIZE < numbers.length) {
              await new Promise((r) => setTimeout(r, BATCH_DELAY_MS))
            }
          }

          return ctx.reply(`✅ انتهت محاولة الإضافة في *${session.groupName}* — ${BOT_NAME}`)
        }

        if (firstArg) {
          const groupNum = Number.parseInt(firstArg, 10)
          const target = groups.find((g) => g.index === groupNum)
          if (!target) {
            return ctx.reply('❌ رقم الجروب غير صحيح.')
          }

          const session = {
            groupId: target.id,
            groupName: target.subject,
            memberCount: target.memberCount,
            groupNumber: target.index
          }
          pendingArz3.set(sessionKey, session)

          const confirmWord = String(args[1] || '').trim().toLowerCase()
          if (confirmWord === 'تاكيد' || confirmWord === 'تأكيد') {
            pendingArz3.delete(sessionKey)
            return this.execute({ ...ctx, args: ['confirm_yes'] })
          }

          const warnText =
            `*[ ❖ ${BOT_NAME} ❖ ]*\n\n` +
            `❖ *تحذير:* هذا الأمر يحظر الرقم وجروب المستهدف.\n` +
            `❖ *الجروب المستهدف للتنفيذ:* ${target.index}. ${target.subject}\n` +
            `👥 *الأعضاء:* ${target.memberCount}\n` +
            `🔢 *عدد الأرقام:* ${MAX_BATCH_NUMBERS}\n` +
            `❖ *اختار نعم أو لا من الأزرار تحت*`

          await sendInteractive(sock, chat, raw, warnText, CHANNEL_URL, [
            {
              name: 'quick_reply',
              params: { display_text: '⚠️ [ نعم تأكيد ]', id: `${prefix}ارزع confirm_yes` }
            },
            {
              name: 'quick_reply',
              params: { display_text: '❌ [ لا ]', id: `${prefix}ارزع confirm_no` }
            }
          ])
          return
        }

        const visibleGroups = groups.slice(0, 50)
        const rows = visibleGroups.map((g) => ({
          header: `${g.index}. ${g.subject}`.slice(0, 24),
          title: `👥 ${g.memberCount} عضو`,
          id: `${prefix}ارزع ${g.index}`
        }))

        const introText =
          `*[ ❖ ${BOT_NAME} ❖ ]*\n\n` +
          `❖ *اختار الجروب المستهدف*\n` +
          `❖ *العدد [ ${groups.length} ]*\n` +
          `⚠️ *تحذير:* هذا الأمر يحظر الرقم وجروب المستهدف.\n` +
          `❖ *افتح القائمة واختار جروب*`

        await sendInteractive(sock, chat, raw, introText, BOT_NAME, [
          {
            name: 'single_select',
            params: {
              title: '🤍 [ اختر الجروب ]',
              sections: [{ title: `الجروبات (${visibleGroups.length})`, rows }]
            }
          },
          {
            name: 'cta_url',
            params: { display_text: '📢 القناة', url: CHANNEL_URL, merchant_url: CHANNEL_URL }
          }
        ])
      }
    }
  }
}
