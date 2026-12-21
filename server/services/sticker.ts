import { execFile } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { generateId } from '../crypto.ts';
import { isWhatsappOwnerPhone } from './subscription.ts';

const execFileAsync = promisify(execFile);
const FFMPEG_PATH = process.env.FFMPEG_PATH || ffmpegPath || 'ffmpeg';
const FFPROBE_PATH = process.env.FFPROBE_PATH || ffprobeStatic.path || 'ffprobe';

export const AUDIO_STICKER_BRAND = '𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹';
export const STICKER_MAX_SECONDS_OWNER = 50;
export const STICKER_MAX_SECONDS_USER = 15;
export const AUDIO_STICKER_PROTOCOL_MAX_SECONDS = 30;
export const AUDIO_STICKER_MAX_SECONDS_OWNER = 30;
export const AUDIO_STICKER_MAX_SECONDS_USER = 15;
export const PENDING_AUDIO_STICKER_TTL_MS = 3 * 60 * 1000;
const MAX_PENDING_AUDIO_STICKERS = 100;
const MAX_STICKER_WEBP_BYTES = 950 * 1024;
const MAX_STICKER_SOUND_BYTES = 950 * 1024;

export interface PendingAudioStickerEntry {
  visualBuffer?: Buffer;
  visualType?: 'sticker' | 'image';
  isAnimated?: boolean;
  audioBuffer?: Buffer;
  audioDurationSeconds?: number | null;
  expiresAt: number;
}

const pendingAudioStickers = new Map<string, PendingAudioStickerEntry>();

export function buildPendingAudioStickerKey(sessionId: string, chatJid: string, senderJid: string): string {
  return `${sessionId}:${chatJid}:${senderJid}`;
}

export function cleanupExpiredPendingAudioStickers(nowMs = Date.now()): number {
  let removed = 0;
  for (const [key, entry] of pendingAudioStickers.entries()) {
    if (entry.expiresAt <= nowMs) {
      pendingAudioStickers.delete(key);
      removed += 1;
    }
  }
  return removed;
}

const pendingCleanupInterval = setInterval(() => {
  cleanupExpiredPendingAudioStickers();
}, 60_000);
pendingCleanupInterval.unref();

export function getPendingAudioSticker(key: string, nowMs = Date.now()): PendingAudioStickerEntry | null {
  cleanupExpiredPendingAudioStickers(nowMs);
  const entry = pendingAudioStickers.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    pendingAudioStickers.delete(key);
    return null;
  }
  return entry;
}

export function setPendingAudioSticker(
  key: string,
  patch: Omit<PendingAudioStickerEntry, 'expiresAt'>,
  nowMs = Date.now(),
): PendingAudioStickerEntry {
  cleanupExpiredPendingAudioStickers(nowMs);
  if (!pendingAudioStickers.has(key) && pendingAudioStickers.size >= MAX_PENDING_AUDIO_STICKERS) {
    const oldestKey = pendingAudioStickers.keys().next().value;
    if (oldestKey) pendingAudioStickers.delete(oldestKey);
  }
  const existing = getPendingAudioSticker(key, nowMs);
  const merged: PendingAudioStickerEntry = {
    ...existing,
    ...patch,
    expiresAt: nowMs + PENDING_AUDIO_STICKER_TTL_MS,
  };
  pendingAudioStickers.set(key, merged);
  return merged;
}

export function clearPendingAudioSticker(key: string): void {
  pendingAudioStickers.delete(key);
}

export function detectAnimatedWebp(buffer: Buffer): boolean {
  if (!buffer || buffer.byteLength < 16) return false;
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF' || buffer.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return false;
  }
  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const chunkType = buffer.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkType === 'ANIM' || chunkType === 'ANMF') return true;
    if (chunkType === 'VP8X' && offset + 9 <= buffer.byteLength) {
      const flags = buffer[offset + 8];
      if ((flags & 0x02) !== 0) return true;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return false;
}

