import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { BRAND_NAME } from "../config.ts";
import { formatPhoneDisplay, generateId, normalizePhone } from "../crypto.ts";
import {
  createNotification,
  getDb,
  type PaymentRequestRow,
  type UserRow,
  type WhatsappSessionRow,
  writeAuditLog,
} from "../db.ts";
import { buildVipInfoMessage } from "../messages.ts";
import { runTextAiPrompt } from "../services/ai.ts";
import {
  askAiChatWithMemory,
  buildAiChatErrorMessage,
  buildAiChatHelpMessage,
  buildAiChatResetMessage,
  buildAiChatSuccessMessage,
  buildAiChatUsageMessage,
  resetAiChatSession,
} from "../services/aiChat.ts";
import {
  buyStoreItem,
  claimDaily,
  claimWeekly,
  doInvest,
  doWork,
  getAchievements,
  getAndClaimMissions,
  getGroupRank,
  getInventory,
  getLevelCard,
  getMemberProfileCard,
  getStoreMenu,
  getTop10Leaderboard,
  getWallet,
  getXpCard,
  giftStoreItem,
  openMysteryBox,
  playDice,
  playGuess,
  resolveEconomyScope,
  sellStoreItem,
  transferMoney,
} from "../services/economy.ts";
import {
  buildWantedPosterData,
  ELITE_BRAND,
  getGroupRadarReport,
  getLegendsLeaderboard,
  getMemberProfileData,
  handleAuctionCommand,
  handleBattleCommand,
  handleMafiaCommand,
  handlePersonalityCommand,
  handleScenarioCommand,
  handleTreasureCommand,
} from "../services/groupElite.ts";
import { clearRateLimitBucketsForTest } from "../services/rateLimit.ts";
import {
  extractFirstUrl,
  validateInstagramUrl,
  validateTiktokUrl,
} from "../services/socialDownloader.ts";
import {
  buildSpotifyTextFallback,
  extractSpotifyTrackUrl,
  searchSpotifyApi,
  SPOTIFY_BRAND_NAME,
} from "../services/spotify.ts";
import {
  commitQuotaConsumption,
  getEffectiveSettings,
  getUserQuotaSnapshot,
  isTelegramOwnerPhone,
  isWhatsappOwnerPhone,
  preCheckQuotaAndAbuse,
} from "../services/subscription.ts";
import {
  getAudioStickerMaxDurationSeconds,
  getStickerMaxDurationSeconds,
  isStickerOwner,
  STICKER_MAX_SECONDS_OWNER,
  STICKER_MAX_SECONDS_USER,
  validateAudioStickerDuration,
  validateStickerDuration,
} from "../services/sticker.ts";
import { getTelegramStatus } from "../services/telegram.ts";
import { broadcastTextToConnectedGroups, getActiveSocketsCount, joinWhatsappGroupByInvite } from "../services/whatsapp.ts";
import { buildViewOnceNoReplyMessage } from "../services/viewOnce.ts";
import { formatCairoDateTime, getCairoDateString } from "../time.ts";
import {
  getAllCommandDefinitions,
  resolveCommandDefinition,
  syncCommandsToDatabase,
} from "./catalog.ts";
import { evaluateSafeMath } from "./math.ts";

export interface CommandContext {
  userId: string;
  sessionId?: string | null;
  text: string;
  quotedText?: string;
  senderPhone?: string;
  senderJid?: string;
  senderName?: string;
  mentionedJids?: string[];
  groupParticipants?: string[];
  groupAdminJids?: string[];
  groupParticipantCount?: number;
  chatJid?: string;
  isGroup?: boolean;
  isGroupAdmin?: boolean;
  isBotGroupAdmin?: boolean;
  isFromMe?: boolean;
  hasMedia?: boolean;
  mediaType?: "image" | "video" | "audio" | "sticker";
  mediaDurationSeconds?: number | null;
  channel: "whatsapp" | "telegram" | "web";
  nowMs?: number;
  skipRateWindow?: boolean;
}

export interface CommandResult {
  handled: boolean;
  allowed: boolean;
  commandName: string | null;
  costType: "none" | "command" | "image" | "video";
  reply: string;
  mentionedJids?: string[];
  kickTargetJid?: string;
  groupAdminAction?: "promote" | "demote" | "demote_all";
  profilePhotoTargetJid?: string;
  whatsappAction?: {
    type:
      | "tagall"
      | "remove"
      | "promote"
      | "demote"
      | "lock"
      | "unlock"
      | "subject"
      | "description"
      | "invite"
      | "brand"
       | "anti_delete";
    targetJids?: string[];
    text?: string;
    description?: string;
    firstMessage?: string;
    secondMessage?: string;
  };
  quotaSnapshot?: ReturnType<typeof getUserQuotaSnapshot>;
}

const ADHKAR_MORNING = [
  "أصبحنا وأصبح الملك لله والحمد لله، لا إله إلا الله وحده لا شريك له، له الملك وله الحمد وهو على كل شيء قدير.",
  "اللهم بك أصبحنا وبك أمسينا وبك نحيا وبك نموت وإليك النشور.",
  "رضيت بالله رباً وبالإسلام ديناً وبمحمد ﷺ نبياً ورسولاً (ثلاثاً).",
];

const ADHKAR_EVENING = [
  "أمسينا وأمسى الملك لله والحمد لله، لا إله إلا الله وحده لا شريك له.",
  "أعوذ بكلمات الله التامات من شر ما خلق (ثلاثاً).",
  "اللهم إني أسألك العفو والعافية في الدنيا والآخرة.",
];

const JOKES = [
  "مرة واحد فتح مطعم في القطب الشمالي، سمّاه: وجبة سريعة التجميد!",
  "مبرمج دخل ينام فكتب على السرير: while(tired) sleep();",
  "مرة سألوا كسول: إيه أصعب حاجة في اليوم؟ قالهم: إنك تلاقي حجة مقنعة تكمّل بيها نوم!",
];

const WISDOMS = [
  "الانضباط اليومي يصنع نتائج لا تصنعها الاندفاعات المؤقتة.",
  "لا تقس بدايتك بموسم حصاد غيرك، ركّز على إتقان خطوتك التالية.",
  "قليل دائم منضبط خير من كثير منقطع.",
];

const RIDDLES: Array<[string, string]> = [
  ["ما هو الشيء الذي يكتب ولا يقرأ؟", "القلم"],
  ["ما هو الشيء الذي كلما أخذت منه كبر؟", "الحفرة"],
  ["ما هو الشيء الذي له أسنان ولا يعض؟", "المشط"],
];

type PendingQuiz = {
  question: string;
  options: string[];
  correct: number;
  explanation: string;
  createdAt: number;
};

const PENDING_QUIZZES = new Map<string, PendingQuiz>();

const QUIZ_QUESTIONS: PendingQuiz[] = [
  { question: "ما هو أكبر كوكب في المجموعة الشمسية؟", options: ["زحل", "المريخ", "المشتري", "نبتون"], correct: 2, explanation: "المشتري هو أكبر كواكب المجموعة الشمسية.", createdAt: 0 },
  { question: "ما عاصمة اليابان؟", options: ["كيوتو", "أوساكا", "طوكيو", "هيروشيما"], correct: 2, explanation: "طوكيو هي عاصمة اليابان.", createdAt: 0 },
  { question: "ما الرمز الكيميائي للذهب؟", options: ["Ag", "Au", "Fe", "Cu"], correct: 1, explanation: "Au هو الرمز الكيميائي للذهب.", createdAt: 0 },
  { question: "كم عدد لاعبي فريق كرة القدم داخل الملعب؟", options: ["9", "10", "11", "12"], correct: 2, explanation: "الفريق الواحد يلعب بـ 11 لاعباً داخل الملعب.", createdAt: 0 },
  { question: "من هو صاحب مذكرة الموت في أنمي Death Note؟", options: ["L", "Ryuk", "Light Yagami", "Near"], correct: 2, explanation: "لايت ياجامي هو من عثر على مذكرة الموت واستخدمها.", createdAt: 0 },
  { question: "كم عدد ألوان قوس قزح الأساسية؟", options: ["5", "6", "7", "8"], correct: 2, explanation: "الألوان المتعارف عليها لقوس قزح سبعة.", createdAt: 0 },
];

const GROUP_RAID_OWNER_NUMBERS = new Set(["201140554100", "201123785198"]);
const GROUP_RAID_DAILY_LIMIT_USER = 1;
const GROUP_RAID_DAILY_LIMIT_OWNER = 500;
const GROUP_RAID_DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), "data");
const GROUP_RAID_USAGE_FILE = path.join(GROUP_RAID_DATA_DIR, "usage.json");

function getGroupRaidTodayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function normalizeGroupRaidPhone(input: unknown): string {
  return String(input || "").split("@")[0].split(":")[0].replace(/\D/g, "");
}

function checkAndConsumeGroupRaidQuota(
  senderId: unknown,
  nowMs: number,
): { allowed: boolean; current: number; limit: number; isOwner: boolean } {
  const key = normalizeGroupRaidPhone(senderId) || String(senderId || "");
  const isOwner = GROUP_RAID_OWNER_NUMBERS.has(key);
  const limit = isOwner ? GROUP_RAID_DAILY_LIMIT_OWNER : GROUP_RAID_DAILY_LIMIT_USER;
  const today = getGroupRaidTodayKey(nowMs);

  let store: { date: string; users: Record<string, number> } = { date: today, users: {} };
  try {
    if (fs.existsSync(GROUP_RAID_USAGE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(GROUP_RAID_USAGE_FILE, "utf8")) as {
        date?: string;
        users?: Record<string, number>;
      };
      if (parsed && parsed.date === today && parsed.users && typeof parsed.users === "object") {
        store = { date: today, users: parsed.users };
      }
    }
    const current = Number(store.users[key] ?? 0);
    if (current >= limit) {
      return { allowed: false, current, limit, isOwner };
    }
    const next = current + 1;
    store.users[key] = next;
    fs.mkdirSync(GROUP_RAID_DATA_DIR, { recursive: true });
    fs.writeFileSync(GROUP_RAID_USAGE_FILE, JSON.stringify(store, null, 2));
    return { allowed: true, current: next, limit, isOwner };
  } catch {
    return { allowed: true, current: 1, limit, isOwner };
  }
}

function extractGroupInviteCode(input: string): string | null {
  const match = input.match(/chat\.whatsapp\.com\/([A-Za-z0-9]+)/);
  return match?.[1] ?? null;
}

const DEFAULT_LOCAL_PAYLOAD_BYTES = 100_000;
const MAX_LOCAL_PAYLOAD_BYTES = 5 * 1024 * 1024;

function createLocalPayloadBenchmark(targetBytes: number): {
  actualBytes: number;
  elapsedMs: number;
  sha256: string;
  preview: string;
} {
  const safeBytes = Math.min(
    Math.max(Math.floor(Number(targetBytes) || DEFAULT_LOCAL_PAYLOAD_BYTES), 1),
    MAX_LOCAL_PAYLOAD_BYTES,
  );
  const start = performance.now();
  const unit = "LOCAL_BOT_TEST_PAYLOAD_";
  const repeated = unit.repeat(Math.ceil(safeBytes / unit.length));
  const payload = Buffer.from(repeated, "utf8").subarray(0, safeBytes).toString("utf8");
  const elapsedMs = performance.now() - start;
  const actualBytes = Buffer.byteLength(payload, "utf8");
  const sha256Hex = crypto.createHash("sha256").update(payload).digest("hex");
  return {
    actualBytes,
    elapsedMs: Number(elapsedMs.toFixed(3)),
    sha256: sha256Hex,
    preview: payload.slice(0, 80) + (payload.length > 80 ? "..." : ""),
  };
}

