export const AI_CHAT_API_URL = 'https://api.nezuko-wa.web.id/api/ai/freechatgpt-chat';
export const AI_CHAT_LINE = '⌯┈ ─꯭─┈  • ๋𝆺👑𝆺 ๋•   ┈─꯭─ ┈⌯';
export const AI_CHAT_FOOT = '*✧ ROSSI & HITLAR ✧*';
export const AI_CHAT_CHANNEL = {
  jid: '0029Vb8M3oT77qVWtXnURr2d@newsletter',
  name: '✧ ROSSI & HITLAR ✧',
};
export const AI_CHAT_SESSION_TTL_MS = 30 * 60 * 1000;
const AI_CHAT_CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const AI_CHAT_TIMEOUT_MS = 60_000;
const MAX_CHAT_SESSIONS = 1000;

export interface AiChatSession {
  session_id: string;
  history_token: string;
  createdAt: number;
  updatedAt: number;
}

const chatSessions = new Map<string, AiChatSession>();

type FetchLike = typeof fetch;
let aiChatFetchOverride: FetchLike | null = null;

export function registerAiChatFetchOverride(fn: FetchLike | null): void {
  aiChatFetchOverride = fn;
}

function getFetchFn(): FetchLike {
  return aiChatFetchOverride ?? fetch;
}

export function buildAiChatChannelContext() {
  return {
    forwardingScore: 999,
    isForwarded: true,
    forwardedNewsletterMessageInfo: {
      newsletterJid: AI_CHAT_CHANNEL.jid,
      newsletterName: AI_CHAT_CHANNEL.name,
      serverMessageId: 1,
    },
  };
}

export function cleanupExpiredAiChatSessions(nowMs = Date.now()): number {
  let removed = 0;
  for (const [key, session] of chatSessions.entries()) {
    if (nowMs - (session.updatedAt || session.createdAt || 0) > AI_CHAT_SESSION_TTL_MS) {
      chatSessions.delete(key);
      removed += 1;
    }
  }
  return removed;
}

