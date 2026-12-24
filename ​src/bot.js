const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

// ROSSI & HITLAR WhatsApp client.
const client = new Client({
  authStrategy: new LocalAuth({ clientId: 'rossi_hitlar_session' }),
  puppeteer: { headless: true },
});

client.on('qr', (qr) => {
  qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
  console.log('WhatsApp bot is ready.');
});

// This legacy command is intentionally disabled: automatically adding
// unrelated contacts to a group without their consent can be abusive.
client.on('message', async (msg) => {
  const body = String(msg.body || '').trim();
  if (!body.startsWith('.تطير-جروبات')) return;

  await msg.reply(
    'تم إيقاف أمر إضافة أعضاء عشوائيًا حفاظًا على موافقة الأشخاص وخصوصيتهم.'
  );
});

client.initialize();
