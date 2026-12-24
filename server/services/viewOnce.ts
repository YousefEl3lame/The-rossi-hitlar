import { normalizeMessageContent, type proto, type WAMessageKey } from '@whiskeysockets/baileys';

export type ViewOnceMediaType = 'image' | 'video' | 'audio';

export interface UnwrappedViewOnce {
  cur: Record<string, any> | null | undefined;
  type: ViewOnceMediaType | null;
  media: Record<string, any> | null;
  viewOnce: boolean;
}

export interface ReplyContextInfo {
  stanzaId: string;
  participant?: string;
  quotedMessage?: proto.IMessage | null;
}

interface StoredMessageEntry {
  key: string;
  altKey?: string;
  sessionId: string;
  id: string;
  remoteJid: string;
  remoteJidAlt?: string;
  message: proto.IMessage;
  storedAt: number;
}

const MAX_STORED_MESSAGES = 2000;
const MESSAGE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

const messageStore = new Map<string, StoredMessageEntry>();
const altKeyIndex = new Map<string, string>();

interface StoredMediaBufferEntry {
  buffer: Buffer;
  storedAt: number;
}
const mediaBufferStore = new Map<string, StoredMediaBufferEntry>();
const MAX_STORED_MEDIA_BUFFERS = 120;
const MAX_STORED_MEDIA_BYTES = 96 * 1024 * 1024;
const MAX_SINGLE_MEDIA_BUFFER_BYTES = 20 * 1024 * 1024;
const MEDIA_BUFFER_TTL_MS = 6 * 60 * 60 * 1000;
let storedMediaBytes = 0;

function deleteStoredMediaBuffer(key: string): void {
  const existing = mediaBufferStore.get(key);
  if (!existing) return;
  storedMediaBytes -= existing.buffer.length;
  mediaBufferStore.delete(key);
}

function makeMediaBufferKey(sessionId: string, key: Partial<WAMessageKey>): string {
  return `${sessionId}:${key.remoteJid || key.remoteJidAlt || ''}:${key.id || ''}`;
}

export function storeWAMediaBuffer(
  sessionId: string,
  key: Partial<WAMessageKey> | null | undefined,
  buffer: Buffer | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!sessionId || !key?.id || !buffer?.length || buffer.length > MAX_SINGLE_MEDIA_BUFFER_BYTES) return false;
  const cacheKey = makeMediaBufferKey(sessionId, key);
  deleteStoredMediaBuffer(cacheKey);
  const copy = Buffer.from(buffer);
  mediaBufferStore.set(cacheKey, { buffer: copy, storedAt: nowMs });
  storedMediaBytes += copy.length;
  while (mediaBufferStore.size > MAX_STORED_MEDIA_BUFFERS || storedMediaBytes > MAX_STORED_MEDIA_BYTES) {
    const oldest = mediaBufferStore.keys().next().value;
    if (!oldest) break;
    deleteStoredMediaBuffer(oldest);
  }
  return true;
}

export function getStoredWAMediaBuffer(
  sessionId: string,
  key: Partial<WAMessageKey> | null | undefined,
  nowMs: number = Date.now(),
): Buffer | null {
  if (!sessionId || !key?.id) return null;
  const candidates = [key.remoteJid, key.remoteJidAlt]
    .filter((jid): jid is string => Boolean(jid))
    .map((jid) => makeMediaBufferKey(sessionId, { ...key, remoteJid: jid }));
  for (const candidate of candidates) {
    const entry = mediaBufferStore.get(candidate);
    if (!entry) continue;
    if (nowMs - entry.storedAt > MEDIA_BUFFER_TTL_MS) {
      deleteStoredMediaBuffer(candidate);
      continue;
    }
    return Buffer.from(entry.buffer);
  }
  for (const [cacheKey, entry] of mediaBufferStore.entries()) {
    if (!cacheKey.startsWith(`${sessionId}:`) || !cacheKey.endsWith(`:${key.id}`)) continue;
    if (nowMs - entry.storedAt > MEDIA_BUFFER_TTL_MS) {
      deleteStoredMediaBuffer(cacheKey);
      continue;
    }
    return Buffer.from(entry.buffer);
  }
  return null;
}

const cleanupTimer = setInterval(() => {
  cleanupExpiredWAMessages();
}, CLEANUP_INTERVAL_MS);
cleanupTimer.unref?.();

function makeStoreKey(sessionId: string, remoteJid: string, id: string): string {
  return `${sessionId}:${remoteJid}:${id}`;
}

function deleteEntry(primaryKey: string): void {
  const entry = messageStore.get(primaryKey);
  if (!entry) return;
  messageStore.delete(primaryKey);
  if (entry.altKey && altKeyIndex.get(entry.altKey) === primaryKey) {
    altKeyIndex.delete(entry.altKey);
  }
}

export function storeWAMessage(
  sessionId: string,
  key: Partial<WAMessageKey> | null | undefined,
  message: proto.IMessage | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!sessionId || !key?.id || !message) return false;
  const primaryJid = key.remoteJid || key.remoteJidAlt || '';
  if (!primaryJid) return false;

  const primaryKey = makeStoreKey(sessionId, primaryJid, key.id);
  const altJid =
    key.remoteJidAlt && key.remoteJidAlt !== primaryJid ? key.remoteJidAlt : undefined;
  const altKey = altJid ? makeStoreKey(sessionId, altJid, key.id) : undefined;

  if (messageStore.has(primaryKey)) {
    deleteEntry(primaryKey);
  }

  const entry: StoredMessageEntry = {
    key: primaryKey,
    altKey,
    sessionId,
    id: key.id,
    remoteJid: primaryJid,
    remoteJidAlt: altJid,
    message,
    storedAt: nowMs,
  };

  messageStore.set(primaryKey, entry);
  if (altKey) {
    altKeyIndex.set(altKey, primaryKey);
  }

  // Enforce bounded LRU-like cap (Map preserves insertion order)
  while (messageStore.size > MAX_STORED_MESSAGES) {
    const oldestKey = messageStore.keys().next().value;
    if (!oldestKey) break;
    deleteEntry(oldestKey);
  }

  return true;
}

