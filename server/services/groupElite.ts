import crypto from 'node:crypto';
import { generateId } from '../crypto.ts';
import { getDb } from '../db.ts';
import { getCairoDateString } from '../time.ts';
import { runTextAiPrompt } from './ai.ts';

export const ELITE_BRAND = '𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𓆪';
const ELITE_DIV = '━━━━━━━━━━━━━━━━━━';

const RANK_TIERS: Array<{ minLevel: number; title: string; bonusCoins: number }> = [
  { minLevel: 1, title: 'مبتدئ', bonusCoins: 0 },
  { minLevel: 3, title: 'متدرب', bonusCoins: 150 },
  { minLevel: 6, title: 'محارب', bonusCoins: 300 },
  { minLevel: 10, title: 'خبير', bonusCoins: 500 },
  { minLevel: 15, title: 'قائد', bonusCoins: 800 },
  { minLevel: 20, title: 'نخبة', bonusCoins: 1200 },
  { minLevel: 30, title: 'أسطورة', bonusCoins: 2500 },
];

export function computeLevelFromXp(xp: number): number {
  const safeXp = Math.max(0, Math.floor(xp));
  return Math.max(1, Math.floor(Math.sqrt(safeXp / 100)) + 1);
}

export function xpForLevel(level: number): number {
  const l = Math.max(1, Math.floor(level));
  return (l - 1) * (l - 1) * 100;
}

export function getRankTitleForLevel(level: number): string {
  let title = RANK_TIERS[0].title;
  for (const tier of RANK_TIERS) {
    if (level >= tier.minLevel) title = tier.title;
  }
  return title;
}

function normalizeMemberId(raw: string | null | undefined): string {
  if (!raw) return 'unknown';
  const stripped = raw.split('@')[0].split(':')[0].replace(/[^\dA-Za-z_]/g, '');
  return stripped || 'unknown';
}

function getCairoHour(nowMs: number): number {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    hour12: false,
  }).format(new Date(nowMs));
  const h = Number.parseInt(formatted, 10);
  if (!Number.isFinite(h)) return 0;
  return h === 24 ? 0 : Math.max(0, Math.min(23, h));
}

function shiftCairoDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function formatDateArabic(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

function ensureProfileAndXpInTx(
  groupJid: string,
  memberId: string,
  displayName: string,
  nowMs: number,
): void {
  const db = getDb();
  const cleanName = displayName && !displayName.startsWith('+') ? displayName.trim().slice(0, 40) : '';
  const fallbackName = cleanName || displayName || `عضو ${memberId.slice(-4)}`;

  db.prepare(
    `INSERT INTO user_profiles (group_jid, member_id, display_name, first_seen_at, last_seen_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(group_jid, member_id) DO UPDATE SET
       display_name = CASE WHEN ? != '' THEN ? ELSE user_profiles.display_name END,
       last_seen_at = excluded.last_seen_at,
       updated_at = excluded.updated_at`,
  ).run(groupJid, memberId, fallbackName, nowMs, nowMs, nowMs, cleanName, cleanName);

  db.prepare(
    `INSERT INTO user_xp (group_jid, member_id, display_name, xp, level, rank_title, updated_at)
     VALUES (?, ?, ?, 0, 1, 'مبتدئ', ?)
     ON CONFLICT(group_jid, member_id) DO UPDATE SET
       display_name = CASE WHEN ? != '' THEN ? ELSE user_xp.display_name END,
       updated_at = excluded.updated_at`,
  ).run(groupJid, memberId, fallbackName, nowMs, cleanName, cleanName);
}

function unlockAchievementInTx(groupJid: string, memberId: string, key: string, title: string, nowMs: number): void {
  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO user_achievements (group_jid, member_id, achievement_key, title, unlocked_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(groupJid, memberId, key, title, nowMs);
}

function ensureEconomyBalanceRowInTx(groupJid: string, memberId: string, displayName: string, nowMs: number): void {
  const db = getDb();
  const cleanName = displayName && !displayName.startsWith('+') ? displayName.trim().slice(0, 40) : '';
  db.prepare(
    `INSERT INTO economy_accounts (group_jid, member_id, display_name, balance, xp, level, created_at, updated_at)
     VALUES (?, ?, ?, 0, 0, 1, ?, ?)
     ON CONFLICT(group_jid, member_id) DO UPDATE SET
       display_name = CASE WHEN ? != '' THEN ? ELSE economy_accounts.display_name END`,
  ).run(groupJid, memberId, cleanName || displayName || `عضو ${memberId.slice(-4)}`, nowMs, nowMs, cleanName, cleanName);
}

export function awardMemberXp(params: {
  groupJid: string;
  memberId: string;
  displayName: string;
  amount: number;
  nowMs?: number;
  dedupeMsgId?: string;
  incrementGamePlayed?: boolean;
  incrementGameWon?: boolean;
  incrementBattleWon?: boolean;
  incrementBattleLost?: boolean;
}): { xp: number; level: number; leveledUp: boolean; rankTitle: string; milestoneBonus: number } {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const mId = normalizeMemberId(params.memberId);
  const delta = Math.max(0, Math.floor(params.amount));

  return db.transaction(() => {
    ensureProfileAndXpInTx(params.groupJid, mId, params.displayName, nowMs);

    const xpRow = db
      .prepare('SELECT xp, level, last_xp_msg_id FROM user_xp WHERE group_jid = ? AND member_id = ?')
      .get(params.groupJid, mId) as { xp: number; level: number; last_xp_msg_id: string | null };

    if (params.dedupeMsgId && xpRow.last_xp_msg_id === params.dedupeMsgId) {
      return {
        xp: xpRow.xp,
        level: xpRow.level,
        leveledUp: false,
        rankTitle: getRankTitleForLevel(xpRow.level),
        milestoneBonus: 0,
      };
    }

    const newXp = xpRow.xp + delta;
    const newLevel = computeLevelFromXp(newXp);
    const rankTitle = getRankTitleForLevel(newLevel);
    const leveledUp = newLevel > xpRow.level;

    db.prepare(
      `UPDATE user_xp
       SET xp = ?, level = ?, rank_title = ?, last_xp_msg_id = COALESCE(?, last_xp_msg_id),
           last_xp_at = ?, updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(newXp, newLevel, rankTitle, params.dedupeMsgId ?? null, nowMs, nowMs, params.groupJid, mId);

    if (params.incrementGamePlayed || params.incrementGameWon || params.incrementBattleWon || params.incrementBattleLost) {
      db.prepare(
        `UPDATE user_profiles
         SET games_played = games_played + ?,
             games_won = games_won + ?,
             battles_won = battles_won + ?,
             battles_lost = battles_lost + ?,
             updated_at = ?
         WHERE group_jid = ? AND member_id = ?`,
      ).run(
        params.incrementGamePlayed ? 1 : 0,
        params.incrementGameWon ? 1 : 0,
        params.incrementBattleWon ? 1 : 0,
        params.incrementBattleLost ? 1 : 0,
        nowMs,
        params.groupJid,
        mId,
      );
    }

    let milestoneBonus = 0;
    if (leveledUp) {
      for (const tier of RANK_TIERS) {
        if (tier.minLevel > xpRow.level && tier.minLevel <= newLevel && tier.bonusCoins > 0) {
          milestoneBonus += tier.bonusCoins;
          unlockAchievementInTx(params.groupJid, mId, `rank_${tier.minLevel}`, `وسام ${tier.title}`, nowMs);
        }
      }
      if (milestoneBonus > 0) {
        ensureEconomyBalanceRowInTx(params.groupJid, mId, params.displayName, nowMs);
        db.prepare(
          `UPDATE economy_accounts
           SET balance = balance + ?, total_earned = total_earned + ?, updated_at = ?
           WHERE group_jid = ? AND member_id = ?`,
        ).run(milestoneBonus, milestoneBonus, nowMs, params.groupJid, mId);
        const balRow = db
          .prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
          .get(params.groupJid, mId) as { balance: number };
        db.prepare(
          `INSERT INTO economy_transactions (id, group_jid, member_id, tx_type, amount, balance_after, note, created_at)
           VALUES (?, ?, ?, 'level_bonus', ?, ?, ?, ?)`,
        ).run(generateId('tx'), params.groupJid, mId, milestoneBonus, balRow.balance, `مكافأة الوصول إلى المستوى ${newLevel}`, nowMs);
      }
    }

    if (params.incrementBattleWon) {
      const pRow = db
        .prepare('SELECT battles_won FROM user_profiles WHERE group_jid = ? AND member_id = ?')
        .get(params.groupJid, mId) as { battles_won: number };
      if (pRow.battles_won >= 1) unlockAchievementInTx(params.groupJid, mId, 'first_duel', '⚔️ بطل أول مبارزة', nowMs);
      if (pRow.battles_won >= 5) unlockAchievementInTx(params.groupJid, mId, 'duel_master', '🏆 سيد الحلبة', nowMs);
    }

    return { xp: newXp, level: newLevel, leveledUp, rankTitle, milestoneBonus };
  })();
}

// ============================================================
// 1. GROUP RADAR (.مراقبة) — Privacy-safe passive activity tracker
// ============================================================
export function recordGroupMessageActivity(params: {
  groupJid: string;
  msgId: string;
  memberId: string;
  displayName: string;
  isMedia: boolean;
  nowMs?: number;
}): boolean {
  if (!params.groupJid || !params.msgId || !params.memberId) return false;
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const mId = normalizeMemberId(params.memberId);
  const dateKey = getCairoDateString(nowMs);
  const hour = getCairoHour(nowMs);

  return db.transaction(() => {
    const insertSeen = db
      .prepare(`INSERT OR IGNORE INTO group_activity_seen (group_jid, msg_id, seen_at) VALUES (?, ?, ?)`)
      .run(params.groupJid, params.msgId, nowMs);
    if (insertSeen.changes === 0) return false;

    // Keep seen-table bounded (prune older than 2 days periodically)
    if (Math.random() < 0.02) {
      db.prepare('DELETE FROM group_activity_seen WHERE seen_at < ?').run(nowMs - 2 * 24 * 60 * 60 * 1000);
    }

    ensureProfileAndXpInTx(params.groupJid, mId, params.displayName, nowMs);
    const cleanName = params.displayName && !params.displayName.startsWith('+') ? params.displayName.trim().slice(0, 40) : '';

    db.prepare(
      `INSERT INTO group_activity (group_jid, member_id, display_name, date_key, hour_of_day, message_count, media_count, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(group_jid, member_id, date_key, hour_of_day) DO UPDATE SET
         display_name = CASE WHEN ? != '' THEN ? ELSE group_activity.display_name END,
         message_count = group_activity.message_count + 1,
         media_count = group_activity.media_count + excluded.media_count,
         updated_at = excluded.updated_at`,
    ).run(params.groupJid, mId, cleanName || `عضو ${mId.slice(-4)}`, dateKey, hour, params.isMedia ? 1 : 0, nowMs, cleanName, cleanName);

    db.prepare(
      `UPDATE user_profiles
       SET total_messages = total_messages + 1,
           total_media = total_media + ?,
           last_seen_at = ?,
           updated_at = ?
       WHERE group_jid = ? AND member_id = ?`,
    ).run(params.isMedia ? 1 : 0, nowMs, nowMs, params.groupJid, mId);

    // Passive XP with 30-second anti-spam cooldown per member
    const xpRow = db
      .prepare('SELECT xp, level, last_xp_at FROM user_xp WHERE group_jid = ? AND member_id = ?')
      .get(params.groupJid, mId) as { xp: number; level: number; last_xp_at: number | null } | undefined;
    if (!xpRow?.last_xp_at || nowMs - xpRow.last_xp_at >= 30_000) {
      const nextXp = (xpRow?.xp ?? 0) + 5;
      const nextLevel = computeLevelFromXp(nextXp);
      db.prepare(
        `UPDATE user_xp
         SET xp = ?, level = ?, rank_title = ?, last_xp_msg_id = ?, last_xp_at = ?, updated_at = ?
         WHERE group_jid = ? AND member_id = ?`,
      ).run(nextXp, nextLevel, getRankTitleForLevel(nextLevel), params.msgId, nowMs, nowMs, params.groupJid, mId);
    }
    return true;
  })();
}

export interface GroupRadarData {
  todayMessages: number;
  yesterdayMessages: number;
  weekMessages: number;
  prevWeekMessages: number;
  mediaMessages: number;
  totalMessages: number;
  peakHour: number | null;
  peakHourLabel: string;
  topMembers: Array<{ memberId: string; name: string; count: number; media: number }>;
  textReport: string;
}

export function getGroupRadarReport(groupJid: string, groupName = 'الجروب', nowMs = Date.now()): GroupRadarData {
  const db = getDb();
  const today = getCairoDateString(nowMs);
  const yesterday = shiftCairoDateKey(today, -1);
  const weekStart = shiftCairoDateKey(today, -6);
  const prevWeekStart = shiftCairoDateKey(today, -13);
  const prevWeekEnd = shiftCairoDateKey(today, -7);

  const sumForRange = (start: string, end: string): number => {
    const r = db
      .prepare(`SELECT COALESCE(SUM(message_count), 0) AS c FROM group_activity WHERE group_jid = ? AND date_key BETWEEN ? AND ?`)
      .get(groupJid, start, end) as { c: number };
    return r.c;
  };

  const todayMessages = sumForRange(today, today);
  const yesterdayMessages = sumForRange(yesterday, yesterday);
  const weekMessages = sumForRange(weekStart, today);
  const prevWeekMessages = sumForRange(prevWeekStart, prevWeekEnd);

  const totals = db
    .prepare(
      `SELECT COALESCE(SUM(message_count), 0) AS msgs, COALESCE(SUM(media_count), 0) AS media
       FROM group_activity WHERE group_jid = ?`,
    )
    .get(groupJid) as { msgs: number; media: number };

  const peakRow = db
    .prepare(
      `SELECT hour_of_day, SUM(message_count) AS c FROM group_activity
       WHERE group_jid = ? GROUP BY hour_of_day ORDER BY c DESC LIMIT 1`,
    )
    .get(groupJid) as { hour_of_day: number; c: number } | undefined;

  const topMembers = db
    .prepare(
      `SELECT member_id AS memberId, MAX(display_name) AS name,
              SUM(message_count) AS count, SUM(media_count) AS media
       FROM group_activity WHERE group_jid = ?
       GROUP BY member_id ORDER BY count DESC LIMIT 10`,
    )
    .all(groupJid) as Array<{ memberId: string; name: string; count: number; media: number }>;

  const peakHour = peakRow ? peakRow.hour_of_day : null;
  const peakHourLabel = peakHour !== null ? `${String(peakHour).padStart(2, '0')}:00` : '--:--';
  const dayDiff = todayMessages - yesterdayMessages;
  const weekDiff = weekMessages - prevWeekMessages;

  const topLines = topMembers.length
    ? topMembers.slice(0, 5).map((m, i) => `${i + 1}. *${m.name}* — ${m.count} رسالة (${m.media} وسائط)`).join('\n')
    : '• لا توجد رسائل مسجلة بعد في هذا الجروب.';

  const textReport = [
    ELITE_BRAND,
    `📡 *رادار مراقبة الجروب — ${groupName}*`,
    ELITE_DIV,
    `📅 *اليوم:* ${todayMessages} رسالة (مقارنة بأمس: ${dayDiff >= 0 ? `+${dayDiff}` : dayDiff})`,
    `🗓️ *آخر 7 أيام:* ${weekMessages} رسالة (الفترة السابقة: ${prevWeekMessages} | الفرق: ${weekDiff >= 0 ? `+${weekDiff}` : weekDiff})`,
    `📊 *الإجمالي المسجل:* ${totals.msgs} رسالة | *الوسائط:* ${totals.media}`,
    `⏰ *أكثر وقت نشاطاً:* ${peakHourLabel} (بتوقيت القاهرة)`,
    '',
    '🏆 *الأكثر تفاعلاً:*',
    topLines,
    ELITE_DIV,
    '🔒 _الخصوصية: يتم تحليل عدّاد الرسائل المستقبلة فقط دون قراءة المحادثات الخاصة أو تخزين محتوى الرسائل._',
  ].join('\n');

  return {
    todayMessages,
    yesterdayMessages,
    weekMessages,
    prevWeekMessages,
    mediaMessages: totals.media,
    totalMessages: totals.msgs,
    peakHour,
    peakHourLabel,
    topMembers,
    textReport,
  };
}

// ============================================================
// 2. WANTED POSTER (.مطلوب)
// ============================================================
const FUN_CHARGES = [
  'الاختفاء المفاجئ وقت الأزمات والظهور وقت الغداء',
  'إرسال 15 ملصقاً متتالياً دون أي سبب مقنع',
  'الضحك في أكثر الأوقات جدية داخل الجروب',
  'بدء النقاش واختفاء تام بعد أول رسالة',
  'تأجيل الرد على الرسائل إلى السنة القادمة',
  'سرقة الأضواء بأجمل نكتة غير متوقعة',
];

export function buildWantedPosterData(params: {
  targetName: string;
  targetId: string;
}): {
  memberName: string;
  memberId: string;
  caseNumber: string;
  bountyLabel: string;
  chargeLabel: string;
  caption: string;
} {
  const num = crypto.randomInt(1000, 9999);
  const caseNumber = `RH-${num}-${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const bounty = crypto.randomInt(50, 950) * 1000;
  const chargeLabel = FUN_CHARGES[crypto.randomInt(0, FUN_CHARGES.length)];
  const bountyLabel = `BOUNTY: ${bounty.toLocaleString('en-US')} PTS`;
  const caption = [
    ELITE_BRAND,
    `🚨 *بوستر مطلوب — ترفيهي*`,
    `👤 *الاسم:* ${params.targetName}`,
    `📁 *رقم الملف:* \`${caseNumber}\``,
    `🎭 *التهمة الساخرة:* ${chargeLabel}`,
    `💎 *المكافأة الافتراضية:* ${bounty.toLocaleString('en-US')} نقطة`,
    '',
    '_تصميم ترفيهي فقط ولا يمثل أي اتهام حقيقي._',
  ].join('\n');

  return {
    memberName: params.targetName,
    memberId: normalizeMemberId(params.targetId),
    caseNumber,
    bountyLabel,
    chargeLabel,
    caption,
  };
}

// ============================================================
// 3. BATTLE SYSTEM (.مبارزة)
// ============================================================
export function handleBattleCommand(params: {
  groupJid: string;
  senderId: string;
  senderName: string;
  argsText: string;
  mentionedId?: string | null;
  mentionedName?: string | null;
  botId?: string | null;
  nowMs?: number;
}): {
  ok: boolean;
  reply: string;
  finishedMatch?: {
    p1Name: string;
    p2Name: string;
    p1Hp: number;
    p2Hp: number;
    winnerName: string;
    rounds: number;
    xpAwarded: number;
  };
} {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const sId = normalizeMemberId(params.senderId);
  const arg = params.argsText.trim().toLowerCase();

  // Auto-expire stale pending duels
  db.prepare(`UPDATE battle_matches SET status = 'expired', updated_at = ? WHERE group_jid = ? AND status = 'pending' AND expires_at <= ?`)
    .run(nowMs, params.groupJid, nowMs);

  if (arg === 'رفض' || arg === 'reject' || arg === 'الغاء') {
    const match = db
      .prepare(
        `SELECT * FROM battle_matches WHERE group_jid = ? AND status = 'pending'
         AND (opponent_id = ? OR challenger_id = ?) ORDER BY created_at DESC LIMIT 1`,
      )
      .get(params.groupJid, sId, sId) as { id: string; challenger_name: string; opponent_name: string } | undefined;
    if (!match) {
      return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا توجد دعوة مبارزة معلقة حالياً.` };
    }
    db.prepare(`UPDATE battle_matches SET status = 'rejected', updated_at = ? WHERE id = ?`).run(nowMs, match.id);
    return { ok: true, reply: `${ELITE_BRAND}\n🚫 تم إلغاء/رفض المبارزة بين *${match.challenger_name}* و *${match.opponent_name}*.` };
  }

  if (arg === 'قبول' || arg === 'accept') {
    const match = db
      .prepare(
        `SELECT * FROM battle_matches WHERE group_jid = ? AND status = 'pending' AND opponent_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(params.groupJid, sId) as {
      id: string;
      challenger_id: string;
      challenger_name: string;
      opponent_id: string;
      opponent_name: string;
    } | undefined;

    if (!match) {
      return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا توجد دعوة مبارزة موجّهة لك حالياً.` };
    }

    // Fair randomized duel with ATK / DEF / SPD stats
    const p1 = {
      id: match.challenger_id,
      name: match.challenger_name,
      hp: 100,
      atk: crypto.randomInt(16, 26),
      def: crypto.randomInt(4, 10),
      spd: crypto.randomInt(1, 20),
    };
    const p2 = {
      id: match.opponent_id,
      name: match.opponent_name,
      hp: 100,
      atk: crypto.randomInt(16, 26),
      def: crypto.randomInt(4, 10),
      spd: crypto.randomInt(1, 20),
    };

    let attacker = p1.spd >= p2.spd ? p1 : p2;
    let defender = attacker === p1 ? p2 : p1;
    const logs: string[] = [];
    let rounds = 0;

    while (p1.hp > 0 && p2.hp > 0 && rounds < 12) {
      rounds += 1;
      const crit = crypto.randomInt(1, 100) <= 20;
      const rawDmg = attacker.atk + crypto.randomInt(-4, 8) - Math.floor(defender.def * 0.6);
      const dmg = Math.max(8, crit ? Math.round(rawDmg * 1.45) : rawDmg);
      defender.hp = Math.max(0, defender.hp - dmg);
      logs.push(`• الجولة ${rounds}: *${attacker.name}* ${crit ? '⚡ ضربة حرجة' : 'هاجم'} *${defender.name}* (-${dmg} HP)`);
      const tmp = attacker;
      attacker = defender;
      defender = tmp;
    }

    const winner = p1.hp >= p2.hp ? p1 : p2;
    const loser = winner === p1 ? p2 : p1;
    const xpAwarded = 120;

    db.transaction(() => {
      db.prepare(
        `UPDATE battle_matches
         SET status = 'completed', challenger_hp = ?, opponent_hp = ?, turn_number = ?,
             log_json = ?, winner_id = ?, updated_at = ?
         WHERE id = ?`,
      ).run(p1.hp, p2.hp, rounds, JSON.stringify(logs), winner.id, nowMs, match.id);

      db.prepare(
        `INSERT INTO battle_history (id, match_id, group_jid, winner_id, loser_id, winner_name, loser_name, rounds, xp_awarded, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(generateId('bh'), match.id, params.groupJid, winner.id, loser.id, winner.name, loser.name, rounds, xpAwarded, nowMs);
    })();

    const wXp = awardMemberXp({
      groupJid: params.groupJid,
      memberId: winner.id,
      displayName: winner.name,
      amount: xpAwarded,
      nowMs,
      incrementGamePlayed: true,
      incrementGameWon: true,
      incrementBattleWon: true,
    });
    awardMemberXp({
      groupJid: params.groupJid,
      memberId: loser.id,
      displayName: loser.name,
      amount: 30,
      nowMs,
      incrementGamePlayed: true,
      incrementBattleLost: true,
    });

    const hpBar = (hp: number) => {
      const filled = Math.round(hp / 10);
      return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} ${hp}/100`;
    };

    const reply = [
      ELITE_BRAND,
      '⚔️ *نتيجة المبارزة الرسمية!*',
      ELITE_DIV,
      `🟥 *${p1.name}*: \`${hpBar(p1.hp)}\``,
      `⬜ *${p2.name}*: \`${hpBar(p2.hp)}\``,
      '',
      ...logs.slice(-6),
      ELITE_DIV,
      `🏆 *الفائز:* *${winner.name}* (+${xpAwarded} XP${wXp.leveledUp ? ` | 🎊 وصل للمستوى ${wXp.level}!` : ''})`,
      `🛡️ *${loser.name}* حصل على +30 XP مشاركة.`,
    ].join('\n');

    return {
      ok: true,
      reply,
      finishedMatch: {
        p1Name: p1.name,
        p2Name: p2.name,
        p1Hp: p1.hp,
        p2Hp: p2.hp,
        winnerName: winner.name,
        rounds,
        xpAwarded,
      },
    };
  }

  if (arg === 'حالة' || arg === 'status') {
    const active = db
      .prepare(`SELECT * FROM battle_matches WHERE group_jid = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1`)
      .get(params.groupJid) as { challenger_name: string; opponent_name: string } | undefined;
    if (!active) return { ok: true, reply: `${ELITE_BRAND}\n⚔️ لا توجد مبارزة معلقة حالياً. استخدم: \`.مبارزة @عضو\`` };
    return { ok: true, reply: `${ELITE_BRAND}\n⚔️ مبارزة معلقة بين *${active.challenger_name}* و *${active.opponent_name}*.\nللقبول: \`.مبارزة قبول\` | للرفض: \`.مبارزة رفض\`` };
  }

  // Create new challenge
  if (!params.mentionedId) {
    return {
      ok: false,
      reply: [
        ELITE_BRAND,
        '⚔️ *نظام المبارزات*',
        'الاستخدام:',
        '• `.مبارزة @عضو` — إرسال تحدٍ',
        '• `.مبارزة قبول` — قبول التحدي',
        '• `.مبارزة رفض` — رفض/إلغاء التحدي',
      ].join('\n'),
    };
  }

  const oId = normalizeMemberId(params.mentionedId);
  const botNorm = params.botId ? normalizeMemberId(params.botId) : '';
  if (oId === sId) {
    return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا يمكنك مبارزة نفسك!` };
  }
  if (botNorm && oId === botNorm) {
    return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا يمكنك تحدي البوت!` };
  }

  const busy = db
    .prepare(
      `SELECT id FROM battle_matches WHERE group_jid = ? AND status IN ('pending', 'active')
       AND (challenger_id IN (?, ?) OR opponent_id IN (?, ?)) LIMIT 1`,
    )
    .get(params.groupJid, sId, oId, sId, oId);
  if (busy) {
    return { ok: false, reply: `${ELITE_BRAND}\n⚠️ أحد اللاعبين لديه مبارزة نشطة بالفعل. أنهها أولاً.` };
  }

  const id = generateId('btl');
  const oName = params.mentionedName || `عضو ${oId.slice(-4)}`;
  db.prepare(
    `INSERT INTO battle_matches (id, group_jid, challenger_id, challenger_name, opponent_id, opponent_name, status, challenger_hp, opponent_hp, turn_number, log_json, created_at, expires_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 100, 100, 0, '[]', ?, ?, ?)`,
  ).run(id, params.groupJid, sId, params.senderName, oId, oName, nowMs, nowMs + 3 * 60 * 1000, nowMs);

  return {
    ok: true,
    reply: [
      ELITE_BRAND,
      '⚔️ *دعوة مبارزة جديدة!*',
      ELITE_DIV,
      `👤 *المتحدي:* ${params.senderName}`,
      `🎯 *الخصم:* ${oName}`,
      '',
      'للرد خلال 3 دقائق:',
      '• `.مبارزة قبول`',
      '• `.مبارزة رفض`',
    ].join('\n'),
  };
}

// ============================================================
// 4. MAFIA GAME ENGINE (.مافيا)
// ============================================================
type MafiaRole = 'mafia' | 'citizen' | 'doctor' | 'detective';

const ROLE_LABELS: Record<MafiaRole, string> = {
  mafia: '🕵️ مافيا',
  citizen: '👤 مواطن',
  doctor: '🩺 طبيب',
  detective: '🔍 محقق',
};

function checkMafiaWin(players: Array<{ role: MafiaRole | null; is_alive: number }>): 'mafia' | 'citizens' | null {
  const aliveMafia = players.filter((p) => p.is_alive && p.role === 'mafia').length;
  const aliveGood = players.filter((p) => p.is_alive && p.role && p.role !== 'mafia').length;
  if (aliveMafia === 0) return 'citizens';
  if (aliveMafia >= aliveGood) return 'mafia';
  return null;
}

export function handleMafiaCommand(params: {
  groupJid: string;
  senderId: string;
  senderName: string;
  argsText: string;
  mentionedId?: string | null;
  nowMs?: number;
}): {
  ok: boolean;
  reply: string;
  privateMessages?: Array<{ memberId: string; text: string }>;
} {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const sId = normalizeMemberId(params.senderId);
  const parts = params.argsText.trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] || '').toLowerCase();

  const game = db
    .prepare(`SELECT * FROM mafia_games WHERE group_jid = ? AND status != 'finished' ORDER BY created_at DESC LIMIT 1`)
    .get(params.groupJid) as {
    id: string;
    host_id: string;
    status: 'lobby' | 'night' | 'day' | 'finished';
    round: number;
    night_target: string | null;
    doctor_save: string | null;
    investigate_target: string | null;
    votes_json: string;
  } | undefined;

  if (!sub || sub === 'مساعدة' || sub === 'help') {
    return {
      ok: true,
      reply: [
        ELITE_BRAND,
        '🕵️ *لعبة المافيا الجماعية*',
        ELITE_DIV,
        '• `.مافيا انشاء` — إنشاء غرفة جديدة',
        '• `.مافيا انضمام` — الانضمام للغرفة',
        '• `.مافيا بدء` — توزيع الأدوار (الحد الأدنى 4 لاعبين) وإرسالها بالخاص',
        '• `.مافيا تصويت @عضو` — تصويت النهار',
        '• `.مافيا قتل @عضو` — حركة المافيا بالليل',
        '• `.مافيا انقاذ @عضو` — حركة الطبيب بالليل',
        '• `.مافيا فحص @عضو` — فحص المحقق بالليل',
        '• `.مافيا حالة` — عرض حالة اللعبة',
        '• `.مافيا انهاء` — إنهاء اللعبة (للمنشئ)',
      ].join('\n'),
    };
  }

  if (sub === 'انشاء' || sub === 'create' || sub === 'بدء_غرفة') {
    if (game) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ توجد لعبة مافيا نشطة بالفعل في هذا الجروب. استخدم \`.مافيا انضمام\` أو \`.مافيا حالة\`.` };
    const id = generateId('maf');
    db.transaction(() => {
      db.prepare(
        `INSERT INTO mafia_games (id, group_jid, host_id, status, round, votes_json, log_json, created_at, updated_at)
         VALUES (?, ?, ?, 'lobby', 0, '{}', '[]', ?, ?)`,
      ).run(id, params.groupJid, sId, nowMs, nowMs);
      db.prepare(
        `INSERT INTO mafia_players (game_id, member_id, display_name, is_alive, dm_sent, joined_at)
         VALUES (?, ?, ?, 1, 0, ?)`,
      ).run(id, sId, params.senderName, nowMs);
    })();
    return {
      ok: true,
      reply: `${ELITE_BRAND}\n🕵️ *تم إنشاء غرفة المافيا!*\n👑 المضيف: *${params.senderName}*\nللانضمام: \`.مافيا انضمام\`\nلبدء التوزيع عند اكتمال 4 لاعبين: \`.مافيا بدء\``,
    };
  }

  if (!game) {
    return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا توجد لعبة مافيا نشطة. أنشئ واحدة عبر: \`.مافيا انشاء\`` };
  }

  if (sub === 'انضمام' || sub === 'join') {
    if (game.status !== 'lobby') return { ok: false, reply: `${ELITE_BRAND}\n⚠️ اللعبة بدأت بالفعل ولا يمكن الانضمام حالياً.` };
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO mafia_players (game_id, member_id, display_name, is_alive, dm_sent, joined_at)
         VALUES (?, ?, ?, 1, 0, ?)`,
      )
      .run(game.id, sId, params.senderName, nowMs);
    const count = (db.prepare('SELECT COUNT(*) AS c FROM mafia_players WHERE game_id = ?').get(game.id) as { c: number }).c;
    if (res.changes === 0) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ أنت منضم بالفعل (${count} لاعبين).` };
    return { ok: true, reply: `${ELITE_BRAND}\n✅ انضم *${params.senderName}* إلى غرفة المافيا! (اللاعبون: *${count}*)` };
  }

  if (sub === 'حالة' || sub === 'status') {
    const players = db.prepare('SELECT display_name, is_alive FROM mafia_players WHERE game_id = ?').all(game.id) as Array<{ display_name: string; is_alive: number }>;
    const list = players.map((p, i) => `${i + 1}. ${p.is_alive ? '🟢' : '💀'} ${p.display_name}`).join('\n');
    const phaseLabel = game.status === 'lobby' ? 'انتظار اللاعبين' : game.status === 'night' ? `ليل الجولة ${game.round}` : `نهار الجولة ${game.round}`;
    return {
      ok: true,
      reply: `${ELITE_BRAND}\n🕵️ *حالة المافيا*\n📌 المرحلة: *${phaseLabel}*\n\n${list}`,
    };
  }

  if (sub === 'انهاء' || sub === 'end') {
    if (game.host_id !== sId) {
      return { ok: false, reply: `${ELITE_BRAND}\n⛔ منشئ الغرفة فقط يمكنه إنهاء اللعبة.` };
    }
    db.prepare(`UPDATE mafia_games SET status = 'finished', updated_at = ? WHERE id = ?`).run(nowMs, game.id);
    return { ok: true, reply: `${ELITE_BRAND}\n🛑 تم إنهاء لعبة المافيا بنجاح.` };
  }

  if (sub === 'بدء' || sub === 'start') {
    if (game.status !== 'lobby') return { ok: false, reply: `${ELITE_BRAND}\n⚠️ اللعبة بدأت بالفعل.` };
    const players = db.prepare('SELECT member_id, display_name FROM mafia_players WHERE game_id = ?').all(game.id) as Array<{ member_id: string; display_name: string }>;
    if (players.length < 4) {
      return { ok: false, reply: `${ELITE_BRAND}\n⚠️ تحتاج اللعبة إلى *4 لاعبين على الأقل* (الحالي: ${players.length}).` };
    }

    // Shuffle roles securely
    const shuffled = [...players];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(0, i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    const mafiaCount = shuffled.length >= 7 ? 2 : 1;
    const roles: MafiaRole[] = [];
    for (let i = 0; i < mafiaCount; i += 1) roles.push('mafia');
    roles.push('doctor');
    roles.push('detective');
    while (roles.length < shuffled.length) roles.push('citizen');

    const privateMessages: Array<{ memberId: string; text: string }> = [];
    db.transaction(() => {
      shuffled.forEach((p, idx) => {
        const role = roles[idx];
        db.prepare('UPDATE mafia_players SET role = ?, dm_sent = 1 WHERE game_id = ? AND member_id = ?').run(role, game.id, p.member_id);
        privateMessages.push({
          memberId: p.member_id,
          text: `${ELITE_BRAND}\n🤫 *دورك السري في لعبة المافيا:*\n${ROLE_LABELS[role]}\n\n_لا تكشف دورك للآخرين داخل الجروب!_`,
        });
      });
      db.prepare(`UPDATE mafia_games SET status = 'night', round = 1, updated_at = ? WHERE id = ?`).run(nowMs, game.id);
    })();

    return {
      ok: true,
      reply: [
        ELITE_BRAND,
        '🌙 *بدأت لعبة المافيا — الليلة الأولى!*',
        `👥 عدد اللاعبين: *${players.length}* (مافيا: ${mafiaCount} | طبيب: 1 | محقق: 1 | مواطن: ${players.length - mafiaCount - 2})`,
        '📩 تم إرسال الأدوار السرية لكل لاعب في الخاص.',
        '',
        '• المافيا: `.مافيا قتل @عضو`',
        '• الطبيب: `.مافيا انقاذ @عضو`',
        '• المحقق: `.مافيا فحص @عضو`',
      ].join('\n'),
      privateMessages,
    };
  }

  // Night actions (kept secret — only confirm privately/generically)
  if (sub === 'قتل' || sub === 'انقاذ' || sub === 'فحص') {
    if (game.status !== 'night') return { ok: false, reply: `${ELITE_BRAND}\n⚠️ هذا الأمر متاح أثناء مرحلة الليل فقط.` };
    const player = db.prepare('SELECT role, is_alive FROM mafia_players WHERE game_id = ? AND member_id = ?').get(game.id, sId) as { role: MafiaRole; is_alive: number } | undefined;
    if (!player || !player.is_alive) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ أنت غير مشارك حي في هذه الجولة.` };
    if (!params.mentionedId) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ حدد العضو المستهدف بمنشن.` };
    const targetId = normalizeMemberId(params.mentionedId);
    const target = db.prepare('SELECT member_id, display_name, role, is_alive FROM mafia_players WHERE game_id = ? AND member_id = ?').get(game.id, targetId) as { member_id: string; display_name: string; role: MafiaRole; is_alive: number } | undefined;
    if (!target || !target.is_alive) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ الهدف غير موجود أو تم إخراجه بالفعل.` };

    const privateMessages: Array<{ memberId: string; text: string }> = [];

    if (sub === 'قتل') {
      if (player.role !== 'mafia') return { ok: false, reply: `${ELITE_BRAND}\n⛔ هذا الأمر خاص بدور المافيا فقط.` };
      db.prepare('UPDATE mafia_games SET night_target = ?, updated_at = ? WHERE id = ?').run(targetId, nowMs, game.id);
    } else if (sub === 'انقاذ') {
      if (player.role !== 'doctor') return { ok: false, reply: `${ELITE_BRAND}\n⛔ هذا الأمر خاص بدور الطبيب فقط.` };
      db.prepare('UPDATE mafia_games SET doctor_save = ?, updated_at = ? WHERE id = ?').run(targetId, nowMs, game.id);
    } else {
      if (player.role !== 'detective') return { ok: false, reply: `${ELITE_BRAND}\n⛔ هذا الأمر خاص بدور المحقق فقط.` };
      db.prepare('UPDATE mafia_games SET investigate_target = ?, updated_at = ? WHERE id = ?').run(targetId, nowMs, game.id);
      privateMessages.push({
        memberId: sId,
        text: `${ELITE_BRAND}\n🔍 نتيجة التحقيق حول *${target.display_name}*: ${target.role === 'mafia' ? '🚨 ينتمي للمافيا!' : '✅ ليس من المافيا.'}`,
      });
    }

    // Check if night resolves (mafia acted + alive doctor/detective acted if alive)
    const fresh = db.prepare('SELECT night_target, doctor_save, investigate_target FROM mafia_games WHERE id = ?').get(game.id) as { night_target: string | null; doctor_save: string | null; investigate_target: string | null };
    const alivePlayers = db.prepare('SELECT member_id, display_name, role, is_alive FROM mafia_players WHERE game_id = ?').all(game.id) as Array<{ member_id: string; display_name: string; role: MafiaRole; is_alive: number }>;
    const docAlive = alivePlayers.some((p) => p.is_alive && p.role === 'doctor');
    const detAlive = alivePlayers.some((p) => p.is_alive && p.role === 'detective');

    if (fresh.night_target && (!docAlive || fresh.doctor_save) && (!detAlive || fresh.investigate_target)) {
      let summary = '🌅 *طلع الصباح!* ';
      if (fresh.night_target === fresh.doctor_save) {
        summary += 'الطبيب أنقذ الضحية في اللحظة الأخيرة — لم يُخرج أحد الليلة!';
      } else {
        const victim = alivePlayers.find((p) => p.member_id === fresh.night_target);
        if (victim) {
          db.prepare('UPDATE mafia_players SET is_alive = 0 WHERE game_id = ? AND member_id = ?').run(game.id, victim.member_id);
          victim.is_alive = 0;
          summary += `للأسف تم إخراج *${victim.display_name}* هذه الليلة!`;
        }
      }

      const winner = checkMafiaWin(alivePlayers);
      if (winner) {
        db.prepare(`UPDATE mafia_games SET status = 'finished', winner_team = ?, updated_at = ? WHERE id = ?`).run(winner, nowMs, game.id);
        for (const p of alivePlayers) {
          const won = (winner === 'mafia' && p.role === 'mafia') || (winner === 'citizens' && p.role !== 'mafia');
          awardMemberXp({ groupJid: params.groupJid, memberId: p.member_id, displayName: p.display_name, amount: won ? 180 : 50, nowMs, incrementGamePlayed: true, incrementGameWon: won });
        }
        return {
          ok: true,
          reply: `${ELITE_BRAND}\n${summary}\n\n🏆 *انتهت اللعبة! الفائز: ${winner === 'mafia' ? 'فريق المافيا 🕵️' : 'المواطنون 👥'}*\nتم منح XP لجميع المشاركين والفائزين.`,
          privateMessages,
        };
      }

      db.prepare(`UPDATE mafia_games SET status = 'day', night_target = NULL, doctor_save = NULL, investigate_target = NULL, votes_json = '{}', updated_at = ? WHERE id = ?`).run(nowMs, game.id);
      return {
        ok: true,
        reply: `${ELITE_BRAND}\n${summary}\n\n☀️ حان وقت التصويت: \`.مافيا تصويت @عضو\``,
        privateMessages,
      };
    }

    return { ok: true, reply: `${ELITE_BRAND}\n✅ تم تسجيل حركتك الليلية بسرية تامة.`, privateMessages };
  }

  if (sub === 'تصويت' || sub === 'vote') {
    if (game.status !== 'day') return { ok: false, reply: `${ELITE_BRAND}\n⚠️ التصويت متاح أثناء مرحلة النهار فقط.` };
    const alivePlayers = db.prepare('SELECT member_id, display_name, role, is_alive FROM mafia_players WHERE game_id = ?').all(game.id) as Array<{ member_id: string; display_name: string; role: MafiaRole; is_alive: number }>;
    const voter = alivePlayers.find((p) => p.member_id === sId && p.is_alive);
    if (!voter) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ أنت غير مشارك حي في التصويت.` };
    if (!params.mentionedId) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ حدد العضو للتصويت عليه بمنشن.` };
    const targetId = normalizeMemberId(params.mentionedId);
    const target = alivePlayers.find((p) => p.member_id === targetId && p.is_alive);
    if (!target) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ العضو غير مشارك حي في اللعبة.` };

    const votes = JSON.parse(game.votes_json || '{}') as Record<string, string>;
    if (votes[sId]) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لقد قمت بالتصويت بالفعل في هذه الجولة!` };
    votes[sId] = targetId;

    const aliveCount = alivePlayers.filter((p) => p.is_alive).length;
    if (Object.keys(votes).length >= aliveCount) {
      const tally = new Map<string, number>();
      for (const t of Object.values(votes)) tally.set(t, (tally.get(t) ?? 0) + 1);
      const sorted = [...tally.entries()].sort((a, b) => b[1] - a[1]);
      const [eliminatedId] = sorted[0];
      const eliminated = alivePlayers.find((p) => p.member_id === eliminatedId);
      if (eliminated) {
        db.prepare('UPDATE mafia_players SET is_alive = 0 WHERE game_id = ? AND member_id = ?').run(game.id, eliminatedId);
        eliminated.is_alive = 0;
      }
      const winner = checkMafiaWin(alivePlayers);
      if (winner) {
        db.prepare(`UPDATE mafia_games SET status = 'finished', winner_team = ?, votes_json = ?, updated_at = ? WHERE id = ?`).run(winner, JSON.stringify(votes), nowMs, game.id);
        for (const p of alivePlayers) {
          const won = (winner === 'mafia' && p.role === 'mafia') || (winner === 'citizens' && p.role !== 'mafia');
          awardMemberXp({ groupJid: params.groupJid, memberId: p.member_id, displayName: p.display_name, amount: won ? 180 : 50, nowMs, incrementGamePlayed: true, incrementGameWon: won });
        }
        return {
          ok: true,
          reply: `${ELITE_BRAND}\n⚖️ تم التصويت على إخراج *${eliminated?.display_name ?? ''}* (${eliminated?.role === 'mafia' ? 'كان مافيا!' : 'لم يكن مافيا!'})\n\n🏆 *انتهت اللعبة! الفائز: ${winner === 'mafia' ? 'المافيا 🕵️' : 'المواطنون 👥'}*`,
        };
      }
      db.prepare(`UPDATE mafia_games SET status = 'night', round = round + 1, votes_json = '{}', updated_at = ? WHERE id = ?`).run(nowMs, game.id);
      return {
        ok: true,
        reply: `${ELITE_BRAND}\n⚖️ تم التصويت على إخراج *${eliminated?.display_name ?? ''}*.\n🌙 تبدأ الجولة الليلية *${game.round + 1}* الآن!`,
      };
    }

    db.prepare('UPDATE mafia_games SET votes_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(votes), nowMs, game.id);
    return { ok: true, reply: `${ELITE_BRAND}\n✅ تم تسجيل صوتك (${Object.keys(votes).length}/${aliveCount}).` };
  }

  return { ok: false, reply: `${ELITE_BRAND}\n⚠️ أمر غير معروف. استخدم \`.مافيا مساعدة\`.` };
}

