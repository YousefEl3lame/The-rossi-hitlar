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
} from "@whiskeysockets/baileys";
import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import QRCode from "qrcode";
import { BRAND_NAME, getEnvConfig } from "../config.ts";
import { encryptText, formatPhoneDisplay, generateId, hashPassword, normalizePhone } from "../crypto.ts";
import {
  askAiChatWithMemory,
  buildAiChatChannelContext,
  buildAiChatErrorMessage,
  buildAiChatSuccessMessage,
} from "./aiChat.ts";
import {
  renderCommandReplyCardPng,
  renderProfileCardPng,
  renderRadarPosterPng,
  renderWantedPosterPng,
} from "./cardRenderer.ts";
import {
  buildWantedPosterData,
  getGroupRadarReport,
  getMemberProfileData,
  handleMafiaCommand,
  handleScenarioCommand,
  recordGroupMessageActivity,
} from "./groupElite.ts";
import {
  createNotification,
  getDb,
  type LinkMethod,
  type WhatsappSessionRow,
  writeAuditLog,
  writeSystemLog,
} from "../db.ts";
import { buildWelcomeSuccessMessage } from "../messages.ts";
import {
  dispatchUserExternalMessage,
  notifyOwnerAboutPayment,
  registerWhatsappSender,
  sendTelegramDirectText,
} from "./messenger.ts";
import { canCarryStickerSound } from "@whiskeysockets/baileys/lib/Utils/sticker-sound.js";
import { consumeSlidingWindow } from "./rateLimit.ts";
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
} from "./sticker.ts";
import { savePaymentProofBuffer } from "./storage.ts";
import {
  downloadInstagramNoWatermark,
  downloadTiktokNoWatermark,
  extractFirstUrl,
} from "./socialDownloader.ts";
import {
  buildSpotifyCaption,
  buildSpotifyTextFallback,
  downloadSpotifyTrack,
  extractSpotifyTrackUrl,
  fetchSpotifyCoverBuffer,
  searchSpotifyApi,
  SPOTIFY_BRAND_NAME,
  SPOTIFY_FOOTER,
  stripAudioMetadata,
} from "./spotify.ts";
import {
  buildViewOnceErrorMessage,
  buildViewOnceNoReplyMessage,
  extractReplyContext,
  getStoredWAMessage,
  storeWAMessage,
  unwrapViewOnce,
} from "./viewOnce.ts";
import {
  commitQuotaConsumption,
  createPaymentRequest,
  getEffectiveSettings,
  getMaxSessionsForUser,
  getUserSessionCounts,
  isWhatsappOwnerPhone,
  syncUserExpiry,
} from "./subscription.ts";
import {
  allSectionCommands,
  BOT_NAME,
  extractSelectedRowId,
  PREFIX,
  sections as rawMenuSections,
} from "../../sectionsMenu.js";

type CommandExecutor = (ctx: {
  userId: string;
  sessionId: string;
  text: string;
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
  mediaType?: "image" | "video" | "audio" | "sticker";
  mediaDurationSeconds?: number | null;
  channel: "whatsapp" | "telegram" | "web";
}) => Promise<{
  reply: string | null;
  allowed?: boolean;
  commandName?: string | null;
  mentionedJids?: string[];
  profilePhotoTargetJid?: string;
  kickTargetJid?: string;
  groupAdminAction?: "promote" | "demote" | "demote_all";
  whatsappAction?: {
    type: "tagall" | "remove" | "promote" | "demote" | "lock" | "unlock" | "subject" | "description" | "invite";
    targetJids?: string[];
    text?: string;
  };
  qrDataUrl?: string | null;
}>;

const SAFE_SESSION_ID_RE = /^wa_[a-f0-9]{16}$/;
const sockets = new Map<string, WASocket>();
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
const reconnectAttempts = new Map<string, number>();
const manuallyDisconnectedSessions = new Set<string>();
const logger = pino({ level: "silent" });
let commandExecutor: CommandExecutor | null = null;
const awaitingProofUsers = new Map<string, number>();

