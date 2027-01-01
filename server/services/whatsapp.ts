import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadContentFromMessage,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  jidNormalizedUser,
  normalizeMessageContent,
  prepareWAMessageMedia,
  proto,
  useMultiFileAuthState,
  type DownloadableMessage,
  type WAMessageKey,
  type WASocket,
} from '@whiskeysockets/baileys';
import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { BRAND_NAME, getEnvConfig } from '../config.ts';
import { encryptText, formatPhoneDisplay, generateId, hashPassword, normalizePhone } from '../crypto.ts';
import {
  askAiChatWithMemory,
  buildAiChatChannelContext,
  buildAiChatErrorMessage,
  buildAiChatSuccessMessage,
} from './aiChat.ts';
import {
  renderCommandReplyCardPng,
  renderProfileCardPng,
  renderRadarPosterPng,
  renderWantedPosterPng,
} from './cardRenderer.ts';
import {
  buildWantedPosterData,
  getGroupRadarReport,
  getMemberProfileData,
  handleMafiaCommand,
  handleScenarioCommand,
  recordGroupMessageActivity,
} from './groupElite.ts';
import {
  createNotification,
  getDb,
  type LinkMethod,
  type WhatsappSessionRow,
  writeAuditLog,
  writeSystemLog,
} from '../db.ts';
import { buildWelcomeSuccessMessage } from '../messages.ts';
import { resolveSectionSelection, sendSectionCommandsCard, sendSectionsMenu } from '../../sectionsMenu.js';

// Keep the runtime JavaScript menu API explicit for TypeScript callers.
type MenuSelection =
  | { type: 'home' }
  | { type: 'category_page'; pageNumber: number }
  | { type: 'section'; sectionNumber: number }
  | { type: 'section_page'; sectionNumber: number; pageNumber: number }
  | { type: 'command'; commandName: string };

const resolveMenuSelectionForRouting = resolveSectionSelection as unknown as (
  msg: unknown,
  body?: string,
) => MenuSelection | null;
const sendSectionsMenuWithPagination = sendSectionsMenu as unknown as (
  sock: WASocket,
  jid: string,
  quoted: unknown,
  userName?: string,
  requestedPage?: number,
) => Promise<void>;
import {
  dispatchUserExternalMessage,
  notifyOwnerAboutPayment,
  registerWhatsappSender,
  sendTelegramDirectText,
} from './messenger.ts';
import { canCarryStickerSound } from '@whiskeysockets/baileys/lib/Utils/sticker-sound.js';
import { consumeSlidingWindow } from './rateLimit.ts';
import {
  AUDIO_STICKER_BRAND,
  AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
  buildPendingAudioStickerKey,
  clearPendingAudioSticker,
  convertMediaToAudioSticker,
  convertMediaToWhatsAppSticker,
  detectAnimatedWebp,
  getPendingAudioSticker,
  isStickerOwner,
  setPendingAudioSticker,
} from './sticker.ts';
import { savePaymentProofBuffer } from './storage.ts';
import {
  buildSpotifyCaption,
  buildSpotifyTextFallback,
  downloadSpotifyTrack,
  fetchSpotifyCoverBuffer,
  fetchSpotifyPreviewBuffer,
  extractSpotifyTrackUrl,
  searchSpotifyApi,
  SPOTIFY_BRAND_NAME,
  stripAudioMetadata,
} from './spotify.ts';
import {
  extractReplyContext,
  getStoredWAMessage,
  getStoredWAMediaBuffer,
  storeWAMediaBuffer,
  storeWAMessage,
  unwrapViewOnce,
} from './viewOnce.ts';
import {
  commitQuotaConsumption,
  createPaymentRequest,
  getEffectiveSettings,
  getMaxSessionsForUser,
  getUserSessionCounts,
  isWhatsappOwnerPhone,
  syncUserExpiry,
} from './subscription.ts';

type CommandExecutor = (ctx: {
  userId: string;
  sessionId: string;
  text: string;
  quotedText?: string;
  senderPhone: string;
  senderJid?: string;
  senderName?: string;
  mentionedJids?: string[];
  groupParticipants?: string[];
  groupAdminJids?: string[];
  groupParticipantCount?: number;
  chatJid: string;
  isGroup: boolean;
  isGroupAdmin: boolean;
  isBotGroupAdmin: boolean;
  isFromMe: boolean;
  hasMedia?: boolean;
  mediaType?: 'image' | 'video' | 'audio' | 'sticker';
  mediaDurationSeconds?: number | null;
  channel: 'whatsapp' | 'telegram' | 'web';
}) => Promise<{ reply: string | null; allowed?: boolean; commandName?: string | null; mentionedJids?: string[]; profilePhotoTargetJid?: string; kickTargetJid?: string; groupAdminAction?: 'promote' | 'demote' | 'demote_all'; whatsappAction?: { type: 'tagall' | 'remove' | 'promote' | 'demote' | 'lock' | 'unlock' | 'subject' | 'description' | 'invite' | 'brand' | 'anti_delete' | 'poll'; targetJids?: string[]; text?: string; description?: string; firstMessage?: string; secondMessage?: string; options?: string[] }; mediaAttachment?: { buffer: Buffer; fileName: string; caption: string }; qrDataUrl?: string | null }>;

const SAFE_SESSION_ID_RE = /^wa_[a-f0-9]{16}$/;
const sockets = new Map<string, WASocket>();
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
const reconnectAttempts = new Map<string, number>();
const manuallyDisconnectedSessions = new Set<string>();
const logger = pino({ level: 'silent' });
let commandExecutor: CommandExecutor | null = null;
const awaitingProofUsers = new Map<string, number>();
// Native-flow selections may be delivered by Baileys more than once (notify/append).
// Process each WhatsApp message ID only once per session to prevent duplicate menu cards.
const handledMenuSelections = new Map<string, number>();
const MENU_SELECTION_DEDUPE_TTL_MS = 2 * 60 * 1000;

function claimMenuSelection(sessionId: string, messageId?: string | null): boolean {
  if (!messageId) return true;
  const now = Date.now();
  for (const [key, timestamp] of handledMenuSelections) {
    if (now - timestamp > MENU_SELECTION_DEDUPE_TTL_MS) handledMenuSelections.delete(key);
  }
  const key = `${sessionId}:${messageId}`;
  if (handledMenuSelections.has(key)) return false;
  handledMenuSelections.set(key, now);
  // Keep the in-memory guard bounded during long-running sessions.
  while (handledMenuSelections.size > 5000) {
    const oldestKey = handledMenuSelections.keys().next().value;
    if (!oldestKey) break;
    handledMenuSelections.delete(oldestKey);
  }
  return true;
}

const INSTALL_GROUP_INVITE_MESSAGE = [
  '👑 أهلاً بيك في ROSSI & HITLAR',
  '',
  '🔥 ده جروب البوت الرسمي!',
  '',
  'انضم لينا علشان:',
  '',
  '- ⚡ تعرف جميع مميزات البوت وأوامره.',
  '- 💡 تطلب إضافة أو تطوير أمر جديد.',
  '- 👨‍💻 تتواصل مع المطور مباشرة.',
  '- 📢 تتابع التحديثات والإضافات الجديدة.',
  '',
  '🔗 رابط الجروب:',
  'https://chat.whatsapp.com/EFU5uyabzXqLsQWJ5tMIJl?s=cl&p=a&iam=2',
  '',
  '❤️ مستنيينك معانا!',
].join('\n');

function getOrCreateWhatsappInstallUser(phone: string): { userId: string; created: boolean } {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE phone = ? LIMIT 1').get(phone) as
    | { id: string }
    | undefined;
  if (existing) return { userId: existing.id, created: false };

  const now = Date.now();
  const suffix = generateId('wa').slice(-6);
  const id = generateId('usr');
  const username = `wa_${phone}_${suffix}`;
  const email = `wa_${phone}_${suffix}@web.local`;
  const displayName = `مستخدم واتساب ${formatPhoneDisplay(phone)}`;
  db.prepare(
    `INSERT INTO users (id, username, email, display_name, password_hash, role, phone, plan, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'client', ?, 'free', ?, ?)`,
  ).run(id, username, email, displayName, hashPassword(generateId('pw')), phone, now, now);

  createNotification(
    id,
    'مرحباً بك في ROSSI & HITLAR',
    'تم إنشاء حساب تلقائي لربط رقم واتساب الخاص بك. يمكنك استخدام أمر التنصيب لإكمال الربط.',
    'success',
    now,
  );
  writeAuditLog({
    actorId: id,
    actorLabel: displayName,
    channel: 'whatsapp',
    action: 'whatsapp.install_account_created',
    targetType: 'user',
    targetId: id,
    details: { phone },
    nowMs: now,
  });
  return { userId: id, created: true };
}

