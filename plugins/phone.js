function unwrapMessage(message) {
  let msg = message;
  while (msg) {
    if (msg.ephemeralMessage?.message) {
      msg = msg.ephemeralMessage.message;
    } else if (msg.viewOnceMessage?.message) {
      msg = msg.viewOnceMessage.message;
    } else if (msg.viewOnceMessageV2?.message) {
      msg = msg.viewOnceMessageV2.message;
    } else if (msg.viewOnceMessageV2Extension?.message) {
      msg = msg.viewOnceMessageV2Extension.message;
    } else if (msg.documentWithCaptionMessage?.message) {
      msg = msg.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }
  return msg || {};
}

function extractTextFromMessage(message) {
  const m = unwrapMessage(message);
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ""
  );
}

function normalizePhone(value) {
  if (!value) return null;
  const digits = String(value).split("@")[0].split(":")[0].replace(/\D/g, "");
  return digits || null;
}

async function extractPhoneFromJid(jid, sock, remoteJid) {
  if (!jid) return null;

  if (jid.endsWith("@s.whatsapp.net")) {
    return normalizePhone(jid);
  }

  if (jid.endsWith("@lid")) {
    // 1) محاولة جلب الرقم من LID Mapping في Baileys (يدعم sync و async)
    try {
      const lidMapping = sock?.signalRepository?.lidMapping;
      if (typeof lidMapping?.getPNForLID === "function") {
        const mapped = await lidMapping.getPNForLID(jid);
        const phone = normalizePhone(mapped);
        if (phone) return phone;
      }
    } catch (error) {
      console.error("LID Mapping Error:", error);
    }

    // 2) احتياطي: البحث في بيانات المشاركين داخل الجروب إن وُجد رقم ظاهر
    if (remoteJid?.endsWith("@g.us") && typeof sock?.groupMetadata === "function") {
      try {
        const meta = await sock.groupMetadata(remoteJid);
        const participant = meta?.participants?.find(
          (p) => p.id === jid || p.lid === jid
        );
        const phone =
          normalizePhone(participant?.phoneNumber) ||
          (participant?.id?.endsWith("@s.whatsapp.net")
            ? normalizePhone(participant.id)
            : null);
        if (phone) return phone;
      } catch (error) {
        console.error("Group Metadata Error:", error);
      }
    }
  }

  return null;
}

async function handlePhoneCommand(sock, msg, explicitText) {
  const text = explicitText ?? extractTextFromMessage(msg?.message);
  const cleanText = String(text || "").trim();

  if (!/^\.?رقمه(?:\s|$)/i.test(cleanText)) {
    return false;
  }

  const remoteJid = msg?.key?.remoteJid;
  if (!remoteJid) return false;

  const unwrapped = unwrapMessage(msg?.message);
  const contextInfo =
    unwrapped.extendedTextMessage?.contextInfo ||
    unwrapped.imageMessage?.contextInfo ||
    unwrapped.videoMessage?.contextInfo ||
    unwrapped.documentMessage?.contextInfo ||
    {};

  const username = cleanText
    .replace(/^\.?رقمه\s*/i, "")
    .trim()
    .replace(/^@/, "")
    .split(/\s+/)[0];

  // الأولوية: منشن ثم الرد ثم بحث محدود في الـ store (إن كان مربوطًا)
  let targetJid = contextInfo.mentionedJid?.[0] || contextInfo.participant || null;

  if (!targetJid && username) {
    const contactsObj = sock?.store?.contacts || {};
    const contact = Object.values(contactsObj).find((c) => {
      const u = (c?.username || c?.notify || c?.verifiedName || "").toLowerCase();
      return u && u === username.toLowerCase();
    });
    targetJid = contact?.id || contact?.jid || null;
  }

  if (!targetJid) {
    await sock.sendMessage(
      remoteJid,
      { text: "❌ اعمل منشن للشخص أو رد على رسالته واكتب: رقمه" },
      { quoted: msg }
    );
    return true;
  }

  const phone = await extractPhoneFromJid(targetJid, sock, remoteJid);

  if (!phone) {
    await sock.sendMessage(
      remoteJid,
      { text: "❌ المستخدم موجود لكن رقم الهاتف غير متاح من بيانات واتساب." },
      { quoted: msg }
    );
    return true;
  }

  await sock.sendMessage(
    remoteJid,
    {
      text:
        `╭━━〔 ROSSI & HITLAR 〕━━╮\n` +
        `┃ 👤 المستخدم: ${username ? "@" + username : "المستخدم المحدد"}\n` +
        `┃ 📱 الرقم: +${phone}\n` +
        `┃ 🔗 wa.me/${phone}\n` +
        `╰━━━━━━━━━━━━━━━━━━╯`,
      mentions: [targetJid],
    },
    { quoted: msg }
  );

  return true;
}

module.exports = {
  handlePhoneCommand,
  extractPhoneFromJid,
  extractTextFromMessage,
};
