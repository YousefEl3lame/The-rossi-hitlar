
import { downloadMediaMessage } from "@whiskeysockets/baileys";

function unwrapMessage(message) {
  let msg = message;

  while (msg) {
    const next =
      msg.ephemeralMessage?.message ||
      msg.viewOnceMessage?.message ||
      msg.viewOnceMessageV2?.message ||
      msg.viewOnceMessageV2Extension?.message;

    if (!next) break;
    msg = next;
  }

  return msg || {};
}

function extractQuotedStatus(rawMsg) {
  const message = unwrapMessage(rawMsg?.message);

  const ctxInfo =
    message.extendedTextMessage?.contextInfo ||
    message.imageMessage?.contextInfo ||
    message.videoMessage?.contextInfo ||
    message.audioMessage?.contextInfo ||
    {};

  const quotedMessage = ctxInfo.quotedMessage;
  if (!quotedMessage || !ctxInfo.stanzaId) return null;

  const remoteJid = ctxInfo.remoteJid || "status@broadcast";
  const participant = ctxInfo.participant;

  return {
    quotedMessage: unwrapMessage(quotedMessage),
    key: {
      remoteJid,
      fromMe: false,
      id: ctxInfo.stanzaId,
      ...(participant ? { participant } : {})
    }
  };
}

export default {
  id: "steal_story",
  category: "tools",

  description: {
    ar: "سحب وإعادة إرسال حالة واتساب بالرد عليها",
    en: "Download and forward WhatsApp statuses"
  },

  triggers: {
    ar: ["اسرق", "سرقة", "هات", "خطف"],
    en: ["steal", "grab", "save"]
  },

  messages: {
    ar: {
      needReply: "❌ رد على رسالة الحالة الأول واكتب .اسرق",
      unsupported: "❌ نوع الحالة ده غير مدعوم.",
      fail: "❌ فشل سحب الحالة: {err}",
      captionPrefix: "📥 *حالة محفوظة*\n"
    },
    en: {
      needReply: "❌ Reply to a status first, then use .steal",
      unsupported: "❌ Unsupported status type.",
      fail: "❌ Failed: {err}",
      captionPrefix: "📥 *Saved Status*\n"
    }
  },

  access: {
    scope: "all",
    role: "user",
    cooldown: 3
  },

  async execute(ctx) {
    const sock = ctx.sock || ctx.conn;
    const rawMsg = ctx.raw || ctx.msg;

    if (!sock || !rawMsg) {
      return ctx.reply("❌ تعذر الوصول لاتصال واتساب.");
    }

    const extracted = extractQuotedStatus(rawMsg);

    if (!extracted) {
      return ctx.reply(
        ctx.t("needReply", { prefix: ctx.prefix })
      );
    }

    const { quotedMessage, key } = extracted;
    const targetChat = ctx.chat;

    try {
      const textContent =
        quotedMessage.conversation ||
        quotedMessage.extendedTextMessage?.text ||
        quotedMessage.imageMessage?.caption ||
        quotedMessage.videoMessage?.caption ||
        "";

      const caption = textContent
        ? `${ctx.t("captionPrefix")}${textContent}`
        : ctx.t("captionPrefix").trim();

      const download = async (type) => {
        return await downloadMediaMessage(
          {
            key,
            message: quotedMessage
          },
          "buffer",
          {},
          {
            reuploadRequest: sock.updateMediaMessage
          }
        );
      };

      if (quotedMessage.imageMessage) {
        const buffer = await download("image");

        await sock.sendMessage(
          targetChat,
          { image: buffer, caption },
          { quoted: rawMsg }
        );

        return;
      }

      if (quotedMessage.videoMessage) {
        const buffer = await download("video");

        await sock.sendMessage(
          targetChat,
          { video: buffer, caption },
          { quoted: rawMsg }
        );

        return;
      }

      if (quotedMessage.audioMessage) {
        const buffer = await download("audio");

        await sock.sendMessage(
          targetChat,
          {
            audio: buffer,
            mimetype:
              quotedMessage.audioMessage.mimetype ||
              "audio/ogg; codecs=opus",
            ptt: Boolean(quotedMessage.audioMessage.ptt)
          },
          { quoted: rawMsg }
        );

        return;
      }

      if (textContent) {
        await ctx.reply(caption);
        return;
      }

      return ctx.reply(ctx.t("unsupported"));

    } catch (err) {
      console.error("[ROSSI STEAL STORY]", err);

      return ctx.reply(
        ctx.t("fail", {
          err: err?.message || String(err)
        })
      );
    }
  }
};
