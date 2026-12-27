import {
  generateWAMessageFromContent,
  jidNormalizedUser,
  proto,
} from "@whiskeysockets/baileys";
import { BRAND_NAME } from "../config";

const BOT_NAME = BRAND_NAME || "ROSSI&HITLAR";
const CHANNEL_URL = "https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336";

const MAX_BATCH_NUMBERS = 450;
const BATCH_SIZE = 10;
const BATCH_DELAY_MS = 3000;
const MAX_LIST_ROWS = 50;

interface PendingSession {
  groupId: string;
  groupName: string;
  memberCount: number;
  groupNumber: number;
  createdAt: number;
}

interface GroupItem {
  index: number;
  id: string;
  subject: string;
  memberCount: number;
}

interface InteractiveButton {
  name: string;
  params: Record<string, unknown>;
}

const pendingArz3 = new Map<string, PendingSession>();

function getSessionKey(msg: any, chatJid: string): string {
  const rawSender = msg?.key?.participant || msg?.participant || chatJid;
  try {
    return jidNormalizedUser(String(rawSender));
  } catch {
    return String(rawSender);
  }
}

function getRandomNumbers(count: number): string[] {
  const safeCount = Math.min(Math.max(count, 1), MAX_BATCH_NUMBERS);
  const globalFn = (globalThis as Record<string, unknown>).getRandomNumbers;
  if (typeof globalFn === "function") {
    const res = (globalFn as (n: number) => unknown)(safeCount);
    if (Array.isArray(res)) return res.map(String).slice(0, safeCount);
  }
  const set = new Set<string>();
  while (set.size < safeCount) {
    const suffix = Math.floor(100000000 + Math.random() * 899999999);
    set.add(`201${suffix}@s.whatsapp.net`);
  }
  return [...set];
}

async function fetchGroups(sock: any): Promise<GroupItem[]> {
  if (typeof sock?.groupFetchAllParticipating !== "function") return [];
  const groupsData = await sock.groupFetchAllParticipating();
  return Object.entries(groupsData || {}).map(([id, group]: [string, any], index) => ({
    index: index + 1,
    id,
    subject: String(group?.subject || "بدون اسم"),
    memberCount: Array.isArray(group?.participants) ? group.participants.length : 0,
  }));
}

async function sendInteractive(
  sock: any,
  jid: string,
  quoted: any,
  body: string,
  footer: string,
  buttons: InteractiveButton[],
): Promise<void> {
  const interactiveMessage = proto.Message.InteractiveMessage.create({
    body: proto.Message.InteractiveMessage.Body.create({ text: body }),
    footer: proto.Message.InteractiveMessage.Footer.create({ text: footer }),
    nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
      buttons: buttons.map((b) => ({
        name: b.name,
        buttonParamsJson: JSON.stringify(b.params),
      })),
    }),
  });

  const msgContent: Record<string, unknown> = {
    viewOnceMessage: {
      message: {
        messageContextInfo: {
          deviceListMetadata: {},
          deviceListMetadataVersion: 2,
        },
        interactiveMessage,
      },
    },
  };

  const userJid = String(sock?.user?.id || sock?.authState?.creds?.me?.id || "");
  const prepared = generateWAMessageFromContent(jid, msgContent as any, {
    quoted,
    userJid,
  } as any);

  if (!prepared?.message) {
    await sock.sendMessage(jid, { text: `${body}\n\n${footer}` }, { quoted });
    return;
  }

  await sock.relayMessage(jid, prepared.message, {
    messageId: prepared.key?.id || undefined,
  });
}

async function executeAddBatch(
  sock: any,
  chatJid: string,
  msg: any,
  session: PendingSession,
): Promise<void> {
  const numbers = getRandomNumbers(MAX_BATCH_NUMBERS);
  await sock.sendMessage(
    chatJid,
    {
      text: `⏳ تم التأكيد. جاري إضافة *${numbers.length}* رقم إلى *${session.groupName}*...`,
    },
    { quoted: msg },
  );

  for (let i = 0; i < numbers.length; i += BATCH_SIZE) {
    const batch = numbers.slice(i, i + BATCH_SIZE);
    try {
      await sock.groupParticipantsUpdate(session.groupId, batch, "add");
    } catch (err) {
      console.error("arz3 batch error:", err);
    }
    if (i + BATCH_SIZE < numbers.length) {
      await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
    }
  }

  await sock.sendMessage(
    chatJid,
    { text: `✅ انتهت محاولة الإضافة في *${session.groupName}* — ${BOT_NAME}` },
    { quoted: msg },
  );
}

