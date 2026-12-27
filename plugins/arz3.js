import { generateWAMessageFromContent, proto } from '@whiskeysockets/baileys';

const BOT_NAME = '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹';
const CHANNEL_URL = 'https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336';
const BANNER_URL = 'https://files.catbox.moe/placeholder.jpg'; // ضع رابط صورة مباشر هنا

const pendingArz3 = new Map();

const getGroupsList = async (conn) => {
    const groupsData = await conn.groupFetchAllParticipating();
    return Object.entries(groupsData).map(([id, group], index) => ({
        index: index + 1,
        id,
        subject: group.subject || 'بدون اسم',
        memberCount: Array.isArray(group.participants) ? group.participants.length : 0,
    }));
};

const sendInteractive = async (conn, jid, { body, footer, buttons, quoted }) => {
    const msgContent = {
        viewOnceMessage: {
            message: {
                messageContextInfo: {
                    deviceListMetadata: {},
                    deviceListMetadataVersion: 2,
                },
                interactiveMessage: proto.Message.InteractiveMessage.create({
                    body: proto.Message.InteractiveMessage.Body.create({ text: body }),
                    footer: proto.Message.InteractiveMessage.Footer.create({ text: footer || BOT_NAME }),
                    nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                        buttons: buttons.map((btn) => ({
                            name: btn.name,
                            buttonParamsJson: JSON.stringify(btn.params),
                        })),
                    }),
                }),
            },
        },
    };

    const prepared = generateWAMessageFromContent(jid, msgContent, { quoted });
    await conn.relayMessage(jid, prepared.message, { messageId: prepared.key.id });
};

const sendWarningCard = async (conn, m, usedPrefix, group, groupNumber) => {
    pendingArz3.set(m.sender, {
        groupId: group.id,
        groupName: group.subject,
        memberCount: group.memberCount,
        groupNumber,
    });

    const warnText =
        `*[ ❖ ${BOT_NAME} ❖ ]*\n\n` +
        `❖ *تحذير:* هذا الأمر يحظر الرقم وجروب المستهدف.\n` +
        `❖ *الجروب المستهدف للتنفيذ:* ${groupNumber}. ${group.subject}\n` +
        `👥 *الأعضاء:* ${group.memberCount}\n` +
        `🔢 *عدد الأرقام:* 450\n` +
        `❖ *اختار نعم أو لا من الأزرار تحت*`;

    return sendInteractive(conn, m.chat, {
        body: warnText,
        footer: CHANNEL_URL,
        quoted: m,
        buttons: [
            {
                name: 'quick_reply',
                params: {
                    display_text: '⚠️ [ نعم تأكيد ]',
                    id: `${usedPrefix}ارزع confirm_yes`,
                },
            },
            {
                name: 'quick_reply',
                params: {
                    display_text: '❌ [ لا ]',
                    id: `${usedPrefix}ارزع confirm_no`,
                },
            },
        ],
    });
};

const handler = async (m, { conn, args, usedPrefix }) => {
    const groups = await getGroupsList(conn);

    // 1. معالجة أزرار التأكيد (نعم / لا)
    if (args[0] === 'confirm_yes' || args[0] === 'confirm_no') {
        const session = pendingArz3.get(m.sender);
        if (!session) return m.reply('❌ لا يوجد طلب تأكيد نشط.');

        pendingArz3.delete(m.sender);

        if (args[0] === 'confirm_no') {
            return m.reply('❌ تم إلغاء العملية.');
        }

        if (typeof global.getRandomNumbers !== 'function') {
            return m.reply('❌ دالة getRandomNumbers غير معرّفة في السورس.');
        }

        const numbersToAdd = global.getRandomNumbers(450);
        await m.reply(`⏳ تم التأكيد. جاري إضافة *${numbersToAdd.length}* رقم إلى *${session.groupName}*...`);

        const batchSize = 15;
        for (let i = 0; i < numbersToAdd.length; i += batchSize) {
            const batch = numbersToAdd.slice(i, i + batchSize);
            try {
                await conn.groupParticipantsUpdate(session.groupId, batch, 'add');
            } catch (err) {
                console.error('arz3 batch error:', err);
            }
            await new Promise((r) => setTimeout(r, 1500));
        }

        return m.reply(`✅ انتهت محاولة الإضافة في *${session.groupName}* — ${BOT_NAME}`);
    }

    // 2. اختيار الجروب من القائمة أو عبر .ارزع [رقم]
    if (args[0]) {
        const groupNum = parseInt(args[0], 10);
        const target = groups.find((g) => g.index === groupNum);
        if (!target) return m.reply('❌ رقم الجروب غير صحيح.');

        const confirmWord = (args[1] || '').toLowerCase();
        if (confirmWord === 'تاكيد' || confirmWord === 'تأكيد') {
            pendingArz3.set(m.sender, {
                groupId: target.id,
                groupName: target.subject,
                memberCount: target.memberCount,
                groupNumber: target.index,
            });
            // يعيد استدعاء نفس مسار التأكيد الفعلي
            return handler(m, { conn, args: ['confirm_yes'], usedPrefix });
        }

        return sendWarningCard(conn, m, usedPrefix, target, target.index);
    }

    // 3. الواجهة الأولى: عرض عدد الجروبات + قائمة اختيار (single_select)
    const rows = groups.map((g) => ({
        header: `${g.index}. ${g.subject}`,
        title: `👥 ${g.memberCount} عضو`,
        id: `${usedPrefix}ارزع ${g.index}`,
    }));

    const introText =
        `*[ ❖ ${BOT_NAME} ❖ ]*\n\n` +
        `❖ *اختار الجروب المستهدف*\n` +
        `❖ *العدد [ ${groups.length} ]*\n` +
        `⚠️ *تحذير:* هذا الأمر يحظر الرقم وجروب المستهدف.\n` +
        `❖ *افتح القائمة واختار جروب*`;

    return sendInteractive(conn, m.chat, {
        body: introText,
        footer: BOT_NAME,
        quoted: m,
        buttons: [
            {
                name: 'single_select',
                params: {
                    title: '🤍 [ اختر الجروب ]',
                    sections: [
                        {
                            title: `الجروبات (${groups.length})`,
                            rows,
                        },
                    ],
                },
            },
            {
                name: 'cta_url',
                params: {
                    display_text: '📢 القناة',
                    url: CHANNEL_URL,
                    merchant_url: CHANNEL_URL,
                },
            },
        ],
    });
};

handler.command = ['ارزع'];
export default handler;
