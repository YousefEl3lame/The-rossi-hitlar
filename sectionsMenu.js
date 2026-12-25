import { generateWAMessageFromContent, proto } from '@whiskeysockets/baileys';
import fs from 'node:fs';
import path from 'node:path';
import { BRAND_NAME } from './server/config.ts';
import { getAllCommandDefinitions } from './server/commands/catalog.ts';

export const BOT_NAME = BRAND_NAME;
export const PREFIX = '.';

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

function formatSection(section) {
  return [
    `*${section.title} (${section.commands.length} أمر)*`,
    ...section.commands.map((command) => `• .${command.name} — ${command.description}`),
  ].join('\\n');
}

export async function sendSectionsMenu(sock, jid, quoted, userName = '') {
  const liveSections = getLiveSections();
  const totalCommands = liveSections.reduce((sum, section) => sum + section.commands.length, 0);
  const displayName = String(userName || '').trim() || 'صديقي';
  const bodyText = [
    `👋 أهلاً ${displayName}`,
    `👑 *قائمة أوامر ${BOT_NAME}*`,
    `📦 ${totalCommands} أمر مسجل فعلياً في المشروع.`,
    '',
    'اختار القسم اللي عايز تشوف أوامره من القائمة بالأسفل.',
  ].join('\\n');

  const logoPath = path.resolve(process.cwd(), 'image', 'menu.png');
  if (fs.existsSync(logoPath)) {
    await sock.sendMessage(jid, {
      image: fs.readFileSync(logoPath),
      caption: bodyText,
    }, { quoted });
  } else {
    await sock.sendMessage(jid, { text: bodyText }, { quoted });
  }

  const interactiveMessage = proto.Message.InteractiveMessage.fromObject({
    body: proto.Message.InteractiveMessage.Body.fromObject({
      text: `👑 أقسام ${BOT_NAME} — اختر القسم لعرض الأوامر الموجودة فعلياً.`,
    }),
    footer: proto.Message.InteractiveMessage.Footer.fromObject({
      text: `© ${BOT_NAME}`,
    }),
    nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
      buttons: [
        {
          name: 'single_select',
          buttonParamsJson: JSON.stringify({
            title: 'اختر القسم',
            sections: liveSections.length ? [{
              title: `الأقسام المتاحة (${liveSections.length} قسم)`,
              rows: liveSections.map((section) => ({
                title: section.title,
                description: `${section.commands.length} أمر فعلي`,
                id: section.rowId,
              })),
            }] : [],
          }),
        },
      ],
    }),
  });

  const message = generateWAMessageFromContent(
    jid,
    { viewOnceMessage: { message: { interactiveMessage } } },
    { userJid: sock.user?.id || jid, quoted },
  );
  if (!message.message) throw new Error('تعذر إنشاء قائمة الأقسام التفاعلية.');
  await sock.relayMessage(jid, message.message, { messageId: message.key.id });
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

export function resolveSectionReply(msg, body = '') {
  const rowId = extractSelectedRowId(msg);
  const liveSections = getLiveSections();
  const rowMatch = String(rowId || '').match(/^\\.sec_(\\d+)$/);
  if (rowMatch) {
    const section = liveSections.find((item) => item.number === Number(rowMatch[1]));
    return section ? formatSection(section) : null;
  }

  const trimmed = body.trim();
  const match =
    trimmed.match(/^\\.(?:اوامر|menu|help|قائمة)\\s*(\\d{1,2})$/i);
  if (match) {
    const section = liveSections.find((item) => item.number === Number(match[1]));
    return section ? formatSection(section) : null;
  }
  return null;
}