// ============================================================
// 5. TREASURE HUNT (.كنز) — Rotating + Procedural riddles
// ============================================================
interface TreasureRiddle {
  q: string;
  answers: string[];
  hints: string[];
}

function generateDynamicRiddle(difficulty: 'easy' | 'medium' | 'hard'): TreasureRiddle {
  const staticBank: Record<'easy' | 'medium' | 'hard', TreasureRiddle[]> = {
    easy: [
      { q: 'ما هو الشيء الذي يمشي بلا أرجل ويبكي بلا عيون؟', answers: ['السحاب', 'سحاب', 'الغيم', 'غيم'], hints: ['موجود في السماء', 'ينزل منه المطر'] },
      { q: 'له أسنان ولا يعض، ما هو؟', answers: ['المشط', 'مشط'], hints: ['تستخدمه يومياً', 'لتسريح الشعر'] },
      { q: 'كلما أخذت منه كبر، ما هو؟', answers: ['الحفرة', 'حفرة'], hints: ['موجودة في الأرض', 'تُحفر بأداة'] },
    ],
    medium: [
      { q: 'أنا أمشي دائماً ولكنني لا أغادر مكاني، ولي وجه بلا ملامح ويدان بلا أصابع. من أنا؟', answers: ['الساعة', 'ساعة'], hints: ['تعلق على الحائط أو في اليد', 'تقيس الوقت'] },
      { q: 'مدينة تسمى مدينة الشمس وتقع في لبنان وبها أعمدة أثرية ضخمة، ما هي؟', answers: ['بعلبك'], hints: ['في سهل البقاع', 'مشهورة بمهرجانها الدولي'] },
      { q: 'عنصر كيميائي رمزه Fe ويُعد الأكثر استخداماً في البناء والصناعة؟', answers: ['الحديد', 'حديد'], hints: ['معدن صلب رمادي', 'يدخل في صناعة الفولاذ'] },
    ],
    hard: [
      { q: 'ما هو الكوكب الذي يدور حول محوره في الاتجاه المعاكس لمعظم كواكب المجموعة الشمسية؟', answers: ['الزهرة', 'زهرة'], hints: ['أقرب الكواكب للأرض', 'أشد كواكب المجموعة حرارة'] },
      { q: 'ما الاسم العلمي لعملية تحول المادة الصلبة مباشرة إلى غاز دون المرور بالحالة السائلة؟', answers: ['التسامي', 'تسامي'], hints: ['تحدث في الثلج الجاف', 'كلمة من 7 حروف بالتعريف'] },
    ],
  };

  // Mix in procedural math/sequence puzzles so riddles stay endlessly fresh!
  if (crypto.randomInt(0, 100) < 40) {
    if (difficulty === 'easy') {
      const a = crypto.randomInt(12, 48);
      const b = crypto.randomInt(10, 35);
      return { q: `لغز رقمي سريع: ما ناتج (${a} + ${b})؟`, answers: [String(a + b)], hints: [`أكبر من ${a + b - 5}`, `رقم من خانتين`] };
    }
    if (difficulty === 'medium') {
      const a = crypto.randomInt(6, 15);
      const step = crypto.randomInt(4, 9);
      const next = a + step * 3;
      return { q: `أكمل المتتالية: ${a}, ${a + step}, ${a + step * 2}, ؟`, answers: [String(next)], hints: [`الفرق ثابت بين كل رقمين`, `الزيادة هي +${step}`] };
    }
    const base = crypto.randomInt(4, 11);
    const add = crypto.randomInt(5, 19);
    const ans = base * base + add;
    return { q: `احسب شيفرة الخزنة: (${base} × ${base}) + ${add} = ؟`, answers: [String(ans)], hints: [`ابدأ بالتربيع أولاً`, `${base * base} + ${add}`] };
  }

  const list = staticBank[difficulty];
  return list[crypto.randomInt(0, list.length)];
}

