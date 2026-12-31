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

export const sections = getLiveSections().map((section) => ({
  title: section.title,
  rows: section.commands.map((cmd) => ({
    title: `.${cmd.name}`,
    rowId: `${PREFIX}run_${encodeURIComponent(cmd.name)}`,
    description: String(cmd.description || "تشغيل الأمر"),
  })),
}));

export const allSectionCommands = Object.fromEntries(
  getAllCommandDefinitions().map((cmd) => [cmd.name, String(cmd.description || "")])
);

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

async function sendNativeFlowList(sock, jid, quoted, bodyText, footerText, buttonTitle, sectionTitle, rows, showDeveloperButton = false) {
  // WhatsApp native-flow lists must use one single_select button containing
  // sections/rows. Sending every category as quick_reply buttons exceeds the
  // supported quick-reply layout and makes WhatsApp drop the interactive UI.
  const listRows = rows.map((row) => ({
    header: String(row.header || ""),
    title: String(row.title || "").slice(0, 24),
    description: String(row.description || "").slice(0, 72),
    id: String(row.id || row.rowId || ""),
  }));
  const buttons = [{
    name: "single_select",
    buttonParamsJson: JSON.stringify({
      title: String(buttonTitle || "اختيار"),
      sections: [{
        title: String(sectionTitle || "الاختيارات"),
        rows: listRows,
      }],
    }),
  }];
  if (showDeveloperButton) {
    buttons.push({
      name: "quick_reply",
      buttonParamsJson: JSON.stringify({
        display_text: "👨‍💻 المطور",
        id: `${PREFIX}run_${encodeURIComponent("المطور")}`,
      }),
    });
  }

  // Prefer Baileys' native list-message encoder first. This is rendered as
  // WhatsApp's standard interactive list (button + selectable rows), avoiding
  // a manually relayed native-flow payload that can be silently ignored by
  // some linked-device clients.
  try {
    await sock.sendMessage(jid, {
      text: bodyText,
      footer: footerText,
      title: String(buttonTitle || BOT_NAME),
      buttonText: String(buttonTitle || "اختيار"),
      sections: [{
        title: String(sectionTitle || "الاختيارات"),
        rows: listRows.map((row) => ({
          title: row.title,
          rowId: row.id,
          description: row.description,
        })),
      }],
    }, { quoted });
    console.info("[ROSSI MENU] WhatsApp interactive list sent.", {
      jid,
      sectionTitle,
      rowCount: listRows.length,
    });
    return;
  } catch (listError) {
    console.warn("[ROSSI MENU] Standard interactive list failed; trying native-flow.", {
      jid,
      sectionTitle,
      error: listError instanceof Error ? listError.stack || listError.message : String(listError),
    });
  }

  try {
    const messageContent = {
      viewOnceMessage: {
        message: {
          messageContextInfo: {
            deviceListMetadata: {},
            deviceListMetadataVersion: 2,
          },
          interactiveMessage: proto.Message.InteractiveMessage.create({
            header: proto.Message.InteractiveMessage.Header.create({
              title: buttonTitle,
            }),
            body: proto.Message.InteractiveMessage.Body.create({
              text: bodyText,
            }),
            footer: proto.Message.InteractiveMessage.Footer.create({
              text: footerText,
            }),
            nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
              buttons,
            }),
          }),
        },
      },
    };

    const prepared = generateWAMessageFromContent(jid, messageContent, { quoted });
    if (!prepared?.message) {
      throw new Error("Baileys did not prepare the native-flow menu message.");
    }
    await sock.relayMessage(jid, prepared.message, {
      messageId: prepared.key?.id,
    });
    console.info("[ROSSI MENU] Native-flow single-select list sent.", {
      jid,
      sectionTitle,
      rowCount: buttons.length,
    });
  } catch (error) {
    console.error("[ROSSI MENU] Native-flow single-select menu send failed; using text fallback.", {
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
    ].join("\n");
    await sock.sendMessage(jid, { text: fallbackText }, { quoted });
  }
}

/**
 * @param {any} sock
 * @param {string} jid
 * @param {any} quoted
 * @param {string} [userName]
 * @param {number} [requestedPage]
 * @returns {Promise<void>}
 */
export async function sendSectionsMenu(sock, jid, quoted, userName = "", requestedPage = 1) {
  const liveSections = getLiveSections();
  const totalCommands = liveSections.reduce((sum, section) => sum + section.commands.length, 0);
  const displayName = String(userName || "").trim() || "صديقي";
  const SECTIONS_PER_PAGE = 8;
  const totalPages = Math.max(1, Math.ceil(liveSections.length / SECTIONS_PER_PAGE));
  const pageNumber = Math.min(totalPages, Math.max(1, Number(requestedPage) || 1));
  const start = (pageNumber - 1) * SECTIONS_PER_PAGE;
  const pageSections = liveSections.slice(start, start + SECTIONS_PER_PAGE);

  if (pageNumber === 1) {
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
  }

  const rows = pageSections.map((section) => ({
    header: `قسم ${section.number}`,
    title: section.title.slice(0, 24),
    description: `${section.commands.length} أمر`,
    id: section.rowId,
  }));

  if (pageNumber > 1) {
    rows.push({
      title: "⬅️ السابق",
      description: "عرض الأقسام السابقة",
      id: `.catpage_${pageNumber - 1}`,
    });
  }
  if (pageNumber < totalPages) {
    rows.push({
      title: "التالي ➡️",
      description: "عرض المزيد من الأقسام",
      id: `.catpage_${pageNumber + 1}`,
    });
  }

  await sendNativeFlowList(
    sock,
    jid,
    quoted,
    `👑 أقسام ${BOT_NAME} — الصفحة ${pageNumber} من ${totalPages}`,
    BOT_NAME,
    "اختيار القسم",
    "الأقسام المتاحة",
    rows,
    true
  );
}

