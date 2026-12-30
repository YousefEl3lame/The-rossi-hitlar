import { CATEGORIES } from "./commandsData.js";

const BOT_CONFIG = {
  brand: "𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹",
  title: "𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹",
  bannerUrl: "https://raw.githubusercontent.com/YousefEl3lame/The-rossi-hitlar/main/rossi-hitlar.png",
  channelUrl: "https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336",
  footer: "𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹"
};

const MAX_ROWS_PER_SECTION = 10;

export function getTotalCommandsCount() {
  return CATEGORIES.reduce((sum, cat) => sum + cat.commands.length, 0);
}

export function formatDateTimeCairo(date = new Date()) {
  const d = date.toLocaleDateString("en-GB", { timeZone: "Africa/Cairo" });
  const t = date.toLocaleTimeString("en-GB", { timeZone: "Africa/Cairo", hour12: false });
  return { date: d, time: t };
}

function buildHeaderMedia() {
  const url = String(BOT_CONFIG.bannerUrl || "").trim();
  const hasRealUrl = url && !url.includes("example.com");
  if (!hasRealUrl) return undefined;
  return {
    hasMediaAttachment: true,
    imageMessage: { url }
  };
}

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function buildMainMenuInteractive(senderNumber, uptimeText) {
  const { date, time } = formatDateTimeCairo();
  const totalCmds = getTotalCommandsCount();

  const body = [
    `⚙️ *${BOT_CONFIG.title}*`,
    `👤 *NUMBER:* ${senderNumber}`,
    `⏱️ *UPTIME:* ${uptimeText}`,
    `📅 *DATE:* ${date}`,
    `🕒 *TIME:* ${time}`,
    `📦 *COMMANDS:* ${totalCmds}`,
    `📂 *CATEGORIES:* ${CATEGORIES.length}`,
    ``,
    `اضغط *الأقسام* لاختيار القسم المطلوب.`
  ].join("\n");

  const header = buildHeaderMedia();

  return {
    interactiveMessage: {
      ...(header ? { header } : {}),
      body: { text: body },
      footer: { text: BOT_CONFIG.footer },
      nativeFlowMessage: {
        buttons: [
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({ display_text: "📂 الأقسام", id: "open_categories" })
          },
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({ display_text: "⚙️ تنصيب البوت", id: ".تنصيب" })
          },
          {
            name: "cta_url",
            buttonParamsJson: JSON.stringify({ display_text: "📢 القناة", url: BOT_CONFIG.channelUrl })
          }
        ]
      }
    }
  };
}

export function buildCategoriesPickerInteractive() {
  const rows = CATEGORIES.map((cat, idx) => ({
    header: `قسم ${idx + 1}`,
    title: String(cat.title || "").slice(0, 24),
    description: `${cat.commands.length} أمر`,
    id: `cat_${idx}`
  }));

  const sections = chunkArray(rows, MAX_ROWS_PER_SECTION).map((chunk, i, arr) => ({
    title: arr.length > 1 ? `الأقسام (${i + 1}/${arr.length})` : `الأقسام الـ ${CATEGORIES.length}`,
    rows: chunk
  }));

  return {
    interactiveMessage: {
      body: { text: `📂 *الأقسام (${CATEGORIES.length})*\nاختر القسم من القائمة:` },
      footer: { text: BOT_CONFIG.footer },
      nativeFlowMessage: {
        buttons: [
          {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
              title: "اختر القسم",
              sections
            })
          },
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({ display_text: "🏠 الرئيسية", id: ".menu" })
          }
        ]
      }
    }
  };
}

export function buildCategoryCardInteractive(catIndex) {
  const cat = CATEGORIES[catIndex];
  if (!cat) return null;

  const cmdRows = cat.commands.map((rawCmd) => {
    const cmd = String(rawCmd || "").trim();
    const displayCmd = cmd.startsWith(".") ? cmd : `.${cmd}`;
    return {
      title: displayCmd.slice(0, 24),
      description: `تشغيل ${displayCmd}`,
      id: `run_${catIndex}_${encodeURIComponent(displayCmd)}`
    };
  });

  const sections = chunkArray(cmdRows, MAX_ROWS_PER_SECTION).map((chunk, i, arr) => ({
    title: arr.length > 1 ? `${cat.title} (${i + 1}/${arr.length})` : cat.title,
    rows: chunk
  }));

  const body = [
    `📁 *${catIndex + 1}. ${cat.title}*`,
    `📦 *COMMANDS:* ${cat.commands.length}`,
    ``,
    `اضغط *اختيار الأمر* لتشغيل أمر مباشرة.`
  ].join("\n");

  const header = buildHeaderMedia();

  return {
    interactiveMessage: {
      ...(header ? { header } : {}),
      body: { text: body },
      footer: { text: BOT_CONFIG.footer },
      nativeFlowMessage: {
        buttons: [
          {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
              title: "اختيار الأمر",
              sections
            })
          },
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({ display_text: "📂 رجوع للأقسام", id: "open_categories" })
          },
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({ display_text: "🏠 الرئيسية", id: ".menu" })
          }
        ]
      }
    }
  };
}