export function handleTreasureCommand(params: {
  groupJid: string;
  senderId: string;
  senderName: string;
  argsText: string;
  nowMs?: number;
}): { ok: boolean; reply: string } {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const sId = normalizeMemberId(params.senderId);
  const parts = params.argsText.trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] || '').toLowerCase();

  // Auto-close expired hunt
  db.prepare(`UPDATE treasure_games SET status = 'finished', updated_at = ? WHERE group_jid = ? AND status = 'active' AND expires_at <= ?`)
    .run(nowMs, params.groupJid, nowMs);

  if (sub === 'ترتيب' || sub === 'top') {
    const rows = db
      .prepare(
        `SELECT display_name, SUM(points) AS pts FROM treasure_progress
         JOIN treasure_games ON treasure_games.id = treasure_progress.game_id
         WHERE treasure_games.group_jid = ? GROUP BY member_id ORDER BY pts DESC LIMIT 10`,
      )
      .all(params.groupJid) as Array<{ display_name: string; pts: number }>;
    const body = rows.length
      ? rows.map((r, i) => `${i + 1}. *${r.display_name}* — ${r.pts} نقطة`).join('\n')
      : '• لا توجد انتصارات مسجلة بعد.';
    return { ok: true, reply: `${ELITE_BRAND}\n🗺️ *لوحة أبطال الكنز*\n${ELITE_DIV}\n${body}` };
  }

  const active = db
    .prepare(`SELECT * FROM treasure_games WHERE group_jid = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`)
    .get(params.groupJid) as {
    id: string;
    difficulty: 'easy' | 'medium' | 'hard';
    riddle_json: string;
    hints_shown: number;
    reward_xp: number;
    reward_coins: number;
    expires_at: number;
  } | undefined;

  if (sub === 'بدء' || sub === 'start' || sub === 'جديد') {
    if (active) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ توجد مغامرة كنز نشطة بالفعل! استخدم \`.كنز حل <إجابتك>\` أو \`.كنز تلميح\`.` };
    const rawDiff = (parts[1] || 'سهل').toLowerCase();
    const difficulty: 'easy' | 'medium' | 'hard' =
      rawDiff.includes('صعب') || rawDiff === 'hard'
        ? 'hard'
        : rawDiff.includes('متوسط') || rawDiff === 'medium'
          ? 'medium'
          : 'easy';
    const riddle = generateDynamicRiddle(difficulty);
    const rewardXp = difficulty === 'hard' ? 200 : difficulty === 'medium' ? 140 : 90;
    const rewardCoins = difficulty === 'hard' ? 600 : difficulty === 'medium' ? 400 : 250;
    const id = generateId('tr');

    db.prepare(
      `INSERT INTO treasure_games (id, group_jid, host_id, difficulty, status, stage, riddle_json, hints_shown, reward_xp, reward_coins, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', 1, ?, 0, ?, ?, ?, ?, ?)`,
    ).run(id, params.groupJid, sId, difficulty, JSON.stringify(riddle), rewardXp, rewardCoins, nowMs + 10 * 60 * 1000, nowMs, nowMs);

    return {
      ok: true,
      reply: [
        ELITE_BRAND,
        `🗺️ *انطلقت رحلة البحث عن الكنز! (${difficulty === 'hard' ? 'صعب' : difficulty === 'medium' ? 'متوسط' : 'سهل'})*`,
        ELITE_DIV,
        `❓ *اللغز:* ${riddle.q}`,
        `🏆 *المكافأة:* ${rewardCoins} عملة + ${rewardXp} XP`,
        '⏱️ المهلة: 10 دقائق',
        '',
        '• للحل: `.كنز حل <الإجابة>`',
        '• للتلميح: `.كنز تلميح`',
      ].join('\n'),
    };
  }

  if (sub === 'تلميح' || sub === 'hint') {
    if (!active) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا توجد رحلة كنز نشطة. ابدأ بـ \`.كنز بدء\`.` };
    const riddle = JSON.parse(active.riddle_json) as TreasureRiddle;
    const idx = Math.min(active.hints_shown, riddle.hints.length - 1);
    db.prepare('UPDATE treasure_games SET hints_shown = ?, updated_at = ? WHERE id = ?').run(idx + 1, nowMs, active.id);
    return { ok: true, reply: `${ELITE_BRAND}\n💡 *تلميح ${idx + 1}:* ${riddle.hints[idx]}` };
  }

  if (sub === 'حل' || sub === 'answer' || sub === 'جواب') {
    if (!active) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا توجد رحلة كنز نشطة.` };
    const attempt = parts.slice(1).join(' ').trim();
    if (!attempt) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ اكتب إجابتك بعد \`.كنز حل\`.` };
    const riddle = JSON.parse(active.riddle_json) as TreasureRiddle;
    const normalizedAttempt = attempt.toLowerCase().replace(/^ال/, '').trim();
    const matched = riddle.answers.some((a) => a.toLowerCase().replace(/^ال/, '').trim() === normalizedAttempt);

    db.prepare(
      `INSERT INTO treasure_progress (game_id, member_id, display_name, attempts, solved, points, updated_at)
       VALUES (?, ?, ?, 1, 0, 0, ?)
       ON CONFLICT(game_id, member_id) DO UPDATE SET attempts = attempts + 1, updated_at = excluded.updated_at`,
    ).run(active.id, sId, params.senderName, nowMs);

    if (!matched) {
      return { ok: false, reply: `${ELITE_BRAND}\n❌ إجابة خاطئة يا *${params.senderName}*! حاول مجدداً أو اطلب \`.كنز تلميح\`.` };
    }

    db.transaction(() => {
      db.prepare(`UPDATE treasure_games SET status = 'finished', winner_id = ?, winner_name = ?, updated_at = ? WHERE id = ?`)
        .run(sId, params.senderName, nowMs, active.id);
      db.prepare(`UPDATE treasure_progress SET solved = 1, points = ?, updated_at = ? WHERE game_id = ? AND member_id = ?`)
        .run(active.reward_xp, nowMs, active.id, sId);
      ensureEconomyBalanceRowInTx(params.groupJid, sId, params.senderName, nowMs);
      db.prepare(`UPDATE economy_accounts SET balance = balance + ?, total_earned = total_earned + ?, updated_at = ? WHERE group_jid = ? AND member_id = ?`)
        .run(active.reward_coins, active.reward_coins, nowMs, params.groupJid, sId);
      const bal = db.prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?').get(params.groupJid, sId) as { balance: number };
      db.prepare(`INSERT INTO economy_transactions (id, group_jid, member_id, tx_type, amount, balance_after, note, created_at) VALUES (?, ?, ?, 'treasure_win', ?, ?, 'جائزة البحث عن الكنز', ?)`)
        .run(generateId('tx'), params.groupJid, sId, active.reward_coins, bal.balance, nowMs);
    })();

    awardMemberXp({
      groupJid: params.groupJid,
      memberId: sId,
      displayName: params.senderName,
      amount: active.reward_xp,
      nowMs,
      incrementGamePlayed: true,
      incrementGameWon: true,
    });

    return {
      ok: true,
      reply: [
        ELITE_BRAND,
        '🎉 *مبرووووك! تم العثور على الكنز!*',
        `🏆 *الفائز:* *${params.senderName}*`,
        `✅ *الإجابة الصحيحة:* ${riddle.answers[0]}`,
        `💰 *المكافأة:* +${active.reward_coins} عملة | +${active.reward_xp} XP`,
      ].join('\n'),
    };
  }

  return {
    ok: true,
    reply: active
      ? `${ELITE_BRAND}\n🗺️ *كنز نشط الآن:*\n❓ ${(JSON.parse(active.riddle_json) as TreasureRiddle).q}\n• للحل: \`.كنز حل <إجابتك>\` | \`.كنز تلميح\``
      : `${ELITE_BRAND}\n🗺️ *لعبة البحث عن الكنز*\n• \`.كنز بدء [سهل|متوسط|صعب]\`\n• \`.كنز تلميح\`\n• \`.كنز حل <إجابة>\`\n• \`.كنز ترتيب\``,
  };
}

