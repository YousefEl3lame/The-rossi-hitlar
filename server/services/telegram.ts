import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Markup, Telegraf } from 'telegraf';
import { BRAND_NAME, getEnvConfig } from '../config.ts';
import {
  decryptText,
  encryptText,
  formatPhoneDisplay,
  generateId,
  generateOpaqueToken,
  getTelegramWebhookSecret,
  hashPassword,
  normalizePhone,
  safeEqual,
  sha256,
} from '../crypto.ts';
import {
  createNotification,
  getDb,
  type PaymentRequestRow,
  type UserRow,
  type WhatsappSessionRow,
  writeAuditLog,
  writeSystemLog,
} from '../db.ts';
import { buildOwnerVipRequestMessage, buildVipInfoMessage } from '../messages.ts';
import { formatCairoDateTime } from '../time.ts';
import { registerOwnerPaymentNotifier, registerTelegramSender } from './messenger.ts';
import { readPaymentProofBuffer, savePaymentProofBuffer } from './storage.ts';
import {
  approvePaymentRequest,
  cancelSubscriptionOrPayment,
  createPaymentRequest,
  getEffectiveSettings,
  getUserQuotaSnapshot,
  rejectPaymentRequest,
  setUserQuotaOverride,
  syncUserExpiry,
} from './subscription.ts';
import {
  createWhatsappSessionRecord,
  generateQrPngBuffer,
  startWhatsappSocket,
} from './whatsapp.ts';

let bot: Telegraf | null = null;
let telegramRuntimeState: 'unconfigured' | 'running_polling' | 'running_webhook' | 'error' = 'unconfigured';
let telegramLastError: string | null = null;
let telegramBotUsernameResolved = '';
let botLaunchGeneration = 0;
let pollingRetryTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveRetryCount = 0;
let telegramLastErrorFatal = false;
let telegramStartInFlight = false;

export function classifyTelegramError(err: unknown): {
  kind: 'conflict' | 'unauthorized' | 'transient';
  message: string;
} {
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();
  if (lower.includes('401') || lower.includes('unauthorized')) {
    return {
      kind: 'unauthorized',
      message: 'توكن بوت تيليجرام غير صالح أو تم إلغاؤه (401). يرجى تحديث TELEGRAM_BOT_TOKEN.',
    };
  }
  if (lower.includes('409') || lower.includes('conflict')) {
    return {
      kind: 'conflict',
      message: 'تعارض 409: توجد نسخة أخرى من البوت تعمل بنفس التوكن حالياً — جارٍ انتظار تحرير الجلسة تلقائياً.',
    };
  }
  return {
    kind: 'transient',
    message: msg ? `انقطع اتصال تيليجرام مؤقتاً (${msg.slice(0, 140)}) — جارٍ إعادة الاتصال تلقائياً.` : 'انقطع اتصال تيليجرام مؤقتاً — جارٍ إعادة الاتصال تلقائياً.',
  };
}

function scheduleTelegramRetry(launchGen: number, kind: 'conflict' | 'transient'): void {
  consecutiveRetryCount = Math.min(consecutiveRetryCount + 1, 6);
  const baseMs = kind === 'conflict' ? 8_000 : 3_000;
  const delayMs = Math.min(30_000, baseMs * consecutiveRetryCount);
  if (pollingRetryTimer) clearTimeout(pollingRetryTimer);
  pollingRetryTimer = setTimeout(() => {
    pollingRetryTimer = null;
    if (launchGen === botLaunchGeneration) {
      void startTelegramBot();
    }
  }, delayMs);
  pollingRetryTimer.unref();
}

const pendingRejectReason = new Map<string, string>();
const pendingClientAction = new Map<string, 'proof' | 'support' | 'pairing_phone'>();

export function getEffectiveTelegramRuntimeConfig(): {
  botToken: string;
  ownerId: string;
  source: 'env' | 'db' | 'none';
} {
  const cfg = getEnvConfig();
  const db = getDb();
  const tokenRow = db
    .prepare(`SELECT value FROM system_settings WHERE key = 'telegram_bot_token_enc'`)
    .get() as { value: string } | undefined;
  const ownerRow = db
    .prepare(`SELECT value FROM system_settings WHERE key = 'telegram_owner_id'`)
    .get() as { value: string } | undefined;

  const dbToken = tokenRow?.value ? decryptText(tokenRow.value) || '' : '';
  const dbOwner = ownerRow?.value?.trim() || '';

  const botToken = cfg.telegramBotToken || dbToken;
  const ownerId = cfg.telegramOwnerId || dbOwner;
  const source: 'env' | 'db' | 'none' = cfg.telegramBotToken
    ? 'env'
    : dbToken
      ? 'db'
      : 'none';
  return { botToken, ownerId, source };
}

export function saveTelegramRuntimeSettings(params: {
  botToken?: string;
  ownerId?: string;
  actor: { id?: string | null; label: string };
}): void {
  const db = getDb();
  const now = Date.now();
  const upsert = db.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  db.transaction(() => {
    if (params.botToken !== undefined) {
      const trimmed = params.botToken.trim();
      if (trimmed) {
        upsert.run('telegram_bot_token_enc', encryptText(trimmed), now);
      }
    }
    if (params.ownerId !== undefined) {
      const trimmedOwner = params.ownerId.trim();
      upsert.run('telegram_owner_id', trimmedOwner, now);
      if (/^\d{4,20}$/.test(trimmedOwner)) {
        const existingDev = db
          .prepare(`SELECT id FROM developers WHERE telegram_id = ? LIMIT 1`)
          .get(trimmedOwner) as { id: string } | undefined;
        if (!existingDev) {
          db.prepare(`UPDATE developers SET telegram_id = ? WHERE id = 'dev_yousef'`).run(trimmedOwner);
        }
      }
    }
    writeAuditLog({
      actorId: params.actor.id,
      actorLabel: params.actor.label,
      channel: 'web',
      action: 'telegram.settings_updated',
      details: {
        tokenUpdated: Boolean(params.botToken?.trim()),
        ownerUpdated: params.ownerId !== undefined,
      },
      nowMs: now,
    });
  })();
}

export function getTelegramStatus() {
  const cfg = getEnvConfig();
  const runtime = getEffectiveTelegramRuntimeConfig();
  return {
    configured: Boolean(runtime.botToken),
    ownerConfigured: Boolean(runtime.ownerId),
    ownerId: runtime.ownerId || null,
    tokenSource: runtime.source,
    state: telegramRuntimeState,
    username: telegramBotUsernameResolved || cfg.telegramBotUsername || null,
    mode: cfg.telegramUseWebhook ? 'webhook' : 'polling',
    lastError: telegramLastError,
  };
}

export function isTelegramOwner(telegramUserId: string | number | undefined | null): boolean {
  if (telegramUserId === undefined || telegramUserId === null) return false;
  const candidate = String(telegramUserId).trim();
  if (!candidate || !/^\d{4,20}$/.test(candidate)) return false;
  const { ownerId } = getEffectiveTelegramRuntimeConfig();
  if (ownerId && safeEqual(candidate, ownerId)) return true;
  const settings = getEffectiveSettings();
  if (settings.telegramOwnerIds.some((id) => safeEqual(candidate, id))) return true;
  const db = getDb();
  const dev = db
    .prepare(`SELECT phone FROM developers WHERE telegram_id = ? AND is_active = 1 LIMIT 1`)
    .get(candidate) as { phone: string | null } | undefined;
  return Boolean(dev?.phone && settings.telegramOwnerPhones.includes(normalizePhone(dev.phone)));
}

