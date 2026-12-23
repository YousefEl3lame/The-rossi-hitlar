import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { BRAND_NAME } from "../config.ts";
import { formatPhoneDisplay, generateId } from "../crypto.ts";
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
  AUDIO_STICKER_MAX_SECONDS_OWNER,
  AUDIO_STICKER_MAX_SECONDS_USER,
  getAudioStickerMaxDurationSeconds,
  getStickerMaxDurationSeconds,
  isStickerOwner,
  STICKER_MAX_SECONDS_OWNER,
  STICKER_MAX_SECONDS_USER,
  validateAudioStickerDuration,
  validateStickerDuration,
} from "../services/sticker.ts";
import { getTelegramStatus } from "../services/telegram.ts";
import { broadcastTextToConnectedGroups, joinWhatsappGroupByInvite } from "../services/whatsapp.ts";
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
      | "random_group_raid";
    targetJids?: string[];
    text?: string;
    inviteCode?: string;
    maxAddCount?: number;
    quota?: {
      allowed: boolean;
      current: number;
      limit: number;
      isOwner: boolean;
    };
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
      const parsed = JSON.parse(fs.readFileSync(GROUP_RAID_USAGE_FILE, "utf8"));
      if (parsed && parsed.date === today && typeof parsed.users === "object") {
        store = { date: today, users: parsed.users };
      }
    }
    const current = Number(store.users[key] || 0);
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
  return match ? match[1] : null;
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
    const who = formatPhoneDisplay(meta?.senderPhone) || meta?.userDisplay || "مستخدم";

    const lines = [
      `╔👑 *${BRAND_NAME}* 👑╗`,
      "│",
      "│ 🔒 الأوامر متاحة حسب الصلاحيات",
      "│ ℹ️ .menu <رقم القسم> للدليل",
      "│",
      "│ ╶ البادئة: .",
      `│ 👤 المستخدم: ${who}`,
      `│ 🕒 التوقيت: ${formatCairoDateTime(nowMs)}`,
      `│ 📦 الأوامر: ${all.length}`,
      `│ 💾 الرام: ${usedMemGb} جيجا / ${totalMemGb} جيجا (RSS ${(mem.rss / 1024 / 1024).toFixed(0)} MB)`,
      `│ ⏳ التشغيل: ${upMin}م ${upSec}ث`,
      `│ 🖥️ المنصة: ${os.platform()} (${os.arch()})`,
      "│",
      "├ 📋 *أقسام الأوامر*",
      ...[...byCategory.entries()].map(([cat, count]) => `│ • ${cat} (${count})`),
      "│",
      "│ ⚡ أبرز الأوامر: .تطير-جروبات | .حصتي | .vip | .ai",
      "│ 💡 مثال: .menu 2 لعرض أوامر القسم الثاني",
      "╚👑 *ROSSI & HITLAR* 👑╝",
    ];
    return lines.join("\n");
  }

  const sectionNumber = Number(String(categoryFilter).trim());
  if (!Number.isInteger(sectionNumber) || sectionNumber < 1 || sectionNumber > 14) {
    return "⚠️ رقم القسم غير صحيح. الأقسام المتاحة من 1 إلى 14. اكتب .اوامر لعرض القائمة.";
  }
  const sectionPrefix = `${sectionNumber}.`;
  const seen = new Set<string>();
  const matched = all.filter((command) => {
    if (!command.category.startsWith(sectionPrefix) || seen.has(command.name)) return false;
    seen.add(command.name);
    return true;
  });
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