// ============================================================
// 6. PERSONALITY TEST (.شخصيتك)
// ============================================================
const PERSONALITY_QUESTIONS = [
  {
    q: 'عند مواجهة تحدٍ مفاجئ، كيف تتصرف أولاً؟',
    options: ['أ) أضع خطة واضحة بهدوء', 'ب) أبادر بالفعل فوراً', 'ج) أستشير الفريق وأسمع الآراء', 'د) أبحث عن فكرة مبتكرة غير تقليدية'],
  },
  {
    q: 'في وقت الفراغ، ما النشاط الأقرب لك؟',
    options: ['أ) التخطيط أو القراءة الهادئة', 'ب) تحدٍ أو لعبة حماسية', 'ج) جلسة مع الأصدقاء', 'د) تصميم أو تجربة شيء جديد'],
  },
  {
    q: 'كيف يصفك أصدقاؤك غالباً؟',
    options: ['أ) حكيم ومنظم', 'ب) جريء وحاسم', 'ج) داعم ووفي', 'د) مبدع ومفاجئ'],
  },
  {
    q: 'ما أكثر ما يحفّزك للنجاح؟',
    options: ['أ) الإتقان والدقة', 'ب) الفوز وكسر الأرقام', 'ج) إسعاد من حولي', 'د) الحرية والابتكار'],
  },
];