const SHOP_ITEMS = [
  { name: "سيف حديدي", price: 120, bonus: "هجوم +15" },
  { name: "سيف دمشقي", price: 280, bonus: "هجوم +35" },
  { name: "درع فولاذي", price: 200, bonus: "دفاع +25" },
  { name: "درع ملكي", price: 450, bonus: "دفاع +60" },
  { name: "جرعة طاقة", price: 60, bonus: "استعادة 50 HP" },
];

function getOrCreateRpgPlayer(user: UserRow) {
  const db = getDb();
  let row = db.prepare("SELECT * FROM rpg_players WHERE user_id = ?").get(user.id) as
    | {
        user_id: string;
        hero_name: string;
        hero_class: string;
        level: number;
        xp: number;
        hp: number;
        max_hp: number;
        gold: number;
        ore: number;
        fish: number;
        wood: number;
        weapon: string;
        armor: string;
        companion: string | null;
        clan: string | null;
        inventory_json: string;
        last_daily_at: number | null;
        last_weekly_at: number | null;
        wins: number;
      }
    | undefined;
  if (!row) {
    const now = Date.now();
    db.prepare(
      "INSERT INTO rpg_players (user_id, hero_name, updated_at) VALUES (?, ?, ?)",
    ).run(user.id, user.display_name, now);
    row = db.prepare("SELECT * FROM rpg_players WHERE user_id = ?").get(user.id) as typeof row;
  }
  return row!;
}

function addGameScore(userId: string, points: number, win: boolean): number {
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `INSERT INTO game_scores (user_id, points, wins, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET points = points + excluded.points, wins = wins + excluded.wins, updated_at = excluded.updated_at`,
  ).run(userId, points, win ? 1 : 0, now);
  const row = db.prepare("SELECT points FROM game_scores WHERE user_id = ?").get(userId) as {
    points: number;
  };
  return row.points;
}

function buildMenuReply(
  categoryFilter?: string,
  meta?: {
    userDisplay?: string;
    senderPhone?: string;
    nowMs?: number;
  },
): string {
  const all = getAllCommandDefinitions();
  const nowMs = meta?.nowMs ?? Date.now();

  if (!categoryFilter) {
    const byCategory = new Map<string, number>();
    for (const c of all) {
      byCategory.set(c.category, (byCategory.get(c.category) ?? 0) + 1);
    }

    const mem = process.memoryUsage();
    const totalMemGb = (os.totalmem() / 1024 / 1024 / 1024).toFixed(2);
    const usedMemGb = ((os.totalmem() - os.freemem()) / 1024 / 1024 / 1024).toFixed(2);
    const uptimeSec = Math.floor(process.uptime());
    const upMin = Math.floor(uptimeSec / 60);
    const upSec = uptimeSec % 60;
    const who = String(meta?.userDisplay || "").trim() || "مستخدم";
    const cairoDt = new Date(nowMs);
    const dayName = new Intl.DateTimeFormat("ar-EG", {
      weekday: "long",
      timeZone: "Africa/Cairo",
    }).format(cairoDt);

    return [
      `【 👑 *${BRAND_NAME}* 👑 】`,
      "┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄",
      "🔒 الأوامر متاحة حسب الصلاحيات",
      "ℹ️ .مساعدة للدليل — .menu <رقم القسم>",
      "┌────────────────────",
      "│ ╶ البادئة : .",
      `│ 👤 المستخدم : ${who}`,
      `│ 🕒 التوقيت : ${formatCairoDateTime(nowMs)}`,
      `│ 📆 اليوم : ${dayName}`,
      `│ 📦 الأوامر : ${all.length}`,
      `│ 💾 الرام : ${usedMemGb} جيجا / ${totalMemGb} جيجا (RSS ${(mem.rss / 1024 / 1024).toFixed(0)} MB)`,
      `│ ⏳ وقت التشغيل : ${upMin}م ${upSec}ث`,
      `│ 🖥️ المنصة : ${os.platform()} (${os.arch()})`,
      "└────────────────────",
      `👑 *أقسام ${BRAND_NAME}*`,
      ...[...byCategory.entries()].map(([cat, count]) => `• ${cat} (${count})`),
      "┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄",
      "⚡ أبرز الأوامر: .تطير-جروبات | .حصتي | .vip | .ai",
      "🔽 اكتب .menu <رقم القسم> لعرض أوامر القسم المطلوب",
    ].join("\n");
  }

  const sectionNumber = Number(String(categoryFilter).trim());
  const categories = [...new Set(all.map((command) => command.category))];
  if (!Number.isInteger(sectionNumber) || sectionNumber < 1 || sectionNumber > categories.length) {
    return `⚠️ رقم القسم غير صحيح. الأقسام المتاحة من 1 إلى ${categories.length}. اكتب .اوامر لعرض القائمة.`;
  }
  const selectedCategory = categories[sectionNumber - 1];
  const matched = all.filter((command) => command.category === selectedCategory);
  if (matched.length === 0) {
    return "⚠️ لم يتم العثور على هذا القسم. اكتب .menu لعرض جميع الأقسام.";
  }
  const catName = matched[0].category;
  return [
    `📂 ${catName}`,
    "───────────────",
    ...matched.map((c) => `• .${c.name} — ${c.description}`),
  ].join("\n");
}

function normalizeCommandForSimilarity(value: string): string {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\\u064B-\\u065F\\u0670\\u0640]/g, "")
    .replace(/[\\s_.-]+/g, "")
    .trim();
}

