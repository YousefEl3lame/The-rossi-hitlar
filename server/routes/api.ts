import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import { z } from 'zod';
import { getAllCommandDefinitions } from '../commands/catalog.ts';
import { executeBotCommand } from '../commands/engine.ts';
import { BRAND_NAME, BRAND_PLAIN, DEVELOPERS_AR, getEnvConfig } from '../config.ts';
import {
  formatPhoneDisplay,
  generateId,
  generateOpaqueToken,
  getTelegramWebhookSecret,
  hashPassword,
  normalizePhone,
  safeEqual,
  sha256,
  verifyPassword,
} from '../crypto.ts';
import {
  createNotification,
  getDb,
  type LinkMethod,
  type PaymentRequestRow,
  type UserRole,
  type UserRow,
  type WhatsappSessionRow,
  writeAuditLog,
} from '../db.ts';
import { isAiConfigured } from '../services/ai.ts';
import { notifyOwnerAboutPayment } from '../services/messenger.ts';
import { consumeSlidingWindow } from '../services/rateLimit.ts';
import {
  MAX_PROOF_BYTES,
  resolvePaymentProofPath,
  savePaymentProofBuffer,
} from '../services/storage.ts';
import {
  approvePaymentRequest,
  cancelSubscriptionOrPayment,
  createPaymentRequest,
  getEffectiveSettings,
  getUserQuotaSnapshot,
  rejectPaymentRequest,
  setUserQuotaOverride,
  syncUserExpiry,
  updatePlatformSettings,
} from '../services/subscription.ts';
import {
  consumeTelegramWebLoginCode,
  getEffectiveTelegramRuntimeConfig,
  getTelegramStatus,
  processTelegramWebhookUpdate,
  saveTelegramRuntimeSettings,
  startTelegramBot,
  findOrCreateTelegramUser,
  createTelegramWebLoginCode,
  handleTelegramCallbackDecision,
  isAuthorizedTelegramDeveloper,
} from '../services/telegram.ts';
import {
  createWhatsappSessionRecord,
  deleteWhatsappSession,
  disconnectWhatsappSession,
  generateQrDataUrl,
  getActiveSocketsCount,
  sendOtpViaActiveWhatsapp,
  startWhatsappSocket,
} from '../services/whatsapp.ts';
import { getRecentCairoDates } from '../time.ts';

const COOKIE_NAME = 'rh_session';
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

interface AuthedRequest extends Request {
  authUser?: UserRow;
  authSessionId?: string;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PROOF_BYTES },
});

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (key) result[key] = val;
  }
  return result;
}

function isRequestHttps(req: Request): boolean {
  const xfProto = req.headers['x-forwarded-proto'];
  if (typeof xfProto === 'string') {
    return xfProto.split(',')[0].trim() === 'https';
  }
  if (typeof req.headers.origin === 'string' && req.headers.origin.startsWith('https://')) {
    return true;
  }
  return req.secure;
}

