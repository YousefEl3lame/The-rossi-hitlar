const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

function resolvePath(value, fallback) {
  const selected = value || fallback;
  return path.isAbsolute(selected) ? selected : path.resolve(__dirname, '..', selected);
}

module.exports = {
  brandName: '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹',
  botToken: process.env.BOT_TOKEN,
  backendUrl: (process.env.ROSSI_BACKEND_URL || '').trim().replace(/\/+$/, ''),
  installerSecret: (process.env.TELEGRAM_INSTALLER_SECRET || '').trim(),
  adminIds: (process.env.ADMIN_IDS || '8966037990').split(',').map((value) => Number(value.trim())).filter((id) => Number.isSafeInteger(id) && id > 0),
  withdrawWallet: process.env.WITHDRAW_WALLET || '01019379024',
  startVideoPath: resolvePath(process.env.START_VIDEO_PATH, './assets/banner.mp4'),
  startVideoUrl: process.env.START_VIDEO_URL || 'https://raw.githubusercontent.com/YousefEl3lame/The-rossi-hitlar/main/assets/banner.mp4',
  startMediaPath: resolvePath(process.env.START_MEDIA_PATH, '../image/banner.png'),
  dataFile: resolvePath(process.env.DATA_FILE, './data/db.json'),
  requiredChannels: [
    {
      title: '📢 القناة الأولى',
      url: 'https://t.me/+-fVu8i887kViMDI0',
      chatId: (process.env.FORCE_SUB_PRIVATE_CHANNEL_ID || '').trim()
    },
    {
      title: '📢 القناة الثانية',
      url: 'https://t.me/the_rossi_hitlar_bot',
      chatId: '@the_rossi_hitlar_bot'
    }
  ],
  privateRequiredChannelId: (process.env.FORCE_SUB_PRIVATE_CHANNEL_ID || '').trim(),
  wallets: ['أورانج كاش', 'فودافون كاش', 'وي باي', 'اتصالات كاش']
};