const ARCHETYPES: Record<'A' | 'B' | 'C' | 'D', { key: string; title: string; traits: string[] }> = {
  A: { key: 'strategist', title: 'العقل المدبر الاستراتيجي', traits: ['هدوء تحت الضغط', 'تحليل دقيق', 'رؤية بعيدة المدى'] },
  B: { key: 'leader', title: 'القائد الجريء', traits: ['سرعة اتخاذ القرار', 'طاقة عالية', 'روح تنافسية'] },
  C: { key: 'diplomat', title: 'الداعم الملهم', traits: ['تعاطف قوي', 'وفاء نادر', 'قدرة على جمع الفريق'] },
  D: { key: 'creator', title: 'المبدع الاستثنائي', traits: ['أفكار خارج الصندوق', 'خيال واسع', 'مرونة وتجدد'] },
};

const activePersonalityTests = new Map<string, { answers: Array<'A' | 'B' | 'C' | 'D'>; expiresAt: number }>();

export function handlePersonalityCommand(params: {
  groupJid: string;
  senderId: string;
  senderName: string;
  argsText: string;
  nowMs?: number;
}): {
  ok: boolean;
  reply: string;
  resultCard?: { memberName: string; archetypeTitle: string; traits: string[]; scores: Record<string, number> };
} {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const sId = normalizeMemberId(params.senderId);
  const key = `${params.groupJid}:${sId}`;
  const raw = params.argsText.trim();

  if (raw === 'اعادة' || raw.toLowerCase() === 'reset') {
    activePersonalityTests.delete(key);
  }

  if (raw === 'مشاركة' || raw.toLowerCase() === 'share') {
    const last = db
      .prepare('SELECT * FROM personality_results WHERE group_jid = ? AND member_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(params.groupJid, sId) as { id: string; archetype_title: string; traits_json: string; scores_json: string } | undefined;
    if (!last) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لم تكمل اختبار الشخصية بعد. ابدأ بـ \`.شخصيتك\`.` };
    db.prepare('UPDATE personality_results SET shared_in_group = 1 WHERE id = ?').run(last.id);
    const traits = JSON.parse(last.traits_json) as string[];
    const scores = JSON.parse(last.scores_json) as Record<string, number>;
    return {
      ok: true,
      reply: `${ELITE_BRAND}\n✨ *مشاركة نتيجة اختبار الشخصية:*\n👤 *${params.senderName}*\n🎭 *النمط:* *${last.archetype_title}*\n💎 الصفات: ${traits.join(' • ')}\n\n_نتيجة ترفيهية فقط وليست تشخيصاً نفسياً أو علمياً._`,
      resultCard: { memberName: params.senderName, archetypeTitle: last.archetype_title, traits, scores },
    };
  }

  const choiceMap: Record<string, 'A' | 'B' | 'C' | 'D'> = {
    'أ': 'A', 'ا': 'A', 'a': 'A', '1': 'A',
    'ب': 'B', 'b': 'B', '2': 'B',
    'ج': 'C', 'c': 'C', '3': 'C',
    'د': 'D', 'd': 'D', '4': 'D',
  };
  const chosen = choiceMap[raw.toLowerCase()];
  let state = activePersonalityTests.get(key);
  if (state && state.expiresAt <= nowMs) {
    activePersonalityTests.delete(key);
    state = undefined;
  }

  if (!state) {
    activePersonalityTests.set(key, { answers: [], expiresAt: nowMs + 10 * 60 * 1000 });
    const q0 = PERSONALITY_QUESTIONS[0];
    return {
      ok: true,
      reply: [
        ELITE_BRAND,
        '🧠 *اختبار الشخصية الترفيهي*',
        ELITE_DIV,
        `*السؤال 1/${PERSONALITY_QUESTIONS.length}:* ${q0.q}`,
        ...q0.options,
        '',
        'أجب بـ: `.شخصيتك أ` أو `ب` أو `ج` أو `د`',
      ].join('\n'),
    };
  }

  if (!chosen) {
    const q = PERSONALITY_QUESTIONS[state.answers.length];
    return {
      ok: false,
      reply: `${ELITE_BRAND}\n⚠️ اختر إجابة صحيحة: \`أ\` أو \`ب\` أو \`ج\` أو \`د\`.\n\n*السؤال ${state.answers.length + 1}:* ${q.q}`,
    };
  }

  state.answers.push(chosen);
  state.expiresAt = nowMs + 10 * 60 * 1000;

  if (state.answers.length < PERSONALITY_QUESTIONS.length) {
    const nextQ = PERSONALITY_QUESTIONS[state.answers.length];
    return {
      ok: true,
      reply: [
        ELITE_BRAND,
        `🧠 *السؤال ${state.answers.length + 1}/${PERSONALITY_QUESTIONS.length}:* ${nextQ.q}`,
        ...nextQ.options,
        '',
        'أجب بـ: `.شخصيتك أ` أو `ب` أو `ج` أو `د`',
      ].join('\n'),
    };
  }

  activePersonalityTests.delete(key);
  const tally: Record<'A' | 'B' | 'C' | 'D', number> = { A: 0, B: 0, C: 0, D: 0 };
  for (const a of state.answers) tally[a] += 25;
  const best = (Object.entries(tally).sort((x, y) => y[1] - x[1])[0]?.[0] || 'A') as 'A' | 'B' | 'C' | 'D';
  const archetype = ARCHETYPES[best];
  const scores = {
    'الاستراتيجية': tally.A,
    'القيادة': tally.B,
    'الدبلوماسية': tally.C,
    'الإبداع': tally.D,
  };

  db.prepare(
    `INSERT INTO personality_results (id, group_jid, member_id, display_name, archetype_key, archetype_title, scores_json, traits_json, shared_in_group, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  ).run(generateId('prs'), params.groupJid, sId, params.senderName, archetype.key, archetype.title, JSON.stringify(scores), JSON.stringify(archetype.traits), nowMs);

  awardMemberXp({ groupJid: params.groupJid, memberId: sId, displayName: params.senderName, amount: 40, nowMs, incrementGamePlayed: true });

  return {
    ok: true,
    reply: [
      ELITE_BRAND,
      '🎭 *نتيجة اختبار شخصيتك*',
      ELITE_DIV,
      `👤 *${params.senderName}*`,
      `✨ *النمط:* *${archetype.title}*`,
      `💎 *أبرز الصفات:* ${archetype.traits.join(' • ')}`,
      '',
      `📊 النسب: استراتيجية ${tally.A}% | قيادة ${tally.B}% | دبلوماسية ${tally.C}% | إبداع ${tally.D}%`,
      '',
      'لمشاركة نتيجتك في الجروب: `.شخصيتك مشاركة`',
      '_ملاحظة: النتيجة للترفيه فقط وليست تشخيصاً نفسياً أو علمياً._',
    ].join('\n'),
    resultCard: { memberName: params.senderName, archetypeTitle: archetype.title, traits: archetype.traits, scores },
  };
}

// ============================================================
// 7. FULL USER PROFILE (.ملف)
// ============================================================
export function getMemberProfileData(params: {
  groupJid: string;
  memberId: string;
  memberName: string;
  nowMs?: number;
}): {
  memberName: string;
  rankTitle: string;
  level: number;
  xp: number;
  nextLevelXp: number;
  messages: number;
  battlesWon: number;
  gamesPlayed: number;
  achievementsCount: number;
  firstSeenLabel: string;
  caption: string;
} {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const mId = normalizeMemberId(params.memberId);

  ensureProfileAndXpInTx(params.groupJid, mId, params.memberName, nowMs);

  const prof = db
    .prepare('SELECT * FROM user_profiles WHERE group_jid = ? AND member_id = ?')
    .get(params.groupJid, mId) as {
    display_name: string;
    first_seen_at: number;
    total_messages: number;
    total_media: number;
    games_played: number;
    games_won: number;
    battles_won: number;
  };
  const xpRow = db
    .prepare('SELECT xp, level, rank_title FROM user_xp WHERE group_jid = ? AND member_id = ?')
    .get(params.groupJid, mId) as { xp: number; level: number; rank_title: string };
  const achRow = db
    .prepare('SELECT COUNT(*) AS c FROM user_achievements WHERE group_jid = ? AND member_id = ?')
    .get(params.groupJid, mId) as { c: number };
  const ecoAchRow = db
    .prepare('SELECT COUNT(*) AS c FROM economy_achievements WHERE group_jid = ? AND member_id = ?')
    .get(params.groupJid, mId) as { c: number };

  const nextLevelXp = xpForLevel(xpRow.level + 1);
  const achievementsCount = achRow.c + ecoAchRow.c;
  const firstSeenLabel = formatDateArabic(prof.first_seen_at);
  const filled = Math.max(0, Math.min(10, Math.round((xpRow.xp / Math.max(1, nextLevelXp)) * 10)));
  const bar = `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`;

  const caption = [
    ELITE_BRAND,
    `🪪 *ملف العضو الشخصي*`,
    ELITE_DIV,
    `👤 *الاسم:* ${prof.display_name}`,
    `🏅 *الرتبة:* ${xpRow.rank_title} | *المستوى:* ${xpRow.level}`,
    `✨ *XP:* ${xpRow.xp} / ${nextLevelXp} \`[${bar}]\``,
    `💬 *الرسائل المسجلة:* ${prof.total_messages} (وسائط: ${prof.total_media})`,
    `⚔️ *انتصارات المبارزة:* ${prof.battles_won}`,
    `🎮 *الألعاب:* ${prof.games_played} (فوز: ${prof.games_won})`,
    `🏆 *الإنجازات:* ${achievementsCount}`,
    `📅 *أول ظهور مسجل:* ${firstSeenLabel}`,
  ].join('\n');

  return {
    memberName: prof.display_name,
    rankTitle: xpRow.rank_title,
    level: xpRow.level,
    xp: xpRow.xp,
    nextLevelXp,
    messages: prof.total_messages,
    battlesWon: prof.battles_won,
    gamesPlayed: prof.games_played,
    achievementsCount,
    firstSeenLabel,
    caption,
  };
}