const INSTALL_GROUP_INVITE_MESSAGE = [
  "👑 أهلاً بيك في ROSSI & HITLAR",
  "",
  "🔥 ده جروب البوت الرسمي!",
  "",
  "انضم لينا علشان:",
  "",
  "- ⚡ تعرف جميع مميزات البوت وأوامره.",
  "- 💡 تطلب إضافة أو تطوير أمر جديد.",
  "- 👨‍💻 تتواصل مع المطور مباشرة.",
  "- 📢 تتابع التحديثات والإضافات الجديدة.",
  "",
  "🔗 رابط الجروب:",
  "https://chat.whatsapp.com/EFU5uyabzXqLsQWJ5tMIJl?s=cl&p=a&iam=2",
  "",
  "❤️ مستنيينك معانا!",
].join("\n");

function getOrCreateWhatsappInstallUser(phone: string): { userId: string; created: boolean } {
  const db = getDb();
  const existing = db.prepare("SELECT id FROM users WHERE phone = ? LIMIT 1").get(phone) as
    | { id: string }
    | undefined;
  if (existing) return { userId: existing.id, created: false };

  const now = Date.now();
  const suffix = generateId("wa").slice(-6);
  const id = generateId("usr");
  const username = `wa_${phone}_${suffix}`;
  const email = `wa_${phone}_${suffix}@accounts.rossi-hitlar.local`;
  const displayName = `مستخدم واتساب ${formatPhoneDisplay(phone)}`;
  db.prepare(
    `INSERT INTO users (id, username, email, display_name, password_hash, role, phone, plan, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'client', ?, 'free', ?, ?)`,
  ).run(id, username, email, displayName, hashPassword(generateId("pw")), phone, now, now);

  createNotification(
    id,
    "مرحباً بك في ROSSI & HITLAR",
    "تم إنشاء حساب تلقائي لربط رقم واتساب الخاص بك. يمكنك استخدام أمر التنصيب لإكمال الربط.",
    "success",
    now,
  );
  writeAuditLog({
    actorId: id,
    actorLabel: displayName,
    channel: "whatsapp",
    action: "whatsapp.install_account_created",
    targetType: "user",
    targetId: id,
    details: { phone },
    nowMs: now,
  });
  return { userId: id, created: true };
}

