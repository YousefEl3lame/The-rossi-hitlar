import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

function normalizePhoneStatic(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('01') && digits.length === 11) return `20${digits.slice(1)}`;
  if (digits.startsWith('00')) return digits.slice(2);
  return digits;
}

function parsePhoneList(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[\s,;|]+/)) {
    const norm = normalizePhoneStatic(part.trim());
    if (norm.length >= 10 && !out.includes(norm)) out.push(norm);
  }
  return out;
}

function parseTelegramIdList(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[\s,;|]+/)) {
    const clean = part.trim();
    if (/^\d{4,20}$/.test(clean) && !out.includes(clean)) out.push(clean);
  }
  return out;
}

let cachedRuntimeSecret: string | null = null;

function getOrCreatePersistentRuntimeSecret(dataDir: string): string {
  if (cachedRuntimeSecret) return cachedRuntimeSecret;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const secretFile = path.resolve(dataDir, '.runtime_secret');
    if (fs.existsSync(secretFile)) {
      const val = fs.readFileSync(secretFile, 'utf8').trim();
      if (val.length >= 32) {
        cachedRuntimeSecret = val;
        return val;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    cachedRuntimeSecret = generated;
    return generated;
  } catch {
    cachedRuntimeSecret = crypto.randomBytes(32).toString('hex');
    return cachedRuntimeSecret;
  }
}

export function getEnvConfig() {
  const rawDbUrl = (process.env.DATABASE_URL || './data/rossi_hitlar.db').trim();
  const dbPath = rawDbUrl.startsWith('file:') ? rawDbUrl.slice(5) : rawDbUrl;

  const dataDir = path.resolve(process.cwd(), 'data');
  const resolvedDbPath = path.resolve(process.cwd(), dbPath);
  const uploadsDir = path.resolve(dataDir, 'uploads');
  const waSessionsDir = path.resolve(dataDir, 'wa_sessions');

  const envSecret = (process.env.SESSION_SECRET || '').trim();
  const sessionSecret = envSecret || getOrCreatePersistentRuntimeSecret(dataDir);
  const vipPrice = parsePositiveInt(process.env.VIP_PRICE_EGP || process.env.PAYMENT_PRICE_EGP, 50);

  return {
    port: parsePositiveInt(process.env.PORT, 3000),
    isProduction: process.env.NODE_ENV === 'production',
    appUrl: (process.env.APP_URL || '').trim().replace(/\/+$/, ''),
    dataDir,
    dbPath: resolvedDbPath,
    uploadsDir,
    waSessionsDir,
    sessionSecret,
    hasConfiguredSessionSecret: Boolean((process.env.SESSION_SECRET || '').trim()),
    dashboardPassword: (process.env.DASHBOARD_PASSWORD || '').trim(),
    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || '').trim(),
    telegramInstallerSecret: (process.env.TELEGRAM_INSTALLER_SECRET || '').trim(),
    telegramBotUsername: (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, ''),
    telegramOwnerId: (process.env.TELEGRAM_OWNER_ID || '').trim(),
    telegramOwnerIds: parseTelegramIdList(process.env.TELEGRAM_OWNER_IDS || '8966037990,8612248611'),
    telegramUseWebhook: parseBool(process.env.TELEGRAM_USE_WEBHOOK, false),
    geminiApiKey: (() => {
      const k = (process.env.GEMINI_API_KEY || '').trim();
      if (!k || k === 'MY_GEMINI_API_KEY') return '';
      return k;
    })(),
    ownerContactPhone: (process.env.OWNER_CONTACT_PHONE || '01019379024').trim(),
    vodafoneCashNumber: (process.env.VODAFONE_CASH_NUMBER || '01019379024').trim(),
    telegramOwnerPhones: parsePhoneList(process.env.TELEGRAM_OWNER_PHONES || '01019379024,01093685358'),
    whatsappOwnerPhones: parsePhoneList(process.env.WHATSAPP_OWNER_PHONES || '01140554100,01123785198'),
    defaults: {
      vipPriceEgp: vipPrice,
      vipDurationDays: parsePositiveInt(process.env.VIP_DURATION_DAYS, 30),
      vipCommandLimit: 'UNLIMITED' as const,
      vipMaxWhatsappSessions: parsePositiveInt(process.env.VIP_MAX_WHATSAPP_SESSIONS, 3),
      vipSupportPriority: parseBool(process.env.VIP_SUPPORT_PRIORITY, true),
      vipAntiAbuseProtection: parseBool(process.env.VIP_ANTI_ABUSE_PROTECTION, true),
      vipAutoRenew: parseBool(process.env.VIP_AUTO_RENEW, false),
      vipRateLimitPerMin: 30,
      vipImagePerHourGuard: 15,
      vipVideoPerHourGuard: 8,
      freeDailyCommandLimit: parsePositiveInt(process.env.FREE_DAILY_COMMAND_LIMIT, 80),
      freeDailyImageLimit: parsePositiveInt(process.env.FREE_DAILY_IMAGE_LIMIT, 2),
      freeDailyVideoLimit: parsePositiveInt(process.env.FREE_DAILY_VIDEO_LIMIT, 2),
      freeMaxWhatsappSessions: parsePositiveInt(process.env.FREE_MAX_WHATSAPP_SESSIONS, 1),
    },
  };
}

export const BRAND_NAME = '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹';
export const BRAND_PLAIN = 'ROSSI & HITLAR';
export const DEVELOPERS_AR = ['يوسف بيه', 'معتز بيه'] as const;