function issueAuthSession(req: Request, res: Response, userId: string): void {
  const db = getDb();
  const token = generateOpaqueToken(32);
  const tokenHash = sha256(token);
  const sessionId = generateId('auth');
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;

  db.prepare(
    `INSERT INTO auth_sessions (id, user_id, token_hash, user_agent, ip_address, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sessionId,
    userId,
    tokenHash,
    String(req.headers['user-agent'] || '').slice(0, 200),
    String(req.ip || '').slice(0, 64),
    expiresAt,
    now,
  );

  const https = isRequestHttps(req);
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: https ? 'none' : 'lax',
    secure: https,
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

function clearAuthCookie(req: Request, res: Response): void {
  const https = isRequestHttps(req);
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    sameSite: https ? 'none' : 'lax',
    secure: https,
    path: '/',
  });
}

function resolveUserFromRequest(req: Request): { user: UserRow; sessionId: string } | null {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[COOKIE_NAME];
  if (!rawToken) return null;

  const db = getDb();
  const tokenHash = sha256(rawToken);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT s.id as session_id, u.*
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(tokenHash, now) as (UserRow & { session_id: string }) | undefined;

  if (!row) return null;
  const freshUser = syncUserExpiry(row.id, now);
  if (!freshUser) return null;
  return { user: freshUser, sessionId: row.session_id };
}

function isTemporaryInstallEmail(email: string): boolean {
  const normalized = String(email || "").trim().toLowerCase();
  return normalized.endsWith("@web.local") || normalized.endsWith("@accounts.rossi-hitlar.local");
}

function sanitizeUser(user: UserRow) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    telegramId: user.telegram_id,
    telegramUsername: user.telegram_username,
    phone: user.phone,
    plan: user.plan,
    vipActivatedAt: user.vip_activated_at,
    vipExpiresAt: user.vip_expires_at,
    customCommandLimit: user.custom_command_limit,
    customImageLimit: user.custom_image_limit,
    customVideoLimit: user.custom_video_limit,
    customMaxSessions: user.custom_max_sessions,
    isBanned: Boolean(user.is_banned),
    banReason: user.ban_reason,
    language: user.language,
    createdAt: user.created_at,
  };
}

function sanitizeSession(s: WhatsappSessionRow) {
  return {
    id: s.id,
    userId: s.user_id,
    label: s.label,
    linkMethod: s.link_method,
    pairingPhone: s.pairing_phone,
    pairingCode: s.pairing_code,
    pairingCodeAt: s.pairing_code_at,
    connectedPhone: s.connected_phone,
    connectedPhoneDisplay: formatPhoneDisplay(s.connected_phone),
    status: s.status,
    welcomeSent: Boolean(s.welcome_sent),
    lastError: s.last_error,
    lastQrAt: s.last_qr_at,
    connectedAt: s.connected_at,
    disconnectedAt: s.disconnected_at,
    createdAt: s.created_at,
    updatedAt: s.updated_at,
  };
}

function collectExpectedHosts(req: Request): Set<string> {
  const hosts = new Set<string>();
  const addHostHeader = (raw: string | string[] | undefined) => {
    if (!raw) return;
    const val = Array.isArray(raw) ? raw.join(',') : raw;
    for (const part of val.split(',')) {
      const h = part.trim().split(':')[0].toLowerCase();
      if (h) hosts.add(h);
    }
  };
  addHostHeader(req.headers.host);
  addHostHeader(req.headers['x-forwarded-host']);
  if (req.hostname) hosts.add(req.hostname.toLowerCase());
  const appUrl = getEnvConfig().appUrl;
  if (appUrl) {
    try {
      hosts.add(new URL(appUrl).hostname.toLowerCase());
    } catch {
      // ignore invalid APP_URL
    }
  }
  return hosts;
}

function requireCsrfHeader(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  if (req.path === '/telegram/webhook' || req.path.startsWith('/telegram/installer/')) {
    next();
    return;
  }

  const xrw = req.headers['x-requested-with'];
  if (xrw !== 'XMLHttpRequest') {
    res.status(403).json({ error: 'طلب غير مصرح به (مطلوب ترويسة الحماية).' });
    return;
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const originHost = originUrl.hostname.toLowerCase();
      const expectedHosts = collectExpectedHosts(req);
      const hostHeaderOnly = String(req.headers.host || '').split(':')[0].toLowerCase();
      const isLocalProxyHost =
        hostHeaderOnly === 'localhost' || hostHeaderOnly === '127.0.0.1' || hostHeaderOnly === '0.0.0.0';

      if (!expectedHosts.has(originHost) && !(isLocalProxyHost && originUrl.protocol === 'https:')) {
        res.status(403).json({ error: 'مصدر الطلب (Origin) غير مطابق للمضيف.' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'ترويسة Origin غير صالحة.' });
      return;
    }
  }
  next();
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const resolved = resolveUserFromRequest(req);
  if (!resolved) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
    return;
  }
  req.authUser = resolved.user;
  req.authSessionId = resolved.sessionId;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
    return;
  }
  if (req.authUser.role !== 'owner' && req.authUser.role !== 'admin') {
    res.status(403).json({ error: '⛔ هذه اللوحة مخصصة للمطور والإدارة فقط.' });
    return;
  }
  next();
}

function hasAnyOwner(): boolean {
  const db = getDb();
  const row = db
    .prepare(`SELECT COUNT(*) as c FROM users WHERE role IN ('owner', 'admin')`)
    .get() as { c: number };
  return row.c > 0;
}

export function createApiRouter(): express.Router {
  const router = express.Router();
  router.use(requireCsrfHeader);

  // Private bridge used by the separate subscription bot to request a WhatsApp pairing code.
  router.post('/telegram/installer/pairing', async (req, res) => {
    const expectedSecret = getEnvConfig().telegramInstallerSecret;
    const suppliedSecret = String(req.headers['x-telegram-installer-secret'] || '');
    if (expectedSecret.length < 32 || !safeEqual(suppliedSecret, expectedSecret)) {
      res.status(401).json({ error: 'طلب ربط غير مصرح به.' });
      return;
    }

    const parsed = z.object({
      telegramId: z.string().regex(/^\d{4,20}$/),
      phone: z.string().trim().min(7).max(20),
      username: z.string().trim().max(32).optional(),
      firstName: z.string().trim().max(80).optional(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'معرف تيليجرام أو رقم واتساب غير صالح.' });
      return;
    }

    const phone = normalizePhone(parsed.data.phone);
    if (!phone || phone.length < 10 || phone.length > 15) {
      res.status(400).json({ error: 'اكتب رقم واتساب صحيحاً مع كود الدولة.' });
      return;
    }

    const limit = consumeSlidingWindow({
      bucketKey: `telegram-installer:${parsed.data.telegramId}`,
      limit: 4,
      windowMs: 5 * 60_000,
      userId: `tg:${parsed.data.telegramId}`,
      scope: 'telegram-whatsapp-pairing',
      logOnBlock: true,
    });
    if (!limit.allowed) {
      res.status(429).json({ error: 'محاولات كثيرة. انتظر قليلاً ثم حاول مرة أخرى.' });
      return;
    }

    const user = findOrCreateTelegramUser({
      telegramId: parsed.data.telegramId,
      username: parsed.data.username,
      firstName: parsed.data.firstName,
    });
    const db = getDb();
    const existing = db.prepare(
      `SELECT * FROM whatsapp_sessions
       WHERE user_id = ? AND (
         (status = 'connected' AND connected_phone = ?) OR
         (pairing_phone = ? AND status IN ('initializing', 'pairing_ready', 'reconnecting'))
       )
       ORDER BY updated_at DESC LIMIT 1`,
    ).get(user.id, phone, phone) as WhatsappSessionRow | undefined;

    if (existing?.status === 'connected') {
      res.json({ ok: true, alreadyConnected: true, phone: existing.connected_phone });
      return;
    }

    let session = existing;
    if (!session) {
      const created = createWhatsappSessionRecord({
        userId: user.id,
        label: `Telegram ${formatPhoneDisplay(phone)}`,
        linkMethod: 'pairing',
        pairingPhone: phone,
        channel: 'telegram',
      });
      if (!created.ok) {
        res.status(409).json({ error: created.message });
        return;
      }
      session = created.session;
      void startWhatsappSocket(session.id).catch((err: unknown) => {
        console.error('[Telegram installer] WhatsApp socket start failed:', err);
      });
    }

    for (let attempt = 0; attempt < 45; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const current = db.prepare(
        'SELECT status, pairing_code, connected_phone, last_error FROM whatsapp_sessions WHERE id = ?',
      ).get(session.id) as Pick<WhatsappSessionRow, 'status' | 'pairing_code' | 'connected_phone' | 'last_error'> | undefined;
      if (!current) {
        res.status(404).json({ error: 'جلسة الربط لم تعد موجودة.' });
        return;
      }
      if (current.status === 'pairing_ready' && current.pairing_code) {
        res.json({ ok: true, pairingCode: current.pairing_code, phone, sessionId: session.id });
        return;
      }
      if (current.status === 'connected') {
        res.json({ ok: true, alreadyConnected: true, phone: current.connected_phone || phone, sessionId: session.id });
        return;
      }
      if (current.status === 'error') {
        res.status(502).json({ error: current.last_error || 'تعذر استخراج كود الربط.' });
        return;
      }
    }

    res.status(202).json({ ok: true, pending: true, phone, sessionId: session.id });
  });

  // Private account/payment bridge for the independently deployed Telegram worker.
  const requireTelegramInstallerSecret = (req: Request, res: Response, next: NextFunction) => {
    const expected = getEnvConfig().telegramInstallerSecret;
    const supplied = String(req.headers['x-telegram-installer-secret'] || '');
    if (expected.length < 32 || !safeEqual(supplied, expected)) {
      res.status(401).json({ error: 'طلب غير مصرح به.' });
      return;
    }
    next();
  };

  router.post('/telegram/installer/delete-session', requireTelegramInstallerSecret, async (req, res) => {
    const parsed = z.object({
      telegramId: z.string().regex(/^\d{4,20}$/),
      sessionId: z.string().trim().min(1).max(100),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات حذف الجلسة غير صالحة.' });
      return;
    }
    try {
      const user = findOrCreateTelegramUser({ telegramId: parsed.data.telegramId });
      const owned = getDb().prepare(
        'SELECT id FROM whatsapp_sessions WHERE id = ? AND user_id = ?',
      ).get(parsed.data.sessionId, user.id) as { id: string } | undefined;
      if (!owned) {
        res.status(404).json({ error: 'الجلسة غير موجودة في حسابك.' });
        return;
      }
      await deleteWhatsappSession(owned.id);
      res.json({ ok: true, message: 'تم حذف جلسة واتساب من حسابك.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حذف الجلسة.' });
    }
  });

  router.post('/telegram/installer/account', requireTelegramInstallerSecret, (req, res) => {
    const parsed = z.object({
      telegramId: z.string().regex(/^\d{4,20}$/),
      username: z.string().trim().max(32).optional(),
      firstName: z.string().trim().max(80).optional(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات حساب تيليجرام غير صالحة.' });
      return;
    }
    const user = findOrCreateTelegramUser(parsed.data);
    const quota = getUserQuotaSnapshot(user.id);
    const sessions = getDb().prepare(
      'SELECT id, pairing_phone, connected_phone, status FROM whatsapp_sessions WHERE user_id = ? ORDER BY created_at DESC',
    ).all(user.id) as Array<{ id: string; pairing_phone: string | null; connected_phone: string | null; status: string }>;
    const pendingPayment = getDb().prepare(
      "SELECT id, order_code, amount_egp, payment_method, status, created_at FROM payment_requests WHERE user_id = ? AND status = 'Pending' ORDER BY created_at DESC LIMIT 1",
    ).get(user.id) as { id: string; order_code: string; amount_egp: number; payment_method: string; status: string; created_at: number } | undefined;
    const settings = getEffectiveSettings();
    res.json({
      ok: true,
      user: { id: user.id, displayName: user.display_name, plan: user.plan, vipExpiresAt: user.vip_expires_at, isBanned: Boolean(user.is_banned) },
      quota: {
        commandsUsed: quota.commandsUsed,
        commandsLimit: quota.commandsLimit,
        sessionsTotal: quota.sessionsTotal,
        maxSessions: quota.maxSessions,
      },
      sessions,
      pendingPayment: pendingPayment || null,
      pricing: { vipPriceEgp: settings.vipPriceEgp, vipDurationDays: settings.vipDurationDays, receiverNumber: settings.vodafoneCashNumber },
    });
  });

  router.post('/telegram/installer/web-code', requireTelegramInstallerSecret, (req, res) => {
    const parsed = z.object({
      telegramId: z.string().regex(/^\d{4,20}$/),
      username: z.string().trim().max(32).optional(),
      firstName: z.string().trim().max(80).optional(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات حساب تيليجرام غير صالحة.' });
      return;
    }
    const user = findOrCreateTelegramUser(parsed.data);
    const code = createTelegramWebLoginCode(user.id);
    res.json({ ok: true, code, expiresInSeconds: 600 });
  });

  router.post('/telegram/installer/admin-summary', requireTelegramInstallerSecret, (req, res) => {
    const parsed = z.object({ telegramId: z.string().regex(/^\d{4,20}$/) }).safeParse(req.body);
    if (!parsed.success || !isAuthorizedTelegramDeveloper(parsed.data.telegramId)) {
      res.status(403).json({ error: 'غير مصرح لك بفتح لوحة الإدارة.' });
      return;
    }
    const db = getDb();
    const pending = db.prepare("SELECT COUNT(*) AS count FROM payment_requests WHERE status = 'Pending'").get() as { count: number };
    const approved = db.prepare("SELECT COUNT(*) AS count FROM payment_requests WHERE status = 'Approved'").get() as { count: number };
    const rejected = db.prepare("SELECT COUNT(*) AS count FROM payment_requests WHERE status = 'Rejected'").get() as { count: number };
    const settings = getEffectiveSettings();
    res.json({
      ok: true,
      payments: { pending: pending.count, approved: approved.count, rejected: rejected.count },
      pricing: { vipPriceEgp: settings.vipPriceEgp, vipDurationDays: settings.vipDurationDays, receiverNumber: settings.vodafoneCashNumber },
    });
  });

  router.post('/telegram/installer/payment-proof', requireTelegramInstallerSecret, upload.single('proof'), async (req, res) => {
    const parsed = z.object({
      telegramId: z.string().regex(/^\d{4,20}$/),
      username: z.string().trim().max(32).optional(),
      firstName: z.string().trim().max(80).optional(),
      senderPhone: z.string().trim().min(7).max(20),
      paymentMethod: z.enum(['فودافون كاش', 'اتصالات كاش', 'أورانج كاش', 'وي باي']),
      whatsappNumber: z.string().trim().max(20).optional(),
    }).safeParse(req.body);
    if (!parsed.success || !req.file) {
      res.status(400).json({ error: 'بيانات الدفع أو صورة الإيصال غير مكتملة.' });
      return;
    }
    try {
      const user = findOrCreateTelegramUser({
        telegramId: parsed.data.telegramId,
        username: parsed.data.username,
        firstName: parsed.data.firstName,
      });
      const saved = savePaymentProofBuffer(req.file.buffer);
      const payment = createPaymentRequest({
        userId: user.id,
        proofFilename: saved.filename,
        proofMime: saved.mime,
        senderPhone: parsed.data.senderPhone,
        whatsappNumber: parsed.data.whatsappNumber,
        source: 'telegram',
        paymentMethod: parsed.data.paymentMethod,
      });
      await notifyOwnerAboutPayment(payment.id);
      res.status(201).json({
        ok: true,
        payment: { id: payment.id, orderCode: payment.order_code, amountEgp: payment.amount_egp, status: payment.status },
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تسجيل طلب الدفع.' });
    }
  });

  router.post('/telegram/installer/payment-decision', requireTelegramInstallerSecret, (req, res) => {
    const parsed = z.object({
      telegramId: z.string().regex(/^\d{4,20}$/),
      firstName: z.string().trim().max(80).optional(),
      action: z.enum(['approve', 'reject']),
      paymentId: z.string().trim().min(1).max(100),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات مراجعة الدفع غير صالحة.' });
      return;
    }
    const result = handleTelegramCallbackDecision({
      actorTelegramId: parsed.data.telegramId,
      actorName: parsed.data.firstName,
      action: parsed.data.action,
      targetId: parsed.data.paymentId,
    });
    if (!result.authorized) {
      res.status(403).json({ error: result.text });
      return;
    }
    if (!result.ok) {
      res.status(409).json({ error: result.text });
      return;
    }
    res.json({ ok: true, message: result.text });
  });

  // Health endpoint
  router.get('/health', (_req, res) => {
    const db = getDb();
    db.prepare('SELECT 1').get();
    res.json({
      ok: true,
      brand: BRAND_PLAIN,
      activeWhatsappSockets: getActiveSocketsCount(),
      telegram: getTelegramStatus(),
      aiConfigured: isAiConfigured(),
      now: Date.now(),
    });
  });

  // Public overview
  router.get('/public/overview', (_req, res) => {
    const settings = getEffectiveSettings();
    const commands = getAllCommandDefinitions();
    const categories = new Map<string, number>();
    for (const c of commands) {
      categories.set(c.category, (categories.get(c.category) ?? 0) + 1);
    }
    res.json({
      brandName: BRAND_NAME,
      brandPlain: BRAND_PLAIN,
      developers: DEVELOPERS_AR,
      telegram: getTelegramStatus(),
      aiConfigured: isAiConfigured(),
      needsOwnerSetup: !hasAnyOwner(),
      freePlan: {
        dailyCommands: settings.freeDailyCommandLimit,
        dailyImages: settings.freeDailyImageLimit,
        dailyVideos: settings.freeDailyVideoLimit,
        maxWhatsappSessions: settings.freeMaxWhatsappSessions,
      },
      vipPlan: {
        priceEgp: settings.vipPriceEgp,
        durationDays: settings.vipDurationDays,
        commandLimit: 'UNLIMITED',
        maxWhatsappSessions: settings.vipMaxWhatsappSessions,
        supportPriority: settings.vipSupportPriority,
        antiAbuseProtection: settings.vipAntiAbuseProtection,
        autoRenew: settings.vipAutoRenew,
        paymentMethod: 'Vodafone Cash',
        vodafoneCashNumber: settings.vodafoneCashNumber,
      },
      ownerContactPhone: settings.ownerContactPhone,
      totalCommands: commands.length,
      categories: [...categories.entries()].map(([name, count]) => ({ name, count })),
    });
  });

  // Telegram Webhook (strict header secret verification)
  router.post('/telegram/webhook', async (req, res) => {
    const runtime = getEffectiveTelegramRuntimeConfig();
    if (!runtime.botToken) {
      res.status(503).json({ ok: false });
      return;
    }
    const headerSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '');
    const expected = getTelegramWebhookSecret(runtime.botToken);
    if (!safeEqual(headerSecret, expected)) {
      res.status(403).json({ ok: false });
      return;
    }
    try {
      await processTelegramWebhookUpdate(req.body);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false });
    }
  });

  // Auth Bootstrap Status
  router.get('/auth/bootstrap-status', (_req, res) => {
    const cfg = getEnvConfig();
    res.json({
      needsOwnerSetup: !hasAnyOwner(),
      hasPasswordEnv: Boolean(cfg.dashboardPassword),
    });
  });

  // First-time Owner Bootstrap
  const claimSchema = z.object({
    username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_]+$/),
    email: z.string().trim().email().max(120),
    displayName: z.string().trim().min(2).max(60),
    password: z.string().min(8).max(128),
    telegramId: z.string().trim().max(30).optional(),
    phone: z.string().trim().max(30).optional(),
  });

  router.post('/auth/claim-admin', (req, res) => {
    if (hasAnyOwner()) {
      res.status(403).json({ error: 'تم إعداد حساب المالك الرئيسي مسبقاً. يرجى تسجيل الدخول.' });
      return;
    }
    const parsed = claimSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات إعداد المالك غير صالحة. تأكد من صحة البريد وكلمة المرور (8 أحرف على الأقل).' });
      return;
    }

    const { username, email, displayName, password, telegramId, phone } = parsed.data;
    const db = getDb();
    const now = Date.now();
    const id = generateId('own');
    const normPhone = phone ? normalizePhone(phone) : null;

    try {
      db.transaction(() => {
        if (hasAnyOwner()) {
          throw new Error('ALREADY_CLAIMED');
        }
        db.prepare(
          `INSERT INTO users (id, username, email, display_name, password_hash, role, telegram_id, phone, plan, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'owner', ?, ?, 'vip', ?, ?)`,
        ).run(
          id,
          username.toLowerCase(),
          email.toLowerCase(),
          displayName,
          hashPassword(password),
          telegramId || null,
          normPhone || null,
          now,
          now,
        );
        if (telegramId && /^\d{4,20}$/.test(telegramId)) {
          db.prepare(`UPDATE developers SET telegram_id = ? WHERE id = 'dev_yousef'`).run(telegramId);
          saveTelegramRuntimeSettings({
            ownerId: telegramId,
            actor: { id, label: displayName },
          });
        }
        writeAuditLog({
          actorId: id,
          actorLabel: displayName,
          channel: 'web',
          action: 'owner.bootstrapped',
          targetType: 'user',
          targetId: id,
          nowMs: now,
        });
      })();

      const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
      issueAuthSession(req, res, owner.id);
      res.status(201).json({ user: sanitizeUser(owner) });
    } catch (err) {
      if (err instanceof Error && err.message === 'ALREADY_CLAIMED') {
        res.status(403).json({ error: 'تم إعداد حساب المالك مسبقاً.' });
        return;
      }
      res.status(409).json({ error: 'اسم المستخدم أو البريد مسجل بالفعل.' });
    }
  });

  // Register client
  const registerSchema = z.object({
    username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_]+$/),
    email: z.string().trim().email().max(120),
    displayName: z.string().trim().min(2).max(60),
    password: z.string().min(6).max(128),
    phone: z.string().trim().max(30).optional(),
  });

  router.post('/auth/register', (req, res) => {
    const rl = consumeSlidingWindow({
      bucketKey: `auth:reg:${req.ip || 'local'}`,
      limit: 12,
      windowMs: 60_000,
      scope: 'register',
    });
    if (!rl.allowed) {
      res.status(429).json({ error: 'محاولات تسجيل كثيرة. يرجى الانتظار قليلاً.' });
      return;
    }

    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'يرجى التأكد من صحة البيانات: اسم المستخدم بالإنجليزية دون مسافات وبريد صحيح.' });
      return;
    }

    const { username, email, displayName, password, phone } = parsed.data;
    const db = getDb();
    const existing = db
      .prepare('SELECT id FROM users WHERE username = ? OR email = ? LIMIT 1')
      .get(username.toLowerCase(), email.toLowerCase()) as { id: string } | undefined;
    if (existing) {
      res.status(409).json({ error: 'اسم المستخدم أو البريد الإلكتروني مستخدم بالفعل.' });
      return;
    }

    const id = generateId('usr');
    const now = Date.now();
    const normPhone = phone ? normalizePhone(phone) : null;
    db.prepare(
      `INSERT INTO users (id, username, email, display_name, password_hash, role, phone, plan, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'client', ?, 'free', ?, ?)`,
    ).run(id, username.toLowerCase(), email.toLowerCase(), displayName, hashPassword(password), normPhone, now, now);

    createNotification(
      id,
      `مرحباً بك في ${BRAND_NAME}`,
      'تم إنشاء حسابك بنجاح على الباقة المجانية. يمكنك ربط رقم واتساب بالكود أو QR Code الآن.',
      'success',
      now,
    );
    writeAuditLog({
      actorId: id,
      actorLabel: displayName,
      channel: 'web',
      action: 'user.registered',
      targetType: 'user',
      targetId: id,
      nowMs: now,
    });

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
    issueAuthSession(req, res, user.id);
    res.status(201).json({ user: sanitizeUser(user) });
  });

  // WhatsApp OTP Registration (Send & Verify)
  const OTP_TTL_MS = 5 * 60_000;
  const OTP_COOLDOWN_MS = 60_000;
  const OTP_MAX_ATTEMPTS = 5;

  const sendOtpSchema = z.object({
    phone: z.string().trim().min(8).max(30),
  });

  const handleSendRegisterOtp = async (req: Request, res: Response) => {
    const rl = consumeSlidingWindow({
      bucketKey: `auth:otp-send:${req.ip || 'local'}`,
      limit: 10,
      windowMs: 60_000,
      scope: 'register_send_otp',
    });
    if (!rl.allowed) {
      res.status(429).json({ ok: false, error: 'محاولات إرسال متكررة. يرجى الانتظار دقيقة.' });
      return;
    }

    const parsed = sendOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'أدخل رقم واتساب صحيح مع رمز الدولة (مثال: 201234567890).' });
      return;
    }

    const normPhone = normalizePhone(parsed.data.phone);
    if (!normPhone || normPhone.length < 10 || normPhone.length > 15) {
      res.status(400).json({ ok: false, error: 'رقم الواتساب غير صالح. تأكد من كتابة الرقم مع كود الدولة.' });
      return;
    }

    const auth = resolveUserFromRequest(req);
    if (!auth) {
      res.status(401).json({ ok: false, error: 'ابدأ بتنصيب البوت وربط واتساب أولاً، ثم أكمل إنشاء الحساب.' });
      return;
    }

    const db = getDb();
    const ownedSessions = db
      .prepare(`SELECT id, connected_phone FROM whatsapp_sessions WHERE user_id = ? AND status = 'connected'`)
      .all(auth.user.id) as Array<{ id: string; connected_phone: string | null }>;
    const linkedSession = ownedSessions.find((session) => normalizePhone(session.connected_phone) === normPhone);
    if (!linkedSession) {
      res.status(409).json({
        ok: false,
        error: 'اربط رقم واتساب بحسابك أولاً وانتظر ظهور حالة «متصل»، ثم اطلب كود التحقق.',
      });
      return;
    }
    if (auth.user.phone && auth.user.phone !== normPhone) {
      res.status(409).json({ ok: false, error: 'استخدم رقم واتساب المرتبط بحسابك.' });
      return;
    }

    const existingPhoneUser = db
      .prepare('SELECT id, email FROM users WHERE phone = ? LIMIT 1')
      .get(normPhone) as { id: string; email: string } | undefined;
    if (existingPhoneUser && existingPhoneUser.id !== auth.user.id) {
      res.status(409).json({ ok: false, error: 'رقم الواتساب مسجل بالفعل على حساب آخر.' });
      return;
    }
    if (existingPhoneUser && !isTemporaryInstallEmail(existingPhoneUser.email)) {
      res.status(409).json({ ok: false, error: 'الحساب موثق بالفعل. سجل الدخول بدلاً من إنشاء حساب جديد.' });
      return;
    }
    if (!existingPhoneUser) {
      db.prepare(`UPDATE users SET phone = ?, updated_at = ? WHERE id = ? AND (phone IS NULL OR phone = '')`)
        .run(normPhone, Date.now(), auth.user.id);
    }

    const now = Date.now();
    const prevOtp = db
      .prepare('SELECT last_sent_at FROM phone_otp_codes WHERE phone = ?')
      .get(normPhone) as { last_sent_at: number } | undefined;

    if (prevOtp && now - prevOtp.last_sent_at < OTP_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_COOLDOWN_MS - (now - prevOtp.last_sent_at)) / 1000);
      res.status(429).json({
        ok: false,
        error: `يرجى الانتظار ${waitSec} ثانية قبل طلب كود تحقق جديد.`,
      });
      return;
    }

    const otpCode = String(crypto.randomInt(100000, 1000000));
    const delivery = await sendOtpViaActiveWhatsapp(normPhone, otpCode, linkedSession.id);
    if (!delivery.sent) {
      res.status(503).json({
        ok: false,
        code: delivery.reason || 'NO_ACTIVE_WHATSAPP_SOCKET',
        error:
          'لا توجد جلسة واتساب متصلة حالياً لإرسال الكود. يمكنك التسجيل بالبريد الإلكتروني أو ربط رقم واتساب أولاً من الصفحة الرئيسية.',
      });
      return;
    }

    const codeHash = sha256(`${normPhone}:${otpCode}`);
    db.prepare('DELETE FROM phone_otp_codes WHERE expires_at <= ?').run(now);
    db.prepare(
      `INSERT INTO phone_otp_codes (phone, code_hash, attempts, expires_at, last_sent_at, created_at)
       VALUES (?, ?, 0, ?, ?, ?)
       ON CONFLICT(phone) DO UPDATE SET
         code_hash = excluded.code_hash,
         attempts = 0,
         expires_at = excluded.expires_at,
         last_sent_at = excluded.last_sent_at`,
    ).run(normPhone, codeHash, now + OTP_TTL_MS, now, now);

    res.json({
      ok: true,
      phone: normPhone,
      message: 'تم إرسال كود التحقق (6 أرقام) إلى رقم الواتساب الخاص بك.',
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    });
  };

  router.post('/auth/register/send-otp', handleSendRegisterOtp);
  router.post('/register/send-otp', handleSendRegisterOtp);

  const verifyOtpSchema = z.object({
    phone: z.string().trim().min(8).max(30),
    code: z.string().trim().regex(/^\d{6}$/),
    password: z.string().min(6).max(128),
    displayName: z.string().trim().max(60).optional(),
  });

  const handleVerifyRegisterOtp = (req: Request, res: Response) => {
    const rl = consumeSlidingWindow({
      bucketKey: `auth:otp-verify:${req.ip || 'local'}`,
      limit: 15,
      windowMs: 60_000,
      scope: 'register_verify_otp',
    });
    if (!rl.allowed) {
      res.status(429).json({ ok: false, error: 'محاولات تحقق كثيرة. يرجى الانتظار دقيقة.' });
      return;
    }

    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'تأكد من إدخال رقم الواتساب وكود التحقق (6 أرقام) وكلمة مرور (6 أحرف على الأقل).' });
      return;
    }

    const normPhone = normalizePhone(parsed.data.phone);
    if (!normPhone || normPhone.length < 10 || normPhone.length > 15) {
      res.status(400).json({ ok: false, error: 'رقم الواتساب غير صالح.' });
      return;
    }

    const auth = resolveUserFromRequest(req);
    if (!auth) {
      res.status(401).json({ ok: false, error: 'انتهت جلسة التنصيب. سجل دخولك وأعد المحاولة.' });
      return;
    }

    const db = getDb();
    const existingPhoneUser = db
      .prepare('SELECT id, email, display_name FROM users WHERE phone = ? LIMIT 1')
      .get(normPhone) as { id: string; email: string; display_name: string } | undefined;
    if (!existingPhoneUser || existingPhoneUser.id !== auth.user.id || !isTemporaryInstallEmail(existingPhoneUser.email)) {
      res.status(409).json({ ok: false, error: 'لا يوجد حساب تنصيب مؤقت مرتبط بهذا الرقم. ابدأ بالتنصيب أولاً.' });
      return;
    }

    const now = Date.now();
    const otpRow = db
      .prepare('SELECT * FROM phone_otp_codes WHERE phone = ?')
      .get(normPhone) as
      | { phone: string; code_hash: string; attempts: number; expires_at: number; last_sent_at: number; created_at: number }
      | undefined;

    if (!otpRow) {
      res.status(400).json({ ok: false, error: 'لم يتم طلب كود تحقق لهذا الرقم. اضغط إرسال الكود أولاً.' });
      return;
    }

    if (otpRow.expires_at <= now) {
      db.prepare('DELETE FROM phone_otp_codes WHERE phone = ?').run(normPhone);
      res.status(400).json({ ok: false, error: 'انتهت صلاحية كود التحقق. يرجى طلب كود جديد.' });
      return;
    }

    if (otpRow.attempts >= OTP_MAX_ATTEMPTS) {
      db.prepare('DELETE FROM phone_otp_codes WHERE phone = ?').run(normPhone);
      res.status(429).json({ ok: false, error: 'تم استنفاد محاولات التحقق. اطلب كوداً جديداً.' });
      return;
    }

    const expectedHash = sha256(`${normPhone}:${parsed.data.code}`);
    if (!safeEqual(otpRow.code_hash, expectedHash)) {
      db.prepare('UPDATE phone_otp_codes SET attempts = attempts + 1 WHERE phone = ?').run(normPhone);
      res.status(401).json({ ok: false, error: 'كود التحقق غير صحيح.' });
      return;
    }

    let userId: string;
    const displayName =
      parsed.data.displayName?.trim() || existingPhoneUser?.display_name || formatPhoneDisplay(normPhone);

    if (existingPhoneUser) {
      userId = existingPhoneUser.id;
      const upgradedEmail = `wa_${normPhone}_${userId.slice(-4)}@wa.local`;
      db.transaction(() => {
        db.prepare('DELETE FROM phone_otp_codes WHERE phone = ?').run(normPhone);
        db.prepare(
          `UPDATE users SET password_hash = ?, display_name = ?, email = ?, updated_at = ? WHERE id = ?`,
        ).run(hashPassword(parsed.data.password), displayName, upgradedEmail, now, userId);

        createNotification(
          userId,
          `تم تأكيد الحساب في ${BRAND_NAME}`,
          'تم التحقق من رقم الواتساب وتعيين كلمة المرور بنجاح. يمكنك الدخول برقمك في أي وقت.',
          'success',
          now,
        );
        writeAuditLog({
          actorId: userId,
          actorLabel: displayName,
          channel: 'web',
          action: 'user.claimed_otp',
          targetType: 'user',
          targetId: userId,
          details: { phone: normPhone },
          nowMs: now,
        });
      })();
    } else {
      userId = generateId('usr');
      let username = `wa_${normPhone}`;
      const existingUsername = db.prepare('SELECT id FROM users WHERE username = ? LIMIT 1').get(username) as
        | { id: string }
        | undefined;
      if (existingUsername) {
        username = `wa_${normPhone}_${userId.slice(-4)}`;
      }
      let email = `${username}@wa.local`;
      const existingEmail = db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(email) as
        | { id: string }
        | undefined;
      if (existingEmail) {
        email = `${username}_${userId.slice(-4)}@wa.local`;
      }

      db.transaction(() => {
        db.prepare('DELETE FROM phone_otp_codes WHERE phone = ?').run(normPhone);
        db.prepare(
          `INSERT INTO users (id, username, email, display_name, password_hash, role, phone, plan, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'client', ?, 'free', ?, ?)`,
        ).run(userId, username, email, displayName, hashPassword(parsed.data.password), normPhone, now, now);

        createNotification(
          userId,
          `مرحباً بك في ${BRAND_NAME}`,
          'تم تأكيد رقم الواتساب وإنشاء حسابك بنجاح على الباقة المجانية.',
          'success',
          now,
        );
        writeAuditLog({
          actorId: userId,
          actorLabel: displayName,
          channel: 'web',
          action: 'user.registered_otp',
          targetType: 'user',
          targetId: userId,
          details: { phone: normPhone },
          nowMs: now,
        });
      })();
    }

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow;
    issueAuthSession(req, res, user.id);
    res.status(201).json({
      ok: true,
      message: 'تم التحقق وإنشاء الحساب بنجاح.',
      user: sanitizeUser(user),
    });
  };

  router.post('/auth/register/verify', handleVerifyRegisterOtp);
  router.post('/register/verify', handleVerifyRegisterOtp);

  // Login (supports username, email, or WhatsApp phone)
  const loginSchema = z.object({
    identifier: z.string().trim().min(2).max(120),
    password: z.string().min(1).max(128),
  });

  router.post('/auth/login', (req, res) => {
    const rl = consumeSlidingWindow({
      bucketKey: `auth:login:${req.ip || 'local'}`,
      limit: 20,
      windowMs: 60_000,
      scope: 'login',
    });
    if (!rl.allowed) {
      res.status(429).json({ error: 'محاولات دخول متكررة. يرجى الانتظار دقيقة واحدة.' });
      return;
    }

    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'أدخل رقم الواتساب أو البريد الإلكتروني أو اسم المستخدم وكلمة المرور.' });
      return;
    }

    const { identifier, password } = parsed.data;
    const db = getDb();
    const looksLikePhone = /^\+?[\d\s\-()]+$/.test(identifier);
    const normPhone = looksLikePhone ? normalizePhone(identifier) : '';

    const user =
      normPhone.length >= 10 && normPhone.length <= 15
        ? (db
            .prepare('SELECT * FROM users WHERE username = ? OR email = ? OR phone = ? LIMIT 1')
            .get(identifier.toLowerCase(), identifier.toLowerCase(), normPhone) as UserRow | undefined)
        : (db
            .prepare('SELECT * FROM users WHERE username = ? OR email = ? LIMIT 1')
            .get(identifier.toLowerCase(), identifier.toLowerCase()) as UserRow | undefined);

    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'بيانات الدخول غير صحيحة.' });
      return;
    }

    const synced = syncUserExpiry(user.id) ?? user;
    issueAuthSession(req, res, synced.id);
    res.json({ ok: true, user: sanitizeUser(synced) });
  });

  router.post('/auth/logout', (req, res) => {
    const resolved = resolveUserFromRequest(req);
    if (resolved) {
      getDb().prepare('DELETE FROM auth_sessions WHERE id = ?').run(resolved.sessionId);
    }
    clearAuthCookie(req, res);
    res.json({ ok: true });
  });

  router.post('/auth/telegram-code', (req, res) => {
    const rl = consumeSlidingWindow({
      bucketKey: `auth:tgcode:${req.ip || 'local'}`,
      limit: 12,
      windowMs: 60_000,
      scope: 'telegram_code_login',
    });
    if (!rl.allowed) {
      res.status(429).json({ error: 'محاولات كثيرة. يرجى الانتظار دقيقة.' });
      return;
    }
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const user = consumeTelegramWebLoginCode(code);
    if (!user) {
      res.status(401).json({ error: 'كود الدخول غير صحيح أو منتهي الصلاحية. اطلب كوداً جديداً من /web في البوت.' });
      return;
    }
    issueAuthSession(req, res, user.id);
    res.json({ user: sanitizeUser(user) });
  });

  router.get('/auth/me', (req, res) => {
    const resolved = resolveUserFromRequest(req);
    if (!resolved) {
      res.status(401).json({ error: 'غير مسجل الدخول.' });
      return;
    }
    res.json({
      user: sanitizeUser(resolved.user),
      quota: getUserQuotaSnapshot(resolved.user.id),
    });
  });

  // ─────────────── Client Routes ───────────────

  router.get('/client/dashboard', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const db = getDb();
    const settings = getEffectiveSettings();
    const quota = getUserQuotaSnapshot(user.id);
    const sessions = db
      .prepare('SELECT * FROM whatsapp_sessions WHERE user_id = ? ORDER BY created_at DESC')
      .all(user.id) as WhatsappSessionRow[];
    const payments = db
      .prepare('SELECT * FROM payment_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 15')
      .all(user.id) as PaymentRequestRow[];
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
      .all(user.id);
    const tickets = db
      .prepare('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 15')
      .all(user.id);

    res.json({
      user: sanitizeUser(user),
      quota,
      sessions: sessions.map(sanitizeSession),
      payments,
      notifications,
      tickets,
      telegram: getTelegramStatus(),
      vipOffer: {
        priceEgp: settings.vipPriceEgp,
        durationDays: settings.vipDurationDays,
        maxWhatsappSessions: settings.vipMaxWhatsappSessions,
        vodafoneCashNumber: settings.vodafoneCashNumber,
        ownerContactPhone: settings.ownerContactPhone,
        supportPriority: settings.vipSupportPriority,
        autoRenew: settings.vipAutoRenew,
      },
    });
  });

  router.post('/client/notifications/read', requireAuth, (req: AuthedRequest, res) => {
    getDb().prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.authUser!.id);
    res.json({ ok: true });
  });

  // Instant 1-step Pairing Code / QR start from website landing
  const quickPairSchema = z.object({
    linkMethod: z.enum(['qr', 'pairing']).default('pairing'),
    pairingPhone: z.string().trim().max(32).optional(),
    displayName: z.string().trim().max(48).optional(),
    botNickname: z.string().trim().min(1).max(24).optional(),
    insultReplies: z.boolean().default(false),
  });

  router.post('/sessions/quick-pair', (req, res) => {
    const rl = consumeSlidingWindow({
      bucketKey: `quickpair:${req.ip || 'local'}`,
      limit: 8,
      windowMs: 60_000,
      scope: 'quick_pair',
    });
    if (!rl.allowed) {
      res.status(429).json({ error: 'محاولات كثيرة. يرجى الانتظار دقيقة واحدة.' });
      return;
    }

    const parsed = quickPairSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات الربط غير صالحة.' });
      return;
    }

    const linkMethod: LinkMethod = parsed.data.linkMethod === 'qr' ? 'qr' : 'pairing';
    let normPhone: string | null = null;
    if (linkMethod === 'pairing') {
      const rawPhone = String(parsed.data.pairingPhone || '').trim();
      if (!/^[1-9]\d{9,14}$/.test(rawPhone)) {
        res.status(400).json({
          error: 'اكتب الرقم بالأرقام فقط، مع كود الدولة في البداية وبدون علامة +. مثال: 201012345678.',
        });
        return;
      }
      normPhone = normalizePhone(rawPhone);
      if (!normPhone || normPhone.length < 10 || normPhone.length > 15) {
        res.status(400).json({ error: 'رقم واتساب غير صالح.' });
        return;
      }
    }

    const db = getDb();

    // If caller already has a valid auth cookie, create the session directly under their account
    const existingAuth = resolveUserFromRequest(req);
    if (existingAuth) {
      const created = createWhatsappSessionRecord({
        userId: existingAuth.user.id,
        label: linkMethod === 'pairing' ? 'ربط بالكود' : 'ربط QR',
        linkMethod,
        pairingPhone: normPhone,
        channel: 'web',
      });
      if (!created.ok) {
        res.status(created.code === 'INVALID_PHONE' ? 400 : 403).json({ error: created.message });
        return;
      }
      db.prepare('INSERT OR IGNORE INTO session_settings (session_id, updated_at) VALUES (?, ?)').run(created.session.id, Date.now());
      db.prepare('UPDATE session_settings SET profanity_replies = ?, updated_at = ? WHERE session_id = ?').run(parsed.data.insultReplies ? 1 : 0, Date.now(), created.session.id);
      if (parsed.data.botNickname) db.prepare('UPDATE session_settings SET bot_nickname = ?, updated_at = ? WHERE session_id = ?').run(parsed.data.botNickname, Date.now(), created.session.id);
      void startWhatsappSocket(created.session.id);
      res.status(201).json({ user: sanitizeUser(existingAuth.user), session: sanitizeSession(created.session) });
      return;
    }

    if (normPhone) {
      const conflictUser = db
        .prepare('SELECT id FROM users WHERE phone = ? LIMIT 1')
        .get(normPhone) as { id: string } | undefined;
      const conflictSession = db
        .prepare(`SELECT id FROM whatsapp_sessions WHERE connected_phone = ? AND status != 'logged_out' LIMIT 1`)
        .get(normPhone) as { id: string } | undefined;
      if (conflictUser || conflictSession) {
        res.status(409).json({
          error:
            'هذا الرقم مسجل بالفعل على حساب بالمنصة. يرجى تسجيل الدخول (أو استخدام كود /web من بوت تيليجرام) لإدارته.',
        });
        return;
      }
    }

    const userId = generateId('usr');
    const suffix = generateOpaqueToken(6).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    const username = `wa_${suffix || userId.slice(-6)}`;
    const email = `${username}@web.local`;
    const displayName = (parsed.data.displayName || (normPhone ? `+${normPhone}` : 'مستخدم جديد')).slice(0, 48);
    const now = Date.now();

    db.prepare(
      `INSERT INTO users (id, username, email, display_name, password_hash, role, phone, plan, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'client', ?, 'free', ?, ?)`,
    ).run(userId, username, email, displayName, hashPassword(generateOpaqueToken(24)), normPhone, now, now);

    const created = createWhatsappSessionRecord({
      userId,
      label: linkMethod === 'pairing' ? 'جلسة كود مباشر' : 'جلسة QR',
      linkMethod,
      pairingPhone: normPhone,
      channel: 'web',
    });

    if (!created.ok) {
      res.status(400).json({ error: created.message });
      return;
    }

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow;
    issueAuthSession(req, res, userRow.id);
    db.prepare('INSERT OR IGNORE INTO session_settings (session_id, updated_at) VALUES (?, ?)').run(created.session.id, Date.now());
    db.prepare('UPDATE session_settings SET profanity_replies = ?, updated_at = ? WHERE session_id = ?').run(parsed.data.insultReplies ? 1 : 0, Date.now(), created.session.id);
    if (parsed.data.botNickname) db.prepare('UPDATE session_settings SET bot_nickname = ?, updated_at = ? WHERE session_id = ?').run(parsed.data.botNickname, Date.now(), created.session.id);
    void startWhatsappSocket(created.session.id);
    res.status(201).json({ user: sanitizeUser(userRow), session: sanitizeSession(created.session) });
  });

  // Client WhatsApp Sessions (supports both QR and Pairing Code)
  router.get('/sessions', requireAuth, (req: AuthedRequest, res) => {
    const rows = getDb()
      .prepare('SELECT * FROM whatsapp_sessions WHERE user_id = ? ORDER BY created_at DESC')
      .all(req.authUser!.id) as WhatsappSessionRow[];
    res.json({ sessions: rows.map(sanitizeSession) });
  });

  const createSessionSchema = z.object({
    label: z.string().trim().max(48).optional(),
    linkMethod: z.enum(['qr', 'pairing']).optional(),
    pairingPhone: z.string().trim().max(32).optional(),
    botNickname: z.string().trim().min(1).max(24).optional(),
  });

  router.post('/sessions', requireAuth, (req: AuthedRequest, res) => {
    const db = getDb();
    const parsed = createSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات إنشاء الجلسة غير صالحة.' });
      return;
    }

    const linkMethod: LinkMethod = parsed.data.linkMethod === 'pairing' ? 'pairing' : 'qr';
    const created = createWhatsappSessionRecord({
      userId: req.authUser!.id,
      label: parsed.data.label,
      linkMethod,
      pairingPhone: parsed.data.pairingPhone,
      channel: 'web',
    });

    if (!created.ok) {
      const code = created.code === 'INVALID_PHONE' ? 400 : 403;
      res.status(code).json({ error: created.message, code: created.code });
      return;
    }

    db.prepare('INSERT OR IGNORE INTO session_settings (session_id, updated_at) VALUES (?, ?)').run(created.session.id, Date.now());
    if (parsed.data.botNickname) db.prepare('UPDATE session_settings SET bot_nickname = ?, updated_at = ? WHERE session_id = ?').run(parsed.data.botNickname, Date.now(), created.session.id);
    void startWhatsappSocket(created.session.id);
    res.status(201).json({ session: sanitizeSession(created.session) });
  });

  router.get('/sessions/:id/settings', requireAuth, (req: AuthedRequest, res) => {
    const db = getDb();
    const session = db
      .prepare('SELECT s.id, s.user_id, u.email, COALESCE(au.is_verified, 0) AS is_verified FROM whatsapp_sessions s JOIN users u ON u.id = s.user_id LEFT JOIN auth_users au ON au.phone = u.phone WHERE s.id = ?')
      .get(req.params.id) as { id: string; user_id: string; email: string; is_verified: number } | undefined;
    if (!session || (session.user_id !== req.authUser!.id && req.authUser!.role === 'client')) {
      res.status(404).json({ error: 'الجلسة غير موجودة.' });
      return;
    }
    if (isTemporaryInstallEmail(session.email) && !session.is_verified) {
      res.status(403).json({ error: 'أنشئ حسابك وأكمل التحقق من رقم واتساب أولاً، ثم سجّل الدخول لتعديل إعدادات الجلسة.' });
      return;
    }
    db.prepare('INSERT OR IGNORE INTO session_settings (session_id, updated_at) VALUES (?, ?)').run(session.id, Date.now());
    const settings = db
      .prepare('SELECT sleep_mode, bot_nickname, zarf_group_name, zarf_group_description, profanity_replies FROM session_settings WHERE session_id = ?')
      .get(session.id) as { sleep_mode: number; zarf_group_name: string; zarf_group_description: string; bot_nickname: string; profanity_replies: number } | undefined;
    res.json({
      sleepMode: Boolean(settings?.sleep_mode),
      zarfGroupName: settings?.zarf_group_name ?? '',
      zarfGroupDescription: settings?.zarf_group_description ?? '',
      botNickname: settings?.bot_nickname ?? '',
      insultReplies: Boolean(settings?.profanity_replies),
    });
  });

  const sessionSettingsSchema = z.object({
    sleepMode: z.boolean().optional(),
    zarfGroupName: z.string().trim().max(25).optional(),
    zarfGroupDescription: z.string().trim().max(512).optional(),
    botNickname: z.string().trim().max(24).optional(),
    insultReplies: z.boolean().optional(),
  }).strict().refine((value) => Object.keys(value).length > 0);

  router.patch('/sessions/:id/settings', requireAuth, (req: AuthedRequest, res) => {
    const parsed = sessionSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'إعدادات الجلسة غير صالحة.' });
      return;
    }
    const db = getDb();
    const session = db
      .prepare('SELECT s.id, s.user_id, u.email, COALESCE(au.is_verified, 0) AS is_verified FROM whatsapp_sessions s JOIN users u ON u.id = s.user_id LEFT JOIN auth_users au ON au.phone = u.phone WHERE s.id = ?')
      .get(req.params.id) as { id: string; user_id: string; email: string; is_verified: number } | undefined;
    if (!session || (session.user_id !== req.authUser!.id && req.authUser!.role === 'client')) {
      res.status(404).json({ error: 'الجلسة غير موجودة.' });
      return;
    }
    if (isTemporaryInstallEmail(session.email) && !session.is_verified) {
      res.status(403).json({ error: 'أنشئ حسابك وأكمل التحقق من رقم واتساب أولاً، ثم سجّل الدخول لتعديل إعدادات الجلسة.' });
      return;
    }

    db.prepare('INSERT OR IGNORE INTO session_settings (session_id, updated_at) VALUES (?, ?)').run(session.id, Date.now());
    const updates: string[] = [];
    const values: Array<string | number> = [];
    if (parsed.data.zarfGroupName !== undefined) {
      updates.push('zarf_group_name = ?');
      values.push(parsed.data.zarfGroupName);
    }
    if (parsed.data.zarfGroupDescription !== undefined) {
      updates.push('zarf_group_description = ?');
      values.push(parsed.data.zarfGroupDescription);
    }
    // Retain compatibility with existing internal flows, but the client dashboard
    // only exposes the Zarf fields and never allows changing the chosen bot name.
    if (parsed.data.botNickname !== undefined) {
      updates.push('bot_nickname = ?');
      values.push(parsed.data.botNickname);
    }
    if (parsed.data.sleepMode !== undefined) {
      updates.push('sleep_mode = ?');
      values.push(parsed.data.sleepMode ? 1 : 0);
    }
    if (parsed.data.insultReplies !== undefined) {
      updates.push('profanity_replies = ?');
      values.push(parsed.data.insultReplies ? 1 : 0);
    }
    updates.push('updated_at = ?');
    values.push(Date.now(), session.id);
    db.prepare(`UPDATE session_settings SET ${updates.join(', ')} WHERE session_id = ?`).run(...values);

    writeAuditLog({
      actorId: req.authUser!.id,
      actorLabel: req.authUser!.display_name,
      channel: 'web',
      action: 'whatsapp.session_settings_updated',
      targetType: 'whatsapp_session',
      targetId: session.id,
      details: {
        zarfGroupName: parsed.data.zarfGroupName,
        zarfGroupDescription: parsed.data.zarfGroupDescription,
        insultReplies: parsed.data.insultReplies,
      },
    });

    const saved = db
      .prepare('SELECT sleep_mode, bot_nickname, zarf_group_name, zarf_group_description, profanity_replies FROM session_settings WHERE session_id = ?')
      .get(session.id) as { sleep_mode: number; zarf_group_name: string; zarf_group_description: string; bot_nickname: string; profanity_replies: number };
    res.json({
      sleepMode: Boolean(saved.sleep_mode),
      zarfGroupName: saved.zarf_group_name,
      zarfGroupDescription: saved.zarf_group_description,
      botNickname: saved.bot_nickname,
      insultReplies: Boolean(saved.profanity_replies),
    });
  });

  router.get('/sessions/:id/qr', requireAuth, async (req: AuthedRequest, res) => {
    const row = getDb()
      .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
      .get(req.params.id) as WhatsappSessionRow | undefined;
    if (!row || (row.user_id !== req.authUser!.id && req.authUser!.role === 'client')) {
      res.status(404).json({ error: 'الجلسة غير موجودة.' });
      return;
    }

    let qrDataUrl: string | null = null;
    if (row.last_qr && row.status === 'qr_ready') {
      try {
        qrDataUrl = await generateQrDataUrl(row.last_qr);
      } catch {
        qrDataUrl = null;
      }
    }

    res.json({
      id: row.id,
      status: row.status,
      linkMethod: row.link_method,
      pairingPhone: row.pairing_phone,
      pairingCode: row.pairing_code,
      pairingCodeAt: row.pairing_code_at,
      qrDataUrl,
      lastQrAt: row.last_qr_at,
      connectedPhone: formatPhoneDisplay(row.connected_phone),
      lastError: row.last_error,
    });
  });

  const reconnectSchema = z.object({
    linkMethod: z.enum(['qr', 'pairing']).optional(),
    pairingPhone: z.string().trim().max(32).optional(),
  });

  router.post('/sessions/:id/reconnect', requireAuth, async (req: AuthedRequest, res) => {
    const row = getDb()
      .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
      .get(req.params.id) as WhatsappSessionRow | undefined;
    if (!row || (row.user_id !== req.authUser!.id && req.authUser!.role === 'client')) {
      res.status(404).json({ error: 'الجلسة غير موجودة.' });
      return;
    }
    const parsed = reconnectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات إعادة الربط غير صالحة.' });
      return;
    }

    try {
      await startWhatsappSocket(row.id, {
        linkMethod: parsed.data.linkMethod,
        pairingPhone: parsed.data.pairingPhone,
      });
      const updated = getDb()
        .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
        .get(row.id) as WhatsappSessionRow;
      res.json({ session: sanitizeSession(updated) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر بدء إعادة الربط.' });
    }
  });

  router.post('/sessions/:id/disconnect', requireAuth, async (req: AuthedRequest, res) => {
    const row = getDb()
      .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
      .get(req.params.id) as WhatsappSessionRow | undefined;
    if (!row || (row.user_id !== req.authUser!.id && req.authUser!.role === 'client')) {
      res.status(404).json({ error: 'الجلسة غير موجودة.' });
      return;
    }
    await disconnectWhatsappSession(row.id);
    const updated = getDb()
      .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
      .get(row.id) as WhatsappSessionRow;
    res.json({ session: sanitizeSession(updated) });
  });

  router.delete('/sessions/:id', requireAuth, async (req: AuthedRequest, res) => {
    const row = getDb()
      .prepare('SELECT * FROM whatsapp_sessions WHERE id = ?')
      .get(req.params.id) as WhatsappSessionRow | undefined;
    if (!row) {
      res.json({ ok: true, alreadyDeleted: true });
      return;
    }
    if (row.user_id !== req.authUser!.id && req.authUser!.role === 'client') {
      res.status(404).json({ error: 'الجلسة غير موجودة.' });
      return;
    }
    await deleteWhatsappSession(row.id);
    res.json({ ok: true });
  });

  // Payment Proofs & VIP Upgrade
  router.post(
    '/payments/vip-proof',
    requireAuth,
    upload.single('proof'),
    async (req: AuthedRequest, res) => {
      const rl = consumeSlidingWindow({
        bucketKey: `pay:submit:${req.authUser!.id}`,
        limit: 5,
        windowMs: 60_000,
        userId: req.authUser!.id,
        scope: 'payment_upload',
      });
      if (!rl.allowed) {
        res.status(429).json({ error: 'يرجى الانتظار قبل إرسال طلب جديد.' });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'يرجى إرفاق صورة إثبات التحويل (Screenshot) بصيغة PNG أو JPG أو WEBP.' });
        return;
      }

      try {
        const saved = savePaymentProofBuffer(req.file.buffer);
        const senderPhone =
          typeof req.body?.senderPhone === 'string' ? req.body.senderPhone.trim() : null;
        const whatsappNumber =
          typeof req.body?.whatsappNumber === 'string' ? req.body.whatsappNumber.trim() : null;

        const payment = createPaymentRequest({
          userId: req.authUser!.id,
          proofFilename: saved.filename,
          proofMime: saved.mime,
          senderPhone,
          whatsappNumber,
          source: 'web',
        });

        await notifyOwnerAboutPayment(payment.id);
        res.status(201).json({ payment });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تسجيل طلب الدفع.' });
      }
    },
  );

  // Proof image viewer (Owner/Admin OR payment owner only)
  router.get('/payments/:id/proof', requireAuth, (req: AuthedRequest, res) => {
    const payment = getDb()
      .prepare('SELECT * FROM payment_requests WHERE id = ?')
      .get(req.params.id) as PaymentRequestRow | undefined;
    if (!payment) {
      res.status(404).json({ error: 'الطلب غير موجود.' });
      return;
    }
    const isAdmin = req.authUser!.role === 'owner' || req.authUser!.role === 'admin';
    if (!isAdmin && payment.user_id !== req.authUser!.id) {
      res.status(403).json({ error: 'غير مصرح بعرض هذا الملف.' });
      return;
    }
    const filePath = resolvePaymentProofPath(payment.proof_filename);
    if (!filePath) {
      res.status(404).json({ error: 'ملف إثبات الدفع غير موجود.' });
      return;
    }
    res.type(payment.proof_mime);
    res.sendFile(filePath);
  });

  // Commands Catalog + Interactive Simulator
  router.get('/commands/catalog', requireAuth, (_req, res) => {
    const defs = getAllCommandDefinitions();
    const dbRows = getDb()
      .prepare('SELECT name, is_enabled, usage_count FROM command_registry')
      .all() as Array<{ name: string; is_enabled: number; usage_count: number }>;
    const map = new Map(dbRows.map((r) => [r.name, r]));

    res.json({
      commands: defs.map((d) => {
        const dbInfo = map.get(d.name);
        return {
          ...d,
          isEnabled: dbInfo ? Boolean(dbInfo.is_enabled) : true,
          usageCount: dbInfo?.usage_count ?? 0,
        };
      }),
    });
  });

  router.post('/commands/simulate', requireAuth, async (req: AuthedRequest, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    if (!text) {
      res.status(400).json({ error: 'اكتب أمراً يبدأ بنقطة مثل .menu أو .حصتي أو .vip' });
      return;
    }
    const result = await executeBotCommand({
      userId: req.authUser!.id,
      sessionId,
      text,
      senderPhone: req.authUser!.phone || '',
      channel: 'web',
    });
    res.json(result);
  });

  // Support Tickets
  const ticketSchema = z.object({
    subject: z.string().trim().min(3).max(120),
    message: z.string().trim().min(5).max(1500),
  });

  router.post('/support/tickets', requireAuth, (req: AuthedRequest, res) => {
    const parsed = ticketSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'يرجى إدخال عنوان ورسالة واضحة لتذكرة الدعم.' });
      return;
    }
    const user = req.authUser!;
    const db = getDb();
    const id = generateId('tkt');
    const now = Date.now();
    const priority = user.plan === 'vip' ? 'vip' : 'normal';
    db.prepare(
      `INSERT INTO support_tickets (id, user_id, subject, message, priority, status, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', 'web', ?, ?)`,
    ).run(id, user.id, parsed.data.subject, parsed.data.message, priority, now, now);

    const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id);
    res.status(201).json({ ticket });
  });

  // ─────────────── Admin / Owner Routes ───────────────

  router.get('/admin/overview', requireAuth, requireAdmin, (_req, res) => {
    const db = getDb();
    const now = Date.now();
    const recentDates = getRecentCairoDates(7, now);

    const totals = {
      totalUsers: (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c,
      vipUsers: (db.prepare(`SELECT COUNT(*) as c FROM users WHERE plan = 'vip'`).get() as { c: number }).c,
      freeUsers: (db.prepare(`SELECT COUNT(*) as c FROM users WHERE plan = 'free'`).get() as { c: number }).c,
      bannedUsers: (db.prepare('SELECT COUNT(*) as c FROM users WHERE is_banned = 1').get() as { c: number }).c,
      totalSessions: (db.prepare('SELECT COUNT(*) as c FROM whatsapp_sessions').get() as { c: number }).c,
      connectedSessions: (db.prepare(`SELECT COUNT(*) as c FROM whatsapp_sessions WHERE status = 'connected'`).get() as { c: number }).c,
      pendingPayments: (db.prepare(`SELECT COUNT(*) as c FROM payment_requests WHERE status = 'Pending'`).get() as { c: number }).c,
      approvedPayments: (db.prepare(`SELECT COUNT(*) as c FROM payment_requests WHERE status = 'Approved'`).get() as { c: number }).c,
      totalRevenueEgp: (db.prepare(`SELECT COALESCE(SUM(amount_egp), 0) as s FROM payment_requests WHERE status = 'Approved'`).get() as { s: number }).s,
      openTickets: (db.prepare(`SELECT COUNT(*) as c FROM support_tickets WHERE status = 'open'`).get() as { c: number }).c,
      activeWhatsappSockets: getActiveSocketsCount(),
    };

    const usageSeries = recentDates.map((dateStr) => {
      const q = db
        .prepare(
          `SELECT COALESCE(SUM(commands_used), 0) as commands, COALESCE(SUM(images_used), 0) as images, COALESCE(SUM(videos_used), 0) as videos
           FROM daily_quotas WHERE quota_date = ?`,
        )
        .get(dateStr) as { commands: number; images: number; videos: number };
      return {
        date: dateStr.slice(5),
        commands: q.commands,
        images: q.images,
        videos: q.videos,
      };
    });

    res.json({
      totals,
      usageSeries,
      settings: getEffectiveSettings(),
      telegram: getTelegramStatus(),
      aiConfigured: isAiConfigured(),
    });
  });

  // Payments list & manual decisions
  router.get('/admin/payments', requireAuth, requireAdmin, (req, res) => {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
    const db = getDb();
    const rows = statusFilter
      ? db
          .prepare(
            `SELECT p.*, u.display_name, u.username, u.email, u.phone as user_phone
             FROM payment_requests p JOIN users u ON u.id = p.user_id
             WHERE p.status = ? ORDER BY p.created_at DESC LIMIT 100`,
          )
          .all(statusFilter)
      : db
          .prepare(
            `SELECT p.*, u.display_name, u.username, u.email, u.phone as user_phone
             FROM payment_requests p JOIN users u ON u.id = p.user_id
             ORDER BY p.created_at DESC LIMIT 100`,
          )
          .all();
    res.json({ payments: rows });
  });

  router.post('/admin/payments/:id/approve', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const out = approvePaymentRequest(req.params.id, {
      id: req.authUser!.id,
      label: req.authUser!.display_name,
      via: 'web',
    });
    if (!out.ok) {
      res.status(out.code === 'NOT_FOUND' ? 404 : 409).json({ error: out.message });
      return;
    }
    res.json({ payment: out.payment, user: sanitizeUser(out.user) });
  });

  router.post('/admin/payments/:id/reject', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
    const out = rejectPaymentRequest(
      req.params.id,
      { id: req.authUser!.id, label: req.authUser!.display_name, via: 'web' },
      reason,
    );
    if (!out.ok) {
      res.status(out.code === 'NOT_FOUND' ? 404 : 409).json({ error: out.message });
      return;
    }
    res.json({ payment: out.payment });
  });

  router.post('/admin/payments/:id/cancel', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
    const out = cancelSubscriptionOrPayment(
      req.params.id,
      { id: req.authUser!.id, label: req.authUser!.display_name, via: 'web' },
      reason,
    );
    if (!out.ok) {
      res.status(out.code === 'NOT_FOUND' ? 404 : 409).json({ error: out.message });
      return;
    }
    res.json({ payment: out.payment });
  });

  // Users management
  router.get('/admin/users', requireAuth, requireAdmin, (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const db = getDb();
    const rows = q
      ? (db
          .prepare(
            `SELECT * FROM users
             WHERE id LIKE ? OR username LIKE ? OR email LIKE ? OR display_name LIKE ? OR phone LIKE ?
             ORDER BY created_at DESC LIMIT 100`,
          )
          .all(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`) as UserRow[])
      : (db.prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT 100').all() as UserRow[]);

    const enriched = rows.map((u) => {
      const snap = getUserQuotaSnapshot(u.id);
      return {
        ...sanitizeUser(u),
        commandsUsedToday: snap.commandsUsed,
        commandsLimit: snap.commandsLimit,
        imagesUsedToday: snap.imagesUsed,
        videosUsedToday: snap.videosUsed,
        sessionsTotal: snap.sessionsTotal,
        sessionsConnected: snap.sessionsConnected,
        maxSessions: snap.maxSessions,
      };
    });
    res.json({ users: enriched });
  });

  router.patch('/admin/users/:id/quota', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    try {
      const b = req.body ?? {};
      const updated = setUserQuotaOverride({
        userId: req.params.id,
        commandsUsedToday: typeof b.commandsUsedToday === 'number' ? b.commandsUsedToday : undefined,
        customCommandLimit:
          b.customCommandLimit === null || typeof b.customCommandLimit === 'number'
            ? b.customCommandLimit
            : undefined,
        customImageLimit:
          b.customImageLimit === null || typeof b.customImageLimit === 'number'
            ? b.customImageLimit
            : undefined,
        customVideoLimit:
          b.customVideoLimit === null || typeof b.customVideoLimit === 'number'
            ? b.customVideoLimit
            : undefined,
        customMaxSessions:
          b.customMaxSessions === null || typeof b.customMaxSessions === 'number'
            ? b.customMaxSessions
            : undefined,
        actor: { id: req.authUser!.id, label: req.authUser!.display_name, via: 'web' },
      });
      res.json({ user: sanitizeUser(updated), quota: getUserQuotaSnapshot(updated.id) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تعديل الحصة.' });
    }
  });

  router.post('/admin/users/:id/ban', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const db = getDb();
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as UserRow | undefined;
    if (!target) {
      res.status(404).json({ error: 'المستخدم غير موجود.' });
      return;
    }
    if (target.role === 'owner') {
      res.status(403).json({ error: 'لا يمكن حظر المالك الرئيسي للمنصة.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : null;
    const now = Date.now();
    db.prepare('UPDATE users SET is_banned = 1, ban_reason = ?, updated_at = ? WHERE id = ?').run(
      reason,
      now,
      target.id,
    );
    writeAuditLog({
      actorId: req.authUser!.id,
      actorLabel: req.authUser!.display_name,
      channel: 'web',
      action: 'user.banned',
      targetType: 'user',
      targetId: target.id,
      details: { reason },
      nowMs: now,
    });
    res.json({ ok: true });
  });

  router.post('/admin/users/:id/unban', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const now = Date.now();
    getDb()
      .prepare('UPDATE users SET is_banned = 0, ban_reason = NULL, updated_at = ? WHERE id = ?')
      .run(now, req.params.id);
    writeAuditLog({
      actorId: req.authUser!.id,
      actorLabel: req.authUser!.display_name,
      channel: 'web',
      action: 'user.unbanned',
      targetType: 'user',
      targetId: req.params.id,
      nowMs: now,
    });
    res.json({ ok: true });
  });

  router.patch('/admin/users/:id/role', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    if (req.authUser!.role !== 'owner') {
      res.status(403).json({ error: 'تغيير الصلاحيات محصور على المالك الرئيسي فقط.' });
      return;
    }
    const role = req.body?.role as UserRole;
    if (role !== 'client' && role !== 'admin') {
      res.status(400).json({ error: 'الصلاحية المحددة غير صالحة.' });
      return;
    }
    getDb().prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ? AND role != ?').run(
      role,
      Date.now(),
      req.params.id,
      'owner',
    );
    res.json({ ok: true });
  });

  // Admin Sessions View
  router.get('/admin/sessions', requireAuth, requireAdmin, (_req, res) => {
    const rows = getDb()
      .prepare(
        `SELECT s.*, u.display_name as owner_name, u.username as owner_username, u.plan as owner_plan
         FROM whatsapp_sessions s JOIN users u ON u.id = s.user_id
         ORDER BY s.updated_at DESC LIMIT 120`,
      )
      .all() as Array<
      WhatsappSessionRow & { owner_name: string; owner_username: string; owner_plan: string }
    >;
    res.json({
      sessions: rows.map((r) => ({
        ...sanitizeSession(r),
        ownerName: r.owner_name,
        ownerUsername: r.owner_username,
        ownerPlan: r.owner_plan,
      })),
    });
  });

  // Admin Settings
  router.get('/admin/settings', requireAuth, requireAdmin, (_req, res) => {
    res.json({ settings: getEffectiveSettings() });
  });

  const settingsPatchSchema = z.object({
    vipPriceEgp: z.number().int().min(1).max(100_000).optional(),
    vipDurationDays: z.number().int().min(1).max(3650).optional(),
    vipMaxWhatsappSessions: z.number().int().min(1).max(50).optional(),
    vipSupportPriority: z.boolean().optional(),
    vipAntiAbuseProtection: z.boolean().optional(),
    vipAutoRenew: z.boolean().optional(),
    vipRateLimitPerMin: z.number().int().min(5).max(500).optional(),
    vipImagePerHourGuard: z.number().int().min(1).max(200).optional(),
    vipVideoPerHourGuard: z.number().int().min(1).max(100).optional(),
    freeDailyCommandLimit: z.number().int().min(1).max(5000).optional(),
    freeDailyImageLimit: z.number().int().min(0).max(500).optional(),
    freeDailyVideoLimit: z.number().int().min(0).max(500).optional(),
    freeMaxWhatsappSessions: z.number().int().min(1).max(10).optional(),
    vodafoneCashNumber: z.string().trim().min(5).max(30).optional(),
    ownerContactPhone: z.string().trim().min(5).max(30).optional(),
    telegramOwnerPhones: z.union([z.array(z.string().trim().min(7).max(20)), z.string().trim().max(200)]).optional(),
    telegramOwnerIds: z.union([z.array(z.string().trim().min(4).max(20)), z.string().trim().max(300)]).optional(),
    whatsappOwnerPhones: z.union([z.array(z.string().trim().min(7).max(20)), z.string().trim().max(200)]).optional(),
    allowDuplicatePhoneAcrossAccounts: z.boolean().optional(),
  });

  router.patch('/admin/settings', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بعض قيم الإعدادات خارج النطاق المسموح.' });
      return;
    }
    const updated = updatePlatformSettings(parsed.data, {
      id: req.authUser!.id,
      label: req.authUser!.display_name,
      channel: 'web',
    });
    res.json({ settings: updated });
  });

  // Admin Telegram Runtime Configuration (Encrypted Token + Owner ID, never echoed back)
  router.get('/admin/telegram', requireAuth, requireAdmin, (_req, res) => {
    res.json({ telegram: getTelegramStatus() });
  });

  const telegramPatchSchema = z.object({
    botToken: z.string().trim().max(180).optional(),
    ownerId: z.string().trim().max(32).optional(),
  });

  router.patch('/admin/telegram', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const parsed = telegramPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات إعدادات تيليجرام غير صالحة.' });
      return;
    }
    const { botToken, ownerId } = parsed.data;
    if (botToken && !/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(botToken)) {
      res.status(400).json({ error: 'صيغة توكن بوت تيليجرام غير صحيحة (يجب أن تكون بصيغة 123456:ABC...).' });
      return;
    }
    if (ownerId && !/^\d{4,20}$/.test(ownerId)) {
      res.status(400).json({ error: 'معرف المالك في تيليجرام (Owner ID) يجب أن يكون أرقاماً فقط.' });
      return;
    }
    saveTelegramRuntimeSettings({
      botToken,
      ownerId,
      actor: { id: req.authUser!.id, label: req.authUser!.display_name },
    });
    await startTelegramBot();
    res.json({ telegram: getTelegramStatus() });
  });

  // Toggle command enabled state
  router.patch('/admin/commands/:name', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const isEnabled = Boolean(req.body?.isEnabled);
    const db = getDb();
    const resDb = db
      .prepare('UPDATE command_registry SET is_enabled = ?, updated_at = ? WHERE name = ?')
      .run(isEnabled ? 1 : 0, Date.now(), req.params.name);
    if (resDb.changes === 0) {
      res.status(404).json({ error: 'الأمر غير موجود.' });
      return;
    }
    writeAuditLog({
      actorId: req.authUser!.id,
      actorLabel: req.authUser!.display_name,
      channel: 'web',
      action: isEnabled ? 'command.enabled' : 'command.disabled',
      targetType: 'command',
      targetId: req.params.name,
    });
    res.json({ ok: true });
  });

  // Developers management
  router.get('/admin/developers', requireAuth, requireAdmin, (_req, res) => {
    const rows = getDb().prepare('SELECT * FROM developers ORDER BY created_at ASC').all();
    res.json({ developers: rows });
  });

  const devSchema = z.object({
    name: z.string().trim().min(2).max(60),
    telegramId: z.string().trim().regex(/^\d{4,20}$/).optional().or(z.literal('')),
    phone: z.string().trim().max(30).optional(),
    roleLabel: z.string().trim().min(2).max(40).optional(),
  });

  router.post('/admin/developers', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const parsed = devSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات المطور غير صالحة (معرف تيليجرام يجب أن يكون أرقاماً).' });
      return;
    }
    const id = generateId('dev');
    const now = Date.now();
    try {
      getDb()
        .prepare(
          `INSERT INTO developers (id, name, telegram_id, phone, role_label, is_active, added_by, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          id,
          parsed.data.name,
          parsed.data.telegramId || null,
          parsed.data.phone ? normalizePhone(parsed.data.phone) : null,
          parsed.data.roleLabel || 'مطور معتمد',
          req.authUser!.display_name,
          now,
        );
      res.status(201).json({ ok: true });
    } catch {
      res.status(409).json({ error: 'معرف تيليجرام هذا مسجل لمطور آخر بالفعل.' });
    }
  });

  router.delete('/admin/developers/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    if (req.params.id === 'dev_yousef' || req.params.id === 'dev_motaz') {
      res.status(403).json({ error: 'لا يمكن إزالة المطورين المؤسسين للمنصة.' });
      return;
    }
    getDb().prepare('DELETE FROM developers WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  // Broadcast & Support Tickets
  router.post('/admin/broadcast', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : 'إشعار من الإدارة';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length < 2) {
      res.status(400).json({ error: 'اكتب نص الإشعار المراد إرساله.' });
      return;
    }
    const db = getDb();
    const users = db.prepare('SELECT id FROM users WHERE is_banned = 0').all() as Array<{ id: string }>;
    const now = Date.now();
    for (const u of users) {
      createNotification(u.id, title.slice(0, 80), message.slice(0, 1000), 'info', now);
    }
    writeAuditLog({
      actorId: req.authUser!.id,
      actorLabel: req.authUser!.display_name,
      channel: 'web',
      action: 'admin.broadcast',
      details: { count: users.length },
      nowMs: now,
    });
    res.json({ ok: true, count: users.length });
  });

  router.get('/admin/tickets', requireAuth, requireAdmin, (_req, res) => {
    const rows = getDb()
      .prepare(
        `SELECT t.*, u.display_name, u.username, u.plan
         FROM support_tickets t JOIN users u ON u.id = t.user_id
         ORDER BY CASE WHEN t.priority = 'vip' THEN 0 ELSE 1 END, t.created_at DESC LIMIT 80`,
      )
      .all();
    res.json({ tickets: rows });
  });

  router.post('/admin/tickets/:id/reply', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const reply = typeof req.body?.reply === 'string' ? req.body.reply.trim() : '';
    if (!reply) {
      res.status(400).json({ error: 'أدخل نص الرد على التذكرة.' });
      return;
    }
    const db = getDb();
    const now = Date.now();
    const ticket = db.prepare('SELECT user_id, subject FROM support_tickets WHERE id = ?').get(req.params.id) as
      | { user_id: string; subject: string }
      | undefined;
    if (!ticket) {
      res.status(404).json({ error: 'التذكرة غير موجودة.' });
      return;
    }
    db.prepare(`UPDATE support_tickets SET admin_reply = ?, status = 'answered', updated_at = ? WHERE id = ?`).run(
      reply,
      now,
      req.params.id,
    );
    createNotification(ticket.user_id, `رد الدعم الفني: ${ticket.subject}`, reply, 'info', now);
    res.json({ ok: true });
  });

  // Logs & Audit
  router.get('/admin/logs', requireAuth, requireAdmin, (_req, res) => {
    const db = getDb();
    const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 80').all();
    const systemLogs = db.prepare('SELECT * FROM system_logs ORDER BY created_at DESC LIMIT 60').all();
    const rateLimitEvents = db.prepare('SELECT * FROM rate_limit_events ORDER BY created_at DESC LIMIT 40').all();
    res.json({ auditLogs, systemLogs, rateLimitEvents });
  });


  // Owner-only API snippet library. Shared snippets are displayed as text and never executed.
  const requireOwner = (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
      return;
    }
    if (req.authUser.role !== 'owner') {
      res.status(403).json({ error: 'إدارة مكتبة الأكواد متاحة للمالك الرئيسي فقط.' });
      return;
    }
    next();
  };

  router.get('/admin/api-snippets', requireAuth, requireOwner, (_req, res) => {
    const rows = getDb().prepare(
      `SELECT s.id, s.title, s.language, s.code, s.created_at, s.updated_at,
              (SELECT COUNT(*) FROM api_snippet_shares sh WHERE sh.snippet_id = s.id AND sh.is_active = 1) AS active_shares
       FROM api_snippets s ORDER BY s.updated_at DESC`,
    ).all();
    res.json({ snippets: rows });
  });

  router.post('/admin/api-snippets', requireAuth, requireOwner, (req: AuthedRequest, res) => {
    const parsed = z.object({
      title: z.string().trim().min(2).max(100),
      language: z.string().trim().min(1).max(30).default('javascript'),
      code: z.string().min(1).max(30000),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'أدخل عنواناً وكوداً صحيحاً (حتى 30 ألف حرف).' });
      return;
    }
    const now = Date.now();
    const id = generateId('snippet');
    getDb().prepare(
      'INSERT INTO api_snippets (id, title, language, code, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, parsed.data.title, parsed.data.language, parsed.data.code, req.authUser!.id, now, now);
    writeAuditLog({
      actorId: req.authUser!.id, actorLabel: req.authUser!.display_name,
      action: 'api_snippet.created', targetType: 'api_snippet', targetId: id, nowMs: now,
    });
    res.status(201).json({ id });
  });

  router.patch('/admin/api-snippets/:id', requireAuth, requireOwner, (req: AuthedRequest, res) => {
    const parsed = z.object({
      title: z.string().trim().min(2).max(100).optional(),
      language: z.string().trim().min(1).max(30).optional(),
      code: z.string().min(1).max(30000).optional(),
    }).safeParse(req.body);
    if (!parsed.success || !Object.keys(parsed.data).length) {
      res.status(400).json({ error: 'بيانات التعديل غير صالحة.' });
      return;
    }
    const current = getDb().prepare('SELECT id FROM api_snippets WHERE id = ?').get(req.params.id);
    if (!current) { res.status(404).json({ error: 'الكود غير موجود.' }); return; }
    const fields = parsed.data;
    getDb().prepare(
      'UPDATE api_snippets SET title = COALESCE(?, title), language = COALESCE(?, language), code = COALESCE(?, code), updated_at = ? WHERE id = ?',
    ).run(fields.title ?? null, fields.language ?? null, fields.code ?? null, Date.now(), req.params.id);
    res.json({ ok: true });
  });

  router.delete('/admin/api-snippets/:id', requireAuth, requireOwner, (req: AuthedRequest, res) => {
    const result = getDb().prepare('DELETE FROM api_snippets WHERE id = ?').run(req.params.id);
    if (!result.changes) { res.status(404).json({ error: 'الكود غير موجود.' }); return; }
    writeAuditLog({
      actorId: req.authUser!.id, actorLabel: req.authUser!.display_name,
      action: 'api_snippet.deleted', targetType: 'api_snippet', targetId: req.params.id,
    });
    res.json({ ok: true });
  });

  router.get('/admin/api-shares', requireAuth, requireOwner, (_req, res) => {
    const shares = getDb().prepare(
      `SELECT sh.id, sh.snippet_id, sh.visibility, sh.recipient_username, sh.expires_at, sh.is_active, sh.created_at, sn.title
       FROM api_snippet_shares sh JOIN api_snippets sn ON sn.id = sh.snippet_id
       ORDER BY sh.created_at DESC LIMIT 100`,
    ).all();
    res.json({ shares });
  });

  router.post('/admin/api-snippets/:id/share', requireAuth, requireOwner, (req: AuthedRequest, res) => {
    const parsed = z.object({
      visibility: z.enum(['public', 'private']).default('public'),
      recipientUsername: z.string().trim().min(3).max(32).optional(),
      expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
    }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'إعدادات المشاركة غير صالحة.' }); return; }
    const snippet = getDb().prepare('SELECT id FROM api_snippets WHERE id = ?').get(req.params.id);
    if (!snippet) { res.status(404).json({ error: 'الكود غير موجود.' }); return; }
    if (parsed.data.visibility === 'private' && !parsed.data.recipientUsername) {
      res.status(400).json({ error: 'حدد اسم المستخدم المسموح له بالمشاهدة.' }); return;
    }
    const token = generateOpaqueToken(24);
    const now = Date.now();
    const expiresAt = parsed.data.expiresInDays ? now + parsed.data.expiresInDays * 86400000 : null;
    getDb().prepare(
      'INSERT INTO api_snippet_shares (id, snippet_id, token_hash, visibility, recipient_username, expires_at, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
    ).run(generateId('share'), req.params.id, sha256(token), parsed.data.visibility,
      parsed.data.visibility === 'private' ? parsed.data.recipientUsername!.toLowerCase() : null, expiresAt, now);
    const base = getEnvConfig().appUrl || `${req.protocol}://${req.get('host')}`;
    res.status(201).json({ url: `${base}/api/share/${token}`, token, expiresAt });
  });

  router.get('/share/:token', (req, res) => {
    const token = String(req.params.token || '');
    if (token.length < 20 || token.length > 200) { res.status(404).json({ error: 'الرابط غير صالح.' }); return; }
    const row = getDb().prepare(
      `SELECT sh.visibility, sh.recipient_username, sh.expires_at, sh.is_active,
              sn.title, sn.language, sn.code
       FROM api_snippet_shares sh JOIN api_snippets sn ON sn.id = sh.snippet_id
       WHERE sh.token_hash = ? LIMIT 1`,
    ).get(sha256(token)) as {
      visibility: 'public' | 'private'; recipient_username: string | null; expires_at: number | null;
      is_active: number; title: string; language: string; code: string;
    } | undefined;
    if (!row || !row.is_active || (row.expires_at && row.expires_at <= Date.now())) {
      res.status(404).json({ error: 'الرابط غير متاح أو انتهت صلاحيته.' }); return;
    }
    if (row.visibility === 'private') {
      const viewer = resolveUserFromRequest(req);
      if (!viewer || viewer.user.username.toLowerCase() !== row.recipient_username) {
        res.status(403).json({ error: 'هذا الرابط خاص بحساب محدد. سجل الدخول بالحساب المصرح له.' }); return;
      }
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ title: row.title, language: row.language, code: row.code, readOnly: true });
  });

  router.post('/admin/api-shares/:id/revoke', requireAuth, requireOwner, (req, res) => {
    const result = getDb().prepare('UPDATE api_snippet_shares SET is_active = 0 WHERE id = ?').run(req.params.id);
    if (!result.changes) { res.status(404).json({ error: 'رابط المشاركة غير موجود.' }); return; }
    res.json({ ok: true });
  });


  return router;
}