// ============================================================
// 8. LEGENDS LEADERBOARD (.الأساطير)
// ============================================================
export function getLegendsLeaderboard(params: {
  groupJid: string;
  scope: 'group' | 'global';
}): string {
  const db = getDb();
  const rows =
    params.scope === 'global'
      ? (db
          .prepare(
            `SELECT member_id, MAX(display_name) AS name, SUM(xp) AS xp, MAX(level) AS level
             FROM user_xp GROUP BY member_id ORDER BY xp DESC LIMIT 10`,
          )
          .all() as Array<{ member_id: string; name: string; xp: number; level: number }>)
      : (db
          .prepare(
            `SELECT member_id, display_name AS name, xp, level
             FROM user_xp WHERE group_jid = ? ORDER BY xp DESC, level DESC LIMIT 10`,
          )
          .all(params.groupJid) as Array<{ member_id: string; name: string; xp: number; level: number }>);

  const medals = ['🥇', '🥈', '🥉'];
  const body = rows.length
    ? rows
        .map((r, i) => {
          const badge = medals[i] || `#${i + 1}`;
          const lvl = params.scope === 'global' ? computeLevelFromXp(r.xp) : r.level;
          return `${badge} *${r.name}* — المستوى ${lvl} (${getRankTitleForLevel(lvl)}) | *${r.xp}* XP`;
        })
        .join('\n')
    : '• لا توجد نقاط XP مسجلة بعد.';

  return [
    ELITE_BRAND,
    params.scope === 'global' ? '🌍 *أساطير البوت — الترتيب العالمي*' : '🏆 *أساطير الجروب — أفضل 10 أعضاء*',
    ELITE_DIV,
    body,
    ELITE_DIV,
    'للترتيب العالمي: `.الأساطير عام`',
  ].join('\n');
}

// ============================================================
// 9. VIRTUAL AUCTION (.مزاد)
// ============================================================
export function settleExpiredAuctions(nowMs = Date.now()): number {
  const db = getDb();
  const expired = db
    .prepare(`SELECT * FROM auction_rooms WHERE status = 'active' AND ends_at <= ?`)
    .all(nowMs) as Array<{
    id: string;
    group_jid: string;
    creator_id: string;
    creator_name: string;
    item_name: string;
    current_price: number;
    highest_bidder_id: string | null;
    highest_bidder_name: string | null;
  }>;

  let settled = 0;
  for (const a of expired) {
    db.transaction(() => {
      const updated = db
        .prepare(`UPDATE auction_rooms SET status = 'finished', settled_at = ?, updated_at = ? WHERE id = ? AND status = 'active'`)
        .run(nowMs, nowMs, a.id);
      if (updated.changes === 0) return;

      if (a.highest_bidder_id && a.creator_id !== a.highest_bidder_id) {
        ensureEconomyBalanceRowInTx(a.group_jid, a.creator_id, a.creator_name, nowMs);
        db.prepare(`UPDATE economy_accounts SET balance = balance + ?, total_earned = total_earned + ?, updated_at = ? WHERE group_jid = ? AND member_id = ?`)
          .run(a.current_price, a.current_price, nowMs, a.group_jid, a.creator_id);
        const bal = db.prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?').get(a.group_jid, a.creator_id) as { balance: number };
        db.prepare(`INSERT INTO economy_transactions (id, group_jid, member_id, tx_type, amount, balance_after, counterparty_id, note, created_at) VALUES (?, ?, ?, 'auction_sale', ?, ?, ?, ?, ?)`)
          .run(generateId('tx'), a.group_jid, a.creator_id, a.current_price, bal.balance, a.highest_bidder_id, `بيع مزاد: ${a.item_name}`, nowMs);
      }
      settled += 1;
    })();
  }
  return settled;
}

