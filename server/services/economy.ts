import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { generateId, normalizePhone } from '../crypto.ts';
import { getDb } from '../db.ts';

const BRAND_HEADER = '𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𓆪';

export const COOLDOWNS = {
  dailyMs: 24 * 60 * 60 * 1000,
  weeklyMs: 7 * 24 * 60 * 60 * 1000,
  workMs: 3 * 60 * 1000,
  investMs: 5 * 60 * 1000,
  diceMs: 15 * 1000,
  guessMs: 15 * 1000,
  boxMs: 10 * 60 * 1000,
} as const;

export interface StoreItemDef {
  id: number;
  emoji: string;
  name: string;
  price: number;
  sellPrice: number;
  description: string;
}

export const STORE_ITEMS: StoreItemDef[] = [
  { id: 1, emoji: '💍', name: 'خاتم فضي', price: 150, sellPrice: 105, description: 'قطعة أنيقة لبداية الثروة' },
  { id: 2, emoji: '⌚', name: 'ساعة ذهبية', price: 400, sellPrice: 280, description: 'دقة وفخامة في كل ثانية' },
  { id: 3, emoji: '📱', name: 'هاتف النخبة', price: 850, sellPrice: 595, description: 'هاتف مطلي بالتيتانيوم' },
  { id: 4, emoji: '🪙', name: 'سبيكة ذهب', price: 1500, sellPrice: 1050, description: 'احتياطي مالي صلب 24 قيراط' },
  { id: 5, emoji: '🏎️', name: 'سيارة فاخرة', price: 3500, sellPrice: 2450, description: 'سرعة وهيبة داخل الجروب' },
  { id: 6, emoji: '🛥️', name: 'يخت ملكي', price: 7500, sellPrice: 5250, description: 'رمز النخبة والثراء الفاحش' },
  { id: 7, emoji: '🏰', name: 'قصر الإمبراطورية', price: 15000, sellPrice: 10500, description: 'عقار أسطوري في القمة' },
  { id: 8, emoji: '👑', name: 'تاج ROSSI & HITLAR', price: 30000, sellPrice: 21000, description: 'أعلى وسام شرف اقتصادي' },
  { id: 9, emoji: '⚔️', name: 'سيف حديدي', price: 500, sellPrice: 350, description: 'سلاح تقليدي ضمن نظام المغامرات' },
];

interface MissionDef {
  key: string;
  title: string;
  target: number;
  rewardCoins: number;
  rewardXp: number;
  progress: (acc: EconomyAccountRow) => number;
}

const MISSIONS: MissionDef[] = [
  {
    key: 'daily_1',
    title: 'استلام المكافأة اليومية',
    target: 1,
    rewardCoins: 150,
    rewardXp: 20,
    progress: (a) => a.daily_claims,
  },
  {
    key: 'work_3',
    title: 'تنفيذ 3 مهام عمل',
    target: 3,
    rewardCoins: 300,
    rewardXp: 35,
    progress: (a) => a.work_count,
  },
  {
    key: 'games_5',
    title: 'لعب 5 جولات ألعاب/صناديق',
    target: 5,
    rewardCoins: 400,
    rewardXp: 45,
    progress: (a) => a.games_played + a.boxes_opened,
  },
  {
    key: 'shop_1',
    title: 'شراء منتج من المتجر',
    target: 1,
    rewardCoins: 250,
    rewardXp: 30,
    progress: (a) => a.purchases_count,
  },
  {
    key: 'social_1',
    title: 'تحويل أموال أو إهداء عنصر',
    target: 1,
    rewardCoins: 300,
    rewardXp: 35,
    progress: (a) => a.transfers_count + a.gifts_count,
  },
];

interface AchievementDef {
  key: string;
  emoji: string;
  title: string;
  description: string;
  check: (a: EconomyAccountRow) => boolean;
}

const ACHIEVEMENTS: AchievementDef[] = [
  {
    key: 'first_coin',
    emoji: '🪙',
    title: 'أول خطوة',
    description: 'اكسب أول عملة في حسابك',
    check: (a) => a.total_earned > 0,
  },
  {
    key: 'hard_worker',
    emoji: '💼',
    title: 'عامل مجتهد',
    description: 'أكمل 3 مهام عمل',
    check: (a) => a.work_count >= 3,
  },
  {
    key: 'smart_buyer',
    emoji: '🛍️',
    title: 'متسوق النخبة',
    description: 'اشترِ منتجاً من المتجر',
    check: (a) => a.purchases_count >= 1,
  },
  {
    key: 'generous_heart',
    emoji: '🎁',
    title: 'كريم الجروب',
    description: 'نفّذ عملية تحويل أو إهداء',
    check: (a) => a.transfers_count + a.gifts_count >= 1,
  },
  {
    key: 'lucky_player',
    emoji: '🎲',
    title: 'نجم الألعاب',
    description: 'فُز في 3 ألعاب',
    check: (a) => a.games_won >= 3,
  },
  {
    key: 'group_rich',
    emoji: '💎',
    title: 'ثري الإمبراطورية',
    description: 'امتلك رصيد 3,000 عملة أو أكثر',
    check: (a) => a.balance >= 3000,
  },
  {
    key: 'level_legend',
    emoji: '👑',
    title: 'سيد المستوى',
    description: 'الوصول إلى المستوى 5 أو أعلى',
    check: (a) => a.level >= 5,
  },
];

const WORK_SCENARIOS: Array<[string, number, number]> = [
  ['تطوير سكريبت أتمتة لإحدى الشركات', 150, 240],
  ['تأمين سيرفرات VIP ضد الهجمات', 170, 260],
  ['تصميم شعار احترافي لعلامة تجارية', 130, 210],
  ['إدارة حملة إعلانية ناجحة', 140, 230],
  ['تحليل بيانات سوق العملات الرقمية', 160, 250],
  ['تنظيم فعالية ضخمة داخل الجروب', 120, 200],
];

export interface EconomyAccountRow {
  group_jid: string;
  member_id: string;
  display_name: string;
  balance: number;
  xp: number;
  level: number;
  total_earned: number;
  total_spent: number;
  daily_claims: number;
  weekly_claims: number;
  work_count: number;
  invest_count: number;
  games_played: number;
  games_won: number;
  transfers_count: number;
  purchases_count: number;
  gifts_count: number;
  boxes_opened: number;
  streak_days: number;
  last_daily_at: number | null;
  last_weekly_at: number | null;
  last_work_at: number | null;
  last_invest_at: number | null;
  last_dice_at: number | null;
  last_guess_at: number | null;
  last_box_at: number | null;
  guess_secret: number | null;
  guess_attempts: number;
  missions_claimed_json: string;
  created_at: number;
  updated_at: number;
}

export interface EconomyContextInput {
  userId: string;
  chatJid?: string;
  isGroup?: boolean;
  senderJid?: string;
  senderPhone?: string;
  senderName?: string;
  mentionedJids?: string[];
  nowMs?: number;
}

export interface EconomyScope {
  groupJid: string;
  memberId: string;
  displayName: string;
  isGroup: boolean;
  mentionedMemberIds: string[];
  nowMs: number;
}

export interface EconomyResult {
  ok: boolean;
  reply: string;
}

export function extractMemberIdFromJid(rawJidOrPhone: string | undefined | null): string {
  const raw = (rawJidOrPhone || '').trim();
  if (!raw) return '';
  if (raw.includes('@lid')) {
    const clean = raw.split('@')[0]?.split(':')[0] || '';
    return clean ? `lid:${clean}` : '';
  }
  const beforeAt = raw.split('@')[0] || raw;
  const beforeColon = beforeAt.split(':')[0] || beforeAt;
  const norm = normalizePhone(beforeColon);
  if (norm && norm.length >= 6) return norm;
  const safe = beforeColon.replace(/[^a-zA-Z0-9._-]/g, '');
  return safe;
}

