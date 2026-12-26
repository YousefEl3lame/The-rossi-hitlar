import { CATEGORIES } from "./commandsData.js";
import {
  buildMainMenuInteractive,
  buildCategoriesPickerInteractive,
  buildCategoryCardInteractive,
  buildTextCategoriesFallback
} from "./menuBuilder.js";

function extractAction(msg) {
  const listId = msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId;
  if (listId) return listId;

  const btnId = msg.message?.buttonsResponseMessage?.selectedButtonId;
  if (btnId) return btnId;

  const tplId = msg.message?.templateButtonReplyMessage?.selectedId;
  if (tplId) return tplId;

  const nativeJson = msg.message?.interactiveMessage?.nativeFlowMessage?.buttons?.[0]?.buttonParamsJson;
  if (nativeJson) {
    try {
      const parsed = JSON.parse(nativeJson);
      if (parsed?.id) return parsed.id;
    } catch {}
  }

  return (
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    ""
  ).trim();
}

export async function handleIncomingMessage(sock, msg, executeCommand) {
  const jid = msg.key.remoteJid;
  if (!jid) return;

  const action = extractAction(msg);
  const senderNumber = (msg.key.participant || jid).split("@")[0];
  const sec = Math.floor(process.uptime());
  const uptimeText = `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m ${sec % 60}s`;

  if (action === ".menu" || action === ".اوامر" || action === "menu") {
    try {
      await sock.sendMessage(jid, buildMainMenuInteractive(senderNumber, uptimeText), { quoted: msg });
    } catch {
      const [p1, p2] = buildTextCategoriesFallback(CATEGORIES);
      await sock.sendMessage(jid, { text: `${p1}\n\n${p2}` }, { quoted: msg });
    }
    return;
  }

  if (action === "open_categories") {
    try {
      await sock.sendMessage(jid, buildCategoriesPickerInteractive(), { quoted: msg });
    } catch {
      const [p1, p2] = buildTextCategoriesFallback(CATEGORIES);
      await sock.sendMessage(jid, { text: p1 }, { quoted: msg });
      await sock.sendMessage(jid, { text: p2 }, { quoted: msg });
    }
    return;
  }

  if (action.startsWith("cat_")) {
    const idx = Number(action.replace("cat_", ""));
    const card = buildCategoryCardInteractive(idx);
    if (!card) {
      await sock.sendMessage(jid, { text: "❌ رقم القسم غير صحيح (1 - 14)." }, { quoted: msg });
      return;
    }
    await sock.sendMessage(jid, card, { quoted: msg });
    return;
  }

  if (action.startsWith("run_")) {
    const parts = action.split("_");
    const encodedCmd = parts.slice(2).join("_");
    const cmd = decodeURIComponent(encodedCmd);
    if (typeof executeCommand === "function") {
      await executeCommand(sock, msg, cmd);
    } else {
      await sock.sendMessage(jid, { text: `⚡ تم اختيار الأمر: *${cmd}*` }, { quoted: msg });
    }
    return;
  }

  if (action.startsWith(".menu ") || action.startsWith(".قسم ")) {
    const num = Number(action.split(/\s+/)[1]) - 1;
    const card = buildCategoryCardInteractive(num);
    if (!card) {
      await sock.sendMessage(jid, { text: "❌ رقم القسم غير صحيح (1 - 14)." }, { quoted: msg });
      return;
    }
    await sock.sendMessage(jid, card, { quoted: msg });
  }
}
