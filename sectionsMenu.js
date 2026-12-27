import fs from "node:fs";
import path from "node:path";
import { BRAND_NAME } from "./server/config.ts";
import { getAllCommandDefinitions } from "./server/commands/catalog.ts";
import { generateWAMessageFromContent, normalizeMessageContent, proto } from "@whiskeysockets/baileys";

export const BOT_NAME = BRAND_NAME;
export const PREFIX = ".";

const MAX_ROWS_PER_LIST = 10;
const CHANNEL_URL = "https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336";

function getLiveSections() {
  const grouped = new Map();
  for (const command of getAllCommandDefinitions()) {
    // Keep the legacy .ارزع command entirely outside the menu refactor.
    // It remains registered and executable through the existing command engine.
    if (command.name === "ارزع" || /^15\.\s*إضافة الجروبات/.test(String(command.category))) continue;
    if (!grouped.has(command.category)) grouped.set(command.category, []);
    grouped.get(command.category).push(command);
  }
  return [...grouped.entries()].map(([category, commands], index) => ({
    number: index + 1,
    title: String(category).replace(/^\s*\d+\.\s*/, "").trim(),
    commands,
    rowId: `${PREFIX}sec_${index + 1}`,
  }));
}

function getArtworkBuffer() {
  const referenceArtworkPath = path.resolve(process.cwd(), "image", "menu-reference.jpg");
  const bannerPath = path.resolve(process.cwd(), "rossi-hitlar.png");
  const fallbackImagePath = path.resolve(process.cwd(), "image", "menu.png");
  const artworkPath = fs.existsSync(referenceArtworkPath)
    ? referenceArtworkPath
    : fs.existsSync(bannerPath)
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

async function sendNativeFlowList(sock, jid, quoted, bodyText, footerText, buttonTitle, sectionTitle, rows) {
  // Use WhatsApp's native-flow single-select as the primary format.
  // The legacy listMessage API can resolve without throwing while WhatsApp
  // silently renders only the page text (no visible selection button).
  const params = {
    title: buttonTitle,
    sections: [{
      title: sectionTitle,
      rows: rows.map((row) => ({
        header: String(row.header || ""),
        title: String(row.title || "").slice(0, 24),
        description: String(row.description || "").slice(0, 72),
        id: String(row.id || ""),
      })),
    }],
  };

  const content = {
    viewOnceMessage: {
      message: {
        messageContextInfo: {
          deviceListMetadata: {},
          deviceListMetadataVersion: 2,
        },
        interactiveMessage: proto.Message.InteractiveMessage.create({
          body: proto.Message.InteractiveMessage.Body.create({ text: bodyText }),
          footer: proto.Message.InteractiveMessage.Footer.create({ text: footerText }),
          nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: [{
              name: "single_select",
              buttonParamsJson: JSON.stringify(params),
            }],
          }),
        }),
      },
    },
  };

  try {
    const generated = generateWAMessageFromContent(jid, content, {
      userJid: sock.user?.id,
      quoted,
    });
    if (!generated?.message || !generated?.key?.id) {
      throw new Error("Baileys did not generate a valid native-flow message.");
    }
    await sock.relayMessage(jid, generated.message, { messageId: generated.key.id });
    console.info("[ROSSI MENU] Native-flow single-select menu relayed.", {
      jid,
      sectionTitle,
      rowCount: rows.length,
    });
  } catch (error) {
    console.error("[ROSSI MENU] Native-flow menu send failed.", {
      jid,
      sectionTitle,
      rowCount: rows.length,
      error: error instanceof Error ? error.stack || error.message : String(error),
    });
    throw error;
  }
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
    "👇 اضغط على «اختيار القسم» لعرض الأقسام، ثم اختر الأمر من القائمة.",
    "",
    "📢 القناة الرسمية:",
    CHANNEL_URL,
  ].join("\n");

  const artwork = getArtworkBuffer();
  if (artwork) {
    await sock.sendMessage(jid, { image: artwork, caption: introText }, { quoted });
  } else {
    await sock.sendMessage(jid, { text: introText }, { quoted });
  }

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

    await sendNativeFlowList(
      sock,
      jid,
      quoted,
      `👑 أقسام ${BOT_NAME} — القائمة ${pageIndex + 1} من ${pages.length}`,
      BOT_NAME,
      "اختيار القسم",
      "الأقسام المتاحة",
      rows
    );
  }
}

export async function sendSectionCommandsCard(sock, jid, quoted, sectionNumber) {
  const liveSections = getLiveSections();
  const section = liveSections.find((item) => item.number === Number(sectionNumber));
  if (!section) return false;

  const artwork = getArtworkBuffer();
  if (artwork) {
    const sectionCaption = [
      `👑 *${BOT_NAME}*`,
      `📁 *${section.number}. ${section.title}*`,
      `📦 عدد الأوامر: ${section.commands.length}`,
      "👇 اختر الأمر من القائمة لتشغيله مباشرة.",
    ].join("\n");
    await sock.sendMessage(jid, { image: artwork, caption: sectionCaption }, { quoted });
  }

  const commandPages = [];
  for (let offset = 0; offset < section.commands.length; offset += MAX_ROWS_PER_LIST - 1) {
    commandPages.push(section.commands.slice(offset, offset + MAX_ROWS_PER_LIST - 1));
  }

  for (let pageIndex = 0; pageIndex < commandPages.length; pageIndex += 1) {
    const rows = commandPages[pageIndex].map((cmd) => ({
      title: `.${cmd.name}`.slice(0, 24),
      description: String(cmd.description || "تشغيل الأمر").slice(0, 72),
      id: `${PREFIX}run_${encodeURIComponent(cmd.name)}`,
    }));
    rows.push({
      title: "🏠 الرئيسية",
      description: "العودة إلى قائمة الأقسام",
      id: `${PREFIX}اوامر`,
    });

    await sendNativeFlowList(
      sock,
      jid,
      quoted,
      `📁 ${section.number}. ${section.title} — الأوامر ${pageIndex + 1} من ${commandPages.length}`,
      BOT_NAME,
      "اختيار الأمر",
      section.title.slice(0, 24),
      rows
    );
  }
  return true;
}

export function extractSelectedRowId(msg) {
  const normalized = normalizeMessageContent(msg.message) || msg.message || {};
  const listId = normalized.listResponseMessage?.singleSelectReply?.selectedRowId;
  if (listId) return listId;

  const paramsJson =
    normalized.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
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

export function resolveSectionSelection(msg, body = "") {
  const rowId = extractSelectedRowId(msg);
  const selected = String(rowId || "").trim();

  if (selected === ".sections_list" || selected === ".اوامر") {
    return { type: "home" };
  }

  const sectionMatch = selected.match(/^\.sec_(\d+)$/);
  if (sectionMatch) {
    return { type: "section", sectionNumber: Number(sectionMatch[1]) };
  }

  const commandMatch = selected.match(/^\.run_(.+)$/);
  if (commandMatch) {
    try {
      return { type: "command", commandName: decodeURIComponent(commandMatch[1]) };
    } catch {
      return null;
    }
  }

  const typedSection = String(body || "").trim().match(/^\.(?:اوامر|menu|help|قائمة)\s*(\d{1,2})$/i);
  if (typedSection) {
    return { type: "section", sectionNumber: Number(typedSection[1]) };
  }
  return null;
}