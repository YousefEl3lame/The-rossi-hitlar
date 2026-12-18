import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { generateId } from '../crypto.ts';
import { isWhatsappOwnerPhone } from './subscription.ts';

const execFileAsync = promisify(execFile);

export const STICKER_MAX_SECONDS_OWNER = 50;
export const STICKER_MAX_SECONDS_USER = 15;
export const AUDIO_STICKER_MAX_SECONDS_OWNER = 30;
export const AUDIO_STICKER_MAX_SECONDS_USER = 15;
const MAX_STICKER_WEBP_BYTES = 950 * 1024;
const MAX_STICKER_SOUND_BYTES = 950 * 1024;

export function isStickerOwner(params: {
  userRole: string;
  senderPhone?: string | null;
  isFromMe?: boolean;
  channel: 'whatsapp' | 'telegram' | 'web';
}): boolean {
  if (params.channel === 'whatsapp') {
    return isWhatsappOwnerPhone(params.senderPhone);
  }

  if (isWhatsappOwnerPhone(params.senderPhone)) {
    return true;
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
      'ffprobe',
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
      'ffprobe',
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
    'ffmpeg',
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
    'ffmpeg',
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
      'ffmpeg',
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
  return webpBuffer;
}

async function encodeOggOpusAudio(
  inPath: string,
  outOggPath: string,
  maxSeconds: number,
): Promise<Buffer> {
  await execFileAsync(
    'ffmpeg',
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
      '48k',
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
  let soundBuf = fs.readFileSync(outOggPath);
  if (soundBuf.byteLength > MAX_STICKER_SOUND_BYTES) {
    await execFileAsync(
      'ffmpeg',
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
        '24k',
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
  }
  return soundBuf;
}

async function encodeWaveformStickerFromAudio(audioPath: string, outWebpPath: string): Promise<Buffer> {
  await execFileAsync(
    'ffmpeg',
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

export async function convertMediaToAudioSticker(params: {
  visualBuffer?: Buffer | null;
  visualType: 'image' | 'video' | 'none';
  audioBuffer?: Buffer | null;
  isOwner: boolean;
  hintedDurationSeconds?: number | null;
}): Promise<
  | {
      ok: true;
      webpBuffer: Buffer;
      soundBuffer: Buffer;
      isAnimated: boolean;
      durationSeconds: number | null;
    }
  | { ok: false; message: string }
> {
  const maxSeconds = getAudioStickerMaxDurationSeconds(params.isOwner);

  if (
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

  try {
    if (params.visualType === 'video' && params.visualBuffer) {
      const vidPath = path.join(workDir, `${generateId('vid')}.mp4`);
      fs.writeFileSync(vidPath, params.visualBuffer);

      const audioSourcePath = params.audioBuffer
        ? (() => {
            const p = path.join(workDir, `${generateId('aud')}.bin`);
            fs.writeFileSync(p, params.audioBuffer);
            return p;
          })()
        : vidPath;

      const hasAudio = await probeHasAudioStream(audioSourcePath);
      if (!hasAudio) {
        return {
          ok: false,
          message:
            '⚠️ هذا الفيديو لا يحتوي على مسار صوتي! أرسل فيديو به صوت أو أرفق صورة مع الرد على رسالة صوتية بـ .ملصق_صوتي.',
        };
      }

      const audioDuration = (await probeMediaDurationSeconds(audioSourcePath)) ?? params.hintedDurationSeconds ?? null;
      if (audioDuration !== null) {
        const check = validateAudioStickerDuration({
          durationSeconds: audioDuration,
          isOwner: params.isOwner,
        });
        if (!check.ok) return { ok: false, message: check.message };
      }

      const [webpBuffer, soundBuffer] = await Promise.all([
        encodeAnimatedWebpFromVideoFile(vidPath, outWebpPath, maxSeconds, audioDuration),
        encodeOggOpusAudio(audioSourcePath, outOggPath, maxSeconds),
      ]);

      return {
        ok: true,
        webpBuffer,
        soundBuffer,
        isAnimated: true,
        durationSeconds: audioDuration,
      };
    }

    if (!params.audioBuffer) {
      return {
        ok: false,
        message: '⚠️ لم يتم العثور على مصدر صوتي. أرسل فيديو بصوت أو رد على رسالة صوتية بـ .ملصق_صوتي.',
      };
    }

    const audPath = path.join(workDir, `${generateId('aud')}.bin`);
    fs.writeFileSync(audPath, params.audioBuffer);

    const hasAudio = await probeHasAudioStream(audPath);
    if (!hasAudio) {
      return {
        ok: false,
        message: '⚠️ الملف المرفق لا يحتوي على صوت صالح.',
      };
    }

    const audioDuration = (await probeMediaDurationSeconds(audPath)) ?? params.hintedDurationSeconds ?? null;
    if (audioDuration !== null) {
      const check = validateAudioStickerDuration({
        durationSeconds: audioDuration,
        isOwner: params.isOwner,
      });
      if (!check.ok) return { ok: false, message: check.message };
    }

    let webpBuffer: Buffer;
    if (params.visualType === 'image' && params.visualBuffer) {
      const imgPath = path.join(workDir, `${generateId('img')}.img`);
      fs.writeFileSync(imgPath, params.visualBuffer);
      webpBuffer = await encodeWebpFromImageFile(imgPath, outWebpPath);
    } else {
      webpBuffer = await encodeWaveformStickerFromAudio(audPath, outWebpPath);
    }

    const soundBuffer = await encodeOggOpusAudio(audPath, outOggPath, maxSeconds);
    return {
      ok: true,
      webpBuffer,
      soundBuffer,
      isAnimated: false,
      durationSeconds: audioDuration,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'تعذر إنشاء الملصق الصوتي.';
    return { ok: false, message: `❌ فشل إنشاء الملصق الصوتي: ${detail.slice(0, 140)}` };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}