async function sendInstallInviteFromOwner(targetPhone: string): Promise<boolean> {
  const db = getDb();
  const ownerSessions = db
    .prepare(
      `SELECT id, connected_phone FROM whatsapp_sessions
       WHERE status = 'connected' AND connected_phone IS NOT NULL
       ORDER BY connected_at DESC`,
    )
    .all() as Array<{ id: string; connected_phone: string }>;

  for (const ownerSession of ownerSessions) {
    if (!isWhatsappOwnerPhone(ownerSession.connected_phone)) continue;
    const ownerSocket = sockets.get(ownerSession.id);
    if (!ownerSocket) continue;
    try {
      await ownerSocket.sendMessage(`${targetPhone}@s.whatsapp.net`, {
        text: INSTALL_GROUP_INVITE_MESSAGE,
      });
      writeSystemLog("info", "whatsapp-install", "Official group invitation sent from an owner WhatsApp session.", {
        ownerSessionId: ownerSession.id,
        targetPhone,
      });
      return true;
    } catch (err) {
      writeSystemLog("warn", "whatsapp-install", "Owner session could not send the official group invitation.", {
        ownerSessionId: ownerSession.id,
        targetPhone,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  writeSystemLog("warn", "whatsapp-install", "Install completed but no connected owner WhatsApp session could send the group invitation.", {
    targetPhone,
  });
  return false;
}

export function classifyWhatsappDisconnectReason(statusCode: number | undefined): {
  action: "reconnect" | "logout" | "replaced" | "pause";
  delayBaseMs: number;
  message: string;
} {
  if (statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.forbidden) {
    return {
      action: "logout",
      delayBaseMs: 0,
      message: "تم تسجيل الخروج من واتساب. يرجى إعادة الربط بالكود أو QR جديد.",
    };
  }
  if (statusCode === DisconnectReason.multideviceMismatch) {
    return {
      action: "logout",
      delayBaseMs: 0,
      message: "حدث تعارض في ربط الأجهزة المتعددة. يرجى إعادة الربط من جديد.",
    };
  }
  if (statusCode === DisconnectReason.connectionReplaced) {
    return {
      action: "replaced",
      delayBaseMs: 0,
      message: "تم استبدال الاتصال بجلسة أخرى تستخدم نفس الرقم.",
    };
  }
  if (statusCode === DisconnectReason.restartRequired) {
    return {
      action: "reconnect",
      delayBaseMs: 1000,
      message: "جارٍ إعادة تشغيل اتصال واتساب تلقائياً...",
    };
  }
  return {
    action: "reconnect",
    delayBaseMs: 3000,
    message: "انقطع الاتصال مؤقتاً بخادم واتساب — جارٍ إعادة الاتصال تلقائياً...",
  };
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
    const credsPath = path.join(authDir, "creds.json");
    if (!fs.existsSync(credsPath)) return false;
    const raw = fs.readFileSync(credsPath, "utf8");
    const parsed = JSON.parse(raw) as { registered?: boolean; me?: { id?: string } };
    return Boolean(parsed.registered || parsed.me?.id);
  } catch {
    return false;
  }
}

export function resolveCommandReactionEmoji(result: {
  allowed?: boolean;
  reply?: string | null;
}): "✅" | "❌" {
  if (result.allowed === false) return "❌";
  const trimmed = (result.reply || "").trim();
  if (/^(❌|⛔|❓|⚠️|⏸️)/.test(trimmed)) return "❌";
  return "✅";
}

async function reactToMessage(
  sock: WASocket,
  remoteJid: string,
  key: WAMessageKey,
  emoji: "⏳" | "✅" | "❌",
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
    throw new Error("معرف الجلسة غير صالح.");
  }
  const { waSessionsDir } = getEnvConfig();
  fs.mkdirSync(waSessionsDir, { recursive: true });
  const resolved = path.resolve(waSessionsDir, sessionId);
  if (!resolved.startsWith(waSessionsDir + path.sep)) {
    throw new Error("مسار الجلسة غير صالح.");
  }
  return resolved;
}

export function extractPhoneFromBaileysJid(jid: string | undefined | null): string {
  if (!jid) return "";
  const beforeAt = jid.split("@")[0] || "";
  const beforeColon = beforeAt.split(":")[0] || "";
  return normalizePhone(beforeColon);
}

export function formatPairingCode(raw: string): string {
  const clean = raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

export async function joinWhatsappGroupByInvite(
  sessionId: string,
  inviteUrl: string,
): Promise<{ ok: boolean; groupJid?: string; error?: string }> {
  const sock = sockets.get(sessionId);
  if (!sock?.user?.id) return { ok: false, error: "جلسة واتساب الحالية غير متصلة." };
  const match = String(inviteUrl || "").match(/(?:chat\.whatsapp\.com\/)([A-Za-z0-9_-]{10,})/);
  if (!match) return { ok: false, error: "رابط دعوة واتساب غير صالح." };
  try {
    const groupJid = await sock.groupAcceptInvite(match[1]);
    return { ok: true, groupJid: groupJid || undefined };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 180) : "تعذر الانضمام للمجموعة." };
  }
}

export async function broadcastTextToConnectedGroups(
  text: string,
): Promise<{ groups: number; sent: number; failed: number }> {
  const body = String(text || "").trim().slice(0, 4000);
  if (!body) return { groups: 0, sent: 0, failed: 0 };
  let groups = 0;
  let sent = 0;
  let failed = 0;
  for (const sock of sockets.values()) {
    if (!sock.user?.id) continue;
    let participating: Record<string, unknown> = {};
    try {
      participating = (await sock.groupFetchAllParticipating()) as Record<string, unknown>;
    } catch {
      continue;
    }
    const groupIds = Object.keys(participating).filter((jid) => jid.endsWith("@g.us"));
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
    color: { dark: "#0B0B0E", light: "#FFFFFF" },
  });
}

export async function generateQrPngBuffer(qrString: string): Promise<Buffer> {
  return QRCode.toBuffer(qrString, {
    width: 360,
    margin: 2,
    type: "png",
  });
}

