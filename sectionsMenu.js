import fs from "node:fs";
import path from "node:path";
import { BRAND_NAME } from "./server/config.ts";
import { getAllCommandDefinitions } from "./server/commands/catalog.ts";

export const BOT_NAME = BRAND_NAME;
export const PREFIX = ".";

const MAX_ROWS_PER_LIST = 10;
const CHANNEL_URL = "https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336";

function getLiveSections() {
  const grouped = new Map();
  for (const command of getAllCommandDefinitions()) {
    if (!grouped.has(command.category)) grouped.set(command.category, []);
    grouped.get(command.category).push(command);
  }
  return [...grouped.entries()].map(([category, commands], index) => ({
    number: index + 1,
    title: category,
    commands,
    rowId: `${PREFIX}sec_${index + 1}`,
  }));
}

function getArtworkBuffer() {
  const bannerPath = path.resolve(process.cwd(), "rossi-hitlar.png");
  const fallbackImagePath = path.resolve(process.cwd(), "image", "menu.png");
  const artworkPath = fs.existsSync(bannerPath)
    ? bannerPath
    : fs.existsSync(fallbackImagePath)
      ? fallbackImagePath
      : null;
  return artworkPath ? fs.readFileSync(artworkPath) : null;
}

function formatSection(section) {
  return [
    `*${section.title} (${section.commands.length} أمر)*`,
    ...section.commands.map((command) => `• .${command.name} — ${command.description}`),
  ].join("\n");
}

function buildInteractiveListPayload(bodyText, footerText, buttonTitle, sectionTitle, rows, extraButtons = []) {
  return {
    interactiveMessage: {
      body: { text: bodyText },
      footer: { text: footerText },
      nativeFlowMessage: {
        buttons: [
          {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
              title: buttonTitle,
              sections: [{ title: sectionTitle, rows }],
            }),
          },
          ...extraButtons,
        ],
      },
    },
  };
}

export async function sendSectionsMenu(sock, jid, quoted, userName = "") {
  const liveSections = getLiveSections();
  const totalCommands = liveSections.reduce((sum, section) => sum + section.commands.length, 0);
  const displayName = String(userName || "").trim() || "صديقي";

  const introText = [
    `👋 أهلاً ${displayName}`,
    `👑 *قائمة أوامر ${BOT_NAME}*`,
    `📦 ${totalCommands} أمر مسجل فعلياً في المشروع.`,
    "",
    "👇 اضغط على «الأقسام» أو «اختيار القسم» لعرض أوامر القسم مباشرة.",
    "",
    "📢 القناة الرسمية:",
    CHANNEL_URL,
  ].join("\n");

  const artwork = getArtworkBuffer();

  // 1. إرسال الكارت الرئيسي (مع محاولة أزرار nativeFlow بدون زر المطور)
  try {
    await sock.sendMessage(
      jid,
      {
        interactiveMessage: {
          header: artwork
            ? { hasMediaAttachment: true, imageMessage: await sock.prepareWAMessageMedia ? undefined : undefined }
            : undefined,
          body: { text: introText },
          footer: { text: BOT_NAME },
          nativeFlowMessage: {
            buttons: [
              {
                name: "quick_reply",
                buttonParamsJson: JSON.stringify({ display_text: "📂 الأقسام", id: `${PREFIX}sections_list` }),
              },
              {
                name: "quick_reply",
                buttonParamsJson: JSON.stringify({ display_text: "⚙️ تنصيب البوت", id: `${PREFIX}تنصيب` }),
              },
              {
                name: "cta_url",
                buttonParamsJson: JSON.stringify({ display_text: "📢 القناة", url: CHANNEL_URL }),
              },
            ],
          },
        },
      },
      { quoted }
    );
  } catch {
    if (artwork) {
      await sock.sendMessage(jid, { image: artwork, caption: introText }, { quoted });
    } else {
      await sock.sendMessage(jid, { text: introText }, { quoted });
    }
  }

  // 2. تقسيم الأقسام إلى قوائم (كل قائمة بحد أقصى 10 صفوف)
  const pages = [];
  for (let offset = 0; offset < liveSections.length; offset += MAX_ROWS_PER_LIST) {
    pages.push(liveSections.slice(offset, offset + MAX_ROWS_PER_LIST));
  }

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const rows = pages[pageIndex].map((section) => ({
      header: `قسم ${section.number}`,
      title: section.title.slice(0, 24),
      description: `${section.commands.length} أمر`,
      id: section.rowId,
    }));

    const listTitle = `👑 أقسام ${BOT_NAME} — القائمة ${pageIndex + 1} من ${pages.length}`;

    try {
      await sock.sendMessage(
        jid,
        buildInteractiveListPayload(
          listTitle,
          BOT_NAME,
          "اختيار القسم",
          "الأقسام المتاحة",
          rows
        ),
        { quoted }
      );
    } catch {
      // Fallback نصي واضح لو الحساب/النسخة لا تدعم القوائم التفاعلية
      const textFallback = [
        `*${listTitle}*`,
        ...pages[pageIndex].map((s) => `${s.number}. ${s.title} (${s.commands.length} أمر)`),
        `اكتب *.اوامر <رقم>* لعرض القسم.`,
      ].join("\n");
      await sock.sendMessage(jid, { text: textFallback }, { quoted });
    }
  }
}

export async function sendSectionCommandsCard(sock, jid, quoted, sectionNumber) {
  const liveSections = getLiveSections();
  const section = liveSections.find((item) => item.number === Number(sectionNumber));
  if (!section) return false;

  const rows = section.commands.slice(0, 25).map((cmd) => ({
    title: `.${cmd.name}`.slice(0, 24),
    description: String(cmd.description || "تشغيل الأمر").slice(0, 72),
    id: `${PREFIX}run_${encodeURIComponent(cmd.name)}`,
  }));

  try {
    await sock.sendMessage(
      jid,
      buildInteractiveListPayload(
        `📁 *${section.number}. ${section.title}* (${section.commands.length} أمر)`,
        BOT_NAME,
        "اختيار الأمر",
        section.title.slice(0, 24),
        rows,
        [
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({ display_text: "🏠 الرئيسية", id: `${PREFIX}اوامر` }),
          },
        ]
      ),
      { quoted }
    );
  } catch {
    await sock.sendMessage(jid, { text: formatSection(section) }, { quoted });
  }
  return true;
}

export function extractSelectedRowId(msg) {
  const listId = msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId;
  if (listId) return listId;

  const paramsJson =
    msg.message?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (paramsJson) {
    try {
      const parsed = JSON.parse(paramsJson);
      if (parsed?.id) return parsed.id;
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveSectionReply(msg, body = "") {
  const rowId = extractSelectedRowId(msg);
  const liveSections = getLiveSections();
  const rowMatch = String(rowId || "").match(/^\.sec_(\d+)$/);
  if (rowMatch) {
    const section = liveSections.find((item) => item.number === Number(rowMatch[1]));
    return section ? formatSection(section) : null;
  }

  const trimmed = body.trim();
  const match = trimmed.match(/^\.(?:اوامر|menu|help|قائمة)\s*(\d{1,2})$/i);
  if (match) {
    const section = liveSections.find((item) => item.number === Number(match[1]));
    return section ? formatSection(section) : null;
  }
  return null;
}