export async function verifySoundStickerProtocolSupport(): Promise<{
  supported: boolean;
  maxSeconds: number;
  maxBytes: number;
  mechanism: string;
}> {
  try {
    const mod = await import('@whiskeysockets/baileys/lib/Utils/sticker-sound.js');
    const supported =
      typeof mod.canCarryStickerSound === 'function' &&
      typeof mod.readStickerSound === 'function' &&
      typeof mod.wrapSoundSticker === 'function';
    return {
      supported,
      maxSeconds: AUDIO_STICKER_PROTOCOL_MAX_SECONDS,
      maxBytes: 1_000_000,
      mechanism: 'audioStickerMessage (stickerMessage.audioMessage)',
    };
  } catch {
    return {
      supported: false,
      maxSeconds: 0,
      maxBytes: 0,
      mechanism: 'unsupported',
    };
  }
}

export function isStickerOwner(params: {
  userRole: string;
  senderPhone?: string | null;
  isFromMe?: boolean;
  channel: 'whatsapp' | 'telegram' | 'web';
}): boolean {
  if (params.channel === 'whatsapp') {
    return isWhatsappOwnerPhone(params.senderPhone);
  }
  return params.userRole === 'owner';
}

export function getStickerMaxDurationSeconds(isOwner: boolean): number {
  return isOwner ? STICKER_MAX_SECONDS_OWNER : STICKER_MAX_SECONDS_USER;
}

export function getAudioStickerMaxDurationSeconds(isOwner: boolean): number {
  return isOwner ? AUDIO_STICKER_MAX_SECONDS_OWNER : AUDIO_STICKER_MAX_SECONDS_USER;
}

export function validateStickerDuration(params: {
  durationSeconds: number;
  isOwner: boolean;
}): { ok: true; maxSeconds: number } | { ok: false; maxSeconds: number; message: string } {
  const maxSeconds = getStickerMaxDurationSeconds(params.isOwner);
  if (!Number.isFinite(params.durationSeconds) || params.durationSeconds < 0) {
    return {
      ok: false,
      maxSeconds,
      message: '⚠️ تعذر قراءة مدة الفيديو المطلوب تحويله إلى ملصق.',
    };
  }
  if (params.durationSeconds > maxSeconds) {
    const rounded = Math.ceil(params.durationSeconds);
    if (params.isOwner) {
      return {
        ok: false,
        maxSeconds,
        message: `⛔ الحد الأقصى لمدة الملصق المتحرك للأونر هو ${STICKER_MAX_SECONDS_OWNER} ثانية فقط (مدة الفيديو: ${rounded} ثانية).`,
      };
    }
    return {
      ok: false,
      maxSeconds,
      message: `⛔ الحد الأقصى لمدة الملصق المتحرك للمستخدم العادي هو ${STICKER_MAX_SECONDS_USER} ثانية فقط (مدة الفيديو: ${rounded} ثانية).\n👑 الحد الأقصى للأونر: ${STICKER_MAX_SECONDS_OWNER} ثانية.`,
    };
  }
  return { ok: true, maxSeconds };
}

export function validateAudioStickerDuration(params: {
  durationSeconds: number;
  isOwner: boolean;
}): { ok: true; maxSeconds: number } | { ok: false; maxSeconds: number; message: string } {
  const maxSeconds = getAudioStickerMaxDurationSeconds(params.isOwner);
  if (!Number.isFinite(params.durationSeconds) || params.durationSeconds < 0) {
    return {
      ok: false,
      maxSeconds,
      message: '⚠️ تعذر قراءة مدة الصوت المطلوب دمجه في الملصق الصوتي.',
    };
  }
  if (params.durationSeconds > maxSeconds) {
    const rounded = Math.ceil(params.durationSeconds);
    if (params.isOwner) {
      return {
        ok: false,
        maxSeconds,
        message: `⛔ الحد الأقصى لمدة الملصق الصوتي للأونر هو ${AUDIO_STICKER_MAX_SECONDS_OWNER} ثانية حسب قيود واتساب للملصقات الصوتية (المدة المرسلة: ${rounded} ثانية).`,
      };
    }
    return {
      ok: false,
      maxSeconds,
      message: `⛔ الحد الأقصى لمدة الملصق الصوتي للمستخدم العادي هو ${AUDIO_STICKER_MAX_SECONDS_USER} ثانية فقط (المدة المرسلة: ${rounded} ثانية).\n👑 الحد الأقصى للأونر: ${AUDIO_STICKER_MAX_SECONDS_OWNER} ثانية.`,
    };
  }
  return { ok: true, maxSeconds };
}

