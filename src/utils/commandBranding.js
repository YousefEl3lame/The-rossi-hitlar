
import fs from 'fs';
import path from 'path';

const BOT_IMAGE = path.resolve(
  process.cwd(),
  'assets',
  'rossi-hitlar.png'
);

export async function sendBrandedReply(
  sock,
  jid,
  message,
  quoted = null
) {
  const options = quoted ? { quoted } : {};

  try {
    if (fs.existsSync(BOT_IMAGE)) {
      await sock.sendMessage(
        jid,
        {
          image: fs.readFileSync(BOT_IMAGE),
          caption: String(message),
        },
        options
      );
      return;
    }
  } catch (error) {
    console.error('[ROSSI BRANDING]', error);
  }

  await sock.sendMessage(
    jid,
    { text: String(message) },
    options
  );
}
