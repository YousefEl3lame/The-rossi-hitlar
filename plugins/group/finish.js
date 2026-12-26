const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let handler = async (m, { conn, participants, isAdmin, isBotAdmin }) => {
    // التحقق إن المرسل مشرف والبوت مشرف
    if (!isAdmin) return m.reply('❌ هذا الأمر متاح للمشرفين فقط.');
    if (!isBotAdmin) return m.reply('❌ يجب أن أكون مشرفاً في الجروب لتنفيذ الأمر.');

    // رقم البوت ورقم المرسل
    const botJid = conn.decodeJid ? conn.decodeJid(conn.user.id) : conn.user.id.split(':')[0] + '@s.whatsapp.net';

    // تصفية الأعضاء: استبعاد المشرفين والمنشئ والبوت والمرسل
    const targets = participants
        .filter((p) => !p.admin && p.id !== botJid && p.id !== m.sender)
        .map((p) => p.id);

    if (targets.length === 0) {
        return m.reply('ℹ️ لا يوجد أعضاء عاديون لطردهم.');
    }

    await m.reply(`⏳ جاري طرد ${targets.length} عضو...`);

    // الطرد على دفعات لتقليل خطر الحظر
    const batchSize = 5;
    for (let i = 0; i < targets.length; i += batchSize) {
        const chunk = targets.slice(i, i + batchSize);
        try {
            await conn.groupParticipantsUpdate(m.chat, chunk, 'remove');
        } catch (err) {
            console.error('خطأ أثناء الطرد:', err);
        }
        await delay(1500);
    }

    await m.reply('✅ تم تنفيذ أمر .فنش بنجاح.');
};

handler.help = ['فنش'];
handler.tags = ['group'];
handler.command = /^(فنش)$/i;
handler.group = true;
handler.admin = true;
handler.botAdmin = true;

export default handler;