export function resolveEconomyScope(ctx: EconomyContextInput): EconomyScope {
  const isGroup = Boolean(ctx.isGroup && ctx.chatJid);
  const groupJid = isGroup
    ? ctx.chatJid!
    : ctx.chatJid
      ? `dm:${ctx.chatJid}`
      : `private:${ctx.userId}`;

  const memberFromJid = extractMemberIdFromJid(ctx.senderJid);
  const memberFromPhone = normalizePhone(ctx.senderPhone);
  const memberId = memberFromPhone || memberFromJid || ctx.userId;

  const cleanName = (ctx.senderName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const displayName = cleanName || (memberFromPhone ? `+${memberFromPhone}` : memberId);

  const mentionedMemberIds: string[] = [];
  for (const jid of ctx.mentionedJids || []) {
    const id = extractMemberIdFromJid(jid);
    if (id && !mentionedMemberIds.includes(id)) mentionedMemberIds.push(id);
  }

  return {
    groupJid,
    memberId,
    displayName,
    isGroup,
    mentionedMemberIds,
    nowMs: ctx.nowMs ?? Date.now(),
  };
}

function calculateLevelFromXp(xp: number): number {
  if (xp <= 0) return 1;
  return 1 + Math.floor(Math.sqrt(xp / 25));
}

function xpRequiredForLevel(level: number): number {
  if (level <= 1) return 0;
  return (level - 1) * (level - 1) * 25;
}

function getRankTitle(level: number): string {
  if (level >= 12) return 'أسطورة الإمبراطورية 👑';
  if (level >= 8) return 'بارون الاقتصاد 💎';
  if (level >= 5) return 'مستثمر محترف 📈';
  if (level >= 3) return 'تاجر صاعد 💼';
  return 'مبتدئ في الإمبراطورية 🌱';
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function formatRemainingTime(ms: number): string {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} يوم`);
  if (hours > 0) parts.push(`${hours} ساعة`);
  if (mins > 0) parts.push(`${mins} دقيقة`);
  if (secs > 0 && days === 0) parts.push(`${secs} ثانية`);
  return parts.join(' و ');
}

function buildProgressBar(current: number, total: number, size = 10): string {
  const ratio = total <= 0 ? 1 : Math.min(1, Math.max(0, current / total));
  const filled = Math.round(ratio * size);
  return '█'.repeat(filled) + '░'.repeat(size - filled);
}

function formatCard(title: string, lines: string[], footer?: string): string {
  const out = [BRAND_HEADER, title, '───────────────', ...lines];
  if (footer) {
    out.push('───────────────', footer);
  }
  return out.join('\n');
}

function parseStrictPositiveInt(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{1,9}$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 1_000_000_000) return null;
  return parsed;
}

function ensureAccountInTx(
  db: Database.Database,
  groupJid: string,
  memberId: string,
  displayName: string,
  nowMs: number,
): EconomyAccountRow {
  db.prepare(
    `INSERT OR IGNORE INTO economy_accounts (
      group_jid, member_id, display_name, balance, xp, level, created_at, updated_at
    ) VALUES (?, ?, ?, 0, 0, 1, ?, ?)`,
  ).run(groupJid, memberId, displayName, nowMs, nowMs);

  const row = db
    .prepare('SELECT * FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
    .get(groupJid, memberId) as EconomyAccountRow;

  const isFallbackName = !displayName || displayName === memberId || displayName.startsWith('+');
  const existingIsFallback = !row.display_name || row.display_name === memberId || row.display_name.startsWith('+');
  if (displayName && (!isFallbackName || existingIsFallback) && row.display_name !== displayName) {
    db.prepare(
      'UPDATE economy_accounts SET display_name = ?, updated_at = ? WHERE group_jid = ? AND member_id = ?',
    ).run(displayName, nowMs, groupJid, memberId);
    row.display_name = displayName;
  }
  return row;
}

function recordTransactionInTx(
  db: Database.Database,
  params: {
    groupJid: string;
    memberId: string;
    txType: string;
    amount: number;
    balanceAfter: number;
    counterpartyId?: string | null;
    note?: string;
    nowMs: number;
  },
): void {
  db.prepare(
    `INSERT INTO economy_transactions (
      id, group_jid, member_id, tx_type, amount, balance_after, counterparty_id, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    generateId('eco'),
    params.groupJid,
    params.memberId,
    params.txType,
    params.amount,
    params.balanceAfter,
    params.counterpartyId ?? null,
    params.note ?? null,
    params.nowMs,
  );
}

function syncAchievementsInTx(
  db: Database.Database,
  account: EconomyAccountRow,
  nowMs: number,
): AchievementDef[] {
  const existing = db
    .prepare('SELECT achievement_key FROM economy_achievements WHERE group_jid = ? AND member_id = ?')
    .all(account.group_jid, account.member_id) as Array<{ achievement_key: string }>;
  const owned = new Set(existing.map((e) => e.achievement_key));
  const newlyUnlocked: AchievementDef[] = [];

  for (const ach of ACHIEVEMENTS) {
    if (!owned.has(ach.key) && ach.check(account)) {
      db.prepare(
        'INSERT OR IGNORE INTO economy_achievements (group_jid, member_id, achievement_key, unlocked_at) VALUES (?, ?, ?, ?)',
      ).run(account.group_jid, account.member_id, ach.key, nowMs);
      newlyUnlocked.push(ach);
    }
  }
  return newlyUnlocked;
}

function grantRewardsAndSyncLevel(
  db: Database.Database,
  groupJid: string,
  memberId: string,
  coinsDelta: number,
  xpDelta: number,
  nowMs: number,
): { account: EconomyAccountRow; leveledUp: boolean; newlyUnlocked: AchievementDef[] } {
  const current = db
    .prepare('SELECT * FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
    .get(groupJid, memberId) as EconomyAccountRow;

  const newBalance = Math.max(0, current.balance + coinsDelta);
  const newXp = Math.max(0, current.xp + xpDelta);
  const newLevel = calculateLevelFromXp(newXp);
  const leveledUp = newLevel > current.level;

  db.prepare(
    `UPDATE economy_accounts
     SET balance = ?, xp = ?, level = ?,
         total_earned = total_earned + ?,
         total_spent = total_spent + ?,
         updated_at = ?
     WHERE group_jid = ? AND member_id = ?`,
  ).run(
    newBalance,
    newXp,
    newLevel,
    coinsDelta > 0 ? coinsDelta : 0,
    coinsDelta < 0 ? Math.abs(coinsDelta) : 0,
    nowMs,
    groupJid,
    memberId,
  );

  const updated = db
    .prepare('SELECT * FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
    .get(groupJid, memberId) as EconomyAccountRow;
  const newlyUnlocked = syncAchievementsInTx(db, updated, nowMs);
  return { account: updated, leveledUp, newlyUnlocked };
}

function resolveTargetMemberFromArgs(scope: EconomyScope, argsText: string): {
  targetMemberId: string | null;
  remainingText: string;
} {
  let cleanText = argsText.trim();
  let targetId: string | null = null;

  if (scope.mentionedMemberIds.length > 0) {
    targetId = scope.mentionedMemberIds[0];
    // Strip any @digits token from argsText so only amount/itemId remains
    cleanText = cleanText.replace(/@\S+/g, ' ').replace(/\s+/g, ' ').trim();
    return { targetMemberId: targetId, remainingText: cleanText };
  }

  // Fallback: look for @number or 10-15 digit phone inside argsText
  const atMatch = cleanText.match(/@([0-9]{6,16})/);
  if (atMatch) {
    targetId = extractMemberIdFromJid(atMatch[1]);
    cleanText = cleanText.replace(atMatch[0], ' ').replace(/\s+/g, ' ').trim();
    return { targetMemberId: targetId, remainingText: cleanText };
  }

  const tokens = cleanText.split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (/^\+?\d{10,15}$/.test(t)) {
      targetId = normalizePhone(t);
      tokens.splice(i, 1);
      return { targetMemberId: targetId, remainingText: tokens.join(' ').trim() };
    }
  }

  return { targetMemberId: null, remainingText: cleanText };
}

function getGroupRankPosition(db: Database.Database, groupJid: string, memberId: string): {
  rank: number;
  totalMembers: number;
} {
  const ordered = db
    .prepare(
      `SELECT member_id FROM economy_accounts
       WHERE group_jid = ?
       ORDER BY balance DESC, xp DESC, updated_at ASC`,
    )
    .all(groupJid) as Array<{ member_id: string }>;
  const idx = ordered.findIndex((r) => r.member_id === memberId);
  return {
    rank: idx === -1 ? ordered.length + 1 : idx + 1,
    totalMembers: ordered.length,
  };
}

function formatUnlockedSuffix(leveledUp: boolean, newLevel: number, unlocked: AchievementDef[]): string[] {
  const lines: string[] = [];
  if (leveledUp) {
    lines.push(`🎉 ترقية مستوى! وصلت الآن إلى المستوى ${newLevel} (${getRankTitle(newLevel)})`);
  }
  for (const a of unlocked) {
    lines.push(`🏅 إنجاز جديد مفتوح: ${a.emoji} *${a.title}*`);
  }
  return lines;
}

// 1. .فلوسي
export function getWallet(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const res = db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    const { rank, totalMembers } = getGroupRankPosition(db, scope.groupJid, scope.memberId);
    const itemCount = (
      db
        .prepare('SELECT COALESCE(SUM(quantity), 0) as c FROM economy_inventories WHERE group_jid = ? AND member_id = ?')
        .get(scope.groupJid, scope.memberId) as { c: number }
    ).c;
    const recentTx = db
      .prepare(
        `SELECT tx_type, amount FROM economy_transactions
         WHERE group_jid = ? AND member_id = ? ORDER BY created_at DESC LIMIT 3`,
      )
      .all(scope.groupJid, scope.memberId) as Array<{ tx_type: string; amount: number }>;

    return { acc, rank, totalMembers, itemCount, recentTx };
  }).immediate();

  const lines = [
    `👤 العضو: ${res.acc.display_name}`,
    `💰 الرصيد الحالي: *${formatNumber(res.acc.balance)}* عملة`,
    `🏅 الترتيب في ${scope.isGroup ? 'الجروب' : 'المحادثة'}: #${res.rank} من ${res.totalMembers}`,
    `⭐ المستوى: ${res.acc.level} (${formatNumber(res.acc.xp)} XP) | 🎒 الممتلكات: ${res.itemCount}`,
    `📥 إجمالي المكاسب: ${formatNumber(res.acc.total_earned)} | 📤 المصروفات: ${formatNumber(res.acc.total_spent)}`,
  ];
  if (res.recentTx.length > 0) {
    lines.push(
      `🧾 آخر العمليات: ${res.recentTx
        .map((t) => `${t.tx_type} (${t.amount >= 0 ? `+${t.amount}` : t.amount})`)
        .join(' | ')}`,
    );
  }
  return {
    ok: true,
    reply: formatCard('💳 محفظتك المالية', lines, 'اكتب .مهام أو .متجر لاستثمار أرباحك'),
  };
}