export function createWhatsappSessionRecord(params: {
  userId: string;
  label?: string;
  linkMethod?: LinkMethod;
  pairingPhone?: string | null;
  channel?: "web" | "telegram";
  nowMs?: number;
}):
  | { ok: true; session: WhatsappSessionRow }
  | { ok: false; code: "LIMIT_REACHED" | "BANNED" | "NOT_FOUND" | "INVALID_PHONE"; message: string } {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const user = syncUserExpiry(params.userId, nowMs);
  if (!user) return { ok: false, code: "NOT_FOUND", message: "المستخدم غير موجود." };
  if (user.is_banned) return { ok: false, code: "BANNED", message: "الحساب محظور من إنشاء جلسات جديدة." };

  const linkMethod: LinkMethod = params.linkMethod === "pairing" ? "pairing" : "qr";
  let pairingPhoneDigits: string | null = null;
  if (linkMethod === "pairing") {
    const norm = normalizePhone(params.pairingPhone);
    if (!norm || norm.length < 10 || norm.length > 15) {
      return {
        ok: false,
        code: "INVALID_PHONE",
        message: "يرجى إدخال رقم واتساب صحيح مع كود الدولة (مثال: 01012345678 أو 201012345678) لاستخراج كود الربط.",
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
        user.plan === "free"
          ? `وصلت إلى الحد الأقصى للباقة المجانية (${maxSessions} رقم واتساب فقط). يرجى ترقية باقتك إلى VIP لربط حتى ${settings.vipMaxWhatsappSessions} أرقام، أو إزالة الجلسة الحالية أولاً.`
          : `وصلت إلى الحد الأقصى لباقة VIP (${maxSessions} أرقام واتساب كحد أقصى). يرجى إزالة جلسة قديمة قبل إضافة رقم جديد.`;
      return { ok: false as const, code: "LIMIT_REACHED" as const, message: msg };
    }

    const id = generateId("wa");
    const cleanLabel = (params.label || `جلسة #${counts.total + 1}`).trim().slice(0, 48);
    const metaEnc = encryptText(JSON.stringify({ userId: user.id, linkMethod, createdAt: nowMs }));

    db.prepare(
      `INSERT INTO whatsapp_sessions (
        id, user_id, label, link_method, pairing_phone, status, welcome_sent,
        auth_meta_encrypted, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'initializing', 0, ?, ?, ?)`,
    ).run(id, user.id, cleanLabel, linkMethod, pairingPhoneDigits, metaEnc, nowMs, nowMs);

    db.prepare(`INSERT OR IGNORE INTO session_settings (session_id, updated_at) VALUES (?, ?)`).run(id, nowMs);

    writeAuditLog({
      actorId: user.id,
      actorLabel: user.display_name,
      channel: params.channel ?? "web",
      action: "whatsapp.session_created",
      targetType: "whatsapp_session",
      targetId: id,
      details: { label: cleanLabel, linkMethod, plan: user.plan, maxSessions },
      nowMs,
    });

    const session = db.prepare("SELECT * FROM whatsapp_sessions WHERE id = ?").get(id) as WhatsappSessionRow;
    return { ok: true as const, session };
  })();
}

