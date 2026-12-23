import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ====== إعدادات البوت ======
const OWNER_NUMBERS = ['201140554100', '201123785198'];
const OWNER_IDS = OWNER_NUMBERS.map((num) => `${num}@c.us`);
const DAILY_LIMIT_USER = 1;
const DAILY_LIMIT_OWNER = 500;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..');
const USAGE_FILE = path.join(DATA_DIR, 'usage.json');
const AUTH_DIR = path.join(DATA_DIR, '.wwebjs_auth');
const MAX_ADD_COUNT = 100;

// ====== إدارة العداد اليومي ======
function getTodayKey() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function loadUsage() {
  const today = getTodayKey();
  if (!fs.existsSync(USAGE_FILE)) {
    return { date: today, users: {} };
  }
  try {
    const data = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    if (data.date !== today) {
      return { date: today, users: {} }; // تجديد تلقائي كل يوم
    }
    return data;
  } catch {
    return { date: today, users: {} };
  }
}

function saveUsage(data) {
  fs.mkdirSync(path.dirname(USAGE_FILE), { recursive: true });
  fs.writeFileSync(USAGE_FILE, JSON.stringify(data, null, 2));
}

function normalizeUserKey(senderId) {
  return String(senderId || '').split('@')[0];
}

function isOwnerSender(senderId) {
  const raw = String(senderId || '');
  const numberPart = normalizeUserKey(raw);
  return OWNER_IDS.includes(raw) || OWNER_NUMBERS.includes(numberPart);
}

function checkAndConsumeQuota(senderId) {
  const usage = loadUsage();
  const key = normalizeUserKey(senderId) || senderId;
  const isOwner = isOwnerSender(senderId);
  const limit = isOwner ? DAILY_LIMIT_OWNER : DAILY_LIMIT_USER;
  const current = usage.users[key] || 0;

  if (current >= limit) {
    return { allowed: false, limit, current, isOwner };
  }

  usage.users[key] = current + 1;
  saveUsage(usage);
  return { allowed: true, limit, current: current + 1, isOwner };
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function extractInviteCode(input) {
  const match = input.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/);
  return match ? match[1] : null;
}

// ====== تهيئة عميل واتساب ======
const puppeteerConfig = {
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--no-zygote',
    '--single-process'
  ]
};

if (process.env.PUPPETEER_EXECUTABLE_PATH) {
  puppeteerConfig.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
}

const client = new Client({
  authStrategy: new LocalAuth({
    clientId: 'rossi_hitlar_session',
    dataPath: AUTH_DIR
  }),
  puppeteer: puppeteerConfig
});

client.on('qr', (qr) => {
  qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
  console.log('WhatsApp bot is ready.');
});

client.on('message', async (msg) => {
  const text = (msg.body || '').trim();
  const prefix = '.تطير-جروبات ';
  if (!text.startsWith(prefix)) return;

  const senderId = msg.author || msg.from;
  const quota = checkAndConsumeQuota(senderId);

  if (!quota.allowed) {
    await msg.reply(
      `تم استنفاد الحد اليومي (${quota.current}/${quota.limit}). سيتم التجديد غداً تلقائياً.`
    );
    return;
  }

  const groupInput = text.slice(prefix.length).trim();
  const inviteCode = extractInviteCode(groupInput);

  if (!inviteCode) {
    await msg.reply('صيغة الرابط غير صحيحة. أرسل رابط دعوة واتساب صالح.');
    return;
  }

  try {
    const groupId = await client.acceptInvite(inviteCode);
    const chat = await client.getChatById(groupId);

    if (!chat.isGroup) {
      await msg.reply('الرابط لا يشير إلى مجموعة.');
      return;
    }

    const contacts = await client.getContacts();
    const eligibleContacts = contacts.filter(
      (c) => c.id && c.id.server === 'c.us' && !c.isMe && !c.isBlocked
    );

    const existingIds = new Set(
      (chat.participants || []).map((p) => p.id && p.id._serialized)
    );

    const candidates = shuffleArray(
      eligibleContacts.filter((c) => !existingIds.has(c.id._serialized))
    ).slice(0, MAX_ADD_COUNT);

    let addedCount = 0;
    for (const contact of candidates) {
      try {
        await chat.addParticipants([contact.id._serialized]);
        addedCount += 1;
      } catch {
        continue;
      }
    }

    await msg.reply(
      `تمت محاولة إضافة ${addedCount} شخص عشوائي إلى المجموعة. (استخدامك اليوم: ${quota.current}/${quota.limit})`
    );
  } catch (err) {
    await msg.reply(`خطأ في التنفيذ: ${err.message || err}`);
  }
});

client.initialize();