export async function probeMediaDurationSeconds(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_PATH,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 15_000 },
    );
    const val = Number.parseFloat(stdout.trim());
    return Number.isFinite(val) && val >= 0 ? val : null;
  } catch {
    return null;
  }
}

export async function probeHasAudioStream(filePath: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_PATH,
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'csv=p=0',
        filePath,
      ],
      { timeout: 15_000 },
    );
    return stdout.trim().includes('audio');
  } catch {
    return false;
  }
}

async function encodeWebpFromImageFile(inPath: string, outPath: string): Promise<Buffer> {
  await execFileAsync(
    FFMPEG_PATH,
    [
      '-y',
      '-i',
      inPath,
      '-vf',
      'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000',
      '-vframes',
      '1',
      '-c:v',
      'libwebp',
      '-q:v',
      '80',
      outPath,
    ],
    { timeout: 30_000 },
  );
  return fs.readFileSync(outPath);
}

async function encodeAnimatedWebpFromVideoFile(
  inPath: string,
  outPath: string,
  maxSeconds: number,
  effectiveDuration: number | null,
): Promise<Buffer> {
  const fps = effectiveDuration && effectiveDuration > 20 ? 10 : 12;
  const quality = effectiveDuration && effectiveDuration > 20 ? 35 : 48;

  await execFileAsync(
    FFMPEG_PATH,
    [
      '-y',
      '-t',
      String(maxSeconds),
      '-i',
      inPath,
      '-vf',
      `scale=512:512:force_original_aspect_ratio=decrease,fps=${fps},format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000`,
      '-c:v',
      'libwebp_anim',
      '-loop',
      '0',
      '-preset',
      'default',
      '-an',
      '-vsync',
      '0',
      '-q:v',
      String(quality),
      '-compression_level',
      '4',
      outPath,
    ],
    { timeout: 90_000 },
  );

  let webpBuffer = fs.readFileSync(outPath);
  if (webpBuffer.byteLength > MAX_STICKER_WEBP_BYTES) {
    await execFileAsync(
      FFMPEG_PATH,
      [
        '-y',
        '-t',
        String(maxSeconds),
        '-i',
        inPath,
        '-vf',
        'scale=360:360:force_original_aspect_ratio=decrease,fps=8,format=rgba,pad=360:360:(ow-iw)/2:(oh-ih)/2:color=#00000000',
        '-c:v',
        'libwebp_anim',
        '-loop',
        '0',
        '-preset',
        'default',
        '-an',
        '-vsync',
        '0',
        '-q:v',
        '22',
        '-compression_level',
        '6',
        outPath,
      ],
      { timeout: 90_000 },
    );
    webpBuffer = fs.readFileSync(outPath);
  }
  if (webpBuffer.byteLength > MAX_STICKER_WEBP_BYTES) {
    await execFileAsync(
      FFMPEG_PATH,
      [
        '-y',
        '-t',
        String(maxSeconds),
        '-i',
        inPath,
        '-vf',
        'scale=280:280:force_original_aspect_ratio=decrease,fps=6,format=rgba,pad=280:280:(ow-iw)/2:(oh-ih)/2:color=#00000000',
        '-c:v',
        'libwebp_anim',
        '-loop',
        '0',
        '-preset',
        'default',
        '-an',
        '-vsync',
        '0',
        '-q:v',
        '16',
        '-compression_level',
        '6',
        outPath,
      ],
      { timeout: 90_000 },
    );
    webpBuffer = fs.readFileSync(outPath);
  }
  return webpBuffer;
}