export function isAuthorizedTelegramDeveloper(telegramUserId: string | number | undefined | null): boolean {
  if (isTelegramOwner(telegramUserId)) return true;
  if (telegramUserId === undefined || telegramUserId === null) return false;
  const candidate = String(telegramUserId).trim();
  if (!/^\d{4,20}$/.test(candidate)) return false;
  const db = getDb();
  const dev = db
    .prepare(`SELECT id FROM developers WHERE telegram_id = ? AND is_active = 1 LIMIT 1`)
    .get(candidate) as { id: string } | undefined;
  return Boolean(dev);
}

export function claimTelegramOwnerByVerifiedPhone(params: {
  telegramUserId: string | number;
  contactUserId?: number | null;
  phoneNumber: string;
  displayName?: string;
  nowMs?: number;
}): { ok: true; ownerId: string; displayPhone: string } | { ok: false; message: string } {
  const tgId = String(params.telegramUserId).trim();
  if (!/^\d{4,20}$/.test(tgId)) {
    return { ok: false, message: 'معرف تيليجرام غير صالح.' };
  }
  if (params.contactUserId !== undefined && params.contactUserId !== null && String(params.contactUserId) !== tgId) {
    writeAuditLog({
      actorId: `tg:${tgId}`,
      actorLabel: params.displayName || tgId,
      channel: 'telegram',
      action: 'security.spoofed_owner_contact_rejected',
      nowMs: params.nowMs,
    });
    return { ok: false, message: '⛔ يجب مشاركة رقم هاتف حسابك الشخصي فقط (وليس جهة اتصال أخرى).' };
  }

  const normalizedIncoming = normalizePhone(params.phoneNumber);
  const settings = getEffectiveSettings();
  const expectedOwnerPhone = normalizePhone(settings.ownerContactPhone);
  const isConfiguredTelegramOwnerPhone = settings.telegramOwnerPhones.includes(normalizedIncoming);

  const db = getDb();
  const matchingDevs = db
    .prepare(`SELECT id, phone, telegram_id FROM developers WHERE is_active = 1 AND phone IS NOT NULL`)
    .all() as Array<{ id: string; phone: string | null; telegram_id: string | null }>;
  const matchedDev = matchingDevs.find((d) => d.phone && normalizePhone(d.phone) === normalizedIncoming);

  if (!normalizedIncoming || (!isConfiguredTelegramOwnerPhone && normalizedIncoming !== expectedOwnerPhone)) {
    writeAuditLog({
      actorId: `tg:${tgId}`,
      actorLabel: params.displayName || tgId,
      channel: 'telegram',
      action: 'security.unauthorized_owner_phone_claim',
      details: { attemptedLast4: normalizedIncoming.slice(-4) },
      nowMs: params.nowMs,
    });
    return {
      ok: false,
      message: `⛔ هذا الرقم (${formatPhoneDisplay(normalizedIncoming)}) لا يطابق أرقام المالك المعتمدة.`,
    };
  }

  const runtime = getEffectiveTelegramRuntimeConfig();
  const now = params.nowMs ?? Date.now();
  const isPrimaryPhone = normalizedIncoming === expectedOwnerPhone;

  if (isPrimaryPhone) {
    if (runtime.ownerId && !safeEqual(runtime.ownerId, tgId)) {
      return {
        ok: false,
        message: '⛔ حساب المالك الرئيسي مرتبط بالفعل بمعرّف تيليجرام آخر.',
      };
    }
    saveTelegramRuntimeSettings({
      ownerId: tgId,
      actor: { id: `tg:${tgId}`, label: params.displayName || `TG:${tgId}` },
    });
    db.prepare(`UPDATE developers SET telegram_id = ? WHERE id = 'dev_yousef'`).run(tgId);
  } else {
    if (matchedDev?.telegram_id && !safeEqual(matchedDev.telegram_id, tgId)) {
      return {
        ok: false,
        message: '⛔ حساب هذا المالك مرتبط بالفعل بمعرّف تيليجرام آخر.',
      };
    }
    if (!runtime.ownerId) {
      saveTelegramRuntimeSettings({
        ownerId: tgId,
        actor: { id: `tg:${tgId}`, label: params.displayName || `TG:${tgId}` },
      });
    }
    const existingByTg = db
      .prepare(`SELECT id FROM developers WHERE telegram_id = ? LIMIT 1`)
      .get(tgId) as { id: string } | undefined;
    if (matchedDev) {
      db.prepare(`UPDATE developers SET telegram_id = ? WHERE id = ?`).run(tgId, matchedDev.id);
    } else if (existingByTg) {
      db.prepare(
        `UPDATE developers SET phone = COALESCE(NULLIF(phone, ''), ?), is_active = 1 WHERE id = ?`,
      ).run(normalizedIncoming, existingByTg.id);
    } else {
      db.prepare(
        `INSERT OR IGNORE INTO developers (id, name, telegram_id, phone, role_label, is_active, added_by, created_at)
         VALUES (?, ?, ?, ?, 'اونر تيليجرام', 1, 'claimowner', ?)`,
      ).run(generateId('dev'), params.displayName || `Owner ${formatPhoneDisplay(normalizedIncoming)}`, tgId, normalizedIncoming, now);
    }
  }

  db.prepare(`UPDATE users SET role = 'owner', plan = 'vip', phone = COALESCE(NULLIF(phone, ''), ?), updated_at = ? WHERE telegram_id = ?`).run(
    normalizedIncoming,
    now,
    tgId,
  );
  writeAuditLog({
    actorId: `tg:${tgId}`,
    actorLabel: params.displayName || tgId,
    channel: 'telegram',
    action: 'telegram.owner_claimed_by_phone',
    details: { ownerId: tgId, phone: normalizedIncoming },
    nowMs: now,
  });

  return {
    ok: true,
    ownerId: tgId,
    displayPhone: formatPhoneDisplay(normalizedIncoming),
  };
}

