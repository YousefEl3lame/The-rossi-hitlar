module.exports = {
  botName: "بوت التنصيب",
  prefix: ".",
  owners: [
    "201140554100@s.whatsapp.net",
    "201123785198@s.whatsapp.net",
  ],
  channel: {
    inviteCode: "0029Vb9gBRl3WHTTN2NMD336",
    url: "https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336",
    // يُحدّث تلقائيًا إن نجح جلب metadata، وإلا يُستخدم كقيمة مبدئية
    fallbackJid: "0029Vb9gBRl3WHTTN2NMD336@newsletter",
    name: "قناتي على واتساب",
    defaultServerMessageId: 1,
    enableForwardContext: true,
    fallbackToLinkOnError: true,
  },
  auth: {
    baileysDir: "./auth_baileys",
    wwebClientId: "installer-bot-session",
  },
  rateLimit: {
    cooldownMs: 1200,
  },
};