async function encodeOggOpusAudio(
  inPath: string,
  outOggPath: string,
  maxSeconds: number,
): Promise<Buffer> {
  const bitrates = ['48k', '24k', '16k'];
  let soundBuf = Buffer.alloc(0);
  for (const bitrate of bitrates) {
    await execFileAsync(
      FFMPEG_PATH,
      [
        '-y',
        '-t',
        String(maxSeconds),
        '-i',
        inPath,
        '-vn',
        '-c:a',
        'libopus',
        '-b:a',
        bitrate,
        '-ar',
        '48000',
        '-ac',
        '1',
        '-f',
        'ogg',
        outOggPath,
      ],
      { timeout: 45_000 },
    );
    soundBuf = fs.readFileSync(outOggPath);
    if (soundBuf.byteLength <= MAX_STICKER_SOUND_BYTES) break;
  }
  return soundBuf;
}

async function encodeWaveformStickerFromAudio(audioPath: string, outWebpPath: string): Promise<Buffer> {
  await execFileAsync(
    FFMPEG_PATH,
    [
      '-y',
      '-i',
      audioPath,
      '-f',
      'lavfi',
      '-i',
      'color=c=#0B0B0F:s=512x512',
      '-filter_complex',
      '[0:a]showwavespic=s=440x220:colors=#D4AF37|#9E1226[wave];[1:v][wave]overlay=(W-w)/2:(H-h)/2,drawbox=x=16:y=16:w=480:h=480:color=#D4AF37@0.75:t=4',
      '-frames:v',
      '1',
      '-c:v',
      'libwebp',
      '-q:v',
      '85',
      outWebpPath,
    ],
    { timeout: 30_000 },
  );
  return fs.readFileSync(outWebpPath);
}

export async function convertMediaToWhatsAppSticker(params: {
  buffer: Buffer;
  mediaType: 'image' | 'video';
  isOwner: boolean;
  hintedDurationSeconds?: number | null;
}): Promise<
  | { ok: true; webpBuffer: Buffer; isAnimated: boolean; durationSeconds: number | null }
  | { ok: false; message: string }
