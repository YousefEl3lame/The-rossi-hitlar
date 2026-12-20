// Legacy plugin source: device/message metadata and server connectivity.
// Device identification from message IDs is heuristic, not authoritative.

import { getDevice } from "@whiskeysockets/baileys";

const IMAGE_URL = "https://file.garden/ap7Y3MCskKqaij8B/file_1795782423304.jpeg";
const PING_ENDPOINTS = [
  "https://www.google.com/",
  "https://www.cloudflare.com/",
  "https://www.github.com/"
];
const WA_VERSIONS = { android: "2.25.7", ios: "25.31.75", web: "2.2419.11" };

function detectDevice(messageId) {
  if (!messageId) return "unknown";
  try {
    const detected = getDevice(messageId);
    if (detected && detected !== "unknown") return detected;
  } catch {}
  if (/^[0-9A-F]{20}$/i.test(messageId)) return "ios";
  if (/^[0-9A-F]{32}$/i.test(messageId)) return "android";
  if (messageId.startsWith("3EB0")) return "web";
  return "unknown";
}

async function pingUrl(url) {
  const start = Date.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!response.ok) return null;
    return Date.now() - start;
  } catch { return null; }
}

function speedBar(ms) {
  if (ms === null) return "❌ غير متاح";
  const bars = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
  const score = Math.max(0, Math.min(bars.length - 1,
    Math.floor((300 - Math.min(ms, 300)) / (300 / bars.length))));
  return bars.slice(0, score + 1).join("") + `  ${ms}ms`;
}

const handler = async (m, { conn }) => {
  try {
    const targetId = m.mentionedJid?.[0] || m.quoted?.sender || m.sender;
    const quotedId = m.quoted?.id || m.quoted?.stanzaId || m.quoted?.key?.id;
    const messageId = m.quoted ? quotedId : m.key?.id;
    const deviceType = detectDevice(messageId);
    const osName = {
      android: "Android", ios: "iOS", web: "Web (Desktop)",
      desktop: "Desktop", bot: "Bot", unknown: "غير محدد"
    }[deviceType] || "غير محدد";

    const pings = await Promise.all(PING_ENDPOINTS.map(pingUrl));
    const valid = pings.filter((value) => value !== null);
    const average = valid.length
      ? Math.round(valid.reduce((sum, value) => sum + value, 0) / valid.length)
      : null;
    const speedLabel = average === null ? "❌" :
      average <= 70 ? "⚡⚡⚡ ممتاز" : average <= 150 ? "⚡⚡ جيد" : "⚡ بطيء";
    const version = WA_VERSIONS[deviceType] || "غير متاح";
    const caption = [
      "✅ *تم جمع البيانات المتاحة*",
      "────────────────────────",
      `👤 *المستخدم:* @${targetId.split("@")[0]}`,
      `📱 *النظام (تقديري):* ${osName} (${deviceType})`,
      `⚡ *زمن استجابة السيرفر:* ${average === null ? "غير متاح" : average + "ms"} ${speedLabel}`,
      `▸ ${speedBar(average)}`,
      `🧩 *إصدار واتساب:* ${version} (قيمة مرجعية غير مؤكدة)`,
      "🔒 *التشفير:* واتساب يستخدم التشفير التام بين الطرفين في المحادثات الشخصية.",
      "────────────────────────",
      "> ⚡ ROSSI & HITLAR"
    ].join("\n");

    await conn.sendMessage(m.chat, {
      image: { url: IMAGE_URL }, caption, mentions: [targetId]
    }, { quoted: m });
  } catch (error) {
    console.error("[DEVICEINFO]", error);
    await m.reply(`❌ حدث خطأ: ${error instanceof Error ? error.message : String(error)}`);
  }
};

handler.help = ["جهاز <منشن/رد>"];
handler.tags = ["info"];
handler.command = /^(جهاز|device|الجهاز)$/i;
export default handler;
