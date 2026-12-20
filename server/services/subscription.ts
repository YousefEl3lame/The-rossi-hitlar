import { getEnvConfig } from '../config.ts';
import { generateId, generateOrderCode, normalizePhone } from '../crypto.ts';
import {
  createNotification,
  getDb,
  type PaymentRequestRow,
  type PaymentStatus,
  type PlanType,
  type UserRow,
  writeAuditLog,
  writeSystemLog,
} from '../db.ts';
import { buildProgressBar, buildQuotaMessage } from '../messages.ts';
import { addDaysMs, formatCairoDateTime, getCairoDateString } from '../time.ts';
import { dispatchUserExternalMessage } from './messenger.ts';
import { consumeSlidingWindow, peekSlidingWindow } from './rateLimit.ts';

export interface PlatformSettings {
  vipPriceEgp: number;
  vipDurationDays: number;
  vipCommandLimit: 'UNLIMITED';
  vipMaxWhatsappSessions: number;
  vipSupportPriority: boolean;
  vipAntiAbuseProtection: boolean;
  vipAutoRenew: boolean;
  vipRateLimitPerMin: number;
  vipImagePerHourGuard: number;
  vipVideoPerHourGuard: number;
  freeDailyCommandLimit: number;
  freeDailyImageLimit: number;
  freeDailyVideoLimit: number;
  freeMaxWhatsappSessions: number;
  vodafoneCashNumber: string;
  ownerContactPhone: string;
  telegramOwnerPhones: string[];
  telegramOwnerIds: string[];
  whatsappOwnerPhones: string[];
  allowDuplicatePhoneAcrossAccounts: boolean;
}

export type QuotaCostType = 'none' | 'command' | 'image' | 'video';

