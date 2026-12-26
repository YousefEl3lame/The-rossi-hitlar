import {
  buildMainMenuMessage,
  buildCategoriesListMessage,
  buildCategoryCommandsText,
  buildTextCategoriesFallback
} from "./menuBuilder.js";
import { CATEGORIES } from "./commandsData.js";

function extractSelectedId(msg) {
  const interactive = msg.message?.interactiveMessage;
  const nativeJson = interactive?.nativeFlowMessage?.buttons?.[0]?.buttonParamsJson;

  if (msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId) {
    return msg.message.listResponseMessage.singleSelectReply.selectedRowId;
  }
  if (msg.message?.buttonsResponseMessage?.selectedButtonId) {
    return msg.message.buttonsResponseMessage.selectedButtonId;
  }
  if (msg.message?.templateButtonReplyMessage?.selectedId) {
    return msg.message.templateButtonReplyMessage.selectedId;
  }
  if (nativeJson) {
    try {
      return JSON.parse(nativeJson).id;
    } catch {}
  }
  const text =
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    "";
  return text.trim();
}

export async function handleIncomingMessage(sock, msg) {
  const jid = msg.key.remoteJid;
  if (!jid) return;

  const action = extractSelectedId(msg);
  const senderNumber = (msg.key.participant || jid).split("@")[0];
  const uptimeSec = Math.floor(process.uptime());
  const uptimeText = `${Math.floor(uptimeSec / 3600)}h ${Math.floor((uptimeSec % 3600) / 60)}m`;

  if (action === ".menu" || action === "menu") {
    await sock.sendMessage(jid, buildMainMenuMessage(senderNumber, uptimeText), { quoted: msg });
    return;
  }

  if (action === "open_categories" || action === "الأقسام") {
    try {
      await sock.sendMessage(jid, buildCategoriesListMessage(), { quoted: msg });
    } catch {
      const [msg1, msg2] = buildTextCategoriesFallback(CATEGORIES);
      await sock.sendMessage(jid, { text: msg1 }, { quoted: msg });
      await sock.sendMessage(jid, { text: msg2 }, { quoted: msg });
    }
    return;
  }

  if (action.startsWith("cat_")) {
    const catId = action.replace("cat_", "");
    await sock.sendMessage(jid, { text: buildCategoryCommandsText(catId) }, { quoted: msg });
    return;
  }

  if (action.startsWith(".قسم ")) {
    const num = Number(action.replace(".قسم ", "").trim()) - 1;
    const cat = CATEGORIES[num];
    const reply = cat ? buildCategoryCommandsText(cat.id) : "❌ رقم القسم غير صحيح (1 - 14).";
    await sock.sendMessage(jid, { text: reply }, { quoted: msg });
  }
}