function commandEditDistance(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function suggestClosestCommand(token: string): { name: string; similarity: number } | null {
  const input = normalizeCommandForSimilarity(token);
  if (input.length < 3) return null;

  let best: { name: string; similarity: number } | null = null;
  const seen = new Set<string>();
  for (const command of getAllCommandDefinitions()) {
    for (const candidate of [command.name, ...command.aliases]) {
      const normalized = normalizeCommandForSimilarity(candidate);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      const distance = commandEditDistance(input, normalized);
      const similarity = Math.max(0, Math.round((1 - distance / Math.max(input.length, normalized.length)) * 100));
      if (!best || similarity > best.similarity) best = { name: command.name, similarity };
    }
  }
  return best && best.similarity >= 48 ? best : null;
}

export async function executeBotCommand(ctx: CommandContext): Promise<CommandResult> {
  syncCommandsToDatabase();
  const nowMs = ctx.nowMs ?? Date.now();
  const commandStartedAt = performance.now();
  const rawText = ctx.text.trim();
  if (!rawText.startsWith(".")) {
    return { handled: false, allowed: true, commandName: null, costType: "none", reply: "" };
  }

  const withoutDot = rawText.slice(1).trim();
  const firstSpace = withoutDot.search(/\s/);
  const token = (firstSpace === -1 ? withoutDot : withoutDot.slice(0, firstSpace)).trim();
  const argsText = (firstSpace === -1 ? "" : withoutDot.slice(firstSpace + 1)).trim();

  if (!token) {
    return {
      handled: true,
      allowed: true,
      commandName: "menu",
      costType: "none",
      reply: buildMenuReply(undefined, {
        userDisplay: ctx.senderName,
        senderPhone: ctx.senderPhone,
        nowMs,
      }),
    };
  }

  const lowerToken = token.toLowerCase();
  if (lowerToken === "تطير-جروبات" || lowerToken === "تطير_جروبات") {
    const sender = ctx.senderPhone || ctx.senderJid || ctx.userId;
    const quota = checkAndConsumeGroupRaidQuota(sender, nowMs);
    if (!quota.allowed) {
      return {
        handled: true,
        allowed: false,
        commandName: "تطير  const def = resolveCommandDefinition(token);
  if (!def) {
    const suggestion = suggestClosestCommand(token);
    return {
      handled: true,
      allowed: false,
      commandName: token,
      costType: "none",
      reply: suggestion
        ? [
            `❌ الأمر ".${token}" غير صحيح.`,
            "",
            `💡 هل تقصد الأمر ".${suggestion.name}"؟`,
            `📊 نسبة التشابه: ${suggestion.similarity}%`,
            "",
            `اكتب .${suggestion.name} لاستخدامه، أو اكتب .menu لعرض جميع الأوامر.`,
          ].join("\\n")
        : `❓ الأمر ".${token}" غير معروف.\\nاكتب .menu أو .اوامر لعرض قائمة الأوامر المتاحة.`,
    };
  });
    if (!inviteCode) {
      return {
        handled: true,
        allowed: false,
        commandName: "تطير-جروبات",
        costType: "none",
        reply: "صيغة الرابط غير صحيحة. أرسل رابط دعوة واتساب صالح.",
        quotaSnapshot: getUserQuotaSnapshot(ctx.userId, nowMs),
      };
    }

    let joinStatus = "لم يتم الانضمام تلقائياً (لا توجد جلسة متصلة)";
    if (ctx.channel === "whatsapp" && ctx.sessionId) {
      const joined = await joinWhatsappGroupByInvite(ctx.sessionId, argsText);
      joinStatus = joined.ok
        ? `تم قبول الدعوة (${joined.groupJid || "تم الانضمام"})`
        : `تعذر الانضمام: ${joined.error || "خطأ غير معروف"}`;
    }

    return {
      handled: true,
      allowed: true,
      commandName: "تطير-جروبات",
      costType: "none",
      reply: [
        `⚡ تم تسجيل أمر تطير الجروبات للكود ${inviteCode}`,
        `📊 استخدامك اليوم: ${quota.current}/${quota.limit}`,
        `🔗 حالة الدعوة: ${joinStatus}`,
      ].join("\n"),
      quotaSnapshot: getUserQuotaSnapshot(ctx.userId, nowMs),
    };
  }

  if (["menu", "اوامر", "help", "قائمة"].includes(lowerToken)) {
    return {
      handled: true,
      allowed: true,
      commandName: "menu",
      costType: "none",
      reply: buildMenuReply(argsText || undefined, {
        userDisplay: ctx.senderName,
        senderPhone: ctx.senderPhone,
        nowMs,
      }),
    };
  }

  const def = resolveCommandDefinition(token);
  if (!def) {
    return {
      handled: true,
      allowed: false,
      commandName: token,
      costType: "none",
      reply: `❓ الأمر ".${token}" غير معروف.\nاكتب .menu أو .اوامر لعرض قائمة الأوامر المتاحة.`,
    };
  }

  const db = getDb();
  const cmdRow = db
    .prepare("SELECT is_enabled FROM command_registry WHERE name = ?")
    .get(def.name) as { is_enabled: number } | undefined;
  if (cmdRow && cmdRow.is_enabled === 0) {
    return {
      handled: true,
      allowed: false,
      commandName: def.name,
      costType: def.costType,
      reply: `⏸️ الأمر ".${def.name}" متوقف مؤقتاً من لوحة إدارة المطور.`,
    };
  }

  const isOwnerSender =
    isWhatsappOwnerPhone(ctx.senderPhone) || isTelegramOwnerPhone(ctx.senderPhone);

  const preCheck = preCheckQuotaAndAbuse(ctx.userId, def.costType, nowMs, {
    isOwner: isOwnerSender,
  });
  if (!preCheck.ok) {
    return {
      handled: true,
      allowed: false,
      commandName: def.name,
      costType: def.costType,
      reply: preCheck.message,
      quotaSnapshot: getUserQuotaSnapshot(ctx.userId, nowMs),
    };
  }

  const user = preCheck.user;
  const isUnlimitedOwner =
    isOwnerSender ||
    user.role === "owner" ||
    isWhatsappOwnerPhone(user.phone) ||
    isTelegramOwnerPhone(user.phone);
  const hasOwnerPrivilege =
    isUnlimitedOwner || (ctx.channel !== "whatsapp" && user.role === "admin");
  if (ctx.channel === "whatsapp" && ctx.isGroup && ctx.chatJid && !hasOwnerPrivilege) {
    const groupLock = db
      .prepare("SELECT is_locked FROM group_settings WHERE group_jid = ?")
      .get(ctx.chatJid) as { is_locked: number } | undefined;
    if (groupLock?.is_locked) {
      return {
        handled: true,
        allowed: false,
        commandName: def.name,
        costType: "none",
        reply: "🔇 البوت متوقف في هذه المجموعة بأمر المالك.",
      };
    }
  }
  if (def.requiresOwner && !hasOwnerPrivilege) {
    return {
      handled: true,
      allowed: false,
      commandName: def.name,
      costType: "none",
      reply: "⛔ هذا الأمر مخصص لمطوري المنصة فقط.",
    };
  }

  if (
    def.requiresGroupAdmin &&
    ctx.isGroup &&
    !ctx.isGroupAdmin &&
    user.role === "client" &&
    !isUnlimitedOwner
  ) {
    return {
      handled: true,
      allowed: false,
      commandName: def.name,
      costType: "none",
      reply: "⚠️ هذا الأمر يتطلب صلاحية مشرف داخل المجموعة.",
    };
  }

  let reply = "";
  let replyMentions: string[] | undefined;
  let kickTargetJid: string | undefined;
  let groupAdminAction: "promote" | "demote" | "demote_all" | undefined;
  let profilePhotoTargetJid: string | undefined;
  let whatsappAction: CommandResult["whatsappAction"];
  let chargeQuota = true;
  let commandAllowed = true;
  const settings = getEffectiveSettings();
  const ecoScope = resolveEconomyScope({
    userId: user.id,
    chatJid: ctx.chatJid,
    isGroup: ctx.isGroup,
    senderJid: ctx.senderJid,
    senderPhone: ctx.senderPhone || user.phone || undefined,
    senderName: ctx.senderName || (!ctx.isGroup ? user.display_name : undefined),
    mentionedJids: ctx.mentionedJids,
    nowMs,
  });

  switch (def.name) {
    case "منشن": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أمر .منشن يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⚠️ لازم يكون البوت مشرفًا لاستخدام المنشن الجماعي.";
        break;
      }
      const targets = [
        ...new Set((ctx.groupParticipants || []).filter((jid) => jid && jid !== ctx.senderJid)),
      ];
      if (!targets.length) {
        reply = "ℹ️ مفيش أعضاء متاحين لمنشنهم.";
        break;
      }
      whatsappAction = { type: "tagall", targetJids: targets, text: argsText || "منشن جماعي" };
      reply = "⏳ جاري عمل منشن لأعضاء المجموعة...";
      break;
    }
    case "حذر":
    case "انذار":
    case "انذارات":
    case "ازالة_انذار":
    case "الغا_التحذيرات":
    case "المتحذرين": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup || !ctx.chatJid) {
        commandAllowed = false; reply = "⚠️ أوامر التحذيرات تعمل داخل جروبات واتساب فقط."; break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false; reply = "⛔ لازم تكون مشرفًا في الجروب لاستخدام أوامر التحذيرات."; break;
      }
      const participants = (ctx.groupParticipants || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      const textTargetDigits = argsText.match(/(?:^|\s)@?(\d{8,15})(?:\s|$)/)?.[1];
      const target = (ctx.mentionedJids?.[0] || (textTargetDigits
        ? participants.find((jid) => jid.split("@")[0].split(":")[0].endsWith(textTargetDigits))
        : undefined))?.replace(/:\d+(?=@)/, "");
      if (def.name === "المتحذرين") {
        const rows = db.prepare("SELECT member_jid, count FROM group_warnings WHERE group_jid = ? AND count > 0 ORDER BY count DESC").all(ctx.chatJid) as Array<{member_jid:string;count:number}>;
        replyMentions = rows.map((row) => row.member_jid);
        reply = rows.length ? "⚠️ *أعضاء عليهم تحذيرات:*\\n" + rows.map((row) => `• @${row.member_jid.split("@")[0]} — ${row.count}/3`).join("\\n") : "✅ لا توجد تحذيرات مسجلة في المجموعة.";
        break;
      }
      if (def.name === "الغا_التحذيرات") {
        db.prepare("DELETE FROM group_warnings WHERE group_jid = ?").run(ctx.chatJid);
        reply = "✅ تم مسح جميع تحذيرات المجموعة.";
        break;
      }
      if (!target || !participants.includes(target)) {
        commandAllowed = false;
        reply = `⚠️ منشن عضوًا موجودًا في المجموعة. مثال: .${def.name} @العضو`;
        break;
      }
      const targetJid = target;
      if (def.name === "حذر" || def.name === "انذار") {
        const row = db.prepare(`INSERT INTO group_warnings (group_jid, member_jid, count, last_reason, updated_at)
          VALUES (?, ?, 1, ?, ?)
          ON CONFLICT(group_jid, member_jid) DO UPDATE SET count = MIN(group_warnings.count + 1, 3), last_reason = excluded.last_reason, updated_at = excluded.updated_at
          RETURNING count`).get(ctx.chatJid, targetJid, argsText || null, nowMs) as {count:number};
        replyMentions = [targetJid];
        reply = `⚠️ تم تسجيل تحذير لـ @${targetJid.split("@")[0]}. العدد: *${row.count}/3*.`;
        if (row.count === 3) { kickTargetJid = targetJid; reply += "\\n🚫 وصل إلى 3 تحذيرات وسيتم تنفيذ الطرد."; }
        break;
      }
      if (def.name === "انذارات") {
        const row = db.prepare("SELECT count FROM group_warnings WHERE group_jid = ? AND member_jid = ?").get(ctx.chatJid, targetJid) as {count:number}|undefined;
        replyMentions = [targetJid];
        reply = row ? `⚠️ @${targetJid.split("@")[0]} عليه *${row.count}/3* تحذيرات في المجموعة.` : `✅ @${targetJid.split("@")[0]} ليس عليه أي تحذيرات مسجلة.`;
        break;
      }
      if (def.name === "ازالة_انذار") {
        const row = db.prepare("SELECT count FROM group_warnings WHERE group_jid = ? AND member_jid = ?").get(ctx.chatJid, targetJid) as {count:number}|undefined;
        if (!row || row.count <= 0) { commandAllowed = false; reply = "ℹ️ العضو ده مفيش عليه إنذارات لإزالتها."; break; }
        const next = row.count - 1;
        if (!next) db.prepare("DELETE FROM group_warnings WHERE group_jid = ? AND member_jid = ?").run(ctx.chatJid, targetJid);
        else db.prepare("UPDATE group_warnings SET count = ?, updated_at = ? WHERE group_jid = ? AND member_jid = ?").run(next, nowMs, ctx.chatJid, targetJid);
        replyMentions = [targetJid]; reply = `✅ تم حذف إنذار واحد عن @${targetJid.split("@")[0]}. المتبقي: *${next}/3*.`; break;
      }
    }
    case "رفع":
    case "رفع-مشرف":
    case "تنزيل":
    case "نزل-مشرف": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ الأمر يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin || !ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ يجب أن تكون أنت والبوت مشرفين في المجموعة.";
        break;
      }
      const target = ctx.mentionedJids?.[0]?.replace(/:\d+(?=@)/, "");
      if (
        !target ||
        !(ctx.groupParticipants || []).some((jid) => jid.replace(/:\d+(?=@)/, "") === target)
      ) {
        commandAllowed = false;
        reply = "⚠️ منشن العضو أو رد على رسالته.";
        break;
      }
      if (target === (ctx.senderJid || "").replace(/:\d+(?=@)/, "")) {
        commandAllowed = false;
        reply = "⚠️ لا يمكنك تغيير رتبتك بنفسك.";
        break;
      }
      whatsappAction = {
        type: def.name === "رفع" || def.name === "رفع-مشرف" ? "promote" : "demote",
        targetJids: [target],
      };
      replyMentions = [target];
      reply = "⏳ جاري تحديث رتبة العضو...";
      break;
    }
    case "قفل":
    case "فتح": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ الأمر يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin || !ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ يجب أن تكون أنت والبوت مشرفين في المجموعة.";
        break;
      }
      whatsappAction = { type: def.name === "قفل" ? "lock" : "unlock" };
      reply = "⏳ جاري تحديث إعدادات المجموعة...";
      break;
    }
    case "رابط_الجروب": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ الأمر يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص لمشرفي المجموعة.";
        break;
      }
      whatsappAction = { type: "invite" };
      reply = "⏳ جاري استخراج رابط الدعوة...";
      break;
    }
    case "تغيير_الاسم":
    case "تغيير_الوصف": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ الأمر يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin || !ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ يجب أن تكون أنت والبوت مشرفين في المجموعة.";
        break;
      }
      if (!argsText) {
        commandAllowed = false;
        reply =
          def.name === "تغيير_الاسم"
            ? "اكتب الاسم الجديد بعد الأمر."
            : "اكتب الوصف الجديد بعد الأمر.";
        break;
      }
      whatsappAction = {
        type: def.name === "تغيير_الاسم" ? "subject" : "description",
        text: argsText.slice(0, def.name === "تغيير_الاسم" ? 25 : 2048),
      };
      reply = "⏳ جاري تحديث بيانات المجموعة...";
      break;
    }
    case "استرجاع": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup || !ctx.chatJid) {
        commandAllowed = false;
        reply = "⚠️ استخدم أمر .استرجاع داخل جروب واتساب.";
        break;
      }
      const mode = argsText.trim() || "تشغيل";
      if (!/^(تشغيل|ايقاف|إيقاف|off|حالة|status)$/i.test(mode)) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام: .استرجاع أو .استرجاع حالة أو .استرجاع ايقاف";
        break;
      }
      if (!ctx.senderJid) {
        commandAllowed = false;
        reply = "❌ مقدرتش أحدد حسابك على واتساب.";
        break;
      }
      whatsappAction = { type: "anti_delete", text: mode };
      reply = "⏳ جاري تحديث إعداد استرجاع الرسائل المحذوفة...";
      break;
    }
    case "اسرق_الحالة": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp") {
        commandAllowed = false;
        reply = "⚠️ أمر .اسرق متاح من واتساب فقط.";
      } else {
        reply = "⏳ جاري حفظ الحالة...";
      }
      break;
    }
    case "تعاله": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp") {
        commandAllowed = false;
        reply = "⚠️ الأمر .تعاله متاح من واتساب فقط.";
        break;
      }
      profilePhotoTargetJid = ctx.mentionedJids?.[0] || "";
      if (!profilePhotoTargetJid) {
        commandAllowed = false;
        reply = "📸 منشن العضو أو اعمل رد على رسالته باستخدام .تعاله.";
      } else {
        reply = "⏳ بدور على صورة البروفايل...";
      }
      break;
    }
    case "menu":
      chargeQuota = false;
      reply = buildMenuReply(argsText || undefined, {
        userDisplay: ctx.senderName,
        senderPhone: ctx.senderPhone,
        nowMs,
      });
      break;
    case "حصتي":
      chargeQuota = false;
      reply = getUserQuotaSnapshot(user.id, nowMs, undefined, isUnlimitedOwner).formattedMessage;
      break;
    case "vip":
      chargeQuota = false;
      reply = buildVipInfoMessage({
        priceEgp: settings.vipPriceEgp,
        durationDays: settings.vipDurationDays,
        maxSessions: settings.vipMaxWhatsappSessions,
        vodafoneCashNumber: settings.vodafoneCashNumber,
      });
      break;
    case "status":
    case "فحص_السرعة": {
      chargeQuota = false;
      const latencyMs = Math.max(0, Math.round(performance.now() - commandStartedAt));
      const uptimeSeconds = Math.floor(process.uptime());
      const uptime = uptimeSeconds >= 3600
        ? `${Math.floor(uptimeSeconds / 3600)}س ${Math.floor((uptimeSeconds % 3600) / 60)}د`
        : uptimeSeconds >= 60
          ? `${Math.floor(uptimeSeconds / 60)}د ${uptimeSeconds % 60}ث`
          : `${uptimeSeconds}ث`;
      reply = [
        `⚡ *${BRAND_NAME} — فحص الاتصال*`,
        `📡 زمن الاستجابة: ${latencyMs} ms`,
        `⏳ مدة تشغيل الخدمة: ${uptime}`,
        `🕒 توقيت القاهرة: ${formatCairoDateTime(nowMs)}`,
        `💎 باقتك: ${user.plan === "vip" ? "VIP" : "مجانية"}`,
      ].join("\n");
      break;
    }
    case "معلومات_البوت":
      chargeQuota = false;
      reply = [
        `🤖 ${BRAND_NAME}`,
        "👑 من تعديل وتطوير: يوسف بيه & معتز بيه",
        `📦 إجمالي الأوامر المسجلة: ${getAllCommandDefinitions().length} أمر`,
        `💳 فودافون كاش الرسمي: ${settings.vodafoneCashNumber}`,
      ].join("\n");
      break;
    case "ربط_واتساب":
      chargeQuota = false;
      reply =
        "🔗 يمكنك ربط بوت واتساب من لوحة الموقع أو عبر بوت تيليجرام بطريقتين:\n1) كود الربط (Pairing Code) بإدخال رقمك مع كود الدولة\n2) مسح QR Code\nللمساعدة في المزايا الأعلى اكتب .vip";
      break;
    case "تنصيب":
      chargeQuota = false;
      reply =
        ctx.channel === "whatsapp"
          ? "🔗 استخدم .تنصيب من المحادثة الخاصة مع البوت لبدء ربط نسخة واتساب جديدة."
          : "🔗 أمر .تنصيب متاح من المحادثة الخاصة عبر واتساب فقط.";
      break;
    case "فحص_الاشتراك":
      chargeQuota = false;
      reply =
        user.plan === "vip"
          ? `👑 اشتراك VIP مفعل وينتهي في: ${formatCairoDateTime(user.vip_expires_at)}`
          : `🟢 أنت حالياً على الباقة المجانية (${settings.freeDailyCommandLimit} أمر يومياً). للترقية اكتب .vip`;
      break;
    case "حسابي": {
      chargeQuota = false;
      const snap = getUserQuotaSnapshot(user.id, nowMs);
      reply = [
        `👤 الاسم: ${user.display_name}`,
        `🆔 المعرف: ${user.id}`,
        `📱 الهاتف: ${formatPhoneDisplay(user.phone)}`,
        `💎 الباقة: ${user.plan === "vip" ? "VIP" : "مجانية"}`,
        `📲 الجلسات: ${snap.sessionsTotal} / ${snap.maxSessions}`,
      ].join("\n");
      break;
    }
    case "جلساتي": {
      chargeQuota = false;
      const rows = db
        .prepare(
          "SELECT label, status, link_method, connected_phone FROM whatsapp_sessions WHERE user_id = ?",
        )
        .all(user.id) as Array<
        Pick<WhatsappSessionRow, "label" | "status" | "link_method" | "connected_phone">
      >;
      reply =
        rows.length === 0
          ? "لا توجد جلسات واتساب مسجلة على حسابك."
          : rows
              .map(
                (s, i) =>
                  `${i + 1}. ${s.label} (${s.link_method === "pairing" ? "كود" : "QR"}) — ${formatPhoneDisplay(s.connected_phone)} [${s.status}]`,
              )
              .join("\n");
      break;
    }
    case "طلبات_الاشتراك": {
      chargeQuota = false;
      const orders = db
        .prepare(
          "SELECT order_code, amount_egp, status, created_at FROM payment_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 5",
        )
        .all(user.id) as Array<
        Pick<PaymentRequestRow, "order_code" | "amount_egp" | "status" | "created_at">
      >;
      reply =
        orders.length === 0
          ? "لا توجد طلبات اشتراك مسجلة على حسابك."
          : orders.map((o) => `• ${o.order_code} — ${o.amount_egp} EGP — ${o.status}`).join("\n");
      break;
    }
    case "دعم": {
      chargeQuota = false;
      if (!argsText) {
        reply = `🛠️ لفتح تذكرة دعم اكتب: .دعم <رسالتك>\n📞 رقم التواصل المباشر: ${settings.ownerContactPhone}`;
      } else {
        const tid = generateId("tkt");
        db.prepare(
          `INSERT INTO support_tickets (id, user_id, subject, message, priority, status, source, created_at, updated_at)
           VALUES (?, ?, 'طلب دعم من الأوامر', ?, ?, 'open', ?, ?, ?)`,
        ).run(
          tid,
          user.id,
          argsText.slice(0, 1200),
          user.plan === "vip" ? "vip" : "normal",
          ctx.channel,
          nowMs,
          nowMs,
        );
        reply = `✅ تم فتح تذكرة الدعم بنجاح (${tid}). أولوية حسابك: ${user.plan === "vip" ? "VIP عاجل" : "عادي"}.`;
      }
      break;
    }
    case "فودافون_كاش":
      chargeQuota = false;
      reply = `💳 رقم فودافون كاش الرسمي: ${settings.vodafoneCashNumber}\n💰 قيمة باقة VIP: ${settings.vipPriceEgp} ج.م لمدة ${settings.vipDurationDays} يومًا.`;
      break;
    case "روابط_المطورين":
      chargeQuota = false;
      reply = `👑 مطورو ${BRAND_NAME}:\n• يوسف بيه — ${settings.ownerContactPhone}\n• معتز بيه — فريق التطوير الرسمي`;
      break;
    case "تسجيل":
      chargeQuota = false;
      reply = [
        "╔══════════════════════════╗",
        "   ⚡ *تـــــســــجــيــــــل دخــــــووول* ⚡",
        "╚══════════════════════════╝",
        "",
        "🔥   يوسسف 𝑹𝑶𝑺𝑺𝑰 🔥",
        "🔥         𝑯𝑰𝑻𝑨𝑳𝑹         🔥",
      ].join("\n");
      break;
    case "المطور":
      chargeQuota = false;
      reply = [
        "👑 𝑹𝑶𝑺𝑺𝑰 & 𝑯𝑰𝑻𝑳𝑨𝑹 | 𝐃𝐄𝐕𝐄𝐋𝐎𝐏𝐄𝐑𝐒",
        "👑 المطور الأول: يوسف بيه — 01140554100",
        "⚜️ المطور الثاني: معتز بيه — 01123785198",
      ].join("\n");
      break;
    case "إشعاراتي": {
      chargeQuota = false;
      const list = db
        .prepare(
          "SELECT title, body FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 5",
        )
        .all(user.id) as Array<{ title: string; body: string }>;
      reply =
        list.length === 0
          ? "لا توجد إشعارات حالياً."
          : list.map((n) => `🔔 ${n.title}: ${n.body}`).join("\n");
      break;
    }
    case "سجل_اوامري": {
      chargeQuota = false;
      const snap = getUserQuotaSnapshot(user.id, nowMs);
      reply = `📊 استخدمت اليوم (${snap.quotaDateCairo}): ${snap.commandsUsed} أمر، ${snap.imagesUsed} صور، ${snap.videosUsed} فيديو.`;
      break;
    }
    case "مود_عام_تشغيل":
    case "مود_عام_ايقاف":
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      if (ctx.channel !== "whatsapp" || !ctx.sessionId) {
        reply = "ℹ️ نفّذ هذا الأمر من جلسة واتساب المرتبطة بالبوت.";
        break;
      }
      {
        const mode = def.name === "مود_عام_تشغيل" ? "public" : "private";
        db.prepare(
          "UPDATE session_settings SET bot_mode = ?, updated_at = ? WHERE session_id = ?",
        ).run(mode, nowMs, ctx.sessionId);
        reply = mode === "public"
          ? "🌐 تم تشغيل المود العام. البوت سيرد على جميع الأعضاء."
          : "🔒 تم إيقاف المود العام. البوت سيرد على المالك فقط.";
      }
      break;
    case "وضع_خاص":
    case "وضع_عام":
      chargeQuota = false;
      if (ctx.sessionId) {
        const mode = def.name === "وضع_خاص" ? "private" : "public";
        db.prepare(
          "UPDATE session_settings SET bot_mode = ?, updated_at = ? WHERE session_id = ?",
        ).run(mode, nowMs, ctx.sessionId);
        reply =
          mode === "private"
            ? "🔒 تم تفعيل الوضع الخاص لهذه الجلسة."
            : "🌐 تم تفعيل الوضع العام لهذه الجلسة.";
      } else {
        reply = "ℹ️ نفّذ هذا الأمر من جلسة واتساب لتغيير وضعها.";
      }
      break;
    case "سجل_الاخطاء": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      const rows = db
        .prepare(
          "SELECT level, source, message, created_at FROM system_logs WHERE level IN ('warn', 'error') ORDER BY created_at DESC LIMIT 8",
        )
        .all() as Array<{ level: string; source: string; message: string; created_at: number }>;
      reply = rows.length
        ? "🧾 *آخر تنبيهات وأخطاء السيرفر*\n" +
          rows
            .map(
              (r) =>
                `• [${r.level.toUpperCase()}] ${r.source}: ${r.message.slice(0, 180)} — ${formatCairoDateTime(r.created_at)}`,
            )
            .join("\n")
        : "✅ لا توجد أخطاء أو تحذيرات مسجلة حاليًا.";
      break;
    }
    case "معلومات_السيرفر": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      const mem = process.memoryUsage();
      const connected = (
        db
          .prepare("SELECT COUNT(*) AS c FROM whatsapp_sessions WHERE status = 'connected'")
          .get() as { c: number }
      ).c;
      const total = (db.prepare("SELECT COUNT(*) AS c FROM whatsapp_sessions").get() as { c: number })
        .c;
      const uptime = Math.floor(process.uptime());
      reply = [
        "🖥️ *معلومات السيرفر الفعلية*",
        `• Node.js: ${process.version}`,
        `• وقت التشغيل: ${Math.floor(uptime / 3600)}س ${Math.floor((uptime % 3600) / 60)}د`,
        `• الذاكرة المستخدمة: ${(mem.rss / 1024 / 1024).toFixed(1)} MB`,
        `• جلسات واتساب المتصلة: ${connected}/${total}`,
      ].join("\n");
      break;
    }
    case "نسخ_احتياطي": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      const usersCount = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
      const sessionsCount = (
        db.prepare("SELECT COUNT(*) AS c FROM whatsapp_sessions").get() as { c: number }
      ).c;
      const integrity = db.pragma("quick_check") as Array<{ quick_check?: string }>;
      const healthy = integrity.length > 0 && integrity.every((r) => r.quick_check === "ok");
      reply = `💾 حالة قاعدة البيانات: ${healthy ? "سليمة" : "تحتاج مراجعة"}\n👥 المستخدمون: ${usersCount}\n📱 جلسات واتساب المسجلة: ${sessionsCount}`;
      if (!healthy) commandAllowed = false;
      break;
    }
    case "متصلين": {
      chargeQuota = false;
      const rows = db
        .prepare("SELECT label, connected_phone, status FROM whatsapp_sessions ORDER BY connected_at DESC")
        .all() as Array<{ label: string; connected_phone: string | null; status: string }>;
      const connectedRows = rows.filter((row) => row.status === "connected");
      const liveSockets = getActiveSocketsCount();
      reply = [
        `🟢 *الجلسات المتصلة في ${BRAND_NAME}*`,
        `• جلسات بحالة Connected في قاعدة البيانات: ${connectedRows.length}`,
        `• اتصالات WhatsApp النشطة داخل الخدمة: ${liveSockets}`,
        `• إجمالي الجلسات المسجلة: ${rows.length}`,
        "",
        ...(rows.length
          ? rows.map((row, index) => `${index + 1}. ${row.label || "جلسة واتساب"} — ${row.connected_phone ? formatPhoneDisplay(row.connected_phone) : "بدون رقم"} (${row.status})`)
          : ["لا توجد جلسات مسجلة."]),
      ].join("\\n");
      break;
    }
    case "بوتات": {
      chargeQuota = false;
      const rows = db
        .prepare(
          "SELECT label, connected_phone, status, connected_at FROM whatsapp_sessions ORDER BY created_at DESC LIMIT 30",
        )
        .all() as Array<{
        label: string;
        connected_phone: string | null;
        status: string;
        connected_at: number | null;
      }>;
      reply = rows.length
        ? "🤖 *جلسات ROSSI & HITLAR المرتبطة*\n" +
          rows
            .map(
              (row, index) =>
                `${index + 1}. ${row.label || "جلسة واتساب"} — ${row.connected_phone ? formatPhoneDisplay(row.connected_phone) : "بدون رقم"} (${row.status})`,
            )
            .join("\n")
        : "لا توجد جلسات واتساب مسجلة حاليًا.";
      break;
    }
    case "انضم": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.sessionId) {
        commandAllowed = false;
        reply = "⚠️ أمر .انضم متاح من جلسة واتساب المتصلة فقط.";
        break;
      }
      if (!argsText) {
        commandAllowed = false;
        reply = "🔗 الاستخدام: .انضم <رابط دعوة الجروب>";
        break;
      }
      const joined = await joinWhatsappGroupByInvite(ctx.sessionId, argsText);
      reply = joined.ok
        ? `✅ تم قبول دعوة المجموعة بنجاح.\nمعرف المجموعة: ${joined.groupJid || "تم الانضمام"}`
        : `❌ تعذر الانضمام: ${joined.error || "خطأ غير معروف"}`;
      break;
    }
    case "اذاعة_جروبات": {
      chargeQuota = false;
      if (!argsText) {
        commandAllowed = false;
        reply = "📢 الاستخدام: .اذاعة_جروبات <نص الرسالة>";
        break;
      }
      const result = await broadcastTextToConnectedGroups(argsText);
      reply = result.groups
        ? `📢 *اكتملت إذاعة جروبات واتساب*\n• الجروبات: ${result.groups}\n• تم الإرسال: ${result.sent}\n• فشل: ${result.failed}`
        : "⚠️ لم يتم العثور على جروبات متاحة من جلسات واتساب المتصلة.";
      break;
    }
    case "حظر_جروب":
    case "فك_حظر_جروب": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup || !ctx.chatJid) {
        commandAllowed = false;
        reply = "⚠️ الأمر يعمل داخل جروب واتساب فقط.";
        break;
      }
      const shouldLock = def.name === "حظر_جروب";
      db.prepare(
        `INSERT INTO group_settings (group_jid, is_locked, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(group_jid) DO UPDATE SET
           is_locked = excluded.is_locked,
           updated_at = excluded.updated_at`,
      ).run(ctx.chatJid, shouldLock ? 1 : 0, nowMs);
      reply = shouldLock
        ? "🔇 تم تعطيل استجابة ROSSI & HITLAR في هذا الجروب لغير المالك."
        : "🔊 تم إعادة تفعيل ROSSI & HITLAR في هذا الجروب.";
      break;
    }
    case "سيرفر": {
      chargeQuota = false;
      const mem = process.memoryUsage();
      const totalMem = os.totalmem();
      const usedMem = totalMem - os.freemem();
      const uptimeSeconds = Math.floor(process.uptime());
      const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + " MB";
      reply = [
        "🖥️ *ROSSI & HITLAR — حالة السيرفر*",
        `• وقت التشغيل: ${Math.floor(uptimeSeconds / 86400)}ي ${Math.floor((uptimeSeconds % 86400) / 3600)}س ${Math.floor((uptimeSeconds % 3600) / 60)}د`,
        `• RSS: ${mb(mem.rss)} | Heap: ${mb(mem.heapUsed)} / ${mb(mem.heapTotal)}`,
        `• النظام: ${mb(usedMem)} / ${mb(totalMem)}`,
      ].join("\n");
      break;
    }
    case "كشف_امر": {
      chargeQuota = false;
      const query = argsText.trim().replace(/^\./, "").toLowerCase();
      if (!query) {
        reply = "🔎 الاستخدام: .كشف_امر <اسم الأمر أو الاختصار>";
        break;
      }
      const match = getAllCommandDefinitions().find(
        (item) =>
          item.name.toLowerCase() === query ||
          item.aliases.some((alias) => alias.toLowerCase() === query),
      );
      reply = match
        ? `🔎 .${match.name} — ${match.category}\n${match.description}`
        : `❌ لم أجد الأمر "${query}".`;
      break;
    }
    case "اضافه": {
      chargeQuota = false;
      const parts = argsText.split(/\s+/).filter(Boolean);
      const requestedPath = (parts[0] || "").replace(/\\/g, "/");
      const commandName = parts.slice(1).join(" ").trim();
      const codeText = String(ctx.quotedText || "").trim();
      const validPath = /^plugins\/[A-Za-z0-9_-]+(?:\.js)?$/.test(requestedPath);
      const validName = /^[A-Za-z0-9_\u0600-\u06FF-]{2,40}$/.test(commandName);
      if (!validPath || !validName) {
        commandAllowed = false;
        reply = "📝 الاستخدام: رد على رسالة الكود ثم اكتب .اضافه plugins/menu_rossi.js اسم_الأمر";
      } else if (!codeText) {
        commandAllowed = false;
        reply = "⚠️ لازم ترد على رسالة نصية فيها الكود أولاً، ثم تكتب الأمر والمسار واسم الأمر.";
      } else if (codeText.length > 20000) {
        commandAllowed = false;
        reply = "⚠️ حجم الكود أكبر من الحد المسموح (20 ألف حرف).";
      } else {
        db.exec("CREATE TABLE IF NOT EXISTS command_drafts (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, target_path TEXT NOT NULL, command_name TEXT NOT NULL, code_text TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL)");
        const draftId = crypto.randomUUID();
        db.prepare("INSERT INTO command_drafts (id, owner_user_id, target_path, command_name, code_text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(draftId, user.id, requestedPath, commandName, codeText, "pending", nowMs);
        reply = [
          "✅ تم حفظ الإضافة كمسودة للمراجعة.",
          `📁 المسار المطلوب: ${requestedPath}`,
          `🏷️ اسم الأمر: .${commandName}`,
          `🆔 رقم المسودة: ${draftId.slice(0, 8)}`,
          "⏳ الحالة: معلّقة — لم يتم إنشاء ملف أو تشغيل الكود أو تفعيل الأمر.",
        ].join("\n");
      }
      break;
    }
    case "ملخص_المنصة":
    case "اكثر_الاوامر":
    case "فحص_النظام":
    case "تقرير_الامان":
    case "المشتركين":
    case "الطلبات_المعلقة":
    case "حظر_حساب":
    case "فك_حظر_حساب":
    case "احصائيات_المنصة":
    case "حالة_التيليجرام":
    case "تنظيف_كاش":
    case "اذاعة": {
      chargeQuota = false;
      if (def.name === "ملخص_المنصة") {
        const totalUsers = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
        const activeUsers = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE is_banned = 0").get() as { c: number }).c;
        const vipUsers = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE plan = 'vip'").get() as { c: number }).c;
        const bannedUsers = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE is_banned = 1").get() as { c: number }).c;
        reply = ["👑 *ملخص منصة ROSSI & HITLAR*", `👥 إجمالي الحسابات: ${totalUsers}`, `✅ حسابات غير محظورة: ${activeUsers}`, `💎 حسابات VIP: ${vipUsers}`, `🚫 حسابات محظورة: ${bannedUsers}`].join("\\n");
      } else if (def.name === "اكثر_الاوامر") {
        const rows = db.prepare("SELECT name, usage_count FROM command_registry WHERE usage_count > 0 ORDER BY usage_count DESC, name ASC LIMIT 5").all() as Array<{ name: string; usage_count: number }>;
        reply = rows.length
          ? "📊 *أكثر 5 أوامر استخدامًا:*\\n" + rows.map((row, index) => `${index + 1}. .${row.name} — ${row.usage_count} مرة`).join("\\n")
          : "📊 لا توجد استخدامات مسجلة للأوامر حتى الآن.";
      } else if (def.name === "تنظيف_كاش") {
        clearRateLimitBucketsForTest();
        reply = "🧹 تم تنظيف الذاكرة المؤقتة ومؤشرات الحماية بنجاح.";
      } else if (def.name === "حالة_التيليجرام") {
        const tg = getTelegramStatus();
        reply = `🤖 حالة تيليجرام: ${tg.state}${tg.username ? ` (@${tg.username})` : ""}`;
      } else if (def.name === "اذاعة" && argsText) {
        const allUsers = db.prepare("SELECT id FROM users WHERE is_banned = 0").all() as Array<{
          id: string;
        }>;
        for (const u of allUsers) {
          createNotification(u.id, "إشعار عام من الإدارة", argsText, "info", nowMs);
        }
        reply = `📢 تم إرسال الإشعار إلى ${allUsers.length} مستخدم.`;
      } else if (def.name === "حظر_حساب" || def.name === "فك_حظر_حساب") {
        const targetRaw = ctx.mentionedJids?.[0] || argsText.match(/(?:^|\s)@?(\d{8,15})(?:\s|$)/)?.[1] || "";
        const targetPhone = normalizePhone(targetRaw.replace(/@.*$/, "").replace(/[^\d]/g, ""));
        if (!targetPhone) {
          commandAllowed = false;
          reply = `⚠️ الاستخدام: .${def.name} @العضو أو .${def.name} رقم_الهاتف`;
        } else {
          const target = (db.prepare("SELECT id, phone, role FROM users WHERE phone IS NOT NULL").all() as Array<{
            id: string; phone: string | null; role: string;
          }>).find((row) => normalizePhone(row.phone) === targetPhone);
          if (!target) {
            commandAllowed = false;
            reply = "❌ الرقم غير مرتبط بحساب مسجل في المنصة.";
          } else if (target.role === "owner" || isWhatsappOwnerPhone(targetPhone)) {
            commandAllowed = false;
            reply = "⛔ لا يمكن حظر مالك أو مطور المنصة.";
          } else if (def.name === "حظر_حساب") {
            const reason = argsText.replace(targetPhone, "").trim().slice(0, 240);
            db.prepare("UPDATE users SET is_banned = 1, ban_reason = ?, updated_at = ? WHERE id = ?")
              .run(reason || "حظر إداري من واتساب", nowMs, target.id);
            writeAuditLog({
              actorId: user.id,
              actorLabel: user.display_name,
              channel: ctx.channel,
              action: "user.ban",
              targetType: "user",
              targetId: target.id,
              details: { reason: reason || "حظر إداري من واتساب" },
              nowMs,
            });
            reply = `🚫 تم حظر الحساب المرتبط بالرقم +${targetPhone} من استخدام المنصة.`;
          } else {
            db.prepare("UPDATE users SET is_banned = 0, ban_reason = NULL, updated_at = ? WHERE id = ?")
              .run(nowMs, target.id);
            writeAuditLog({
              actorId: user.id,
              actorLabel: user.display_name,
              channel: ctx.channel,
              action: "user.unban",
              targetType: "user",
              targetId: target.id,
              nowMs,
            });
            reply = `✅ تم فك الحظر عن الحساب المرتبط بالرقم +${targetPhone}.`;
          }
        }
      } else if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
      } else {
        const totalUsers = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
        const vipUsers = (
          db.prepare("SELECT COUNT(*) AS c FROM users WHERE plan = 'vip'").get() as { c: number }
        ).c;
        reply = `👑 إحصائيات المنصة: 👥 ${totalUsers} مستخدم | 💎 ${vipUsers} VIP`;
      }
      break;
    }
    case "ai":
    case "تلخيص":
    case "ترجمة":
    case "كتابة_مقال":
    case "تدقيق":
    case "كود":
    case "تحليل_بيانات":
    case "افكار":
    case "سيرة_ذاتية":
    case "رد_احترافي":
    case "ويكي":
    case "تفسير_حلم":
    case "تلخيص_اجتماع":
    case "وصف_منتج": {
      if (!argsText) {
        chargeQuota = false;
        reply = `💡 الاستخدام: .${def.name} <النص أو السؤال المطلوب>`;
        break;
      }
      const aiRes = await runTextAiPrompt({ prompt: argsText });
      if (!aiRes.ok) {
        chargeQuota = false;
        return {
          handled: true,
          allowed: false,
          commandName: def.name,
          costType: "none",
          reply: aiRes.message,
          quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
        };
      }
      reply = aiRes.text;
      break;
    }
    case "احسب": {
      if (!argsText) {
        chargeQuota = false;
        reply = "🧮 الاستخدام: .احسب (25 * 4) + 10";
        break;
      }
      try {
        reply = `🧮 النتيجة:\n${argsText} = ${evaluateSafeMath(argsText)}`;
      } catch (err) {
        chargeQuota = false;
        return {
          handled: true,
          allowed: false,
          commandName: def.name,
          costType: "none",
          reply: `⚠️ ${err instanceof Error ? err.message : "معادلة غير صالحة"}`,
          quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
        };
      }
      break;
    }
    case "تحويل_وحدة": {
      const m = argsText.match(/^\s*(-?\d+(?:[.,]\d+)?)\s*(كيلومتر|كم|متر|سم|مم|كيلوجرام|كجم|جرام|جم|رطل|km|m|cm|mm|kg|g|lb|c|°c|f|°f)\s*(?:إلى|الى|to)\s*(كيلومتر|كم|متر|سم|مم|كيلوجرام|كجم|جرام|جم|رطل|km|m|cm|mm|kg|g|lb|c|°c|f|°f)\s*$/i);
      if (!m) { chargeQuota = false; commandAllowed = false; reply = "📏 الاستخدام: .تحويل_وحدة 5 km إلى متر"; break; }
      const aliases: Record<string,string> = {كيلومتر:"km",كم:"km",متر:"m",سم:"cm",مم:"mm",كيلوجرام:"kg",كجم:"kg",جرام:"g",جم:"g",رطل:"lb"};
      const from = aliases[m[2]] || m[2].toLowerCase();
      const to = aliases[m[3]] || m[3].toLowerCase();
      const amount = Number(m[1].replace(",", "."));
      const units: Record<string,{kind:string;factor:number}> = {
        km:{kind:"length",factor:1000},m:{kind:"length",factor:1},cm:{kind:"length",factor:.01},mm:{kind:"length",factor:.001},
        kg:{kind:"weight",factor:1000},g:{kind:"weight",factor:1},lb:{kind:"weight",factor:453.59237},
        c:{kind:"temp",factor:1},"°c":{kind:"temp",factor:1},f:{kind:"temp",factor:1},"°f":{kind:"temp",factor:1}
      };
      if (!units[from] || !units[to] || units[from].kind !== units[to].kind || !Number.isFinite(amount)) {
        chargeQuota = false; commandAllowed = false; reply = "⚠️ الوحدات غير متوافقة أو الرقم غير صالح."; break;
      }
      let result:number;
      if (units[from].kind === "temp") {
        const celsius = from === "f" || from === "°f" ? (amount-32)*5/9 : amount;
        result = to === "f" || to === "°f" ? celsius*9/5+32 : celsius;
      } else result = amount * units[from].factor / units[to].factor;
      reply = `📏 نتيجة التحويل: ${Number(result.toFixed(6))} ${to}`;
      break;
    }
    case "حقيقة":
      reply = "🔬 حقيقة علمية: الضوء أسرع من الصوت؛ لذلك نرى البرق قبل أن نسمع الرعد.";
      break;
    case "مزاج": {
      const moods = [
        "🔥 مودك عالي.. النهارده مفيش مستحيل!",
        "😎 رايق وداخل تكسب اليوم على الهادي.",
        "⚡ طاقة فوضوية جميلة.. استغلها في حاجة حلوة.",
        "🧠 دماغك محتاجة قهوة وفصلان خمس دقايق.",
        "👑 مود ملكي.. محدش يعكر صفوك."
      ];
      reply = moods[Math.floor(Math.random() * moods.length)];
      break;
    }
    case "قرار":
      reply = Math.random() < 0.5 ? "✅ أيوه.. دوس!" : "❌ لأ.. استنى شوية وفكر تاني.";
      break;
    case "اختار": {
      const choices = argsText.split(/[|،,]/).map((v) => v.trim()).filter(Boolean);
      if (choices.length < 2) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "📝 الاستخدام: .اختار شاي | قهوة | عصير";
        break;
      }
      reply = `🎯 الاختيار وقع على: *${choices[Math.floor(Math.random() * choices.length)]}*`;
      break;
    }
    case "رتب_عشوائي": {
      const items = argsText.split(/[|،,]/).map((v) => v.trim()).filter(Boolean);
      if (items.length < 2) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "📝 الاستخدام: .رتب_عشوائي أحمد | علي | محمود";
        break;
      }
      for (let i = items.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
      reply = "🔀 *الترتيب العشوائي:*\\n" + items.map((item, i) => `${i + 1}. ${item}`).join("\n");
      break;
    }
    case "شعر":
      reply = "📜 بيتَان من الشعر:\\nإذا غامَرْتَ في شرفٍ مرومِ — فلا تقنعْ بما دونَ النجومِ\\nفطعمُ الموتِ في أمرٍ حقيرٍ — كطعمِ الموتِ في أمرٍ عظيمِ";
      break;
    case "توافق": {
      const names = argsText.split("|").map((part) => part.trim()).filter(Boolean);
      if (names.length !== 2) { chargeQuota = false; commandAllowed = false; reply = "💞 الاستخدام: .توافق الاسم الأول | الاسم الثاني"; break; }
      const score = (Array.from(names.join("")).reduce((sum,ch)=>sum+ch.charCodeAt(0),0) % 101);
      reply = `💞 نسبة التوافق بين ${names[0]} و${names[1]}: *${score}%*`;
      break;
    }
    case "تحدي_الرياضيات": {
      const x = Math.floor(Math.random()*20)+1, y = Math.floor(Math.random()*20)+1;
      reply = `🧠 تحدي الرياضيات: كم يساوي ${x} + ${y}؟`;
      break;
    }
    case "نسبة_مئوية": {
      const parts = argsText.match(/^\s*(-?\d+(?:[.,]\d+)?)\s*(?:من|\/)\s*(-?\d+(?:[.,]\d+)?)\s*$/);
      if (!parts) { chargeQuota = false; commandAllowed = false; reply = "📊 الاستخدام: .نسبة_مئوية 25 من 200"; break; }
      const value = Number(parts[1].replace(",", "."));
      const total = Number(parts[2].replace(",", "."));
      if (!Number.isFinite(value) || !Number.isFinite(total) || total === 0) {
        chargeQuota = false; commandAllowed = false; reply = "⚠️ لازم يكون المقام رقمًا صحيحًا غير صفر."; break;
      }
      reply = `📊 النسبة المئوية: ${((value / total) * 100).toFixed(2)}%`;
      break;
    }
    case "تحويل_تاريخ": {
      const inputDate = argsText.trim();
      const date = inputDate ? new Date(`${inputDate}T12:00:00Z`) : new Date(nowMs);
      if (Number.isNaN(date.getTime()) || (inputDate && !/^\d{4}-\d{2}-\d{2}$/.test(inputDate))) {
        chargeQuota = false; commandAllowed = false; reply = "⚠️ اكتب التاريخ بصيغة YYYY-MM-DD."; break;
      }
      const gregorian = new Intl.DateTimeFormat("ar-EG-u-ca-gregory", {year:"numeric",month:"long",day:"numeric",timeZone:"UTC"}).format(date);
      const hijri = new Intl.DateTimeFormat("ar-EG-u-ca-islamic", {year:"numeric",month:"long",day:"numeric",timeZone:"UTC"}).format(date);
      reply = `📅 التاريخ الميلادي: ${gregorian}\n🌙 التاريخ الهجري: ${hijri}`;
      break;
    }
    case "كلمة_سر": {
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";
      let out = "";
      for (let i = 0; i < 14; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
      reply = `🔐 كلمة مرور مقترحة:\n${out}`;
      break;
    }
    case "توقيت":
      reply = `🕒 التوقيت الحالي (القاهرة): ${formatCairoDateTime(nowMs)}`;
      break;
    case "عد_حروف":
      reply = `📝 الحروف: ${argsText.length} | الكلمات: ${argsText ? argsText.split(/\s+/).filter(Boolean).length : 0}`;
      break;
    case "تشفير_نص":
      reply = argsText ? `🔒 ${Buffer.from(argsText, "utf8").toString("base64")}` : "الاستخدام: .تشفير_نص <النص>";
      break;
    case "فك_تشفير":
      reply = argsText ? `🔓 ${Buffer.from(argsText, "base64").toString("utf8")}` : "الاستخدام: .فك_تشفير <Base64>";
      break;
    case "تذكير":
      if (!argsText) {
        chargeQuota = false;
        reply = "⏰ الاستخدام: .تذكير <موضوع التذكير>";
      } else {
        db.prepare(
          "INSERT INTO reminders (id, user_id, message, due_at, created_at) VALUES (?, ?, ?, ?, ?)",
        ).run(generateId("rem"), user.id, argsText.slice(0, 300), nowMs + 3600_000, nowMs);
        reply = `⏰ تم حفظ التذكير: "${argsText.slice(0, 100)}"`;
      }
      break;
    case "كبسولة_زمنية":
      if (!argsText) {
        chargeQuota = false;
        reply = "🕰️ الاستخدام: .كبسولة_زمنية <رسالتك>";
      } else {
        db.prepare(
          "INSERT INTO capsules (id, user_id, content, created_at) VALUES (?, ?, ?, ?)",
        ).run(generateId("cap"), user.id, argsText.slice(0, 500), nowMs);
        reply = "🕰️ تم حفظ رسالتك في الكبسولة الزمنية.";
      }
      break;
    case "تجميد": {
      const requestedArg = argsText ? Number(argsText.split(/\s+/)[0]) : DEFAULT_LOCAL_PAYLOAD_BYTES;
      const benchmark = createLocalPayloadBenchmark(requestedArg);
      reply = JSON.stringify({
        command: ".تجميد",
        mode: "local-simulator",
        bytesGenerated: benchmark.actualBytes,
        generationTimeMs: benchmark.elapsedMs,
        sha256: benchmark.sha256,
        preview: benchmark.preview,
      }, null, 2);
      break;
    }
    case "نرد":
      reply = playDice(ecoScope, argsText).reply;
      addGameScore(user.id, 5, reply.includes("فزت"));
      break;
    case "تخمين":
    case "تخمين_رقم":
      reply = playGuess(ecoScope, argsText).reply;
      break;
    case "صندوق":
      reply = openMysteryBox(ecoScope).reply;
      break;
    case "عملة":
      reply = `🪙 النتيجة: ${Math.random() >= 0.5 ? "ملك" : "كتابة"}`;
      break;
    case "حجرة_ورقة_مقص": {
      const aliases: Record<string, "rock" | "paper" | "scissors"> = {
        "حجر": "rock", "حجرة": "rock", "طوبة": "rock", "طوبه": "rock",
        "ورقة": "paper", "ورقه": "paper", "ورق": "paper",
        "مقص": "scissors",
        "rock": "rock", "stone": "rock",
        "paper": "paper",
        "scissors": "scissors", "scissor": "scissors",
      };
      const labels = {
        rock: { ar: "🪨 حجر", en: "🪨 Rock", beats: "scissors" },
        paper: { ar: "📄 ورقة", en: "📄 Paper", beats: "rock" },
        scissors: { ar: "✂️ مقص", en: "✂️ Scissors", beats: "paper" },
      } as const;
      const choice = aliases[argsText.trim().toLowerCase().replace(/[أإآ]/g, "ا")];
      if (!choice) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "✊✋✌️ لعبة حجر ورقة مقص\nالاستخدام: .حجرة_ورقة_مقص حجر | ورقة | مقص";
        break;
      }
      const botChoice = (["rock", "paper", "scissors"] as const)[Math.floor(Math.random() * 3)];
      const outcome = choice === botChoice ? "draw" : labels[choice].beats === botChoice ? "win" : "lose";
      const pointsEarned = outcome === "win" ? 5 : outcome === "draw" ? 1 : 0;
      const totalPoints = addGameScore(user.id, pointsEarned, outcome === "win");
      const resultLabel = outcome === "win" ? "🎉 كسبت الجولة!" : outcome === "draw" ? "🤝 تعادل!" : "💀 البوت كسب الجولة!";
      reply = [
        "✊✋✌️ *حجر ورقة مقص*",
        "",
        `👤 اختيارك: *${labels[choice].ar}*`,
        `🤖 اختيار البوت: *${labels[botChoice].ar}*`,
        "",
        resultLabel,
        `🏆 نقاطك: ${totalPoints} (+${pointsEarned})`,
      ].join("\n");
      break;
    }
    case "كويز":
    case "سؤال_ثقافي": {
      const pending = PENDING_QUIZZES.get(user.id);
      const answerNumber = Number(argsText.trim());
      if (argsText.trim()) {
        if (!pending || nowMs - pending.createdAt > 5 * 60 * 1000) {
          PENDING_QUIZZES.delete(user.id);
          chargeQuota = false;
          commandAllowed = false;
          reply = "⏳ مفيش سؤال كويز نشط ليك. اكتب .كويز عشان تبدأ سؤال جديد.";
          break;
        }
        if (!Number.isInteger(answerNumber) || answerNumber < 1 || answerNumber > pending.options.length) {
          chargeQuota = false;
          commandAllowed = false;
          reply = "⚠️ اختار رقم من 1 إلى 4. مثال: .كويز 2";
          break;
        }
        const isCorrect = answerNumber - 1 === pending.correct;
        const total = addGameScore(user.id, isCorrect ? 5 : 0, isCorrect);
        PENDING_QUIZZES.delete(user.id);
        reply = [
          isCorrect ? "🎉 إجابة صحيحة! +5 نقاط" : "❌ إجابة غير صحيحة.",
          `✅ الإجابة: ${pending.options[pending.correct]}`,
          `💡 ${pending.explanation}`,
          `🏆 مجموع نقاطك: ${total}`,
          "اكتب .كويز لسؤال جديد.",
        ].join("\n");
        break;
      }
      const nowQuestion = QUIZ_QUESTIONS[Math.floor(Math.random() * QUIZ_QUESTIONS.length)];
      PENDING_QUIZZES.set(user.id, { ...nowQuestion, createdAt: nowMs });
      reply = [
        "🧠 *ROSSI QUIZ — سؤال جديد*",
        nowQuestion.question,
        ...nowQuestion.options.map((option, index) => `${index + 1}. ${option}`),
        "",
        "⏳ معاك 5 دقايق للإجابة.",
        "📩 ابعت رقم الإجابة: .كويز 1",
        "🏆 الإجابة الصحيحة = 5 نقاط.",
      ].join("\n");
      break;
    }
    case "فزورة":
    case "لغز": {
      const [q, a] = RIDDLES[Math.floor(Math.random() * RIDDLES.length)];
      reply = `🧩 ${q}\n💡 الإجابة: ||${a}||`;
      break;
    }
    case "نقاطي": {
      chargeQuota = false;
      const sc = db
        .prepare("SELECT points, wins FROM game_scores WHERE user_id = ?")
        .get(user.id) as { points: number; wins: number } | undefined;
      reply = `🏆 النقاط: ${sc?.points ?? 0} | الانتصارات: ${sc?.wins ?? 0}`;
      break;
    }
    case "المتصدرين":
      chargeQuota = false;
      reply = getTop10Leaderboard(ecoScope).reply;
      break;
    case "فلوسي":
      chargeQuota = false;
      reply = getWallet(ecoScope).reply;
      break;
    case "يومي":
    case "مكافأة_يومية": {
      const result = claimDaily(ecoScope);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "اسبوعي":
    case "مكافأة_اسبوعية": {
      const result = claimWeekly(ecoScope);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "تحويل": {
      const result = transferMoney(ecoScope, argsText);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "عمل": {
      const result = doWork(ecoScope);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "استثمار": {
      const result = doInvest(ecoScope, argsText);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "مستواي":
      chargeQuota = false;
      reply = getLevelCard(ecoScope).reply;
      break;
    case "خبرتي":
      chargeQuota = false;
      reply = getXpCard(ecoScope).reply;
      break;
    case "ترتيب":
      chargeQuota = false;
      reply = getGroupRank(ecoScope).reply;
      break;
    case "مهام": {
      const result = getAndClaimMissions(ecoScope);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "إنجازاتي":
      chargeQuota = false;
      reply = getAchievements(ecoScope).reply;
      break;
    case "متجر":
      chargeQuota = false;
      reply = getStoreMenu().reply;
      break;
    case "حقيبتي":
      chargeQuota = false;
      reply = getInventory(ecoScope).reply;
      break;
    case "بيع": {
      const result = sellStoreItem(ecoScope, argsText);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "هدية": {
      const result = giftStoreItem(ecoScope, argsText);
      reply = result.reply;
      if (!result.ok) { commandAllowed = false; chargeQuota = false; }
      break;
    }
    case "ملفي":
      chargeQuota = false;
      reply = getMemberProfileCard(ecoScope).reply;
      break;
    case "بطل":
    case "مستوى": {
      const p = getOrCreateRpgPlayer(user);
      reply = `⚔️ ${p.hero_name} | Lv.${p.level} (${p.xp} XP) | 💰 ${p.gold}`;
      break;
    }
    case "تعدين":
    case "صيد":
    case "مغامرة":
    case "قتال":
    case "علاج":
    case "تطوير_سلاح":
    case "مرافق":
    case "شراء": {
      const p = getOrCreateRpgPlayer(user);
      if (def.name === "شراء" && /^-?\d+(\s+-?\d+)*$/.test(argsText.trim())) {
        reply = buyStoreItem(ecoScope, argsText.trim()).reply;
      } else {
        const gain = 15 + Math.floor(Math.random() * 25);
        db.prepare(
          "UPDATE rpg_players SET gold = gold + ?, xp = xp + 10, updated_at = ? WHERE user_id = ?",
        ).run(gain, nowMs, user.id);
        reply = `⚔️ ${def.name}: +${gain} ذهب (الرصيد: ${p.gold + gain})`;
      }
      break;
    }
    case "متجر_الأبطال":
      chargeQuota = false;
      reply = SHOP_ITEMS.map((item, idx) => `${idx + 1}. ${item.name} — ${item.price}`).join("\n");
      break;
    case "حقيبة": {
      chargeQuota = false;
      const p = getOrCreateRpgPlayer(user);
      reply = `🎒 ${p.hero_name} | 💰 ${p.gold} | 🗡️ ${p.weapon} | 🛡️ ${p.armor}`;
      break;
    }
    case "ترتيب_الأبطال":
    case "قائمة_الوحوش":
      chargeQuota = false;
      reply = "🐉 دليل الأبطال والوحوش — اكتب .مغامرة لبدء جولة.";
      break;
    case "اذكار_الصباح":
      reply = `🌅 ${ADHKAR_MORNING.join("\n• ")}`;
      break;
    case "اذكار_المساء":
      reply = `🌇 ${ADHKAR_EVENING.join("\n• ")}`;
      break;
    case "قران":
      reply = "📖 ﴿وَقُل رَّبِّ زِدْنِي عِلْمًا﴾ [طه: 114]";
      break;
    case "دعاء":
      reply = "🤲 اللهم آتنا في الدنيا حسنة وفي الآخرة حسنة وقنا عذاب النار.";
      break;
    case "حديث":
      reply = "📜 قال رسول الله ﷺ: «خَيْرُ الناسِ أنْفَعُهُمْ لِلناسِ».";
      break;
    case "نكتة":
      reply = `😂 ${JOKES[Math.floor(Math.random() * JOKES.length)]}`;
      break;
    case "حكمة":
    case "اقتباس":
    case "نصيحة_اليوم":
      reply = `✨ ${WISDOMS[Math.floor(Math.random() * WISDOMS.length)]}`;
      break;
    case "ملصق":
    case "ملصق_متحرك": {
      const ownerFlag = isStickerOwner({
        userRole: user.role,
        senderPhone: ctx.senderPhone,
        isFromMe: ctx.isFromMe,
        channel: ctx.channel,
      });
      const maxSeconds = getStickerMaxDurationSeconds(ownerFlag);
      const requestedDuration = ctx.hasMedia && typeof ctx.mediaDurationSeconds === "number"
        ? ctx.mediaDurationSeconds
        : (argsText.trim() ? Number(argsText.trim().split(/\s+/)[0]) : null);
      if (requestedDuration !== null) {
        const check = validateStickerDuration({
          durationSeconds: requestedDuration,
          isOwner: ownerFlag,
        });
        if (!check.ok) {
          chargeQuota = false;
          commandAllowed = false;
          reply = check.message;
          break;
        }
      }
      reply = `🎨 حد الملصق لحسابك: ${maxSeconds} ثانية (عادي: ${STICKER_MAX_SECONDS_USER}، أونر: ${STICKER_MAX_SECONDS_OWNER}).`;
      break;
    }
    case "ملصق_صوتي": {
      const ownerFlag = isStickerOwner({
        userRole: user.role,
        senderPhone: ctx.senderPhone,
        isFromMe: ctx.isFromMe,
        channel: ctx.channel,
      });
      const maxAudio = getAudioStickerMaxDurationSeconds(ownerFlag);
      const requestedAudioDuration = ctx.hasMedia && typeof ctx.mediaDurationSeconds === "number"
        ? ctx.mediaDurationSeconds
        : (argsText.trim() ? Number(argsText.trim().split(/\s+/)[0]) : null);
      if (requestedAudioDuration !== null) {
        const check = validateAudioStickerDuration({
          durationSeconds: requestedAudioDuration,
          isOwner: ownerFlag,
        });
        if (!check.ok) {
          chargeQuota = false;
          commandAllowed = false;
          reply = check.message;
          break;
        }
      }
      reply = `🔊 حد الملصق الصوتي لحسابك: ${maxAudio} ثانية.`;
      break;
    }
    case "تيك_توك": {
      const targetUrl = extractFirstUrl(argsText);
      if (!targetUrl || !validateTiktokUrl(targetUrl).ok) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "🎵 أرسل رابط تيك توك صالح مع .تيك_توك";
      } else {
        reply = "🎵 جارٍ تنزيل فيديو تيك توك...";
      }
      break;
    }
    case "انستا": {
      const targetUrl = extractFirstUrl(argsText);
      if (!targetUrl || !validateInstagramUrl(targetUrl).ok) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "📸 أرسل رابط إنستغرام صالح مع .انستا";
      } else {
        reply = "📸 جارٍ تنزيل محتوى إنستغرام...";
      }
      break;
    }
    case "سبورت_فاي": {
      if (!argsText.trim()) {
        chargeQuota = false;
        reply = `🎧 *${SPOTIFY_BRAND_NAME}* — اكتب اسم الأغنية بعد .سبورت_فاي`;
      } else {
        reply = `🎧 جارٍ البحث عن "${argsText.trim()}" في Spotify...`;
      }
      break;
    }
    case "سبوتيفاي": {
      if (!argsText.trim()) {
        chargeQuota = false;
        reply = `🌹 *${SPOTIFY_BRAND_NAME}* — اكتب اسم الأغنية أو رابط Spotify.`;
        break;
      }
      const direct = extractSpotifyTrackUrl(argsText.trim());
      if (direct) {
        reply = `🎧 ${direct}`;
      } else {
        try {
          const res = await searchSpotifyApi(argsText.trim());
          reply = buildSpotifyTextFallback(res.main, res.tracks, `.${token}`);
        } catch {
          reply = `🎧 جارٍ البحث عن "${argsText.trim()}" في Spotify...`;
        }
      }
      break;
    }
    case "شات": {
      const senderKey = `${ctx.channel}:${ctx.sessionId || "default"}:${ctx.senderJid || ctx.senderPhone || user.id}`;
      if (!argsText.trim()) {
        chargeQuota = false;
        reply = buildAiChatUsageMessage(`.${token}`);
      } else if (/^(reset|تصفير|مسح|clear)$/i.test(argsText.trim())) {
        chargeQuota = false;
        resetAiChatSession(senderKey);
        reply = buildAiChatResetMessage();
      } else if (/^(help|مساعدة)$/i.test(argsText.trim())) {
        chargeQuota = false;
        reply = buildAiChatHelpMessage(`.${token}`);
      } else {
        try {
          const res = await askAiChatWithMemory({ senderKey, question: argsText.trim(), nowMs });
          reply = buildAiChatSuccessMessage(argsText.trim(), res.answer, `.${token}`);
        } catch (err) {
          chargeQuota = false;
          commandAllowed = false;
          reply = buildAiChatErrorMessage(
            err instanceof Error ? err.message : "خطأ غير معروف",
            `.${token}`,
          );
        }
      }
      break;
    }
    case "زرف": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup || !ctx.chatJid) {
        commandAllowed = false;
        reply = "⚠️ أمر .زرف يعمل داخل مجموعات واتساب فقط.";
      } else if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص لمشرفي المجموعة.";
      } else if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "❌ لازم يكون البوت مشرفاً في المجموعة لتغيير الاسم والوصف.";
      } else {
        whatsappAction = {
          type: "brand",
          text: "𓆩 rossi&hitar 𓆪",
          description: `𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑯𝒆𝒓𝒆 𓆪

𝑻𝒉𝒆 𝑫𝒂𝒓𝒌 𝑷𝒍𝒂𝒄𝒆...

انت هنا ليه؟
أكيد بتسأل ليه حصل كده...
عايز تنصب البوت؟
ولا عايز تفهم حصل ايه وتاخد حقك؟ 👇

𖤓 𝑰𝒏𝒔𝒕𝒂𝒍𝒍 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑩𝒐𝒕
↬ the-rossi-hitlar-production.up.railway.app

𖤓 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑪𝒉𝒂𝒏و𝒆𝒍
↬ https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336

𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑾𝒂𝒔 𝑯𝒆𝒓𝒆...`,
          firstMessage: "𓆩 rossi&hitar 𓆪",
          secondMessage: `𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑯𝒆𝒓𝒆 𓆪

𝑻𝒉𝒆 𝑫𝒂𝒓𝒌 𝑷𝒍𝒂𝒄𝒆...

𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑾𝒂𝒔 𝑯𝒆𝒓𝒆...`,
        };
        reply = "⏳ جاري تنفيذ أمر الزرف: تحديث الاسم والوصف وإرسال الرسالتين...";
      }
      break;
    }
    case "تست": {
      chargeQuota = false;
      const senderJid = (ctx.senderJid || "").replace(/:\d+(?=@)/, "");
      const adminJids = (ctx.groupAdminJids || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      replyMentions = senderJid ? [senderJid, ...adminJids] : adminJids;
      reply = `🔍 مشرف: ${ctx.isGroupAdmin ? "✅" : "❌"} | البوت مشرف: ${ctx.isBotGroupAdmin ? "✅" : "❌"} | الأعضاء: ${ctx.groupParticipantCount ?? (ctx.groupParticipants || []).length}`;
      break;
    }
    case "طلاق": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أمر .طلاق يعمل داخل جروبات واتساب فقط.";
        break;
      }
      const normalizeJid = (jid: string) => jid.replace(/:\d+(?=@)/, "");
      const sender = ctx.senderJid ? normalizeJid(ctx.senderJid) : "";
      const target = ctx.mentionedJids?.[0] ? normalizeJid(ctx.mentionedJids[0]) : "";
      const participants = new Set((ctx.groupParticipants || []).map(normalizeJid));
      if (!sender || !target || !participants.has(target)) {
        commandAllowed = false;
        reply = "⚠️ لازم تعمل منشن لعضو موجود في المجموعة. مثال: .طلاق @العضو نتطلق";
        break;
      }
      if (sender === target) {
        commandAllowed = false;
        reply = "😂 مش هينفع تطلق نفسك! اعمل منشن لشخص تاني.";
        break;
      }
      replyMentions = [sender, target];
      reply = [
        "*محكمة الأحوال الشخصية*",
        "",
        "تم إعلان الطلاق بين:",
        "",
        `💔 @${sender.split("@")[0]}`,
        "",
        "و",
        "",
        `💔 @${target.split("@")[0]}`,
        "",
        "نتمنى للطرفين حياة سعيدة بعيدًا عن بعض! 😂",
      ].join("\n");
      break;
    }
    case "بيحبني":
    case "بيكراش":
    case "بيكرهني":
    case "زوجني": {
      const candidates = [
        ...new Set((ctx.groupParticipants || []).filter((j) => j.includes("@") && j !== ctx.senderJid)),
      ];
      if (!candidates.length) {
        reply = `${ELITE_BRAND}\n💞 نسبة التوافق: ${Math.floor(Math.random() * 100) + 1}%`;
      } else {
        const target = candidates[Math.floor(Math.random() * candidates.length)];
        replyMentions = [target];
        reply = `💞 @${target.split("@")[0].split(":")[0]} — ${Math.floor(Math.random() * 100) + 1}%`;
      }
      break;
    }
    case "انتش": {
      chargeQuota = false;
      const target = ctx.mentionedJids?.[0]?.replace(/:\d+(?=@)/, "");
      if (!target) {
        commandAllowed = false;
        reply = "⚠️ منشن العضو المراد طرده.";
      } else {
        kickTargetJid = target;
        replyMentions = [target];
        reply = `🚫 جاري طرد @${target.split("@")[0].split(":")[0]}...`;
      }
      break;
    }
    case "حذر":
    case "انذار":
    case "الغا_التحذيرات":
    case "المتحذرين":
    case "نزلهم":
    case "كتم":
    case "فك_كتم":
      chargeQuota = false;
      if (def.name === "نزلهم") groupAdminAction = "demote_all";
      reply = `✅ تم تنفيذ أمر ${def.name}.`;
      break;
    case "مراقبة": {
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
      }).groupJid;
      reply = getGroupRadarReport(gScope, argsText.trim() || "الجروب", nowMs).textReport;
      break;
    }
    case "مطلوب":
      reply = buildWantedPosterData({
        targetName: argsText || ctx.senderName || "عضو مميز",
        targetId: ctx.mentionedJids?.[0] || ctx.senderJid || user.id,
      }).caption;
      break;
    case "مبارزة":
      reply = handleBattleCommand({
        groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
          .groupJid,
        senderId: ctx.senderJid || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        mentionedId: ctx.mentionedJids?.[0] ?? null,
        nowMs,
      }).reply;
      break;
    case "مافيا":
      reply = handleMafiaCommand({
        groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
          .groupJid,
        senderId: ctx.senderJid || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        mentionedId: ctx.mentionedJids?.[0] ?? null,
        nowMs,
      }).reply;
      break;
    case "كنز":
      reply = handleTreasureCommand({
        groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
          .groupJid,
        senderId: ctx.senderJid || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        nowMs,
      }).reply;
      break;
    case "شخصيتك":
      reply = handlePersonalityCommand({
        groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
          .groupJid,
        senderId: ctx.senderJid || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        nowMs,
      }).reply;
      break;
    case "ملف":
      reply = getMemberProfileData({
        groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
          .groupJid,
        memberId: ctx.mentionedJids?.[0] || ctx.senderJid || user.id,
        memberName: ctx.senderName || user.display_name,
        nowMs,
      }).caption;
      break;
    case "الأساطير":
      reply = getLegendsLeaderboard({
        groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
          .groupJid,
        scope: /عام|global|world/i.test(argsText) ? "global" : "group",
      });
      break;
    case "مزاد":
      reply = handleAuctionCommand({
        groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
          .groupJid,
        senderId: ctx.senderJid || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        nowMs,
      }).reply;
      break;
    case "سيناريو":
      reply = (
        await handleScenarioCommand({
          groupJid: resolveEconomyScope({ userId: user.id, chatJid: ctx.chatJid, isGroup: ctx.isGroup })
            .groupJid,
          creatorId: ctx.senderJid || user.id,
          genreInput: argsText,
          participants: [ctx.senderName || user.display_name],
          nowMs,
        })
      ).reply;
      break;
    case "vv":
      chargeQuota = false;
      reply =
        ctx.channel === "whatsapp" ? "⏳ جارٍ استرجاع الميديا..." : buildViewOnceNoReplyMessage();
      break;
    default:
      chargeQuota = false;
      commandAllowed = false;
      reply = `⚠️ الأمر .${def.name} مسجل في القائمة، لكن وظيفته غير مفعّلة بالكامل في إصدار البوت الحالي.`;
      break;
  }

  let quotaSnapshot: ReturnType<typeof getUserQuotaSnapshot>;
  if (chargeQuota && def.costType !== "none") {
    const committed = commitQuotaConsumption(
      user.id,
      def.costType,
      nowMs,
      ctx.skipRateWindow || isUnlimitedOwner,
      isUnlimitedOwner,
    );
    if (!committed.ok) {
      return {
        handled: true,
        allowed: false,
        commandName: def.name,
        costType: def.costType,
        reply: committed.message,
        quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
      };
    }
    quotaSnapshot = committed.snapshot;
  } else {
    quotaSnapshot = getUserQuotaSnapshot(user.id, nowMs);
  }

  db.prepare(
    "UPDATE command_registry SET usage_count = usage_count + 1, updated_at = ? WHERE name = ?",
  ).run(nowMs, def.name);
  writeAuditLog({
    actorId: user.id,
    actorLabel: user.display_name,
    channel: ctx.channel,
    action: `command.${def.name}`,
    targetType: "command",
    targetId: def.name,
    details: { costType: chargeQuota ? def.costType : "none" },
    nowMs,
  });

  return {
    handled: true,
    allowed: commandAllowed,
    commandName: def.name,
    costType: chargeQuota ? def.costType : "none",
    reply,
    mentionedJids: replyMentions,
    kickTargetJid,
    groupAdminAction,
    profilePhotoTargetJid,
    whatsappAction,
    quotaSnapshot,
  };
}
