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
import { findLicensedEpisode } from "../services/series.ts";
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
  downloadTiktokNoWatermark,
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
import {
  broadcastTextToConnectedGroups,
  getActiveSocketsCount,
  joinWhatsappGroupByInvite,
} from "../services/whatsapp.ts";
import { formatCairoDateTime } from "../time.ts";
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
  mediaAttachment?: { buffer: Buffer; fileName: string; caption: string };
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
      | "anti_delete"
      | "poll";
    targetJids?: string[];
    text?: string;
    description?: string;
    firstMessage?: string;
    secondMessage?: string;
    options?: string[];
    groupPictureUrl?: string;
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
      "⚡ أبرز الأوامر: .تطير-جروبات | .ارزع | .حصتي | .vip | .ai",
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
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[\s_.-]+/g, "")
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

function buildBrandRaidAction(customText?: string): CommandResult["whatsappAction"] {
  const cleanCustom = String(customText || "").trim();
  return {
    type: "brand",
    text: cleanCustom ? cleanCustom.slice(0, 25) : "𓆩 rossi&hitar 𓆪",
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
}

function buildZarfAction(sessionId?: string | null): CommandResult["whatsappAction"] {
  const settings = sessionId
    ? (getDb().prepare(
        `SELECT zarf_group_name, zarf_group_description FROM session_settings
         WHERE session_id = ?`,
      ).get(sessionId) as { zarf_group_name: string; zarf_group_description: string } | undefined)
    : undefined;
  const defaultDescription = buildBrandRaidAction()?.description ?? "";
  return {
    type: "brand",
    text: String(settings?.zarf_group_name || "").trim().slice(0, 25) || "𓆩 rossi&hitar 𓆪",
    description: String(settings?.zarf_group_description || "").trim() || defaultDescription,
    groupPictureUrl: "https://raw.githubusercontent.com/YousefEl3lame/The-rossi-hitlar/main/image/favicon.png",
    firstMessage: "𓆩 rossi&hitar 𓆪",
    secondMessage: `𓆩 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑯𝒆𝒓𝒆 𓆪

𝑻𝒉𝒆 𝑫𝒂𝒓𝒌 𝑷𝒍𝒂𝒄𝒆...

𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 𝑾𝒂𝒔 𝑯𝒆𝒓𝒆...`,
  };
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
        commandName: "تطير-جروبات",
        costType: "none",
        reply: `تم استنفاد الحد اليومي (${quota.current}/${quota.limit}). سيتم التجديد غداً تلقائياً.`,
        quotaSnapshot: getUserQuotaSnapshot(ctx.userId, nowMs),
      };
    }

    const inviteCode = extractGroupInviteCode(argsText);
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
  const effectiveCommandName = def?.name ?? (token === "ارزع" || token === "زرع" ? "ارزع" : null);

  if (!def && !effectiveCommandName) {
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
          ].join("\n")
        : `❓ الأمر ".${token}" غير معروف.\nاكتب .menu أو .اوامر لعرض قائمة الأوامر المتاحة.`,
    };
  }

  const db = getDb();
  const resolvedName = effectiveCommandName!;
  const costType = def?.costType ?? "none";
  const requiresOwner = def?.requiresOwner ?? false;
  const requiresGroupAdmin = def?.requiresGroupAdmin ?? !["ثيم", "قوانين", "تصويت", "حظي", "مين", "ميمز", "دمج", "ai", "تلخيص", "ترجمة", "كود", "صورة_ذكاء", "تصميم", "مسلسل", "اسأل", "لخص", "ترجم", "تخيل", "شعار"].includes(resolvedName);

  const cmdRow = db
    .prepare("SELECT is_enabled FROM command_registry WHERE name = ?")
    .get(resolvedName) as { is_enabled: number } | undefined;
  if (cmdRow && cmdRow.is_enabled === 0) {
    return {
      handled: true,
      allowed: false,
      commandName: resolvedName,
      costType,
      reply: `⏸️ الأمر ".${resolvedName}" متوقف مؤقتاً من لوحة إدارة المطور.`,
    };
  }

  const isOwnerSender =
    isWhatsappOwnerPhone(ctx.senderPhone) || isTelegramOwnerPhone(ctx.senderPhone);

  const preCheck = preCheckQuotaAndAbuse(ctx.userId, costType, nowMs, {
    isOwner: isOwnerSender,
    bypassQuotaAndRate: ctx.skipRateWindow,
  });
  if (!preCheck.ok) {
    return {
      handled: true,
      allowed: false,
      commandName: resolvedName,
      costType,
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
        commandName: resolvedName,
        costType: "none",
        reply: "🔇 البوت متوقف في هذه المجموعة بأمر المالك.",
      };
    }
  }
  if (requiresOwner && !hasOwnerPrivilege) {
    return {
      handled: true,
      allowed: false,
      commandName: resolvedName,
      costType: "none",
      reply: "⛔ هذا الأمر مخصص لمطوري المنصة فقط.",
    };
  }

  if (
    requiresGroupAdmin &&
    resolvedName !== "ثيم" &&
    ctx.isGroup &&
    !ctx.isGroupAdmin &&
    user.role === "client" &&
    !isUnlimitedOwner
  ) {
    return {
      handled: true,
      allowed: false,
      commandName: resolvedName,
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
  let mediaAttachment: CommandResult["mediaAttachment"];
  let chargeQuota = true;
  let resultCostType = costType;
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

  switch (resolvedName) {
    case "تيك_توك": {
      chargeQuota = true;
      const checked = extractFirstUrl(argsText);
      const validation = checked ? validateTiktokUrl(checked) : null;
      if (!checked) {
        commandAllowed = false;
        reply = "⚠️ ابعت رابط تيك توك عام وصحيح بعد الأمر.";
      } else if (!validation?.ok) {
        commandAllowed = false;
        reply = validation?.message || "❌ الرابط غير صالح.";
      } else {
        const downloaded = await downloadTiktokNoWatermark(validation.url);
        if (!downloaded.ok) {
          commandAllowed = false;
          reply = `❌ تنزيل تيك توك غير متاح حالياً: ${downloaded.message}`;
        } else {
          const video = downloaded.items.find((item) => item.kind === "video");
          if (!video) {
            commandAllowed = false;
            reply = "⚠️ الرابط يحتوي على صور شرائح وليس فيديو، وتنزيل الشرائح غير مدعوم حاليًا.";
          } else {
            mediaAttachment = {
              buffer: video.buffer,
              fileName: "rossi-hitlar-tiktok.mp4",
              caption: downloaded.caption,
            };
            reply = "🎵 تم تجهيز فيديو تيك توك، جاري إرساله...";
          }
        }
      }
      break;
    }
    case "انستا": {
      const checked = extractFirstUrl(argsText);
      const validation = checked ? validateInstagramUrl(checked) : null;
      commandAllowed = false;
      if (!checked) {
        reply = "⚠️ ابعت رابط إنستجرام عام وصحيح بعد الأمر.";
      } else if (!validation?.ok) {
        reply = validation?.message || "❌ الرابط غير صالح.";
      } else {
        reply = "ℹ️ تم التحقق من الرابط، لكن تنزيل محتوى إنستغرام غير متاح حاليًا.";
      }
      break;
    }
    case "تجميد": {
      reply = "🧊 تم استلام أمر التجميد. دي رسالة تجريبية فقط، من غير تعطيل أو تجميد لأي خدمة.";
      break;
    }
    case "ثيم": {
      chargeQuota = false;
      resultCostType = "none";
      if (ctx.channel !== "whatsapp") {
        commandAllowed = false;
        reply = "⚠️ أمر .ثيم متاح من واتساب فقط.";
      } else {
        reply = "🎨 جاري تجهيز الصورة وتعيينها كخلفية للمحادثة...";
      }
      break;
    }
    case "زرف": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup || !ctx.chatJid) {
        commandAllowed = false;
        reply = "⚠️ أمر .زرف يعمل داخل مجموعات واتساب فقط.";
      } else if (!ctx.isGroupAdmin && !hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر .زرف مخصص لمشرفي المجموعة.";
      } else if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "❌ لازم يكون البوت مشرفاً في المجموعة لتنفيذ أمر .زرف.";
      } else {
        whatsappAction = buildZarfAction(ctx.sessionId);
        reply = "🌱 جاري تنفيذ إعدادات الزرف المحفوظة لهذه الجلسة...";
      }
      break;
    }
    case "ارزع": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup || !ctx.chatJid) {
        commandAllowed = false;
        reply = "⚠️ أمر .ارزع يعمل داخل مجموعات واتساب فقط.";
      } else if (!ctx.isGroupAdmin && !hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر .ارزع مخصص لمشرفي المجموعة.";
      } else if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "❌ لازم يكون البوت مشرفاً في المجموعة لتنفيذ أمر .ارزع.";
      } else {
        whatsappAction = buildBrandRaidAction(argsText);
        reply = "🌱 جاري تنفيذ مهمة أمر .ارزع: تحديث الاسم والوصف وإرسال الرسالتين...";
      }
      break;
    }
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
        commandAllowed = false;
        reply = "⚠️ أوامر التحذيرات تعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin && !hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ لازم تكون مشرفًا في الجروب لاستخدام أوامر التحذيرات.";
        break;
      }
      const participants = (ctx.groupParticipants || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      const textTargetDigits = argsText.match(/(?:^|\s)@?(\d{8,15})(?:\s|$)/)?.[1];
      const target = (ctx.mentionedJids?.[0] || (textTargetDigits
        ? participants.find((jid) => jid.split("@")[0].split(":")[0].endsWith(textTargetDigits))
        : undefined))?.replace(/:\d+(?=@)/, "");
      if (resolvedName === "المتحذرين") {
        const rows = db.prepare("SELECT member_jid, count FROM group_warnings WHERE group_jid = ? AND count > 0 ORDER BY count DESC").all(ctx.chatJid) as Array<{ member_jid: string; count: number }>;
        replyMentions = rows.map((row) => row.member_jid);
        reply = rows.length ? "⚠️ *أعضاء عليهم تحذيرات:*\n" + rows.map((row) => `• @${row.member_jid.split("@")[0]} — ${row.count}/3`).join("\n") : "✅ لا توجد تحذيرات مسجلة في المجموعة.";
        break;
      }
      if (resolvedName === "الغا_التحذيرات") {
        db.prepare("DELETE FROM group_warnings WHERE group_jid = ?").run(ctx.chatJid);
        reply = "✅ تم مسح جميع تحذيرات المجموعة.";
        break;
      }
      if (!target || !participants.includes(target)) {
        commandAllowed = false;
        reply = `⚠️ منشن عضوًا موجودًا في المجموعة. مثال: .${resolvedName} @العضو`;
        break;
      }
      const targetJid = target;
      if (resolvedName === "حذر" || resolvedName === "انذار") {
        const row = db.prepare(`INSERT INTO group_warnings (group_jid, member_jid, count, last_reason, updated_at)
          VALUES (?, ?, 1, ?, ?)
          ON CONFLICT(group_jid, member_jid) DO UPDATE SET count = MIN(group_warnings.count + 1, 3), last_reason = excluded.last_reason, updated_at = excluded.updated_at
          RETURNING count`).get(ctx.chatJid, targetJid, argsText || null, nowMs) as { count: number };
        replyMentions = [targetJid];
        reply = `⚠️ تم تسجيل تحذير لـ @${targetJid.split("@")[0]}. العدد: *${row.count}/3*.`;
        if (row.count === 3) {
          kickTargetJid = targetJid;
          reply += "\n🚫 وصل إلى 3 تحذيرات وسيتم تنفيذ الطرد.";
        }
        break;
      }
      if (resolvedName === "انذارات") {
        const row = db.prepare("SELECT count FROM group_warnings WHERE group_jid = ? AND member_jid = ?").get(ctx.chatJid, targetJid) as { count: number } | undefined;
        replyMentions = [targetJid];
        reply = row ? `⚠️ @${targetJid.split("@")[0]} عليه *${row.count}/3* تحذيرات في المجموعة.` : `✅ @${targetJid.split("@")[0]} ليس عليه أي تحذيرات مسجلة.`;
        break;
      }
      if (resolvedName === "ازالة_انذار") {
        const row = db.prepare("SELECT count FROM group_warnings WHERE group_jid = ? AND member_jid = ?").get(ctx.chatJid, targetJid) as { count: number } | undefined;
        if (!row || row.count <= 0) {
          commandAllowed = false;
          reply = "ℹ️ العضو ده مفيش عليه إنذارات لإزالتها.";
          break;
        }
        const next = row.count - 1;
        if (!next) db.prepare("DELETE FROM group_warnings WHERE group_jid = ? AND member_jid = ?").run(ctx.chatJid, targetJid);
        else db.prepare("UPDATE group_warnings SET count = ?, updated_at = ? WHERE group_jid = ? AND member_jid = ?").run(next, nowMs, ctx.chatJid, targetJid);
        replyMentions = [targetJid];
        reply = `✅ تم حذف إنذار واحد عن @${targetJid.split("@")[0]}. المتبقي: *${next}/3*.`;
        break;
      }
      break;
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
        type: resolvedName === "رفع" || resolvedName === "رفع-مشرف" ? "promote" : "demote",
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
      whatsappAction = { type: resolvedName === "قفل" ? "lock" : "unlock" };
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
          resolvedName === "تغيير_الاسم"
            ? "اكتب الاسم الجديد بعد الأمر."
            : "اكتب الوصف الجديد بعد الأمر.";
        break;
      }
      whatsappAction = {
        type: resolvedName === "تغيير_الاسم" ? "subject" : "description",
        text: argsText.slice(0, resolvedName === "تغيير_الاسم" ? 25 : 2048),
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
           VALUES (?, ?,  طلب دعم من الأوامر , ?, ?,  open , ?, ?, ?)`,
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
      reply = `👑 مطورو ${BRAND_NAME}:\n• يوسف — 15 سنة — ${settings.ownerContactPhone}\n• معتز — 16 سنة — 01123785198`;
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
        "👑 المطور الأول: يوسف — 15 سنة — 01140554100",
        "⚜️ المطور الثاني: معتز — 16 سنة — 01123785198",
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
        const mode = resolvedName === "مود_عام_تشغيل" ? "public" : "private";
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
        const mode = resolvedName === "وضع_خاص" ? "private" : "public";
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
      ].join("\n");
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
      const shouldLock = resolvedName === "حظر_جروب";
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
      const tid = generateId("tkt");
      db.prepare(
        `INSERT INTO support_tickets (id, user_id, subject, message, priority, status, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
      ).run(
        tid,
        user.id,
        "تذكرة دعم",
        argsText,
        "normal",
        ctx.channel,
        nowMs,
        nowMs,
      );
      reply = `✅ تم فتح تذكرة دعم برقم: \`${tid}\``;
      break;
    }

    case "السجلات":
    case "logs": {
      chargeQuota = false;
      const rows = db
        .prepare(
          `SELECT level, source, message, created_at
           FROM system_logs
           WHERE level IN ('warn', 'error')
           ORDER BY created_at DESC
           LIMIT 8`,
        )
        .all() as Array<{
        level: string;
        source: string;
        message: string;
        created_at: number;
      }>;
      reply = rows.length
        ? [
            "📋 *آخر السجلات التحذيرية والأخطاء:*",
            ...rows.map(
              (r) =>
                `• [${r.level}] (${r.source}) ${r.message} — ${formatCairoDateTime(r.created_at)}`,
            ),
          ].join("\n")
        : "✅ لا توجد سجلات تحذير أو أخطاء حديثة.";
      break;
    }

    case "الإحصائيات":
    case "stats": {
      chargeQuota = false;
      const mem = process.memoryUsage();
      const connected = (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM whatsapp_sessions WHERE status = 'connected'",
          )
          .get() as { c: number }
      ).c;
      const total = (
        db.prepare("SELECT COUNT(*) AS c FROM whatsapp_sessions").get() as {
          c: number;
        }
      ).c;
      const totalUsers = (
        db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }
      ).c;
      const activeUsers = (
        db
          .prepare("SELECT COUNT(*) AS c FROM users WHERE is_banned = 0")
          .get() as { c: number }
      ).c;
      const vipUsers = (
        db
          .prepare("SELECT COUNT(*) AS c FROM users WHERE plan = 'vip'")
          .get() as { c: number }
      ).c;
      const bannedUsers = (
        db
          .prepare("SELECT COUNT(*) AS c FROM users WHERE is_banned = 1")
          .get() as { c: number }
      ).c;
      reply = [
        "📊 *إحصائيات النظام:*",
        `• المستخدمون: ${totalUsers} (نشط: ${activeUsers} | محظور: ${bannedUsers})`,
        `• مشتركو VIP: ${vipUsers}`,
        `• جلسات واتساب: ${connected}/${total} متصل`,
        `• الذاكرة (RSS): ${Math.round(mem.rss / 1024 / 1024)} MB`,
      ].join("\n");
      break;
    }

    case "قرار": {
      reply = ["🤔 قراري ليك: أيوه 👍", "🤔 قراري ليك: لأ 👎"][Math.floor(Math.random() * 2)];
      break;
    }

    case "اختار": {
      const choices = argsText.split("|").map((item) => item.trim()).filter(Boolean);
      if (choices.length < 2) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام: .اختار اختيار أول | اختيار ثاني | اختيار ثالث";
      } else {
        const selected = choices[Math.floor(Math.random() * choices.length)];
        reply = "🎯 الاختيار العشوائي: " + selected;
      }
      break;
    }

    case "رتب_عشوائي": {
      const names = argsText.split("|").map((item) => item.trim()).filter(Boolean);
      if (names.length < 2) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام: .رتب_عشوائي اسم أول | اسم ثاني | اسم ثالث";
      } else {
        for (let i = names.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [names[i], names[j]] = [names[j], names[i]];
        }
        reply = "🔀 الترتيب العشوائي:\\n" + names.map((name, index) => (index + 1) + ". " + name).join("\\n");
      }
      break;
    }

    case "تحدي_الرياضيات": {
      const left = Math.floor(Math.random() * 20) + 1;
      const right = Math.floor(Math.random() * 20) + 1;
      reply = "🧠 تحدي الرياضيات\\nاحسب: " + left + " + " + right + " = ؟";
      break;
    }

    case "حقيقة": {
      const facts = [
        "حقيقة علمية: الضوء أسرع من الصوت بمراحل؛ لذلك نرى البرق قبل سماع الرعد.",
        "حقيقة علمية: قلب الإنسان يضخ الدم إلى أنحاء الجسم باستمرار.",
        "حقيقة علمية: الأخطبوط يمتلك ثلاثة قلوب.",
      ];
      reply = facts[Math.floor(Math.random() * facts.length)];
      break;
    }

    case "شعر": {
      reply = "بيتان من الشعر:\nيا صاحِ خُذْ من دربِ عزمِكَ منزلاً\nفالنورُ يولدُ حينَ تمضي مُقبِلاً";
      break;
    }

    case "مزاج": {
      const moods = [
        "مودك النهارده عالي والطاقة عندك جميلة ✨",
        "محتاج تشحن طاقتك شوية وتريح دماغك ☕",
        "مودك رايق ودماغك صافية، كمل يومك بابتسامة 🙂",
      ];
      reply = moods[Math.floor(Math.random() * moods.length)];
      break;
    }

    case "نسبة_مئوية": {
      const match = argsText.match(/^\s*(-?\d+(?:\.\d+)?)\s+من\s+(-?\d+(?:\.\d+)?)\s*$/);
      if (!match) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام: .نسبة_مئوية 25 من 200";
      } else {
        const part = Number(match[1]);
        const total = Number(match[2]);
        if (!Number.isFinite(part) || !Number.isFinite(total) || total === 0) {
          commandAllowed = false;
          reply = "⚠️ أدخل رقمين صحيحين، ويجب ألا يكون الرقم الثاني صفرًا.";
        } else {
          reply = "📊 النسبة المئوية: " + ((part / total) * 100).toFixed(2) + "%";
        }
      }
      break;
    }

    case "تحويل_تاريخ": {
      const match = argsText.match(/^\s*(\d{4})-(\d{2})-(\d{2})\s*$/);
      if (!match) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام: .تحويل_تاريخ YYYY-MM-DD";
      } else {
        const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
        if (Number.isNaN(date.getTime()) || date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1 || date.getUTCDate() !== Number(match[3])) {
          commandAllowed = false;
          reply = "⚠️ التاريخ غير صحيح.";
        } else {
          const gregorian = new Intl.DateTimeFormat("ar-EG", { dateStyle: "long", timeZone: "UTC" }).format(date);
          const hijri = new Intl.DateTimeFormat("ar-EG-u-ca-islamic", { dateStyle: "long", timeZone: "UTC" }).format(date);
          reply = "📅 التاريخ الميلادي: " + gregorian + "\n🌙 التاريخ الهجري: " + hijri;
        }
      }
      break;
    }

    case "سبوتيفاي":
    case "سبورت_فاي": {
      if (!argsText.trim()) {
        chargeQuota = false;
        resultCostType = "none";
        commandAllowed = false;
        reply = "🎵 اكتب اسم الأغنية أو رابط Spotify بعد الأمر.";
      } else {
        try {
          const result = await searchSpotifyApi(argsText);
          reply = buildSpotifyTextFallback(result.main, result.tracks, "." + resolvedName);
        } catch (error) {
          commandAllowed = false;
          reply = "⚠️ تعذر البحث في Spotify: " + (error instanceof Error ? error.message : "خطأ غير معروف");
        }
      }
      break;
    }

    case "ملصق":
    case "ملصق_متحرك": {
      const ownerFlag = isStickerOwner({
        userRole: user.role,
        senderPhone: ctx.senderPhone || user.phone,
        isFromMe: ctx.isFromMe,
        channel: ctx.channel,
      });
      const maxSeconds = getStickerMaxDurationSeconds(ownerFlag);
      const parsedSeconds = argsText.match(/^\s*(\d+(?:\.\d+)?)\s*$/);
      const duration = ctx.mediaDurationSeconds ?? (parsedSeconds ? Number(parsedSeconds[1]) : null);
      if (duration !== null) {
        const validation = validateStickerDuration({ durationSeconds: duration, isOwner: ownerFlag });
        commandAllowed = validation.ok;
        reply = validation.ok
          ? `✅ مدة الملصق مناسبة. الحد الأقصى لحسابك: ${maxSeconds} ثانية.`
          : validation.message;
      } else {
        reply = `🎨 أرسل صورة أو فيديو مع الأمر، أو اكتب .ملصق ${maxSeconds} للتحقق من الحد الأقصى. الحد الأقصى: ${maxSeconds} ثانية.`;
      }
      break;
    }

    case "ملصق_صوتي": {
      const ownerFlag = isStickerOwner({
        userRole: user.role,
        senderPhone: ctx.senderPhone || user.phone,
        isFromMe: ctx.isFromMe,
        channel: ctx.channel,
      });
      const maxSeconds = getAudioStickerMaxDurationSeconds(ownerFlag);
      const parsedSeconds = argsText.match(/^\s*(\d+(?:\.\d+)?)\s*$/);
      const duration = ctx.mediaDurationSeconds ?? (parsedSeconds ? Number(parsedSeconds[1]) : null);
      if (duration !== null) {
        const validation = validateAudioStickerDuration({ durationSeconds: duration, isOwner: ownerFlag });
        commandAllowed = validation.ok;
        reply = validation.ok
          ? `✅ مدة الملصق الصوتي مناسبة. الحد الأقصى لحسابك: ${maxSeconds} ثانية.`
          : validation.message;
      } else {
        reply = `🔊 أرسل فيديو أو صورة مع صوت، أو اكتب .ملصق_صوتي ${maxSeconds}. الحد الأقصى: ${maxSeconds} ثانية.`;
      }
      break;
    }

    case "نكتة": {
      const jokes = [
        "واحد راح للدكتور قاله: كل ما أشرب شاي عيني بتوجعني… قاله شيل المعلقة من الكوباية 😂",
        "مدرس رياضيات خلّف ولدين، سمّى واحد س والثاني ص عشان يكمّلوا المسألة 😄",
        "واحد اشترى سرير دورين… نام في الدور الأول وحلم إنه في الدور التاني 😂",
      ];
      reply = jokes[Math.floor(Math.random() * jokes.length)];
      break;
    }

    case "تسبيح": {
      const adhkar = [
        "سُبْحَانَ اللَّهِ وَبِحَمْدِهِ",
        "سُبْحَانَ اللَّهِ الْعَظِيمِ",
        "لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ",
        "أَسْتَغْفِرُ اللَّهَ وَأَتُوبُ إِلَيْهِ",
      ];
      reply = [
        "📿 *ورد التسبيح*",
        "",
        ...adhkar.map((dhikr, index) => `${index + 1}. ${dhikr}`),
        "",
        "🤍 خُد وقتك وكرر كل ذكر قدر ما تقدر.",
      ].join("\\n");
      break;
    }

    case "حكمة": {
      const wisdom = [
        "النجاح مش إنك متغلطش، النجاح إنك تتعلم من كل غلطة وتكمل.",
        "خطوة صغيرة كل يوم أحسن من انتظار البداية المثالية.",
        "الهدوء وقت الضغط قوة، والتفكير قبل القرار مكسب.",
      ];
      reply = wisdom[Math.floor(Math.random() * wisdom.length)];
      break;
    }

    case "يومي": {
      const result = claimDaily(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "اسبوعي": {
      const result = claimWeekly(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "عمل": {
      const result = doWork(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "استثمار": {
      const result = doInvest(ecoScope, argsText);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "تحويل": {
      const result = transferMoney(ecoScope, argsText);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "مستواي": {
      const result = getLevelCard(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "خبرتي": {
      const result = getXpCard(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "ترتيب": {
      const result = getGroupRank(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "مهام": {
      const result = getAndClaimMissions(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "إنجازاتي": {
      const result = getAchievements(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "ملفي": {
      const result = getMemberProfileCard(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "المتصدرين": {
      const result = getTop10Leaderboard(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "متجر": {
      const result = getStoreMenu();
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "شراء": {
      const result = buyStoreItem(ecoScope, argsText);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "بيع": {
      const result = sellStoreItem(ecoScope, argsText);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "حقيبتي": {
      const result = getInventory(ecoScope);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "هدية": {
      const result = giftStoreItem(ecoScope, argsText);
      commandAllowed = result.ok;
      reply = result.reply;
      break;
    }

    case "فلوسي": {
      const wallet = getWallet(ecoScope);
      reply = [wallet.reply, BRAND_NAME].join("\n\n");
      break;
    }

    case "شات": {
      chargeQuota = false;
      resultCostType = "none";
      const chatArg = argsText.trim();
      if (!chatArg) {
        reply = buildAiChatUsageMessage(".شات");
      } else if (/^(help|مساعدة)$/i.test(chatArg)) {
        reply = buildAiChatHelpMessage(".شات");
      } else if (/^(reset|تصفير)$/i.test(chatArg)) {
        const senderKey = ctx.senderJid || ctx.senderPhone || user.id;
        resetAiChatSession(senderKey);
        reply = buildAiChatResetMessage();
      } else {
        try {
          const result = await askAiChatWithMemory({
            senderKey: ctx.senderJid || ctx.senderPhone || user.id,
            question: chatArg,
            nowMs,
          });
          reply = buildAiChatSuccessMessage(chatArg, result.answer, ".شات");
        } catch (error) {
          commandAllowed = false;
          reply = buildAiChatErrorMessage(
            error instanceof Error ? error.message : "تعذر الاتصال بخدمة الذكاء الاصطناعي.",
            ".شات",
          );
        }
      }
      break;
    }

    case "ai":
    case "تلخيص":
    case "ترجمة":
    case "كود":
    case "صورة_ذكاء":
    case "تصميم": {
      const input = argsText.trim();
      const prompts: Record<string, { instruction: string; usage: string }> = {
        ai: { instruction: "أجب عن سؤال المستخدم بدقة وبالعربية، واذكر حدود معرفتك عند الحاجة.", usage: ".اسأل سؤالك" },
        تلخيص: { instruction: "لخص النص التالي بالعربية في نقاط واضحة مع الحفاظ على المعلومات الأساسية.", usage: ".لخص النص" },
        ترجمة: { instruction: "ترجم النص التالي ترجمة طبيعية دقيقة، وحدد اللغة المستهدفة من السياق أو من طلب المستخدم.", usage: ".ترجم النص أو اكتب اللغة المستهدفة" },
        كود: { instruction: "ساعد في البرمجة. اشرح الحل واكتب كودًا صحيحًا داخل كتلة كود، ولا تدّع تشغيله.", usage: ".كود وصف المطلوب" },
        صورة_ذكاء: { instruction: "حوّل وصف المستخدم إلى تصور بصري تفصيلي جاهز لمولد صور، مع تحديد الموضوع والإضاءة والألوان والتكوين. لا تدّع إنشاء صورة فعلية.", usage: ".تخيل وصف الصورة" },
        تصميم: { instruction: "أنشئ تصورًا احترافيًا لشعار أو بانر وفق الطلب، مع اقتراح الألوان والخطوط والتكوين. لا تدّع إنشاء ملف صورة.", usage: ".شعار اسم المشروع ووصفه" },
      };
      const config = prompts[resolvedName];
      if (!input) {
        commandAllowed = false;
        reply = `⚠️ الاستخدام: ${config.usage}`;
      } else {
        const aiResult = await runTextAiPrompt({ prompt: input, systemInstruction: config.instruction });
        if (!aiResult.ok) {
          commandAllowed = false;
          reply = aiResult.message;
        } else {
          reply = aiResult.text.slice(0, 12000);
        }
      }
      break;
    }
    case "مسلسل": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp") {
        commandAllowed = false;
        reply = "⚠️ أمر .مسلسل متاح حاليًا من واتساب فقط.";
        break;
      }
      const match = argsText.match(/^(.{2,100}?)\s+(?:الحلقة\s*)?(\d{1,4})$/u);
      if (!match) {
        commandAllowed = false;
        reply = "📺 الاستخدام: .مسلسل اسم المسلسل رقم الحلقة";
        break;
      }
      try {
        const episodeNumber = Number(match[2]);
        const episode = await findLicensedEpisode(match[1], episodeNumber);
        if (!episode) {
          commandAllowed = false;
          reply = "📺 لم أجد الحلقة كملف فيديو بترخيص واضح يسمح بإعادة التوزيع. لن أرسل نسخًا غير مرخصة.";
        } else {
          mediaAttachment = {
            buffer: episode.buffer,
            fileName: episode.fileName,
            caption: `📺 ${episode.title}\nالحلقة ${episodeNumber}\nالمصدر: Internet Archive\nالترخيص: ${episode.license}\n— ROSSI & HITLAR`,
          };
          reply = "📺 تم العثور على نسخة مرخصة، جاري إرسال ملف الحلقة...";
        }
      } catch (error) {
        commandAllowed = false;
        reply = error instanceof Error ? error.message : "تعذر البحث عن الحلقة حاليًا.";
      }
      break;
    }
    case "ترحيب_المجموعة": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup || !ctx.chatJid) {
        commandAllowed = false;
        reply = "⚠️ أمر .ترحيب يعمل داخل جروب واتساب فقط.";
      } else {
        const value = argsText.trim();
        if (!value) {
          const current = db.prepare("SELECT welcome_enabled, welcome_text FROM group_settings WHERE group_jid = ?").get(ctx.chatJid) as { welcome_enabled: number; welcome_text: string | null } | undefined;
          reply = current?.welcome_enabled
            ? `✅ الترحيب مفعّل. الرسالة: ${current.welcome_text || "الافتراضية"}\nلتغييرها: .ترحيب نص الرسالة\nللإيقاف: .ترحيب ايقاف`
            : "🔕 الترحيب المخصص متوقف. اكتب .ترحيب نص الرسالة لتفعيله.";
        } else if (/^(ايقاف|إيقاف|off)$/i.test(value)) {
          db.prepare("INSERT INTO group_settings (group_jid, welcome_enabled, updated_at) VALUES (?, 0, ?) ON CONFLICT(group_jid) DO UPDATE SET welcome_enabled = 0, updated_at = excluded.updated_at").run(ctx.chatJid, nowMs);
          reply = "🔕 تم إيقاف الترحيب التلقائي لهذا الجروب.";
        } else {
          db.prepare("INSERT INTO group_settings (group_jid, welcome_enabled, welcome_text, updated_at) VALUES (?, 1, ?, ?) ON CONFLICT(group_jid) DO UPDATE SET welcome_enabled = 1, welcome_text = excluded.welcome_text, updated_at = excluded.updated_at").run(ctx.chatJid, value.slice(0, 800), nowMs);
          reply = "✅ تم حفظ رسالة الترحيب وتفعيلها لهذا الجروب. استخدم {name} لاسم العضو و{group} لاسم الجروب.";
        }
      }
      break;
    }
    case "صورة": {
      chargeQuota = false;
      resultCostType = "none";
      commandAllowed = false;
      reply = "⚠️ ميزة الصور غير مفعّلة بالكامل حاليًا.";
      break;
    }


    case "شخصيتك": {
      const personality = handlePersonalityCommand({
        groupJid: ctx.chatJid || `dm:${user.id}`,
        senderId: ctx.senderJid || ctx.senderPhone || user.id,
        senderName: ctx.senderName || user.display_name || "عضو",
        argsText,
        nowMs,
      });
      commandAllowed = personality.ok;
      reply = personality.reply;
      break;
    }
    case "قوانين": {
      chargeQuota = false;
      reply = [
        "📜 *قوانين المجموعة*",
        "1. احترام جميع الأعضاء وعدم الإساءة.",
        "2. منع السبام والإعلانات والروابط الضارة.",
        "3. عدم نشر محتوى مخالف أو انتهاك خصوصية الآخرين.",
        "4. الالتزام بتعليمات مشرفي المجموعة.",
        "5. استخدام الأوامر بشكل مسؤول.",
        "",
        "يمكن للمشرفين تخصيص القوانين لاحقًا."
      ].join("\\n");
      break;
    }
    case "تصويت": {
      chargeQuota = false;
      const parts = argsText.split("|").map((part) => part.trim()).filter(Boolean);
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أمر .تصويت يعمل داخل مجموعات واتساب فقط.";
      } else if (parts.length < 3 || parts.length > 13) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام: .تصويت السؤال | الخيار الأول | الخيار الثاني (حتى 12 خيارًا).";
      } else {
        whatsappAction = { type: "poll", text: parts[0], options: parts.slice(1) };
        reply = "📊 جاري إنشاء التصويت...";
      }
      break;
    }
    case "حظي": {
      const percentage = Math.floor(Math.random() * 101);
      const mood = percentage >= 80 ? "يومك مبشر جدًا 🍀" : percentage >= 50 ? "حظك متوسط، خليك متفائل ✨" : "خدها بهدوء ومتستعجلش 🌱";
      reply = `🍀 نسبة حظك النهارده: *${percentage}%*\\n${mood}\\n(للتسلية فقط)`;
      break;
    }
    case "مين": {
      if (!ctx.isGroup || !ctx.groupParticipants?.length) {
        commandAllowed = false;
        reply = "⚠️ أمر .مين يعمل داخل مجموعة واتساب فيها أعضاء متاحون.";
      } else {
        const candidates = ctx.groupParticipants.filter((jid) => jid && !jid.includes("status@"));
        const selected = candidates[Math.floor(Math.random() * candidates.length)];
        if (!selected) {
          commandAllowed = false;
          reply = "ℹ️ مفيش أعضاء متاحين للاختيار.";
        } else {
          replyMentions = [selected];
          reply = `🎯 الاختيار العشوائي وقع على @${selected.split("@")[0].split(":")[0]}!`;
        }
      }
      break;
    }
    case "ميمز": {
      const subject = argsText.trim();
      if (!subject) {
        commandAllowed = false;
        reply = "😂 الاستخدام: .ميمز اكتب الموقف أو العبارة اللي عايز تعمل منها ميم.";
      } else {
        const templates = [
          `لما ${subject} يحصل وأنا عامل نفسي مش واخد بالي 😂`,
          `أنا قبل ${subject}: 😎\\nأنا بعد ${subject}: 💀`,
          `توقعت ${subject} يبقى سهل... طلع محتاج صبر 😂`,
        ];
        reply = `🤣 *ميمز ROSSI & HITLAR*\\n\\n${templates[Math.floor(Math.random() * templates.length)]}`;
      }
      break;
    }
    case "دمج": {
      const parts = argsText.split("|").map((part) => part.trim()).filter(Boolean);
      if (parts.length !== 2) {
        commandAllowed = false;
        reply = "🖼️ الاستخدام الحالي: .دمج النص الأول | النص الثاني\\nدمج الصور يحتاج إرسال صورتين معًا، وده لسه مش مدعوم في مسار الرسائل الحالي.";
      } else {
        reply = `🧩 *النص المدمج*\\n${parts[0]}\\n────────────\\n${parts[1]}`;
      }
      break;
    }

    case "توافق": {
      const names = argsText.split("|").map((part) => part.trim()).filter(Boolean);
      if (names.length !== 2) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام الصحيح: .توافق الاسم الأول | الاسم الثاني";
      } else {
        const seed = [...names.join("|")].reduce((sum, char) => sum + char.charCodeAt(0), 0);
        const percentage = 50 + (seed % 51);
        reply = "💞 نسبة التوافق بين " + names[0] + " و" + names[1] + ": " + percentage + "%";
      }
      break;
    }

    case "تحويل_وحدة": {
      const match = argsText.match(/^\s*(-?\d+(?:\.\d+)?)\s*(km|كيلومتر|m|متر|cm|سم|kg|كجم|g|جرام|mile|ميل)\s*(?:إلى|الى|to)\s*(km|كيلومتر|m|متر|cm|سم|kg|كجم|g|جرام|mile|ميل)\s*$/i);
      const units: Record<string, { dimension: string; factor: number; label: string }> = {
        km: { dimension: "length", factor: 1000, label: "كم" },
        كيلومتر: { dimension: "length", factor: 1000, label: "كم" },
        m: { dimension: "length", factor: 1, label: "متر" },
        متر: { dimension: "length", factor: 1, label: "متر" },
        cm: { dimension: "length", factor: 0.01, label: "سم" },
        سم: { dimension: "length", factor: 0.01, label: "سم" },
        mile: { dimension: "length", factor: 1609.344, label: "ميل" },
        ميل: { dimension: "length", factor: 1609.344, label: "ميل" },
        kg: { dimension: "mass", factor: 1000, label: "كجم" },
        كجم: { dimension: "mass", factor: 1000, label: "كجم" },
        g: { dimension: "mass", factor: 1, label: "جرام" },
        جرام: { dimension: "mass", factor: 1, label: "جرام" },
      };
      if (!match) {
        commandAllowed = false;
        reply = "⚠️ الاستخدام: .تحويل_وحدة 5 km إلى متر";
      } else {
        const [, rawValue, fromRaw, toRaw] = match;
        const from = units[fromRaw.toLowerCase()];
        const to = units[toRaw.toLowerCase()];
        if (!from || !to || from.dimension !== to.dimension) {
          commandAllowed = false;
          reply = "⚠️ لا يمكن التحويل بين وحدتين من نوعين مختلفين.";
        } else {
          const converted = (Number(rawValue) * from.factor) / to.factor;
          reply = "🔄 نتيجة التحويل: " + rawValue + " " + from.label + " = " + Number(converted.toFixed(6)) + " " + to.label;
        }
      }
      break;
    }
    default: {
      if (resolvedName === "الأخطاء") {
        const rows = db
          .prepare(
            `SELECT level, source, message, created_at
             FROM system_logs
             WHERE level IN ('warn', 'error')
             ORDER BY created_at DESC
             LIMIT 5`,
          )
          .all() as Array<{
          level: string;
          source: string;
          message: string;
          created_at: number;
        }>;
        reply = rows.length
          ? [
              "🚨 *آخر الأخطاء:*",
              ...rows.map(
                (r) =>
                  `• [${r.level}] ${r.message} (${formatCairoDateTime(r.created_at)})`,
              ),
            ].join("\n")
          : "✅ لا توجد أخطاء مسجلة.";
      } else if (resolvedName === "المشتركون") {
        const rows = db
          .prepare(
            `SELECT display_name, phone, vip_expires_at
             FROM users
             WHERE plan = 'vip'
             LIMIT 20`,
          )
          .all() as Array<{
          display_name: string | null;
          phone: string | null;
          vip_expires_at: number | null;
        }>;
        reply = rows.length
          ? [
              `👑 *مشتركو VIP (${rows.length}):*`,
              ...rows.map(
                (u) =>
                  `• ${u.display_name ?? "مستخدم"} (${u.phone ?? "—"})`,
              ),
            ].join("\n")
          : "لا يوجد مشتركون VIP حالياً.";
      } else if (resolvedName === "الطلبات") {
        const rows = db
          .prepare(
            `SELECT order_code, amount_egp
             FROM payment_requests
             WHERE status = 'pending'
             ORDER BY created_at DESC
             LIMIT 15`,
          )
          .all() as Array<{ order_code: string; amount_egp: number }>;
        reply = rows.length
          ? [
              `🧾 *الطلبات المعلقة (${rows.length}):*`,
              ...rows.map(
                (o) => `• \`${o.order_code}\` — ${o.amount_egp} ج.م`,
              ),
            ].join("\n")
          : "✅ لا توجد طلبات معلقة.";
      } else if (resolvedName === "حظر_حساب") {
        const targetPhone = normalizePhone(argsText);
        if (!targetPhone) {
          commandAllowed = false;
          reply = `⚠️ الاستخدام: \`${resolvedName} <رقم الهاتف>\``;
        } else {
          const isBan = resolvedName === "حظر_حساب";
          db.prepare(
            "UPDATE users SET is_banned = ?, updated_at = ? WHERE phone = ?",
          ).run(isBan ? 1 : 0, nowMs, targetPhone);
          reply = isBan
            ? `🚫 تم حظر الحساب \`${targetPhone}\`.`
            : `✅ تم فك الحظر عن الحساب \`${targetPhone}\`.`;
        }
      } else if (resolvedName === "العملاء") {
        const users = (
          db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }
        ).c;
        const sessions = (
          db.prepare("SELECT COUNT(*) AS c FROM whatsapp_sessions").get() as {
            c: number;
          }
        ).c;
        const orders = (
          db.prepare("SELECT COUNT(*) AS c FROM payment_requests").get() as {
            c: number;
          }
        ).c;
        const tg = await getTelegramStatus();
        const isTgRunning =
          tg.state === "running_polling" || tg.state === "running_webhook";
        reply = [
          "👥 *ملخص العملاء:*",
          `• المستخدمون: ${users} | الجلسات: ${sessions} | الطلبات: ${orders}`,
          `• تيليجرام: ${tg.configured ? (isTgRunning ? "يعمل" : "متوقف") : "غير مهيأ"}`,
        ].join("\n");
      } else if (resolvedName === "تنظيف_الكاش") {
        clearRateLimitBucketsForTest();
        PENDING_QUIZZES.clear();
        reply = "✅ تم تنظيف الكاش ومؤقتات Rate Limit.";
      } else if (resolvedName === "إذاعة") {
        const broadcastText = argsText.trim();
        if (!broadcastText) {
          commandAllowed = false;
          reply = "⚠️ الاستخدام: ." + resolvedName + " <نص الرسالة>";
        } else {
          const users = db
            .prepare("SELECT id FROM users WHERE is_banned = 0")
            .all() as Array<{ id: string }>;
          for (const u of users) {
            createNotification(
              u.id,
              BRAND_NAME,
              broadcastText.slice(0, 500),
              "info",
            );
          }
          reply = "📢 تم إرسال الإشعار إلى " + users.length + " مستخدم.";
        }
      } else {
        chargeQuota = false;
        reply = `⚙️ الأمر \`${resolvedName}\` مسجل في الكتالوج؛ أضف منطق التنفيذ الخاص به داخل \`engine.ts\`.`;
      }
      break;
    }
  }

  if (chargeQuota && commandAllowed && resultCostType !== "none") {
    commitQuotaConsumption(user.id, resultCostType, nowMs, ctx.skipRateWindow === true);
  }

  if (commandAllowed) {
    db.prepare(
      "UPDATE command_registry SET usage_count = usage_count + 1, updated_at = ? WHERE name = ?",
    ).run(nowMs, resolvedName);
    writeAuditLog({
      actorId: user.id,
      actorLabel: user.display_name || user.username || user.id,
      channel: ctx.channel,
      action: `command:${resolvedName}`,
      targetType: "command",
      targetId: resolvedName,
      details: { query: argsText.slice(0, 200) },
      nowMs,
    });
  }

  return {
    handled: true,
    allowed: commandAllowed,
    commandName: resolvedName,
    costType: resultCostType,
    reply,
    mentionedJids: replyMentions,
    kickTargetJid,
    groupAdminAction,
    profilePhotoTargetJid,
    whatsappAction,
    mediaAttachment,
    quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs, undefined, isUnlimitedOwner),
  };
}