export function handleAuctionCommand(params: {
  groupJid: string;
  senderId: string;
  senderName: string;
  argsText: string;
  nowMs?: number;
}): { ok: boolean; reply: string } {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const sId = normalizeMemberId(params.senderId);
  settleExpiredAuctions(nowMs);

  const raw = params.argsText.trim();
  const parts = raw.split(/\s+/).filter(Boolean);
  const sub = (parts[0] || '').toLowerCase();

  if (sub === 'سجل' || sub === 'history') {
    const rows = db
      .prepare(`SELECT item_name, current_price, highest_bidder_name, status FROM auction_rooms WHERE group_jid = ? ORDER BY created_at DESC LIMIT 8`)
      .all(params.groupJid) as Array<{ item_name: string; current_price: number; highest_bidder_name: string | null; status: string }>;
    const body = rows.length
      ? rows.map((r, i) => `${i + 1}. *${r.item_name}* — ${r.current_price} عملة | ${r.highest_bidder_name ? `الفائز: ${r.highest_bidder_name}` : 'بدون عروض'} (${r.status === 'active' ? 'نشط' : 'منتهٍ'})`).join('\n')
      : '• لا يوجد سجل مزادات بعد.';
    return { ok: true, reply: `${ELITE_BRAND}\n🏛️ *سجل المزادات الافتراضية*\n${ELITE_DIV}\n${body}` };
  }

  if (sub === 'انشاء' || sub === 'create' || sub === 'بدء') {
    const active = db.prepare(`SELECT id FROM auction_rooms WHERE group_jid = ? AND status = 'active' LIMIT 1`).get(params.groupJid);
    if (active) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ يوجد مزاد نشط بالفعل في هذا الجروب.` };

    const body = raw.slice(sub.length).trim();
    const [itemRaw, priceRaw, minsRaw] = body.split('|').map((s) => s.trim());
    const startPrice = Number.parseInt(priceRaw || '', 10);
    const mins = Math.max(1, Math.min(60, Number.parseInt(minsRaw || '5', 10) || 5));

    if (!itemRaw || !Number.isFinite(startPrice) || startPrice <= 0) {
      return {
        ok: false,
        reply: `${ELITE_BRAND}\n⚠️ الصيغة:\n\`.مزاد انشاء <اسم العنصر> | <سعر البداية> | <الدقائق>\`\nمثال: \`.مزاد انشاء سيف أسطوري | 200 | 5\``,
      };
    }

    const id = generateId('auc');
    db.prepare(
      `INSERT INTO auction_rooms (id, group_jid, creator_id, creator_name, item_name, starting_price, current_price, status, ends_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    ).run(id, params.groupJid, sId, params.senderName, itemRaw.slice(0, 60), startPrice, startPrice, nowMs + mins * 60 * 1000, nowMs, nowMs);

    return {
      ok: true,
      reply: [
        ELITE_BRAND,
        '🏛️ *انطلق مزاد افتراضي جديد!*',
        ELITE_DIV,
        `🎁 *العنصر:* ${itemRaw.slice(0, 60)}`,
        `💰 *سعر البداية:* ${startPrice} عملة افتراضية`,
        `⏱️ *المدة:* ${mins} دقائق`,
        `👤 *المنشئ:* ${params.senderName}`,
        '',
        'للمزايدة: `.مزاد عرض <مبلغ>`',
      ].join('\n'),
    };
  }

  const active = db
    .prepare(`SELECT * FROM auction_rooms WHERE group_jid = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`)
    .get(params.groupJid) as {
    id: string;
    creator_id: string;
    creator_name: string;
    item_name: string;
    starting_price: number;
    current_price: number;
    highest_bidder_id: string | null;
    highest_bidder_name: string | null;
    ends_at: number;
  } | undefined;

  if (sub === 'انهاء' || sub === 'end') {
    if (!active) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا يوجد مزاد نشط.` };
    if (active.creator_id !== sId) return { ok: false, reply: `${ELITE_BRAND}\n⛔ منشئ المزاد فقط يمكنه إنهاؤه مبكراً.` };
    db.prepare('UPDATE auction_rooms SET ends_at = ? WHERE id = ?').run(nowMs, active.id);
    settleExpiredAuctions(nowMs);
    return {
      ok: true,
      reply: active.highest_bidder_name
        ? `${ELITE_BRAND}\n🏁 *انتهى مزاد "${active.item_name}"!*\n🏆 *الفائز:* *${active.highest_bidder_name}* بمبلغ *${active.current_price}* عملة افتراضية.`
        : `${ELITE_BRAND}\n🏁 انتهى مزاد *${active.item_name}* بدون عروض.`,
    };
  }

  if (sub === 'عرض' || sub === 'bid' || sub === 'مزايدة') {
    if (!active) return { ok: false, reply: `${ELITE_BRAND}\n⚠️ لا يوجد مزاد نشط حالياً.` };
    if (nowMs >= active.ends_at) {
      settleExpiredAuctions(nowMs);
      return { ok: false, reply: `${ELITE_BRAND}\n⏰ انتهى وقت المزاد بالفعل!` };
    }
    if (active.creator_id === sId) {
      return { ok: false, reply: `${ELITE_BRAND}\n⛔ لا يمكنك المزايدة على مزادك الخاص!` };
    }
    if (active.highest_bidder_id === sId) {
      return { ok: false, reply: `${ELITE_BRAND}\n⚠️ أنت صاحب أعلى عرض حالياً بالفعل!` };
    }
    const bidAmount = Number.parseInt(parts[1] || '', 10);
    const minRequired = active.highest_bidder_id ? active.current_price + 1 : active.starting_price;
    if (!Number.isFinite(bidAmount) || bidAmount < minRequired) {
      return { ok: false, reply: `${ELITE_BRAND}\n⚠️ يجب أن يكون العرض *${minRequired}* عملة افتراضية على الأقل.` };
    }

    const res = db.transaction(() => {
      ensureEconomyBalanceRowInTx(params.groupJid, sId, params.senderName, nowMs);
      const bidderAcc = db
        .prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
        .get(params.groupJid, sId) as { balance: number };
      if (bidderAcc.balance < bidAmount) {
        return { ok: false as const, message: `❌ رصيدك الافتراضي غير كافٍ (رصيدك: ${bidderAcc.balance} | المطلوب: ${bidAmount}).` };
      }

      // Hold new bidder's coins atomically
      const debited = db
        .prepare(`UPDATE economy_accounts SET balance = balance - ?, total_spent = total_spent + ?, updated_at = ? WHERE group_jid = ? AND member_id = ? AND balance >= ?`)
        .run(bidAmount, bidAmount, nowMs, params.groupJid, sId, bidAmount);
      if (debited.changes === 0) {
        return { ok: false as const, message: '❌ رصيدك غير كافٍ.' };
      }

      // Refund previous highest bidder atomically inside same transaction
      if (active.highest_bidder_id) {
        db.prepare(`UPDATE economy_accounts SET balance = balance + ?, updated_at = ? WHERE group_jid = ? AND member_id = ?`)
          .run(active.current_price, nowMs, params.groupJid, active.highest_bidder_id);
        const prevBal = db
          .prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
          .get(params.groupJid, active.highest_bidder_id) as { balance: number };
        db.prepare(`INSERT INTO economy_transactions (id, group_jid, member_id, tx_type, amount, balance_after, note, created_at) VALUES (?, ?, ?, 'auction_refund', ?, ?, ?, ?)`)
          .run(generateId('tx'), params.groupJid, active.highest_bidder_id, active.current_price, prevBal.balance, `استرجاع عرض مزاد: ${active.item_name}`, nowMs);
      }

      const newBal = db
        .prepare('SELECT balance FROM economy_accounts WHERE group_jid = ? AND member_id = ?')
        .get(params.groupJid, sId) as { balance: number };
      db.prepare(`INSERT INTO economy_transactions (id, group_jid, member_id, tx_type, amount, balance_after, note, created_at) VALUES (?, ?, ?, 'auction_bid', ?, ?, ?, ?)`)
        .run(generateId('tx'), params.groupJid, sId, -bidAmount, newBal.balance, `عرض مزاد: ${active.item_name}`, nowMs);

      db.prepare(`INSERT INTO auction_bids (id, auction_id, group_jid, bidder_id, bidder_name, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(generateId('bid'), active.id, params.groupJid, sId, params.senderName, bidAmount, nowMs);

      db.prepare(`UPDATE auction_rooms SET current_price = ?, highest_bidder_id = ?, highest_bidder_name = ?, updated_at = ? WHERE id = ?`)
        .run(bidAmount, sId, params.senderName, nowMs, active.id);

      return { ok: true as const };
    })();

    if (!res.ok) return { ok: false, reply: `${ELITE_BRAND}\n${res.message}` };
    const secsLeft = Math.max(0, Math.floor((active.ends_at - nowMs) / 1000));
    return {
      ok: true,
      reply: `${ELITE_BRAND}\n🔨 *عرض جديد على "${active.item_name}"!*\n👑 أعلى عرض الآن: *${bidAmount}* عملة افتراضية\n👤 من: *${params.senderName}*\n⏱️ المتبقي: ${Math.floor(secsLeft / 60)}د ${secsLeft % 60}ث`,
    };
  }

  return {
    ok: true,
    reply: active
      ? [
          ELITE_BRAND,
          `🏛️ *مزاد نشط: ${active.item_name}*`,
          `💰 أعلى عرض: *${active.current_price}* عملة افتراضية`,
          `👤 صاحب العرض: ${active.highest_bidder_name || 'لا يوجد بعد'}`,
          `⏱️ المتبقي: ${Math.max(0, Math.ceil((active.ends_at - nowMs) / 60_000))} دقيقة`,
          '',
          'للمزايدة: `.مزاد عرض <مبلغ>` | للسجل: `.مزاد سجل`',
        ].join('\n')
      : `${ELITE_BRAND}\n🏛️ *نظام المزادات الافتراضية*\n• \`.مزاد انشاء <اسم> | <سعر> | <دقائق>\`\n• \`.مزاد عرض <مبلغ>\`\n• \`.مزاد انهاء\`\n• \`.مزاد سجل\``,
  };
}

// ============================================================
// 10. AI SCENARIO ENGINE (.سيناريو)
// ============================================================
const SCENARIO_GENRES: Record<string, string> = {
  مضحك: 'كوميدي مضحك',
  كوميدي: 'كوميدي مضحك',
  funny: 'كوميدي مضحك',
  اكشن: 'أكشن ومغامرات',
  أكشن: 'أكشن ومغامرات',
  action: 'أكشن ومغامرات',
  رعب: 'رعب خيالي تشويقي',
  horror: 'رعب خيالي تشويقي',
  دراما: 'دراما سينمائية',
  drama: 'دراما سينمائية',
};

export async function handleScenarioCommand(params: {
  groupJid: string;
  creatorId: string;
  genreInput: string;
  participants: string[];
  nowMs?: number;
}): Promise<{ ok: boolean; reply: string; usedAi: boolean }> {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const key = params.genreInput.trim().toLowerCase();
  const genre = SCENARIO_GENRES[key] || ['كوميدي مضحك', 'أكشن ومغامرات', 'رعب خيالي تشويقي', 'دراما سينمائية'][crypto.randomInt(0, 4)];
  const cast = params.participants.length >= 2 ? params.participants.slice(0, 4) : ['البطل الأول', 'البطل الثاني', 'العقل المدبر'];

  const rolePool = ['القائد المتهور', 'الخبير الغامض', 'المستكشف الشجاع', 'صاحب الخطة السرية'];
  const assignedRoles = cast.map((name, idx) => `${name} (${rolePool[idx % rolePool.length]})`);

  let story = '';
  let usedAi = false;

  const aiRes = await runTextAiPrompt({
    prompt: `اكتب سيناريو قصير وممتع بنمط (${genre}) يتضمن الشخصيات التالية بأدوار عشوائية: ${assignedRoles.join('، ')}. اجعل النهاية مفاجئة ومسلية وبأسلوب عربي شيّق في حدود 8 أسطر فقط دون أي إساءة أو تنمر أو اتهامات حقيقية.`,
    systemInstruction: 'أنت كاتب سيناريوهات ترفيهية داخل بوت ROSSI & HITLAR. التزم بالترفيه النظيف والخيال الكوميدي/السينمائي دون أي تنمر أو أذى.',
  });

  if (aiRes.ok) {
    story = aiRes.text;
    usedAi = true;
  } else {
    const twists = [
      'اكتشفوا أن الخريطة السرية كانت مقلوبة طوال الوقت، فوصلوا بالصدفة إلى مطعم شاورما أسطوري!',
      'انفتح الباب الغامض ليظهر أن الكنز هو كأس قهوة ساخن ورسالة: "الرحلة هي الكنز الحقيقي".',
      'قرر الفريق الانقسام ثم التقوا مجدداً في نفس الغرفة بسبب المرايا السحرية وضحكوا حتى الصباح.',
    ];
    story = [
      `🎬 *المشهد الافتتاحي:* اجتمع ${assignedRoles.join(' و ')} في منتصف ليلة عاصفة لمهمة بنمط *${genre}*.`,
      `⚡ *التصعيد:* اقترح ${cast[0]} خطة جريئة، بينما شكك ${cast[1 % cast.length]} في كل تفصيلة حتى انقطعت الإضاءة فجأة!`,
      `🎭 *المفاجأة:* ${twists[crypto.randomInt(0, twists.length)]}`,
    ].join('\n');
  }

  db.prepare(
    `INSERT INTO scenario_history (id, group_jid, creator_id, genre, participants_json, story_text, used_ai, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(generateId('scn'), params.groupJid, normalizeMemberId(params.creatorId), genre, JSON.stringify(cast), story, usedAi ? 1 : 0, nowMs);

  return {
    ok: true,
    usedAi,
    reply: [
      ELITE_BRAND,
      `🎬 *سيناريو ${genre}*`,
      ELITE_DIV,
      `🎭 *الأبطال:* ${assignedRoles.join(' | ')}`,
      '',
      story,
      ELITE_DIV,
      '_قصة خيالية ترفيهية فقط — ROSSI & HITLAR_',
    ].join('\n'),
  };
}
