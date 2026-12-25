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
  ].join('\n');
}

export async function sendSectionsMenu(sock, jid, quoted, userName = '') {
  const liveSections = getLiveSections();
  const totalCommands = liveSections.reduce((sum, section) => sum + section.commands.length, 0);
  const displayName = String(userName || '').trim() || 'صديقي';
  const introText = [
    `👋 أهلاً ${displayName}`,
    `👑 *قائمة أوامر ${BOT_NAME}*`,
    `📦 ${totalCommands} أمر مسجل فعلياً في المشروع.`,
    '',
    'قائمة الأقسام وأرقامها هتظهر في الرسالة التالية.',
    'لعرض أوامر أي قسم اكتب: .اوامر ثم رقم القسم.',
  ].join('\n');

  const logoPath = path.resolve(process.cwd(), 'image', 'menu.png');
  if (fs.existsSync(logoPath)) {
    await sock.sendMessage(jid, {
      image: fs.readFileSync(logoPath),
      caption: introText,
    }, { quoted });
  } else {
    await sock.sendMessage(jid, { text: introText }, { quoted });
  }

  // Use a regular text menu: native single_select lists are not rendered
  // consistently across WhatsApp clients and can silently disappear.
  const sectionsText = [
    `👑 *أقسام ${BOT_NAME}*`,
    ...liveSections.map((section) =>
      `${section.number}. ${section.title} — ${section.commands.length} أمر`
    ),
    '',
    '📌 لعرض أوامر قسم معيّن اكتب مثالاً: *.اوامر 1*',
  ].join('\n');

  await sock.sendMessage(jid, { text: sectionsText }, { quoted });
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
  const match = trimmed.match(/^\\.(?:اوامر|menu|help|قائمة)\\s*(\\d{1,2})$/i);
  if (match) {
    const section = liveSections.find((item) => item.number === Number(match[1]));
    return section ? formatSection(section) : null;
  }
  return null;
}