export async function sendSectionCommandsCard(sock, jid, quoted, sectionNumber, requestedPage = 1) {
  const liveSections = getLiveSections();
  const section = liveSections.find((item) => item.number === Number(sectionNumber));
  if (!section) return false;

  // Send only one page per selection. WhatsApp native-flow supports at most
  // 10 quick replies, so reserve three rows for Previous / Home / Next.
  const COMMANDS_PER_PAGE = 7;
  const totalPages = Math.max(1, Math.ceil(section.commands.length / COMMANDS_PER_PAGE));
  const pageNumber = Math.min(totalPages, Math.max(1, Number(requestedPage) || 1));
  const start = (pageNumber - 1) * COMMANDS_PER_PAGE;
  const pageCommands = section.commands.slice(start, start + COMMANDS_PER_PAGE);

  const rows = pageCommands.map((cmd) => ({
    title: `.${cmd.name}`.slice(0, 24),
    description: String(cmd.description || "تشغيل الأمر").slice(0, 72),
    id: `${PREFIX}run_${encodeURIComponent(cmd.name)}`,
  }));

  if (pageNumber > 1) {
    rows.push({
      title: "⬅️ السابق",
      description: "عرض الصفحة السابقة",
      id: `${PREFIX}secpage_${section.number}_${pageNumber - 1}`,
    });
  }
  rows.push({
    title: "🏠 الرئيسية",
    description: "العودة إلى قائمة الأقسام",
    id: `${PREFIX}اوامر`,
  });
  if (pageNumber < totalPages) {
    rows.push({
      title: "التالي ➡️",
      description: "عرض الصفحة التالية",
      id: `${PREFIX}secpage_${section.number}_${pageNumber + 1}`,
    });
  }

  const sectionCaption = [
    `👑 *${BOT_NAME}*`,
    `📁 *${section.number}. ${section.title}*`,
    `📦 عدد الأوامر: ${section.commands.length}`,
    `📄 الصفحة ${pageNumber} من ${totalPages}`,
    "👇 اختر الأمر أو تنقّل بين الصفحات.",
  ].join("\n");

  const bodyText = [
    `📁 ${section.number}. ${section.title}`,
    `الأوامر ${pageNumber} من ${totalPages}`,
  ].join("\n");

  // Keep the section artwork on the first page only; navigation sends one
  // compact interactive card and never floods the chat with every page.
  if (pageNumber === 1) {
    const artwork = getArtworkBuffer();
    if (artwork) {
      await sock.sendMessage(jid, { image: artwork, caption: sectionCaption }, { quoted });
    }
  }

  await sendNativeFlowList(
    sock,
    jid,
    quoted,
    bodyText,
    BOT_NAME,
    "اختيار الأمر",
    section.title.slice(0, 24),
    rows
  );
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
      for (const key of ["id", "selected_id", "selectedId", "selected_row_id", "selectedRowId", "selectedRowID", "row_id", "button_id", "buttonId"]) {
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
        /^\.(?:sec_\d+|run_.+|catpage_\d+|اوامر)$/.test(value.interactiveResponseMessage.nativeFlowResponseMessage.name)
        ? value.interactiveResponseMessage.nativeFlowResponseMessage.name
        : "",
      typeof value.nativeFlowResponseMessage?.name === "string" &&
        /^\.(?:sec_\d+|run_.+|catpage_\d+|اوامر)$/.test(value.nativeFlowResponseMessage.name)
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
  return null;
}

export function resolveSectionReply(msg, body = "") {
  const rowId = extractSelectedRowId(msg);
  if (rowId) return rowId;
  const trimmed = String(body || "").trim();
  return trimmed || null;
}

/**
 * @param {any} msg
 * @param {string} [body]
 * @returns {{type: "home"} | {type: "category_page", pageNumber: number} | {type: "section", sectionNumber: number} | {type: "section_page", sectionNumber: number, pageNumber: number} | {type: "command", commandName: string} | null}
 */
export function resolveSectionSelection(msg, body = "") {
  const rowId = extractSelectedRowId(msg);
  const selected = String(rowId || "").trim();

  if (selected === ".sections_list" || selected === ".اوامر") {
    return { type: "home" };
  }

  const categoryPageMatch = selected.match(/^\.catpage_(\d+)$/);
  if (categoryPageMatch) {
    return { type: "category_page", pageNumber: Number(categoryPageMatch[1]) };
  }

  const sectionMatch = selected.match(/^\.sec_(\d+)$/);
  if (sectionMatch) {
    return { type: "section", sectionNumber: Number(sectionMatch[1]) };
  }

  const sectionPageMatch = selected.match(/^\.secpage_(\d+)_(\d+)$/);
  if (sectionPageMatch) {
    return {
      type: "section_page",
      sectionNumber: Number(sectionPageMatch[1]),
      pageNumber: Number(sectionPageMatch[2]),
    };
  }

  const commandMatch = selected.match(/^\.run_(.+)$/);
  if (commandMatch) {
    try {
      return { type: "command", commandName: decodeURIComponent(commandMatch[1]) };
    } catch {
      return null;
    }
  }

  const typedCommand = String(body || "").trim();
  if (/^\.(?:اوامر|menu|help|قائمة)$/i.test(typedCommand)) {
    return { type: "home" };
  }

  const typedSection = typedCommand.match(/^\.(?:اوامر|menu|help|قائمة)\s*(\d{1,2})$/i);
  if (typedSection) {
    return { type: "section", sectionNumber: Number(typedSection[1]) };
  }
  return null;
}
