import fs from 'node:fs';
import path from 'node:path';
import { BRAND_NAME } from './server/config.ts';
import { getAllCommandDefinitions } from './server/commands/catalog.ts';

export const BOT_NAME = BRAND_NAME;
export const PREFIX = '.';

// WhatsApp native list messages support at most 10 selectable rows per message.
// Split larger command catalogs into consecutive interactive lists.
const MAX_ROWS_PER_LIST = 10;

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
    '👇 اضغط على «اختيار القسم» في إحدى القوائم التالية لعرض أوامر القسم مباشرة.',
    'مش محتاج تكتب أي رقم أو أمر.',
    '',
    '📢 القناة الرسمية:',
    'https://whatsapp.com/channel/0029Vb9gBRl3WHTTN2NMD336',
  ].join('\n');

  // Prefer the user-provided ROSSI & HITLAR banner; keep the existing menu artwork as fallback.
  const bannerPath = path.resolve(process.cwd(), 'rossi-hitlar.png');
  const fallbackImagePath = path.resolve(process.cwd(), 'image', 'menu.png');
  const artworkPath = fs.existsSync(bannerPath)
    ? bannerPath
    : fs.existsSync(fallbackImagePath)
      ? fallbackImagePath
      : null;
  if (artworkPath) {
    await sock.sendMessage(jid, {
      image: fs.readFileSync(artworkPath),
      caption: introText,
    }, { quoted });
  } else {
    await sock.sendMessage(jid, { text: introText }, { quoted });
  }

  const pages = [];
  for (let offset = 0; offset < liveSections.length; offset += MAX_ROWS_PER_LIST) {
    pages.push(liveSections.slice(offset, offset + MAX_ROWS_PER_LIST));
  }

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const rows = pages[pageIndex].map((section) => ({
      title: section.title.slice(0, 24),
      description: `${section.commands.length} أمر`,
      rowId: section.rowId,
    }));

    await sock.sendMessage(jid, {
      text: `👑 أقسام ${BOT_NAME} — القائمة ${pageIndex + 1} من ${pages.length}`,
      footer: 'ROSSI & HITLAR',
      title: 'اختار القسم لعرض أوامره',
      buttonText: 'اختيار القسم',
      sections: [{
        title: 'الأقسام المتاحة',
        rows,
      }],
    }, { quoted });
  }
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
  const rowMatch = String(rowId || '').match(/^\.sec_(\d+)$/);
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
