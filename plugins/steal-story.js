import { downloadContentFromMessage } from '@whiskeysockets/baileys';

let handler = async (m, { conn }) => {
    // التحقق أن الرسالة رد على استوري
    const quoted = m.quoted;
    if (!quoted) {
        return m.reply('❌ لازم ترد على استوري بالأمر *.اسرق*.');
    }

    const isStory =
        m.chat === 'status@broadcast' ||
        quoted.chat === 'status@broadcast' ||
        Boolean(quoted.key?.remoteJid === 'status@broadcast');

    if (!isStory) {
        return m.reply('❌ الرسالة اللي رادد عليها مش استوري.');
    }

    // تحديد نوع محتوى الاستوري
    const msgObj = quoted.msg || quoted;
    const mime = quoted.mimetype || msgObj.mimetype || '';

    try {
        if (/image/.test(mime) || msgObj.imageMessage) {
            const stream = await downloadContentFromMessage(
                msgObj.imageMessage || quoted,
                'image'
            );
            const buffer = await streamToBuffer(stream);
            const caption = msgObj.imageMessage?.caption || quoted.text || '';

            await conn.sendMessage(
                m.chat,
                { image: buffer, caption },
                { quoted: m }
            );
        } else if (/video/.test(mime) || msgObj.videoMessage) {
            const stream = await downloadContentFromMessage(
                msgObj.videoMessage || quoted,
                'video'
            );
            const buffer = await streamToBuffer(stream);
            const caption = msgObj.videoMessage?.caption || quoted.text || '';

            await conn.sendMessage(
                m.chat,
                { video: buffer, caption },
                { quoted: m }
            );
        } else if (/audio/.test(mime) || msgObj.audioMessage) {
            const stream = await downloadContentFromMessage(
                msgObj.audioMessage || quoted,
                'audio'
            );
            const buffer = await streamToBuffer(stream);
            const isPtt = Boolean(msgObj.audioMessage?.ptt);

            await conn.sendMessage(
                m.chat,
                { audio: buffer, ptt: isPtt, mimetype: 'audio/mp4' },
                { quoted: m }
            );
        } else {
            const text =
                quoted.text ||
                msgObj.extendedTextMessage?.text ||
                msgObj.conversation ||
                '';

            if (!text) {
                return m.reply('❌ مش قادر أقرأ نوع الاستوري دي.');
            }

            await conn.sendMessage(m.chat, { text }, { quoted: m });
        }
    } catch (err) {
        console.error('خطأ في أمر .اسرق:', err);
        await m.reply('❌ حصل خطأ أثناء سحب الاستوري.');
    }
};

async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

handler.help = ['اسرق'];
handler.tags = ['tools'];
handler.command = /^(اسرق)$/i;

export default handler;