export function createTelegramWebLoginCode(userId: string, nowMs: number = Date.now()): string {
  const db = getDb();
  const code = String(crypto.randomInt(100000, 999999));
  const codeHash = sha256(code);
  const expiresAt = nowMs + 10 * 60_000;
  db.prepare(`DELETE FROM telegram_login_codes WHERE user_id = ? OR expires_at <= ?`).run(userId, nowMs);
  db.prepare(
    `INSERT INTO telegram_login_codes (code_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
  ).run(codeHash, userId, expiresAt, nowMs);
  return code;
}

export function consumeTelegramWebLoginCode(code: string, nowMs: number = Date.now()): UserRow | null {
  const clean = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const db = getDb();
  const codeHash = sha256(clean);
  return db.transaction(() => {
    const row = db
      .prepare(`SELECT user_id FROM telegram_login_codes WHERE code_hash = ? AND expires_at > ?`)
      .get(codeHash, nowMs) as { user_id: string } | undefined;
    if (!row) return null;
    const del = db.prepare(`DELETE FROM telegram_login_codes WHERE code_hash = ?`).run(codeHash);
    if (del.changes !== 1) return null;
    return syncUserExpiry(row.user_id, nowMs) ?? null;
  })();
}

export function findOrCreateTelegramUser(params: {
  telegramId: string;
  username?: string;
  firstName?: string;
}): UserRow {
  const db = getDb();
  const ownerMatch = isTelegramOwner(params.telegramId);
  const existing = db
    .prepare('SELECT * FROM users WHERE telegram_id = ?')
    .get(params.telegramId) as UserRow | undefined;
  if (existing) {
    if (ownerMatch && (existing.role !== 'owner' || existing.plan !== 'vip')) {
      db.prepare(`UPDATE users SET role = 'owner', plan = 'vip', updated_at = ? WHERE id = ?`).run(
        Date.now(),
        existing.id,
      );
    }
    return syncUserExpiry(existing.id) ?? existing;
  }

  const now = Date.now();
  const id = generateId('usr');
  const safeUser = `tg_${params.telegramId}`;
  const displayName = (params.firstName || params.username || safeUser).trim().slice(0, 60);
  const passwordHash = hashPassword(generateOpaqueToken(24));
  const role = ownerMatch ? 'owner' : 'client';
  const plan = ownerMatch ? 'vip' : 'free';

  db.prepare(
    `INSERT INTO users (id, username, email, display_name, password_hash, role, telegram_id, telegram_username, plan, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    safeUser,
    `${safeUser}@telegram.local`,
    displayName,
    passwordHash,
    role,
    params.telegramId,
    params.username || null,
    plan,
    now,
    now,
  );

  writeAuditLog({
    actorId: id,
    actorLabel: displayName,
    channel: 'telegram',
    action: 'user.registered_telegram',
    targetType: 'user',
    targetId: id,
    nowMs: now,
  });

  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
}

export function handleTelegramCallbackDecision(params: {
  actorTelegramId: string | number | undefined | null;
  actorName?: string;
  action: 'approve' | 'reject' | 'cancel' | 'details';
  targetId: string;
  reason?: string | null;
  nowMs?: number;
}): {
  authorized: boolean;
  ok: boolean;
  text: string;
  alertText: string;
} {
  if (!isAuthorizedTelegramDeveloper(params.actorTelegramId)) {
    writeAuditLog({
      actorId: null,
      actorLabel: `TG:${String(params.actorTelegramId ?? 'unknown')}`,
      channel: 'telegram',
      action: 'security.unauthorized_admin_button',
      targetType: params.action,
      targetId: params.targetId,
      nowMs: params.nowMs,
    });
    return {
      authorized: false,
      ok: false,
      text: '⛔ غير مصرح لك باستخدام أزرار إدارة المطور.',
      alertText: '⛔ هذا الزر محصور على المطور المعتمد فقط.',
    };
  }

  const actor = {
    id: `tg:${String(params.actorTelegramId)}`,
    label: params.actorName ? `${params.actorName} (TG)` : `TG:${String(params.actorTelegramId)}`,
    via: 'telegram' as const,
  };

  if (params.action === 'details') {
    const db = getDb();
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(params.targetId) as UserRow | undefined;
    if (!user) {
      return { authorized: true, ok: false, text: 'المستخدم غير موجود.', alertText: 'المستخدم غير موجود.' };
    }
    const snap = getUserQuotaSnapshot(user.id, params.nowMs);
    const payments = db
      .prepare('SELECT COUNT(*) as c FROM payment_requests WHERE user_id = ?')
      .get(user.id) as { c: number };
    const text = [
      '📋 تفاصيل المستخدم',
      `🆔 المعرف: ${user.id}`,
      `👤 الاسم: ${user.display_name}`,
      `📛 اسم المستخدم: ${user.username}`,
      `📧 البريد: ${user.email}`,
      `📱 الهاتف: ${formatPhoneDisplay(user.phone)}`,
      `💎 الباقة: ${snap.plan === 'vip' ? 'VIP' : 'مجانية'}`,
      `⏳ انتهاء VIP: ${snap.vipExpiresAt ? formatCairoDateTime(snap.vipExpiresAt) : '—'}`,
      `📊 أوامر اليوم: ${snap.commandsUsed}${snap.commandsLimit ? ` / ${snap.commandsLimit}` : ' (غير محدود)'}`,
      `📲 الجلسات: ${snap.sessionsTotal} / ${snap.maxSessions}`,
      `🧾 عدد طلبات الدفع: ${payments.c}`,
      `🚫 الحالة: ${user.is_banned ? 'محظور' : 'نشط'}`,
    ].join('\n');
    return { authorized: true, ok: true, text, alertText: 'تم عرض تفاصيل المستخدم.' };
  }

  if (params.action === 'approve') {
    const res = approvePaymentRequest(params.targetId, actor, params.nowMs);
    if (!res.ok) {
      return { authorized: true, ok: false, text: `⚠️ ${res.message}`, alertText: res.message };
    }
    return {
      authorized: true,
      ok: true,
      text: `✅ تم قبول الاشتراك للطلب ${res.payment.order_code} وتفعيل VIP حتى ${formatCairoDateTime(res.payment.expires_at)}.`,
      alertText: '✅ تم تفعيل اشتراك VIP بنجاح.',
    };
  }

  if (params.action === 'reject') {
    const res = rejectPaymentRequest(params.targetId, actor, params.reason, params.nowMs);
    if (!res.ok) {
      return { authorized: true, ok: false, text: `⚠️ ${res.message}`, alertText: res.message };
    }
    return {
      authorized: true,
      ok: true,
      text: `❌ تم رفض الطلب ${res.payment.order_code}.${params.reason ? `\nالسبب: ${params.reason}` : ''}`,
      alertText: '❌ تم رفض الطلب.',
    };
  }

  const res = cancelSubscriptionOrPayment(params.targetId, actor, params.reason, params.nowMs);
  if (!res.ok) {
    return { authorized: true, ok: false, text: `⚠️ ${res.message}`, alertText: res.message };
  }
  return {
    authorized: true,
    ok: true,
    text: `🚫 تم إلغاء الاشتراك/الطلب ${res.payment.order_code} والاحتفاظ بسجل المعاملة.`,
    alertText: '🚫 تم إلغاء الاشتراك.',
  };
}

function clientMainKeyboard() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('🔑 ربط بالكود (Pairing Code)', 'menu_new_pairing'),
      Markup.button.callback('📷 ربط بـ QR Code', 'menu_new_session'),
    ],
    [
      Markup.button.callback('🚀 بدء التنصيب', 'menu_install'),
      Markup.button.callback('📖 تعليمات الربط', 'menu_guide'),
    ],
    [
      Markup.button.callback('📱 الأرقام المتصلة', 'menu_numbers'),
      Markup.button.callback('⚡ حالة الاتصال / QR', 'menu_qr'),
    ],
    [
      Markup.button.callback('👑 إدارة الاشتراك (VIP)', 'menu_vip'),
      Markup.button.callback('📊 الحصة اليومية', 'menu_quota'),
    ],
    [
      Markup.button.callback('🌐 كود دخول الموقع', 'menu_web_login'),
      Markup.button.callback('🛠️ طلب دعم فني', 'menu_support'),
    ],
  ]);
}

function ownerDecisionKeyboard(paymentId: string, userId: string, status: string) {
  if (status === 'Pending') {
    return Markup.inlineKeyboard([
      [
        Markup.button.callback('✅ قبول الاشتراك', `vip_approve:${paymentId}`),
        Markup.button.callback('❌ رفض الطلب', `vip_reject:${paymentId}`),
      ],
      [
        Markup.button.callback('🚫 إلغاء الاشتراك', `vip_cancel:${paymentId}`),
        Markup.button.callback('📋 تفاصيل المستخدم', `vip_details:${userId}`),
      ],
    ]);
  }
  if (status === 'Approved') {
    return Markup.inlineKeyboard([
      [
        Markup.button.callback('🚫 إلغاء الاشتراك', `vip_cancel:${paymentId}`),
        Markup.button.callback('📋 تفاصيل المستخدم', `vip_details:${userId}`),
      ],
    ]);
  }
  return Markup.inlineKeyboard([[Markup.button.callback('📋 تفاصيل المستخدم', `vip_details:${userId}`)]]);
}