export async function executeBotCommand(ctx: CommandContext): Promise<CommandResult> {
  syncCommandsToDatabase();
  const nowMs = ctx.nowMs ?? Date.now();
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

    return {
      handled: true,
      allowed: true,
      commandName: "تطير-جروبات",
      costType: "none",
      reply: `⏳ جاري تجهيز تنفيذ أمر تطير الجروبات للكود ${inviteCode} (استخدامك اليوم: ${quota.current}/${quota.limit}).`,
      whatsappAction: {
        type: "random_group_raid",
        inviteCode,
        maxAddCount: 100,
        quota,
      },
      quotaSnapshot: getUserQuotaSnapshot(ctx.userId, nowMs),
    };
  }

  if (["menu", "اوامر", "help", "قائمة"].includes(token.toLowerCase())) {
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
    case "انذارات":
    case "ازالة_انذار": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ الأمر يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ لازم تكون مشرفًا في الجروب لاستخدام أوامر الإنذارات.";
        break;
      }
      const rawTarget = ctx.mentionedJids?.[0];
      const target = rawTarget?.replace(/:\d+(?=@)/, "");
      const participants = (ctx.groupParticipants || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      if (!target || !participants.includes(target)) {
        commandAllowed = false;
        reply = `⚠️ منشن العضو أو رد على رسالته. مثال: .${def.name} @العضو`;
        break;
      }
      const row = db
        .prepare("SELECT count FROM group_warnings WHERE group_jid = ? AND member_jid = ?")
        .get(ctx.chatJid || "", target) as { count: number } | undefined;
      if (def.name === "انذارات") {
        chargeQuota = false;
        replyMentions = [target];
        reply = row
          ? `⚠️ @${target.split("@")[0]} عليه *${row.count}/3* تحذيرات في المجموعة.`
          : `✅ @${target.split("@")[0]} ليس عليه أي تحذيرات مسجلة.`;
        break;
      }
      if (!row || row.count <= 0) {
        commandAllowed = false;
        reply = "ℹ️ العضو ده مفيش عليه إنذارات لإزالتها.";
        break;
      }
      const nextCount = row.count - 1;
      if (nextCount === 0) {
        db.prepare("DELETE FROM group_warnings WHERE group_jid = ? AND member_jid = ?").run(
          ctx.chatJid || "",
          target,
        );
      } else {
        db.prepare(
          "UPDATE group_warnings SET count = ?, updated_at = ? WHERE group_jid = ? AND member_jid = ?",
        ).run(nextCount, nowMs, ctx.chatJid || "", target);
      }
      replyMentions = [target];
      reply = `✅ تم حذف إنذار واحد عن @${target.split("@")[0]}. المتبقي: *${nextCount}/3*.`;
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
    case "فحص_السرعة":
      chargeQuota = false;
      reply = `⚡ حالة ${BRAND_NAME}: نشط ويعمل بكفاءة\n⏱️ توقيت القاهرة: ${formatCairoDateTime(nowMs)}\n💎 باقتك: ${user.plan === "vip" ? "VIP" : "مجانية"}`;
      break;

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
        "            ✦ ━━━━━━ 👑 ━━━━━━ ✦",
        "",
        "          *آلمطورين  بيسسلمــــــــــــــو عليكوا*",
        "",
        "              ✦ ━━━━━━━━━━━━ ✦",
        "",
        "🔥   يوسسف𝒀𝑶𝑼𝑺𝑬𝑭 𝗘𝗟 𝗥𝗢𝗦𝗦𝗜 メـ ءآلَ روًُسًــــــــي 🔥",
        "🔥         𝑯𝑰𝑻𝑨𝑳𝑹         🔥",
      ].join("\n");
      break;

    case "المطور":
      chargeQuota = false;
      reply = [
        "👑 𝑹𝑶𝑺𝑺𝑰 & 𝑯𝑰𝑻𝑳𝑨𝑹 | 𝐃𝐄𝐕𝐄𝐋𝐎𝐏𝐄𝐑𝐒",
        "",
        "👑 المطور الأول: يوسف بيه",
        "📱 الرقم: 01140554100",
        "💬 واتساب: https://wa.me/201140554100",
        "",
        "⚜️ المطور الثاني: معتز بيه",
        "📱 الرقم: 01123785198",
        "💬 واتساب: https://wa.me/201123785198",
        "",
        "╰─『 𝑹𝑶𝑺𝑺𝑰 & 𝑯𝑰𝑻𝑳𝑨𝑹 』",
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
      const hours = Math.floor(uptime / 3600);
      const minutes = Math.floor((uptime % 3600) / 60);
      reply = [
        "🖥️ *معلومات السيرفر الفعلية*",
        `• Node.js: ${process.version}`,
        `• وقت التشغيل: ${hours}س ${minutes}د`,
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
      reply = `💾 حالة قاعدة البيانات: ${healthy ? "سليمة" : "تحتاج مراجعة"}\n👥 المستخدمون: ${usersCount}\n📱 جلسات واتساب المسجلة: ${sessionsCount}\n⚠️ هذا الفحص لا ينشئ ملف نسخة احتياطية؛ لم يتم الادعاء بإنشاء نسخة غير موجودة.`;
      if (!healthy) commandAllowed = false;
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
                `${index + 1}. ${row.label || "جلسة واتساب"} — ${row.connected_phone ? formatPhoneDisplay(row.connected_phone) : "بدون رقم"}\n   الحالة: ${row.status === "connected" ? "🟢 متصلة" : "⚪ " + row.status}`,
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
        ? `📢 *اكتملت إذاعة جروبات واتساب*\n• الجروبات المكتشفة: ${result.groups}\n• تم الإرسال: ${result.sent}\n• فشل الإرسال: ${result.failed}`
        : "⚠️ لم يتم العثور على جروبات متاحة من جلسات واتساب المتصلة.";
      break;
    }
    case "سيرفر": {
      chargeQuota = false;
      const mem = process.memoryUsage();
      const totalMem = os.totalmem();
      const usedMem = totalMem - os.freemem();
      const uptimeSeconds = Math.floor(process.uptime());
      const days = Math.floor(uptimeSeconds / 86400);
      const hours = Math.floor((uptimeSeconds % 86400) / 3600);
      const minutes = Math.floor((uptimeSeconds % 3600) / 60);
      const sessions = db
        .prepare(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'connected' THEN 1 ELSE 0 END) AS connected FROM whatsapp_sessions",
        )
        .get() as { total: number; connected: number | null };
      const usersCount = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
      const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + " MB";
      reply = [
        "🖥️ *ROSSI & HITLAR — حالة السيرفر*",
        `• وقت تشغيل العملية: ${days} يوم، ${hours} ساعة، ${minutes} دقيقة`,
        `• ذاكرة العملية RSS: ${mb(mem.rss)}`,
        `• Heap المستخدم: ${mb(mem.heapUsed)} / ${mb(mem.heapTotal)}`,
        `• ذاكرة النظام المستخدمة: ${mb(usedMem)} / ${mb(totalMem)}`,
        `• المعالجات: ${os.cpus().length}`,
        `• المستخدمون: ${usersCount}`,
        `• جلسات واتساب: ${sessions.connected ?? 0}/${sessions.total} متصلة`,
        `• Node.js: ${process.version} — ${os.platform()} ${os.arch()}`,
      ].join("\n");
      break;
    }
    case "كشف_امر": {
      chargeQuota = false;
      const query = argsText.trim().replace(/^\./, "").toLowerCase();
      if (!query) {
        reply = "🔎 الاستخدام: .كشف_امر <اسم الأمر أو الاختصار>\nمثال: .كشف ملصق";
        break;
      }
      const match = getAllCommandDefinitions().find(
        (item) =>
          item.name.toLowerCase() === query ||
          item.aliases.some((alias) => alias.toLowerCase() === query),
      );
      if (!match) {
        reply = `❌ لم أجد الأمر "${query}". اكتب .اوامر لمراجعة القائمة.`;
        break;
      }
      reply = [
        "🔎 *نتيجة البحث عن الأمر*",
        `• الاسم: .${match.name}`,
        `• القسم: ${match.category}`,
        `• الوصف: ${match.description}`,
        `• الصلاحية: ${match.requiresOwner ? "المالك فقط" : match.requiresGroupAdmin ? "مشرف المجموعة" : "متاح حسب إعدادات الأمر"}`,
        `• الاختصارات: ${match.aliases.length ? match.aliases.map((alias) => "." + alias).join(" ، ") : "لا يوجد"}`,
      ].join("\n");
      break;
    }
    case "فحص_النظام": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      const integrity = db.pragma("quick_check") as Array<{ quick_check?: string }>;
      const healthy = integrity.length > 0 && integrity.every((r) => r.quick_check === "ok");
      const usersCount = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
      const sessionsCount = (
        db.prepare("SELECT COUNT(*) AS c FROM whatsapp_sessions").get() as { c: number }
      ).c;
      const connected = (
        db
          .prepare("SELECT COUNT(*) AS c FROM whatsapp_sessions WHERE status = 'connected'")
          .get() as { c: number }
      ).c;
      const errors = (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM system_logs WHERE level = 'error' AND created_at >= ?",
          )
          .get(nowMs - 24 * 60 * 60 * 1000) as { c: number }
      ).c;
      reply = `🩺 *فحص النظام*\n• SQLite: ${healthy ? "سليم" : "فشل الفحص"}\n• المستخدمون: ${usersCount}\n• جلسات واتساب: ${connected}/${sessionsCount} متصلة\n• أخطاء آخر 24 ساعة: ${errors}`;
      if (!healthy) commandAllowed = false;
      break;
    }
    case "تقرير_الامان": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      const events = db
        .prepare(
          "SELECT bucket, scope, detail, created_at FROM rate_limit_events ORDER BY created_at DESC LIMIT 8",
        )
        .all() as Array<{ bucket: string; scope: string; detail: string; created_at: number }>;
      reply = events.length
        ? "🛡️ *آخر أحداث الحماية وتحديد المعدل*\n" +
          events
            .map(
              (r) =>
                `• ${r.bucket} — ${r.scope}: ${r.detail.slice(0, 100)} — ${formatCairoDateTime(r.created_at)}`,
            )
            .join("\n")
        : "✅ لا توجد أحداث حماية مسجلة مؤخرًا.";
      break;
    }
    case "المشتركين": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      const rows = db
        .prepare(
          "SELECT display_name, phone, vip_expires_at FROM users WHERE plan = 'vip' AND vip_expires_at > ? ORDER BY vip_expires_at ASC LIMIT 30",
        )
        .all(nowMs) as Array<{
        display_name: string;
        phone: string | null;
        vip_expires_at: number;
      }>;
      reply = rows.length
        ? "💎 *مشتركو VIP النشطون*\n" +
          rows
            .map(
              (r, i) =>
                `${i + 1}. ${r.display_name} — ${formatPhoneDisplay(r.phone)} — ينتهي ${formatCairoDateTime(r.vip_expires_at)}`,
            )
            .join("\n")
        : "لا يوجد مشتركون VIP نشطون حاليًا.";
      break;
    }
    case "الطلبات_المعلقة": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      const rows = db
        .prepare(
          "SELECT order_code, user_id, amount_egp, whatsapp_number, created_at FROM payment_requests WHERE status = 'Pending' ORDER BY created_at ASC LIMIT 20",
        )
        .all() as Array<{
        order_code: string;
        user_id: string;
        amount_egp: number;
        whatsapp_number: string | null;
        created_at: number;
      }>;
      reply = rows.length
        ? "⏳ *طلبات الدفع المعلقة*\n" +
          rows
            .map(
              (r) =>
                `• ${r.order_code} — ${r.amount_egp} ج.م — ${r.whatsapp_number || r.user_id} — ${formatCairoDateTime(r.created_at)}`,
            )
            .join("\n")
        : "✅ لا توجد طلبات دفع معلقة.";
      break;
    }
    case "حظر_حساب":
    case "فك_حظر_حساب": {
      chargeQuota = false;
      if (!hasOwnerPrivilege) {
        commandAllowed = false;
        reply = "⛔ الأمر مخصص للمالك فقط.";
        break;
      }
      if (!argsText.trim()) {
        commandAllowed = false;
        reply = `الاستخدام: .${def.name} <معرف المستخدم أو البريد أو اسم المستخدم أو الهاتف>`;
        break;
      }
      const key = argsText.trim();
      const target = db
        .prepare(
          "SELECT id, display_name, role, is_banned FROM users WHERE id = ? OR username = ? OR email = ? OR phone = ? LIMIT 1",
        )
        .get(key, key, key, key) as
        | { id: string; display_name: string; role: string; is_banned: number }
        | undefined;
      if (!target) {
        commandAllowed = false;
        reply = "❌ لم يتم العثور على الحساب المطلوب.";
        break;
      }
      if (target.role === "owner" || target.id === user.id) {
        commandAllowed = false;
        reply = "⛔ لا يمكن حظر حساب المالك أو حسابك الحالي.";
        break;
      }
      const ban = def.name === "حظر_حساب";
      db.prepare("UPDATE users SET is_banned = ?, ban_reason = ?, updated_at = ? WHERE id = ?").run(
        ban ? 1 : 0,
        ban ? "تم الحظر بواسطة مالك المنصة" : null,
        nowMs,
        target.id,
      );
      reply = ban
        ? `🚫 تم حظر حساب ${target.display_name} بنجاح.`
        : `✅ تم فك حظر حساب ${target.display_name} وإعادة تفعيله.`;
      break;
    }

    case "احصائيات_المنصة": {
      chargeQuota = false;
      const totalUsers = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c;
      const vipUsers = (
        db.prepare("SELECT COUNT(*) AS c FROM users WHERE plan = 'vip'").get() as { c: number }
      ).c;
      const pendingPay = (
        db.prepare("SELECT COUNT(*) AS c FROM payment_requests WHERE status = 'Pending'").get() as {
          c: number;
        }
      ).c;
      const rev = (
        db
          .prepare(
            "SELECT COALESCE(SUM(amount_egp), 0) AS s FROM payment_requests WHERE status = 'Approved'",
          )
          .get() as { s: number }
      ).s;
      reply = `👑 إحصائيات المنصة:\n👥 المستخدمون: ${totalUsers}\n💎 VIP نشط: ${vipUsers}\n⏳ طلبات معلقة: ${pendingPay}\n💰 الإيرادات: ${rev} EGP`;
      break;
    }
    case "حالة_التيليجرام": {
      chargeQuota = false;
      const tg = getTelegramStatus();
      reply = `🤖 حالة تيليجرام: ${tg.state}${tg.username ? ` (@${tg.username})` : ""}${tg.lastError ? `\n⚠️ ${tg.lastError}` : ""}`;
      break;
    }
    case "تنظيف_كاش":
      chargeQuota = false;
      clearRateLimitBucketsForTest();
      reply = "🧹 تم تنظيف الذاكرة المؤقتة ومؤشرات الحماية بنجاح.";
      break;
    case "اذاعة": {
      chargeQuota = false;
      if (!argsText) {
        reply = "الاستخدام: .اذاعة <نص الرسالة>";
      } else {
        const allUsers = db.prepare("SELECT id FROM users WHERE is_banned = 0").all() as Array<{
          id: string;
        }>;
        for (const u of allUsers) {
          createNotification(u.id, "إشعار عام من الإدارة", argsText, "info", nowMs);
        }
        reply = `📢 تم إرسال الإشعار إلى ${allUsers.length} مستخدم على المنصة.`;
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
      const promptMap: Record<string, string> = {
        ai: argsText,
        تلخيص: `لخّص النص التالي في نقاط دقيقة وواضحة بالعربية:\n${argsText}`,
        ترجمة: `ترجم النص التالي بدقة مع الحفاظ على المعنى (إلى العربية إن كان أجنبياً أو الإنجليزية إن كان عربياً):\n${argsText}`,
        كتابة_مقال: `اكتب مقالاً منظماً ومختصراً بالعربية حول: ${argsText}`,
        تدقيق: `صحح الأخطاء الإملائية والنحوية في النص التالي واعرضه منقحاً:\n${argsText}`,
        كود: `اكتب أو اشرح الكود المطلوب بوضوح:\n${argsText}`,
        تحليل_بيانات: `حلل المعطيات التالية وقدّم خلاصة عملية:\n${argsText}`,
        افكار: `اقترح 5 أفكار عملية ومبتكرة حول: ${argsText}`,
        سيرة_ذاتية: `صُغ نبذة سيرة ذاتية احترافية بناءً على: ${argsText}`,
        رد_احترافي: `اكتب رداً رسمياً مهذباً على الرسالة التالية:\n${argsText}`,
        ويكي: `قدّم ملخصاً معرفياً موثقاً ومختصراً حول: ${argsText}`,
        تفسير_حلم: `قدّم قراءة رمزية لطيفة ومختصرة دون جزم لهذا الحلم:\n${argsText}`,
        تلخيص_اجتماع: `رتّب ملاحظات الاجتماع التالية في بنود وقرارات:\n${argsText}`,
        وصف_منتج: `اكتب وصفاً تسويقياً جذاباً للمنتج التالي:\n${argsText}`,
      };
      const aiRes = await runTextAiPrompt({ prompt: promptMap[def.name] || argsText });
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
        const res = evaluateSafeMath(argsText);
        reply = `🧮 النتيجة:\n${argsText} = ${res}`;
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
    case "نسبة_مئوية": {
      const parts = argsText.match(
        /^\s*(-?\d+(?:[.,]\d+)?)\s*(?:من|\/)\s*(-?\d+(?:[.,]\d+)?)\s*$/,
      );
      if (!parts) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "📊 الاستخدام: .نسبة_مئوية 25 من 200";
        break;
      }
      const value = Number(parts[1].replace(",", "."));
      const total = Number(parts[2].replace(",", "."));
      if (!Number.isFinite(value) || !Number.isFinite(total) || total === 0) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "⚠️ أدخل رقمين صحيحين، ويجب ألا يكون الرقم الثاني صفرًا.";
        break;
      }
      reply = `📊 النسبة المئوية: ${((value / total) * 100).toFixed(2)}%\n${value} من ${total}`;
      break;
    }
    case "تحويل_وحدة": {
      const match = argsText.match(
        /^\s*(-?\d+(?:[.,]\d+)?)\s*([a-zA-Zء-ي°]+)\s*(?:الى|إلى|to)\s*([a-zA-Zء-ي°]+)\s*$/i,
      );
      const factors: Record<
        string,
        { family: string; factor: number; offset?: number; label: string }
      > = {
        m: { family: "length", factor: 1, label: "متر" },
        km: { family: "length", factor: 1000, label: "كيلومتر" },
        cm: { family: "length", factor: 0.01, label: "سنتيمتر" },
        mm: { family: "length", factor: 0.001, label: "ملليمتر" },
        متر: { family: "length", factor: 1, label: "متر" },
        كيلومتر: { family: "length", factor: 1000, label: "كيلومتر" },
        سم: { family: "length", factor: 0.01, label: "سنتيمتر" },
        مم: { family: "length", factor: 0.001, label: "ملليمتر" },
        kg: { family: "mass", factor: 1, label: "كيلوجرام" },
        g: { family: "mass", factor: 0.001, label: "جرام" },
        lb: { family: "mass", factor: 0.45359237, label: "رطل" },
        كجم: { family: "mass", factor: 1, label: "كيلوجرام" },
        جرام: { family: "mass", factor: 0.001, label: "جرام" },
        رطل: { family: "mass", factor: 0.45359237, label: "رطل" },
        l: { family: "volume", factor: 1, label: "لتر" },
        ml: { family: "volume", factor: 0.001, label: "ملليلتر" },
        لتر: { family: "volume", factor: 1, label: "لتر" },
        مل: { family: "volume", factor: 0.001, label: "ملليلتر" },
      };
      if (!match) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "📏 الاستخدام: .تحويل_وحدة 5 km إلى متر (يدعم الطول والوزن والحجم).";
        break;
      }
      const amount = Number(match[1].replace(",", "."));
      const from = factors[match[2].toLowerCase()];
      const to = factors[match[3].toLowerCase()];
      if (!Number.isFinite(amount) || !from || !to || from.family !== to.family) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "⚠️ الوحدات غير مدعومة أو لا تنتمي لنفس النوع. استخدم km/m/cm أو kg/g أو l/ml.";
        break;
      }
      const converted = (amount * from.factor) / to.factor;
      reply = `📏 ${amount} ${from.label} = ${Number(converted.toPrecision(10))} ${to.label}`;
      break;
    }
    case "تحويل_تاريخ": {
      const dateMatch = argsText.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      const date = dateMatch
        ? new Date(
            Date.UTC(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]), 12),
          )
        : new Date(nowMs);
      if (
        Number.isNaN(date.getTime()) ||
        (dateMatch &&
          (date.getUTCFullYear() !== Number(dateMatch[1]) ||
            date.getUTCMonth() !== Number(dateMatch[2]) - 1 ||
            date.getUTCDate() !== Number(dateMatch[3])))
      ) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "📅 أدخل التاريخ بصيغة YYYY-MM-DD، مثال: .تحويل_تاريخ 2026-12-20";
        break;
      }
      const gregorian = new Intl.DateTimeFormat("ar-EG", {
        dateStyle: "full",
        timeZone: "UTC",
      }).format(date);
      const hijri = new Intl.DateTimeFormat("ar-SA-u-ca-islamic-umalqura", {
        dateStyle: "full",
        timeZone: "UTC",
      }).format(date);
      reply = `📅 الميلادي: ${gregorian}\n🌙 الهجري (أم القرى): ${hijri}`;
      break;
    }
    case "كلمة_سر": {
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";
      let out = "";
      for (let i = 0; i < 14; i += 1) {
        out += chars[Math.floor(Math.random() * chars.length)];
      }
      reply = `🔐 كلمة مرور مقترحة:\n${out}`;
      break;
    }
    case "توقيت":
      reply = `🕒 التوقيت الحالي (القاهرة): ${formatCairoDateTime(nowMs)}\n📅 التاريخ: ${getCairoDateString(nowMs)}`;
      break;
    case "عد_حروف": {
      const words = argsText ? argsText.split(/\s+/).filter(Boolean).length : 0;
      reply = `📝 الإحصاء:\n• الحروف: ${argsText.length}\n• الكلمات: ${words}`;
      break;
    }
    case "تشفير_نص":
      reply = argsText
        ? `🔒 Base64:\n${Buffer.from(argsText, "utf8").toString("base64")}`
        : "الاستخدام: .تشفير_نص <النص>";
      break;
    case "فك_تشفير":
      reply = argsText
        ? `🔓 النص:\n${Buffer.from(argsText, "base64").toString("utf8")}`
        : "الاستخدام: .فك_تشفير <Base64>";
      break;
    case "تذكير": {
      if (!argsText) {
        chargeQuota = false;
        reply = "⏰ الاستخدام: .تذكير <موضوع التذكير>";
        break;
      }
      db.prepare(
        "INSERT INTO reminders (id, user_id, message, due_at, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(generateId("rem"), user.id, argsText.slice(0, 300), nowMs + 3600_000, nowMs);
      reply = `⏰ تم حفظ التذكير في حسابك: "${argsText.slice(0, 100)}"`;
      break;
    }
    case "كبسولة_زمنية": {
      if (!argsText) {
        chargeQuota = false;
        reply = "🕰️ الاستخدام: .كبسولة_زمنية <رسالتك للمستقبل>";
        break;
      }
      db.prepare(
        "INSERT INTO capsules (id, user_id, content, created_at) VALUES (?, ?, ?, ?)",
      ).run(generateId("cap"), user.id, argsText.slice(0, 500), nowMs);
      reply = "🕰️ تم حفظ رسالتك داخل الكبسولة الزمنية الخاصة بك بنجاح.";
      break;
    }
    case "تجميد": {
      const requestedArg = argsText ? Number(argsText.split(/\s+/)[0]) : DEFAULT_LOCAL_PAYLOAD_BYTES;
      const result = createLocalPayloadBenchmark(requestedArg);
      const output = {
        command: ".تجميد",
        mode: "local-simulator",
        bytesGenerated: result.actualBytes,
        generationTimeMs: result.elapsedMs,
        sha256: result.sha256,
        preview: result.preview,
      };
      reply = JSON.stringify(output, null, 2);
      break;
    }

    case "نرد": {
      const res = playDice(ecoScope, argsText);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      } else {
        addGameScore(user.id, 5, res.reply.includes("فزت"));
      }
      break;
    }
    case "تخمين":
    case "تخمين_رقم": {
      const res = playGuess(ecoScope, argsText);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "صندوق": {
      const res = openMysteryBox(ecoScope);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "عملة": {
      const side = Math.random() >= 0.5 ? "ملك" : "كتابة";
      const pts = addGameScore(user.id, 3, true);
      reply = `🪙 النتيجة: ${side}\n🏆 نقاطك: ${pts}`;
      break;
    }
    case "حجرة_ورقة_مقص": {
      const choices = ["حجر", "ورقة", "مقص"];
      const botChoice = choices[Math.floor(Math.random() * choices.length)];
      const userChoice = argsText || "حجر";
      const won =
        (userChoice.includes("حجر") && botChoice === "مقص") ||
        (userChoice.includes("ورق") && botChoice === "حجر") ||
        (userChoice.includes("مقص") && botChoice === "ورقة");
      const pts = addGameScore(user.id, won ? 15 : 2, won);
      reply = `✊ اختيارك: ${userChoice} | اختيار البوت: ${botChoice}\n${won ? "🎉 فزت!" : "🤝 جولة ممتعة!"}\n🏆 نقاطك: ${pts}`;
      break;
    }
    case "فزورة":
    case "لغز": {
      const [q, a] = RIDDLES[Math.floor(Math.random() * RIDDLES.length)];
      addGameScore(user.id, 5, false);
      reply = `🧩 لغز اليوم:\n${q}\n💡 الإجابة: ||${a}||`;
      break;
    }
    case "نقاطي": {
      chargeQuota = false;
      const sc = db
        .prepare("SELECT points, wins FROM game_scores WHERE user_id = ?")
        .get(user.id) as { points: number; wins: number } | undefined;
      reply = `🏆 رصيد الألعاب:\n• النقاط: ${sc?.points ?? 0}\n• الانتصارات: ${sc?.wins ?? 0}`;
      break;
    }
    case "المتصدرين": {
      chargeQuota = false;
      const res = getTop10Leaderboard(ecoScope);
      reply = res.reply;
      break;
    }

    case "فلوسي": {
      chargeQuota = false;
      reply = getWallet(ecoScope).reply;
      break;
    }
    case "يومي":
    case "مكافأة_يومية": {
      const res = claimDaily(ecoScope);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "اسبوعي":
    case "مكافأة_اسبوعية": {
      const res = claimWeekly(ecoScope);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "تحويل": {
      const res = transferMoney(ecoScope, argsText);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "عمل": {
      const res = doWork(ecoScope);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "استثمار": {
      const res = doInvest(ecoScope, argsText);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "مستواي": {
      chargeQuota = false;
      reply = getLevelCard(ecoScope).reply;
      break;
    }
    case "خبرتي": {
      chargeQuota = false;
      reply = getXpCard(ecoScope).reply;
      break;
    }
    case "ترتيب": {
      chargeQuota = false;
      reply = getGroupRank(ecoScope).reply;
      break;
    }
    case "مهام": {
      reply = getAndClaimMissions(ecoScope).reply;
      break;
    }
    case "إنجازاتي": {
      chargeQuota = false;
      reply = getAchievements(ecoScope).reply;
      break;
    }
    case "متجر": {
      chargeQuota = false;
      reply = getStoreMenu().reply;
      break;
    }
    case "حقيبتي": {
      chargeQuota = false;
      reply = getInventory(ecoScope).reply;
      break;
    }
    case "بيع": {
      const res = sellStoreItem(ecoScope, argsText);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "هدية": {
      const res = giftStoreItem(ecoScope, argsText);
      reply = res.reply;
      if (!res.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }
    case "ملفي": {
      chargeQuota = false;
      reply = getMemberProfileCard(ecoScope).reply;
      break;
    }

    case "بطل":
    case "مستوى": {
      const p = getOrCreateRpgPlayer(user);
      reply = [
        `⚔️ بطاقة البطل: ${p.hero_name}`,
        `🛡️ الفئة: ${p.hero_class} | المستوى: ${p.level} (${p.xp} XP)`,
        `❤️ الصحة: ${p.hp}/${p.max_hp}`,
        `💰 الذهب: ${p.gold} | ⛏️ الخامات: ${p.ore} | 🐟 الأسماك: ${p.fish}`,
        `🗡️ السلاح: ${p.weapon} | 🛡️ الدرع: ${p.armor}`,
      ].join("\n");
      break;
    }
    case "تعدين": {
      const p = getOrCreateRpgPlayer(user);
      const ore = 2 + Math.floor(Math.random() * 5);
      const gold = 15 + Math.floor(Math.random() * 25);
      db.prepare(
        "UPDATE rpg_players SET ore = ore + ?, gold = gold + ?, xp = xp + 15, updated_at = ? WHERE user_id = ?",
      ).run(ore, gold, nowMs, user.id);
      reply = `⛏️ نتيجة التعدين: +${ore} خامات و +${gold} ذهب (رصيدك: ${p.gold + gold} ذهب).`;
      break;
    }
    case "صيد": {
      const p = getOrCreateRpgPlayer(user);
      const fish = 1 + Math.floor(Math.random() * 4);
      const gold = fish * 12;
      db.prepare(
        "UPDATE rpg_players SET fish = fish + ?, gold = gold + ?, xp = xp + 12, updated_at = ? WHERE user_id = ?",
      ).run(fish, gold, nowMs, user.id);
      reply = `🎣 اصطدت ${fish} سمكة وبعتها مقابل +${gold} ذهب (رصيدك: ${p.gold + gold}).`;
      break;
    }
    case "مغامرة":
    case "قتال": {
      const p = getOrCreateRpgPlayer(user);
      const xpGain = 25 + Math.floor(Math.random() * 25);
      const goldGain = 30 + Math.floor(Math.random() * 40);
      const newXp = p.xp + xpGain;
      const newLevel = 1 + Math.floor(newXp / 100);
      db.prepare(
        "UPDATE rpg_players SET xp = ?, level = ?, gold = gold + ?, wins = wins + 1, updated_at = ? WHERE user_id = ?",
      ).run(newXp, newLevel, goldGain, nowMs, user.id);
      reply = `🐉 انتصرت في ${def.name === "قتال" ? "المبارزة" : "المغامرة"}! +${xpGain} XP و +${goldGain} ذهب. مستواك الحالي: ${newLevel}.`;
      break;
    }
    case "متجر_الأبطال":
      chargeQuota = false;
      reply = `🏪 متجر الأبطال:\n${SHOP_ITEMS.map((item, idx) => `${idx + 1}. ${item.name} — ${item.price} ذهب (${item.bonus})`).join("\n")}\nللشراء اكتب: .شراء <الاسم>`;
      break;
    case "حقيبة": {
      chargeQuota = false;
      const p = getOrCreateRpgPlayer(user);
      const items = JSON.parse(p.inventory_json || "[]") as string[];
      reply = [
        `🎒 حقيبة البطل: ${p.hero_name}`,
        `💰 الذهب: ${p.gold} | ⛏️ الخامات: ${p.ore} | 🐟 الأسماك: ${p.fish} | 🪵 الخشب: ${p.wood}`,
        `🗡️ السلاح: ${p.weapon} | 🛡️ الدرع: ${p.armor}`,
        `🐾 المرافق: ${p.companion || "لا يوجد"}`,
        `📦 عناصر إضافية: ${items.length ? items.join("، ") : "لا توجد"}`,
      ].join("\n");
      break;
    }
    case "ترتيب_الأبطال": {
      chargeQuota = false;
      const rows = db
        .prepare(
          "SELECT u.display_name, p.hero_name, p.level, p.xp, p.gold FROM rpg_players p JOIN users u ON u.id = p.user_id ORDER BY p.level DESC, p.xp DESC, p.gold DESC LIMIT 10",
        )
        .all() as Array<{
        display_name: string;
        hero_name: string;
        level: number;
        xp: number;
        gold: number;
      }>;
      reply = rows.length
        ? "🏆 *ترتيب أبطال ROSSI & HITLAR*\n" +
          rows
            .map(
              (r, i) =>
                `${i + 1}. ${r.hero_name} (${r.display_name}) — Lv.${r.level} | ${r.xp} XP | ${r.gold} ذهب`,
            )
            .join("\n")
        : "لا يوجد أبطال مسجلون حتى الآن.";
      break;
    }
    case "قائمة_الوحوش": {
      chargeQuota = false;
      reply =
        "🐉 *دليل الوحوش*\n1. ذئب الظلال — سهل — 30 XP\n2. غول الكهف — متوسط — 60 XP\n3. تنين الرماد — صعب — 120 XP\n4. ملك العواصف — زعيم — 250 XP\nاكتب .مغامرة لخوض مغامرة وكسب الخبرة والذهب.";
      break;
    }
    case "علاج": {
      const p = getOrCreateRpgPlayer(user);
      if (p.hp >= p.max_hp) {
        chargeQuota = false;
        reply = "❤️ صحتك كاملة بالفعل، مش محتاج علاج.";
        break;
      }
      const cost = 25;
      if (p.gold < cost) {
        chargeQuota = false;
        commandAllowed = false;
        reply = `💰 العلاج يكلف ${cost} ذهب. رصيدك الحالي ${p.gold}.`;
        break;
      }
      db.prepare(
        "UPDATE rpg_players SET hp = max_hp, gold = gold - ?, updated_at = ? WHERE user_id = ?",
      ).run(cost, nowMs, user.id);
      reply = `❤️ تم علاج بطلك واستعادة الصحة إلى ${p.max_hp}/${p.max_hp}. تم خصم ${cost} ذهب.`;
      break;
    }
    case "تطوير_سلاح": {
      const p = getOrCreateRpgPlayer(user);
      const advanced = p.weapon.includes("فولاذي");
      const costGold = advanced ? 500 : 200;
      const costOre = advanced ? 10 : 5;
      if (p.weapon.includes("أسطوري")) {
        chargeQuota = false;
        reply = "🗡️ سلاحك وصل لأعلى مستوى متاح حاليًا.";
        break;
      }
      if (p.gold < costGold || p.ore < costOre) {
        chargeQuota = false;
        commandAllowed = false;
        reply = `🛠️ التطوير يحتاج ${costGold} ذهب و${costOre} خامات. رصيدك: ${p.gold} ذهب و${p.ore} خامات.`;
        break;
      }
      const weapon = advanced ? "سيف أسطوري" : "سيف فولاذي";
      db.prepare(
        "UPDATE rpg_players SET weapon = ?, gold = gold - ?, ore = ore - ?, updated_at = ? WHERE user_id = ?",
      ).run(weapon, costGold, costOre, nowMs, user.id);
      reply = `⚔️ تم تطوير سلاحك إلى ${weapon}! تم خصم ${costGold} ذهب و${costOre} خامات.`;
      break;
    }
    case "مرافق": {
      const p = getOrCreateRpgPlayer(user);
      const choices = ["ذئب", "صقر", "تنين"];
      if (!argsText.trim()) {
        chargeQuota = false;
        reply = `🐾 المرافق الحالي: ${p.companion || "لا يوجد"}\nالمتاح: ${choices.join("، ")}\nللاختيار: .مرافق ذئب`;
        break;
      }
      const companion = choices.find((x) => x === argsText.trim());
      if (!companion) {
        chargeQuota = false;
        commandAllowed = false;
        reply = `اختر مرافقًا من: ${choices.join("، ")}`;
        break;
      }
      db.prepare("UPDATE rpg_players SET companion = ?, updated_at = ? WHERE user_id = ?").run(
        companion,
        nowMs,
        user.id,
      );
      reply = `🐾 تم اختيار ${companion} مرافقًا لبطلِك.`;
      break;
    }
    case "شراء": {
      const trimmedArgs = argsText.trim();
      if (/^-?\d+(\s+-?\d+)*$/.test(trimmedArgs)) {
        const res = buyStoreItem(ecoScope, trimmedArgs);
        reply = res.reply;
        if (!res.ok) {
          chargeQuota = false;
          commandAllowed = false;
        }
        break;
      }
      const p = getOrCreateRpgPlayer(user);
      const item = SHOP_ITEMS.find((i) => trimmedArgs && i.name.includes(trimmedArgs));
      if (!item) {
        chargeQuota = false;
        reply =
          "⚠️ للشراء من متجر الاقتصاد اكتب: .شراء <رقم_المنتج> (من .متجر)\nولشراء أسلحة RPG اكتب اسم العنصر من .متجر_الأبطال";
        break;
      }
      if (p.gold < item.price) {
        chargeQuota = false;
        reply = `💰 رصيدك (${p.gold} ذهب) لا يكفي لشراء ${item.name} (${item.price} ذهب).`;
        break;
      }
      const field = item.name.includes("درع")
        ? "armor"
        : item.name.includes("سيف")
          ? "weapon"
          : null;
      if (field) {
        db.prepare(
          `UPDATE rpg_players SET gold = gold - ?, ${field} = ?, updated_at = ? WHERE user_id = ?`,
        ).run(item.price, item.name, nowMs, user.id);
      } else {
        db.prepare(
          "UPDATE rpg_players SET gold = gold - ?, hp = max_hp, updated_at = ? WHERE user_id = ?",
        ).run(item.price, nowMs, user.id);
      }
      reply = `✅ اشتريت "${item.name}" مقابل ${item.price} ذهب!`;
      break;
    }

    case "حقيقة":
      reply =
        "🔬 حقيقة علمية: الأخطبوط لديه ثلاثة قلوب، ويضخ اثنان منها الدم إلى الخياشيم بينما يضخ الثالثه إلى باقي الجسم.";
      break;
    case "شعر":
      reply = `🖋️ بيتان من الشعر العربي:
إذا غامَرْتَ في شَرَفٍ مَرُومِ
فلا تَقنَعْ بما دونَ النّجومِ`;
      break;
    case "نسبة_حب":
    case "توافق": {
      const names = argsText
        .split(/[|،,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (names.length < 2) {
        chargeQuota = false;
        commandAllowed = false;
        reply = `💞 الاستخدام: .${def.name} الاسم الأول | الاسم الثاني`;
        break;
      }
      const score = Math.floor(Math.random() * 101);
      reply = `💞 اختبار التوافق بين *${names[0].slice(0, 40)}* و *${names[1].slice(0, 40)}*\nنسبة التوافق الترفيهية: *${score}%*\nللتسلية فقط 😄`;
      break;
    }
    case "تقييم": {
      if (!argsText) {
        chargeQuota = false;
        commandAllowed = false;
        reply = "⭐ الاستخدام: .تقييم <شيء أو فكرة>";
        break;
      }
      const score = Math.floor(Math.random() * 9) + 1;
      reply = `⭐ تقييم ROSSI للفكرة: ${argsText.slice(0, 160)}\nالنتيجة: *${score}/10*\nالتقييم عشوائي للترفيه وليس حكماً حقيقياً.`;
      break;
    }
    case "تحدي_الرياضيات": {
      const a = Math.floor(Math.random() * 30) + 1;
      const b = Math.floor(Math.random() * 30) + 1;
      const op = Math.random() < 0.5 ? "+" : "×";
      const answer = op === "+" ? a + b : a * b;
      reply = `🧠 تحدي الرياضيات: كم يساوي *${a} ${op} ${b}*؟\nاكتب إجابتك في رسالة منفصلة.\n(الإجابة الصحيحة: ${answer})`;
      break;
    }
    case "سؤال_ثقافي": {
      const quiz = [
        ["ما عاصمة اليابان؟", "طوكيو"],
        ["ما أكبر كوكب في المجموعة الشمسية؟", "المشتري"],
        ["كم عدد أضلاع الشكل السداسي؟", "6"],
        ["ما العنصر الكيميائي الذي رمزه O؟", "الأكسجين"],
      ][Math.floor(Math.random() * 4)];
      reply = `🌍 سؤال ثقافي: ${quiz[0]}\nالإجابة: ||${quiz[1]}||`;
      break;
    }
    case "كلمة_مبعثرة": {
      const words = ["مدرسة", "كمبيوتر", "مغامرة", "برمجة", "نجاح"];
      const word = words[Math.floor(Math.random() * words.length)];
      const chars = [...word];
      for (let i = chars.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [chars[i], chars[j]] = [chars[j], chars[i]];
      }
      reply = `🔤 رتّب الحروف لتكوين كلمة صحيحة:\n* ${chars.join(" ")} *`;
      break;
    }
    case "اكمل_المثل": {
      const proverb = [
        ["الصبر مفتاح", "الفرج"],
        ["من جدّ", "وجد"],
        ["العقل السليم في الجسم", "السليم"],
        ["يد واحدة لا", "تصفق"],
      ][Math.floor(Math.random() * 4)];
      reply = `🧩 أكمل المثل: *${proverb[0]} ...*\nالإجابة: ||${proverb[1]}||`;
      break;
    }
    case "عجلة_الحظ": {
      const prizes = [
        "🎉 10 نقاط معنوية",
        "🍀 حظ سعيد في المرة القادمة",
        "🏆 لقب محظوظ اليوم",
        "💎 فرصة ثانية",
      ];
      reply = `🎡 عجلة الحظ توقفت عند: ${prizes[Math.floor(Math.random() * prizes.length)]}\n(جائزة ترفيهية بلا رصيد مالي).`;
      break;
    }
    case "اسرع_كتابة": {
      const phrases = ["ROSSI HITLAR", "السرعة مع الدقة", "أنا أسرع عضو"];
      reply = `⌨️ تحدي سرعة الكتابة! أول من يكتب العبارة التالية بشكل صحيح يفوز:\n*${phrases[Math.floor(Math.random() * phrases.length)]}*`;
      break;
    }
    case "صراحة_او_تحدي": {
      const truths = [
        "ما أكثر موقف مضحك حصل لك؟",
        "ما مهارة تتمنى تتعلمها؟",
        "ما هدفك هذا الشهر؟",
      ];
      const dares = [
        "اكتب جملة إيجابية عن كل الموجودين.",
        "غيّر اسمك المستعار لمدة 10 دقائق.",
        "اكتب بيت شعر من تأليفك.",
      ];
      const truth = Math.random() < 0.5;
      reply = truth
        ? `🗣️ صراحة: ${truths[Math.floor(Math.random() * truths.length)]}`
        : `🔥 تحدي: ${dares[Math.floor(Math.random() * dares.length)]}`;
      break;
    }

    case "اذكار_الصباح":
      reply = `🌅 أذكار الصباح:\n${ADHKAR_MORNING.map((z) => `• ${z}`).join("\n")}`;
      break;
    case "اذكار_المساء":
      reply = `🌇 أذكار المساء:\n${ADHKAR_EVENING.map((z) => `• ${z}`).join("\n")}`;
      break;
    case "قران":
      reply =
        "📖 ﴿وَقُل رَّبِّ زِدْنِي عِلْمًا﴾ [طه: 114]\n🤲 نسأل الله أن يرزقنا علماً نافعاً وعملاً متقبلاً.";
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

      if (ctx.hasMedia) {
        if (ctx.mediaType === "video" && typeof ctx.mediaDurationSeconds === "number") {
          const check = validateStickerDuration({
            durationSeconds: ctx.mediaDurationSeconds,
            isOwner: ownerFlag,
          });
          if (!check.ok) {
            chargeQuota = false;
            return {
              handled: true,
              allowed: false,
              commandName: def.name,
              costType: "none",
              reply: check.message,
              quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
            };
          }
        }
        reply = `🎨 جارٍ تحويل ${ctx.mediaType === "video" ? "الفيديو" : "الصورة"} إلى ملصق (حد حسابك: ${maxSeconds} ثانية)...`;
        break;
      }

      const secMatch = argsText.match(/(\d+(?:\.\d+)?)/);
      if (secMatch) {
        const requestedSeconds = Number.parseFloat(secMatch[1]);
        const check = validateStickerDuration({
          durationSeconds: requestedSeconds,
          isOwner: ownerFlag,
        });
        chargeQuota = false;
        if (!check.ok) {
          return {
            handled: true,
            allowed: false,
            commandName: def.name,
            costType: "none",
            reply: check.message,
            quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
          };
        }
        reply = `✅ المدة (${requestedSeconds} ثانية) مسموحة لحسابك (الحد الأقصى: ${maxSeconds} ثانية).\nأرسل الصورة أو الفيديو مع تعليق .ملصق أو رد عليه بـ .ملصق لتحويله فوراً.`;
        break;
      }

      chargeQuota = false;
      reply = [
        "🎨 أمر صانع الملصقات (.ملصق / .sticker / .s)",
        "• أرسل صورة أو فيديو/GIF مع تعليق: .ملصق",
        "• أو اعمل رد (Reply) على صورة أو فيديو واكتب: .ملصق",
        "───────────────",
        "⏱️ الحد الأقصى لمدة الفيديو:",
        `• المستخدم العادي: ${STICKER_MAX_SECONDS_USER} ثانية`,
        `• الأونر: ${STICKER_MAX_SECONDS_OWNER} ثانية`,
        `• حدك الحالي: ${maxSeconds} ثانية`,
      ].join("\n");
      break;
    }

    case "ملصق_صوتي": {
      const ownerFlag = isStickerOwner({
        userRole: user.role,
        senderPhone: ctx.senderPhone,
        isFromMe: ctx.isFromMe,
        channel: ctx.channel,
      });
      const maxAudioSeconds = getAudioStickerMaxDurationSeconds(ownerFlag);

      if (ctx.hasMedia) {
        if (
          ctx.channel === "whatsapp" &&
          (ctx.mediaType === "video" || ctx.mediaType === "sticker" || ctx.mediaType === "audio")
        ) {
          chargeQuota = false;
          reply = "🔊 *𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹*\nجارٍ تجهيز الاستيكر الصوتي الحقيقي...";
          break;
        }
        if (typeof ctx.mediaDurationSeconds === "number") {
          const check = validateAudioStickerDuration({
            durationSeconds: ctx.mediaDurationSeconds,
            isOwner: ownerFlag,
          });
          if (!check.ok) {
            chargeQuota = false;
            return {
              handled: true,
              allowed: false,
              commandName: def.name,
              costType: "none",
              reply: check.message,
              quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
            };
          }
        }
        reply = `🔊 *𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹*\nجارٍ تحويل الميديا إلى ملصق بصوت مدمج (حدك: ${maxAudioSeconds} ثانية)...`;
        break;
      }

      const secMatch = argsText.match(/(\d+(?:\.\d+)?)/);
      if (secMatch) {
        const requestedSeconds = Number.parseFloat(secMatch[1]);
        const check = validateAudioStickerDuration({
          durationSeconds: requestedSeconds,
          isOwner: ownerFlag,
        });
        chargeQuota = false;
        if (!check.ok) {
          return {
            handled: true,
            allowed: false,
            commandName: def.name,
            costType: "none",
            reply: check.message,
            quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
          };
        }
        reply = `✅ *𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹*\nالمدة (${requestedSeconds} ثانية) مسموحة للملصق الصوتي (الحد الأقصى لحسابك: ${maxAudioSeconds} ثانية).\nأرسل فيديو بصوت أو رد على استيكر/صوت بـ .asticker لتحويله إلى استيكر بصوت مدمج.`;
        break;
      }

      chargeQuota = false;
      reply = [
        "🔊 *𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹 — الملصق الصوتي الحقيقي*",
        "الأوامر: `.asticker` | `.صوت_استيكر` | `.صوت_ستيك` | `.ملصق_صوتي`",
        "───────────────",
        "يدمج الصوت **داخل الاستيكر نفسه** عبر بروتوكول واتساب الرسمي (`audioStickerMessage`):",
        "1) رد على **فيديو** بـ `.asticker` → استيكر متحرك بصوته الأصلي (يُقص أول 30 ثانية تلقائياً إن كان أطول، والصامت يتحول لاستيكر متحرك عادي).",
        "2) رد على **استيكر عادي** بـ `.asticker` ثم رد على **صوت/فويس** بـ `.asticker` → يحتفظ بالاستيكر الأصلي ويدمج الصوت بداخله (مهلة 3 دقائق).",
        "3) أرسل **صورة** مع الرد على صوت/فيديو وعلق بـ `.asticker`.",
        "4) رد على **صوت/فويس** مباشرة بـ `.ملصق_صوتي` → استيكر موجي بالصوت المدمج.",
        "───────────────",
        "⏱️ الحد الأقصى للبروتوكول: 30 ثانية | الحجم الأقصى للصوت: 1MB",
      ].join("\n");
      break;
    }

    case "تيك_توك": {
      const targetUrl = extractFirstUrl(argsText);
      if (!targetUrl) {
        chargeQuota = false;
        reply =
          "🎵 الاستخدام: .تيكتوك <رابط فيديو تيك توك>\nمثال: .تيكتوك https://vm.tiktok.com/...";
        break;
      }
      const urlCheck = validateTiktokUrl(targetUrl);
      if (!urlCheck.ok) {
        chargeQuota = false;
        return {
          handled: true,
          allowed: false,
          commandName: def.name,
          costType: "none",
          reply: urlCheck.message,
          quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
        };
      }
      if (ctx.channel === "whatsapp") {
        chargeQuota = false;
      }
      reply = "🎵 جارٍ تنزيل فيديو تيك توك بدون علامة مائية...";
      break;
    }

    case "انستا": {
      const targetUrl = extractFirstUrl(argsText);
      if (!targetUrl) {
        chargeQuota = false;
        reply =
          "📸 الاستخدام: .انستا <رابط فيديو أو صورة إنستغرام>\nمثال: .انستا https://www.instagram.com/reel/...";
        break;
      }
      const urlCheck = validateInstagramUrl(targetUrl);
      if (!urlCheck.ok) {
        chargeQuota = false;
        return {
          handled: true,
          allowed: false,
          commandName: def.name,
          costType: "none",
          reply: urlCheck.message,
          quotaSnapshot: getUserQuotaSnapshot(user.id, nowMs),
        };
      }
      if (ctx.channel === "whatsapp") {
        chargeQuota = false;
      }
      reply = "📸 جارٍ تنزيل محتوى إنستغرام بدون علامة مائية...";
      break;
    }

    case "سبوتيفاي": {
      const query = argsText.trim();
      if (!query) {
        chargeQuota = false;
        reply = [
          `🌹 *${SPOTIFY_BRAND_NAME}*`,
          "",
          "⚠️ اكتب اسم الأغنية أو رابط Spotify.",
          "",
          "مثال:",
          ".سبورتيفاي Storm",
        ].join("\n");
        break;
      }
      const directTrackUrl = extractSpotifyTrackUrl(query);
      if (ctx.channel === "whatsapp") {
        chargeQuota = false;
        reply = directTrackUrl
          ? "🎧 جارٍ تحميل الأغنية من Spotify بصيغة MP3..."
          : "🎧 جارٍ البحث في Spotify...";
        break;
      }
      if (directTrackUrl) {
        reply = `🎧 رابط الأغنية جاهز للتحميل من واتساب:\n${directTrackUrl}\nأرسله في واتساب مع .سبورتيفاي ليصلك ملف MP3 مباشرة.`;
        break;
      }
      try {
        const result = await searchSpotifyApi(query);
        reply = buildSpotifyTextFallback(result.main, result.tracks, `.${token}`);
      } catch (err) {
        chargeQuota = false;
        commandAllowed = false;
        reply = `❌ *${SPOTIFY_BRAND_NAME}*\n\nحدث خطأ أثناء المعالجة:\n${err instanceof Error ? err.message : "خطأ غير معروف"}`;
      }
      break;
    }

    case "شات": {
      const input = argsText.trim();
      const usedCmd = `.${token}`;
      const senderKey = `${ctx.channel}:${ctx.sessionId || "default"}:${ctx.senderJid || ctx.senderPhone || user.id}`;

      if (!input) {
        chargeQuota = false;
        reply = buildAiChatUsageMessage(usedCmd);
        break;
      }

      if (/^(reset|تصفير|مسح|clear)$/i.test(input)) {
        chargeQuota = false;
        resetAiChatSession(senderKey);
        reply = buildAiChatResetMessage();
        break;
      }

      if (/^(help|مساعدة)$/i.test(input)) {
        chargeQuota = false;
        reply = buildAiChatHelpMessage(usedCmd);
        break;
      }

      if (ctx.channel === "whatsapp") {
        chargeQuota = false;
        reply = "🧠 جارٍ التفكير...";
        break;
      }

      try {
        const res = await askAiChatWithMemory({
          senderKey,
          question: input,
          nowMs,
        });
        reply = buildAiChatSuccessMessage(input, res.answer, usedCmd);
      } catch (err) {
        chargeQuota = false;
        commandAllowed = false;
        reply = buildAiChatErrorMessage(
          err instanceof Error ? err.message : "خطأ غير معروف",
          usedCmd,
        );
      }
      break;
    }

    case "تست": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "🔍 أمر .تست مخصص لجروبات واتساب فقط.";
        break;
      }
      const senderJid = (ctx.senderJid || "").replace(/:\d+(?=@)/, "");
      const adminJids = (ctx.groupAdminJids || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      const participantCount = ctx.groupParticipantCount ?? (ctx.groupParticipants || []).length;
      const adminMentions = adminJids.length
        ? adminJids.map((jid) => `│   👑 @${jid.split("@")[0]}`).join("\n")
        : "│   لا يوجد مشرفون ظاهرون.";
      const ownerFlag = isWhatsappOwnerPhone(ctx.senderPhone);
      replyMentions = senderJid ? [senderJid, ...adminJids] : adminJids;
      reply = [
        "╭─── 🔍 *تست المشرفين* ───",
        "│",
        `│ 👤 *أنت:* @${senderJid ? senderJid.split("@")[0] : ctx.senderName || "غير معروف"}`,
        "│",
        `│ 🛡️ *مشرف في الجروب:* ${ctx.isGroupAdmin ? "✅ نعم" : "❌ لا"}`,
        `│ 🤖 *البوت مشرف:* ${ctx.isBotGroupAdmin ? "✅ نعم" : "❌ لا"}`,
        `│ 👑 *مالك البوت:* ${ownerFlag ? "✅ نعم" : "❌ لا"}`,
        "│",
        `│ 👥 *عدد المشاركين:* ${participantCount}`,
        "│",
        "│ 📋 *المشرفين في الجروب:*",
        adminMentions,
        "│",
        "╰─────────────────────",
      ].join("\n");
      break;
    }

    case "بيحبني":
    case "بيكراش":
    case "بيكرهني":
    case "زوجني": {
      if (ctx.channel === "whatsapp" && !ctx.isGroup) {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n⚠️ الأوامر العاطفية مخصصة للجروبات فقط.`;
        break;
      }
      const sender = ctx.senderJid || ctx.senderPhone || "";
      const candidates = [
        ...new Set(
          (ctx.groupParticipants || []).filter(
            (jid) => typeof jid === "string" && jid.includes("@") && jid !== sender,
          ),
        ),
      ];
      if (candidates.length === 0) {
        chargeQuota = false;
        commandAllowed = false;
        reply = `${ELITE_BRAND}\n⚠️ مش لاقي أعضاء متاحين للاختيار. لازم يكون في عضو تاني غيرك والبوت.`;
        break;
      }
      const target = candidates[Math.floor(Math.random() * candidates.length)];
      const tag = `@${target.split("@")[0].split(":")[0]}`;
      replyMentions = [target];
      const percentage = Math.floor(Math.random() * 100) + 1;
      const messages: Record<string, string> = {
        بيحبني: `❤️ تقرير ROSSI & HITLAR\n\n${tag} طلع بيحبك بنسبة *${percentage}%*\nواضح إن في مشاعر مستخبية! 💗`,
        بيكراش: `💘 تقرير الكراش\n\n${tag} هو الكراش العشوائي بتاعك بنسبة *${percentage}%*\nخد بالك، ممكن تكون بداية حكاية! 😍`,
        بيكرهني: `💔 تقرير الكراهية\n\n${tag} طلع بيكرهك بنسبة *${percentage}%*\nمتاخدهاش جد، دي نتيجة عشوائية للهزار 😂`,
        زوجني: `💍 قسمة ونصيب ROSSI & HITLAR\n\nتم اختيار ${tag} شريك زواجك العشوائي!\n💞 نسبة التوافق بينكم: *${percentage}%*\nدي لعبة للتسلية مش أكتر 😂`,
      };
      reply = messages[def.name];
      if (ctx.channel === "whatsapp") chargeQuota = false;
      break;
    }

    case "انتش": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أمر .انتش يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ لازم تكون مشرفًا في الجروب لاستخدام أمر الطرد.";
        break;
      }
      if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⚠️ لازم ترفع البوت مشرفًا أولًا حتى يقدر يطرد الأعضاء.";
        break;
      }
      const textMention = argsText.match(/@?(\d{5,20})(?:@s\.whatsapp\.net)?/);
      const rawTarget =
        ctx.mentionedJids?.[0] || (textMention ? `${textMention[1]}@s.whatsapp.net` : undefined);
      const target = rawTarget ? rawTarget.replace(/:\d+(?=@)/, "") : undefined;
      const participants = (ctx.groupParticipants || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      if (!target || !participants.includes(target)) {
        commandAllowed = false;
        reply = "⚠️ منشن العضو أو رد على رسالته. مثال: .انتش @الشخص";
        break;
      }
      if (target === (ctx.senderJid || "").replace(/:\d+(?=@)/, "")) {
        commandAllowed = false;
        reply = "⚠️ لا يمكنك طرد نفسك.";
        break;
      }
      const botJid = (ctx.senderJid || "").replace(/:\d+(?=@)/, "");
      if (target === botJid) {
        commandAllowed = false;
        reply = "⚠️ لا يمكن طرد البوت.";
        break;
      }
      replyMentions = [target];
      reply = `🚫 جاري تنفيذ طرد @${target.split("@")[0].split(":")[0]} من المجموعة...`;
      break;
    }

    case "حذر":
    case "انذار":
    case "الغا_التحذيرات": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أمرا .حذر و.الغا_التحذيرات يعملان داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ لازم تكون مشرفًا في الجروب لاستخدام أوامر التحذيرات.";
        break;
      }
      if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⚠️ لازم ترفع البوت مشرفًا أولًا حتى يقدر ينفذ الطرد التلقائي.";
        break;
      }
      const textMention = argsText.match(/@?(\d{5,20})(?:@s\.whatsapp\.net)?/);
      const rawTarget =
        ctx.mentionedJids?.[0] || (textMention ? `${textMention[1]}@s.whatsapp.net` : undefined);
      const target = rawTarget ? rawTarget.replace(/:\d+(?=@)/, "") : undefined;
      const participants = (ctx.groupParticipants || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      if (
        !target ||
        ((def.name === "حذر" || def.name === "انذار") && !participants.includes(target)) ||
        (def.name === "الغا_التحذيرات" &&
          !participants.includes(target) &&
          !target.endsWith("@s.whatsapp.net"))
      ) {
        commandAllowed = false;
        reply = "⚠️ منشن العضو أو رد على رسالته. مثال: .حذر @الشخص";
        break;
      }
      if (target === (ctx.senderJid || "").replace(/:\d+(?=@)/, "")) {
        commandAllowed = false;
        reply = "⚠️ لا يمكنك تحذير نفسك أو مسح تحذيراتك بهذا الأمر.";
        break;
      }
      replyMentions = [target];
      if (def.name === "حذر" || def.name === "انذار") {
        db.prepare(
          `INSERT INTO group_warnings (group_jid, member_jid, count, last_reason, updated_at)
           VALUES (?, ?, 1, NULL, ?)
           ON CONFLICT(group_jid, member_jid)
           DO UPDATE SET count = MIN(group_warnings.count + 1, 3), updated_at = excluded.updated_at`,
        ).run(ctx.chatJid || "", target, nowMs);
        const warning = db
          .prepare("SELECT count FROM group_warnings WHERE group_jid = ? AND member_jid = ?")
          .get(ctx.chatJid || "", target) as { count: number } | undefined;
        const count = warning?.count || 1;
        if (count >= 3) {
          kickTargetJid = target;
          reply = `🚨 وصل @${target.split("@")[0].split(":")[0]} إلى 3 تحذيرات. جاري طرده تلقائيًا من المجموعة.`;
        } else {
          reply = `⚠️ تم تحذير @${target.split("@")[0].split(":")[0]}!\nعدد التحذيرات: *${count}/3*\nمتبقي ${3 - count} قبل الطرد التلقائي.`;
        }
      } else {
        const deleted = db
          .prepare("DELETE FROM group_warnings WHERE group_jid = ? AND member_jid = ?")
          .run(ctx.chatJid || "", target);
        reply = deleted.changes
          ? `✅ تم إلغاء جميع التحذيرات عن @${target.split("@")[0].split(":")[0]} وإعادة العداد إلى 0/3.`
          : "ℹ️ العضو ده مفيش عليه تحذيرات مسجلة.";
      }
      break;
    }

    case "المتحذرين": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أمر .المتحذرين يعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ لازم تكون مشرفًا في الجروب لعرض قائمة التحذيرات.";
        break;
      }
      const rows = db
        .prepare(
          "SELECT member_jid, count FROM group_warnings WHERE group_jid = ? AND count > 0 ORDER BY count DESC, updated_at DESC",
        )
        .all(ctx.chatJid || "") as Array<{ member_jid: string; count: number }>;
      if (!rows.length) {
        reply = "✅ مفيش أي أعضاء عليهم تحذيرات في الجروب حاليًا.";
        break;
      }
      replyMentions = rows.map((row) => row.member_jid);
      reply =
        "⚠️ *قائمة الأعضاء المتحذرين في الجروب*\n\n" +
        rows
          .map(
            (row, index) =>
              `${index + 1}. @${row.member_jid.split("@")[0].split(":")[0]} — *${row.count}/3*`,
          )
          .join("\n") +
        `\n\n📊 إجمالي الأعضاء: ${rows.length}`;
      break;
    }

    case "رفع-مشرف":
    case "نزل-مشرف":
    case "نزلهم": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أوامر الإشراف تعمل داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ لازم تكون مشرفًا في الجروب لاستخدام أوامر الإشراف.";
        break;
      }
      if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⚠️ لازم يكون البوت مشرفًا أولًا لتنفيذ تغيير الإشراف.";
        break;
      }
      if (def.name === "نزلهم") {
        groupAdminAction = "demote_all";
        reply = "⏳ جاري إزالة الإشراف عن المشرفين في الجروب، مع استثناء البوت ومنفذ الأمر...";
        break;
      }
      const rawTarget = ctx.mentionedJids?.[0];
      const target = rawTarget ? rawTarget.replace(/:\d+(?=@)/, "") : undefined;
      const participants = (ctx.groupParticipants || []).map((jid) => jid.replace(/:\d+(?=@)/, ""));
      if (!target || !participants.includes(target)) {
        commandAllowed = false;
        reply = `⚠️ منشن العضو أو رد على رسالته. مثال: .${def.name} @العضو`;
        break;
      }
      if (target === (ctx.senderJid || "").replace(/:\d+(?=@)/, "")) {
        commandAllowed = false;
        reply = "⚠️ لا يمكنك تغيير رتبتك بنفسك بهذا الأمر.";
        break;
      }
      const botJid =
        (ctx.groupParticipants || []).find(
          (jid) => jid.includes("@s.whatsapp.net") && jid === (ctx.senderJid || ""),
        ) || "";
      if (target === botJid) {
        commandAllowed = false;
        reply = "⚠️ لا يمكن تغيير رتبة البوت.";
        break;
      }
      replyMentions = [target];
      groupAdminAction = def.name === "رفع-مشرف" ? "promote" : "demote";
      reply =
        def.name === "رفع-مشرف"
          ? `⬆️ جاري ترقية @${target.split("@")[0].split(":")[0]} إلى مشرف...`
          : `⬇️ جاري إزالة الإشراف عن @${target.split("@")[0].split(":")[0]}...`;
      break;
    }

    case "كتم":
    case "فك_كتم": {
      chargeQuota = false;
      if (ctx.channel !== "whatsapp" || !ctx.isGroup) {
        commandAllowed = false;
        reply = "⚠️ أمرا .كتم و.فك_كتم يعملان داخل جروبات واتساب فقط.";
        break;
      }
      if (!ctx.isGroupAdmin) {
        commandAllowed = false;
        reply = "⛔ لازم تكون مشرفًا في الجروب لاستخدام الأمر.";
        break;
      }
      if (!ctx.isBotGroupAdmin) {
        commandAllowed = false;
        reply = "⚠️ لازم ترفع البوت مشرفًا أولًا حتى يقدر يحذف رسائل العضو المكتوم.";
        break;
      }
      const rawTarget = ctx.mentionedJids?.[0];
      const target = rawTarget ? rawTarget.replace(/:\d+(?=@)/, "") : undefined;
      if (!target || !(ctx.groupParticipants || []).includes(target)) {
        commandAllowed = false;
        reply = "⚠️ منشن العضو أو رد على رسالته. مثال: .كتم @الشخص";
        break;
      }
      if (target === ctx.senderJid) {
        commandAllowed = false;
        reply = "⚠️ لا يمكنك كتم نفسك.";
        break;
      }
      if (def.name === "كتم") {
        db.prepare(
          `INSERT INTO whatsapp_group_mutes (group_jid, member_jid, muted_by, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(group_jid, member_jid) DO UPDATE SET muted_by = excluded.muted_by, created_at = excluded.created_at`,
        ).run(ctx.chatJid || "", target, ctx.senderJid || user.id, nowMs);
        reply = `🔇 تم كتم @${target.split("@")[0].split(":")[0]} بنجاح.\nأي رسالة جديدة منه في الجروب هيحذفها البوت تلقائيًا.`;
      } else {
        const result = db
          .prepare("DELETE FROM whatsapp_group_mutes WHERE group_jid = ? AND member_jid = ?")
          .run(ctx.chatJid || "", target);
        reply = result.changes
          ? `🔊 تم فك الكتم عن @${target.split("@")[0].split(":")[0]} بنجاح. يقدر يرسل رسائل تاني.`
          : "ℹ️ العضو ده مش مكتوم حاليًا.";
      }
      replyMentions = [target];
      break;
    }

    case "مراقبة": {
      if (ctx.channel === "whatsapp" && !ctx.isGroup) {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n⚠️ أمر *.مراقبة* مخصص للجروبات فقط.`;
        break;
      }
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const radar = getGroupRadarReport(gScope, argsText.trim() || "الجروب", nowMs);
      reply = radar.textReport;
      break;
    }

    case "مطلوب": {
      if (ctx.channel === "whatsapp" && !ctx.isGroup) {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n⚠️ أمر *.مطلوب* مخصص للجروبات فقط.`;
        break;
      }
      const targetId = ctx.mentionedJids?.[0] || ctx.senderJid || ctx.senderPhone || user.id;
      const targetName = argsText.replace(/@\S+/g, "").trim() || ctx.senderName || "عضو مميز";
      reply = buildWantedPosterData({ targetName, targetId }).caption;
      if (ctx.channel === "whatsapp") chargeQuota = false;
      break;
    }

    case "مبارزة": {
      if (ctx.channel === "whatsapp" && !ctx.isGroup) {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n⚠️ أمر *.مبارزة* مخصص للجروبات فقط.`;
        break;
      }
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const bRes = handleBattleCommand({
        groupJid: gScope,
        senderId: ctx.senderJid || ctx.senderPhone || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        mentionedId: ctx.mentionedJids?.[0] ?? null,
        nowMs,
      });
      reply = bRes.reply;
      if (!bRes.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }

    case "مافيا": {
      if (ctx.channel === "whatsapp" && !ctx.isGroup) {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n⚠️ أمر *.مافيا* مخصص للجروبات فقط.`;
        break;
      }
      if (ctx.channel === "whatsapp") {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n🕵️ جارٍ تنفيذ أمر المافيا...`;
        break;
      }
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const mRes = handleMafiaCommand({
        groupJid: gScope,
        senderId: ctx.senderJid || ctx.senderPhone || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        mentionedId: ctx.mentionedJids?.[0] ?? null,
        nowMs,
      });
      reply = mRes.reply;
      if (!mRes.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }

    case "كنز": {
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const tRes = handleTreasureCommand({
        groupJid: gScope,
        senderId: ctx.senderJid || ctx.senderPhone || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        nowMs,
      });
      reply = tRes.reply;
      if (!tRes.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }

    case "شخصيتك": {
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const pRes = handlePersonalityCommand({
        groupJid: gScope,
        senderId: ctx.senderJid || ctx.senderPhone || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        nowMs,
      });
      reply = pRes.reply;
      if (!pRes.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }

    case "ملف": {
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const targetId = ctx.mentionedJids?.[0] || ctx.senderJid || ctx.senderPhone || user.id;
      const targetName = ctx.mentionedJids?.[0]
        ? argsText.replace(/@\S+/g, "").trim() || `عضو ${targetId.split("@")[0].slice(-4)}`
        : ctx.senderName || user.display_name;
      reply = getMemberProfileData({
        groupJid: gScope,
        memberId: targetId,
        memberName: targetName,
        nowMs,
      }).caption;
      break;
    }

    case "الأساطير": {
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const scope = /عام|global|world/i.test(argsText) ? "global" : "group";
      reply = getLegendsLeaderboard({ groupJid: gScope, scope });
      break;
    }

    case "مزاد": {
      if (ctx.channel === "whatsapp" && !ctx.isGroup) {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n⚠️ أمر *.مزاد* مخصص للجروبات فقط.`;
        break;
      }
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const aRes = handleAuctionCommand({
        groupJid: gScope,
        senderId: ctx.senderJid || ctx.senderPhone || user.id,
        senderName: ctx.senderName || user.display_name,
        argsText,
        nowMs,
      });
      reply = aRes.reply;
      if (!aRes.ok) {
        chargeQuota = false;
        commandAllowed = false;
      }
      break;
    }

    case "سيناريو": {
      if (ctx.channel === "whatsapp") {
        chargeQuota = false;
        reply = `${ELITE_BRAND}\n🎬 جارٍ كتابة السيناريو...`;
        break;
      }
      const gScope = resolveEconomyScope({
        userId: user.id,
        chatJid: ctx.chatJid,
        isGroup: ctx.isGroup,
        senderJid: ctx.senderJid,
        senderPhone: ctx.senderPhone,
      }).groupJid;
      const sRes = await handleScenarioCommand({
        groupJid: gScope,
        creatorId: ctx.senderJid || ctx.senderPhone || user.id,
        genreInput: argsText,
        participants: [ctx.senderName || user.display_name],
        nowMs,
      });
      reply = sRes.reply;
      break;
    }

    case "vv": {
      chargeQuota = false;
      if (ctx.channel === "whatsapp") {
        reply = "⏳ جارٍ استرجاع الميديا...";
      } else {
        reply = buildViewOnceNoReplyMessage();
      }
      break;
    }

    default: {
      chargeQuota = false;
      commandAllowed = false;
      reply = `⚠️ الأمر .${def.name} مسجل في القائمة، لكن وظيفته غير مفعّلة بالكامل في إصدار البوت الحالي. لم يتم تنفيذ أي إجراء ولم تُخصم حصة. يرجى تحديث تنفيذ الأمر أولاً.`;
      break;
    }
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
