import fs from "node:fs";
import path from "node:path";
import { BRAND_NAME } from "./server/config.ts";
import { getAllCommandDefinitions } from "./server/commands/catalog.ts";
import { normalizeMessageContent } from "@whiskeysockets/baileys";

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
  // Use Baileys 7 native-flow quick replies. Legacy listMessage is not
  // supported for LID recipients (@lid); quick replies are the compatible
  // interactive control and support up to 10 choices per message.
  const buttons = rows.map((row) => ({
    name: "quick_reply",
    buttonParamsJson: JSON.stringify({
      display_text: String(row.title || "").slice(0, 24),
      id: String(row.id || row.rowId || ""),
    }),
  }));

  try {
    const sent = await sock.sendMessage(
      jid,
      {
        interactive: {
          header: { title: buttonTitle },
          body: bodyText,
          footer: footerText,
          nativeFlow: { buttons },
        },
      },
      { quoted }
    );
    if (!sent?.key?.id) throw new Error("WhatsApp did not return a message key for the native-flow menu.");
    console.info("[ROSSI MENU] Native-flow quick replies sent.", {
      jid,
      sectionTitle,
      rowCount: buttons.length,
    });
  } catch (error) {
    console.error("[ROSSI MENU] Native-flow menu send failed; using text fallback.", {
      jid,
      sectionTitle,
      rowCount: buttons.length,
      error: error instanceof Error ? error.stack || error.message : String(error),
    });
    const fallbackText = [
      bodyText,
      "",
      "القائمة التفاعلية غير متاحة في هذا الاتصال. استخدم الاختيارات النصية التالية:",
      ...rows.map((row) => `• ${row.title} — ${row.id || row.rowId}`),
    ].join("\\n");
    await sock.sendMessage(jid, { text: fallbackText }, { quoted });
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
  const normalized = normalizeMessageContent(msg?.message) || msg?.message || {};
  const roots = [normalized, msg?.message].filter(Boolean);
  const seen = new Set();
  const queue = roots.map((value) => ({ value, depth: 0 }));

  const parseParams = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return "";
    try {
      const parsed = JSON.parse(raw);
      for (const key of ["id", "selected_id", "selectedId", "selectedRowId", "row_id", "button_id", "buttonId"]) {
        if (typeof parsed?.[key] === "string" && parsed[key].trim()) return parsed[key].trim();
      }
    } catch {
      // Some clients return a non-JSON response payload.
    }
    return "";
  };

  while (queue.length) {
    const { value, depth } = queue.shift();
    if (!value || typeof value !== "object" || seen.has(value) || depth > 14) continue;
    seen.add(value);

    const directCandidates = [
      value.listResponseMessage?.singleSelectReply?.selectedRowId,
      value.buttonsResponseMessage?.selectedButtonId,
      value.templateButtonReplyMessage?.selectedId,
      // paramsJson contains the selected row id; name is usually only "quick_reply".
      value.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson
        ? parseParams(value.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson)
        : "",
      value.nativeFlowResponseMessage?.paramsJson
        ? parseParams(value.nativeFlowResponseMessage.paramsJson)
        : "",
      // Some clients expose the selected id directly as name; ignore generic action names.
      typeof value.interactiveResponseMessage?.nativeFlowResponseMessage?.name === "string" &&
        /^\\.(?:sec_\\d+|run_.+|اوامر)$/.test(value.interactiveResponseMessage.nativeFlowResponseMessage.name)
        ? value.interactiveResponseMessage.nativeFlowResponseMessage.name
        : "",
      typeof value.nativeFlowResponseMessage?.name === "string" &&
        /^\\.(?:sec_\\d+|run_.+|اوامر)$/.test(value.nativeFlowResponseMessage.name)
        ? value.nativeFlowResponseMessage.name
        : "",
    ];
    for (const candidate of directCandidates) {
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }

    for (const [key, child] of Object.entries(value)) {
      if (child && typeof child === "object") {
        queue.push({ value: child, depth: depth + 1 });
      } else if (
        typeof child === "string" &&
        ["selectedButtonId", "selectedRowId", "buttonId", "rowId", "selectedId"].includes(key) &&
        child.trim()
      ) {
        return child.trim();
      }
    }
  }
  return "";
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