function readInt(map: Map<string, string>, key: string, fallback: number): number {
  const raw = map.get(key);
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function readBool(map: Map<string, string>, key: string, fallback: boolean): boolean {
  const raw = map.get(key);
  if (!raw) return fallback;
  return raw === 'true' || raw === '1';
}

export function getEffectiveSettings(): PlatformSettings {
  const db = getDb();
  const cfg = getEnvConfig();
  const rows = db.prepare('SELECT key, value FROM system_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));

  return {
    vipPriceEgp: Math.max(1, readInt(map, 'vip_price_egp', cfg.defaults.vipPriceEgp)),
    vipDurationDays: Math.max(1, readInt(map, 'vip_duration_days', cfg.defaults.vipDurationDays)),
    vipCommandLimit: 'UNLIMITED',
    vipMaxWhatsappSessions: Math.max(
      1,
      readInt(map, 'vip_max_whatsapp_sessions', cfg.defaults.vipMaxWhatsappSessions),
    ),
    vipSupportPriority: readBool(map, 'vip_support_priority', cfg.defaults.vipSupportPriority),
    vipAntiAbuseProtection: readBool(
      map,
      'vip_anti_abuse_protection',
      cfg.defaults.vipAntiAbuseProtection,
    ),
    vipAutoRenew: readBool(map, 'vip_auto_renew', cfg.defaults.vipAutoRenew),
    vipRateLimitPerMin: Math.max(
      5,
      readInt(map, 'vip_rate_limit_per_min', cfg.defaults.vipRateLimitPerMin),
    ),
    vipImagePerHourGuard: Math.max(
      1,
      readInt(map, 'vip_image_per_hour_guard', cfg.defaults.vipImagePerHourGuard),
    ),
    vipVideoPerHourGuard: Math.max(
      1,
      readInt(map, 'vip_video_per_hour_guard', cfg.defaults.vipVideoPerHourGuard),
    ),
    freeDailyCommandLimit: Math.max(
      1,
      readInt(map, 'free_daily_command_limit', cfg.defaults.freeDailyCommandLimit),
    ),
    freeDailyImageLimit: Math.max(
      0,
      readInt(map, 'free_daily_image_limit', cfg.defaults.freeDailyImageLimit),
    ),
    freeDailyVideoLimit: Math.max(
      0,
      readInt(map, 'free_daily_video_limit', cfg.defaults.freeDailyVideoLimit),
    ),
    freeMaxWhatsappSessions: Math.max(
      1,
      readInt(map, 'free_max_whatsapp_sessions', cfg.defaults.freeMaxWhatsappSessions),
    ),
    vodafoneCashNumber: (map.get('vodafone_cash_number') || cfg.vodafoneCashNumber).trim(),
    ownerContactPhone: (map.get('owner_contact_phone') || cfg.ownerContactPhone).trim(),
    telegramOwnerPhones: (() => {
      const raw = map.get('telegram_owner_phones');
      const source = raw !== undefined ? raw : cfg.telegramOwnerPhones.join(',');
      const list: string[] = [];
      for (const part of source.split(/[\s,;|]+/)) {
        const norm = normalizePhone(part);
        if (norm.length >= 10 && !list.includes(norm)) list.push(norm);
      }
      const primaryNorm = normalizePhone((map.get('owner_contact_phone') || cfg.ownerContactPhone).trim());
      if (primaryNorm.length >= 10 && !list.includes(primaryNorm)) list.unshift(primaryNorm);
      return list;
    })(),
    telegramOwnerIds: (() => {
      const raw = map.get('telegram_owner_ids');
      const source = raw !== undefined ? raw : cfg.telegramOwnerIds.join(',');
      const list: string[] = [];
      for (const part of source.split(/[\s,;|]+/)) {
        const clean = part.trim();
        if (/^\d{4,20}$/.test(clean) && !list.includes(clean)) list.push(clean);
      }
      return list;
    })(),
    whatsappOwnerPhones: (() => {
      // Keep the two platform owners configured in the deployment defaults even
      // when the dashboard stores an additional/older owner-phone list.
      const sources = [
        cfg.whatsappOwnerPhones.join(','),
        map.get('whatsapp_owner_phones') || '',
      ];
      const list: string[] = [];
      for (const source of sources) {
        for (const part of source.split(/[\s,;|]+/)) {
          const norm = normalizePhone(part);
          if (norm.length >= 10 && !list.includes(norm)) list.push(norm);
        }
      }
      return list;
    })(),
    allowDuplicatePhoneAcrossAccounts: readBool(
      map,
      'allow_duplicate_phone_across_accounts',
      false,
    ),
  };
}

export function isTelegramOwnerPhone(phone: string | null | undefined): boolean {
  const norm = normalizePhone(phone);
  if (!norm) return false;
  return getEffectiveSettings().telegramOwnerPhones.includes(norm);
}

export function isWhatsappOwnerPhone(phone: string | null | undefined): boolean {
  const norm = normalizePhone(phone);
  if (!norm) return false;
  return getEffectiveSettings().whatsappOwnerPhones.includes(norm);
}

export function updatePlatformSettings(
  patch: Partial<{
    vipPriceEgp: number;
    vipDurationDays: number;
    vipMaxWhatsappSessions: number;
    vipSupportPriority: boolean;
    vipAntiAbuseProtection: boolean;
    vipAutoRenew: boolean;
    vipRateLimitPerMin: number;
    vipImagePerHourGuard: number;
    vipVideoPerHourGuard: number;
    freeDailyCommandLimit: number;
    freeDailyImageLimit: number;
    freeDailyVideoLimit: number;
    freeMaxWhatsappSessions: number;
    vodafoneCashNumber: string;
    ownerContactPhone: string;
    telegramOwnerPhones: string[] | string;
    telegramOwnerIds: string[] | string;
    whatsappOwnerPhones: string[] | string;
    allowDuplicatePhoneAcrossAccounts: boolean;
  }>,
  actor: { id?: string | null; label: string; channel?: 'web' | 'telegram' },
): PlatformSettings {
  const db = getDb();
  const now = Date.now();
  const upsert = db.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  const pairs: Array<[string, string]> = [];
  if (patch.vipPriceEgp !== undefined) pairs.push(['vip_price_egp', String(Math.floor(patch.vipPriceEgp))]);
  if (patch.vipDurationDays !== undefined) pairs.push(['vip_duration_days', String(Math.floor(patch.vipDurationDays))]);
  if (patch.vipMaxWhatsappSessions !== undefined)
    pairs.push(['vip_max_whatsapp_sessions', String(Math.floor(patch.vipMaxWhatsappSessions))]);
  if (patch.vipSupportPriority !== undefined)
    pairs.push(['vip_support_priority', String(Boolean(patch.vipSupportPriority))]);
  if (patch.vipAntiAbuseProtection !== undefined)
    pairs.push(['vip_anti_abuse_protection', String(Boolean(patch.vipAntiAbuseProtection))]);
  if (patch.vipAutoRenew !== undefined)
    pairs.push(['vip_auto_renew', String(Boolean(patch.vipAutoRenew))]);
  if (patch.vipRateLimitPerMin !== undefined)
    pairs.push(['vip_rate_limit_per_min', String(Math.floor(patch.vipRateLimitPerMin))]);
  if (patch.vipImagePerHourGuard !== undefined)
    pairs.push(['vip_image_per_hour_guard', String(Math.floor(patch.vipImagePerHourGuard))]);
  if (patch.vipVideoPerHourGuard !== undefined)
    pairs.push(['vip_video_per_hour_guard', String(Math.floor(patch.vipVideoPerHourGuard))]);
  if (patch.freeDailyCommandLimit !== undefined)
    pairs.push(['free_daily_command_limit', String(Math.floor(patch.freeDailyCommandLimit))]);
  if (patch.freeDailyImageLimit !== undefined)
    pairs.push(['free_daily_image_limit', String(Math.floor(patch.freeDailyImageLimit))]);
  if (patch.freeDailyVideoLimit !== undefined)
    pairs.push(['free_daily_video_limit', String(Math.floor(patch.freeDailyVideoLimit))]);
  if (patch.freeMaxWhatsappSessions !== undefined)
    pairs.push(['free_max_whatsapp_sessions', String(Math.floor(patch.freeMaxWhatsappSessions))]);
  if (patch.vodafoneCashNumber !== undefined && patch.vodafoneCashNumber.trim())
    pairs.push(['vodafone_cash_number', patch.vodafoneCashNumber.trim()]);
  if (patch.ownerContactPhone !== undefined && patch.ownerContactPhone.trim())
    pairs.push(['owner_contact_phone', patch.ownerContactPhone.trim()]);
  if (patch.telegramOwnerPhones !== undefined) {
    const rawItems = Array.isArray(patch.telegramOwnerPhones)
      ? patch.telegramOwnerPhones
      : patch.telegramOwnerPhones.split(/[\s,;|]+/);
    const cleanList: string[] = [];
    for (const item of rawItems) {
      const norm = normalizePhone(item);
      if (norm.length >= 10 && !cleanList.includes(norm)) cleanList.push(norm);
    }
    pairs.push(['telegram_owner_phones', cleanList.join(',')]);
  }
  if (patch.telegramOwnerIds !== undefined) {
    const rawItems = Array.isArray(patch.telegramOwnerIds)
      ? patch.telegramOwnerIds
      : patch.telegramOwnerIds.split(/[\s,;|]+/);
    const cleanIds: string[] = [];
    for (const item of rawItems) {
      const clean = item.trim();
      if (/^\d{4,20}$/.test(clean) && !cleanIds.includes(clean)) cleanIds.push(clean);
    }
    pairs.push(['telegram_owner_ids', cleanIds.join(',')]);
  }
  if (patch.whatsappOwnerPhones !== undefined) {
    const rawItems = Array.isArray(patch.whatsappOwnerPhones)
      ? patch.whatsappOwnerPhones
      : patch.whatsappOwnerPhones.split(/[\s,;|]+/);
    const cleanList: string[] = [];
    for (const item of rawItems) {
      const norm = normalizePhone(item);
      if (norm.length >= 10 && !cleanList.includes(norm)) cleanList.push(norm);
    }
    pairs.push(['whatsapp_owner_phones', cleanList.join(',')]);
  }
  if (patch.allowDuplicatePhoneAcrossAccounts !== undefined)
    pairs.push([
      'allow_duplicate_phone_across_accounts',
      String(Boolean(patch.allowDuplicatePhoneAcrossAccounts)),
    ]);

  db.transaction(() => {
    for (const [k, v] of pairs) {
      upsert.run(k, v, now);
    }
    writeAuditLog({
      actorId: actor.id,
      actorLabel: actor.label,
      channel: actor.channel ?? 'web',
      action: 'settings.update',
      targetType: 'system_settings',
      details: patch as Record<string, unknown>,
      nowMs: now,
    });
  })();

  return getEffectiveSettings();
}

export function getMaxSessionsForUser(user: Pick<UserRow, 'plan' | 'custom_max_sessions'>, settings?: PlatformSettings): number {
  const s = settings ?? getEffectiveSettings();
  if (user.custom_max_sessions !== null && user.custom_max_sessions > 0) {
    return user.custom_max_sessions;
  }
  return user.plan === 'vip' ? s.vipMaxWhatsappSessions : s.freeMaxWhatsappSessions;
}

export function getUserSessionCounts(userId: string): { total: number; connected: number; active: number } {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'connected' THEN 1 ELSE 0 END) as connected,
        SUM(CASE WHEN status IN ('connected', 'initializing', 'qr_ready', 'pairing_ready', 'disconnected') THEN 1 ELSE 0 END) as active
       FROM whatsapp_sessions WHERE user_id = ?`,
    )
    .get(userId) as { total: number; connected: number | null; active: number | null };
  return {
    total: row.total ?? 0,
    connected: row.connected ?? 0,
    active: row.active ?? 0,
  };
}

function pauseExcessSessions(userId: string, maxAllowed: number, nowMs: number): string[] {
  const db = getDb();
  const sessions = db
    .prepare(
      `SELECT id FROM whatsapp_sessions
       WHERE user_id = ? AND status != 'paused_plan'
       ORDER BY created_at ASC`,
    )
    .all(userId) as Array<{ id: string }>;

  if (sessions.length <= maxAllowed) return [];
  const toPause = sessions.slice(maxAllowed).map((s) => s.id);
  const stmt = db.prepare(
    `UPDATE whatsapp_sessions
     SET status = 'paused_plan', last_error = 'تم إيقاف الجلسة مؤقتاً لانتهاء أو إلغاء باقة VIP وتجاوز حد الباقة المجانية.', disconnected_at = ?, updated_at = ?
     WHERE id = ?`,
  );
  for (const sid of toPause) {
    stmt.run(nowMs, nowMs, sid);
  }
  return toPause;
}

export function syncUserExpiry(userId: string, nowMs: number = Date.now()): UserRow | undefined {
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  if (!user) return undefined;
  if (user.plan === 'vip' && user.vip_expires_at !== null && user.vip_expires_at <= nowMs) {
    const settings = getEffectiveSettings();
    const expiredAt = user.vip_expires_at;
    db.transaction(() => {
      db.prepare(
        `UPDATE users SET plan = 'free', vip_expires_at = NULL, updated_at = ? WHERE id = ? AND plan = 'vip'`,
      ).run(nowMs, user.id);
      pauseExcessSessions(user.id, settings.freeMaxWhatsappSessions, nowMs);
      createNotification(
        user.id,
        'انتهاء اشتراك VIP',
        `انتهى اشتراك VIP الخاص بك بتاريخ ${formatCairoDateTime(expiredAt)}، وتمت إعادة حسابك تلقائياً إلى الباقة المجانية (${settings.freeDailyCommandLimit} أمر يومياً ورقم واتساب واحد). يمكنك التجديد في أي وقت عبر فودافون كاش.`,
        'warning',
        nowMs,
      );
      writeAuditLog({
        actorId: null,
        actorLabel: 'النظام التلقائي',
        channel: 'system',
        action: 'subscription.expired',
        targetType: 'user',
        targetId: user.id,
        details: { expiredAt },
        nowMs,
      });
    })();
    void dispatchUserExternalMessage(
      user.id,
      `⏳ انتهى اشتراك VIP الخاص بك بتاريخ ${formatCairoDateTime(expiredAt)}.\nتمت إعادة حسابك تلقائياً إلى الباقة المجانية.\nللتجديد اكتب .vip أو قم برفع إثبات التحويل من الموقع.`,
    );
    return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  }
  return user;
}

export function expireStaleSubscriptions(nowMs: number = Date.now()): number {
  const db = getDb();
  const stale = db
    .prepare(
      `SELECT id FROM users WHERE plan = 'vip' AND vip_expires_at IS NOT NULL AND vip_expires_at <= ?`,
    )
    .all(nowMs) as Array<{ id: string }>;
  for (const row of stale) {
    syncUserExpiry(row.id, nowMs);
  }
  if (stale.length > 0) {
    writeSystemLog('info', 'subscription', `Expired ${stale.length} VIP subscription(s) back to free plan.`);
  }
  return stale.length;
}

export interface QuotaSnapshot {
  userId: string;
  plan: PlanType;
  quotaDateCairo: string;
  commandsUsed: number;
  commandsLimit: number | null;
  commandsRemaining: number | null;
  commandsPercent: number;
  progressBar: string;
  imagesUsed: number;
  imagesLimit: number | null;
  imagesRemaining: number | null;
  videosUsed: number;
  videosLimit: number | null;
  videosRemaining: number | null;
  sessionsTotal: number;
  sessionsConnected: number;
  maxSessions: number;
  vipActivatedAt: number | null;
  vipExpiresAt: number | null;
  vipSupportPriority: boolean;
  vipAntiAbuseProtection: boolean;
  vipRateLimitPerMin: number;
  vipImageHourlyLimit: number;
  vipImageHourlyRemaining: number;
  vipVideoHourlyLimit: number;
  vipVideoHourlyRemaining: number;
  formattedMessage: string;
}

export function getUserQuotaSnapshot(
  userId: string,
  nowMs: number = Date.now(),
  exhaustedReason?: 'command' | 'image' | 'video' | null,
  ownerOverride = false,
): QuotaSnapshot {
  const user = syncUserExpiry(userId, nowMs);
  if (!user) throw new Error('المستخدم غير موجود.');

  const settings = getEffectiveSettings();
  const quotaDate = getCairoDateString(nowMs);
  const db = getDb();

  const row = db
    .prepare(
      `SELECT commands_used, images_used, videos_used FROM daily_quotas WHERE user_id = ? AND quota_date = ?`,
    )
    .get(user.id, quotaDate) as
    | { commands_used: number; images_used: number; videos_used: number }
    | undefined;

  const commandsUsed = row?.commands_used ?? 0;
  const imagesUsed = row?.images_used ?? 0;
  const videosUsed = row?.videos_used ?? 0;
  const sessionCounts = getUserSessionCounts(user.id);
  const maxSessions = getMaxSessionsForUser(user, settings);

  const imgHour = peekSlidingWindow(`vip:img:${user.id}`, settings.vipImagePerHourGuard, 3_600_000, nowMs);
  const vidHour = peekSlidingWindow(`vip:vid:${user.id}`, settings.vipVideoPerHourGuard, 3_600_000, nowMs);

  const isOwner =
    ownerOverride ||
    user.role === 'owner' ||
    isWhatsappOwnerPhone(user.phone) ||
    isTelegramOwnerPhone(user.phone);
  const isVip = user.plan === 'vip' && !isOwner;
  const commandsLimit = isOwner
    ? 100_000
    : isVip
      ? null
      : (user.custom_command_limit ?? settings.freeDailyCommandLimit);
  const imagesLimit = isOwner
    ? 500
    : isVip
      ? null
      : (user.custom_image_limit ?? settings.freeDailyImageLimit);
  const videosLimit = isOwner
    ? 500
    : isVip
      ? null
      : (user.custom_video_limit ?? settings.freeDailyVideoLimit);

  const { bar, percent } =
    commandsLimit !== null
      ? buildProgressBar(commandsUsed, commandsLimit, 20)
      : { bar: '█'.repeat(20), percent: 0 };

  const formattedMessage = buildQuotaMessage({
    plan: user.plan,
    commandsUsed,
    commandsLimit,
    imagesUsed,
    imagesLimit,
    videosUsed,
    videosLimit,
    activeSessions: sessionCounts.total,
    maxSessions,
    vipExpiresAt: user.vip_expires_at,
    vipAntiAbuseEnabled: settings.vipAntiAbuseProtection,
    isOwner,
    vipImageHourlyLimit: settings.vipImagePerHourGuard,
    vipImageHourlyRemaining: imgHour.remaining,
    vipVideoHourlyLimit: settings.vipVideoPerHourGuard,
    vipVideoHourlyRemaining: vidHour.remaining,
    exhaustedReason,
  });

  return {
    userId: user.id,
    plan: user.plan,
    quotaDateCairo: quotaDate,
    commandsUsed,
    commandsLimit,
    commandsRemaining: commandsLimit === null ? null : Math.max(0, commandsLimit - commandsUsed),
    commandsPercent: percent,
    progressBar: bar,
    imagesUsed,
    imagesLimit,
    imagesRemaining: imagesLimit === null ? null : Math.max(0, imagesLimit - imagesUsed),
    videosUsed,
    videosLimit,
    videosRemaining: videosLimit === null ? null : Math.max(0, videosLimit - videosUsed),
    sessionsTotal: sessionCounts.total,
    sessionsConnected: sessionCounts.connected,
    maxSessions,
    vipActivatedAt: user.vip_activated_at,
    vipExpiresAt: user.vip_expires_at,
    vipSupportPriority: isVip && settings.vipSupportPriority,
    vipAntiAbuseProtection: settings.vipAntiAbuseProtection,
    vipRateLimitPerMin: settings.vipRateLimitPerMin,
    vipImageHourlyLimit: settings.vipImagePerHourGuard,
    vipImageHourlyRemaining: imgHour.remaining,
    vipVideoHourlyLimit: settings.vipVideoPerHourGuard,
    vipVideoHourlyRemaining: vidHour.remaining,
    formattedMessage,
  };
}

export function preCheckQuotaAndAbuse(
  userId: string,
  costType: QuotaCostType,
  nowMs: number = Date.now(),
  options?: { bypassQuotaAndRate?: boolean; isOwner?: boolean },
): { ok: true; user: UserRow } | { ok: false; code: 'banned' | 'quota_exhausted' | 'rate_limited'; message: string } {
  const user = syncUserExpiry(userId, nowMs);
  if (!user) {
    return { ok: false, code: 'banned', message: 'الحساب غير موجود.' };
  }
  if (user.is_banned) {
    return {
      ok: false,
      code: 'banned',
      message: `🚫 هذا الحساب محظور من استخدام الخدمة.${user.ban_reason ? `\nالسبب: ${user.ban_reason}` : ''}`,
    };
  }
  if (costType === 'none') {
    return { ok: true, user };
  }

  const isOwner =
    options?.isOwner === true ||
    user.role === 'owner' ||
    isWhatsappOwnerPhone(user.phone) ||
    isTelegramOwnerPhone(user.phone);
  if (isOwner) {
    const snap = getUserQuotaSnapshot(user.id, nowMs, undefined, isOwner);
    if (snap.commandsRemaining !== null && snap.commandsRemaining <= 0) {
      return {
        ok: false,
        code: 'quota_exhausted',
        message: getUserQuotaSnapshot(user.id, nowMs, 'command', isOwner).formattedMessage,
      };
    }
    if (costType === 'image' && snap.imagesRemaining !== null && snap.imagesRemaining <= 0) {
      return {
        ok: false,
        code: 'quota_exhausted',
        message: getUserQuotaSnapshot(user.id, nowMs, 'image', isOwner).formattedMessage,
      };
    }
    if (costType === 'video' && snap.videosRemaining !== null && snap.videosRemaining <= 0) {
      return {
        ok: false,
        code: 'quota_exhausted',
        message: getUserQuotaSnapshot(user.id, nowMs, 'video', isOwner).formattedMessage,
      };
    }
    return { ok: true, user };
  }
  if (options?.bypassQuotaAndRate) return { ok: true, user };

  const settings = getEffectiveSettings();

  if (user.plan === 'vip') {
    if (settings.vipAntiAbuseProtection) {
      const perMin = peekSlidingWindow(`vip:cmd:${user.id}`, settings.vipRateLimitPerMin, 60_000, nowMs);
      if (perMin.remaining <= 0) {
        consumeSlidingWindow({
          bucketKey: `vip:cmd:${user.id}`,
          limit: settings.vipRateLimitPerMin,
          windowMs: 60_000,
          userId: user.id,
          scope: 'vip_commands_per_minute',
          logOnBlock: true,
          nowMs,
        });
        return {
          ok: false,
          code: 'rate_limited',
          message: `🛡️ حماية الاستخدام العادل: تجاوزت سرعة التنفيذ المسموحة (${settings.vipRateLimitPerMin} أمر/دقيقة). أوامرك في VIP غير محدودة، يرجى الانتظار ${Math.ceil(perMin.resetInMs / 1000)} ثانية.`,
        };
      }
      if (costType === 'image') {
        const imgW = peekSlidingWindow(`vip:img:${user.id}`, settings.vipImagePerHourGuard, 3_600_000, nowMs);
        if (imgW.remaining <= 0) {
          consumeSlidingWindow({
            bucketKey: `vip:img:${user.id}`,
            limit: settings.vipImagePerHourGuard,
            windowMs: 3_600_000,
            userId: user.id,
            scope: 'vip_images_per_hour',
            logOnBlock: true,
            nowMs,
          });
          return {
            ok: false,
            code: 'rate_limited',
            message: `🛡️ وصلت للحد الساعي المؤقت لحماية عمليات الصور (${settings.vipImagePerHourGuard}/ساعة). يرجى المحاولة بعد قليل.`,
          };
        }
      }
      if (costType === 'video') {
        const vidW = peekSlidingWindow(`vip:vid:${user.id}`, settings.vipVideoPerHourGuard, 3_600_000, nowMs);
        if (vidW.remaining <= 0) {
          consumeSlidingWindow({
            bucketKey: `vip:vid:${user.id}`,
            limit: settings.vipVideoPerHourGuard,
            windowMs: 3_600_000,
            userId: user.id,
            scope: 'vip_videos_per_hour',
            logOnBlock: true,
            nowMs,
          });
          return {
            ok: false,
            code: 'rate_limited',
            message: `🛡️ وصلت للحد الساعي المؤقت لحماية عمليات الفيديو (${settings.vipVideoPerHourGuard}/ساعة). يرجى المحاولة بعد قليل.`,
          };
        }
      }
    }
    return { ok: true, user };
  }

  const snap = getUserQuotaSnapshot(user.id, nowMs);
  if (snap.commandsRemaining !== null && snap.commandsRemaining <= 0) {
    return {
      ok: false,
      code: 'quota_exhausted',
      message: getUserQuotaSnapshot(user.id, nowMs, 'command', isOwner).formattedMessage,
    };
  }
  if (costType === 'image' && snap.imagesRemaining !== null && snap.imagesRemaining <= 0) {
    return {
      ok: false,
      code: 'quota_exhausted',
      message: getUserQuotaSnapshot(user.id, nowMs, 'image', isOwner).formattedMessage,
    };
  }
  if (costType === 'video' && snap.videosRemaining !== null && snap.videosRemaining <= 0) {
    return {
      ok: false,
      code: 'quota_exhausted',
      message: getUserQuotaSnapshot(user.id, nowMs, 'video', isOwner).formattedMessage,
    };
  }
  return { ok: true, user };
}

export function commitQuotaConsumption(
  userId: string,
  costType: QuotaCostType,
  nowMs: number = Date.now(),
  skipRateWindow = false,
  bypassLimits = false,
): { ok: true; snapshot: QuotaSnapshot } | { ok: false; code: 'quota_exhausted' | 'rate_limited'; message: string } {
  if (costType === 'none') {
    return { ok: true, snapshot: getUserQuotaSnapshot(userId, nowMs, undefined, bypassLimits) };
  }

  const db = getDb();
  const settings = getEffectiveSettings();
  const quotaDate = getCairoDateString(nowMs);
  // Keep owner identity available after the transaction for the returned quota message.
  const snapshotUser = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  const ownerForSnapshot = Boolean(
    bypassLimits ||
    snapshotUser?.role === 'owner' ||
    isWhatsappOwnerPhone(snapshotUser?.phone) ||
    isTelegramOwnerPhone(snapshotUser?.phone)
  );

  const txResult = db.transaction((): { ok: true } | { ok: false; reason: 'command' | 'image' | 'video' | 'rate' } => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    if (!user) return { ok: false, reason: 'command' };

    const isOwner =
      bypassLimits ||
      user.role === 'owner' ||
      isWhatsappOwnerPhone(user.phone) ||
      isTelegramOwnerPhone(user.phone);
    const isVip =
      !isOwner &&
      user.plan === 'vip' &&
      (user.vip_expires_at === null || user.vip_expires_at > nowMs);
    db.prepare(
      `INSERT OR IGNORE INTO daily_quotas (user_id, quota_date, commands_used, images_used, videos_used, updated_at)
       VALUES (?, ?, 0, 0, 0, ?)`,
    ).run(user.id, quotaDate, nowMs);

    const row = db
      .prepare(`SELECT commands_used, images_used, videos_used FROM daily_quotas WHERE user_id = ? AND quota_date = ?`)
      .get(user.id, quotaDate) as { commands_used: number; images_used: number; videos_used: number };

    if (isOwner) {
      if (row.commands_used >= 100_000) return { ok: false, reason: 'command' };
      if (costType === 'image' && row.images_used >= 500) return { ok: false, reason: 'image' };
      if (costType === 'video' && row.videos_used >= 500) return { ok: false, reason: 'video' };
    } else if (!isVip) {
      const cmdLimit = user.custom_command_limit ?? settings.freeDailyCommandLimit;
      const imgLimit = user.custom_image_limit ?? settings.freeDailyImageLimit;
      const vidLimit = user.custom_video_limit ?? settings.freeDailyVideoLimit;

      if (row.commands_used >= cmdLimit) return { ok: false, reason: 'command' };
      if (costType === 'image' && row.images_used >= imgLimit) return { ok: false, reason: 'image' };
      if (costType === 'video' && row.videos_used >= vidLimit) return { ok: false, reason: 'video' };
    } else if (settings.vipAntiAbuseProtection && !skipRateWindow) {
      const cmdRes = consumeSlidingWindow({
        bucketKey: `vip:cmd:${user.id}`,
        limit: settings.vipRateLimitPerMin,
        windowMs: 60_000,
        userId: user.id,
        scope: 'vip_commands_per_minute',
        logOnBlock: true,
        nowMs,
      });
      if (!cmdRes.allowed) return { ok: false, reason: 'rate' };
      if (costType === 'image') {
        const imgRes = consumeSlidingWindow({
          bucketKey: `vip:img:${user.id}`,
          limit: settings.vipImagePerHourGuard,
          windowMs: 3_600_000,
          userId: user.id,
          scope: 'vip_images_per_hour',
          logOnBlock: true,
          nowMs,
        });
        if (!imgRes.allowed) return { ok: false, reason: 'rate' };
      }
      if (costType === 'video') {
        const vidRes = consumeSlidingWindow({
          bucketKey: `vip:vid:${user.id}`,
          limit: settings.vipVideoPerHourGuard,
          windowMs: 3_600_000,
          userId: user.id,
          scope: 'vip_videos_per_hour',
          logOnBlock: true,
          nowMs,
        });
        if (!vidRes.allowed) return { ok: false, reason: 'rate' };
      }
    }

    const addImg = costType === 'image' ? 1 : 0;
    const addVid = costType === 'video' ? 1 : 0;
    db.prepare(
      `UPDATE daily_quotas
       SET commands_used = commands_used + 1,
           images_used = images_used + ?,
           videos_used = videos_used + ?,
           updated_at = ?
       WHERE user_id = ? AND quota_date = ?`,
    ).run(addImg, addVid, nowMs, user.id, quotaDate);

    return { ok: true };
  })();

  if (!txResult.ok) {
    if (txResult.reason === 'rate') {
      return {
        ok: false,
        code: 'rate_limited',
        message: '🛡️ حماية الاستخدام العادل: يرجى التمهل قليلاً قبل إرسال الأمر التالي.',
      };
    }
    return {
      ok: false,
      code: 'quota_exhausted',
      message: getUserQuotaSnapshot(userId, nowMs, txResult.reason, ownerForSnapshot).formattedMessage,
    };
  }

  return { ok: true, snapshot: getUserQuotaSnapshot(userId, nowMs, undefined, ownerForSnapshot) };
}

export function createPaymentRequest(params: {
  userId: string;
  proofFilename: string;
  proofMime: string;
  senderPhone?: string | null;
  whatsappNumber?: string | null;
  source: 'web' | 'telegram' | 'whatsapp';
  nowMs?: number;
}): PaymentRequestRow {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const user = syncUserExpiry(params.userId, nowMs);
  if (!user) throw new Error('المستخدم غير موجود.');
  if (user.is_banned) throw new Error('لا يمكن تقديم طلب اشتراك لحساب محظور.');

  const settings = getEffectiveSettings();
  const senderNorm = params.senderPhone ? normalizePhone(params.senderPhone) : null;
  const waNorm = params.whatsappNumber
    ? normalizePhone(params.whatsappNumber)
    : user.phone
      ? normalizePhone(user.phone)
      : null;

  return db.transaction(() => {
    const existingPending = db
      .prepare(`SELECT id, order_code FROM payment_requests WHERE user_id = ? AND status = 'Pending' LIMIT 1`)
      .get(user.id) as { id: string; order_code: string } | undefined;
    if (existingPending) {
      throw new Error(`لديك بالفعل طلب اشتراك قيد المراجعة (${existingPending.order_code}). يرجى انتظار رد المطور.`);
    }

    const id = generateId('pay');
    const orderCode = generateOrderCode();
    db.prepare(
      `INSERT INTO payment_requests (
        id, order_code, user_id, amount_egp, payment_method, receiver_number,
        sender_phone, whatsapp_number, proof_filename, proof_mime, source,
        status, duration_days, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'Vodafone Cash', ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?)`,
    ).run(
      id,
      orderCode,
      user.id,
      settings.vipPriceEgp,
      settings.vodafoneCashNumber,
      senderNorm,
      waNorm,
      params.proofFilename,
      params.proofMime,
      params.source,
      settings.vipDurationDays,
      nowMs,
      nowMs,
    );

    createNotification(
      user.id,
      'تم استلام طلب اشتراك VIP',
      `تم تسجيل طلبك رقم ${orderCode} بمبلغ ${settings.vipPriceEgp} ج.م عبر فودافون كاش وهو الآن قيد مراجعة المطور. لا يتم تفعيل الاشتراك إلا بعد الموافقة اليدوية.`,
      'info',
      nowMs,
    );

    writeAuditLog({
      actorId: user.id,
      actorLabel: user.display_name,
      channel: params.source,
      action: 'payment.submitted',
      targetType: 'payment_request',
      targetId: id,
      details: { orderCode, amountEgp: settings.vipPriceEgp, source: params.source },
      nowMs,
    });

    return db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(id) as PaymentRequestRow;
  })();
}

export interface DecisionActor {
  id?: string | null;
  label: string;
  via: 'web' | 'telegram';
}

export type DecisionResult =
  | { ok: true; payment: PaymentRequestRow; user: UserRow }
  | { ok: false; code: 'NOT_FOUND' | 'ALREADY_DECIDED' | 'INVALID_STATE'; message: string };

export function approvePaymentRequest(
  paymentId: string,
  actor: DecisionActor,
  nowMs: number = Date.now(),
): DecisionResult {
  const db = getDb();

  const res = db.transaction((): DecisionResult => {
    const req = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(paymentId) as
      | PaymentRequestRow
      | undefined;
    if (!req) return { ok: false, code: 'NOT_FOUND', message: 'طلب الاشتراك غير موجود.' };
    if (req.status !== 'Pending') {
      return {
        ok: false,
        code: 'ALREADY_DECIDED',
        message: `تم اتخاذ قرار مسبق على هذا الطلب (الحالة الحالية: ${req.status}). لا يمكن تنفيذ القرار مرتين.`,
      };
    }

    const settings = getEffectiveSettings();
    const durationDays = req.duration_days > 0 ? req.duration_days : settings.vipDurationDays;
    const activatedAt = nowMs;
    const expiresAt = addDaysMs(activatedAt, durationDays);

    const update = db
      .prepare(
        `UPDATE payment_requests
         SET status = 'Approved', reviewed_by = ?, reviewed_via = ?, reviewed_at = ?,
             activated_at = ?, expires_at = ?, updated_at = ?
         WHERE id = ? AND status = 'Pending'`,
      )
      .run(actor.label, actor.via, nowMs, activatedAt, expiresAt, nowMs, req.id);

    if (update.changes !== 1) {
      return {
        ok: false,
        code: 'ALREADY_DECIDED',
        message: 'تم اتخاذ قرار مسبق على هذا الطلب من قبل.',
      };
    }

    db.prepare(
      `UPDATE users SET plan = 'vip', vip_activated_at = ?, vip_expires_at = ?, updated_at = ? WHERE id = ?`,
    ).run(activatedAt, expiresAt, nowMs, req.user_id);

    db.prepare(
      `UPDATE whatsapp_sessions SET status = 'disconnected', last_error = NULL, updated_at = ?
       WHERE user_id = ? AND status = 'paused_plan'`,
    ).run(nowMs, req.user_id);

    createNotification(
      req.user_id,
      'تم تفعيل اشتراك VIP بنجاح',
      `مبروك! تمت الموافقة على طلبك رقم ${req.order_code}. باقة VIP مفعلة الآن حتى ${formatCairoDateTime(expiresAt)} (لمدة ${durationDays} يومًا).`,
      'success',
      nowMs,
    );

    writeAuditLog({
      actorId: actor.id,
      actorLabel: actor.label,
      channel: actor.via,
      action: 'payment.approved',
      targetType: 'payment_request',
      targetId: req.id,
      details: {
        orderCode: req.order_code,
        userId: req.user_id,
        amountEgp: req.amount_egp,
        durationDays,
        activatedAt,
        expiresAt,
      },
      nowMs,
    });

    const updatedPayment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(req.id) as PaymentRequestRow;
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user_id) as UserRow;
    return { ok: true, payment: updatedPayment, user: updatedUser };
  })();

  if (res.ok) {
    void dispatchUserExternalMessage(
      res.user.id,
      `👑 تم تفعيل اشتراك VIP بنجاح!\n🧾 رقم الطلب: ${res.payment.order_code}\n📅 تاريخ التفعيل: ${formatCairoDateTime(res.payment.activated_at)}\n⏳ ينتهي في: ${formatCairoDateTime(res.payment.expires_at)}\n♾️ الأوامر: غير محدودة (مع حماية من إساءة الاستخدام)\n📱 يمكنك الآن ربط حتى ${getMaxSessionsForUser(res.user)} أرقام واتساب.`,
    );
  }
  return res;
}

export function rejectPaymentRequest(
  paymentId: string,
  actor: DecisionActor,
  reason?: string | null,
  nowMs: number = Date.now(),
): DecisionResult {
  const db = getDb();
  const cleanReason = reason?.trim() ? reason.trim().slice(0, 300) : null;

  const res = db.transaction((): DecisionResult => {
    const req = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(paymentId) as
      | PaymentRequestRow
      | undefined;
    if (!req) return { ok: false, code: 'NOT_FOUND', message: 'طلب الاشتراك غير موجود.' };
    if (req.status !== 'Pending') {
      return {
        ok: false,
        code: 'ALREADY_DECIDED',
        message: `تم اتخاذ قرار مسبق على هذا الطلب (الحالة الحالية: ${req.status}).`,
      };
    }

    const update = db
      .prepare(
        `UPDATE payment_requests
         SET status = 'Rejected', rejection_reason = ?, reviewed_by = ?, reviewed_via = ?,
             reviewed_at = ?, updated_at = ?
         WHERE id = ? AND status = 'Pending'`,
      )
      .run(cleanReason, actor.label, actor.via, nowMs, nowMs, req.id);

    if (update.changes !== 1) {
      return { ok: false, code: 'ALREADY_DECIDED', message: 'تم اتخاذ قرار مسبق على هذا الطلب.' };
    }

    createNotification(
      req.user_id,
      'تم رفض طلب اشتراك VIP',
      `تم رفض طلبك رقم ${req.order_code}.${cleanReason ? ` السبب: ${cleanReason}` : ' يرجى التأكد من إثبات التحويل وإعادة المحاولة.'}`,
      'error',
      nowMs,
    );

    writeAuditLog({
      actorId: actor.id,
      actorLabel: actor.label,
      channel: actor.via,
      action: 'payment.rejected',
      targetType: 'payment_request',
      targetId: req.id,
      details: { orderCode: req.order_code, userId: req.user_id, reason: cleanReason },
      nowMs,
    });

    const updatedPayment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(req.id) as PaymentRequestRow;
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user_id) as UserRow;
    return { ok: true, payment: updatedPayment, user: updatedUser };
  })();

  if (res.ok) {
    void dispatchUserExternalMessage(
      res.user.id,
      `❌ تم رفض طلب اشتراك VIP رقم ${res.payment.order_code}.${cleanReason ? `\nالسبب: ${cleanReason}` : ''}\nيمكنك مراجعة الإيصال وإرسال طلب جديد أو التواصل مع الدعم الفني.`,
    );
  }
  return res;
}

export function cancelSubscriptionOrPayment(
  paymentId: string,
  actor: DecisionActor,
  reason?: string | null,
  nowMs: number = Date.now(),
): DecisionResult {
  const db = getDb();
  const cleanReason = reason?.trim() ? reason.trim().slice(0, 300) : null;
  const settings = getEffectiveSettings();

  const res = db.transaction((): DecisionResult => {
    const req = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(paymentId) as
      | PaymentRequestRow
      | undefined;
    if (!req) return { ok: false, code: 'NOT_FOUND', message: 'طلب الاشتراك غير موجود.' };

    const allowedPrev: PaymentStatus[] = ['Pending', 'Approved'];
    if (!allowedPrev.includes(req.status)) {
      return {
        ok: false,
        code: 'INVALID_STATE',
        message: `لا يمكن إلغاء هذا الطلب لأن حالته الحالية هي ${req.status}.`,
      };
    }

    const wasApproved = req.status === 'Approved';
    const update = db
      .prepare(
        `UPDATE payment_requests
         SET status = 'Cancelled', rejection_reason = COALESCE(?, rejection_reason),
             reviewed_by = ?, reviewed_via = ?, reviewed_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('Pending', 'Approved')`,
      )
      .run(cleanReason, actor.label, actor.via, nowMs, nowMs, req.id);

    if (update.changes !== 1) {
      return { ok: false, code: 'ALREADY_DECIDED', message: 'تم تعديل حالة هذا الطلب بالفعل.' };
    }

    if (wasApproved) {
      db.prepare(
        `UPDATE users SET plan = 'free', vip_expires_at = NULL, updated_at = ? WHERE id = ?`,
      ).run(nowMs, req.user_id);
      pauseExcessSessions(req.user_id, settings.freeMaxWhatsappSessions, nowMs);
    }

    createNotification(
      req.user_id,
      wasApproved ? 'تم إلغاء اشتراك VIP' : 'تم إلغاء طلب الاشتراك',
      wasApproved
        ? `تم إيقاف اشتراك VIP المرتبط بالطلب ${req.order_code} وإعادة حسابك إلى الباقة المجانية مع الاحتفاظ بسجل المعاملة.${cleanReason ? ` السبب: ${cleanReason}` : ''}`
        : `تم إلغاء طلب الاشتراك رقم ${req.order_code}.${cleanReason ? ` السبب: ${cleanReason}` : ''}`,
      'warning',
      nowMs,
    );

    writeAuditLog({
      actorId: actor.id,
      actorLabel: actor.label,
      channel: actor.via,
      action: wasApproved ? 'subscription.cancelled' : 'payment.cancelled',
      targetType: 'payment_request',
      targetId: req.id,
      details: { orderCode: req.order_code, userId: req.user_id, wasApproved, reason: cleanReason },
      nowMs,
    });

    const updatedPayment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(req.id) as PaymentRequestRow;
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user_id) as UserRow;
    return { ok: true, payment: updatedPayment, user: updatedUser };
  })();

  if (res.ok) {
    void dispatchUserExternalMessage(
      res.user.id,
      `🚫 تم إلغاء اشتراك/طلب VIP رقم ${res.payment.order_code}.${cleanReason ? `\nالسبب: ${cleanReason}` : ''}\nتم الاحتفاظ بسجل المعاملة وإعادة الحساب إلى الباقة المجانية.`,
    );
  }
  return res;
}

export function setUserQuotaOverride(params: {
  userId: string;
  commandsUsedToday?: number;
  customCommandLimit?: number | null;
  customImageLimit?: number | null;
  customVideoLimit?: number | null;
  customMaxSessions?: number | null;
  actor: DecisionActor;
}): UserRow {
  const db = getDb();
  const now = Date.now();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(params.userId) as UserRow | undefined;
  if (!user) throw new Error('المستخدم غير موجود.');

  db.transaction(() => {
    db.prepare(
      `UPDATE users
       SET custom_command_limit = ?,
           custom_image_limit = ?,
           custom_video_limit = ?,
           custom_max_sessions = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      params.customCommandLimit !== undefined ? params.customCommandLimit : user.custom_command_limit,
      params.customImageLimit !== undefined ? params.customImageLimit : user.custom_image_limit,
      params.customVideoLimit !== undefined ? params.customVideoLimit : user.custom_video_limit,
      params.customMaxSessions !== undefined ? params.customMaxSessions : user.custom_max_sessions,
      now,
      user.id,
    );

    if (params.commandsUsedToday !== undefined) {
      const today = getCairoDateString(now);
      const val = Math.max(0, Math.floor(params.commandsUsedToday));
      db.prepare(
        `INSERT INTO daily_quotas (user_id, quota_date, commands_used, images_used, videos_used, updated_at)
         VALUES (?, ?, ?, 0, 0, ?)
         ON CONFLICT(user_id, quota_date) DO UPDATE SET commands_used = excluded.commands_used, updated_at = excluded.updated_at`,
      ).run(user.id, today, val, now);
    }

    writeAuditLog({
      actorId: params.actor.id,
      actorLabel: params.actor.label,
      channel: params.actor.via,
      action: 'user.quota_adjusted',
      targetType: 'user',
      targetId: user.id,
      details: {
        commandsUsedToday: params.commandsUsedToday,
        customCommandLimit: params.customCommandLimit,
        customImageLimit: params.customImageLimit,
        customVideoLimit: params.customVideoLimit,
        customMaxSessions: params.customMaxSessions,
      },
      nowMs: now,
    });
  })();

  return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as UserRow;
}