async function sendInstallInviteFromOwner(targetPhone: string): Promise<boolean> {
  const db = getDb();
  const ownerSessions = db.prepare(
    `SELECT id, connected_phone FROM whatsapp_sessions
     WHERE status = 'connected' AND connected_phone IS NOT NULL
     ORDER BY connected_at DESC`,
  ).all() as Array<{ id: string; connected_phone: string }>;

  for (const ownerSession of ownerSessions) {
    if (!isWhatsappOwnerPhone(ownerSession.connected_phone)) continue;
    const ownerSocket = sockets.get(ownerSession.id);
    if (!ownerSocket) continue;
    try {
      await ownerSocket.sendMessage(`${targetPhone}@s.whatsapp.net`, {
        text: INSTALL_GROUP_INVITE_MESSAGE,
      });
      writeSystemLog('info', 'whatsapp-install', 'Official group invitation sent from an owner WhatsApp session.', {
        ownerSessionId: ownerSession.id,
        targetPhone,
      });
      return true;
    } catch (err) {
      writeSystemLog('warn', 'whatsapp-install', 'Owner session could not send the official group invitation.', {
        ownerSessionId: ownerSession.id,
        targetPhone,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  writeSystemLog('warn', 'whatsapp-install', 'Install completed but no connected owner WhatsApp session could send the group invitation.', {
    targetPhone,
  });
  return false;
}


async function notifyOwnersAboutNewWhatsappConnection(params: { phone: string; sessionId: string }): Promise<void> {
  const db = getDb();
  const user = db.prepare(
    `SELECT u.display_name, u.username, w.label
     FROM whatsapp_sessions w JOIN users u ON u.id = w.user_id
     WHERE w.id = ? LIMIT 1`,
  ).get(params.sessionId) as { display_name: string; username: string; label: string } | undefined;
  const owners = db.prepare(
    `SELECT id, connected_phone FROM whatsapp_sessions
     WHERE status = 'connected' AND connected_phone IS NOT NULL
     ORDER BY connected_at DESC`,
  ).all() as Array<{ id: string; connected_phone: string }>;
  const sentTo = new Set<string>();
  for (const owner of owners) {
    if (!isWhatsappOwnerPhone(owner.connected_phone) || sentTo.has(owner.connected_phone)) continue;
    const ownerSocket = sockets.get(owner.id);
    if (!ownerSocket) continue;
    try {
      await ownerSocket.sendMessage(`${owner.connected_phone}@s.whatsapp.net`, {
        text: [
          '🔔 *تنبيه ربط واتساب جديد — ROSSI & HITLAR*',
          '',
          'تم ربط رقم واتساب جديد بنجاح.',
          `📱 الرقم: ${formatPhoneDisplay(params.phone)}`,
          `👤 صاحب الحساب: ${user?.display_name || user?.username || 'غير معروف'}`,
          `🧩 الجلسة: ${user?.label || params.sessionId}`,
          `🆔 Session: ${params.sessionId}`,
          `🕒 الوقت: ${new Date().toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' })}`,
        ].join('\\n'),
      });
      sentTo.add(owner.connected_phone);
    } catch (err) {
      writeSystemLog('warn', 'whatsapp-install', 'Could not notify owner about a newly connected WhatsApp number.', {
        ownerSessionId: owner.id,
        connectedSessionId: params.sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (sentTo.size === 0) {
    writeSystemLog('warn', 'whatsapp-install', 'New WhatsApp number connected, but no active owner WhatsApp session was available for notification.', {
      connectedSessionId: params.sessionId,
      phone: params.phone,
    });
  }
}

export function classifyWhatsappDisconnectReason(statusCode: number | undefined): {
  action: 'reconnect' | 'logout' | 'replaced' | 'pause';
  delayBaseMs: number;
  message: string;
} {
  if (statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.forbidden) {
    return {
      action: 'logout',
      delayBaseMs: 0,
      message: 'تم تسجيل الخروج من واتساب. يرجى إعادة الربط بالكود أو QR جديد.',
    };
  }
  if (statusCode === DisconnectReason.multideviceMismatch) {
    return {
      action: 'logout',
      delayBaseMs: 0,
      message: 'حدث تعارض في ربط الأجهزة المتعددة. يرجى إعادة الربط من جديد.',
    };
  }
  if (statusCode === DisconnectReason.connectionReplaced) {
    return {
      action: 'replaced',
      delayBaseMs: 0,
      message: 'تم استبدال الاتصال بجلسة أخرى تستخدم نفس الرقم.',
    };
  }
  if (statusCode === DisconnectReason.restartRequired) {
    return {
      action: 'reconnect',
      delayBaseMs: 1000,
      message: 'جارٍ إعادة تشغيل اتصال واتساب تلقائياً...',
    };
  }
  return {
    action: 'reconnect',
    delayBaseMs: 3000,
    message: 'انقطع الاتصال مؤقتاً بخادم واتساب — جارٍ إعادة الاتصال تلقائياً...',
  };
}

async function downloadThemeImageBuffer(imageMessage: any): Promise<Buffer> {
  const stream = await downloadContentFromMessage(imageMessage, 'image');
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > 20 * 1024 * 1024) {
      throw new Error('حجم الصورة أكبر من الحد المسموح (20 ميجابايت).');
    }
    chunks.push(buffer);
  }
  if (!totalBytes) throw new Error('الصورة فارغة أو تعذر تحميلها.');
  return Buffer.concat(chunks, totalBytes);
}

function unwrapThemeMessageContent(raw: any): Record<string, any> | null {
  if (!raw) return null;
  let content = (normalizeMessageContent(raw as proto.IMessage) || raw) as Record<string, any>;
  for (let depth = 0; depth < 6; depth += 1) {
    const nested =
      content.ephemeralMessage?.message ||
      content.viewOnceMessage?.message ||
      content.viewOnceMessageV2?.message ||
      content.viewOnceMessageV2Extension?.message ||
      content.documentWithCaptionMessage?.message;
    if (!nested) break;
    content = (normalizeMessageContent(nested as proto.IMessage) || nested) as Record<string, any>;
  }
  return content;
}

function clearReconnectTimer(sessionId: string): void {
  const existing = reconnectTimers.get(sessionId);
  if (existing) {
    clearTimeout(existing);
    reconnectTimers.delete(sessionId);
  }
}

function scheduleWhatsappReconnect(sessionId: string, baseDelayMs: number): void {
  if (manuallyDisconnectedSessions.has(sessionId)) return;
  if (reconnectTimers.has(sessionId)) return;
  const attempts = (reconnectAttempts.get(sessionId) ?? 0) + 1;
  reconnectAttempts.set(sessionId, attempts);
  // Exponential backoff capped at 30s so transient drops recover quickly without flooding
  const delayMs = Math.min(30_000, baseDelayMs * Math.pow(1.5, Math.min(attempts - 1, 6)));
  const timer = setTimeout(() => {
    reconnectTimers.delete(sessionId);
    if (manuallyDisconnectedSessions.has(sessionId)) return;
    void startWhatsappSocket(sessionId).catch(() => {
      // Retry again on next watchdog tick
    });
  }, delayMs);
  timer.unref();
  reconnectTimers.set(sessionId, timer);
}

function hasRegisteredCredsOnDisk(sessionId: string): boolean {
  try {
    const authDir = getSessionAuthDir(sessionId);
    const credsPath = path.join(authDir, 'creds.json');
    if (!fs.existsSync(credsPath)) return false;
    const raw = fs.readFileSync(credsPath, 'utf8');
    const parsed = JSON.parse(raw) as { registered?: boolean; me?: { id?: string } };
    return Boolean(parsed.registered || parsed.me?.id);
  } catch {
    return false;
  }
}

export function resolveCommandReactionEmoji(result: {
  allowed?: boolean;
  reply?: string | null;
}): '✅' | '❌' {
  if (result.allowed === false) return '❌';
  const trimmed = (result.reply || '').trim();
  if (/^(❌|⛔|❓|⚠️|⏸️)/.test(trimmed)) return '❌';
  return '✅';
}

async function reactToMessage(
  sock: WASocket,
  remoteJid: string,
  key: WAMessageKey,
  emoji: '⏳' | '✅' | '❌',
): Promise<void> {
  try {
    await sock.sendMessage(remoteJid, {
      react: {
        text: emoji,
        key,
      },
    });
  } catch {
    // ignore transient reaction failure
  }
}

export function registerCommandExecutor(fn: CommandExecutor): void {
  commandExecutor = fn;
}

export function markUserAwaitingWhatsappProof(userId: string): void {
  awaitingProofUsers.set(userId, Date.now() + 15 * 60_000);
}

function getSessionAuthDir(sessionId: string): string {
  if (!SAFE_SESSION_ID_RE.test(sessionId)) {
    throw new Error('معرف الجلسة غير صالح.');
  }
  const { waSessionsDir } = getEnvConfig();
  fs.mkdirSync(waSessionsDir, { recursive: true });
  const resolved = path.resolve(waSessionsDir, sessionId);
  if (!resolved.startsWith(waSessionsDir + path.sep)) {
    throw new Error('مسار الجلسة غير صالح.');
  }
  return resolved;
}

export function extractPhoneFromBaileysJid(jid: string | undefined | null): string {
  if (!jid) return '';
  const beforeAt = jid.split('@')[0] || '';
  const beforeColon = beforeAt.split(':')[0] || '';
  return normalizePhone(beforeColon);
}

export function formatPairingCode(raw: string): string {
  const clean = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

export async function joinWhatsappGroupByInvite(sessionId: string, inviteUrl: string): Promise<{ ok: boolean; groupJid?: string; error?: string }> {
  const sock = sockets.get(sessionId);
  if (!sock?.user?.id) return { ok: false, error: 'جلسة واتساب الحالية غير متصلة.' };
  const match = String(inviteUrl || '').match(/(?:chat\.whatsapp\.com\/)([A-Za-z0-9_-]{10,})/);
  if (!match) return { ok: false, error: 'رابط دعوة واتساب غير صالح.' };
  try {
    const groupJid = await sock.groupAcceptInvite(match[1]);
    return { ok: true, groupJid: groupJid || undefined };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 180) : 'تعذر الانضمام للمجموعة.' };
  }
}

export async function broadcastTextToConnectedGroups(text: string): Promise<{ groups: number; sent: number; failed: number }> {
  const body = String(text || '').trim().slice(0, 4000);
  if (!body) return { groups: 0, sent: 0, failed: 0 };
  let groups = 0;
  let sent = 0;
  let failed = 0;
  for (const sock of sockets.values()) {
    if (!sock.user?.id) continue;
    let participating: Record<string, unknown> = {};
    try {
      participating = await sock.groupFetchAllParticipating() as Record<string, unknown>;
    } catch {
      continue;
    }
    const groupIds = Object.keys(participating).filter((jid) => jid.endsWith('@g.us'));
    groups += groupIds.length;
    for (const jid of groupIds) {
      try {
        await sock.sendMessage(jid, { text: body });
        sent += 1;
      } catch {
        failed += 1;
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  return { groups, sent, failed };
}

export function getWhatsappSocket(): WASocket | null {
  return sockets.values().next().value ?? null;
}

export function getActiveSocketsCount(): number {
  return sockets.size;
}

export function isSocketLive(sessionId: string): boolean {
  return sockets.has(sessionId);
}

export async function generateQrDataUrl(qrString: string): Promise<string> {
  return QRCode.toDataURL(qrString, {
    width: 320,
    margin: 2,
    color: { dark: '#0B0B0E', light: '#FFFFFF' },
  });
}

export async function generateQrPngBuffer(qrString: string): Promise<Buffer> {
  return QRCode.toBuffer(qrString, {
    width: 360,
    margin: 2,
    type: 'png',
  });
}

export function createWhatsappSessionRecord(params: {
  userId: string;
  label?: string;
  linkMethod?: LinkMethod;
  pairingPhone?: string | null;
  channel?: 'web' | 'telegram';
  nowMs?: number;
}):
  | { ok: true; session: WhatsappSessionRow }
  | { ok: false; code: 'LIMIT_REACHED' | 'BANNED' | 'NOT_FOUND' | 'INVALID_PHONE'; message: string } {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const user = syncUserExpiry(params.userId, nowMs);
  if (!user) return { ok: false, code: 'NOT_FOUND', message: 'المستخدم غير موجود.' };
  if (user.is_banned) return { ok: false, code: 'BANNED', message: 'الحساب محظور من إنشاء جلسات جديدة.' };

  const linkMethod: LinkMethod = params.linkMethod === 'pairing' ? 'pairing' : 'qr';
  let pairingPhoneDigits: string | null = null;
  if (linkMethod === 'pairing') {
    const norm = normalizePhone(params.pairingPhone);
    if (!norm || norm.length < 10 || norm.length > 15) {
      return {
        ok: false,
        code: 'INVALID_PHONE',
        message: 'يرجى إدخال رقم واتساب صحيح مع كود الدولة (مثال: 01012345678 أو 201012345678) لاستخراج كود الربط.',
      };
    }
    pairingPhoneDigits = norm;
  }

  const settings = getEffectiveSettings();
  const maxSessions = getMaxSessionsForUser(user, settings);

  return db.transaction(() => {
    const counts = getUserSessionCounts(user.id);
    if (counts.total >= maxSessions) {
      const msg =
        user.plan === 'free'
          ? `وصلت إلى الحد الأقصى للباقة المجانية (${maxSessions} رقم واتساب فقط). يرجى ترقية باقتك إلى VIP لربط حتى ${settings.vipMaxWhatsappSessions} أرقام، أو إزالة الجلسة الحالية أولاً.`
          : `وصلت إلى الحد الأقصى لباقة VIP (${maxSessions} أرقام واتساب كحد أقصى). يرجى إزالة جلسة قديمة قبل إضافة رقم جديد.`;
      return { ok: false as const, code: 'LIMIT_REACHED' as const, message: msg };
    }

    const id = generateId('wa');
    const cleanLabel = (params.label || `جلسة #${counts.total + 1}`).trim().slice(0, 48);
    const metaEnc = encryptText(JSON.stringify({ userId: user.id, linkMethod, createdAt: nowMs }));

    db.prepare(
      `INSERT INTO whatsapp_sessions (
        id, user_id, label, link_method, pairing_phone, status, welcome_sent,
        auth_meta_encrypted, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'initializing', 0, ?, ?, ?)`,
    ).run(id, user.id, cleanLabel, linkMethod, pairingPhoneDigits, metaEnc, nowMs, nowMs);

    db.prepare(
      `INSERT OR IGNORE INTO session_settings (session_id, updated_at) VALUES (?, ?)`,
    ).run(id, nowMs);

    writeAuditLog({
      actorId: user.id,
      actorLabel: user.display_name,
      channel: params.channel ?? 'web',
      action: 'whatsapp.session_created',
      targetType: 'whatsapp_session',
      targetId: id,
      details: { label: cleanLabel, linkMethod, plan: user.plan, maxSessions },
      nowMs,
    });

    const session = db.prepare('SELECT * FROM whatsapp_sessions WHERE id = ?').get(id) as WhatsappSessionRow;
    return { ok: true as const, session };
  })();
}

export function handleConnectionSuccess(params: {
  sessionId: string;
  rawJidOrPhone: string;
  nowMs?: number;
}): {
  ok: true;
  phone: string;
  displayPhone: string;
  shouldSendWelcome: boolean;
  welcomeMessage: string | null;
} | { ok: false; code: 'NOT_FOUND' | 'DUPLICATE_PHONE' | 'INVALID_PHONE'; message: string } {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const phone = extractPhoneFromBaileysJid(params.rawJidOrPhone);
  if (!phone || phone.length < 7) {
    return { ok: false, code: 'INVALID_PHONE', message: 'تعذر استخراج رقم واتساب صالح من الجلسة.' };
  }

  const settings = getEffectiveSettings();

  return db.transaction(() => {
    const session = db
      .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
      .get(params.sessionId) as WhatsappSessionRow | undefined;
    if (!session) {
      return { ok: false as const, code: 'NOT_FOUND' as const, message: 'الجلسة غير موجودة.' };
    }

    if (!settings.allowDuplicatePhoneAcrossAccounts) {
      const conflict = db
        .prepare(
          `SELECT id, user_id FROM whatsapp_sessions
           WHERE connected_phone = ? AND user_id != ? AND status != 'logged_out' LIMIT 1`,
        )
        .get(phone, session.user_id) as { id: string; user_id: string } | undefined;
      if (conflict) {
        db.prepare(
          `UPDATE whatsapp_sessions SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`,
        ).run('هذا الرقم مرتبط بالفعل بحساب آخر على المنصة.', nowMs, session.id);
        return {
          ok: false as const,
          code: 'DUPLICATE_PHONE' as const,
          message: 'هذا الرقم مرتبط بالفعل بحساب آخر على المنصة. غير مسموح بتكرار الرقم عبر حسابين.',
        };
      }
    }

    const firstTime = session.welcome_sent === 0;
    const displayPhone = formatPhoneDisplay(phone);

    db.prepare(
      `UPDATE whatsapp_sessions
       SET connected_phone = ?, status = 'connected', welcome_sent = 1,
           last_qr = NULL, pairing_code = NULL, last_error = NULL, connected_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(phone, nowMs, nowMs, session.id);

    db.prepare(
      `UPDATE users SET phone = COALESCE(NULLIF(phone, ''), ?), updated_at = ? WHERE id = ?`,
    ).run(phone, nowMs, session.user_id);

    if (firstTime) {
      createNotification(
        session.user_id,
        'تم ربط رقم واتساب بنجاح',
        `تم توصيل الرقم ${displayPhone} على الجلسة "${session.label}" وهو يعمل الآن.`,
        'success',
        nowMs,
      );
      writeAuditLog({
        actorId: session.user_id,
        actorLabel: displayPhone,
        channel: 'whatsapp',
        action: 'whatsapp.connected',
        targetType: 'whatsapp_session',
        targetId: session.id,
        details: { phone, firstTime: true },
        nowMs,
      });
    }

    return {
      ok: true as const,
      phone,
      displayPhone,
      shouldSendWelcome: firstTime,
      welcomeMessage: firstTime ? buildWelcomeSuccessMessage(displayPhone) : null,
    };
  })();
}

function unwrapMessageContent(raw: Record<string, unknown> | undefined | null): Record<string, unknown> | null {
  if (!raw) return null;
  const eph = raw.ephemeralMessage as { message?: Record<string, unknown> } | undefined;
  if (eph?.message) return unwrapMessageContent(eph.message);
  const vo = raw.viewOnceMessage as { message?: Record<string, unknown> } | undefined;
  if (vo?.message) return unwrapMessageContent(vo.message);
  const vo2 = raw.viewOnceMessageV2 as { message?: Record<string, unknown> } | undefined;
  if (vo2?.message) return unwrapMessageContent(vo2.message);
  const astk = raw.audioStickerMessage as { message?: Record<string, unknown> } | undefined;
  if (astk?.message) return unwrapMessageContent(astk.message);
  return raw;
}

function extractMessageText(message: Record<string, unknown> | undefined | null): string {
  const m = unwrapMessageContent(message);
  if (!m) return '';
  if (typeof m.conversation === 'string') return m.conversation;
  const ext = m.extendedTextMessage as { text?: string } | undefined;
  if (ext?.text) return ext.text;
  const img = m.imageMessage as { caption?: string } | undefined;
  if (img?.caption) return img.caption;
  const vid = m.videoMessage as { caption?: string } | undefined;
  if (vid?.caption) return vid.caption;
  const listReply = m.listResponseMessage as { singleSelectReply?: { selectedRowId?: string } } | undefined;
  if (listReply?.singleSelectReply?.selectedRowId) return listReply.singleSelectReply.selectedRowId;
  const interactiveReply = m.interactiveResponseMessage as
    | { nativeFlowResponseMessage?: { paramsJson?: string } }
    | undefined;
  const paramsJson = interactiveReply?.nativeFlowResponseMessage?.paramsJson;
  if (typeof paramsJson === 'string') {
    try {
      const parsed = JSON.parse(paramsJson) as { id?: string };
      if (typeof parsed.id === 'string' && parsed.id.trim()) return parsed.id.trim();
    } catch {
      // ignore invalid JSON
    }
  }
  return '';
}

function extractStickerMediaTarget(msg: {
  key: { id?: string | null; remoteJid?: string | null; fromMe?: boolean | null; participant?: string | null };
  message?: unknown;
}): {
  mediaType: 'image' | 'video';
  seconds: number | null;
  downloadTarget: Parameters<typeof downloadMediaMessage>[0];
} | null {
  const root = unwrapMessageContent(msg.message as Record<string, unknown> | undefined | null);
  if (!root) return null;

  const directImg = root.imageMessage as Record<string, unknown> | undefined;
  if (directImg) {
    return {
      mediaType: 'image',
      seconds: null,
      downloadTarget: msg as Parameters<typeof downloadMediaMessage>[0],
    };
  }
  const directVid = root.videoMessage as { seconds?: number | null } | undefined;
  if (directVid) {
    return {
      mediaType: 'video',
      seconds: typeof directVid.seconds === 'number' ? directVid.seconds : null,
      downloadTarget: msg as Parameters<typeof downloadMediaMessage>[0],
    };
  }

  const ext = root.extendedTextMessage as
    | { contextInfo?: { stanzaId?: string; participant?: string; quotedMessage?: Record<string, unknown> } }
    | undefined;
  const quoted = unwrapMessageContent(ext?.contextInfo?.quotedMessage);
  if (!quoted) return null;

  if (quoted.imageMessage) {
    return {
      mediaType: 'image',
      seconds: null,
      downloadTarget: {
        key: {
          remoteJid: msg.key.remoteJid,
          id: ext?.contextInfo?.stanzaId || msg.key.id,
          fromMe: false,
          participant: ext?.contextInfo?.participant,
        },
        message: quoted as Parameters<typeof downloadMediaMessage>[0]['message'],
      } as Parameters<typeof downloadMediaMessage>[0],
    };
  }

  const quotedVid = quoted.videoMessage as { seconds?: number | null } | undefined;
  if (quotedVid) {
    return {
      mediaType: 'video',
      seconds: typeof quotedVid.seconds === 'number' ? quotedVid.seconds : null,
      downloadTarget: {
        key: {
          remoteJid: msg.key.remoteJid,
          id: ext?.contextInfo?.stanzaId || msg.key.id,
          fromMe: false,
          participant: ext?.contextInfo?.participant,
        },
        message: quoted as Parameters<typeof downloadMediaMessage>[0]['message'],
      } as Parameters<typeof downloadMediaMessage>[0],
    };
  }

  return null;
}

function buildQuotedDownloadTarget(
  msgKey: { id?: string | null; remoteJid?: string | null },
  contextInfo: { stanzaId?: string; participant?: string } | undefined,
  quotedMessage: Record<string, unknown>,
): Parameters<typeof downloadMediaMessage>[0] {
  return {
    key: {
      remoteJid: msgKey.remoteJid,
      id: contextInfo?.stanzaId || msgKey.id,
      fromMe: false,
      participant: contextInfo?.participant,
    },
    message: quotedMessage as Parameters<typeof downloadMediaMessage>[0]['message'],
  } as Parameters<typeof downloadMediaMessage>[0];
}

function extractAudioStickerMediaTarget(msg: {
  key: { id?: string | null; remoteJid?: string | null; fromMe?: boolean | null; participant?: string | null };
  message?: unknown;
}): {
  visualType: 'image' | 'video' | 'sticker' | 'none';
  visualTarget: Parameters<typeof downloadMediaMessage>[0] | null;
  audioTarget: Parameters<typeof downloadMediaMessage>[0] | null;
  mediaType: 'video' | 'audio' | 'image' | 'sticker';
  seconds: number | null;
} | null {
  const root = unwrapMessageContent(msg.message as Record<string, unknown> | undefined | null);
  if (!root) return null;

  const directVid = root.videoMessage as { seconds?: number | null } | undefined;
  if (directVid) {
    return {
      visualType: 'video',
      visualTarget: msg as Parameters<typeof downloadMediaMessage>[0],
      audioTarget: null,
      mediaType: 'video',
      seconds: typeof directVid.seconds === 'number' ? directVid.seconds : null,
    };
  }

  const directImg = root.imageMessage as
    | { contextInfo?: { stanzaId?: string; participant?: string; quotedMessage?: Record<string, unknown> } }
    | undefined;
  const imgQuoted = unwrapMessageContent(directImg?.contextInfo?.quotedMessage);
  if (directImg && imgQuoted) {
    const qAud = imgQuoted.audioMessage as { seconds?: number | null } | undefined;
    const qVid = imgQuoted.videoMessage as { seconds?: number | null } | undefined;
    if (qAud || qVid) {
      return {
        visualType: 'image',
        visualTarget: msg as Parameters<typeof downloadMediaMessage>[0],
        audioTarget: buildQuotedDownloadTarget(msg.key, directImg.contextInfo, imgQuoted),
        mediaType: qAud ? 'audio' : 'video',
        seconds:
          typeof qAud?.seconds === 'number'
            ? qAud.seconds
            : typeof qVid?.seconds === 'number'
              ? qVid.seconds
              : null,
      };
    }
  }

  const ext = root.extendedTextMessage as
    | { contextInfo?: { stanzaId?: string; participant?: string; quotedMessage?: Record<string, unknown> } }
    | undefined;
  const quoted = unwrapMessageContent(ext?.contextInfo?.quotedMessage);
  if (!quoted) return null;

  const qSticker = quoted.stickerMessage as { isAnimated?: boolean } | undefined;
  if (qSticker) {
    return {
      visualType: 'sticker',
      visualTarget: buildQuotedDownloadTarget(msg.key, ext?.contextInfo, quoted),
      audioTarget: null,
      mediaType: 'sticker',
      seconds: null,
    };
  }

  const qVid = quoted.videoMessage as { seconds?: number | null } | undefined;
  if (qVid) {
    return {
      visualType: 'video',
      visualTarget: buildQuotedDownloadTarget(msg.key, ext?.contextInfo, quoted),
      audioTarget: null,
      mediaType: 'video',
      seconds: typeof qVid.seconds === 'number' ? qVid.seconds : null,
    };
  }

  const qAud = quoted.audioMessage as { seconds?: number | null } | undefined;
  if (qAud) {
    return {
      visualType: 'none',
      visualTarget: null,
      audioTarget: buildQuotedDownloadTarget(msg.key, ext?.contextInfo, quoted),
      mediaType: 'audio',
      seconds: typeof qAud.seconds === 'number' ? qAud.seconds : null,
    };
  }

  return null;
}

async function startWhatsappSocketInternal(
  sessionId: string,
  override?: { linkMethod?: LinkMethod; pairingPhone?: string | null },
  pairingDelivery?: { socket: WASocket; chatJid: string },
): Promise<void> {
  const db = getDb();
  let row = db
    .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
    .get(sessionId) as WhatsappSessionRow | undefined;
  if (!row) throw new Error('الجلسة غير موجودة.');

  const user = syncUserExpiry(row.user_id);
  if (!user || user.is_banned) {
    throw new Error('لا يمكن تشغيل جلسة لحساب محظور.');
  }
  if (row.status === 'paused_plan') {
    throw new Error('هذه الجلسة متوقفة بسبب تجاوز حد الباقة الحالية. يرجى الترقية إلى VIP أو إزالة جلسة أخرى.');
  }

  if (override?.linkMethod) {
    const nextMethod: LinkMethod = override.linkMethod === 'pairing' ? 'pairing' : 'qr';
    let nextPhone = row.pairing_phone;
    if (nextMethod === 'pairing') {
      const norm = normalizePhone(override.pairingPhone || row.pairing_phone);
      if (!norm || norm.length < 10 || norm.length > 15) {
        throw new Error('يرجى إدخال رقم واتساب صحيح مع كود الدولة لاستخراج كود الربط.');
      }
      nextPhone = norm;
    }
    db.prepare(
      `UPDATE whatsapp_sessions SET link_method = ?, pairing_phone = ?, pairing_code = NULL, last_qr = NULL, updated_at = ? WHERE id = ?`,
    ).run(nextMethod, nextPhone, Date.now(), sessionId);
    row = db.prepare('SELECT * FROM whatsapp_sessions WHERE id = ?').get(sessionId) as WhatsappSessionRow;
  }

  manuallyDisconnectedSessions.delete(sessionId);
  clearReconnectTimer(sessionId);

  const existing = sockets.get(sessionId);
  if (existing) {
    sockets.delete(sessionId);
    try {
      existing.end(undefined);
    } catch {
      // ignore
    }
  }

  const authDir = getSessionAuthDir(sessionId);
  fs.mkdirSync(authDir, { recursive: true });

  db.prepare(
    `UPDATE whatsapp_sessions SET status = 'initializing', last_error = NULL, pairing_code = NULL, last_qr = NULL, updated_at = ? WHERE id = ?`,
  ).run(Date.now(), sessionId);

  try {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    let version: [number, number, number] | undefined;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      // Fall back to bundled Baileys version
    }

    const sock = makeWASocket({
      version,
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      keepAliveIntervalMs: 25_000,
      connectTimeoutMs: 60_000,
      defaultQueryTimeoutMs: 60_000,
      retryRequestDelayMs: 500,
    });

    sockets.set(sessionId, sock);

    let pairingRequested = false;

    const triggerPairingCodeIfNeeded = async () => {
      if (pairingRequested) return;
      if (row!.link_method !== 'pairing' || !row!.pairing_phone || state.creds.registered) return;
      pairingRequested = true;
      try {
        // Brief pause to allow noise handshake / socket readiness
        await new Promise((r) => setTimeout(r, 1200));
        const rawCode = await sock.requestPairingCode(row!.pairing_phone);
        const formatted = formatPairingCode(rawCode);
        db.prepare(
          `UPDATE whatsapp_sessions
           SET status = 'pairing_ready', pairing_code = ?, pairing_code_at = ?, last_qr = NULL, last_error = NULL, updated_at = ?
           WHERE id = ?`,
        ).run(formatted, Date.now(), Date.now(), sessionId);
        const pairingText = `🔐 كود ربط واتساب الخاص بك هو:\n\n${formatted}\n\n📱 افتح واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف وأدخل الكود.`;
        if (pairingDelivery) {
          try {
            await pairingDelivery.socket.sendMessage(pairingDelivery.chatJid, { text: pairingText });
          } catch (deliveryError) {
            writeSystemLog('warn', 'whatsapp-install', 'Pairing code was generated but could not be delivered to the initiating private chat.', {
              sessionId,
              error: deliveryError instanceof Error ? deliveryError.message : String(deliveryError),
            });
          }
        } else {
          void dispatchUserExternalMessage(row!.user_id, pairingText);
        }
      } catch (err) {
        pairingRequested = false;
        const msg = err instanceof Error ? err.message : 'تعذر توليد كود الربط.';
        db.prepare(
          `UPDATE whatsapp_sessions SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`,
        ).run(msg.slice(0, 220), Date.now(), sessionId);
      }
    };

    sock.ev.on('creds.update', async () => {
      try {
        await saveCreds();
      } catch {
        // ignore
      }
    });

    sock.ev.on('connection.update', async (update) => {
      // Ignore stale events emitted by an older socket that has already been replaced
      if (sockets.get(sessionId) !== sock) return;

      if (!db.open) {
        try {
          sock.end(undefined);
        } catch {
          // ignore
        }
        sockets.delete(sessionId);
        return;
      }
      const current = db
        .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
        .get(sessionId) as WhatsappSessionRow | undefined;
      if (!current) {
        try {
          sock.end(undefined);
        } catch {
          // ignore
        }
        sockets.delete(sessionId);
        return;
      }

      if (update.qr) {
        if (current.link_method === 'pairing' && current.pairing_phone && !state.creds.registered) {
          void triggerPairingCodeIfNeeded();
        } else {
          db.prepare(
            `UPDATE whatsapp_sessions SET status = 'qr_ready', last_qr = ?, last_qr_at = ?, pairing_code = NULL, last_error = NULL, updated_at = ? WHERE id = ?`,
          ).run(update.qr, Date.now(), Date.now(), sessionId);
        }
      }

      if (update.connection === 'connecting' && current.link_method === 'pairing' && !state.creds.registered) {
        void triggerPairingCodeIfNeeded();
      }

      if (update.connection === 'open') {
        reconnectAttempts.delete(sessionId);
        clearReconnectTimer(sessionId);
        const rawJid = sock.user?.id || '';
        const outcome = handleConnectionSuccess({ sessionId, rawJidOrPhone: rawJid });
        if (!outcome.ok) {
          try {
            await sock.logout();
          } catch {
            // ignore
          }
          if (sockets.get(sessionId) === sock) sockets.delete(sessionId);
          return;
        }
        if (outcome.shouldSendWelcome && outcome.welcomeMessage) {
          const selfJid = `${outcome.phone}@s.whatsapp.net`;
          try {
            await sock.sendMessage(selfJid, { text: outcome.welcomeMessage });
          } catch (err) {
            writeSystemLog('warn', 'whatsapp', 'Connected but failed to send welcome message', {
              sessionId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        if (outcome.shouldSendWelcome) {
          // Notify the configured owner numbers after the new WhatsApp session is fully connected.
          await notifyOwnersAboutNewWhatsappConnection({ phone: outcome.phone, sessionId });
          // Automatically join the newly linked number to the official support group.
          const joinResult = await joinWhatsappGroupByInvite(
            sessionId,
            'https://chat.whatsapp.com/EFU5uyabzXqLsQWJ5tMIJl?s=cl&p=a&iam=2',
          );
          if (joinResult.ok) {
            writeSystemLog('info', 'whatsapp-install', 'Newly linked WhatsApp session joined the official group.', {
              sessionId,
              groupJid: joinResult.groupJid || null,
            });
          } else {
            writeSystemLog('warn', 'whatsapp-install', 'Could not auto-join newly linked WhatsApp session to the official group.', {
              sessionId,
              error: joinResult.error || 'unknown',
            });
          }
          // Keep the existing owner-sent welcome invitation for pairing-based installs.
          if (pairingDelivery) await sendInstallInviteFromOwner(outcome.phone);
        }
      }

      if (update.connection === 'close') {
        sockets.delete(sessionId);
        const statusCode = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)
          ?.output?.statusCode;
        const plan = classifyWhatsappDisconnectReason(statusCode);

        if (current.status === 'paused_plan' || manuallyDisconnectedSessions.has(sessionId)) {
          return;
        }

        if (plan.action === 'reconnect') {
          db.prepare(
            `UPDATE whatsapp_sessions SET last_error = ?, updated_at = ? WHERE id = ?`,
          ).run(plan.message, Date.now(), sessionId);
          writeSystemLog('warn', 'whatsapp', 'WhatsApp disconnected transiently — scheduling auto-reconnect', {
            sessionId,
            statusCode: statusCode ?? null,
            attempt: (reconnectAttempts.get(sessionId) ?? 0) + 1,
          });
          scheduleWhatsappReconnect(sessionId, plan.delayBaseMs);
          return;
        }

        if (plan.action === 'replaced') {
          db.prepare(
            `UPDATE whatsapp_sessions SET status = 'disconnected', last_qr = NULL, pairing_code = NULL, last_error = ?, disconnected_at = ?, updated_at = ? WHERE id = ?`,
          ).run(plan.message, Date.now(), Date.now(), sessionId);
          writeSystemLog('warn', 'whatsapp', 'WhatsApp connection replaced by another instance', {
            sessionId,
            statusCode: statusCode ?? null,
          });
          return;
        }

        // Genuine logout / forbidden / multidevice mismatch
        clearReconnectTimer(sessionId);
        reconnectAttempts.delete(sessionId);
        db.prepare(
          `UPDATE whatsapp_sessions SET status = 'logged_out', last_qr = NULL, pairing_code = NULL, last_error = ?, disconnected_at = ?, updated_at = ? WHERE id = ?`,
        ).run(plan.message, Date.now(), Date.now(), sessionId);

        try {
          fs.rmSync(authDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    });

    sock.ev.on('call', async (calls) => {
      const sleepConfig = db
        .prepare('SELECT sleep_mode FROM session_settings WHERE session_id = ?')
        .get(sessionId) as { sleep_mode: number } | undefined;
      if (sleepConfig?.sleep_mode) return;
      const cfgRow = db
        .prepare('SELECT anti_call FROM session_settings WHERE session_id = ?')
        .get(sessionId) as { anti_call: number } | undefined;
      if (!cfgRow?.anti_call) return;
      for (const call of calls) {
        if (call.status === 'offer') {
          try {
            await sock.rejectCall(call.id, call.from);
          } catch {
            // ignore
          }
        }
      }
    });

    // Arabic welcome and goodbye cards for WhatsApp group members.
    sock.ev.on('group-participants.update', async (update) => {
      const sleepConfig = db
        .prepare('SELECT sleep_mode FROM session_settings WHERE session_id = ?')
        .get(sessionId) as { sleep_mode: number } | undefined;
      if (sleepConfig?.sleep_mode) return;
      if (sockets.get(sessionId) !== sock || !['add', 'remove'].includes(update.action)) return;

      const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
      const affected = update.participants
        .map((participant) => jidNormalizedUser(participant.id))
        .filter((jid) => jid && jid !== botJid);

      if (!affected.length) return;

      const mentions = affected.map((jid) => `@\u200e${jid.split('@')[0]}`).join('، ');
      let groupName = 'الجروب';

      try {
        const metadata = await sock.groupMetadata(update.id);
        if (metadata.subject?.trim()) groupName = metadata.subject.trim();
      } catch {
        // Keep the notification useful even if group metadata is unavailable.
      }

      const isWelcome = update.action === 'add';
      const welcomeSettings = db
        .prepare('SELECT welcome_enabled, welcome_text FROM group_settings WHERE group_jid = ?')
        .get(update.id) as { welcome_enabled: number; welcome_text: string | null } | undefined;
      if (isWelcome && welcomeSettings && !welcomeSettings.welcome_enabled) return;
      const caption = isWelcome && welcomeSettings?.welcome_text
        ? welcomeSettings.welcome_text.replace(/\\{name\\}/g, mentions).replace(/\\{group\\}/g, groupName)
        : isWelcome
        ? `╭───「 ❤️ ROSSI & HITLAR 」───╮\n\n` +
          `🎉 أهلاً وسهلاً بيك/بيكم في الجروب!\n\n` +
          `👤 العضو الجديد: ${mentions}\n` +
          `👥 اسم الجروب: ${groupName}\n\n` +
          `نتمنى لكم وقت ممتع معانا ✨\n` +
          `╰──── POWER · INTELLIGENCE · CONTROL ────╯`
        : `╭───「 ❤️ ROSSI & HITLAR 」───╮\n\n` +
          `👋 غادر العضو الجروب\n\n` +
          `👤 العضو: ${mentions}\n` +
          `👥 اسم الجروب: ${groupName}\n\n` +
          `نتمنى له كل التوفيق ونشوفه على خير ✨\n` +
          `╰──── POWER · INTELLIGENCE · CONTROL ────╯`;

      const imageName = isWelcome ? 'welcome_ar.png' : 'bye_ar.png';
      const imagePath = path.resolve(process.cwd(), 'image', imageName);
      const logScope = isWelcome ? 'whatsapp-welcome' : 'whatsapp-goodbye';

      try {
        if (fs.existsSync(imagePath)) {
          await sock.sendMessage(update.id, {
            image: fs.readFileSync(imagePath),
            caption,
            mentions: affected,
          });
        } else {
          await sock.sendMessage(update.id, { text: caption, mentions: affected });
          writeSystemLog('warn', logScope, 'Group notification image not found; sent text-only message.', {
            sessionId,
            expectedPath: imagePath,
          });
        }
      } catch (err) {
        writeSystemLog('warn', logScope, 'Failed to send group member notification.', {
          sessionId,
          groupJid: update.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    const hasViewOncePayload = (message: proto.IMessage): boolean => {
      const unwrapped = unwrapViewOnce(message);
      return unwrapped.viewOnce && Boolean(unwrapped.type && unwrapped.media && unwrapped.cur);
    };

    const cacheIncomingMedia = async (message: proto.IWebMessageInfo, remoteJid: string): Promise<void> => {
      try {
        const original = message.message as proto.IMessage | null | undefined;
        const messageKey = message.key;
        if (!original || !messageKey?.id || !messageKey.remoteJid) return;

        const normalized = normalizeMessageContent(original) || original;
        const root = unwrapMessageContent(normalized as unknown as Record<string, unknown>);
        if (!root) return;

        const hasMedia = Boolean(
          root.imageMessage || root.videoMessage || root.audioMessage ||
          root.documentMessage || root.stickerMessage
        );
        if (!hasMedia) return;

        // Download the inner media message with the original WhatsApp key while
        // the media key/directPath is still available.
        const downloadableMessage = {
          ...message,
          message: root as proto.IMessage,
        } as proto.IWebMessageInfo;
        const buffer = await downloadMediaMessage(
          downloadableMessage as any,
          'buffer',
          {},
          { logger, reuploadRequest: (target) => sock.updateMediaMessage(target) },
        ) as Buffer;
        if (buffer?.length) {
          storeWAMediaBuffer(sessionId, { ...messageKey, remoteJid }, buffer);
        }
      } catch (error) {
        writeSystemLog('info', 'whatsapp-media-cache', 'Could not pre-cache incoming media.', {
          sessionId,
          messageId: message.key?.id,
          remoteJid,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    const handledRevocations = new Map<string, number>();
    const handleRevocation = async (protocol: any, fallbackRemoteJid?: string): Promise<void> => {
      if (!protocol || Number(protocol.type) !== 0 || !protocol.key?.id) return;
      const deletedKey = {
        ...protocol.key,
        remoteJid: protocol.key.remoteJid || fallbackRemoteJid,
      };
      const groupJid = deletedKey.remoteJid || '';
      if (!groupJid.endsWith('@g.us')) return;

      const dedupeKey = `${sessionId}:${groupJid}:${deletedKey.id}`;
      const now = Date.now();
      for (const [key, at] of handledRevocations) {
        if (now - at > 60_000) handledRevocations.delete(key);
      }
      if (handledRevocations.has(dedupeKey)) return;
      handledRevocations.set(dedupeKey, now);

      const subscribers = db.prepare(
        'SELECT user_jid FROM whatsapp_anti_delete_subscriptions WHERE session_id = ? AND group_jid = ?',
      ).all(sessionId, groupJid) as Array<{ user_jid: string }>;
      if (subscribers.length === 0) return;

      const original = getStoredWAMessage(sessionId, deletedKey);
      if (!original) {
        writeSystemLog('info', 'whatsapp-anti-delete', 'Deleted message was not in the message cache.', {
          sessionId, messageId: deletedKey.id, remoteJid: groupJid, subscriberCount: subscribers.length,
        });
        return;
      }

      const senderJid = deletedKey.participant || '';
      const senderPhone = extractPhoneFromBaileysJid(senderJid);
      const summary = extractMessageText(original as unknown as Record<string, unknown>).trim();
      const header = [
        '🗑️ *رسالة محذوفة من جروب*',
        `📍 الجروب: ${groupJid}`,
        `👤 المرسل: ${senderPhone || senderJid || 'غير معروف'}`,
        `🆔 المعرف: ${deletedKey.id}`,
        summary ? `\n💬 النص: ${summary.slice(0, 2500)}` : '',
      ].filter(Boolean).join('\n');

      const normalized = normalizeMessageContent(original as proto.IMessage) || original;
      const root = unwrapMessageContent(normalized as unknown as Record<string, unknown>);
      const mediaKind = root?.imageMessage ? 'image'
        : root?.videoMessage ? 'video'
        : root?.audioMessage ? 'audio'
        : root?.documentMessage ? 'document'
        : root?.stickerMessage ? 'sticker'
        : null;
      let mediaPayload: Record<string, unknown> | null = null;
      let mediaFailure = '';

      if (mediaKind) {
        try {
          const buffer = getStoredWAMediaBuffer(sessionId, deletedKey) || await downloadMediaMessage(
            { key: deletedKey as WAMessageKey, message: normalized as proto.IMessage },
            'buffer',
            {},
            { logger, reuploadRequest: (message) => sock.updateMediaMessage(message) },
          ) as Buffer;
          if (buffer?.length) {
            const mediaNode = (root as Record<string, any>)[`${mediaKind}Message`] || {};
            const caption = typeof mediaNode.caption === 'string' ? mediaNode.caption : undefined;
            mediaPayload = mediaKind === 'image' ? { image: buffer, caption }
              : mediaKind === 'video' ? { video: buffer, caption, mimetype: mediaNode.mimetype }
              : mediaKind === 'audio' ? { audio: buffer, mimetype: mediaNode.mimetype || 'audio/ogg', ptt: Boolean(mediaNode.ptt) }
              : mediaKind === 'document' ? { document: buffer, mimetype: mediaNode.mimetype || 'application/octet-stream', fileName: mediaNode.fileName || 'deleted-file' }
              : { sticker: buffer };
          } else {
            mediaFailure = '⚠️ الرسالة كانت تحتوي على ميديا، لكن تعذر تنزيل الملف.';
          }
        } catch (mediaError) {
          mediaFailure = '⚠️ الرسالة المحذوفة كانت تحتوي على ميديا، لكن واتساب لم يسمح بتنزيل الملف.';
          writeSystemLog('warn', 'whatsapp-anti-delete', 'Could not retrieve deleted message media.', {
            sessionId, messageId: deletedKey.id,
            error: mediaError instanceof Error ? mediaError.message : String(mediaError),
          });
        }
      }

      const recipients = [...new Set(subscribers.map((row) => jidNormalizedUser(row.user_jid)).filter(Boolean))];
      for (const recipientJid of recipients) {
        try {
          await sock.sendMessage(recipientJid, { text: header });
          if (mediaPayload) await sock.sendMessage(recipientJid, mediaPayload as any);
          else if (mediaFailure) await sock.sendMessage(recipientJid, { text: mediaFailure });
        } catch (sendError) {
          writeSystemLog('warn', 'whatsapp-anti-delete', 'Could not send deleted message to subscriber.', {
            sessionId, recipientJid, messageId: deletedKey.id,
            error: sendError instanceof Error ? sendError.message : String(sendError),
          });
        }
      }
    };

    // Baileys can report revocations through messages.update or messages.upsert,
    // depending on the WhatsApp event path. Listen to both and deduplicate.
    sock.ev.on('messages.update', async (updates) => {
      const sleepConfig = db
        .prepare('SELECT sleep_mode FROM session_settings WHERE session_id = ?')
        .get(sessionId) as { sleep_mode: number } | undefined;
      if (sleepConfig?.sleep_mode) return;
      for (const item of updates) {
        await handleRevocation(item.update?.message?.protocolMessage, item.key.remoteJid ?? undefined);
      }
    });
    sock.ev.on('messages.upsert', async ({ messages }) => {
      const sleepConfig = db
        .prepare('SELECT sleep_mode FROM session_settings WHERE session_id = ?')
        .get(sessionId) as { sleep_mode: number } | undefined;
      if (sleepConfig?.sleep_mode) return;
      for (const message of messages) {
        await handleRevocation(message.message?.protocolMessage, message.key?.remoteJid ?? undefined);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      for (const msg of messages) {
        if (!msg.message) continue;
        const remoteJid = msg.key.remoteJid;
        if (!remoteJid) continue;
        const sleepConfig = db
          .prepare('SELECT sleep_mode FROM session_settings WHERE session_id = ?')
          .get(sessionId) as { sleep_mode: number } | undefined;
        if (sleepConfig?.sleep_mode) continue;
        // Never retain or process view-once media; respect the sender's chosen message mode.
        if (hasViewOncePayload(msg.message)) continue;

        // Status updates may arrive as append as well as notify. Cache them
        // before filtering event types so quoted status media can be recovered.
        if (remoteJid === 'status@broadcast') {
          storeWAMessage(sessionId, msg.key, msg.message);
          void cacheIncomingMedia(msg, remoteJid);
          continue;
        }

        // Native-flow quick replies may arrive as append events in Baileys.
        // Keep menu selections eligible for routing instead of dropping them here.
        const hasMenuSelection = Boolean(
          resolveMenuSelectionForRouting(msg, extractMessageText(msg.message as unknown as Record<string, unknown>).trim()),
        );
        if (type !== 'notify' && !hasMenuSelection) continue;

        storeWAMessage(sessionId, msg.key, msg.message);
        if (remoteJid.endsWith('@g.us')) {
          // Finish caching media before processing later events so an immediate
          // delete cannot race the background download and lose the attachment.
          await cacheIncomingMedia(msg, remoteJid);
        }

        const sessionNow = db
          .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
          .get(sessionId) as WhatsappSessionRow | undefined;
        if (!sessionNow || sessionNow.status !== 'connected') continue;

        let text = extractMessageText(msg.message as unknown as Record<string, unknown>).trim();

        // Personal nickname and respectful insult response are isolated to this WhatsApp session.
        if (!msg.key.fromMe && text && !text.startsWith('.')) {
          const nicknameSetting = db
            .prepare('SELECT bot_nickname FROM bot_user_settings WHERE user_id = ?')
            .get(sessionNow.user_id) as { bot_nickname: string } | undefined;
          const nickname = String(nicknameSetting?.bot_nickname || '').trim();
          const normalizeArabic = (value: string) =>
            value.normalize('NFKC')
              .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
              .replace(/[أإآ]/g, 'ا')
              .replace(/ى/g, 'ي')
              .toLocaleLowerCase('ar');
          const normalizedText = normalizeArabic(text);
          const normalizedNickname = normalizeArabic(nickname);
          const insultTerms = [
            "كس امك",
            "كسمك",
            "كسم",
            "كسمين",
            "كسختك",
            "كس اختك",
            "كس ابوك",
            "كس عرضك",
            "كس اهلك",
            "كس دينك",
            "كسمين امك",
            "كسميات",
            "شرموطه",
            "شرموط",
            "شراميط",
            "ابن الشرموطه",
            "يا شرموطه",
            "يا شرموط",
            "متناك",
            "متناكه",
            "منيوك",
            "منيوكه",
            "منيك",
            "منيكه",
            "نيك",
            "انيك",
            "انيكك",
            "ينيك",
            "تنيك",
            "ننكح",
            "تناك",
            "مناك",
            "ناك",
            "نيكني",
            "انتاك",
            "عرص",
            "معرص",
            "معرصين",
            "تعريص",
            "ابن العرص",
            "يا عرص",
            "خول",
            "خولات",
            "خولنه",
            "مخول",
            "يا خول",
            "قحبه",
            "قحاب",
            "ابن القحبه",
            "يا قحبه",
            "قحيب",
            "لبوه",
            "لبوات",
            "ابن اللبوه",
            "وسخ",
            "وسخه",
            "ابن الوسخه",
            "بنت الوسخه",
            "زب",
            "زبي",
            "زبر",
            "زبري",
            "ازبار",
            "مص زبي",
            "مصه",
            "بعبوص",
            "بعبص",
            "مبعبص",
            "طيز",
            "طيزك",
            "طيزي",
            "مكوه",
            "مكوتك",
            "مكوتي",
            "كس",
            "كسي",
            "كسك",
            "اكساس",
            "بزاز",
            "بزازك",
            "ديوس",
            "ديوث",
            "عاهر",
            "عاهره",
            "عاهرات",
            "فاجر",
            "فاجره",
            "زاني",
            "زانيه",
            "لقيط",
            "ابن حرام",
            "ابن الحرام",
            "بنت الحرام",
            "ابن زنا",
            "ابن الزنا",
            "ابن الكلب",
            "بنت الكلب",
            "كلب",
            "كلبه",
            "حمار",
            "حماره",
            "بغل",
            "بهيمه",
            "حيوان",
            "خنزير",
            "حقير",
            "سافل",
            "منحط",
            "واطي",
            "واطيه",
            "زباله",
            "قذر",
            "قذره",
            "نجس",
            "نجسه",
            "تافه",
            "غبي",
            "اهبل",
            "متخلف",
            "معتوه",
            "يلعن امك",
            "يلعن ابوك",
            "يلعن دينك",
            "يلعن ربك",
            "يلعن شرفك",
            "يلعن عرضك",
            "يلعن اختك",
            "العن امك",
            "العن ابوك",
            "العن دينك",
            "لعنة الله عليك",
            "الله يلعنك",
            "الله يلعن امك",
            "كس عرض",
            "يلعن كسمك",
            "ورع",
            "ممحون",
            "ممحونه",
            "هيجان",
            "هيجانه",
            "سالب",
            "لوطي",
            "مخنث",
            "مخانيث",
            "زق",
            "كل زق",
            "كول زق",
            "خرا",
            "خري",
            "خرا عليك",
            "كل خرا",
            "طز فيك",
            "تفو عليك",
            "تف عليك",
            "انقلع",
            "اذلف",
            "انطم",
            "اخرس",
            "سد حلقك",
            "كل تبن",
            "كول تبن",
            "ملعون",
            "ملعون الوالدين",
            "نغل",
            "ابن النغل",
            "قواد",
            "قواده",
            "كواد",
            "كواده",
            "زامل",
            "زوامل",
            "عطاي",
            "قحبة",
            "ولد القحبه",
            "بنت القحبه",
            "نمك",
            "تبا لك",
            "طبون",
            "طبون مك",
            "زبي",
            "نيك مك",
            "نيك موك",
            "ميبون",
            "ميبونه",
            "طحان",
            "طحانه",
            "عير",
            "عيري",
            "طيز",
            "مص عيري",
            "أير",
            "ايري",
            "ايري فيك",
            "خنيث",
            "خنيثه",
            "منيوك",
            "منايك",
            "جحش",
            "تيس",
            "طبل",
            "دعاره",
            "مومس",
            "فاسق",
            "كسمك",
            "شرمطه",
            "متناكين",
            "معرصه",
            "مخصي",
            "عرصه",
            "شاذ",
            "شواذ",
            "مشتهي",
            "مشتهيه",
            "سكس",
            "سكسي",
            "بورن",
            "اباحي",
            "اباحيه",
            "نيكني",
            "مصلي",
            "الحس",
            "لحس",
            "افشخك",
            "فشخ",
            "مفشوخ",
            "انيك اهلك",
            "كسم اهلك",
            "ابن المتناكه",
            "ابن المنيوكه",
            "ابن الخول",
            "يا ابن الكلب",
            "يا ابن الوسخه",
            "يا ابن الشرموطه",
            "يا ابن القحبه",
            "يا ابن العرص",
            "يا معرص",
            "يا متناك",
            "يا منيوك",
            "يا لبوه",
            "يا عاهر",
            "يا حقير",
            "يا سافل",
            "يا واطي",
            "يا زباله",
            "يا حيوان",
            "يا كلب",
            "يا حمار"
          ];          const addressedByNickname =
            normalizedNickname.length >= 2 && normalizedText.includes(normalizedNickname);
          const containsInsult = insultTerms.some((term) => normalizedText.includes(normalizeArabic(term)));
          if (addressedByNickname || containsInsult) {
            const kindReplies = [
              'مالك بيا يعرص ياللي بتتناك🖕🙂',
              'ابعد عندي علشان منكش اللي جابك😆🖕.',
              'عل كدا امك عارفه انك خول ف الشاتات كدا😏.',
              'مالك بيا ي خول ابعد عني علشان منكش اللي جابك😏',
              'كسم ابوك يبن العرص😏.',
              'هنيك اللي جابك.',
              '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹-𝑩𝑶𝑻 هينيككك😏.',
              'هركبك انت وامك😏🖕.',
              'كسم اللي جاب امك 😏🖕.',
              'خخخخخخ تع انيكك.',
              'مالك بيا ي ابن الاحبه.',
              'ايعد عني ي ابن اللبوه.',
              'تع مص زبي ي عرص😏🖕.',
              'ي ابن الشرموطه😏🖕.',
              'مش هتيجي انيكك🥺🥺.',
              'تع ي ابن اللبوه مص زبي.',
              'ي اللي بتتاخد 😏.',
              '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹-𝑩𝑶𝑻 آز؏آجــ عــل ڪوڪبو.',
              'لسسآني ڪآمنجــآ يعــزف سسم #.',
              'هخــليڪ تهلوسس ب آسسمي وتقول 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹-𝑩𝑶𝑻 ڪآن خــصمي.',
              'يدينمي ع البوت 😫😆.',
              'تتم خــتم ڪسسمڪ مشفش ؤش ڪسسمڪ في شآتي يهطل #.',
              'آنآ يبني بشتمڪ ؤآنآ مآسسڪ آلسسجــآره ؤآمڪ عــلي زبي #.',
              'يلآ يڪسسمڪ آنآ هخــليڪ تلحــسسهآ #.',
              'بؤسس رجــلي يلآ #.',
              'ڪسسم آمڪ ي آبن مرآتي🖕🏿🖕🏿',
              'لو فآڪر آني هزعــل عــل ڪسسمڪ ف خــد🍌🍌🍌🍌🍌🍌🍌🍌🍌🍌🍌.',
              'آسسڪت ي آبن آلعــرص.',
              'تعــآله آنيڪ آمڪ آللي بتترڪب مني ڪل مره🖕🏿.',
              'انتا شكلك يصعب ع ال كافره بتوع قريشش',
              'تمامك تتهان من زبي هههههههههههههههههه',
              'تعاله يا ابن ال متناكة',
              'انا فاجر او',
              'فاهم ياض يا ابن ال متناكه انت',
              'مستنيني اطلسم صح',
              'ال موعلم الـ مقاتل يا كسمك',
              '꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\n꧂ 🤤اركع يبن البووه🤤 ꧁\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nⓚⓞⓢⓜⓚ\nفــآشـــ᭄ـــخ گــســـ᭄ــمــگ\n༒\nفـآشـــ᭄ـــخ گــســـ᭄ــمـــگ\n༒\nفـآشـــ᭄ـــخ ـ گــســـ᭄ــمـــگ\n༒\nفـآشـــ᭄ــخ  گــســـ᭄ــمــــگ',
            ];
            const greetingReply = `أيوه أنا ${nickname} ❤️\nلعرض الأوامر اكتب .اوامر أو .menu`;
            const reply = containsInsult
              ? kindReplies[Math.floor(Math.random() * kindReplies.length)]
              : greetingReply;
            try {
              await sock.sendMessage(remoteJid, { text: reply });
            } catch (err) {
              writeSystemLog('warn', 'whatsapp-nickname', 'Failed to send personal nickname response.', {
                sessionId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
            continue;
          }
        }

        // Route native WhatsApp list selections into the same command executor used by typed commands.
        const menuSelection = resolveMenuSelectionForRouting(msg, text);
        if (menuSelection && !claimMenuSelection(sessionId, msg.key.id)) continue;
        if (menuSelection?.type === 'home') {
          await sendSectionsMenu(sock, remoteJid, msg, msg.pushName || undefined);
          await reactToMessage(sock, remoteJid, msg.key, '✅');
          continue;
        }
        if (menuSelection?.type === 'category_page') {
          await sendSectionsMenuWithPagination(sock, remoteJid, msg, msg.pushName || undefined, menuSelection.pageNumber);
          await reactToMessage(sock, remoteJid, msg.key, '✅');
          continue;
        }
        if (menuSelection?.type === 'section' || menuSelection?.type === 'section_page') {
          const sent = await sendSectionCommandsCard(
            sock,
            remoteJid,
            msg,
            menuSelection.sectionNumber,
            menuSelection.type === 'section_page' ? menuSelection.pageNumber : 1,
          );
          await reactToMessage(sock, remoteJid, msg.key, sent ? '✅' : '❌');
          continue;
        }
        if (menuSelection?.type === 'command') {
          text = '.' + menuSelection.commandName;
        }
        const unwrapped = unwrapMessageContent(msg.message as unknown as Record<string, unknown>);
        const hasImage = Boolean((unwrapped as { imageMessage?: unknown } | null)?.imageMessage);
        const isGroup = remoteJid.endsWith('@g.us');
        const rawSenderJid = msg.key.fromMe
          ? sock.user?.id || `${sessionNow.connected_phone || ''}@s.whatsapp.net`
          : isGroup
            ? msg.key.participant || remoteJid
            : remoteJid;
        const senderJid = rawSenderJid ? jidNormalizedUser(rawSenderJid) : rawSenderJid;
        const extractedFromJid = extractPhoneFromBaileysJid(senderJid);
        const senderPhone =
          (msg.key.fromMe && sessionNow.connected_phone)
            ? sessionNow.connected_phone
            : extractedFromJid || (msg.key.fromMe ? sessionNow.connected_phone || '' : '');

        // Enforce persistent WhatsApp group mutes: delete every new message from muted members.
        if (isGroup && !msg.key.fromMe && senderJid) {
          const muted = db.prepare(
            'SELECT 1 FROM whatsapp_group_mutes WHERE group_jid = ? AND member_jid = ?',
          ).get(remoteJid, senderJid);
          if (muted) {
            try {
              await sock.sendMessage(remoteJid, { delete: msg.key });
            } catch (err) {
              writeSystemLog('warn', 'whatsapp-mute', 'Failed to delete a muted member message; check bot admin permissions.', {
                sessionId,
                groupJid: remoteJid,
                memberJid: senderJid,
                error: err instanceof Error ? err.message : String(err),
              });
            }
            continue;
          }
        }

        const extContextInfo = (
          unwrapped?.extendedTextMessage as
            | { contextInfo?: { mentionedJid?: string[]; participant?: string } }
            | undefined
        )?.contextInfo ||
          (
            unwrapped?.imageMessage as
              | { contextInfo?: { mentionedJid?: string[]; participant?: string } }
              | undefined
          )?.contextInfo ||
          (
            unwrapped?.videoMessage as
              | { contextInfo?: { mentionedJid?: string[]; participant?: string } }
              | undefined
          )?.contextInfo;
        const mentionedJids = Array.isArray(extContextInfo?.mentionedJid) && extContextInfo.mentionedJid.length > 0
          ? extContextInfo.mentionedJid
          : extContextInfo?.participant
            ? [extContextInfo.participant]
            : [];
        const isAstickerQueueAlias = /^\.(asticker|صوت_استيكر|صوت_ستيك)(\s|$)/i.test(text);
        const isAudioStickerCmdText =
          isAstickerQueueAlias || /^\.(ملصق_صوتي|صوت_ملصق|audiosticker|s_audio)(\s|$)/i.test(text);
        const isStickerCmdText =
          isAudioStickerCmdText || /^\.(ملصق_متحرك|ملصق|sticker|s)(\s|$)/i.test(text);
        const isSpotifyCmdText = /^\.(سبورتيفاي|سبوتيفاي|سبوتفي|spotify)(\s|$)/i.test(text);
        const isSpotifySearchCmdText = /^\.سبورت_فاي(\s|$)/i.test(text);
        const isAiChatCmdText = /^\.(شات|gpt|ai-chat|chatgpt)(\s|$)/i.test(text);

        // Passive, privacy-safe group activity tracking (counters only — zero message content stored)
        if (isGroup && msg.key.id) {
          try {
            const isAnyMedia = Boolean(
              hasImage || unwrapped?.videoMessage || unwrapped?.audioMessage || unwrapped?.stickerMessage || unwrapped?.documentMessage,
            );
            recordGroupMessageActivity({
              groupJid: remoteJid,
              msgId: msg.key.id,
              memberId: senderJid || senderPhone || 'unknown',
              displayName: msg.pushName || '',
              isMedia: isAnyMedia,
            });
          } catch {
            // never disrupt message flow
          }
        }

        const awaitingUntil = awaitingProofUsers.get(sessionNow.user_id) ?? 0;
        const isProofUpload =
          hasImage &&
          !isGroup &&
          !isStickerCmdText &&
          (text.toLowerCase().startsWith('.vip') || text.includes('إثبات') || Date.now() < awaitingUntil);

        if (isProofUpload) {
          await reactToMessage(sock, remoteJid, msg.key, '⏳');
          try {
            const downloaded = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
            const saved = savePaymentProofBuffer(downloaded);
            const payment = createPaymentRequest({
              userId: sessionNow.user_id,
              proofFilename: saved.filename,
              proofMime: saved.mime,
              whatsappNumber: senderPhone || sessionNow.connected_phone,
              source: 'whatsapp',
            });
            awaitingProofUsers.delete(sessionNow.user_id);
            await notifyOwnerAboutPayment(payment.id);
            await sock.sendMessage(remoteJid, {
              text: `✅ تم استلام صورة إثبات الدفع بنجاح!\n🧾 رقم الطلب: ${payment.order_code}\n📌 الحالة: Pending Review (قيد مراجعة المطور)\nسيتم إشعارك فور موافقة المطور.`,
            });
            await reactToMessage(sock, remoteJid, msg.key, '✅');
          } catch (err) {
            await sock.sendMessage(remoteJid, {
              text: `❌ تعذر قبول صورة إثبات الدفع: ${err instanceof Error ? err.message : 'خطأ غير متوقع'}`,
            });
            await reactToMessage(sock, remoteJid, msg.key, '❌');
          }
          continue;
        }


        const installCommand = /^\.تنصيب(?:\s+(.+))?$/u.exec(text);
        if (installCommand && !msg.key.fromMe) {
          if (isGroup) {
            await sock.sendMessage(remoteJid, {
              text: '🔒 أمر .تنصيب متاح من المحادثة الخاصة مع البوت فقط. ابعتلي الأمر في الخاص.',
            });
            continue;
          }

          const detectedPhone = normalizePhone(senderPhone);
          const suppliedPhone = normalizePhone(installCommand[1]);
          if (!detectedPhone) {
            await sock.sendMessage(remoteJid, {
              text: '❌ مش قادر أتعرف على رقم واتساب الخاص بك تلقائياً. حفاظاً على أمان الحساب، لازم رقمك يظهر من اتصال واتساب نفسه؛ مش هقدر أربط رقم مكتوب يدوياً من غير تحقق.',
            });
            continue;
          }
          if (suppliedPhone && suppliedPhone !== detectedPhone) {
            await sock.sendMessage(remoteJid, {
              text: '❌ الرقم المكتوب مش مطابق لرقم الحساب اللي بعت الأمر. استخدم .تنصيب من رقمك الشخصي من غير كتابة رقم مختلف.',
            });
            continue;
          }

          // Do not create a second install when this WhatsApp number is already
          // connected to any active platform session, even under another user.
          const alreadyConnectedSession = db.prepare(
            `SELECT id FROM whatsapp_sessions
             WHERE connected_phone = ? AND status = 'connected'
             ORDER BY connected_at DESC
             LIMIT 1`,
          ).get(detectedPhone) as { id: string } | undefined;
          if (alreadyConnectedSession) {
            await sock.sendMessage(remoteJid, {
              text: '✅ رقمك مربوط بالفعل بجلسة واتساب على ROSSI & HITLAR، والجلسة متصلة حاليًا. مش محتاج تعمل تنصيب مرة تانية.',
            });
            continue;
          }

          const installLimit = consumeSlidingWindow({
            bucketKey: `whatsapp:install:${detectedPhone}`,
            limit: 2,
            windowMs: 10 * 60_000,
            scope: 'whatsapp_install',
            logOnBlock: true,
          });
          if (!installLimit.allowed) {
            await sock.sendMessage(remoteJid, {
              text: '⏳ طلبات التنصيب كثيرة من الرقم ده. استنى شوية وجرب تاني.',
            });
            continue;
          }

          const account = getOrCreateWhatsappInstallUser(detectedPhone);
          const existingInstall = db.prepare(
            `SELECT id, status FROM whatsapp_sessions
             WHERE user_id = ? AND (connected_phone = ? OR pairing_phone = ?)
               AND status != 'logged_out'
             LIMIT 1`,
          ).get(account.userId, detectedPhone, detectedPhone) as
            | { id: string; status: string }
            | undefined;
          if (existingInstall) {
            await sock.sendMessage(remoteJid, {
              text: existingInstall.status === 'connected'
                ? '✅ رقمك مربوط بالفعل على ROSSI & HITLAR. لو محتاج مساعدة اكتب .ربط_واتساب.'
                : '⏳ فيه طلب تنصيب سابق للرقم ده بالفعل. استنى كود الربط أو تواصل مع المطور لو الطلب متوقف.',
            });
            continue;
          }

          const created = createWhatsappSessionRecord({
            userId: account.userId,
            label: `تنصيب ${formatPhoneDisplay(detectedPhone)}`,
            linkMethod: 'pairing',
            pairingPhone: detectedPhone,
          });
          if (!created.ok) {
            await sock.sendMessage(remoteJid, { text: `❌ تعذر بدء التنصيب: ${created.message}` });
            continue;
          }

          await sock.sendMessage(remoteJid, {
            text: '⏳ تم تجهيز حسابك وإنشاء جلسة خاصة بيك. جاري طلب كود ربط واتساب، هيوصلك هنا في نفس المحادثة.',
          });
          try {
            await startWhatsappSocket(
              created.session.id,
              { linkMethod: 'pairing', pairingPhone: detectedPhone },
              { socket: sock, chatJid: remoteJid },
            );
          } catch (err) {
            const message = err instanceof Error ? err.message : 'تعذر تشغيل جلسة واتساب الجديدة.';
            db.prepare(
              `UPDATE whatsapp_sessions SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`,
            ).run(message.slice(0, 220), Date.now(), created.session.id);
            await sock.sendMessage(remoteJid, { text: `❌ فشل بدء التنصيب: ${message}` });
          }
          continue;
        }

        if (!text.startsWith('.') || !commandExecutor) continue;

        const cfgRow = db
          .prepare('SELECT bot_mode, auto_typing FROM session_settings WHERE session_id = ?')
          .get(sessionId) as { bot_mode: string; auto_typing: number } | undefined;

        if (cfgRow?.bot_mode === 'private' && !msg.key.fromMe && !isWhatsappOwnerPhone(senderPhone)) continue;

        await reactToMessage(sock, remoteJid, msg.key, '⏳');

        try {
          let isGroupAdmin = false;
          let isBotGroupAdmin = false;
          let groupParticipants: string[] = [];
          let groupAdminJids: string[] = [];
          let groupParticipantCount = 0;
          if (isGroup) {
            try {
              const meta = await sock.groupMetadata(remoteJid);
              groupParticipantCount = meta.participants.length;
              const senderPhoneDigits = normalizePhone(senderPhone);
               const participant = meta.participants.find((p) => {
                 const participantData = p as typeof p & { phoneNumber?: string; lid?: string };
                 const participantJids = [participantData.id, participantData.phoneNumber, participantData.lid]
                   .filter((value): value is string => typeof value === 'string' && value.length > 0);
                 return participantJids.some((jid) => {
                   const normalizedJid = jidNormalizedUser(jid);
                   const participantPhone = normalizePhone(extractPhoneFromBaileysJid(normalizedJid));
                   return normalizedJid === senderJid ||
                     Boolean(senderPhoneDigits && participantPhone && participantPhone === senderPhoneDigits);
                 });
               });
              isGroupAdmin = Boolean(participant?.admin);
              const botUser = sock.user as (typeof sock.user & { lid?: string; phoneNumber?: string }) | undefined;
              const botJid = botUser?.id ? jidNormalizedUser(botUser.id) : '';
              const botIds = new Set(
                [botUser?.id, botUser?.lid, botUser?.phoneNumber]
                  .filter((value): value is string => typeof value === 'string' && value.length > 0)
                  .map((value) => jidNormalizedUser(value)),
              );
              const botPhoneDigits = normalizePhone(
                extractPhoneFromBaileysJid(botJid) || botUser?.phoneNumber || '',
              );
              const botParticipant = meta.participants.find((p) => {
                const participantData = p as typeof p & { phoneNumber?: string; lid?: string };
                const participantIds = [participantData.id, participantData.phoneNumber, participantData.lid]
                  .filter((value): value is string => typeof value === 'string' && value.length > 0);
                return participantIds.some((jid) => {
                  const normalized = jidNormalizedUser(jid);
                  const phone = normalizePhone(extractPhoneFromBaileysJid(normalized) || jid);
                  return botIds.has(normalized) ||
                    Boolean(botPhoneDigits && phone && phone === botPhoneDigits);
                });
              });
              isBotGroupAdmin = Boolean(botParticipant?.admin);
              groupParticipants = meta.participants
                .map((p) => jidNormalizedUser(p.id))
                .filter((jid) => Boolean(jid) && !botIds.has(jid));
              groupAdminJids = meta.participants
                .filter((p) => Boolean(p.admin))
                .map((p) => jidNormalizedUser(p.id))
                .filter((jid) => Boolean(jid));
            } catch {
              isGroupAdmin = false;
              isBotGroupAdmin = false;
            }
          }

          if (cfgRow?.auto_typing) {
            try {
              await sock.sendPresenceUpdate('composing', remoteJid);
            } catch {
              // ignore
            }
          }

          const audioStickerTarget = isAudioStickerCmdText ? extractAudioStickerMediaTarget(msg) : null;
          const mediaTarget = !isAudioStickerCmdText && isStickerCmdText ? extractStickerMediaTarget(msg) : null;

          const result = await commandExecutor({
            userId: sessionNow.user_id,
            sessionId: sessionNow.id,
            text,
            quotedText: (() => {
              const quoted = extractReplyContext(msg.message)?.quotedMessage as Record<string, any> | null | undefined;
              if (!quoted) return undefined;
              const content = normalizeMessageContent(quoted as any) as Record<string, any> | null;
              const source = content || quoted;
              return String(source.conversation || source.extendedTextMessage?.text || source.imageMessage?.caption || source.videoMessage?.caption || source.documentMessage?.caption || "").slice(0, 20001) || undefined;
            })(),
            senderPhone,
            senderJid,
            senderName: msg.pushName || undefined,
            mentionedJids,
            groupParticipants,
            groupAdminJids,
            groupParticipantCount,
            chatJid: remoteJid,
            isGroup,
            isGroupAdmin,
            isBotGroupAdmin,
            isFromMe: Boolean(msg.key.fromMe),
            hasMedia: Boolean(audioStickerTarget || mediaTarget),
            mediaType: audioStickerTarget ? audioStickerTarget.mediaType : mediaTarget?.mediaType,
            mediaDurationSeconds: audioStickerTarget
              ? audioStickerTarget.seconds
              : (mediaTarget?.seconds ?? null),
            channel: 'whatsapp',
          });

          if (result.allowed && result.commandName === 'ثيم') {
            try {
              const currentContent = unwrapThemeMessageContent(msg.message);
              const replyContext = extractReplyContext(msg.message) as Record<string, any> | null;
              const quotedContent = unwrapThemeMessageContent(replyContext?.quotedMessage);
              const imageMessage = currentContent?.imageMessage || quotedContent?.imageMessage;
              if (!imageMessage) {
                throw new Error('رد على صورة بالأمر .ثيم، أو ابعت الصورة واكتب .ثيم في وصفها.');
              }

              const originalImage = await downloadThemeImageBuffer(imageMessage);
              const wallpaperImage = await sharp(originalImage, { failOn: 'none' })
                .rotate()
                .resize(1080, 2340, { fit: 'cover' })
                .jpeg({ quality: 88, mozjpeg: true })
                .toBuffer();

              await sock.sendMessage(remoteJid, {
                chatTheme: {
                  wallpaper: {
                    type: 'custom',
                    image: wallpaperImage,
                    dim: 0.15,
                  },
                },
              } as any);
              await sock.sendMessage(remoteJid, {
                text: '🎨 تم إرسال طلب تعيين الصورة كخلفية للمحادثة. تطبيقها يعتمد على دعم إصدار واتساب وإعدادات صلاحيات الجروب.',
              }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              const detail = err instanceof Error ? err.message : 'تعذر تطبيق الخلفية.';
              await sock.sendMessage(remoteJid, { text: `❌ فشل تطبيق الثيم: ${detail}` }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && result.commandName === 'اسرق_الحالة') {
            try {
              const messageContent = normalizeMessageContent(msg.message) || msg.message || {};
              const contextInfo =
                messageContent.extendedTextMessage?.contextInfo ||
                messageContent.imageMessage?.contextInfo ||
                messageContent.videoMessage?.contextInfo ||
                messageContent.audioMessage?.contextInfo ||
                {};
              if (!contextInfo.quotedMessage || !contextInfo.stanzaId) {
                throw new Error('رد على الحالة نفسها أولاً ثم اكتب .تنزيل_الاستوري.');
              }

              const statusKey = {
                remoteJid: contextInfo.remoteJid || 'status@broadcast',
                fromMe: false,
                id: contextInfo.stanzaId,
                ...(contextInfo.participant ? { participant: contextInfo.participant } : {}),
              };

              // Prefer the original status event from our short-lived cache because
              // WhatsApp may send a reduced quotedMessage without media URL/directPath.
              let quotedMessage =
                getStoredWAMessage(sessionId, statusKey) || contextInfo.quotedMessage;

              // Normalize Baileys wrappers before looking for the actual media node.
              quotedMessage =
                normalizeMessageContent(quotedMessage as proto.IMessage) || quotedMessage;
              while (quotedMessage) {
                const nested =
                  quotedMessage.ephemeralMessage?.message ||
                  quotedMessage.viewOnceMessage?.message ||
                  quotedMessage.viewOnceMessageV2?.message ||
                  quotedMessage.viewOnceMessageV2Extension?.message ||
                  quotedMessage.documentWithCaptionMessage?.message;
                if (!nested) break;
                quotedMessage = normalizeMessageContent(nested) || nested;
              }
              const textContent =
                quotedMessage.conversation ||
                quotedMessage.extendedTextMessage?.text ||
                quotedMessage.imageMessage?.caption ||
                quotedMessage.videoMessage?.caption ||
                '';

              if (quotedMessage.imageMessage || quotedMessage.videoMessage || quotedMessage.audioMessage) {
                const mediaNode =
                  quotedMessage.imageMessage || quotedMessage.videoMessage || quotedMessage.audioMessage;
                if (!mediaNode || (!mediaNode.url && !mediaNode.directPath && !getStoredWAMediaBuffer(sessionId, statusKey))) {
                  throw new Error('واتساب لم يرسل بيانات تنزيل الميديا مع الحالة. جرّب الرد على الحالة مباشرة ثم أعد الأمر.');
                }
                const statusMessage = {
                  key: statusKey,
                  message: quotedMessage,
                } as proto.IWebMessageInfo;
                const buffer = getStoredWAMediaBuffer(sessionId, statusKey) || await downloadMediaMessage(
                  statusMessage as any,
                  'buffer',
                  {},
                  { logger, reuploadRequest: (message) => sock.updateMediaMessage(message) },
                );
                const caption = textContent ? `📥 *حالة محفوظة*\n${textContent}` : '📥 *حالة محفوظة*';
                if (quotedMessage.imageMessage) {
                  await sock.sendMessage(remoteJid, { image: buffer, caption }, { quoted: msg });
                } else if (quotedMessage.videoMessage) {
                  await sock.sendMessage(remoteJid, { video: buffer, caption }, { quoted: msg });
                } else {
                  await sock.sendMessage(remoteJid, {
                    audio: buffer,
                    mimetype: quotedMessage.audioMessage?.mimetype || 'audio/ogg; codecs=opus',
                    ptt: Boolean(quotedMessage.audioMessage?.ptt),
                  }, { quoted: msg });
                }
              } else if (textContent) {
                await sock.sendMessage(remoteJid, { text: `📥 *حالة محفوظة*\n${textContent}` }, { quoted: msg });
              } else {
                throw new Error('نوع الحالة ده غير مدعوم.');
              }
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              await sock.sendMessage(
                remoteJid,
                { text: `❌ تعذر حفظ الحالة: ${err instanceof Error ? err.message : 'خطأ غير معروف'}` },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && (result.commandName === 'حذر' || result.commandName === 'انذار') && result.kickTargetJid) {
            const targetJid = result.kickTargetJid;
            try {
              await sock.groupParticipantsUpdate(remoteJid, [targetJid], 'remove');
              const tag = `@${targetJid.split('@')[0].split(':')[0]}`;
              await sock.sendMessage(remoteJid, {
                text: `🚫 تم طرد ${tag} تلقائيًا بعد وصوله إلى 3 تحذيرات.\nيمكن للمشرف استخدام .الغا_التحذيرات @العضو لمسح سجل التحذيرات إذا عاد للمجموعة.`,
                mentions: [targetJid],
              }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              const detail = err instanceof Error ? err.message : 'تعذر تنفيذ الطرد';
              await sock.sendMessage(remoteJid, {
                text: `❌ وصل العضو إلى 3 تحذيرات لكن فشل الطرد. تأكد من صلاحيات البوت.\nالتفاصيل: ${detail.slice(0, 160)}`,
                mentions: [targetJid],
              }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && result.whatsappAction) {
            const action = result.whatsappAction;
            try {
              if (action.type === 'anti_delete') {
                const normalizedSenderJid = jidNormalizedUser(senderJid).replace(/:\d+(?=@)/, '');
                if (!normalizedSenderJid.endsWith('@s.whatsapp.net')) {
                  throw new Error('تعذر تحديد رقم واتساب الخاص بك.');
                }
                const mode = (action.text || 'تشغيل').trim();
                const lookup = db.prepare(
                  'SELECT 1 FROM whatsapp_anti_delete_subscriptions WHERE session_id = ? AND group_jid = ? AND user_jid = ?',
                );
                if (/^(ايقاف|إيقاف|off)$/i.test(mode)) {
                  db.prepare(
                    'DELETE FROM whatsapp_anti_delete_subscriptions WHERE session_id = ? AND group_jid = ? AND user_jid = ?',
                  ).run(sessionId, remoteJid, normalizedSenderJid);
                  await sock.sendMessage(remoteJid, { text: '🔕 تم إيقاف استرجاع الرسائل المحذوفة ليك في الجروب ده.' }, { quoted: msg });
                } else if (/^(حالة|status)$/i.test(mode)) {
                  const active = Boolean(lookup.get(sessionId, remoteJid, normalizedSenderJid));
                  await sock.sendMessage(remoteJid, {
                    text: active ? '🟢 استرجاع الرسائل المحذوفة مفعّل ليك في الجروب ده.' : '🔴 استرجاع الرسائل المحذوفة مش مفعّل ليك في الجروب ده.',
                  }, { quoted: msg });
                } else {
                  db.prepare(
                    'INSERT OR IGNORE INTO whatsapp_anti_delete_subscriptions (session_id, group_jid, user_jid, created_at) VALUES (?, ?, ?, ?)',
                  ).run(sessionId, remoteJid, normalizedSenderJid, Date.now());
                  await sock.sendMessage(remoteJid, {
                    text: '✅ تم تفعيل استرجاع الرسائل المحذوفة ليك في الجروب ده. أي رسالة جديدة تتحذف هنا هتوصلك على الخاص طالما البوت شغال والرسالة اتحفظت في ذاكرته.',
                  }, { quoted: msg });
                }
              } else if (action.type === 'tagall') {
                const targets = action.targetJids || [];
                const chunks: string[][] = [];
                for (let i = 0; i < targets.length; i += 80) chunks.push(targets.slice(i, i + 80));
                for (let i = 0; i < chunks.length; i++) {
                  const batch = chunks[i];
                  const tags = batch.map((jid) => '@' + jid.split('@')[0].split(':')[0]).join(' ');
                  await sock.sendMessage(remoteJid, {
                    text: (chunks.length > 1 ? `📢 ${action.text || 'منشن جماعي'} (${i + 1}/${chunks.length})\n` : `📢 ${action.text || 'منشن جماعي'}\n`) + tags,
                    mentions: batch,
                  }, { quoted: msg });
                }
              } else if (action.type === 'remove' || action.type === 'promote' || action.type === 'demote') {
                if (!action.targetJids?.length) throw new Error('لم يتم تحديد عضو صالح.');
                const operation = action.type === 'remove' ? 'remove' : action.type;
                await sock.groupParticipantsUpdate(remoteJid, action.targetJids, operation);
                await sock.sendMessage(remoteJid, { text: action.type === 'remove' ? '✅ تمت إزالة العضو من المجموعة.' : '✅ تم تحديث صلاحيات العضو.' }, { quoted: msg });
              } else if (action.type === 'lock' || action.type === 'unlock') {
                await sock.groupSettingUpdate(remoteJid, action.type === 'lock' ? 'announcement' : 'not_announcement');
                await sock.sendMessage(remoteJid, { text: action.type === 'lock' ? '🔒 تم قفل المجموعة أمام الأعضاء.' : '🔓 تم فتح المجموعة أمام الأعضاء.' }, { quoted: msg });
              } else if (action.type === 'subject') {
                await sock.groupUpdateSubject(remoteJid, action.text || '');
                await sock.sendMessage(remoteJid, { text: '✅ تم تغيير اسم المجموعة.' }, { quoted: msg });
              } else if (action.type === 'description') {
                await sock.groupUpdateDescription(remoteJid, action.text || '');
                await sock.sendMessage(remoteJid, { text: '✅ تم تحديث وصف المجموعة بنجاح.' }, { quoted: msg });
              } else if (action.type === 'brand') {
                await sock.groupUpdateSubject(remoteJid, action.text || '𓆩 rossi&hitar 𓆪');
                await sock.groupUpdateDescription(remoteJid, action.description || 'مجموعة ROSSI & HITLAR');
                if (action.firstMessage) {
                  await sock.sendMessage(remoteJid, { text: action.firstMessage });
                }
                if (action.secondMessage) {
                  await sock.sendMessage(remoteJid, { text: action.secondMessage });
                }
              } else if (action.type === 'poll') {
                const values = (action.options || []).filter((value) => value.trim()).slice(0, 12);
                if (!action.text?.trim() || values.length < 2) {
                  throw new Error('التصويت يحتاج سؤالًا وخيارين على الأقل.');
                }
                await sock.sendMessage(remoteJid, {
                  poll: {
                    name: action.text.trim().slice(0, 250),
                    values: values.map((value) => value.slice(0, 100)),
                    selectableCount: 1,
                  },
                }, { quoted: msg });
              } else if (action.type === 'invite') {
                const code = await sock.groupInviteCode(remoteJid);
                if (!code) throw new Error('واتساب لم يرجع رابط دعوة للمجموعة.');
                await sock.sendMessage(remoteJid, { text: `🔗 رابط دعوة المجموعة:\nhttps://chat.whatsapp.com/${code}` }, { quoted: msg });
              }
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              const detail = err instanceof Error ? err.message : 'تعذر تنفيذ العملية';
              await sock.sendMessage(remoteJid, { text: `❌ فشل تنفيذ الأمر: ${detail.slice(0, 180)}` }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && result.groupAdminAction) {
            try {
              if (result.groupAdminAction === 'demote_all') {
                const meta = await sock.groupMetadata(remoteJid);
                const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id).replace(/:\\d+(?=@)/, '') : '';
                const senderNorm = senderJid.replace(/:\\d+(?=@)/, '');
                const targets = meta.participants
                  .filter((participant) => participant.admin === 'admin')
                  .map((participant) => jidNormalizedUser(participant.id).replace(/:\\d+(?=@)/, ''))
                  .filter((jid) => jid && jid !== botJid && jid !== senderNorm);
                if (!targets.length) {
                  await sock.sendMessage(remoteJid, { text: 'ℹ️ مفيش مشرفين آخرين أقدر أنزلهم. تم استثناء البوت ومنفذ الأمر.' }, { quoted: msg });
                } else {
                  await sock.groupParticipantsUpdate(remoteJid, targets, 'demote');
                  await sock.sendMessage(remoteJid, { text: `✅ تم إزالة الإشراف عن ${targets.length} مشرف/مشرفين. تم استثناء البوت ومنفذ الأمر.` }, { quoted: msg });
                }
              } else {
                const targetJid = mentionedJids[0]?.replace(/:\\d+(?=@)/, '');
                if (!targetJid) throw new Error('منشن العضو أو رد على رسالته.');
                const action = result.groupAdminAction === 'promote' ? 'promote' : 'demote';
                await sock.groupParticipantsUpdate(remoteJid, [targetJid], action);
                const tag = `@${targetJid.split('@')[0].split(':')[0]}`;
                await sock.sendMessage(remoteJid, {
                  text: action === 'promote' ? `✅ تم رفع ${tag} إلى مشرف بنجاح.` : `✅ تم تنزيل ${tag} من الإشراف وأصبح عضوًا عاديًا.`,
                  mentions: [targetJid],
                }, { quoted: msg });
              }
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              const detail = err instanceof Error ? err.message : 'تعذر تغيير صلاحيات المشرف';
              await sock.sendMessage(remoteJid, { text: `❌ فشل تنفيذ أمر الإشراف. تأكد من صلاحيات البوت وأن العضو قابل لتغيير رتبته.\nالتفاصيل: ${detail.slice(0, 180)}` }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && result.commandName === 'تعاله' && result.profilePhotoTargetJid) {
            try {
              const targetJid = jidNormalizedUser(result.profilePhotoTargetJid);
              const photoUrl = await sock.profilePictureUrl(targetJid, 'image');
              if (!photoUrl) throw new Error('لا توجد صورة بروفايل متاحة لهذا العضو.');
              await sock.sendMessage(
                remoteJid,
                {
                  image: { url: photoUrl },
                  caption: `📸 صورة البروفايل لـ @${targetJid.split('@')[0].split(':')[0]}\n— ROSSI & HITLAR`,
                  mentions: [targetJid],
                },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              const detail = err instanceof Error ? err.message : 'تعذر جلب الصورة';
              await sock.sendMessage(remoteJid, { text: `❌ ${detail.includes('404') ? 'لا توجد صورة بروفايل متاحة لهذا العضو.' : detail}` }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && result.commandName === 'طرد') {
            const targetJid = mentionedJids[0]?.replace(/:\\d+(?=@)/, '');
            if (!targetJid) {
              await sock.sendMessage(remoteJid, { text: '⚠️ منشن العضو أو رد على رسالته لطرده.' }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
              continue;
            }
            const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id).replace(/:\\d+(?=@)/, '') : '';
            if (targetJid === botJid) {
              await sock.sendMessage(remoteJid, { text: '⚠️ لا يمكن طرد البوت من المجموعة.' }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
              continue;
            }
            try {
              await sock.groupParticipantsUpdate(remoteJid, [targetJid], 'remove');
              const targetTag = `@${targetJid.split('@')[0].split(':')[0]}`;
              await sock.sendMessage(
                remoteJid,
                { text: `✅ تم طرد ${targetTag} من المجموعة بنجاح.`, mentions: [targetJid] },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              const detail = err instanceof Error ? err.message : 'تعذر تنفيذ الطرد';
              await sock.sendMessage(
                remoteJid,
                { text: `❌ فشل طرد العضو. تأكد أن البوت مشرف وأن لديه صلاحية إزالة الأعضاء.\nالتفاصيل: ${detail.slice(0, 180)}` },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (text.trim().toLowerCase() === '.vip' && !isGroup) {
            markUserAwaitingWhatsappProof(sessionNow.user_id);
          }

          if (audioStickerTarget && result.allowed && result.commandName === 'ملصق_صوتي') {
            if (!canCarryStickerSound(remoteJid)) {
              await sock.sendMessage(
                remoteJid,
                {
                  text: `⚠️ *${AUDIO_STICKER_BRAND}*\nواتساب لا يدعم إرسال الملصقات الصوتية داخل القنوات أو الحالات أو دردشات البوتات.`,
                },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, '❌');
              continue;
            }

            const ownerUser = syncUserExpiry(sessionNow.user_id);
            const ownerFlag = isStickerOwner({
              userRole: ownerUser?.role ?? 'client',
              senderPhone,
              isFromMe: Boolean(msg.key.fromMe),
              channel: 'whatsapp',
            });
            const pendingKey = buildPendingAudioStickerKey(sessionId, remoteJid, senderJid);

            try {
              const [downloadedVisual, downloadedAudio] = await Promise.all([
                audioStickerTarget.visualTarget
                  ? (downloadMediaMessage(audioStickerTarget.visualTarget, 'buffer', {}) as Promise<Buffer>)
                  : Promise.resolve(null),
                audioStickerTarget.audioTarget
                  ? (downloadMediaMessage(audioStickerTarget.audioTarget, 'buffer', {}) as Promise<Buffer>)
                  : Promise.resolve(null),
              ]);

              // Case A: User replied to a regular sticker
              if (audioStickerTarget.visualType === 'sticker' && downloadedVisual) {
                const pending = getPendingAudioSticker(pendingKey);
                if (!pending?.audioBuffer) {
                  setPendingAudioSticker(pendingKey, {
                    visualBuffer: downloadedVisual,
                    visualType: 'sticker',
                    isAnimated: detectAnimatedWebp(downloadedVisual),
                  });
                  await sock.sendMessage(
                    remoteJid,
                    {
                      text: [
                        `✅ *${AUDIO_STICKER_BRAND}*`,
                        'تم حفظ الاستيكر الأصلي بنجاح.',
                        '🎵 الآن رد على رسالة صوتية/فويس أو فيديو بـ *.asticker* خلال 3 دقائق لدمج الصوت داخل هذا الاستيكر.',
                      ].join('\n'),
                    },
                    { quoted: msg },
                  );
                  await reactToMessage(sock, remoteJid, msg.key, '⏳');
                  continue;
                }

                const conv = await convertMediaToAudioSticker({
                  visualBuffer: downloadedVisual,
                  visualType: 'sticker',
                  audioBuffer: pending.audioBuffer,
                  isOwner: ownerFlag,
                  hintedDurationSeconds: pending.audioDurationSeconds ?? null,
                  trimToMaxSeconds: true,
                  maxDurationOverrideSeconds: AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
                });
                clearPendingAudioSticker(pendingKey);
                if (!conv.ok || !conv.soundBuffer) {
                  await sock.sendMessage(
                    remoteJid,
                    {
                      text: !conv.ok
                        ? conv.message
                        : `❌ *${AUDIO_STICKER_BRAND}*\nتعذر دمج الصوت داخل الاستيكر.`,
                    },
                    { quoted: msg },
                  );
                  await reactToMessage(sock, remoteJid, msg.key, '❌');
                  continue;
                }

                await sock.sendMessage(
                  remoteJid,
                  {
                    sticker: conv.webpBuffer,
                    isAnimated: conv.isAnimated,
                    sound: conv.soundBuffer,
                  },
                  { quoted: msg },
                );
                await reactToMessage(sock, remoteJid, msg.key, '✅');
                if (conv.trimmed) {
                  await sock.sendMessage(
                    remoteJid,
                    {
                      text: `ℹ️ *${AUDIO_STICKER_BRAND}*\nتم دمج أول 30 ثانية من الصوت داخل الاستيكر حسب قيود واتساب.`,
                    },
                    { quoted: msg },
                  );
                }
                continue;
              }

              // Case B: User replied to an audio/voice note without a direct visual attached
              if (audioStickerTarget.visualType === 'none' && downloadedAudio) {
                const pending = getPendingAudioSticker(pendingKey);
                if (pending?.visualBuffer && (pending.visualType === 'sticker' || pending.visualType === 'image')) {
                  const conv = await convertMediaToAudioSticker({
                    visualBuffer: pending.visualBuffer,
                    visualType: pending.visualType,
                    audioBuffer: downloadedAudio,
                    isOwner: ownerFlag,
                    hintedDurationSeconds: audioStickerTarget.seconds,
                    trimToMaxSeconds: true,
                    maxDurationOverrideSeconds: AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
                  });
                  clearPendingAudioSticker(pendingKey);
                  if (!conv.ok || !conv.soundBuffer) {
                    await sock.sendMessage(
                      remoteJid,
                      {
                        text: !conv.ok
                          ? conv.message
                          : `❌ *${AUDIO_STICKER_BRAND}*\nتعذر دمج الصوت داخل الاستيكر.`,
                      },
                      { quoted: msg },
                    );
                    await reactToMessage(sock, remoteJid, msg.key, '❌');
                    continue;
                  }

                  await sock.sendMessage(
                    remoteJid,
                    {
                      sticker: conv.webpBuffer,
                      isAnimated: conv.isAnimated,
                      sound: conv.soundBuffer,
                    },
                    { quoted: msg },
                  );
                  await reactToMessage(sock, remoteJid, msg.key, '✅');
                  if (conv.trimmed) {
                    await sock.sendMessage(
                      remoteJid,
                      {
                        text: `ℹ️ *${AUDIO_STICKER_BRAND}*\nتم دمج أول 30 ثانية من الصوت داخل الاستيكر حسب قيود واتساب.`,
                      },
                      { quoted: msg },
                    );
                  }
                  continue;
                }

                if (isAstickerQueueAlias) {
                  setPendingAudioSticker(pendingKey, {
                    audioBuffer: downloadedAudio,
                    audioDurationSeconds: audioStickerTarget.seconds,
                  });
                  await sock.sendMessage(
                    remoteJid,
                    {
                      text: [
                        `✅ *${AUDIO_STICKER_BRAND}*`,
                        'تم حفظ الصوت بنجاح.',
                        '🧩 الآن رد على الاستيكر المطلوب بـ *.asticker* خلال 3 دقائق لدمج الصوت داخله (أو استخدم *.ملصق_صوتي* لإنشاء استيكر موجي فوراً).',
                      ].join('\n'),
                    },
                    { quoted: msg },
                  );
                  await reactToMessage(sock, remoteJid, msg.key, '⏳');
                  continue;
                }
              }

              // Case C: Direct video (captioned/replied), image+audio, or direct .ملصق_صوتي waveform
              const conv = await convertMediaToAudioSticker({
                visualBuffer: downloadedVisual,
                visualType: audioStickerTarget.visualType,
                audioBuffer: downloadedAudio,
                isOwner: ownerFlag,
                hintedDurationSeconds: audioStickerTarget.seconds,
                allowSilentVideoFallback: true,
                trimToMaxSeconds: true,
                maxDurationOverrideSeconds: AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
              });
              if (!conv.ok) {
                await sock.sendMessage(remoteJid, { text: conv.message }, { quoted: msg });
                await reactToMessage(sock, remoteJid, msg.key, '❌');
                continue;
              }

              if (conv.hasEmbeddedSound) {
                await sock.sendMessage(
                  remoteJid,
                  {
                    sticker: conv.webpBuffer,
                    isAnimated: conv.isAnimated,
                    sound: conv.soundBuffer,
                  },
                  { quoted: msg },
                );
                await reactToMessage(sock, remoteJid, msg.key, '✅');
                if (conv.trimmed) {
                  await sock.sendMessage(
                    remoteJid,
                    {
                      text: `ℹ️ *${AUDIO_STICKER_BRAND}*\nالمقطع أطول من 30 ثانية — تم استخدام أول 30 ثانية فقط ودمج الصوت داخل الاستيكر بنجاح.`,
                    },
                    { quoted: msg },
                  );
                }
              } else {
                // Silent video fallback: animated sticker without audio (never claim audio was merged)
                await sock.sendMessage(
                  remoteJid,
                  {
                    sticker: conv.webpBuffer,
                    isAnimated: conv.isAnimated,
                  },
                  { quoted: msg },
                );
                await sock.sendMessage(
                  remoteJid,
                  {
                    text: conv.trimmed
                      ? `ℹ️ *${AUDIO_STICKER_BRAND}*\nالفيديو لا يحتوي على صوت — تم إنشاء استيكر متحرك عادي من أول 30 ثانية دون صوت.`
                      : `ℹ️ *${AUDIO_STICKER_BRAND}*\nالفيديو لا يحتوي على صوت — تم إنشاء استيكر متحرك عادي دون صوت.`,
                  },
                  { quoted: msg },
                );
                await reactToMessage(sock, remoteJid, msg.key, '✅');
              }
            } catch (err) {
              await sock.sendMessage(
                remoteJid,
                {
                  text: `❌ *${AUDIO_STICKER_BRAND}*\nتعذر إنشاء الملصق الصوتي: ${err instanceof Error ? err.message : 'خطأ غير متوقع'}`,
                },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (
            mediaTarget &&
            result.allowed &&
            (result.commandName === 'ملصق' || result.commandName === 'ملصق_متحرك')
          ) {
            const ownerUser = syncUserExpiry(sessionNow.user_id);
            const ownerFlag = isStickerOwner({
              userRole: ownerUser?.role ?? 'client',
              senderPhone,
              isFromMe: Boolean(msg.key.fromMe),
              channel: 'whatsapp',
            });
            try {
              const downloaded = (await downloadMediaMessage(mediaTarget.downloadTarget, 'buffer', {})) as Buffer;
              const conv = await convertMediaToWhatsAppSticker({
                buffer: downloaded,
                mediaType: mediaTarget.mediaType,
                isOwner: ownerFlag,
                hintedDurationSeconds: mediaTarget.seconds,
              });
              if (!conv.ok) {
                await sock.sendMessage(remoteJid, { text: conv.message }, { quoted: msg });
                await reactToMessage(sock, remoteJid, msg.key, '❌');
              } else {
                await sock.sendMessage(remoteJid, { sticker: conv.webpBuffer }, { quoted: msg });
                await reactToMessage(sock, remoteJid, msg.key, '✅');
              }
            } catch (err) {
              await sock.sendMessage(
                remoteJid,
                {
                  text: `❌ تعذر تحويل الميديا إلى ملصق: ${err instanceof Error ? err.message : 'خطأ غير متوقع'}`,
                },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && isGroup && result.commandName === 'مراقبة') {
            try {
              const meta = await sock.groupMetadata(remoteJid).catch(() => null);
              const groupLabel = meta?.subject || 'الجروب';
              const radar = getGroupRadarReport(remoteJid, groupLabel);
              const poster = await renderRadarPosterPng({
                groupLabel,
                todayMessages: radar.todayMessages,
                yesterdayMessages: radar.yesterdayMessages,
                weekMessages: radar.weekMessages,
                prevWeekMessages: radar.prevWeekMessages,
                mediaMessages: radar.mediaMessages,
                peakHourLabel: radar.peakHourLabel,
                topMembers: radar.topMembers,
              });
              await sock.sendMessage(remoteJid, { image: poster, caption: radar.textReport }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch {
              await sock.sendMessage(remoteJid, { text: result.reply || 'تعذر إنشاء صورة التقرير.' }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            }
            continue;
          }

          if (result.allowed && isGroup && result.commandName === 'مطلوب') {
            try {
              let targetJid = mentionedJids[0] || '';
              let targetName = text.replace(/^\S+\s*/, '').replace(/@\S+/g, '').trim();
              if (!targetJid) {
                const meta = await sock.groupMetadata(remoteJid).catch(() => null);
                const botJidNorm = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
                const senderNorm = jidNormalizedUser(senderJid || '');
                const pool = (meta?.participants || []).filter((p) => {
                  const pNorm = jidNormalizedUser(p.id);
                  return pNorm !== botJidNorm && pNorm !== senderNorm;
                });
                if (pool.length > 0) {
                  const pick = pool[Math.floor(Math.random() * pool.length)];
                  targetJid = pick.id;
                  targetName = targetName || pick.id.split('@')[0];
                } else {
                  targetJid = senderJid;
                  targetName = targetName || msg.pushName || senderJid.split('@')[0];
                }
              } else {
                targetName = targetName || targetJid.split('@')[0];
              }
              const avatarUrl = await sock.profilePictureUrl(targetJid, 'image').catch(() => null);
              const data = buildWantedPosterData({ targetName, targetId: targetJid });
              const png = await renderWantedPosterPng({
                memberName: data.memberName,
                caseNumber: data.caseNumber,
                bountyLabel: data.bountyLabel,
                chargeLabel: data.chargeLabel,
                avatarUrl,
              });
              await sock.sendMessage(remoteJid, { image: png, caption: data.caption, mentions: [targetJid] }, { quoted: msg });
              if (!isWhatsappOwnerPhone(senderPhone)) commitQuotaConsumption(sessionNow.user_id, 'command');
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              await sock.sendMessage(remoteJid, { text: `❌ تعذر تصميم البوستر: ${err instanceof Error ? err.message : 'خطأ غير متوقع'}` }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && isGroup && result.commandName === 'مافيا') {
            const mSpace = text.search(/\s/);
            const mArgs = mSpace === -1 ? '' : text.slice(mSpace + 1).trim();
            const mRes = handleMafiaCommand({
              groupJid: remoteJid,
              senderId: senderJid,
              senderName: msg.pushName || senderJid.split('@')[0],
              argsText: mArgs,
              mentionedId: mentionedJids[0] ?? null,
            });
            if (mRes.privateMessages?.length) {
              for (const pm of mRes.privateMessages) {
                try {
                  await sock.sendMessage(`${pm.memberId}@s.whatsapp.net`, { text: pm.text });
                } catch {
                  // ignore DM delivery failure if user privacy blocks bot
                }
              }
            }
            await sock.sendMessage(remoteJid, { text: mRes.reply }, { quoted: msg });
            if (mRes.ok && !isWhatsappOwnerPhone(senderPhone)) commitQuotaConsumption(sessionNow.user_id, 'command');
            await reactToMessage(sock, remoteJid, msg.key, mRes.ok ? '✅' : '❌');
            continue;
          }

          if (result.allowed && result.commandName === 'ملف') {
            try {
              const targetJid = mentionedJids[0] || senderJid || '';
              const targetName = mentionedJids[0]
                ? text.replace(/^\S+\s*/, '').replace(/@\S+/g, '').trim() || targetJid.split('@')[0]
                : msg.pushName || targetJid.split('@')[0];
              const avatarUrl = await sock.profilePictureUrl(targetJid, 'image').catch(() => null);
              const prof = getMemberProfileData({
                groupJid: isGroup ? remoteJid : `dm:${sessionNow.user_id}`,
                memberId: targetJid,
                memberName: targetName,
              });
              const png = await renderProfileCardPng({ ...prof, avatarUrl });
              await sock.sendMessage(remoteJid, { image: png, caption: prof.caption, mentions: [targetJid] }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch {
              await sock.sendMessage(remoteJid, { text: result.reply || 'تعذر إنشاء بطاقة الملف الشخصي.' }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            }
            continue;
          }

          if (result.allowed && result.commandName === 'سيناريو') {
            try {
              const sSpace = text.search(/\s/);
              const genreInput = sSpace === -1 ? '' : text.slice(sSpace + 1).trim();
              let participants = [msg.pushName || senderJid.split('@')[0]];
              if (isGroup) {
                const meta = await sock.groupMetadata(remoteJid).catch(() => null);
                const botNorm = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
                const others = (meta?.participants || [])
                  .filter((p) => jidNormalizedUser(p.id) !== botNorm)
                  .map((p) => p.id.split('@')[0])
                  .slice(0, 3);
                if (others.length > 0) participants = [...participants, ...others];
              }
              const sRes = await handleScenarioCommand({
                groupJid: isGroup ? remoteJid : `dm:${sessionNow.user_id}`,
                creatorId: senderJid,
                genreInput,
                participants: [...new Set(participants)].slice(0, 4),
              });
              try {
                const card = await renderCommandReplyCardPng({ commandName: 'سيناريو', reply: sRes.reply });
                await sock.sendMessage(remoteJid, { image: card, caption: sRes.reply }, { quoted: msg });
              } catch {
                await sock.sendMessage(remoteJid, { text: sRes.reply }, { quoted: msg });
              }
              if (!isWhatsappOwnerPhone(senderPhone)) commitQuotaConsumption(sessionNow.user_id, 'command');
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              await sock.sendMessage(remoteJid, { text: `❌ تعذر إنشاء السيناريو: ${err instanceof Error ? err.message : 'خطأ غير متوقع'}` }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && isAiChatCmdText && result.commandName === 'شات') {
            const spSpace = text.search(/\s/);
            const usedCmdToken = spSpace === -1 ? text : text.slice(0, spSpace);
            const chatInput = spSpace === -1 ? '' : text.slice(spSpace + 1).trim();
            if (
              chatInput &&
              !/^(reset|تصفير|مسح|clear|help|مساعدة)$/i.test(chatInput)
            ) {
              const senderKey = `whatsapp:${sessionNow.id}:${senderJid || senderPhone || sessionNow.user_id}`;
              try {
                const aiRes = await askAiChatWithMemory({
                  senderKey,
                  question: chatInput,
                });
                const aiReply = buildAiChatSuccessMessage(chatInput, aiRes.answer, usedCmdToken);
                try {
                  const card = await renderCommandReplyCardPng({ commandName: 'شات', reply: aiReply });
                  await sock.sendMessage(
                    remoteJid,
                    { image: card, caption: aiReply, contextInfo: buildAiChatChannelContext() },
                    { quoted: msg },
                  );
                } catch {
                  await sock.sendMessage(
                    remoteJid,
                    { text: aiReply, contextInfo: buildAiChatChannelContext() },
                    { quoted: msg },
                  );
                }
                if (!isWhatsappOwnerPhone(senderPhone)) {
                  commitQuotaConsumption(sessionNow.user_id, 'command');
                }
                await reactToMessage(sock, remoteJid, msg.key, '✅');
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : 'خطأ غير معروف';
                const aiErrorReply = buildAiChatErrorMessage(errMsg, usedCmdToken);
                try {
                  const card = await renderCommandReplyCardPng({ commandName: 'شات', reply: aiErrorReply });
                  await sock.sendMessage(remoteJid, { image: card, caption: aiErrorReply }, { quoted: msg });
                } catch {
                  await sock.sendMessage(remoteJid, { text: aiErrorReply }, { quoted: msg });
                }
                await reactToMessage(sock, remoteJid, msg.key, '❌');
              }
              continue;
            }
          }

          if (result.allowed && isSpotifySearchCmdText && result.commandName === 'سبورت_فاي') {
            const spSpace = text.search(/\s/);
            const spQuery = spSpace === -1 ? '' : text.slice(spSpace + 1).trim();
            if (!spQuery) {
              await sock.sendMessage(remoteJid, {
                text: `🎧 *${SPOTIFY_BRAND_NAME}*\nاكتب اسم الأغنية بعد الأمر.\nمثال: .سبورت_فاي News`,
              }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
              continue;
            }

            try {
              const { main, tracks } = await searchSpotifyApi(spQuery);
              const caption = buildSpotifyCaption(main);
              let coverSent = false;
              if (main.thumbnail) {
                try {
                  const cover = await fetchSpotifyCoverBuffer(main.thumbnail);
                  await sock.sendMessage(remoteJid, { image: cover, caption }, { quoted: msg });
                  coverSent = true;
                } catch {
                  // Continue with text if the cover host is unavailable.
                }
              }
              if (!coverSent) {
                await sock.sendMessage(remoteJid, { text: caption }, { quoted: msg });
              }

              if (main.previewUrl) {
                try {
                  const preview = await fetchSpotifyPreviewBuffer(main.previewUrl);
                  await sock.sendMessage(remoteJid, {
                    audio: preview,
                    mimetype: 'audio/mpeg',
                    fileName: 'ROSSI-HITLAR-Spotify-Preview.mp3',
                    ptt: false,
                  }, { quoted: msg });
                } catch {
                  await sock.sendMessage(remoteJid, {
                    text: '🔊 لم تتوفر المعاينة الصوتية حاليًا، استخدم رابط Spotify الموجود في الرسالة.',
                  }, { quoted: msg });
                }
              } else {
                await sock.sendMessage(remoteJid, {
                  text: '🔊 لا توجد معاينة صوتية متاحة لهذه الأغنية.',
                }, { quoted: msg });
              }

              if (tracks.length > 1) {
                const more = tracks.slice(1, 5).map((track, index) =>
                  `${index + 2}. *${track.title}* — ${track.artist} (${track.duration})\n${track.url}`
                ).join('\n\n');
                await sock.sendMessage(remoteJid, {
                  text: `🎼 *نتائج أخرى من ROSSI & HITLAR*\n\n${more}`,
                }, { quoted: msg });
              }

              if (!isWhatsappOwnerPhone(senderPhone)) {
                commitQuotaConsumption(sessionNow.user_id, 'command');
              }
              await reactToMessage(sock, remoteJid, msg.key, '✅');
            } catch (err) {
              const errorText = err instanceof Error ? err.message : 'خطأ غير معروف';
              await sock.sendMessage(remoteJid, {
                text: `❌ *${SPOTIFY_BRAND_NAME}*\nتعذر البحث عن الأغنية: ${errorText}`,
              }, { quoted: msg });
              await reactToMessage(sock, remoteJid, msg.key, '❌');
            }
            continue;
          }

          if (result.allowed && isSpotifyCmdText && result.commandName === 'سبوتيفاي') {
            const spSpace = text.search(/\s/);
            const usedCmdToken = spSpace === -1 ? text : text.slice(0, spSpace);
            const spQuery = spSpace === -1 ? '' : text.slice(spSpace + 1).trim();
            if (spQuery) {
              let fallbackTrackUrl = extractSpotifyTrackUrl(spQuery);
              try {
                const directTrackUrl = fallbackTrackUrl;
                if (directTrackUrl) {
                  const audioData = await downloadSpotifyTrack(directTrackUrl);
                  const cleanBuffer = await stripAudioMetadata(audioData.buffer);
                  await sock.sendMessage(
                    remoteJid,
                    {
                      audio: cleanBuffer,
                      mimetype: 'audio/mpeg',
                      fileName: audioData.fileName,
                      ptt: false,
                    },
                    { quoted: msg },
                  );
                } else {
                  const { main } = await searchSpotifyApi(spQuery);
                  fallbackTrackUrl = main.url || '';
                  if (!main.url) {
                    throw new Error('لم يتم العثور على رابط صالح للأغنية.');
                  }
                  const audioData = await downloadSpotifyTrack(main.url);
                  const cleanBuffer = await stripAudioMetadata(audioData.buffer);
                  await sock.sendMessage(
                    remoteJid,
                    {
                      audio: cleanBuffer,
                      mimetype: 'audio/mpeg',
                      fileName: audioData.fileName,
                      ptt: false,
                    },
                    { quoted: msg },
                  );
                }

                if (!isWhatsappOwnerPhone(senderPhone)) {
                  commitQuotaConsumption(sessionNow.user_id, 'command');
                }
                await reactToMessage(sock, remoteJid, msg.key, '✅');
              } catch (err) {
                const errorText = err instanceof Error ? err.message : 'خطأ غير معروف';
                if (/HTTP 5(?:02|03|04)|timeout|timed out|abort/i.test(errorText) && fallbackTrackUrl) {
                  await sock.sendMessage(remoteJid, {
                    text: `⚠️ خدمة تنزيل Spotify متوقفة مؤقتًا. ده رابط الأغنية بدل ما الأمر يفشل:\n${fallbackTrackUrl}\n\nجرّب الأمر مرة تانية بعد شوية.`,
                  }, { quoted: msg });
                } else {
                  await sock.sendMessage(
                    remoteJid,
                    { text: `❌ *${SPOTIFY_BRAND_NAME}*\n\nحدث خطأ أثناء المعالجة:\n${errorText}` },
                    { quoted: msg },
                  );
                }
                await reactToMessage(sock, remoteJid, msg.key, '❌');
              }
              continue;
            }
          }

          if (result.allowed && result.commandName === 'مسلسل' && result.mediaAttachment) {
            await sock.sendMessage(remoteJid, {
              video: result.mediaAttachment.buffer,
              mimetype: /\\.webm$/i.test(result.mediaAttachment.fileName) ? 'video/webm' : 'video/mp4',
              fileName: result.mediaAttachment.fileName,
              caption: result.mediaAttachment.caption,
            }, { quoted: msg });
            await reactToMessage(sock, remoteJid, msg.key, '✅');
            continue;
          }

          if (result.allowed && result.commandName === 'تيك_توك' && result.mediaAttachment) {
            await sock.sendMessage(remoteJid, {
              video: result.mediaAttachment.buffer,
              mimetype: 'video/mp4',
              fileName: result.mediaAttachment.fileName,
              caption: result.mediaAttachment.caption,
            }, { quoted: msg });
            await reactToMessage(sock, remoteJid, msg.key, '✅');
            continue;
          }

          if (result.reply) {
            if (result.mentionedJids?.length) {
              await sock.sendMessage(
                remoteJid,
                { text: result.reply, mentions: result.mentionedJids },
                { quoted: msg },
              );
              await reactToMessage(sock, remoteJid, msg.key, resolveCommandReactionEmoji(result));
              continue;
            }
            const commandToken = (text.split(/\s+/, 1)[0] || '').replace(/^\./, '').toLowerCase();
            const mediaOnlyCommands = new Set([
              'ملصق', 'ملصق_متحرك', 'ملصق_صوتي', 'صوت_ملصق', 'audiosticker', 'sticker',
              'صورة', 'صورة_ذكاء', 'تصميم', 'فيديو', 'يوتيوب_فيديو', 'تيك_توك', 'تيكتوك',
              'انستا', 'انستغرام', 'انستجرام', 'سبوتيفاي', 'سبورتيفاي', 'spotify',
              'صوت', 'يوتيوب_صوت', 'سبورت_فاي', 'تحسين_صورة', 'ازالة_الخلفية', 'ضغط_فيديو', 'قص_صوت',
              'باركود', 'قراءة_باركود',
            ]);
            const menuImagePath = path.resolve(process.cwd(), 'image', 'menu.png');
          const isMenuOverviewCommand =
            result.commandName === 'menu' &&
            /^\.(?:اوامر|help|قائمة|menu)\s*$/i.test(text.trim());
          const menuSectionMatch = text.trim().match(/^\.(?:اوامر|help|قائمة|menu)\s+(\d+)\s*$/i);
          const isMenuSectionCommand = result.commandName === 'menu' && Boolean(menuSectionMatch);
          const shouldShowMenuArtwork =
            !isMenuSectionCommand &&
            (mediaOnlyCommands.has(commandToken) ||
              result.commandName === 'menu' ||
              Boolean(result.commandName));

          const developerCardPath = path.resolve(process.cwd(), 'image', 'developers-card.jpg');
          if (result.allowed && result.commandName === 'المطور' && fs.existsSync(developerCardPath)) {
            try {
              await sock.sendMessage(
                remoteJid,
                { image: fs.readFileSync(developerCardPath), caption: result.reply || '👑 ROSSI & HITLAR — Official Developers' },
                { quoted: msg },
              );
            } catch (err) {
              await sock.sendMessage(remoteJid, { text: result.reply || 'تعذر إرسال بطاقة المطورين.' }, { quoted: msg });
              writeSystemLog('warn', 'whatsapp-developer-card', 'Failed to send developer card; sent text fallback.', {
                sessionId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          } else if (result.allowed && result.commandName === 'المطور') {
            await sock.sendMessage(remoteJid, { text: result.reply || 'بطاقة المطورين غير موجودة على الخادم.' }, { quoted: msg });
            writeSystemLog('warn', 'whatsapp-developer-card', 'Developer card file not found.', {
              sessionId,
              expectedPath: developerCardPath,
            });
          } else if (isMenuOverviewCommand) {
            // Send the native WhatsApp single-select list without a duplicate plain-text menu.
                        await sendSectionsMenu(sock, remoteJid, msg, msg.pushName || undefined);
          } else if (shouldShowMenuArtwork && fs.existsSync(menuImagePath)) {
            try {
              await sock.sendMessage(
                remoteJid,
                { image: fs.readFileSync(menuImagePath), caption: result.reply },
                { quoted: msg },
              );
            } catch (err) {
              await sock.sendMessage(remoteJid, { text: result.reply }, { quoted: msg });
              writeSystemLog('warn', 'whatsapp-command-image', 'Failed to send command artwork; sent text fallback.', {
                sessionId,
                commandName: result.commandName,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          } else {
            await sock.sendMessage(remoteJid, { text: result.reply }, { quoted: msg });
            if (shouldShowMenuArtwork && !fs.existsSync(menuImagePath)) {
              writeSystemLog('warn', 'whatsapp-command-image', 'Command artwork not found.', {
                sessionId,
                expectedPath: menuImagePath,
                commandName: result.commandName,
              });
            }
          }
          await reactToMessage(sock, remoteJid, msg.key, resolveCommandReactionEmoji(result));
          }
        } catch (err) {
          await reactToMessage(sock, remoteJid, msg.key, '❌');
          try {
            await sock.sendMessage(
              remoteJid,
              {
                text: `❌ تعذر تنفيذ الطلب: ${err instanceof Error ? err.message : 'خطأ غير متوقع'}`,
              },
              { quoted: msg },
            );
          } catch {
            // ignore
          }
        }
      }
    });
  } catch (err) {
    sockets.delete(sessionId);
    const errMsg = err instanceof Error ? err.message : 'تعذر بدء اتصال واتساب.';
    db.prepare(
      `UPDATE whatsapp_sessions SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?`,
    ).run(errMsg.slice(0, 240), Date.now(), sessionId);
    writeSystemLog('error', 'whatsapp', 'Failed to initialize Baileys socket', {
      sessionId,
      error: errMsg,
    });
  }
}

// Coalesce every concurrent start request for the same WhatsApp session.
// Without this guard, overlapping restore/watchdog/API calls can create two live
// Baileys sockets, each registering its own messages.upsert handler and replying
// to the same menu selection.
const startingWhatsappSockets = new Map<string, Promise<void>>();

export async function startWhatsappSocket(
  sessionId: string,
  override?: { linkMethod?: LinkMethod; pairingPhone?: string | null },
  pairingDelivery?: { socket: WASocket; chatJid: string },
): Promise<void> {
  const inFlight = startingWhatsappSockets.get(sessionId);
  if (inFlight) return inFlight;

  const task = startWhatsappSocketInternal(sessionId, override, pairingDelivery);
  startingWhatsappSockets.set(sessionId, task);
  try {
    await task;
  } finally {
    if (startingWhatsappSockets.get(sessionId) === task) {
      startingWhatsappSockets.delete(sessionId);
    }
  }
}

export async function disconnectWhatsappSession(sessionId: string): Promise<void> {
  manuallyDisconnectedSessions.add(sessionId);
  clearReconnectTimer(sessionId);
  reconnectAttempts.delete(sessionId);

  const sock = sockets.get(sessionId);
  if (sock) {
    sockets.delete(sessionId);
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
  }
  const db = getDb();
  db.prepare(
    `UPDATE whatsapp_sessions SET status = 'disconnected', last_qr = NULL, pairing_code = NULL, disconnected_at = ?, updated_at = ? WHERE id = ?`,
  ).run(Date.now(), Date.now(), sessionId);
}

export async function deleteWhatsappSession(sessionId: string): Promise<void> {
  manuallyDisconnectedSessions.add(sessionId);
  clearReconnectTimer(sessionId);
  reconnectAttempts.delete(sessionId);

  const sock = sockets.get(sessionId);
  if (sock) {
    sockets.delete(sessionId);
    try {
      await sock.logout();
    } catch {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
    }
  }

  try {
    const authDir = getSessionAuthDir(sessionId);
    fs.rmSync(authDir, { recursive: true, force: true });
  } catch {
    // ignore
  }

  const db = getDb();
  db.prepare('DELETE FROM whatsapp_sessions WHERE id = ?').run(sessionId);
}

export async function sendTextToUserWhatsapp(userId: string, text: string): Promise<void> {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, connected_phone FROM whatsapp_sessions
       WHERE user_id = ? AND status = 'connected' AND connected_phone IS NOT NULL
       ORDER BY connected_at DESC LIMIT 1`,
    )
    .get(userId) as { id: string; connected_phone: string } | undefined;
  if (!row) return;
  const sock = sockets.get(row.id);
  if (!sock) return;
  try {
    await sock.sendMessage(`${row.connected_phone}@s.whatsapp.net`, { text });
  } catch {
    // ignore
  }
}

let customOtpTransport: ((phone: string, text: string) => Promise<void>) | null = null;

export function registerOtpTransportOverride(fn: ((phone: string, text: string) => Promise<void>) | null): void {
  customOtpTransport = fn;
}

export async function sendOtpViaActiveWhatsapp(
  targetPhone: string,
  otpCode: string,
  preferredSessionId?: string,
): Promise<{ sent: boolean; viaPhone?: string; channel?: 'whatsapp' | 'telegram' | 'both'; reason?: string }> {
  const normTarget = normalizePhone(targetPhone);
  if (!normTarget || normTarget.length < 10 || normTarget.length > 15) {
    return { sent: false, reason: 'INVALID_PHONE' };
  }

  const text = [
    `🔐 *كود التحقق — منصة ${BRAND_NAME}*`,
    '',
    `كود التسجيل الخاص بك هو: *${otpCode}*`,
    '⏳ صالح لمدة 5 دقائق فقط.',
    '⚠️ لا تشارك هذا الكود مع أي شخص.',
  ].join('\n');

  if (customOtpTransport) {
    await customOtpTransport(normTarget, text);
    return { sent: true, viaPhone: 'test_transport', channel: 'whatsapp' };
  }

  // Wait briefly if saved sockets are still completing their initial handshake right after server boot
  if (sockets.size > 0) {
    const waitDeadline = Date.now() + 3500;
    while (Date.now() < waitDeadline) {
      let hasReady = false;
      for (const s of sockets.values()) {
        if (s.user?.id) {
          hasReady = true;
          break;
        }
      }
      if (hasReady) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT ws.id, ws.connected_phone, u.role
       FROM whatsapp_sessions ws
       JOIN users u ON u.id = ws.user_id
       WHERE ws.status = 'connected' AND (? IS NULL OR ws.id = ?)
       ORDER BY CASE WHEN u.role IN ('owner', 'admin') THEN 0 ELSE 1 END, ws.connected_at DESC`,
    )
    .all(preferredSessionId ?? null, preferredSessionId ?? null) as Array<{ id: string; connected_phone: string | null; role: string }>;

  let waSent = false;
  let viaPhone: string | undefined;

  const trySendOnSocket = async (sock: WASocket, sessionId: string, connectedPhone?: string | null) => {
    if (!sock.user?.id) return false;
    const selfPhone = connectedPhone || extractPhoneFromBaileysJid(sock.user.id);
    let targetJid = `${normTarget}@s.whatsapp.net`;
    if (selfPhone && selfPhone === normTarget) {
      targetJid = jidNormalizedUser(sock.user.id);
    } else {
      try {
        const waCheck = await sock.onWhatsApp(`${normTarget}@s.whatsapp.net`);
        if (Array.isArray(waCheck) && waCheck[0]?.jid) {
          targetJid = waCheck[0].jid;
        }
      } catch {
        // Fallback to standard PN JID
      }
    }
    await sock.sendMessage(targetJid, { text });
    viaPhone = selfPhone || sessionId;
    writeSystemLog('info', 'whatsapp_otp', 'OTP sent to WhatsApp chat', {
      sessionId,
      targetPhone: normTarget,
      targetJid,
    });
    return true;
  };

  for (const row of rows) {
    const sock = sockets.get(row.id);
    if (!sock || !sock.user?.id) continue;
    try {
      if (await trySendOnSocket(sock, row.id, row.connected_phone)) {
        waSent = true;
        break;
      }
    } catch (err) {
      writeSystemLog('warn', 'whatsapp_otp', 'Failed sending OTP on candidate session', {
        sessionId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!waSent && !preferredSessionId) {
    for (const [sessionId, sock] of sockets.entries()) {
      if (!sock.user?.id) continue;
      try {
        if (await trySendOnSocket(sock, sessionId)) {
          waSent = true;
          break;
        }
      } catch {
        // try next socket
      }
    }
  }

  // During install-first registration, the OTP must be sent by this user's own linked WhatsApp session.
  // Keep Telegram mirroring only for legacy callers that do not specify a session.
  let tgSent = false;
  if (!preferredSessionId) {
  const tgMatch = db
    .prepare(`SELECT telegram_id FROM users WHERE phone = ? AND telegram_id IS NOT NULL LIMIT 1`)
    .get(normTarget) as { telegram_id: string } | undefined;
  const settings = getEffectiveSettings();
  const cfg = getEnvConfig();
  const ownerPhonesList = settings.telegramOwnerPhones.map((p) => normalizePhone(p));
  const ownerPhoneIdx = ownerPhonesList.indexOf(normTarget);
  const ownerPhones = new Set([
    ...ownerPhonesList,
    normalizePhone(settings.ownerContactPhone),
    normalizePhone(settings.vodafoneCashNumber),
  ]);
  const telegramTargetId =
    tgMatch?.telegram_id ||
    (ownerPhoneIdx >= 0 && settings.telegramOwnerIds[ownerPhoneIdx]
      ? settings.telegramOwnerIds[ownerPhoneIdx]
      : ownerPhones.has(normTarget)
        ? cfg.telegramOwnerId || settings.telegramOwnerIds[0] || ''
        : '');
  if (telegramTargetId) {
    tgSent = await sendTelegramDirectText(
      telegramTargetId,
      `🔐 كود التحقق الخاص بك في منصة ${BRAND_NAME}:\n\n${otpCode}\n\n⏳ صالح لمدة 5 دقائق فقط.`,
    );
  }
  }

  if (waSent || tgSent) {
    return {
      sent: true,
      viaPhone: viaPhone || (tgSent ? 'telegram' : undefined),
      channel: waSent && tgSent ? 'both' : waSent ? 'whatsapp' : 'telegram',
    };
  }

  return { sent: false, reason: 'NO_ACTIVE_WHATSAPP_SOCKET' };
}

let restoreSavedWhatsappSessionsPromise: Promise<void> | null = null;

export function restoreSavedWhatsappSessions(): Promise<void> {
  // Coalesce startup and watchdog calls so the same saved session is never
  // initialized twice while its auth state and socket are still loading.
  if (restoreSavedWhatsappSessionsPromise) {
    return restoreSavedWhatsappSessionsPromise;
  }

  const restoreTask = (async () => {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, status FROM whatsapp_sessions
         WHERE status IN ('connected', 'initializing', 'disconnected')
         ORDER BY connected_at DESC`,
      )
      .all() as Array<{ id: string; status: string }>;

    const restoreAttempts = rows.map(async (row) => {
      if (manuallyDisconnectedSessions.has(row.id)) return;
      if (sockets.has(row.id) || reconnectTimers.has(row.id)) return;
      if (!hasRegisteredCredsOnDisk(row.id)) return;

      try {
        await startWhatsappSocket(row.id);
      } catch (err) {
        writeSystemLog('warn', 'whatsapp-restore', 'Failed to restore a saved WhatsApp session.', {
          sessionId: row.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    await Promise.all(restoreAttempts);
  })();

  restoreSavedWhatsappSessionsPromise = restoreTask.finally(() => {
    restoreSavedWhatsappSessionsPromise = null;
  });
  return restoreSavedWhatsappSessionsPromise;
}

export function initWhatsappBridge(): void {
  registerWhatsappSender(sendTextToUserWhatsapp);
}
