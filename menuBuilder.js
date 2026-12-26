import { CATEGORIES } from "./commandsData.js";

const BOT_CONFIG = {
  brand: "ROSSI&HITLAR",
  title: "COMMAND CENTER",
  bannerUrl: "https://example.com/banner.jpg",
  channelUrl: "https://whatsapp.com/channel/0029Vb9gBRI3WHTTN2NMD336",
  footer: "ROSSI&HITLAR"
};

export function getTotalCommandsCount() {
  return CATEGORIES.reduce((sum, cat) => sum + cat.commands.length, 0);
}

export function formatDateTimeCairo(date = new Date()) {
  const d = date.toLocaleDateString("en-GB", { timeZone: "Africa/Cairo" });
  const t = date.toLocaleTimeString("en-GB", { timeZone: "Africa/Cairo", hour12: false });
  return { date: d, time: t };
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

  return {
    interactiveMessage: {
      header: {
        hasMediaAttachment: true,
        imageMessage: { url: BOT_CONFIG.bannerUrl }
      },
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
    title: cat.title,
    description: `${cat.commands.length} أمر`,
    id: `cat_${idx}`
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
              sections: [{ title: "الأقسام الـ 14", rows }]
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

  const cmdRows = cat.commands.map((cmd) => ({
    title: cmd,
    description: `تشغيل ${cmd}`,
    id: `run_${catIndex}_${encodeURIComponent(cmd)}`
  }));

  const body = [
    `📁 *${catIndex + 1}. ${cat.title}*`,
    `📦 *COMMANDS:* ${cat.commands.length}`,
    ``,
    `اضغط *اختيار الأمر* لتشغيل أمر مباشرة.`
  ].join("\n");

  return {
    interactiveMessage: {
      header: {
        hasMediaAttachment: true,
        imageMessage: { url: BOT_CONFIG.bannerUrl }
      },
      body: { text: body },
      footer: { text: BOT_CONFIG.footer },
      nativeFlowMessage: {
        buttons: [
          {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
              title: "اختيار الأمر",
              sections: [{ title: cat.title, rows: cmdRows }]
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