const cleanupTimer = setInterval(() => {
  cleanupExpiredAiChatSessions();
}, AI_CHAT_CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

export function getOrCreateAiChatSession(senderKey: string, nowMs = Date.now()): AiChatSession {
  cleanupExpiredAiChatSessions(nowMs);
  const existing = chatSessions.get(senderKey);
  if (existing) {
    existing.updatedAt = nowMs;
    return existing;
  }
  if (chatSessions.size >= MAX_CHAT_SESSIONS) {
    const oldestKey = chatSessions.keys().next().value;
    if (oldestKey) chatSessions.delete(oldestKey);
  }
  const created: AiChatSession = {
    session_id: `rossi_hitlar_${nowMs}_${Math.random().toString(36).slice(2, 8)}`,
    history_token: '',
    createdAt: nowMs,
    updatedAt: nowMs,
  };
  chatSessions.set(senderKey, created);
  return created;
}

export function getAiChatSession(senderKey: string): AiChatSession | null {
  return chatSessions.get(senderKey) ?? null;
}

export function resetAiChatSession(senderKey: string): void {
  chatSessions.delete(senderKey);
}

export function buildAiChatUsageMessage(usedCmd = '.شات'): string {
  return [
    AI_CHAT_LINE,
    '🧠 *شات الذكاء الاصطناعي - ROSSI & HITLAR*',
    '',
    '📌 *الاستخدام:*',
    `${usedCmd} <سؤالك>`,
    '',
    '📌 *أوامر خاصة:*',
    `• ${usedCmd} reset → تصفير الذاكرة`,
    `• ${usedCmd} help → المساعدة`,
    '',
    '💡 *مثال:*',
    `${usedCmd} ايه هي عاصمة مصر؟`,
    `${usedCmd} اشرحلي الثقوب السوداء`,
    '',
    AI_CHAT_FOOT,
    AI_CHAT_LINE,
  ].join('\n');
}

export function buildAiChatHelpMessage(usedCmd = '.شات'): string {
  return [
    AI_CHAT_LINE,
    '🧠 *شات الذكاء الاصطناعي - ROSSI & HITLAR*',
    '',
    `📌 *الاستخدام:* ${usedCmd} <سؤالك>`,
    `🗑️ *تصفير:* ${usedCmd} reset`,
    '',
    `💡 *مثال:* ${usedCmd} مرحبا`,
    '',
    AI_CHAT_FOOT,
    AI_CHAT_LINE,
  ].join('\n');
}

export function buildAiChatResetMessage(): string {
  return [
    AI_CHAT_LINE,
    '🗑️ *تم تصفير ذاكرة المحادثة.*',
    '',
    '🧠 *تقدر تبدأ محادثة جديدة.*',
    '',
    AI_CHAT_FOOT,
    AI_CHAT_LINE,
  ].join('\n');
}

export function buildAiChatSuccessMessage(input: string, answer: string, usedCmd = '.شات'): string {
  return [
    AI_CHAT_LINE,
    `🧠 *سؤالك:* ${input}`,
    '',
    '💡 *الرد:*',
    answer,
    '',
    `> *نصيحة:* للتصفير اكتب \`${usedCmd} reset\``,
    '',
    AI_CHAT_FOOT,
    AI_CHAT_LINE,
  ].join('\n');
}

export function buildAiChatErrorMessage(errMsg: string, usedCmd = '.شات'): string {
  return [
    AI_CHAT_LINE,
    '❌ *فشل الحصول على الرد:*',
    errMsg,
    '',
    '💡 *جرّب:*',
    '• إعادة المحاولة',
    `• تصفير الذاكرة: \`${usedCmd} reset\``,
    '',
    AI_CHAT_FOOT,
    AI_CHAT_LINE,
  ].join('\n');
}

export async function askAiChatWithMemory(params: {
  senderKey: string;
  question: string;
  nowMs?: number;
}): Promise<{ answer: string; sessionId: string }> {
  const cleanQuestion = params.question.trim();
  if (!cleanQuestion) {
    throw new Error('اكتب سؤالك أولاً.');
  }

  const session = getOrCreateAiChatSession(params.senderKey, params.nowMs);
  const url = new URL(AI_CHAT_API_URL);
  url.searchParams.set('q', cleanQuestion);
  url.searchParams.set('session_id', session.session_id);
  url.searchParams.set('history_token', session.history_token || '');
  url.searchParams.set('reset', 'false');

  const fetchFn = getFetchFn();
  const res = await fetchFn(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': 'ROSSI-HITLAR-BOT/1.0',
    },
    signal: AbortSignal.timeout(AI_CHAT_TIMEOUT_MS),
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`خطأ من API: HTTP ${res.status}`);
  }

  interface AiChatApiResponse {
    history_token?: string;
    historyToken?: string;
    token?: string;
    answer?: string;
    reply?: string;
    response?: string;
    message?: string;
    result?: string;
    error?: string;
    data?: {
      history_token?: string;
      historyToken?: string;
      answer?: string;
      reply?: string;
      response?: string;
      message?: string;
    };
  }

  const data = (await res.json().catch(() => null)) as AiChatApiResponse | null;
  if (!data) {
    throw new Error('رد فارغ من السيرفر');
  }

  const newToken =
    data.history_token ||
    data.historyToken ||
    data.token ||
    data.data?.history_token ||
    data.data?.historyToken ||
    '';
  if (newToken) {
    session.history_token = newToken;
    session.updatedAt = params.nowMs ?? Date.now();
  }

  const answer =
    data.answer ||
    data.reply ||
    data.response ||
    data.message ||
    data.result ||
    data.data?.answer ||
    data.data?.reply ||
    data.data?.response ||
    data.data?.message ||
    '';

  if (!answer) {
    throw new Error(data.error || 'مفيش رد من API');
  }

  return {
    answer: String(answer).trim(),
    sessionId: session.session_id,
  };
}
