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
  adminIds: (process.env.ADMIN_IDS || '').split(',').map((value) => Number(value.trim())).filter((id) => Number.isSafeInteger(id) && id > 0),
  withdrawWallet: process.env.WITHDRAW_WALLET || '01019379024',
  startVideoPath: resolvePath(process.env.START_VIDEO_PATH || process.env.START_MEDIA_PATH, './assets/banner.mp4'),
  startVideoUrl: process.env.START_VIDEO_URL || 'https://raw.githubusercontent.com/YousefEl3lame/The-rossi-hitlar/main/assets/banner.mp4',
  startMediaPath: resolvePath(process.env.START_MEDIA_PATH, '../image/banner.png'),
  dataFile: resolvePath(process.env.DATA_FILE, './data/db.json'),
  plans: {
    free: { id: 'free', label: 'Free (مجاني)', priceEgp: 0, maxNumbers: 3, dailyCommands: 80, durationDays: null },
    pro: { id: 'pro', label: '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 PRO - 50 ج.م', priceEgp: 50, maxNumbers: 10, dailyCommands: Infinity, durationDays: 30 }
  },
  wallets: ['أورانج كاش', 'فودافون كاش', 'وي باي', 'اتصالات كاش']
};
