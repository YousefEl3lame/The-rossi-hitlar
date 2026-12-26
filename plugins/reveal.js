import { downloadContentFromMessage } from '@whiskeysockets/baileys';

let handler = async (m, { conn }) => {
    const quoted = m.quoted;
    if (!quoted) {
        return m.reply('❌ Reply to a view-once image, video, or voice note with *.reveal*.');
    }

    const rawMsg = quoted.message || quoted.msg || quoted;
    const viewOnceContainer =
        rawMsg?.viewOnceMessage?.message ||
        rawMsg?.viewOnceMessageV2?.message ||
        rawMsg?.viewOnceMessageV2Extension?.message ||
        rawMsg;

    const imageMsg =
        viewOnceContainer?.imageMessage ||
        (quoted.mtype === 'imageMessage' && quoted.msg?.viewOnce ? quoted.msg : null);
    const videoMsg =
        viewOnceContainer?.videoMessage ||
        (quoted.mtype === 'videoMessage' && quoted.msg?.viewOnce ? quoted.msg : null);
    const audioMsg =
        viewOnceContainer?.audioMessage ||
        (quoted.mtype === 'audioMessage' && quoted.msg?.viewOnce ? quoted.msg : null);

    const isViewOnce =
        Boolean(
            rawMsg?.viewOnceMessage ||
                rawMsg?.viewOnceMessageV2 ||
                rawMsg?.viewOnceMessageV2Extension
        ) ||
        Boolean(imageMsg?.viewOnce || videoMsg?.viewOnce || audioMsg?.viewOnce) ||
        Boolean(quoted.msg?.viewOnce);

    if (!isViewOnce || (!imageMsg && !videoMsg && !audioMsg)) {
        return m.reply('❌ The quoted message is not a view-once media.');
    }

    try {
        if (imageMsg) {
            const media = { ...imageMsg, viewOnce: false };
            const stream = await downloadContentFromMessage(media, 'image');
            const buffer = await streamToBuffer(stream);
            const caption = imageMsg.caption || '';

            await conn.sendMessage(m.chat, { image: buffer, caption }, { quoted: m });
        } else if (videoMsg) {
            const media = { ...videoMsg, viewOnce: false };
            const stream = await downloadContentFromMessage(media, 'video');
            const buffer = await streamToBuffer(stream);
            const caption = videoMsg.caption || '';

            await conn.sendMessage(m.chat, { video: buffer, caption }, { quoted: m });
        } else if (audioMsg) {
            const media = { ...audioMsg, viewOnce: false };
            const stream = await downloadContentFromMessage(media, 'audio');
            const buffer = await streamToBuffer(stream);
            const isPtt = Boolean(audioMsg.ptt);

            await conn.sendMessage(
                m.chat,
                {
                    audio: buffer,
                    ptt: isPtt,
                    mimetype: audioMsg.mimetype || 'audio/mp4',
                },
                { quoted: m }
            );
        }
    } catch (err) {
        console.error('Reveal command error:', err);
        await m.reply('❌ Failed to reveal the view-once message.');
    }
};

async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

handler.help = ['reveal'];
handler.tags = ['tools'];
handler.command = /^(reveal)$/i;

export default handler;