export async function handleArz3Command(
  sock: any,
  msg: any,
  args: string[],
  prefix = ".",
): Promise<boolean> {
  const chatJid = msg?.key?.remoteJid;
  if (!chatJid) return false;

  const sessionKey = getSessionKey(msg, chatJid);
  const groups = await fetchGroups(sock);
  const firstArg = (args[0] || "").trim();

  if (firstArg === "confirm_yes" || firstArg === "confirm_no") {
    const session = pendingArz3.get(sessionKey);
    pendingArz3.delete(sessionKey);

    if (!session) {
      await sock.sendMessage(chatJid, { text: "❌ لا يوجد طلب تأكيد نشط." }, { quoted: msg });
      return true;
    }

    if (firstArg === "confirm_no") {
      await sock.sendMessage(chatJid, { text: "❌ تم إلغاء العملية." }, { quoted: msg });
      return true;
    }

    await executeAddBatch(sock, chatJid, msg, session);
    return true;
  }

  if (firstArg) {
    const groupNum = Number.parseInt(firstArg, 10);
    const target = groups.find((g) => g.index === groupNum);
    if (!target) {
      await sock.sendMessage(chatJid, { text: "❌ رقم الجروب غير صحيح." }, { quoted: msg });
      return true;
    }

    const session: PendingSession = {
      groupId: target.id,
      groupName: target.subject,
      memberCount: target.memberCount,
      groupNumber: target.index,
      createdAt: Date.now(),
    };
    pendingArz3.set(sessionKey, session);

    const confirmWord = (args[1] || "").trim().toLowerCase();
    if (confirmWord === "تاكيد" || confirmWord === "تأكيد") {
      pendingArz3.delete(sessionKey);
      await executeAddBatch(sock, chatJid, msg, session);
      return true;
    }

    const warnText =
      `*[ ❖ ${BOT_NAME} ❖ ]*\n\n` +
      `❖ *تحذير:* هذا الأمر يحظر الرقم وجروب المستهدف.\n` +
      `❖ *الجروب المستهدف للتنفيذ:* ${target.index}. ${target.subject}\n` +
      `👥 *الأعضاء:* ${target.memberCount}\n` +
      `🔢 *عدد الأرقام:* ${MAX_BATCH_NUMBERS}\n` +
      `❖ *اختار نعم أو لا من الأزرار تحت*`;

    await sendInteractive(sock, chatJid, msg, warnText, CHANNEL_URL, [
      {
        name: "quick_reply",
        params: { display_text: "⚠️ [ نعم تأكيد ]", id: `${prefix}ارزع confirm_yes` },
      },
      {
        name: "quick_reply",
        params: { display_text: "❌ [ لا ]", id: `${prefix}ارزع confirm_no` },
      },
    ]);
    return true;
  }

  const visibleGroups = groups.slice(0, MAX_LIST_ROWS);
  const rows = visibleGroups.map((g) => ({
    header: `${g.index}. ${g.subject}`.slice(0, 24),
    title: `👥 ${g.memberCount} عضو`,
    id: `${prefix}ارزع ${g.index}`,
  }));

  const introText =
    `*[ ❖ ${BOT_NAME} ❖ ]*\n\n` +
    `❖ *اختار الجروب المستهدف*\n` +
    `❖ *العدد [ ${groups.length} ]*\n` +
    `⚠️ *تحذير:* هذا الأمر يحظر الرقم وجروب المستهدف.\n` +
    `❖ *افتح القائمة واختار جروب*`;

  await sendInteractive(sock, chatJid, msg, introText, BOT_NAME, [
    {
      name: "single_select",
      params: {
        title: "🤍 [ اختر الجروب ]",
        sections: [{ title: `الجروبات (${visibleGroups.length})`, rows }],
      },
    },
    {
      name: "cta_url",
      params: {
        display_text: "📢 القناة",
        url: CHANNEL_URL,
        merchant_url: CHANNEL_URL,
      },
    },
  ]);
  return true;
}