export function handleConnectionSuccess(params: {
  sessionId: string;
  rawJidOrPhone: string;
  nowMs?: number;
}):
  | {
      ok: true;
      phone: string;
      displayPhone: string;
      shouldSendWelcome: boolean;
      welcomeMessage: string | null;
    }
  | { ok: false; code: "NOT_FOUND" | "DUPLICATE_PHONE" | "INVALID_PHONE"; message: string } {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const phone = extractPhoneFromBaileysJid(params.rawJidOrPhone);
  if (!phone || phone.length < 7) {
    return { ok: false, code: "INVALID_PHONE", message: "تعذر استخراج رقم واتساب صالح من الجلسة." };
  }

  const settings = getEffectiveSettings();

  return db.transaction(() => {
    const session = db
      .prepare("SELECT * FROM whatsapp_sessions WHERE id = ?")
      .get(params.sessionId) as WhatsappSessionRow | undefined;
    if (!session) {
      return { ok: false as const, code: "NOT_FOUND" as const, message: "الجلسة غير موجودة." };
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
        ).run("هذا الرقم مرتبط بالفعل بحساب آخر على المنصة.", nowMs, session.id);
        return {
          ok: false as const,
          code: "DUPLICATE_PHONE" as const,
          message: "هذا الرقم مرتبط بالفعل بحساب آخر على المنصة. غير مسموح بتكرار الرقم عبر حسابين.",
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

    db.prepare(`UPDATE users SET phone = COALESCE(NULLIF(phone, ''), ?), updated_at = ? WHERE id = ?`).run(
      phone,
      nowMs,
      session.user_id,
    );

    if (firstTime) {
      createNotification(
        session.user_id,
        "تم ربط رقم واتساب بنجاح",
        `تم توصيل الرقم ${displayPhone} على الجلسة "${session.label}" وهو يعمل الآن.`,
        "success",
        nowMs,
      );
      writeAuditLog({
        actorId: session.user_id,
        actorLabel: displayPhone,
        channel: "whatsapp",
        action: "whatsapp.connected",
        targetType: "whatsapp_session",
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
  if (!m) return "";
  if (typeof m.conversation === "string") return m.conversation;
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
  if (typeof paramsJson === "string") {
    try {
      const parsed = JSON.parse(paramsJson) as { id?: string };
      if (typeof parsed.id === "string" && parsed.id.trim()) return parsed.id.trim();
    } catch {
      // ignore invalid JSON
    }
  }
  return "";
}

async function sendSectionsInteractiveMenu(
  sock: WASocket,
  remoteJid: string,
  quotedMsg: any,
): Promise<boolean> {
  const menuSections = rawMenuSections.map((sec) => ({
    title: sec.title,
    rows: sec.rows.map((r) => ({
      title: r.title.slice(0, 50),
      description: r.description ? r.description.slice(0, 60) : undefined,
      id: r.rowId,
    })),
  }));

  const bodyText = [
    `👑 *قائمة أوامر ${BOT_NAME} (210 أمر متكامل)*`,
    "",
    "*أبرز الأوامر السريعة:*",
    `• ${PREFIX}حصتي — عرض الحصة اليومية والباقة`,
    `• ${PREFIX}vip — الترقية لباقة VIP عبر فودافون كاش`,
    `• ${PREFIX}ai <سؤالك> — مساعد الذكاء الاصطناعي`,
    `• ${PREFIX}احسب <معادلة> — حاسبة رياضية`,
    `• ${PREFIX}بطل / ${PREFIX}تعدين / ${PREFIX}مغامرة — نظام RPG`,
    "",
    "اضغط على *اختر القسم* لعرض الأقسام واختيار القسم المطلوب.",
  ].join("\n");

  const menuImagePath = path.resolve(process.cwd(), "image", "menu.png");
  let headerMedia: Awaited<ReturnType<typeof prepareWAMessageMedia>> | null = null;
  if (fs.existsSync(menuImagePath)) {
    try {
      headerMedia = await prepareWAMessageMedia(
        { image: fs.readFileSync(menuImagePath) },
        { upload: sock.waUploadToServer },
      );
    } catch {
      headerMedia = null;
    }
  }

  try {
    const interactiveMsg = generateWAMessageFromContent(
      remoteJid,
      {
        viewOnceMessage: {
          message: {
            interactiveMessage: proto.Message.InteractiveMessage.fromObject({
              body: proto.Message.InteractiveMessage.Body.fromObject({ text: bodyText }),
              footer: proto.Message.InteractiveMessage.Footer.fromObject({ text: `أقسام ${BOT_NAME}` }),
              header: proto.Message.InteractiveMessage.Header.fromObject(
                headerMedia?.imageMessage
                  ? {
                      title: "الأقسام المتاحة",
                      hasMediaAttachment: true,
                      imageMessage: headerMedia.imageMessage,
                    }
                  : {
                      title: "الأقسام المتاحة",
                      hasMediaAttachment: false,
                    },
              ),
              nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                buttons: [
                  {
                    name: "single_select",
                    buttonParamsJson: JSON.stringify({
                      title: "اختر القسم",
                      sections: menuSections,
                    }),
                  },
                ],
              }),
            }),
          },
        },
      },
      { userJid: sock.user?.id || remoteJid, quoted: quotedMsg },
    );

    if (interactiveMsg.message) {
      await sock.relayMessage(remoteJid, interactiveMsg.message, {
        messageId: interactiveMsg.key.id!,
      });
      return true;
    }
  } catch {
    // Fallback handled by caller
  }
  return false;
}

// باقي الدوال كما هي بدون تغيير
