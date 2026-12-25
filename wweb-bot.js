const { Client, LocalAuth } = require("whatsapp-web.js");
const qrcode = require("qrcode-terminal");
const config = require("./config");
const logger = require("./logger");

const client = new Client({
  authStrategy: new LocalAuth({ clientId: config.auth.wwebClientId }),
  puppeteer: {
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  },
});

/**
 * دالة إرسال موحدة لـ WhatsApp Web.js
 * ملاحظة: المكتبة لا توفر دعمًا رسميًا مباشرًا لـ forwardedNewsletterMessageInfo
 */
async function sendWWebMessage(chatId, text, options = {}) {
  const { quotedMessageId = null } = options;

  try {
    return await client.sendMessage(chatId, text, {
      linkPreview: true,
      ...(quotedMessageId ? { quotedMessageId } : {}),
    });
  } catch (err) {
    logger.warn({ err: err.message, chatId }, "فشل الإرسال المباشر، استخدام Fallback");
    return await client.sendMessage(
      chatId,
      `${text}\n\nالقناة: ${config.channel.url}`
    );
  }
}

client.on("qr", (qr) => {
  logger.info("امسح رمز QR لـ WhatsApp Web.js:");
  qrcode.generate(qr, { small: true });
});

client.on("ready", () => {
  logger.info("البوت جاهز (WhatsApp Web.js)");
});

client.on("message", async (msg) => {
  if (msg.fromMe) return;

  const body = (msg.body || "").trim();
  if (!body.startsWith(config.prefix)) return;

  const [cmdRaw, ...args] = body.slice(config.prefix.length).trim().split(/\s+/);
  const cmd = (cmdRaw || "").toLowerCase();

  if (cmd === "ping") {
    await sendWWebMessage(msg.from, "⚡ شغال (WhatsApp Web.js)", { quotedMessageId: msg.id._serialized });
  } else if (cmd === "channel") {
    await sendWWebMessage(msg.from, `📢 تابع القناة:\n${config.channel.url}`);
  } else if (cmd === "say") {
    const text = args.join(" ").trim();
    if (!text) return sendWWebMessage(msg.from, `مثال: ${config.prefix}say أهلاً`);
    await sendWWebMessage(msg.from, `${text}\n\n— ${config.channel.name}`);
  }
});

client.initialize();