export function getStoredWAMessage(
  sessionId: string,
  key: Partial<WAMessageKey> | null | undefined,
  nowMs: number = Date.now()
): proto.IMessage | null {
  if (!sessionId || !key?.id) return null;

  const candidateKeys: string[] = [];
  if (key.remoteJid) {
    candidateKeys.push(makeStoreKey(sessionId, key.remoteJid, key.id));
  }
  if (key.remoteJidAlt && key.remoteJidAlt !== key.remoteJid) {
    candidateKeys.push(makeStoreKey(sessionId, key.remoteJidAlt, key.id));
  }

  for (const candidate of candidateKeys) {
    let entry = messageStore.get(candidate);
    if (!entry) {
      const mappedPrimary = altKeyIndex.get(candidate);
      if (mappedPrimary) {
        entry = messageStore.get(mappedPrimary);
      }
    }
    if (!entry) continue;
    if (nowMs - entry.storedAt > MESSAGE_TTL_MS) {
      deleteEntry(entry.key);
      continue;
    }
    return entry.message;
  }

  // Status quote metadata can report a different JID than the original
  // status upsert. Fall back to the unique message ID within this session.
  for (const [primaryKey, entry] of messageStore.entries()) {
    if (entry.sessionId !== sessionId || entry.id !== key.id) continue;
    if (nowMs - entry.storedAt > MESSAGE_TTL_MS) {
      deleteEntry(primaryKey);
      continue;
    }
    return entry.message;
  }

  return null;
}

export function cleanupExpiredWAMessages(nowMs: number = Date.now()): number {
  let removed = 0;
  for (const [primaryKey, entry] of messageStore.entries()) {
    if (nowMs - entry.storedAt > MESSAGE_TTL_MS) {
      deleteEntry(primaryKey);
      removed++;
    }
  }
  for (const [altKey, primaryKey] of altKeyIndex.entries()) {
    if (!messageStore.has(primaryKey)) {
      altKeyIndex.delete(altKey);
    }
  }
  return removed;
}

export function getStoredWAMessageCount(): number {
  return messageStore.size;
}

export function clearStoredWAMessagesForTest(): void {
  messageStore.clear();
  altKeyIndex.clear();
  mediaBufferStore.clear();
  storedMediaBytes = 0;
}

export function unwrapViewOnce(message: any): UnwrappedViewOnce {
  let cur: any = message;
  let viewOnce = false;

  for (let i = 0; i < 6 && cur; i++) {
    const vo =
      cur.viewOnceMessage ||
      cur.viewOnceMessageV2 ||
      cur.viewOnceMessageV2Extension;
    if (vo?.message) {
      viewOnce = true;
      cur = vo.message;
      continue;
    }

    const wrap = cur.ephemeralMessage || cur.documentWithCaptionMessage;
    if (wrap?.message) {
      cur = wrap.message;
      continue;
    }
    break;
  }

  const type: ViewOnceMediaType | null = cur?.imageMessage
    ? 'image'
    : cur?.videoMessage
      ? 'video'
      : cur?.audioMessage
        ? 'audio'
        : null;

  const media = type ? cur[`${type}Message`] : null;
  if (media?.viewOnce) {
    viewOnce = true;
  }

  return { cur, type, media, viewOnce };
}

export function extractReplyContext(
  ownMessage: proto.IMessage | Record<string, any> | null | undefined
): ReplyContextInfo | null {
  if (!ownMessage || typeof ownMessage !== 'object') return null;

  const normalized =
    normalizeMessageContent(ownMessage as proto.IMessage) ||
    (ownMessage as Record<string, any>);

  for (const value of Object.values(normalized)) {
    if (
      value &&
      typeof value === 'object' &&
      (value as any).contextInfo?.stanzaId
    ) {
      const ctx = (value as any).contextInfo;
      return {
        stanzaId: String(ctx.stanzaId),
        participant: ctx.participant ? String(ctx.participant) : undefined,
        quotedMessage: (ctx.quotedMessage as proto.IMessage) || null,
      };
    }
  }

  // Fallback check on direct contextInfo if present
  const rawValues = Object.values(ownMessage as Record<string, any>);
  for (const value of rawValues) {
    if (
      value &&
      typeof value === 'object' &&
      (value as any).contextInfo?.stanzaId
    ) {
      const ctx = (value as any).contextInfo;
      return {
        stanzaId: String(ctx.stanzaId),
        participant: ctx.participant ? String(ctx.participant) : undefined,
        quotedMessage: (ctx.quotedMessage as proto.IMessage) || null,
      };
    }
  }

  return null;
}

export function buildViewOnceNoReplyMessage(): string {
  return '❌ رد على صورة أو فيديو أو فويس (عرض لمرة واحدة) بالأمر `.vv`';
}

export function buildViewOnceErrorMessage(errMsg: string, notes: string[] = []): string {
  const cleanErr = String(errMsg || 'تعذر تحميل الميديا').trim();
  const detailLines =
    notes.length > 0 ? `\n\n*التفاصيل:*\n${notes.map((n) => `• ${n}`).join('\n')}` : '';
  return (
    `❌ فشل استرجاع الميديا (عرض لمرة واحدة).\n` +
    `السبب: ${cleanErr}` +
    detailLines +
    `\n\n💡 نصيحة: رد على الرسالة قبل ما تفتحها على موبايلك.`
  );
}