// 2. .يومي
export function claimDaily(scope: EconomyScope): EconomyResult {
  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (acc.last_daily_at !== null && scope.nowMs - acc.last_daily_at < COOLDOWNS.dailyMs) {
      const remaining = COOLDOWNS.dailyMs - (scope.nowMs - acc.last_daily_at);
      return {
        ok: false,
        reply: formatCard('⏳ المكافأة اليومية', [
          'تم استلام مكافأتك اليومية بالفعل.',
          `🕒 متبقي على الموعد القادم: *${formatRemainingTime(remaining)}*`,
          `💰 رصيدك الحالي: ${formatNumber(acc.balance)} عملة`,
        ]),
      };
    }

    const withinStreak = acc.last_daily_at !== null && scope.nowMs - acc.last_daily_at <= COOLDOWNS.dailyMs * 2;
    const nextStreak = withinStreak ? acc.streak_days + 1 : 1;
    const streakBonus = Math.min(nextStreak - 1, 5) * 50;
    const coins = 500 + streakBonus;
    const xpGain = 35;

    db.prepare(
      `UPDATE economy_accounts
       SET daily_claims = daily_claims + 1, streak_days = ?, last_daily_at = ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(nextStreak, scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      coins,
      xpGain,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'يومي',
      amount: coins,
      balanceAfter: account.balance,
      note: `سلسلة ${nextStreak} يوم`,
      nowMs: scope.nowMs,
    });

    const lines = [
      `✅ تم استلام المكافأة اليومية بنجاح!`,
      `💰 العملات المضافة: *+${formatNumber(coins)}* عملة${streakBonus > 0 ? ` (بونص سلسلة +${streakBonus})` : ''}`,
      `✨ الخبرة المكتسبة: +${xpGain} XP`,
      `🔥 سلسلة الحضور: ${nextStreak} يوم`,
      `💳 رصيدك الجديد: *${formatNumber(account.balance)}* عملة`,
      ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
    ];
    return { ok: true, reply: formatCard('🎁 المكافأة اليومية', lines) };
  }).immediate();
}

// 3. .اسبوعي
export function claimWeekly(scope: EconomyScope): EconomyResult {
  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (acc.last_weekly_at !== null && scope.nowMs - acc.last_weekly_at < COOLDOWNS.weeklyMs) {
      const remaining = COOLDOWNS.weeklyMs - (scope.nowMs - acc.last_weekly_at);
      return {
        ok: false,
        reply: formatCard('⏳ المكافأة الأسبوعية', [
          'تم استلام مكافأتك الأسبوعية بالفعل.',
          `🕒 متبقي: *${formatRemainingTime(remaining)}*`,
          `💰 رصيدك الحالي: ${formatNumber(acc.balance)} عملة`,
        ]),
      };
    }

    const coins = 2500;
    const xpGain = 120;
    db.prepare(
      `UPDATE economy_accounts
       SET weekly_claims = weekly_claims + 1, last_weekly_at = ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      coins,
      xpGain,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'اسبوعي',
      amount: coins,
      balanceAfter: account.balance,
      note: 'مكافأة أسبوعية',
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('👑 المكافأة الأسبوعية', [
        '🎉 تم إضافة المكافأة الأسبوعية الكبرى لحسابك!',
        `💰 العملات: *+${formatNumber(coins)}* عملة`,
        `✨ الخبرة: +${xpGain} XP`,
        `💳 رصيدك الجديد: *${formatNumber(account.balance)}* عملة`,
        ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 4. .تحويل @منشن مبلغ
export function transferMoney(scope: EconomyScope, argsText: string): EconomyResult {
  const { targetMemberId, remainingText } = resolveTargetMemberFromArgs(scope, argsText);
  const amountToken = remainingText.split(/\s+/).find(Boolean);
  const amount = parseStrictPositiveInt(amountToken);

  if (!targetMemberId || !amount) {
    return {
      ok: false,
      reply: formatCard('💸 تحويل الأموال', [
        '❌ صيغة التحويل غير صحيحة.',
        '📌 الاستخدام: *.تحويل @منشن المبلغ*',
        'مثال: `.تحويل @201012345678 250`',
      ]),
    };
  }

  if (targetMemberId === scope.memberId) {
    return {
      ok: false,
      reply: formatCard('⛔ عملية مرفوضة', ['لا يمكنك تحويل الأموال إلى نفسك!']),
    };
  }

  const db = getDb();
  return db.transaction(() => {
    const sender = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (sender.balance < amount) {
      return {
        ok: false,
        reply: formatCard('❌ رصيد غير كافٍ', [
          `المبلغ المطلوب: ${formatNumber(amount)} عملة`,
          `رصيدك الفعلي: ${formatNumber(sender.balance)} عملة`,
        ]),
      };
    }

    const receiver = ensureAccountInTx(db, scope.groupJid, targetMemberId, targetMemberId, scope.nowMs);

    const debit = db
      .prepare(
        `UPDATE economy_accounts
         SET balance = balance - ?, total_spent = total_spent + ?, transfers_count = transfers_count + 1, updated_at = ?
         WHERE group_jid = ? AND member_id = ? AND balance >= ?`,
      )
      .run(amount, amount, scope.nowMs, scope.groupJid, scope.memberId, amount);

    if (debit.changes !== 1) {
      return {
        ok: false,
        reply: formatCard('❌ تعذر إتمام التحويل', ['رصيدك لا يكفي لإتمام هذه العملية.']),
      };
    }

    const senderAfter = sender.balance - amount;
    const receiverAfter = receiver.balance + amount;

    db.prepare(
      `UPDATE economy_accounts
       SET balance = balance + ?, total_earned = total_earned + ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(amount, amount, scope.nowMs, scope.groupJid, targetMemberId);

    const senderUpdated = db
      .prepare('SELECT * FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
      .get(scope.groupJid, scope.memberId) as EconomyAccountRow;
    const newlyUnlocked = syncAchievementsInTx(db, senderUpdated, scope.nowMs);

    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'تحويل_صادر',
      amount: -amount,
      balanceAfter: senderAfter,
      counterpartyId: targetMemberId,
      note: `تحويل إلى ${receiver.display_name}`,
      nowMs: scope.nowMs,
    });
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: targetMemberId,
      txType: 'تحويل_وارد',
      amount,
      balanceAfter: receiverAfter,
      counterpartyId: scope.memberId,
      note: `تحويل من ${sender.display_name}`,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('💸 تم التحويل بنجاح', [
        `📤 المرسل: ${sender.display_name}`,
        `📥 المستلم: ${receiver.display_name} (${targetMemberId})`,
        `💰 المبلغ المحوّل: *${formatNumber(amount)}* عملة`,
        `💳 رصيدك المتبقي: *${formatNumber(senderAfter)}* عملة`,
        ...formatUnlockedSuffix(false, senderUpdated.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 5. .عمل
export function doWork(scope: EconomyScope): EconomyResult {
  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (acc.last_work_at !== null && scope.nowMs - acc.last_work_at < COOLDOWNS.workMs) {
      const remaining = COOLDOWNS.workMs - (scope.nowMs - acc.last_work_at);
      return {
        ok: false,
        reply: formatCard('⏳ فترة راحة العمل', [
          'أنهيت مهمتك السابقة للتو.',
          `🕒 يمكنك العمل مجدداً بعد: *${formatRemainingTime(remaining)}*`,
        ]),
      };
    }

    const [jobTitle, minPay, maxPay] = WORK_SCENARIOS[crypto.randomInt(0, WORK_SCENARIOS.length)];
    const coins = crypto.randomInt(minPay, maxPay + 1);
    const xpGain = 20;

    db.prepare(
      `UPDATE economy_accounts
       SET work_count = work_count + 1, last_work_at = ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      coins,
      xpGain,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'عمل',
      amount: coins,
      balanceAfter: account.balance,
      note: jobTitle,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('💼 مهمة عمل ناجحة', [
        `🛠️ المهمة: ${jobTitle}`,
        `💰 الأجر المكتسب: *+${formatNumber(coins)}* عملة`,
        `✨ الخبرة: +${xpGain} XP`,
        `💳 رصيدك الحالي: *${formatNumber(account.balance)}* عملة`,
        ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 6. .استثمار مبلغ
export function doInvest(scope: EconomyScope, argsText: string): EconomyResult {
  const amount = parseStrictPositiveInt(argsText.split(/\s+/)[0]);
  if (!amount || amount < 20) {
    return {
      ok: false,
      reply: formatCard('📈 الاستثمار الافتراضي', [
        '❌ يرجى تحديد مبلغ صحيح لا يقل عن 20 عملة.',
        '📌 الاستخدام: *.استثمار <المبلغ>*',
      ]),
    };
  }
  if (amount > 50_000) {
    return {
      ok: false,
      reply: formatCard('⚠️ تجاوز حد الاستثمار', ['الحد الأقصى للاستثمار في العملية الواحدة هو 50,000 عملة.']),
    };
  }

  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (acc.last_invest_at !== null && scope.nowMs - acc.last_invest_at < COOLDOWNS.investMs) {
      const remaining = COOLDOWNS.investMs - (scope.nowMs - acc.last_invest_at);
      return {
        ok: false,
        reply: formatCard('⏳ تهدئة السوق', [
          `🕒 يمكنك بدء صفقة استثمار جديدة بعد: *${formatRemainingTime(remaining)}*`,
        ]),
      };
    }

    if (acc.balance < amount) {
      return {
        ok: false,
        reply: formatCard('❌ رصيد غير كافٍ', [
          `المبلغ المطلوب للاستثمار: ${formatNumber(amount)} عملة`,
          `رصيدك الفعلي: ${formatNumber(acc.balance)} عملة`,
        ]),
      };
    }

    // Weighted market outcome: 60% profit, 40% partial loss
    const roll = crypto.randomInt(1, 101);
    let delta: number;
    let statusLine: string;
    if (roll <= 15) {
      delta = Math.round(amount * 1.1);
      statusLine = '🚀 طفرة قياسية! حققت ربحاً ضخماً (+110%)';
    } else if (roll <= 40) {
      delta = Math.round(amount * 0.55);
      statusLine = '📈 صعود قوي في السوق (+55%)';
    } else if (roll <= 62) {
      delta = Math.round(amount * 0.25);
      statusLine = '💹 عائد مستقر ومربح (+25%)';
    } else if (roll <= 85) {
      delta = -Math.min(amount, Math.round(amount * 0.35));
      statusLine = '📉 تراجع جزئي في السوق (-35%)';
    } else {
      delta = -Math.min(amount, Math.round(amount * 0.7));
      statusLine = '⚠️ هبوط حاد في الصفقة (-70%)';
    }

    const finalBalance = Math.max(0, acc.balance + delta);
    const actualDelta = finalBalance - acc.balance;
    const xpGain = 25;

    db.prepare(
      `UPDATE economy_accounts
       SET invest_count = invest_count + 1, last_invest_at = ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      actualDelta,
      xpGain,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'استثمار',
      amount: actualDelta,
      balanceAfter: account.balance,
      note: `استثمار ${amount}`,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('📊 نتيجة الاستثمار', [
        statusLine,
        `💵 المبلغ المستثمر: ${formatNumber(amount)} عملة`,
        `📊 الصافي: *${actualDelta >= 0 ? `+${formatNumber(actualDelta)}` : formatNumber(actualDelta)}* عملة`,
        `✨ الخبرة: +${xpGain} XP`,
        `💳 رصيدك الحالي: *${formatNumber(account.balance)}* عملة`,
        ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 7. .مستواي
export function getLevelCard(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const acc = db
    .transaction(() => ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs))
    .immediate();

  const currentFloor = xpRequiredForLevel(acc.level);
  const nextCeil = xpRequiredForLevel(acc.level + 1);
  const span = Math.max(1, nextCeil - currentFloor);
  const progress = Math.max(0, acc.xp - currentFloor);
  const bar = buildProgressBar(progress, span, 12);

  return {
    ok: true,
    reply: formatCard('⭐ بطاقة المستوى', [
      `👤 العضو: ${acc.display_name}`,
      `🎖️ المستوى الحالي: *${acc.level}*`,
      `👑 اللقب: ${getRankTitle(acc.level)}`,
      `📊 التقدم نحو المستوى ${acc.level + 1}: [${bar}] ${progress}/${span} XP`,
    ]),
  };
}

// 8. .خبرتي
export function getXpCard(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const acc = db
    .transaction(() => ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs))
    .immediate();

  const nextCeil = xpRequiredForLevel(acc.level + 1);
  const remaining = Math.max(0, nextCeil - acc.xp);

  return {
    ok: true,
    reply: formatCard('✨ نقاط الخبرة (XP)', [
      `👤 العضو: ${acc.display_name}`,
      `⚡ إجمالي الخبرة: *${formatNumber(acc.xp)} XP*`,
      `⭐ المستوى الحالي: ${acc.level}`,
      `🎯 المتبقي للترقية القادمة: ${formatNumber(remaining)} XP`,
    ]),
  };
}

// 9. .ترتيب
export function getGroupRank(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const data = db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    const { rank, totalMembers } = getGroupRankPosition(db, scope.groupJid, scope.memberId);
    return { acc, rank, totalMembers };
  }).immediate();

  return {
    ok: true,
    reply: formatCard('🏅 ترتيبك الاقتصادي', [
      `👤 العضو: ${data.acc.display_name}`,
      `📊 المركز: *#${data.rank}* من أصل *${data.totalMembers}* عضو`,
      `💰 الرصيد: ${formatNumber(data.acc.balance)} عملة`,
      `⭐ المستوى: ${data.acc.level} (${formatNumber(data.acc.xp)} XP)`,
    ]),
  };
}

// 10. .مهام
export function getAndClaimMissions(scope: EconomyScope): EconomyResult {
  const db = getDb();
  return db.transaction(() => {
    let acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    let claimedKeys: string[] = [];
    try {
      claimedKeys = JSON.parse(acc.missions_claimed_json) as string[];
      if (!Array.isArray(claimedKeys)) claimedKeys = [];
    } catch {
      claimedKeys = [];
    }
    const claimedSet = new Set(claimedKeys);

    let totalCoinsAwarded = 0;
    let totalXpAwarded = 0;
    const newlyClaimedTitles: string[] = [];

    for (const m of MISSIONS) {
      if (!claimedSet.has(m.key) && m.progress(acc) >= m.target) {
        claimedSet.add(m.key);
        totalCoinsAwarded += m.rewardCoins;
        totalXpAwarded += m.rewardXp;
        newlyClaimedTitles.push(m.title);
      }
    }

    let leveledUp = false;
    let newlyUnlocked: AchievementDef[] = [];
    if (totalCoinsAwarded > 0 || totalXpAwarded > 0) {
      db.prepare(
        'UPDATE economy_accounts SET missions_claimed_json = ?, updated_at = ? WHERE group_jid = ? AND member_id = ?',
      ).run(JSON.stringify([...claimedSet]), scope.nowMs, scope.groupJid, scope.memberId);

      const grant = grantRewardsAndSyncLevel(
        db,
        scope.groupJid,
        scope.memberId,
        totalCoinsAwarded,
        totalXpAwarded,
        scope.nowMs,
      );
      acc = grant.account;
      leveledUp = grant.leveledUp;
      newlyUnlocked = grant.newlyUnlocked;

      recordTransactionInTx(db, {
        groupJid: scope.groupJid,
        memberId: scope.memberId,
        txType: 'مكافأة_مهام',
        amount: totalCoinsAwarded,
        balanceAfter: acc.balance,
        note: newlyClaimedTitles.join('، '),
        nowMs: scope.nowMs,
      });
    }

    const lines = MISSIONS.map((m, idx) => {
      const val = Math.min(m.target, m.progress(acc));
      const isDone = claimedSet.has(m.key);
      const badge = isDone ? '✅' : val >= m.target ? '🎁' : '🔄';
      return `${idx + 1}. ${badge} *${m.title}* (${val}/${m.target}) — الجائزة: ${m.rewardCoins} 💰 + ${m.rewardXp} XP`;
    });

    if (newlyClaimedTitles.length > 0) {
      lines.push(
        '',
        `🎉 تم استلام مكافآت المهام المكتملة تلقائياً: *+${formatNumber(totalCoinsAwarded)}* عملة و *+${totalXpAwarded} XP*!`,
        ...formatUnlockedSuffix(leveledUp, acc.level, newlyUnlocked),
      );
    }

    return {
      ok: true,
      reply: formatCard('📋 لوحة المهام', lines, `الرصيد الحالي: ${formatNumber(acc.balance)} عملة`),
    };
  }).immediate();
}

// 11. .إنجازاتي
export function getAchievements(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const data = db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    syncAchievementsInTx(db, acc, scope.nowMs);
    const unlockedRows = db
      .prepare('SELECT achievement_key FROM economy_achievements WHERE group_jid = ? AND member_id = ?')
      .all(scope.groupJid, scope.memberId) as Array<{ achievement_key: string }>;
    return { acc, unlockedSet: new Set(unlockedRows.map((r) => r.achievement_key)) };
  }).immediate();

  const lines = ACHIEVEMENTS.map((a) => {
    const unlocked = data.unlockedSet.has(a.key);
    return `${unlocked ? '✅' : '🔒'} ${a.emoji} *${a.title}* — ${a.description}`;
  });

  return {
    ok: true,
    reply: formatCard(
      `🏆 إنجازات ${data.acc.display_name} (${data.unlockedSet.size}/${ACHIEVEMENTS.length})`,
      lines,
    ),
  };
}

// 12. .متجر
export function getStoreMenu(): EconomyResult {
  const lines = [
    'رقم | المنتج | السعر | سعر البيع',
    ...STORE_ITEMS.map(
      (item) =>
        `#${item.id} | ${item.emoji} *${item.name}* | ${formatNumber(item.price)} 💰 | ${formatNumber(item.sellPrice)} 💰`,
    ),
  ];
  return {
    ok: true,
    reply: formatCard('🛍️ متجر ROSSI & HITLAR الفاخر', lines, 'للشراء: .شراء <رقم_المنتج> | للبيع: .بيع <رقم_المنتج>'),
  };
}

// 13. .شراء رقم_المنتج [الكمية]
export function buyStoreItem(scope: EconomyScope, argsText: string): EconomyResult {
  const tokens = argsText.trim().split(/\s+/).filter(Boolean);
  const namedItem = STORE_ITEMS.find((candidate) => candidate.name === argsText.trim());
  const itemId = namedItem?.id ?? parseStrictPositiveInt(tokens[0]);
  const quantityToken = namedItem ? tokens[2] : tokens[1];
  const quantity = quantityToken ? parseStrictPositiveInt(quantityToken) : 1;

  if (!itemId || !quantity || quantity > 100) {
    return {
      ok: false,
      reply: formatCard('🛍️ شراء من المتجر', [
        '❌ يرجى إدخال رقم أو اسم منتج صحيح وكمية صالحة.',
        '📌 مثال: `.شراء 1` أو `.شراء 2 2`',
      ]),
    };
  }

  const item = namedItem || STORE_ITEMS.find((i) => i.id === itemId);
  if (!item) {
    return {
      ok: false,
      reply: formatCard('❌ منتج غير موجود', ['رقم المنتج غير صحيح. اكتب `.متجر` لعرض أرقام المنتجات المتاحة.']),
    };
  }

  const totalCost = item.price * quantity;
  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (acc.balance < totalCost) {
      return {
        ok: false,
        reply: formatCard('❌ رصيد غير كافٍ', [
          `المنتج: ${item.emoji} ${item.name} × ${quantity}`,
          `التكلفة الإجمالية: ${formatNumber(totalCost)} عملة`,
          `رصيدك الحالي: ${formatNumber(acc.balance)} عملة`,
        ]),
      };
    }

    const debit = db
      .prepare(
        `UPDATE economy_accounts
         SET balance = balance - ?, total_spent = total_spent + ?, purchases_count = purchases_count + ?, updated_at = ?
         WHERE group_jid = ? AND member_id = ? AND balance >= ?`,
      )
      .run(totalCost, totalCost, quantity, scope.nowMs, scope.groupJid, scope.memberId, totalCost);

    if (debit.changes !== 1) {
      return { ok: false, reply: formatCard('❌ فشل الشراء', ['الرصيد لا يكفي.']) };
    }

    db.prepare(
      `INSERT INTO economy_inventories (group_jid, member_id, item_id, quantity, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(group_jid, member_id, item_id)
       DO UPDATE SET quantity = quantity + excluded.quantity, updated_at = excluded.updated_at`,
    ).run(scope.groupJid, scope.memberId, item.id, quantity, scope.nowMs);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      0,
      15,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'شراء',
      amount: -totalCost,
      balanceAfter: account.balance,
      note: `${item.name} × ${quantity}`,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('🛒 تم الشراء بنجاح', [
        `📦 المنتج: ${item.emoji} *${item.name}* × ${quantity}`,
        `💸 المبلغ المدفوع: ${formatNumber(totalCost)} عملة`,
        `✨ الخبرة: +15 XP`,
        `💳 رصيدك المتبقي: *${formatNumber(account.balance)}* عملة`,
        ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 14. .حقيبتي
export function getInventory(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const data = db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    const rows = db
      .prepare(
        `SELECT item_id, quantity FROM economy_inventories
         WHERE group_jid = ? AND member_id = ? AND quantity > 0
         ORDER BY item_id ASC`,
      )
      .all(scope.groupJid, scope.memberId) as Array<{ item_id: number; quantity: number }>;
    return { acc, rows };
  }).immediate();

  if (data.rows.length === 0) {
    return {
      ok: true,
      reply: formatCard(
        `🎒 حقيبة ${data.acc.display_name}`,
        ['حقيبتك فارغة حالياً.', 'استخدم `.متجر` لاستعراض المنتجات و `.شراء <رقم>` للشراء.'],
      ),
    };
  }

  let totalValue = 0;
  const lines = data.rows.map((r) => {
    const def = STORE_ITEMS.find((i) => i.id === r.item_id);
    if (!def) return `#${r.item_id} × ${r.quantity}`;
    const value = def.sellPrice * r.quantity;
    totalValue += value;
    return `#${def.id} | ${def.emoji} *${def.name}* × ${r.quantity} (قيمة البيع: ${formatNumber(value)} 💰)`;
  });
  lines.push(`📊 إجمالي قيمة الممتلكات عند البيع: *${formatNumber(totalValue)}* عملة`);

  return {
    ok: true,
    reply: formatCard(`🎒 حقيبة ${data.acc.display_name}`, lines, 'للبيع: .بيع <رقم_المنتج> | للإهداء: .هدية @منشن <رقم>'),
  };
}

// 15. .بيع رقم_المنتج [الكمية]
export function sellStoreItem(scope: EconomyScope, argsText: string): EconomyResult {
  const tokens = argsText.trim().split(/\s+/).filter(Boolean);
  const itemId = parseStrictPositiveInt(tokens[0]);
  const quantity = tokens[1] ? parseStrictPositiveInt(tokens[1]) : 1;

  if (!itemId || !quantity || quantity > 100) {
    return {
      ok: false,
      reply: formatCard('💵 بيع منتج', [
        '❌ يرجى كتابة رقم المنتج من حقيبتك.',
        '📌 مثال: `.بيع 1` أو `.بيع 1 2`',
      ]),
    };
  }

  const item = STORE_ITEMS.find((i) => i.id === itemId);
  if (!item) {
    return { ok: false, reply: formatCard('❌ منتج غير موجود', ['رقم المنتج غير صالح.']) };
  }

  const db = getDb();
  return db.transaction(() => {
    ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    const inv = db
      .prepare('SELECT quantity FROM economy_inventories WHERE group_jid = ? AND member_id = ? AND item_id = ?')
      .get(scope.groupJid, scope.memberId, item.id) as { quantity: number } | undefined;

    if (!inv || inv.quantity < quantity) {
      return {
        ok: false,
        reply: formatCard('❌ لا تملك الكمية المطلوبة', [
          `المنتج: ${item.emoji} ${item.name}`,
          `المتوفر في حقيبتك: ${inv?.quantity ?? 0}`,
        ]),
      };
    }

    const payout = item.sellPrice * quantity;
    db.prepare(
      `UPDATE economy_inventories SET quantity = quantity - ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ? AND item_id = ? AND quantity >= ?`,
    ).run(quantity, scope.nowMs, scope.groupJid, scope.memberId, item.id, quantity);

    db.prepare(
      `DELETE FROM economy_inventories WHERE group_jid = ? AND member_id = ? AND item_id = ? AND quantity <= 0`,
    ).run(scope.groupJid, scope.memberId, item.id);

    const { account } = grantRewardsAndSyncLevel(db, scope.groupJid, scope.memberId, payout, 5, scope.nowMs);
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'بيع',
      amount: payout,
      balanceAfter: account.balance,
      note: `${item.name} × ${quantity}`,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('💵 تم البيع بنجاح', [
        `📦 المنتج المباع: ${item.emoji} *${item.name}* × ${quantity}`,
        `💰 العائد المضاف: *+${formatNumber(payout)}* عملة`,
        `💳 رصيدك الجديد: *${formatNumber(account.balance)}* عملة`,
      ]),
    };
  }).immediate();
}

// 16. .هدية @منشن [رقم_المنتج]
export function giftStoreItem(scope: EconomyScope, argsText: string): EconomyResult {
  const { targetMemberId, remainingText } = resolveTargetMemberFromArgs(scope, argsText);
  if (!targetMemberId) {
    return {
      ok: false,
      reply: formatCard('🎁 إهداء عنصر', [
        '❌ يرجى عمل منشن للعضو المراد إهداؤه.',
        '📌 مثال: `.هدية @201012345678 1`',
      ]),
    };
  }
  if (targetMemberId === scope.memberId) {
    return {
      ok: false,
      reply: formatCard('⛔ عملية مرفوضة', ['لا يمكنك إهداء عنصر لنفسك!']),
    };
  }

  const parsedItemId = parseStrictPositiveInt(remainingText.split(/\s+/)[0]);
  const db = getDb();

  return db.transaction(() => {
    const sender = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    const receiver = ensureAccountInTx(db, scope.groupJid, targetMemberId, targetMemberId, scope.nowMs);

    const ownedRows = db
      .prepare(
        `SELECT item_id, quantity FROM economy_inventories
         WHERE group_jid = ? AND member_id = ? AND quantity > 0
         ORDER BY item_id ASC`,
      )
      .all(scope.groupJid, scope.memberId) as Array<{ item_id: number; quantity: number }>;

    if (ownedRows.length === 0) {
      return {
        ok: false,
        reply: formatCard('🎒 الحقيبة فارغة', ['لا تملك أي عناصر لإهدائها حالياً. اشترِ عنصراً من `.متجر` أولاً.']),
      };
    }

    const chosenRow = parsedItemId
      ? ownedRows.find((r) => r.item_id === parsedItemId)
      : ownedRows[0];

    if (!chosenRow) {
      return {
        ok: false,
        reply: formatCard('❌ العنصر غير متوفر في حقيبتك', [
          `لا تملك العنصر رقم #${parsedItemId}. اكتب \`.حقيبتي\` لعرض أرقام ممتلكاتك.`,
        ]),
      };
    }

    const itemDef = STORE_ITEMS.find((i) => i.id === chosenRow.item_id);
    db.prepare(
      `UPDATE economy_inventories SET quantity = quantity - 1, updated_at = ?
       WHERE group_jid = ? AND member_id = ? AND item_id = ? AND quantity >= 1`,
    ).run(scope.nowMs, scope.groupJid, scope.memberId, chosenRow.item_id);

    db.prepare(
      `DELETE FROM economy_inventories WHERE group_jid = ? AND member_id = ? AND item_id = ? AND quantity <= 0`,
    ).run(scope.groupJid, scope.memberId, chosenRow.item_id);

    db.prepare(
      `INSERT INTO economy_inventories (group_jid, member_id, item_id, quantity, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(group_jid, member_id, item_id)
       DO UPDATE SET quantity = quantity + 1, updated_at = excluded.updated_at`,
    ).run(scope.groupJid, targetMemberId, chosenRow.item_id, scope.nowMs);

    db.prepare(
      'UPDATE economy_accounts SET gifts_count = gifts_count + 1, updated_at = ? WHERE group_jid = ? AND member_id = ?',
    ).run(scope.nowMs, scope.groupJid, scope.memberId);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      0,
      20,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'هدية_صادرة',
      amount: 0,
      balanceAfter: sender.balance,
      counterpartyId: targetMemberId,
      note: itemDef ? itemDef.name : `#${chosenRow.item_id}`,
      nowMs: scope.nowMs,
    });
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: targetMemberId,
      txType: 'هدية_واردة',
      amount: 0,
      balanceAfter: receiver.balance,
      counterpartyId: scope.memberId,
      note: itemDef ? itemDef.name : `#${chosenRow.item_id}`,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('🎁 تم إرسال الهدية بنجاح', [
        `📤 المهدي: ${sender.display_name}`,
        `📥 المستلم: ${receiver.display_name}`,
        `🎀 الهدية: ${itemDef ? `${itemDef.emoji} *${itemDef.name}*` : `#${chosenRow.item_id}`}`,
        `✨ مكافأة الكرم: +20 XP`,
        ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 17. .نرد [مبلغ اختياري]
export function playDice(scope: EconomyScope, argsText: string): EconomyResult {
  const firstToken = argsText.trim().split(/\s+/)[0];
  let betAmount = 0;
  if (firstToken) {
    const parsedBet = parseStrictPositiveInt(firstToken);
    if (!parsedBet || parsedBet < 10) {
      return {
        ok: false,
        reply: formatCard('🎲 لعبة النرد', [
          '❌ مبلغ الرهان غير صالح (الحد الأدنى 10 عملات، أو اكتب `.نرد` بدون مبلغ للعب المجاني).',
        ]),
      };
    }
    betAmount = parsedBet;
  }

  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (acc.last_dice_at !== null && scope.nowMs - acc.last_dice_at < COOLDOWNS.diceMs) {
      const remaining = COOLDOWNS.diceMs - (scope.nowMs - acc.last_dice_at);
      return {
        ok: false,
        reply: formatCard('⏳ تهدئة النرد', [`انتظر *${formatRemainingTime(remaining)}* قبل الرمية القادمة.`]),
      };
    }

    if (betAmount > 0 && acc.balance < betAmount) {
      return {
        ok: false,
        reply: formatCard('❌ رصيد غير كافٍ للرهان', [
          `الرهان المطلوب: ${formatNumber(betAmount)} عملة`,
          `رصيدك الحالي: ${formatNumber(acc.balance)} عملة`,
        ]),
      };
    }

    const roll = crypto.randomInt(1, 7);
    const won = betAmount > 0 ? roll >= 4 : roll >= 5;
    const coinsDelta = betAmount > 0 ? (won ? betAmount : -betAmount) : won ? 75 : 20;
    const xpGain = won ? 18 : 8;

    db.prepare(
      `UPDATE economy_accounts
       SET games_played = games_played + 1,
           games_won = games_won + ?,
           last_dice_at = ?,
           updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(won ? 1 : 0, scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      coinsDelta,
      xpGain,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'لعبة_نرد',
      amount: coinsDelta,
      balanceAfter: account.balance,
      note: `رمية ${roll}${betAmount > 0 ? ` (رهان ${betAmount})` : ''}`,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('🎲 لعبة النرد', [
        `🎯 نتيجة النرد: *${roll}* من 6`,
        won ? '🎉 فزت في هذه الجولة!' : betAmount > 0 ? '😔 حظاً أوفر في المرة القادمة!' : '🪙 جائزة مشاركة',
        `💰 التغيير في الرصيد: *${coinsDelta >= 0 ? `+${formatNumber(coinsDelta)}` : formatNumber(coinsDelta)}* عملة`,
        `✨ الخبرة: +${xpGain} XP`,
        `💳 رصيدك الحالي: *${formatNumber(account.balance)}* عملة`,
        ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 18. .تخمين [رقم 1-15]
export function playGuess(scope: EconomyScope, argsText: string): EconomyResult {
  const firstToken = argsText.trim().split(/\s+/)[0];
  const guessNum = firstToken ? parseStrictPositiveInt(firstToken) : null;

  if (firstToken && (!guessNum || guessNum < 1 || guessNum > 15)) {
    return {
      ok: false,
      reply: formatCard('🔢 لعبة تخمين الأرقام', [
        '❌ اختر رقماً صحيحاً بين *1 و 15*.',
        '📌 مثال: `.تخمين 7`',
      ]),
    };
  }

  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);

    if (
      acc.guess_secret === null &&
      acc.last_guess_at !== null &&
      scope.nowMs - acc.last_guess_at < COOLDOWNS.guessMs
    ) {
      const remaining = COOLDOWNS.guessMs - (scope.nowMs - acc.last_guess_at);
      return {
        ok: false,
        reply: formatCard('⏳ تهدئة التخمين', [`انتظر *${formatRemainingTime(remaining)}* قبل بدء جولة جديدة.`]),
      };
    }

    let secret = acc.guess_secret;
    let attempts = acc.guess_attempts;

    if (secret === null) {
      secret = crypto.randomInt(1, 16);
      attempts = 0;
      db.prepare(
        'UPDATE economy_accounts SET guess_secret = ?, guess_attempts = 0, updated_at = ? WHERE group_jid = ? AND member_id = ?',
      ).run(secret, scope.nowMs, scope.groupJid, scope.memberId);

      if (!guessNum) {
        return {
          ok: true,
          reply: formatCard('🔢 جولة تخمين جديدة!', [
            'تم اختيار رقم سري بين *1 و 15*.',
            'لديك *4 محاولات* للفوز بجائزة *350 عملة*!',
            '📌 أرسل تخمينك الآن: `.تخمين <الرقم>`',
          ]),
        };
      }
    }

    if (!guessNum) {
      return {
        ok: true,
        reply: formatCard('🔢 جولة التخمين قيد اللعب', [
          `المحاولات المستخدمة: ${attempts} من 4`,
          'أرسل رقمك بين 1 و 15 هكذا: `.تخمين 8`',
        ]),
      };
    }

    attempts += 1;

    if (guessNum === secret) {
      const reward = 350;
      const xpGain = 35;
      db.prepare(
        `UPDATE economy_accounts
         SET guess_secret = NULL, guess_attempts = 0, last_guess_at = ?,
             games_played = games_played + 1, games_won = games_won + 1, updated_at = ?
         WHERE group_jid = ? AND member_id = ?`,
      ).run(scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

      const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
        db,
        scope.groupJid,
        scope.memberId,
        reward,
        xpGain,
        scope.nowMs,
      );
      recordTransactionInTx(db, {
        groupJid: scope.groupJid,
        memberId: scope.memberId,
        txType: 'لعبة_تخمين',
        amount: reward,
        balanceAfter: account.balance,
        note: `تخمين صحيح (${secret}) من المحاولة ${attempts}`,
        nowMs: scope.nowMs,
      });

      return {
        ok: true,
        reply: formatCard('🎯 إجابة صحيحة!', [
          `🎉 أحسنت! الرقم السري هو بالفعل *${secret}* (في المحاولة #${attempts}).`,
          `💰 الجائزة: *+${reward}* عملة`,
          `✨ الخبرة: +${xpGain} XP`,
          `💳 رصيدك الحالي: *${formatNumber(account.balance)}* عملة`,
          ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
        ]),
      };
    }

    if (attempts >= 4) {
      const consolation = 25;
      db.prepare(
        `UPDATE economy_accounts
         SET guess_secret = NULL, guess_attempts = 0, last_guess_at = ?,
             games_played = games_played + 1, updated_at = ?
         WHERE group_jid = ? AND member_id = ?`,
      ).run(scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

      const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
        db,
        scope.groupJid,
        scope.memberId,
        consolation,
        10,
        scope.nowMs,
      );
      recordTransactionInTx(db, {
        groupJid: scope.groupJid,
        memberId: scope.memberId,
        txType: 'لعبة_تخمين',
        amount: consolation,
        balanceAfter: account.balance,
        note: `انتهت المحاولات (الرقم كان ${secret})`,
        nowMs: scope.nowMs,
      });

      return {
        ok: true,
        reply: formatCard('⌛ انتهت المحاولات', [
          `الرقم السري كان *${secret}*.`,
          `🪙 مكافأة تشجيعية: +${consolation} عملة و +10 XP`,
          `💳 رصيدك الحالي: ${formatNumber(account.balance)} عملة`,
          ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
        ]),
      };
    }

    db.prepare(
      'UPDATE economy_accounts SET guess_attempts = ?, updated_at = ? WHERE group_jid = ? AND member_id = ?',
    ).run(attempts, scope.nowMs, scope.groupJid, scope.memberId);

    const hint = guessNum < secret ? '⬆️ الرقم السري *أكبر* من ذلك' : '⬇️ الرقم السري *أصغر* من ذلك';
    return {
      ok: true,
      reply: formatCard('🔢 حاول مرة أخرى', [
        hint,
        `📊 المحاولات المتبقية: *${4 - attempts}*`,
      ]),
    };
  }).immediate();
}

// 19. .صندوق
export function openMysteryBox(scope: EconomyScope): EconomyResult {
  const db = getDb();
  return db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    if (acc.last_box_at !== null && scope.nowMs - acc.last_box_at < COOLDOWNS.boxMs) {
      const remaining = COOLDOWNS.boxMs - (scope.nowMs - acc.last_box_at);
      return {
        ok: false,
        reply: formatCard('⏳ صندوق الحظ يجهز نفسه', [
          `🕒 يمكنك فتح صندوق جديد بعد: *${formatRemainingTime(remaining)}*`,
        ]),
      };
    }

    const roll = crypto.randomInt(1, 101);
    let coinsGain = 0;
    let xpGain = 35;
    let rewardLine = '';

    if (roll <= 25) {
      const rareItem = STORE_ITEMS[crypto.randomInt(0, 3)]; // items 1..3
      coinsGain = 150;
      xpGain = 50;
      db.prepare(
        `INSERT INTO economy_inventories (group_jid, member_id, item_id, quantity, updated_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(group_jid, member_id, item_id)
         DO UPDATE SET quantity = quantity + 1, updated_at = excluded.updated_at`,
      ).run(scope.groupJid, scope.memberId, rareItem.id, scope.nowMs);
      rewardLine = `🎁 عنصر نادر: ${rareItem.emoji} *${rareItem.name}* + 💰 150 عملة`;
    } else if (roll <= 45) {
      coinsGain = crypto.randomInt(550, 901);
      xpGain = 60;
      rewardLine = `💎 جائزة كبرى: *+${formatNumber(coinsGain)}* عملة!`;
    } else {
      coinsGain = crypto.randomInt(180, 421);
      rewardLine = `💰 عملات ذهبية: *+${formatNumber(coinsGain)}* عملة`;
    }

    db.prepare(
      `UPDATE economy_accounts
       SET boxes_opened = boxes_opened + 1, last_box_at = ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(scope.nowMs, scope.nowMs, scope.groupJid, scope.memberId);

    const { account, leveledUp, newlyUnlocked } = grantRewardsAndSyncLevel(
      db,
      scope.groupJid,
      scope.memberId,
      coinsGain,
      xpGain,
      scope.nowMs,
    );
    recordTransactionInTx(db, {
      groupJid: scope.groupJid,
      memberId: scope.memberId,
      txType: 'صندوق_مفاجآت',
      amount: coinsGain,
      balanceAfter: account.balance,
      note: rewardLine,
      nowMs: scope.nowMs,
    });

    return {
      ok: true,
      reply: formatCard('🧰 صندوق المكافآت العشوائية', [
        rewardLine,
        `✨ الخبرة المكتسبة: +${xpGain} XP`,
        `💳 رصيدك الجديد: *${formatNumber(account.balance)}* عملة`,
        ...formatUnlockedSuffix(leveledUp, account.level, newlyUnlocked),
      ]),
    };
  }).immediate();
}

// 20. .ملفي
export function getMemberProfileCard(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const data = db.transaction(() => {
    const acc = ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    syncAchievementsInTx(db, acc, scope.nowMs);
    const { rank, totalMembers } = getGroupRankPosition(db, scope.groupJid, scope.memberId);
    const itemCount = (
      db
        .prepare('SELECT COALESCE(SUM(quantity), 0) as c FROM economy_inventories WHERE group_jid = ? AND member_id = ?')
        .get(scope.groupJid, scope.memberId) as { c: number }
    ).c;
    const achCount = (
      db
        .prepare('SELECT COUNT(*) as c FROM economy_achievements WHERE group_jid = ? AND member_id = ?')
        .get(scope.groupJid, scope.memberId) as { c: number }
    ).c;
    return { acc, rank, totalMembers, itemCount, achCount };
  }).immediate();

  const { acc } = data;
  return {
    ok: true,
    reply: formatCard('🪪 بطاقة العضو الاقتصادية', [
      `👤 الاسم: *${acc.display_name}*`,
      `👑 اللقب: ${getRankTitle(acc.level)}`,
      `🏅 الترتيب: *#${data.rank}* من ${data.totalMembers}`,
      `💰 الرصيد: *${formatNumber(acc.balance)}* عملة`,
      `⭐ المستوى: ${acc.level} | ✨ الخبرة: ${formatNumber(acc.xp)} XP`,
      `🎒 الممتلكات: ${data.itemCount} | 🏆 الإنجازات: ${data.achCount}/${ACHIEVEMENTS.length}`,
      `💼 العمل: ${acc.work_count} | 🎮 الألعاب: ${acc.games_played} (فوز ${acc.games_won})`,
    ]),
  };
}

// 21. .المتصدرين (أفضل 10 أعضاء في هذا الجروب)
export function getTop10Leaderboard(scope: EconomyScope): EconomyResult {
  const db = getDb();
  const rows = db.transaction(() => {
    ensureAccountInTx(db, scope.groupJid, scope.memberId, scope.displayName, scope.nowMs);
    return db
      .prepare(
        `SELECT member_id, display_name, balance, level, xp
         FROM economy_accounts
         WHERE group_jid = ?
         ORDER BY balance DESC, xp DESC, updated_at ASC
         LIMIT 10`,
      )
      .all(scope.groupJid) as Array<{
      member_id: string;
      display_name: string;
      balance: number;
      level: number;
      xp: number;
    }>;
  }).immediate();

  const medals = ['🥇', '🥈', '🥉'];
  const lines = rows.map((r, i) => {
    const prefix = medals[i] || `#${i + 1}`;
    const youMark = r.member_id === scope.memberId ? ' (أنت)' : '';
    return `${prefix} *${r.display_name}*${youMark} | 💰 ${formatNumber(r.balance)} | ⭐ Lvl ${r.level}`;
  });

  return {
    ok: true,
    reply: formatCard(
      `🏆 قائمة المتصدرين — أفضل 10 أعضاء (${scope.isGroup ? 'هذا الجروب' : 'المحادثة'})`,
      lines,
    ),
  };
}