export async function sendPaymentRequestToTelegramOwner(paymentId: string): Promise<boolean> {
  if (!bot) return false;
  const { ownerId } = getEffectiveTelegramRuntimeConfig();
  const settings = getEffectiveSettings();

  const db = getDb();
  const recipients = new Set<string>();
  if (ownerId && /^\d{4,20}$/.test(ownerId)) recipients.add(ownerId);
  for (const id of settings.telegramOwnerIds) {
    if (/^\d{4,20}$/.test(id)) recipients.add(id);
  }
  const devRecipients = db
    .prepare(`SELECT telegram_id FROM developers WHERE is_active = 1 AND telegram_id IS NOT NULL`)
    .all() as Array<{ telegram_id: string }>;
  for (const d of devRecipients) {
    if (d.telegram_id && /^\d{4,20}$/.test(d.telegram_id)) recipients.add(d.telegram_id);
  }
  if (recipients.size === 0) return false;

  const payment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(paymentId) as
    | PaymentRequestRow
    | undefined;
  if (!payment) return false;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payment.user_id) as UserRow | undefined;
  if (!user) return false;

  const caption = buildOwnerVipRequestMessage({
    orderCode: payment.order_code,
    userName: user.display_name,
    whatsappNumber: formatPhoneDisplay(payment.whatsapp_number || user.phone),
    senderPhone: payment.sender_phone ? formatPhoneDisplay(payment.sender_phone) : null,
    userId: user.id,
    amountEgp: payment.amount_egp,
    statusLabel: 'Pending Review',
    source: payment.source,
  });

  const proofBuf = readPaymentProofBuffer(payment.proof_filename);
  const keyboard = ownerDecisionKeyboard(payment.id, user.id, payment.status);

  let primaryMsgId: number | null = null;
  let primaryChatId: string | null = null;
  for (const chatId of recipients) {
    try {
      let sentMsgId: number;
      if (proofBuf) {
        const sent = await bot.telegram.sendPhoto(
          chatId,
          { source: proofBuf, filename: payment.proof_filename },
          { caption, ...keyboard },
        );
        sentMsgId = sent.message_id;
      } else {
        const sent = await bot.telegram.sendMessage(chatId, caption, keyboard);
        sentMsgId = sent.message_id;
      }
      if (chatId === ownerId || primaryMsgId === null) {
        primaryMsgId = sentMsgId;
        primaryChatId = chatId;
      }
    } catch (err) {
      writeSystemLog('warn', 'telegram', 'Failed to send VIP proof to one owner recipient', {
        paymentId,
        chatId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (primaryMsgId !== null) {
    db.prepare(
      `UPDATE payment_requests SET telegram_message_id = ?, telegram_chat_id = ? WHERE id = ?`,
    ).run(primaryMsgId, primaryChatId || ownerId || Array.from(recipients)[0], payment.id);
    return true;
  }
  return false;
}

export async function startTelegramBot(): Promise<void> {
  registerOwnerPaymentNotifier(sendPaymentRequestToTelegramOwner);
  registerTelegramSender(async (telegramId, text) => {
    if (!bot) return;
    await bot.telegram.sendMessage(telegramId, text);
  });

  stopTelegramBot();
  const launchGen = ++botLaunchGeneration;
  telegramStartInFlight = true;
  telegramLastErrorFatal = false;

  const cfg = getEnvConfig();
  const runtime = getEffectiveTelegramRuntimeConfig();
  if (!runtime.botToken) {
    telegramRuntimeState = 'unconfigured';
    telegramLastError = null;
    telegramBotUsernameResolved = '';
    consecutiveRetryCount = 0;
    telegramStartInFlight = false;
    return;
  }

  try {
    const instance = new Telegraf(runtime.botToken);

    instance.start(async (ctx) => {
      const user = findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
      });
      const isDev = isAuthorizedTelegramDeveloper(ctx.from.id);
      const ownerConfigured = Boolean(getEffectiveTelegramRuntimeConfig().ownerId);
      const intro = [
        `👑 أهلاً بك في منصة ${BRAND_NAME}`,
        'من تعديل وتطوير المطور يوسف بيه والمطور معتز بيه.',
        '',
        `👤 حسابك: ${user.display_name}`,
        `🆔 المعرف: ${user.id}`,
        `💎 الباقة الحالية: ${user.plan === 'vip' ? 'VIP' : 'المجانية'}`,
        '',
        'يمكنك الربط بالكود (Pairing Code) أو بـ QR Code من القائمة أدناه:',
        isDev
          ? '\n⚙️ بصفتك مطورًا معتمدًا، يمكنك استخدام /admin لفتح لوحة الإدارة.'
          : !ownerConfigured
            ? `\n🔐 هل أنت المالك (${formatPhoneDisplay(getEffectiveSettings().ownerContactPhone)})؟ أرسل /claimowner لتأكيد رقمك وتفعيل صلاحيات المالك.`
            : '',
      ].join('\n');
      const videoPath = path.resolve(process.cwd(), 'assets', 'banner.mp4');
      try {
        if (fs.existsSync(videoPath)) {
          await ctx.replyWithVideo(
            { source: videoPath, filename: 'banner.mp4' },
            { caption: intro, supports_streaming: true, ...clientMainKeyboard() },
          );
        } else {
          await ctx.reply(intro, clientMainKeyboard());
        }
      } catch (err) {
        writeSystemLog('warn', 'telegram', 'Start video could not be sent; falling back to text.', {
          error: err instanceof Error ? err.message : String(err),
        });
        await ctx.reply(intro, clientMainKeyboard());
      }
    });

    instance.action('menu_install', async (ctx) => {
      await ctx.answerCbQuery();
      await ctx.reply(
        [
          '🚀 خطوات تنصيب بوت واتساب:',
          '• طريقة 1 (بالكود): اضغط «🔑 ربط بالكود»، أرسل رقمك مع كود الدولة، وانسخ الكود المكوّن من 8 خانات داخل واتساب > الأجهزة المرتبطة > الربط برقم الهاتف.',
          '• طريقة 2 (بـ QR): اضغط «📷 ربط بـ QR Code» وامسح الصورة من واتساب > الأجهزة المرتبطة > ربط جهاز.',
          '• فور نجاح الاتصال تصلك رسالة الترحيب الرسمية على رقمك.',
        ].join('\n'),
        clientMainKeyboard(),
      );
    });

    instance.action('menu_guide', async (ctx) => {
      await ctx.answerCbQuery();
      await ctx.reply(
        '📖 في واتساب افتح: الأجهزة المرتبطة > ربط جهاز.\n• إن اخترت QR Code: امسح الصورة الظاهرة.\n• إن اخترت الكود: اضغط «الربط برقم الهاتف بدلاً من ذلك» وأدخل الكود المكوّن من 8 أحرف/أرقام.',
        clientMainKeyboard(),
      );
    });

    instance.action('menu_new_pairing', async (ctx) => {
      await ctx.answerCbQuery();
      pendingClientAction.set(String(ctx.from.id), 'pairing_phone');
      await ctx.reply(
        '🔑 أرسل الآن رقم الواتساب مع كود الدولة لاستخراج كود الربط:\nمثال لمصر: 201012345678 أو 01012345678',
      );
    });

    instance.action('menu_new_session', async (ctx) => {
      await ctx.answerCbQuery();
      const user = findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: ctx.from.first_name,
      });
      const created = createWhatsappSessionRecord({
        userId: user.id,
        linkMethod: 'qr',
        channel: 'telegram',
      });
      if (!created.ok) {
        await ctx.reply(`⚠️ ${created.message}`, clientMainKeyboard());
        return;
      }
      await ctx.reply(`⏳ تم إنشاء الجلسة "${created.session.label}". جارٍ تجهيز رمز QR...`);
      void startWhatsappSocket(created.session.id);

      const db = getDb();
      for (let i = 0; i < 12; i += 1) {
        await new Promise((r) => setTimeout(r, 1500));
        const s = db
          .prepare('SELECT status, last_qr, connected_phone, last_error FROM whatsapp_sessions WHERE id = ?')
          .get(created.session.id) as
          | Pick<WhatsappSessionRow, 'status' | 'last_qr' | 'connected_phone' | 'last_error'>
          | undefined;
        if (!s) return;
        if (s.status === 'qr_ready' && s.last_qr) {
          const png = await generateQrPngBuffer(s.last_qr);
          await ctx.replyWithPhoto(
            { source: png, filename: 'whatsapp-qr.png' },
            { caption: `📷 امسح رمز QR من واتساب للجلسة "${created.session.label}".` },
          );
          return;
        }
        if (s.status === 'connected') {
          await ctx.reply(`✅ الجلسة متصلة بالرقم ${formatPhoneDisplay(s.connected_phone)}.`);
          return;
        }
        if (s.status === 'error') {
          await ctx.reply(`❌ تعذر توليد QR: ${s.last_error || 'خطأ في الاتصال'}`);
          return;
        }
      }
      await ctx.reply('⏳ ما زال يتم تجهيز الرمز. اضغط «⚡ حالة الاتصال / QR» بعد لحظات.');
    });

    instance.action('menu_qr', async (ctx) => {
      await ctx.answerCbQuery();
      const user = findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: ctx.from.first_name,
      });
      const db = getDb();
      const s = db
        .prepare(
          `SELECT * FROM whatsapp_sessions
           WHERE user_id = ? AND ((status = 'qr_ready' AND last_qr IS NOT NULL) OR (status = 'pairing_ready' AND pairing_code IS NOT NULL))
           ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(user.id) as WhatsappSessionRow | undefined;
      if (!s) {
        await ctx.reply('لا يوجد رمز QR أو كود ربط جاهز حالياً. أنشئ جلسة جديدة بالكود أو بـ QR.', clientMainKeyboard());
        return;
      }
      if (s.status === 'pairing_ready' && s.pairing_code) {
        await ctx.reply(`🔑 كود الربط للجلسة "${s.label}":\n\n\`${s.pairing_code}\`\n\nأدخله في واتساب > الأجهزة المرتبطة > الربط برقم الهاتف.`, {
          parse_mode: 'Markdown',
        });
        return;
      }
      if (s.last_qr) {
        const png = await generateQrPngBuffer(s.last_qr);
        await ctx.replyWithPhoto(
          { source: png, filename: 'whatsapp-qr.png' },
          { caption: `📷 رمز QR للجلسة "${s.label}".` },
        );
      }
    });

    instance.action('menu_numbers', async (ctx) => {
      await ctx.answerCbQuery();
      const user = findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: ctx.from.first_name,
      });
      const db = getDb();
      const list = db
        .prepare('SELECT label, connected_phone, status, link_method FROM whatsapp_sessions WHERE user_id = ? ORDER BY created_at ASC')
        .all(user.id) as Array<Pick<WhatsappSessionRow, 'label' | 'connected_phone' | 'status' | 'link_method'>>;
      if (list.length === 0) {
        await ctx.reply('لا توجد جلسات واتساب مسجلة على حسابك بعد.', clientMainKeyboard());
        return;
      }
      const lines = list.map(
        (s, idx) =>
          `${idx + 1}. ${s.label} (${s.link_method === 'pairing' ? 'كود' : 'QR'}) — ${formatPhoneDisplay(s.connected_phone)} [${s.status}]`,
      );
      await ctx.reply(`📱 جلسات واتساب الخاصة بك:\n${lines.join('\n')}`, clientMainKeyboard());
    });

    instance.action('menu_quota', async (ctx) => {
      await ctx.answerCbQuery();
      const user = findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: ctx.from.first_name,
      });
      const snap = getUserQuotaSnapshot(user.id);
      await ctx.reply(snap.formattedMessage, clientMainKeyboard());
    });

    instance.action('menu_vip', async (ctx) => {
      await ctx.answerCbQuery();
      const settings = getEffectiveSettings();
      const msg = buildVipInfoMessage({
        priceEgp: settings.vipPriceEgp,
        durationDays: settings.vipDurationDays,
        maxSessions: settings.vipMaxWhatsappSessions,
        vodafoneCashNumber: settings.vodafoneCashNumber,
      });
      await ctx.reply(
        msg,
        Markup.inlineKeyboard([
          [Markup.button.callback('📸 إرسال إثبات الدفع الآن', 'vip_upload_proof')],
          [Markup.button.callback('📋 حالة طلباتي', 'vip_my_orders')],
        ]),
      );
    });

    instance.action('vip_upload_proof', async (ctx) => {
      await ctx.answerCbQuery();
      pendingClientAction.set(String(ctx.from.id), 'proof');
      await ctx.reply('📸 أرسل الآن صورة إثبات التحويل (Screenshot) كرسالة صورة هنا (يمكنك كتابة رقم المحول منه في وصف الصورة).');
    });

    instance.action('vip_my_orders', async (ctx) => {
      await ctx.answerCbQuery();
      const user = findOrCreateTelegramUser({ telegramId: String(ctx.from.id) });
      const db = getDb();
      const rows = db
        .prepare('SELECT order_code, amount_egp, status, created_at FROM payment_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 5')
        .all(user.id) as Array<Pick<PaymentRequestRow, 'order_code' | 'amount_egp' | 'status' | 'created_at'>>;
      if (rows.length === 0) {
        await ctx.reply('لا توجد طلبات اشتراك مسجلة على حسابك.');
        return;
      }
      const lines = rows.map(
        (r) => `• ${r.order_code} — ${r.amount_egp} EGP — ${r.status} (${formatCairoDateTime(r.created_at)})`,
      );
      await ctx.reply(`🧾 آخر طلبات الاشتراك:\n${lines.join('\n')}`);
    });

    instance.action('menu_support', async (ctx) => {
      await ctx.answerCbQuery();
      pendingClientAction.set(String(ctx.from.id), 'support');
      await ctx.reply(
        `🛠️ اكتب رسالتك الآن ليتم فتح تذكرة دعم فني مباشرة (رقم التواصل: ${getEffectiveSettings().ownerContactPhone}).`,
      );
    });

    instance.action(/^vip_(approve|reject|cancel|details):(.+)$/, async (ctx) => {
      const action = ctx.match[1] as 'approve' | 'reject' | 'cancel' | 'details';
      const targetId = ctx.match[2];
      const actorId = String(ctx.from.id);
      const actorName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.username;

      if (!isAuthorizedTelegramDeveloper(actorId)) {
        await ctx.answerCbQuery('⛔ هذا الزر للمطور المعتمد فقط.', { show_alert: true });
        handleTelegramCallbackDecision({ actorTelegramId: actorId, action, targetId });
        return;
      }

      if (action === 'reject') {
        const db = getDb();
        const req = db.prepare('SELECT status, order_code FROM payment_requests WHERE id = ?').get(targetId) as
          | { status: string; order_code: string }
          | undefined;
        if (!req || req.status !== 'Pending') {
          await ctx.answerCbQuery('تم اتخاذ قرار مسبق على هذا الطلب.', { show_alert: true });
          return;
        }
        pendingRejectReason.set(actorId, targetId);
        await ctx.answerCbQuery('أرسل سبب الرفض أو اكتب "تخطي".');
        await ctx.reply(`❌ أرسل سبب رفض الطلب ${req.order_code} (أو اكتب "تخطي" للرفض بدون سبب):`);
        return;
      }

      const outcome = handleTelegramCallbackDecision({
        actorTelegramId: actorId,
        actorName,
        action,
        targetId,
      });
      await ctx.answerCbQuery(outcome.alertText, { show_alert: !outcome.ok });
      await ctx.reply(outcome.text);

      if (outcome.ok && (action === 'approve' || action === 'cancel')) {
        const db = getDb();
        const p = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(targetId) as
          | PaymentRequestRow
          | undefined;
        if (p) {
          try {
            await ctx.editMessageReplyMarkup(ownerDecisionKeyboard(p.id, p.user_id, p.status).reply_markup);
          } catch {
            // ignore
          }
        }
      }
    });

    instance.action('menu_web_login', async (ctx) => {
      await ctx.answerCbQuery();
      const user = findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
      });
      const code = createTelegramWebLoginCode(user.id);
      await ctx.reply(
        `🌐 كود الدخول للموقع صالح لمدة 10 دقائق:\n\n\`${code}\`\n\nافتح الموقع ← تسجيل الدخول ← اختر «كود تيليجرام» وأدخل هذا الكود للدخول بحسابك فوراً.`,
        { parse_mode: 'Markdown' },
      );
    });

    instance.command('web', async (ctx) => {
      const user = findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
      });
      const code = createTelegramWebLoginCode(user.id);
      await ctx.reply(
        `🌐 كود الدخول للموقع صالح لمدة 10 دقائق:\n\n\`${code}\`\n\nافتح الموقع ← تسجيل الدخول ← اختر «كود تيليجرام» وأدخل هذا الكود للدخول بحسابك فوراً.`,
        { parse_mode: 'Markdown' },
      );
    });

    instance.command('myid', async (ctx) => {
      await ctx.reply(`🆔 معرف تيليجرام الخاص بك هو:\n\`${ctx.from.id}\``, { parse_mode: 'Markdown' });
    });

    instance.command('claimowner', async (ctx) => {
      const ownerPhonesDisplay = getEffectiveSettings()
        .telegramOwnerPhones.map((p) => formatPhoneDisplay(p))
        .join(' ، ');
      await ctx.reply(
        `🔐 لتأكيد أن حسابك هو أحد أرقام المالك المعتمدة (${ownerPhonesDisplay}) وتفعيل صلاحيات الإدارة، اضغط الزر أدناه لمشاركة رقم هاتفك المسجل على تيليجرام:`,
        Markup.keyboard([[Markup.button.contactRequest('📱 تأكيد رقم المالك الآن')]])
          .oneTime()
          .resize(),
      );
    });

    instance.command('developers', async (ctx) => {
      await ctx.reply(
        [
          '👑 مطورو 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹',
          '',
          '👑 Yousef — العمر: 15 سنة',
          '📞 01140554100',
          '⚜️ Moataz — العمر: 16 سنة',
          '📞 01123785198',
        ].join('\\n'),
        Markup.inlineKeyboard([
          [Markup.button.url('تواصل مع Yousef', 'https://wa.me/201140554100')],
          [Markup.button.url('تواصل مع Moataz', 'https://wa.me/201123785198')],
        ]),
      );
    });

    instance.command('admin', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) {
        const hasOwner = Boolean(getEffectiveTelegramRuntimeConfig().ownerId);
        await ctx.reply(
          hasOwner
            ? `⛔ غير مصرح لك بالوصول لأوامر الإدارة.\nمعرفك: ${ctx.from.id}`
            : `⛔ لم يتم ربط حساب المالك بعد.\nمعرفك: ${ctx.from.id}\nإذا كان رقمك هو ${formatPhoneDisplay(getEffectiveSettings().ownerContactPhone)} أرسل /claimowner لتأكيد الرقم فوراً.`,
        );
        return;
      }
      await ctx.reply(
        [
          '👑 لوحة إدارة المطور — ROSSI & HITLAR',
          '/stats — إحصائيات المنصة',
          '/pending — الطلبات المعلقة',
          '/subscribers — المشتركون النشطون',
          '/payments — آخر المدفوعات',
          '/find <اسم/معرف> — البحث عن مستخدم',
          '/ban <user_id> <سبب> — حظر حساب',
          '/unban <user_id> — فك الحظر',
          '/setquota <user_id> <الحد> — تعديل الحد اليومي للأوامر',
          '/broadcast <رسالة> — إرسال إشعار لجميع المستخدمين',
        ].join('\n'),
      );
    });

    instance.command('stats', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const db = getDb();
      const users = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
      const vip = (db.prepare(`SELECT COUNT(*) as c FROM users WHERE plan = 'vip'`).get() as { c: number }).c;
      const pending = (db.prepare(`SELECT COUNT(*) as c FROM payment_requests WHERE status = 'Pending'`).get() as { c: number }).c;
      const rev = (db.prepare(`SELECT COALESCE(SUM(amount_egp), 0) as s FROM payment_requests WHERE status = 'Approved'`).get() as { s: number }).s;
      const connected = (db.prepare(`SELECT COUNT(*) as c FROM whatsapp_sessions WHERE status = 'connected'`).get() as { c: number }).c;
      await ctx.reply(
        `📊 إحصائيات ${BRAND_NAME}\n👥 المستخدمون: ${users}\n👑 مشتركو VIP: ${vip}\n⏳ الطلبات المعلقة: ${pending}\n💰 الإيرادات المسجلة: ${rev} EGP\n📱 الأرقام المتصلة: ${connected}`,
      );
    });

    instance.command('pending', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT p.id, p.order_code, p.amount_egp, u.display_name, u.id as user_id
           FROM payment_requests p JOIN users u ON u.id = p.user_id
           WHERE p.status = 'Pending' ORDER BY p.created_at ASC LIMIT 10`,
        )
        .all() as Array<{ id: string; order_code: string; amount_egp: number; display_name: string; user_id: string }>;
      if (rows.length === 0) {
        await ctx.reply('✅ لا توجد طلبات معلقة حالياً.');
        return;
      }
      for (const r of rows) {
        await ctx.reply(
          `🧾 ${r.order_code} | ${r.display_name} (${r.user_id}) | ${r.amount_egp} EGP`,
          ownerDecisionKeyboard(r.id, r.user_id, 'Pending'),
        );
      }
    });

    instance.command('subscribers', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const db = getDb();
      const rows = db
        .prepare(`SELECT id, display_name, vip_expires_at FROM users WHERE plan = 'vip' ORDER BY vip_expires_at ASC LIMIT 20`)
        .all() as Array<Pick<UserRow, 'id' | 'display_name' | 'vip_expires_at'>>;
      if (rows.length === 0) {
        await ctx.reply('لا يوجد مشتركو VIP نشطون حالياً.');
        return;
      }
      await ctx.reply(
        `👑 المشتركون النشطون (${rows.length}):\n` +
          rows.map((r) => `• ${r.display_name} (${r.id}) — ينتهي ${formatCairoDateTime(r.vip_expires_at)}`).join('\n'),
      );
    });

    instance.command('payments', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const db = getDb();
      const rows = db
        .prepare('SELECT order_code, amount_egp, status, created_at FROM payment_requests ORDER BY created_at DESC LIMIT 15')
        .all() as Array<Pick<PaymentRequestRow, 'order_code' | 'amount_egp' | 'status' | 'created_at'>>;
      if (rows.length === 0) {
        await ctx.reply('لا توجد مدفوعات مسجلة بعد.');
        return;
      }
      await ctx.reply(
        `💰 آخر المدفوعات:\n` +
          rows.map((r) => `• ${r.order_code} — ${r.amount_egp} EGP — ${r.status} (${formatCairoDateTime(r.created_at)})`).join('\n'),
      );
    });

    instance.command('find', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const q = ctx.message.text.replace(/^\/find\s*/i, '').trim();
      if (!q) {
        await ctx.reply('الاستخدام: /find <الاسم أو المعرف أو الهاتف>');
        return;
      }
      const db = getDb();
      const like = `%${q}%`;
      const rows = db
        .prepare(
          `SELECT id, display_name, username, plan, is_banned FROM users
           WHERE id LIKE ? OR display_name LIKE ? OR username LIKE ? OR email LIKE ? OR phone LIKE ? LIMIT 10`,
        )
        .all(like, like, like, like, like) as Array<Pick<UserRow, 'id' | 'display_name' | 'username' | 'plan' | 'is_banned'>>;
      if (rows.length === 0) {
        await ctx.reply('لم يتم العثور على مستخدمين مطابقين.');
        return;
      }
      await ctx.reply(
        rows.map((u) => `• ${u.display_name} (@${u.username}) | ${u.id} | ${u.plan}${u.is_banned ? ' [محظور]' : ''}`).join('\n'),
      );
    });

    instance.command('ban', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const parts = ctx.message.text.trim().split(/\s+/);
      const uid = parts[1];
      const reason = parts.slice(2).join(' ') || 'مخالفة شروط الاستخدام';
      if (!uid) {
        await ctx.reply('الاستخدام: /ban <user_id> [سبب]');
        return;
      }
      const db = getDb();
      const res = db
        .prepare('UPDATE users SET is_banned = 1, ban_reason = ?, updated_at = ? WHERE id = ? AND role != ?')
        .run(reason, Date.now(), uid, 'owner');
      if (res.changes === 0) {
        await ctx.reply('تعذر الحظر (المستخدم غير موجود أو هو المالك).');
        return;
      }
      writeAuditLog({
        actorId: `tg:${ctx.from.id}`,
        actorLabel: ctx.from.first_name || String(ctx.from.id),
        channel: 'telegram',
        action: 'user.banned',
        targetType: 'user',
        targetId: uid,
        details: { reason },
      });
      await ctx.reply(`🚫 تم حظر الحساب ${uid}.`);
    });

    instance.command('unban', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const uid = ctx.message.text.trim().split(/\s+/)[1];
      if (!uid) {
        await ctx.reply('الاستخدام: /unban <user_id>');
        return;
      }
      const db = getDb();
      db.prepare('UPDATE users SET is_banned = 0, ban_reason = NULL, updated_at = ? WHERE id = ?').run(Date.now(), uid);
      writeAuditLog({
        actorId: `tg:${ctx.from.id}`,
        actorLabel: ctx.from.first_name || String(ctx.from.id),
        channel: 'telegram',
        action: 'user.unbanned',
        targetType: 'user',
        targetId: uid,
      });
      await ctx.reply(`✅ تم فك الحظر عن الحساب ${uid}.`);
    });

    instance.command('setquota', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const parts = ctx.message.text.trim().split(/\s+/);
      const uid = parts[1];
      const limit = Number.parseInt(parts[2] || '', 10);
      if (!uid || !Number.isFinite(limit) || limit < 1) {
        await ctx.reply('الاستخدام: /setquota <user_id> <الحد اليومي>');
        return;
      }
      try {
        setUserQuotaOverride({
          userId: uid,
          customCommandLimit: limit,
          actor: { id: `tg:${ctx.from.id}`, label: ctx.from.first_name || String(ctx.from.id), via: 'telegram' },
        });
        await ctx.reply(`✅ تم تعديل حد الأوامر اليومي للحساب ${uid} إلى ${limit}.`);
      } catch (err) {
        await ctx.reply(`❌ ${err instanceof Error ? err.message : 'خطأ'}`);
      }
    });

    instance.command('broadcast', async (ctx) => {
      if (!isAuthorizedTelegramDeveloper(ctx.from.id)) return;
      const msg = ctx.message.text.replace(/^\/broadcast\s*/i, '').trim();
      if (!msg) {
        await ctx.reply('الاستخدام: /broadcast <نص الرسالة>');
        return;
      }
      const db = getDb();
      const users = db.prepare('SELECT id, telegram_id FROM users WHERE is_banned = 0').all() as Array<
        Pick<UserRow, 'id' | 'telegram_id'>
      >;
      let sent = 0;
      for (const u of users) {
        createNotification(u.id, 'إشعار من الإدارة', msg, 'info');
        if (u.telegram_id) {
          try {
            await instance.telegram.sendMessage(u.telegram_id, `📢 إشعار من إدارة ${BRAND_NAME}:\n\n${msg}`);
            sent += 1;
          } catch {
            // ignore
          }
        }
      }
      await ctx.reply(`✅ تم إرسال الإشعار إلى ${users.length} حساب بالموقع و ${sent} حساب بتيليجرام.`);
    });

    instance.on('photo', async (ctx) => {
      const tgId = String(ctx.from.id);
      const user = findOrCreateTelegramUser({
        telegramId: tgId,
        username: ctx.from.username,
        firstName: ctx.from.first_name,
      });
      const mode = pendingClientAction.get(tgId);
      const caption = (ctx.message.caption || '').trim();
      if (mode !== 'proof' && !caption.toLowerCase().includes('vip') && !caption.includes('دفع') && !caption.includes('إثبات')) {
        await ctx.reply('إذا كانت هذه صورة إثبات دفع VIP، اضغط «إدارة الاشتراك (VIP)» ثم «إرسال إثبات الدفع الآن».');
        return;
      }

      try {
        const largest = ctx.message.photo[ctx.message.photo.length - 1];
        const fileLink = await ctx.telegram.getFileLink(largest.file_id);
        const resp = await fetch(fileLink.toString());
        if (!resp.ok) throw new Error('تعذر تحميل الصورة من تيليجرام.');
        const buf = Buffer.from(await resp.arrayBuffer());
        const saved = savePaymentProofBuffer(buf);
        const payment = createPaymentRequest({
          userId: user.id,
          proofFilename: saved.filename,
          proofMime: saved.mime,
          senderPhone: caption || null,
          source: 'telegram',
        });
        pendingClientAction.delete(tgId);
        await sendPaymentRequestToTelegramOwner(payment.id);
        await ctx.reply(
          `✅ تم استلام صورة إثبات الدفع وإرسالها للمطور!\n🧾 رقم الطلب: ${payment.order_code}\n📌 الحالة: Pending Review\nلا يتم تفعيل الاشتراك تلقائياً؛ سيتم إشعارك فور الموافقة.`,
        );
      } catch (err) {
        await ctx.reply(`❌ ${err instanceof Error ? err.message : 'تعذر حفظ صورة إثبات الدفع.'}`);
      }
    });

    instance.on('contact', async (ctx) => {
      const contact = ctx.message.contact;
      const actorName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.username;
      findOrCreateTelegramUser({
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: actorName,
      });

      const res = claimTelegramOwnerByVerifiedPhone({
        telegramUserId: ctx.from.id,
        contactUserId: contact.user_id,
        phoneNumber: contact.phone_number,
        displayName: actorName,
      });

      if (!res.ok) {
        await ctx.reply(res.message, Markup.removeKeyboard());
        return;
      }

      await ctx.reply(
        `✅ تم التحقق من رقم المالك (${res.displayPhone}) وتفعيل صلاحيات الإدارة الكاملة لحسابك في تيليجرام!\n🆔 Owner ID: \`${res.ownerId}\`\n⚙️ أرسل /admin لعرض لوحة إدارة المطور.`,
        {
          parse_mode: 'Markdown',
          ...Markup.removeKeyboard(),
        },
      );
    });

    instance.on('text', async (ctx) => {
      const tgId = String(ctx.from.id);
      const text = ctx.message.text.trim();
      if (text.startsWith('/')) return;

      const rejectPaymentId = pendingRejectReason.get(tgId);
      if (rejectPaymentId && isAuthorizedTelegramDeveloper(tgId)) {
        pendingRejectReason.delete(tgId);
        const reason = text === 'تخطي' || text.toLowerCase() === 'skip' ? null : text;
        const outcome = handleTelegramCallbackDecision({
          actorTelegramId: tgId,
          actorName: ctx.from.first_name,
          action: 'reject',
          targetId: rejectPaymentId,
          reason,
        });
        await ctx.reply(outcome.text);
        return;
      }

      const clientMode = pendingClientAction.get(tgId);
      if (clientMode === 'pairing_phone') {
        pendingClientAction.delete(tgId);
        const user = findOrCreateTelegramUser({
          telegramId: tgId,
          username: ctx.from.username,
          firstName: ctx.from.first_name,
        });
        const created = createWhatsappSessionRecord({
          userId: user.id,
          linkMethod: 'pairing',
          pairingPhone: text,
          channel: 'telegram',
        });
        if (!created.ok) {
          await ctx.reply(`⚠️ ${created.message}`, clientMainKeyboard());
          return;
        }
        await ctx.reply(`⏳ تم إنشاء الجلسة "${created.session.label}". جارٍ استخراج كود الربط للرقم ${formatPhoneDisplay(created.session.pairing_phone)}...`);
        void startWhatsappSocket(created.session.id);

        const db = getDb();
        for (let i = 0; i < 14; i += 1) {
          await new Promise((r) => setTimeout(r, 1500));
          const s = db
            .prepare('SELECT status, pairing_code, connected_phone, last_error FROM whatsapp_sessions WHERE id = ?')
            .get(created.session.id) as
            | Pick<WhatsappSessionRow, 'status' | 'pairing_code' | 'connected_phone' | 'last_error'>
            | undefined;
          if (!s) return;
          if (s.status === 'pairing_ready' && s.pairing_code) {
            await ctx.reply(
              [
                `🔑 كود ربط واتساب للجلسة "${created.session.label}":`,
                '',
                `\`${s.pairing_code}\``,
                '',
                '📱 افتح واتساب > الأجهزة المرتبطة > ربط جهاز > الربط برقم الهاتف بدلاً من ذلك > أدخل الكود.',
              ].join('\n'),
              { parse_mode: 'Markdown' },
            );
            return;
          }
          if (s.status === 'connected') {
            await ctx.reply(`✅ الجلسة متصلة بالرقم ${formatPhoneDisplay(s.connected_phone)}.`);
            return;
          }
          if (s.status === 'error') {
            await ctx.reply(`❌ تعذر توليد كود الربط: ${s.last_error || 'خطأ في الاتصال'}`);
            return;
          }
        }
        await ctx.reply('⏳ ما زال يتم تجهيز الكود. اضغط «⚡ حالة الاتصال / QR» بعد لحظات.');
        return;
      }

      if (clientMode === 'support') {
        pendingClientAction.delete(tgId);
        const user = findOrCreateTelegramUser({ telegramId: tgId, firstName: ctx.from.first_name });
        const db = getDb();
        const tid = generateId('tkt');
        const now = Date.now();
        db.prepare(
          `INSERT INTO support_tickets (id, user_id, subject, message, priority, status, source, created_at, updated_at)
           VALUES (?, ?, 'طلب دعم عبر تيليجرام', ?, ?, 'open', 'telegram', ?, ?)`,
        ).run(tid, user.id, text.slice(0, 1500), user.plan === 'vip' ? 'vip' : 'normal', now, now);
        if (runtime.ownerId) {
          try {
            await instance.telegram.sendMessage(
              runtime.ownerId,
              `🛠️ تذكرة دعم جديدة (${user.plan === 'vip' ? 'أولوية VIP' : 'عادي'})\n👤 ${user.display_name} (${user.id})\n💬 ${text.slice(0, 800)}`,
            );
          } catch {
            // ignore
          }
        }
        await ctx.reply(`✅ تم تسجيل تذكرة الدعم (${tid}) بنجاح. سيتم الرد عليك قريباً.`);
        return;
      }

      await ctx.reply('استخدم القائمة أدناه لإدارة بوت واتساب الخاص بك:', clientMainKeyboard());
    });

    instance.catch((err) => {
      writeSystemLog('error', 'telegram', 'Unhandled Telegraf error', {
        error: err instanceof Error ? err.message : String(err),
      });
    });

    const me = await instance.telegram.getMe();
    if (launchGen !== botLaunchGeneration) return;
    telegramBotUsernameResolved = me.username || '';
    bot = instance;

    if (cfg.telegramUseWebhook && cfg.appUrl) {
      await instance.telegram.setWebhook(`${cfg.appUrl}/api/telegram/webhook`, {
        secret_token: getTelegramWebhookSecret(runtime.botToken),
      });
      if (launchGen !== botLaunchGeneration) return;
      telegramRuntimeState = 'running_webhook';
      consecutiveRetryCount = 0;
      telegramLastErrorFatal = false;
    } else {
      try {
        await instance.telegram.deleteWebhook({ drop_pending_updates: true });
      } catch {
        // ignore if no webhook
      }
      if (launchGen !== botLaunchGeneration) return;
      telegramRuntimeState = 'running_polling';
      telegramLastErrorFatal = false;
      const stableTimer = setTimeout(() => {
        if (launchGen === botLaunchGeneration && telegramRuntimeState === 'running_polling') {
          consecutiveRetryCount = 0;
        }
      }, 15_000);
      stableTimer.unref();

      // Launch polling with explicit rejection handling & retry backoff for both 409 and network/5xx errors
      void instance
        .launch({ dropPendingUpdates: true })
        .catch((launchErr: unknown) => {
          clearTimeout(stableTimer);
          if (launchGen !== botLaunchGeneration) return;
          const classified = classifyTelegramError(launchErr);
          telegramRuntimeState = 'error';
          telegramLastError = classified.message;
          telegramLastErrorFatal = classified.kind === 'unauthorized';
          if (bot === instance) bot = null;

          try {
            instance.stop('launch_error');
          } catch {
            // ignore stop errors
          }

          writeSystemLog(
            classified.kind === 'unauthorized' ? 'error' : 'warn',
            'telegram',
            'Telegram polling stopped — scheduling recovery if transient',
            {
              kind: classified.kind,
              error: launchErr instanceof Error ? launchErr.message : String(launchErr),
            },
          );

          if (classified.kind !== 'unauthorized') {
            scheduleTelegramRetry(launchGen, classified.kind);
          }
        });
    }
    telegramLastError = null;
    writeSystemLog('info', 'telegram', `Telegram bot started (@${telegramBotUsernameResolved})`, {
      mode: telegramRuntimeState,
    });
  } catch (err) {
    if (launchGen !== botLaunchGeneration) return;
    bot = null;
    const classified = classifyTelegramError(err);
    telegramRuntimeState = 'error';
    telegramLastError = classified.message;
    telegramLastErrorFatal = classified.kind === 'unauthorized';
    writeSystemLog(classified.kind === 'unauthorized' ? 'error' : 'warn', 'telegram', telegramLastError);
    if (classified.kind !== 'unauthorized') {
      scheduleTelegramRetry(launchGen, classified.kind);
    }
  } finally {
    if (launchGen === botLaunchGeneration) {
      telegramStartInFlight = false;
    }
  }
}

export function ensureTelegramBotHealthy(): void {
  const runtime = getEffectiveTelegramRuntimeConfig();
  if (!runtime.botToken) return;
  if (telegramStartInFlight || pollingRetryTimer || telegramLastErrorFatal) return;
  if (!bot || telegramRuntimeState === 'error' || telegramRuntimeState === 'unconfigured') {
    void startTelegramBot();
  }
}

export async function processTelegramWebhookUpdate(update: unknown): Promise<boolean> {
  if (!bot) return false;
  await bot.handleUpdate(update as Parameters<Telegraf['handleUpdate']>[0]);
  return true;
}

export function stopTelegramBot(): void {
  botLaunchGeneration += 1;
  if (pollingRetryTimer) {
    clearTimeout(pollingRetryTimer);
    pollingRetryTimer = null;
  }
  if (bot) {
    try {
      bot.stop('SIGTERM');
    } catch {
      // ignore
    }
    bot = null;
  }
}
