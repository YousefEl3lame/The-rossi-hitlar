import fs from 'node:fs';
import path from 'node:path';
import { BRAND_NAME } from './server/config.ts';
import { getAllCommandDefinitions } from './server/commands/catalog.ts';

export const BOT_NAME = BRAND_NAME;
export const PREFIX = '.';

const DEVELOPER_ROWS = {
  menu: '.menu_sections',
  developer: '.developer_card',
};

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
    rowId: '.sec_' + (index + 1),
  }));
}

function formatSection(section) {
  return [
    '👑 *' + section.title + '*',
    '📦 عدد الأوامر: ' + section.commands.length,
    '',
    ...section.commands.map((command) => '• .' + command.name + ' — ' + command.description),
  ].join('\n');
}

async function sendList(sock, jid, quoted, { text, buttonText, sections }) {
  try {
    await sock.sendMessage(jid, {
      text,
      title: BOT_NAME,
      buttonText,
      sections,
    }, { quoted });
  } catch (error) {
    // Some WhatsApp clients reject native list messages. Keep the menu usable
    // by showing explicit text commands instead of leaving the user with nothing.
    const choices = (sections || []).flatMap((section) =>
      (section.rows || []).map((item) => {
        const rowId = String(item.rowId || '');
        const command = rowId === DEVELOPER_ROWS.menu
          ? '.اقسام'
          : rowId === DEVELOPER_ROWS.developer
            ? '.المطور'
            : /^\.sec_(\d+)$/.test(rowId)
              ? '.اوامر ' + rowId.match(/^\.sec_(\d+)$/)[1]
              : /^\.confirm_sec_(\d+)$/.test(rowId)
                ? '.اوامر ' + rowId.match(/^\.confirm_sec_(\d+)$/)[1]
                : rowId;
        return '• ' + item.title + ' — ' + command;
      }),
    );
    await sock.sendMessage(jid, {
      text: [text, '', 'الاختيار التفاعلي غير مدعوم على هذا العميل. استخدم الأوامر التالية:', ...choices].join('\n'),
    }, { quoted });
  }
}

export async function sendSectionsMenu(sock, jid, quoted, userName = '') {
  const liveSections = getLiveSections();
  const totalCommands = liveSections.reduce((sum, section) => sum + section.commands.length, 0);
  const displayName = String(userName || '').trim() || 'صديقي';
  const introText = [
    '👋 أهلاً ' + displayName,
    '👑 *' + BOT_NAME + '*',
    'مساعدك الذكي للأوامر والإدارة والترفيه.',
    '📦 إجمالي الأوامر: ' + totalCommands,
    '⌨️ بادئة الأوامر: ' + PREFIX,
    '',
    'اختر القسم لعرض أقسام البوت، أو اختر المطور لعرض بيانات فريق التطوير.',
  ].join('\n');

  // Send one interactive list only. Sending the same intro as both an image
  // caption and a list message made .اوامر appear twice and could hide the picker.
  await sendList(sock, jid, quoted, {
    text: introText + '\n\n📚 اختر القسم المطلوب من القائمة لعرض أوامره.',
    buttonText: 'اختر القسم',
    sections: [{
      title: 'جميع أقسام البوت',
      rows: [
        ...liveSections.map((section) => ({
          title: section.title.slice(0, 24),
          description: section.commands.length + ' أمر',
          rowId: section.rowId,
        })),
        {
          title: 'المطور',
          description: 'بيانات مطوري ROSSI & HITLAR',
          rowId: DEVELOPER_ROWS.developer,
        },
      ],
    }],
  });
}

async function sendSectionsPicker(sock, jid, quoted) {
  const sections = getLiveSections();
  await sendList(sock, jid, quoted, {
    text: '📚 *أقسام ' + BOT_NAME + '*\nاختر القسم الذي تريد استعراض أوامره.',
    buttonText: 'اختر القسم',
    sections: [{
      title: 'أقسام البوت',
      rows: sections.map((section) => ({
        title: section.title.slice(0, 24),
        description: section.commands.length + ' أمر',
        rowId: section.rowId,
      })),
    }],
  });
}

async function sendSectionConfirmation(sock, jid, quoted, section) {
  await sendList(sock, jid, quoted, {
    text: 'تم اختيار قسم: *' + section.title + '*\nاضغط بالأسفل لعرض أوامر هذا القسم.',
    buttonText: 'تأكيد الاختيار',
    sections: [{
      title: 'تأكيد القسم',
      rows: [{
        title: 'اختر هذا القسم',
        description: 'عرض ' + section.commands.length + ' أمر',
        rowId: '.confirm_sec_' + section.number,
      }],
    }],
  });
}

async function sendDeveloperCard(sock, jid, quoted) {
  const developers = [
    { name: 'Yousef', age: 15, phone: '201140554100', image: 'yousef.webp' },
    { name: 'Motaz', age: 16, phone: '201123785198', image: 'motaz.webp' },
  ];
  const developersDir = path.resolve(process.cwd(), 'assets', 'developers');

  for (const developer of developers) {
    const caption = [
      '👑 *' + BOT_NAME + '*',
      '*DEVELOPERS TEAM*',
      '',
      '👤 *' + developer.name + '*',
      'Age: ' + developer.age,
      'WhatsApp: https://wa.me/' + developer.phone,
      '',
      '© ROSSI & HITLAR',
    ].join('\n');
    const imagePath = path.join(developersDir, developer.image);

    if (fs.existsSync(imagePath)) {
      await sock.sendMessage(jid, {
        image: fs.readFileSync(imagePath),
        caption,
      }, { quoted });
    } else {
      await sock.sendMessage(jid, { text: caption }, { quoted });
    }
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

export async function resolveSectionReply(sock, jid, msg, body = '') {
  const rowId = extractSelectedRowId(msg) || String(body || '').trim();
  const typedCommand = String(body || '').trim().replace(/^\./, '').toLowerCase();
  const sections = getLiveSections();

  if (
    rowId === DEVELOPER_ROWS.menu ||
    ['اقسام', 'الأقسام', 'sections'].includes(typedCommand)
  ) {
    await sendSectionsPicker(sock, jid, msg);
    return true;
  }

  if (
    rowId === DEVELOPER_ROWS.developer ||
    ['المطور', 'developers', 'developer'].includes(typedCommand)
  ) {
    await sendDeveloperCard(sock, jid, msg);
    return true;
  }

  const typedSectionMatch = String(body || '').trim().match(/^\.(?:اوامر|أوامر|help|menu)\s+(\d+)$/i);
  const sectionMatch = String(rowId).match(/^\.sec_(\d+)$/) ||
    (typedSectionMatch ? [typedSectionMatch[0], typedSectionMatch[1]] : null);
  if (sectionMatch) {
    const section = sections.find((item) => item.number === Number(sectionMatch[1]));
    if (section) await sendSectionConfirmation(sock, jid, msg, section);
    return Boolean(section);
  }

  const confirmMatch = String(rowId).match(/^\.confirm_sec_(\d+)$/);
  if (confirmMatch) {
    const section = sections.find((item) => item.number === Number(confirmMatch[1]));
    if (section) await sock.sendMessage(jid, { text: formatSection(section) }, { quoted: msg });
    return Boolean(section);
  }

  return false;
}
