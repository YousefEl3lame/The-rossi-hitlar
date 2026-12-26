let handler = async (m, { conn, participants }) => {
    // تحديد الطرف الأول (اللي كتب الأمر) والطرف الثاني (اللي اتعمل له منشن أو رد عليه)
    const firstParty = m.sender;
    const mentioned = m.mentionedJid || [];
    const secondParty =
        mentioned[0] ||
        (m.quoted ? m.quoted.sender : null);

    if (!secondParty) {
        return m.reply('❌ لازم تعمل منشن للشخص أو ترد على رسالته مع الأمر *.طلاق*.');
    }

    if (secondParty === firstParty) {
        return m.reply('❌ مينفعش تعمل طلاق لنفسك.');
    }

    const firstTag = '@' + firstParty.split('@')[0];
    const secondTag = '@' + secondParty.split('@')[0];

    const text = ` *محكمة الأحوال الشخصية*

تم إعلان الطلاق بين:

💔 ${firstTag}

و

💔 ${secondTag}

نتمنى للطرفين حياة سعيدة بعيدًا عن بعض! 😂`;

    await conn.sendMessage(
        m.chat,
        {
            text,
            mentions: [firstParty, secondParty],
        },
        { quoted: m }
    );
};

handler.help = ['طلاق'];
handler.tags = ['group'];
handler.command = /^(طلاق)$/i;
handler.group = true;

export default handler;
