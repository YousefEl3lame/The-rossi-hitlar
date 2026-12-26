import { CATEGORIES } from "./commandsData.js";

const BOT_CONFIG = {
  name: "COMMAND CENTER",
  bannerUrl: "https://example.com/banner.jpg",
  channelUrl: "https://whatsapp.com/channel/XXXX",
  ownerDisplay: "✘⁞يو໑سْف͜ـ༗ـ ✘⁞𝟗𝟗𝟗"
};

export function getTotalCommandsCount() {
  return CATEGORIES.reduce((sum, cat) => sum + cat.commands.length, 0);
}

export function buildMainMenuMessage(senderNumber, uptimeText) {
  const totalCmds = getTotalCommandsCount();
  const bodyText = [
    `⚙️ *${BOT_CONFIG.name}*`,
    `👤 *NUMBER:* ${senderNumber}`,
    `⏱️ *UPTIME:* ${uptimeText}`,
    `📦 *COMMANDS:* ${totalCmds}`,
    `📂 *CATEGORIES:* ${CATEGORIES.length}`,
    ``,
    `اختر *الأقسام* لعرض الأقسام الـ 14 أو *تنصيب البوت*.`
  ].join("\n");

  const buttons = [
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
  ];

  return {
    interactiveMessage: {
      header: {
        hasMediaAttachment: true,
        imageMessage: { url: BOT_CONFIG.bannerUrl }
      },
      body: { text: bodyText },
      footer: { text: BOT_CONFIG.ownerDisplay },
      nativeFlowMessage: { buttons }
    }
  };
}

export function buildCategoriesListMessage() {
  const rows = CATEGORIES.map((cat, index) => ({
    header: `قسم ${index + 1}`,
    title: cat.title,
    description: `${cat.commands.length} أمر`,
    id: `cat_${cat.id}`
  }));

  return {
    interactiveMessage: {
      body: { text: `📂 *الأقسام (${CATEGORIES.length})*\nاختر القسم المطلوب:` },
      footer: { text: "رجوع للرئيسية عبر .menu" },
      nativeFlowMessage: {
        buttons: [
          {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
              title: "اختر القسم",
              sections: [{ title: "أقسام البوت الـ 14", rows }]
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

export function buildCategoryCommandsText(categoryId) {
  const index = CATEGORIES.findIndex((c) => c.id === categoryId);
  if (index === -1) {
    return `❌ رقم القسم غير صحيح. الأقسام المتاحة من 1 إلى ${CATEGORIES.length}. اكتب *.menu* لعرض القائمة.`;
  }
  const cat = CATEGORIES[index];
  return [
    `📁 *${index + 1}. ${cat.title}*`,
    `⚡ *الأوامر (${cat.commands.length}):*`,
    cat.commands.join("  •  "),
    ``,
    `اكتب *.menu* للرجوع للقائمة الرئيسية.`
  ].join("\n");
}

export function buildTextCategoriesFallback(categories = CATEGORIES) {
  const half = Math.ceil(categories.length / 2);
  const part1 = categories.slice(0, half);
  const part2 = categories.slice(half);

  const formatPart = (list, startIndex, title) => {
    const lines = list.map((cat, i) => {
      const num = startIndex + i + 1;
      return `${num}. *${cat.title}* (${cat.commands.length} أمر)`;
    });
    return [
      `👑 *${title}*`,
      ...lines,
      ``,
      `اكتب *.قسم الرقم* لعرض الأوامر (مثال: *.قسم 1*)`
    ].join("\n");
  };

  return [
    formatPart(part1, 0, "الأقسام — القائمة 1 من 2"),
    formatPart(part2, half, "الأقسام — القائمة 2 من 2")
  ];
}