> {
  const maxSeconds = getStickerMaxDurationSeconds(params.isOwner);

  if (
    params.mediaType === 'video' &&
    typeof params.hintedDurationSeconds === 'number' &&
    Number.isFinite(params.hintedDurationSeconds)
  ) {
    const preCheck = validateStickerDuration({
      durationSeconds: params.hintedDurationSeconds,
      isOwner: params.isOwner,
    });
    if (!preCheck.ok) {
      return { ok: false, message: preCheck.message };
    }
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-stk-'));
  const inPath = path.join(workDir, `${generateId('in')}.${params.mediaType === 'video' ? 'mp4' : 'img'}`);
  const outPath = path.join(workDir, `${generateId('out')}.webp`);

  try {
    fs.writeFileSync(inPath, params.buffer);

    if (params.mediaType === 'image') {
      const webpBuffer = await encodeWebpFromImageFile(inPath, outPath);
      return { ok: true, webpBuffer, isAnimated: false, durationSeconds: null };
    }

    const probed = await probeMediaDurationSeconds(inPath);
    const effectiveDuration = probed ?? params.hintedDurationSeconds ?? null;
    if (effectiveDuration !== null) {
      const check = validateStickerDuration({
        durationSeconds: effectiveDuration,
        isOwner: params.isOwner,
      });
      if (!check.ok) {
        return { ok: false, message: check.message };
      }
    }

    const webpBuffer = await encodeAnimatedWebpFromVideoFile(inPath, outPath, maxSeconds, effectiveDuration);
    return {
      ok: true,
      webpBuffer,
      isAnimated: true,
      durationSeconds: effectiveDuration,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'تعذر تحويل الميديا إلى ملصق.';
    return { ok: false, message: `❌ فشل تحويل الميديا إلى ملصق: ${detail.slice(0, 140)}` };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

export type AudioStickerConversionResult =
  | {
      ok: true;
      webpBuffer: Buffer;
      soundBuffer: Buffer;
      hasEmbeddedSound: true;
      isAnimated: boolean;
      durationSeconds: number | null;
      trimmed: boolean;
      originalDurationSeconds: number | null;
    }
  | {
      ok: true;
      webpBuffer: Buffer;
      soundBuffer: null;
      hasEmbeddedSound: false;
      isAnimated: boolean;
      durationSeconds: number | null;
      trimmed: boolean;
      originalDurationSeconds: number | null;
    }
  | { ok: false; message: string };

export async function convertMediaToAudioSticker(params: {
  visualBuffer?: Buffer | null;
  visualType: 'image' | 'video' | 'sticker' | 'none';
  audioBuffer?: Buffer | null;
  isOwner: boolean;
  hintedDurationSeconds?: number | null;
  allowSilentVideoFallback?: boolean;
  trimToMaxSeconds?: boolean;
  maxDurationOverrideSeconds?: number | null;
}): Promise<AudioStickerConversionResult> {
  const maxSeconds =
    typeof params.maxDurationOverrideSeconds === 'number' && params.maxDurationOverrideSeconds > 0
      ? Math.min(params.maxDurationOverrideSeconds, AUDIO_STICKER_PROTOCOL_MAX_SECONDS)
      : getAudioStickerMaxDurationSeconds(params.isOwner);

  const shouldTrim = Boolean(params.trimToMaxSeconds);
  const allowSilentFallback = Boolean(params.allowSilentVideoFallback);

  if (
    !shouldTrim &&
    typeof params.hintedDurationSeconds === 'number' &&
    Number.isFinite(params.hintedDurationSeconds)
  ) {
    const preCheck = validateAudioStickerDuration({
      durationSeconds: params.hintedDurationSeconds,
      isOwner: params.isOwner,
    });
    if (!preCheck.ok) {
      return { ok: false, message: preCheck.message };
    }
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-astk-'));
  const outWebpPath = path.join(workDir, `${generateId('webp')}.webp`);
  const outOggPath = path.join(workDir, `${generateId('snd')}.ogg`);

  const validateWithBaileysProtocol = async (soundBuffer: Buffer): Promise<{ ok: true; seconds: number } | { ok: false; message: string }> => {
    try {
      const { readStickerSound } = await import('@whiskeysockets/baileys/lib/Utils/sticker-sound.js');
      const parsed = await readStickerSound(soundBuffer, {});
      return { ok: true, seconds: parsed.seconds };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ملف الصوت غير متوافق مع بروتوكول واتساب.';
      return {
        ok: false,
        message: `❌ *${AUDIO_STICKER_BRAND}*\nتعذر دمج الصوت داخل الاستيكر لعدم توافقه مع قيود واتساب: ${msg}`,
      };
    }
  };

  try {
    if (params.visualType === 'video' && params.visualBuffer) {
      const vidPath = path.join(workDir, `${generateId('vid')}.mp4`);
      fs.writeFileSync(vidPath, params.visualBuffer);

      const videoDuration = (await probeMediaDurationSeconds(vidPath)) ?? params.hintedDurationSeconds ?? null;
      const audioSourcePath = params.audioBuffer
        ? (() => {
            const p = path.join(workDir, `${generateId('aud')}.bin`);
            fs.writeFileSync(p, params.audioBuffer);
            return p;
          })()
        : vidPath;

      const hasAudio = await probeHasAudioStream(audioSourcePath);
      if (!hasAudio) {
        if (!allowSilentFallback) {
          return {
            ok: false,
            message:
              '⚠️ هذا الفيديو لا يحتوي على مسار صوتي! أرسل فيديو به صوت أو أرفق صورة مع الرد على رسالة صوتية بـ .ملصق_صوتي.',
          };
        }
        const trimmed = videoDuration !== null && videoDuration > maxSeconds;
        const effectiveDur =
          videoDuration !== null ? Math.min(videoDuration, maxSeconds) : null;
        const webpBuffer = await encodeAnimatedWebpFromVideoFile(
          vidPath,
          outWebpPath,
          maxSeconds,
          effectiveDur,
        );
        return {
          ok: true,
          webpBuffer,
          soundBuffer: null,
          hasEmbeddedSound: false,
          isAnimated: detectAnimatedWebp(webpBuffer),
          durationSeconds: effectiveDur,
          trimmed,
          originalDurationSeconds: videoDuration,
        };
      }

      const audioDuration =
        (await probeMediaDurationSeconds(audioSourcePath)) ??
        videoDuration ??
        params.hintedDurationSeconds ??
        null;

      if (!shouldTrim && audioDuration !== null) {
        const check = validateAudioStickerDuration({
          durationSeconds: audioDuration,
          isOwner: params.isOwner,
        });
        if (!check.ok) return { ok: false, message: check.message };
      }

      const trimmed =
        (videoDuration !== null && videoDuration > maxSeconds) ||
        (audioDuration !== null && audioDuration > maxSeconds);
      const effectiveDuration =
        audioDuration !== null ? Math.min(audioDuration, maxSeconds) : null;

      const [webpBuffer, soundBuffer] = await Promise.all([
        encodeAnimatedWebpFromVideoFile(vidPath, outWebpPath, maxSeconds, effectiveDuration),
        encodeOggOpusAudio(audioSourcePath, outOggPath, maxSeconds),
      ]);

      const protoCheck = await validateWithBaileysProtocol(soundBuffer);
      if (!protoCheck.ok) {
        return { ok: false, message: protoCheck.message };
      }

      return {
        ok: true,
        webpBuffer,
        soundBuffer,
        hasEmbeddedSound: true,
        isAnimated: detectAnimatedWebp(webpBuffer),
        durationSeconds: effectiveDuration ?? protoCheck.seconds,
        trimmed,
        originalDurationSeconds: audioDuration ?? videoDuration,
      };
    }

    if (!params.audioBuffer) {
      return {
        ok: false,
        message: `⚠️ *${AUDIO_STICKER_BRAND}*\nلم يتم العثور على مصدر صوتي. أرسل فيديو بصوت أو رد على رسالة صوتية بـ .asticker أو .ملصق_صوتي.`,
      };
    }

    const audPath = path.join(workDir, `${generateId('aud')}.bin`);
    fs.writeFileSync(audPath, params.audioBuffer);

    const hasAudio = await probeHasAudioStream(audPath);
    if (!hasAudio) {
      return {
        ok: false,
        message: `⚠️ *${AUDIO_STICKER_BRAND}*\nالملف المرفق لا يحتوي على صوت صالح.`,
      };
    }

    const audioDuration = (await probeMediaDurationSeconds(audPath)) ?? params.hintedDurationSeconds ?? null;
    if (!shouldTrim && audioDuration !== null) {
      const check = validateAudioStickerDuration({
        durationSeconds: audioDuration,
        isOwner: params.isOwner,
      });
      if (!check.ok) return { ok: false, message: check.message };
    }

    const trimmed = audioDuration !== null && audioDuration > maxSeconds;
    const effectiveDuration = audioDuration !== null ? Math.min(audioDuration, maxSeconds) : null;

    let webpBuffer: Buffer;
    let isAnimated = false;

    if (params.visualType === 'sticker' && params.visualBuffer) {
      // Preserve the original sticker bytes untouched and attach the audio directly inside it
      webpBuffer = params.visualBuffer;
      isAnimated = detectAnimatedWebp(webpBuffer);
    } else if (params.visualType === 'image' && params.visualBuffer) {
      const imgPath = path.join(workDir, `${generateId('img')}.img`);
      fs.writeFileSync(imgPath, params.visualBuffer);
      webpBuffer = await encodeWebpFromImageFile(imgPath, outWebpPath);
    } else {
      webpBuffer = await encodeWaveformStickerFromAudio(audPath, outWebpPath);
    }

    const soundBuffer = await encodeOggOpusAudio(audPath, outOggPath, maxSeconds);
    const protoCheck = await validateWithBaileysProtocol(soundBuffer);
    if (!protoCheck.ok) {
      return { ok: false, message: protoCheck.message };
    }

    return {
      ok: true,
      webpBuffer,
      soundBuffer,
      hasEmbeddedSound: true,
      isAnimated,
      durationSeconds: effectiveDuration ?? protoCheck.seconds,
      trimmed,
      originalDurationSeconds: audioDuration,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'تعذر إنشاء الملصق الصوتي.';
    return { ok: false, message: `❌ *${AUDIO_STICKER_BRAND}*\nفشل إنشاء الملصق الصوتي: ${detail.slice(0, 140)}` };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}
