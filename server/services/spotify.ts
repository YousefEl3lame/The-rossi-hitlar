import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeSystemLog } from '../db.ts';

export const SPOTIFY_BRAND_NAME = '𝑹𝑶𝑺𝑺𝑰 & 𝑯𝑰𝑻𝑳𝑨𝑹';
export const SPOTIFY_CREDIT = `*『 ${SPOTIFY_BRAND_NAME} 』*`;
export const SPOTIFY_FOOTER = 'ROSSI & HITLAR | SPOTIFY DOWNLOADER';

const SPOTIFY_SEARCH_URLS = [
  'https://api.nezuko-wa.web.id/api/search/spotify-saerch',
  'https://api.nezuko-wa.web.id/api/search/spotify-search',
];
const SPOTIFY_DL_URL = 'https://api.nezuko-wa.web.id/api/download/spotify-dl';

const MAX_COVER_BYTES = 15 * 1024 * 1024;
const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
const API_TIMEOUT_MS = 25_000;
const DL_API_TIMEOUT_MS = 45_000;
const AUDIO_TIMEOUT_MS = 90_000;
const COVER_TIMEOUT_MS = 20_000;
const USER_AGENT = 'Mozilla/5.0 (ROSSI-HITLAR-BOT)';

export interface SpotifyTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  releaseDate: string;
  popularity: number | null;
  duration: string;
  url: string;
  thumbnail: string;
  previewUrl: string;
}

export interface SpotifySearchResult {
  main: SpotifyTrack;
  tracks: SpotifyTrack[];
}

export interface SpotifyAudioResult {
  buffer: Buffer;
  title: string;
  artist: string;
  duration: string;
  fileName: string;
}

type FetchLike = typeof fetch;
let spotifyFetchOverride: FetchLike | null = null;

export function registerSpotifyFetchOverride(fn: FetchLike | null): void {
  spotifyFetchOverride = fn;
}

function getFetchFn(): FetchLike {
  return spotifyFetchOverride ?? fetch;
}

export function safeSpotifyText(value: unknown, fallback = 'غير متوفر'): string {
  if (value === null || value === undefined) return fallback;
  const result = String(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return result || fallback;
}

export function extractSpotifyTrackUrl(input: string): string | null {
  const match = String(input || '').match(
    /https?:\/\/open\.spotify\.com\/(?:intl-[a-zA-Z-]+\/)?track\/[a-zA-Z0-9]+/i,
  );
  return match ? match[0] : null;
}

export function sanitizeAudioFilename(title: string): string {
  const clean = safeSpotifyText(title, 'Spotify Track')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 80)
    .trim();
  return `${clean || 'Spotify Track'}.mp3`;
}

export function isPrivateOrUnsafeHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host) || /^0\./.test(host)) {
    return true;
  }
  if (/^192\.168\./.test(host)) return true;
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number.parseInt(m172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^(fc|fd|fe80)/i.test(host)) return true;
  return false;
}

function assertSafeExternalUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('رابط التحميل غير صالح.');
  }
  if (isPrivateOrUnsafeHost(parsed.hostname)) {
    throw new Error('وجهة الرابط غير آمنة.');
  }
  return parsed;
}

async function fetchBinaryWithSafeRedirects(params: {
  url: string;
  maxBytes: number;
  timeoutMs: number;
  accept?: string;
}): Promise<Buffer> {
  const fetchFn = getFetchFn();
  let current = assertSafeExternalUrl(params.url).toString();
  let resp: Response | null = null;

  for (let hop = 0; hop < 5; hop += 1) {
    assertSafeExternalUrl(current);
    resp = await fetchFn(current, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': USER_AGENT,
        ...(params.accept ? { Accept: params.accept } : {}),
      },
      signal: AbortSignal.timeout(params.timeoutMs),
    });
    const loc = resp.headers.get('location');
    if (resp.status >= 300 && resp.status < 400 && loc) {
      current = new URL(loc, current).toString();
      continue;
    }
    break;
  }

  if (!resp || !resp.ok) {
    throw new Error(`HTTP ${resp?.status ?? 'ERR'}`);
  }

  const contentLen = Number.parseInt(resp.headers.get('content-length') || '0', 10);
  if (Number.isFinite(contentLen) && contentLen > params.maxBytes) {
    throw new Error('حجم الملف أكبر من الحد المسموح.');
  }

  const buffer = Buffer.from(await resp.arrayBuffer());
  if (!buffer.length) {
    throw new Error('الملف المستلم فارغ.');
  }
  if (buffer.length > params.maxBytes) {
    throw new Error('حجم الملف أكبر من الحد المسموح.');
  }
  return buffer;
}

export async function searchSpotifyApi(query: string): Promise<SpotifySearchResult> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    throw new Error('اكتب اسم الأغنية أو رابط Spotify.');
  }

  const fetchFn = getFetchFn();
  interface SpotifyApiSearchResponse {
    success?: boolean;
    error?: string;
    message?: string;
    tracks?: Array<{
      id?: string;
      name?: string;
      title?: string;
      artists_text?: string;
      artists?: Array<{ name?: string }>;
      album?: { name?: string; release_date?: string; cover?: string; images?: Array<{ url?: string }> };
      popularity?: number | null;
      duration?: string;
      url?: string;
      preview_url?: string;
    }>;
  }

  let data: SpotifyApiSearchResponse | null = null;
  let lastErr: Error | null = null;

  for (const baseUrl of SPOTIFY_SEARCH_URLS) {
    try {
      const encodedQuery = encodeURIComponent(cleanQuery);
      const target = `${baseUrl}?query=${encodedQuery}&q=${encodedQuery}`;
      const res = await fetchFn(target, {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const parsed = (await res.json()) as SpotifyApiSearchResponse;
      data = parsed;
      if (data?.success) break;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      data = null;
    }
  }

  if (!data) {
    throw new Error(lastErr?.message || 'تعذر الاتصال بخدمة البحث في Spotify.');
  }
  if (!data.success) {
    throw new Error(data.error || data.message || 'فشل البحث في Spotify.');
  }

  const rawTracks = Array.isArray(data.tracks) ? data.tracks : [];
  if (rawTracks.length === 0) {
    throw new Error('لم يتم العثور على نتائج.');
  }

  const normalized: SpotifyTrack[] = rawTracks.slice(0, 10).map((t) => {
    const id = String(t.id || '');
    const url = t.url || (id ? `https://open.spotify.com/track/${id}` : '');
    return {
      id,
      title: safeSpotifyText(t.name || t.title),
      artist: safeSpotifyText(
        t.artists_text ||
          (Array.isArray(t.artists) ? t.artists.map((a) => a.name || '').filter(Boolean).join(', ') : ''),
      ),
      album: safeSpotifyText(t.album?.name),
      releaseDate: safeSpotifyText(t.album?.release_date),
      popularity: typeof t.popularity === 'number' ? t.popularity : null,
      duration: safeSpotifyText(t.duration),
      url,
      thumbnail: t.album?.cover || t.album?.images?.[0]?.url || '',
      previewUrl: t.preview_url || '',
    };
  });

  return {
    main: normalized[0],
    tracks: normalized,
  };
}

export async function fetchSpotifyPreviewBuffer(previewUrl: string): Promise<Buffer> {
  const parsed = assertSafeExternalUrl(previewUrl);
  if (parsed.hostname.toLowerCase() !== 'p.scdn.co') {
    throw new Error('رابط المعاينة الصوتية غير موثوق.');
  }
  return fetchBinaryWithSafeRedirects({
    url: parsed.toString(),
    maxBytes: 8 * 1024 * 1024,
    timeoutMs: 20_000,
    accept: 'audio/mpeg, audio/*;q=0.9, */*;q=0.1',
  });
}

export async function fetchSpotifyCoverBuffer(coverUrl: string): Promise<Buffer> {
  if (!coverUrl) {
    throw new Error('صورة غلاف الأغنية غير متوفرة.');
  }
  try {
    return await fetchBinaryWithSafeRedirects({
      url: coverUrl,
      maxBytes: MAX_COVER_BYTES,
      timeoutMs: COVER_TIMEOUT_MS,
      accept: 'image/*,*/*;q=0.8',
    });
  } catch (err) {
    throw new Error(err instanceof Error ? `تعذر تحميل صورة الأغنية (${err.message})` : 'تعذر تحميل صورة الأغنية.');
  }
}

export async function downloadSpotifyTrack(trackUrl: string): Promise<SpotifyAudioResult> {
  const safeTrackUrl = extractSpotifyTrackUrl(trackUrl);
  if (!safeTrackUrl) {
    throw new Error('رابط أغنية Spotify غير صالح.');
  }

  const fetchFn = getFetchFn();
  const res = await fetchFn(`${SPOTIFY_DL_URL}?url=${encodeURIComponent(safeTrackUrl)}`, {
    method: 'GET',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(DL_API_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    success?: boolean;
    error?: string;
    message?: string;
    download?: { download_url?: string };
    download_url?: string;
    url?: string;
    track?: { title?: string; artist?: string; duration_formatted?: string };
  };

  const dlUrl = data?.download?.download_url || data?.download_url || data?.url;
  if (!data?.success || !dlUrl) {
    throw new Error(data?.error || data?.message || 'فشل الحصول على رابط التحميل.');
  }

  const buffer = await fetchBinaryWithSafeRedirects({
    url: dlUrl,
    maxBytes: MAX_AUDIO_BYTES,
    timeoutMs: AUDIO_TIMEOUT_MS,
    accept: 'audio/*,*/*;q=0.8',
  });

  const title = safeSpotifyText(data?.track?.title, 'Spotify Track');
  const artist = safeSpotifyText(data?.track?.artist, 'Unknown Artist');
  const duration = safeSpotifyText(data?.track?.duration_formatted);

  return {
    buffer,
    title,
    artist,
    duration,
    fileName: sanitizeAudioFilename(title),
  };
}

export function stripAudioMetadata(buffer: Buffer): Promise<Buffer> {
  return new Promise((resolve) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const tmpIn = path.join(os.tmpdir(), `rossi_in_${id}.mp3`);
    const tmpOut = path.join(os.tmpdir(), `rossi_out_${id}.mp3`);

    try {
      fs.writeFileSync(tmpIn, buffer);
    } catch {
      return resolve(buffer);
    }

    let finished = false;
    const cleanup = (result: Buffer) => {
      if (finished) return;
      finished = true;
      try {
        fs.unlinkSync(tmpIn);
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // ignore
      }
      resolve(result);
    };

    try {
      const ff = spawn('ffmpeg', [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        tmpIn,
        '-map_metadata',
        '-1',
        '-c:a',
        'copy',
        tmpOut,
      ]);
      const killTimer = setTimeout(() => {
        try {
          ff.kill('SIGKILL');
        } catch {
          // ignore
        }
        cleanup(buffer);
      }, 20_000);
      killTimer.unref();

      ff.on('close', (code) => {
        clearTimeout(killTimer);
        if (code === 0 && fs.existsSync(tmpOut)) {
          try {
            const cleaned = fs.readFileSync(tmpOut);
            if (cleaned.length > 0) return cleanup(cleaned);
          } catch {
            // fall through to original buffer
          }
        }
        cleanup(buffer);
      });
      ff.on('error', (err) => {
        clearTimeout(killTimer);
        writeSystemLog('warn', 'spotify', 'FFmpeg metadata strip skipped', {
          error: err.message,
        });
        cleanup(buffer);
      });
    } catch {
      cleanup(buffer);
    }
  });
}

export function buildSpotifyCaption(track: SpotifyTrack): string {
  return [
    '🎧 *معلومات Spotify*',
    '',
    `🎵 *الأغنية:* ${track.title}`,
    `🎤 *الفنان:* ${track.artist}`,
    `💿 *الألبوم:* ${track.album}`,
    `⏱️ *المدة:* ${track.duration}`,
    `📅 *الإصدار:* ${track.releaseDate}`,
    `🔥 *الشعبية:* ${track.popularity !== null ? `${track.popularity}/100` : 'غير متوفر'}`,
    `🔗 *الرابط:* ${track.url}`,
    '',
    SPOTIFY_CREDIT,
  ].join('\n');
}

export function buildSpotifyTextFallback(
  main: SpotifyTrack,
  tracks: SpotifyTrack[],
  usedCommand = '.سبورتيفاي',
): string {
  const list = tracks
    .map(
      (t, i) =>
        `${i + 1}. *${t.title}* — ${t.artist} (${t.duration})\n   ${usedCommand} ${t.url}`,
    )
    .join('\n');
  return [
    buildSpotifyCaption(main),
    '',
    '📥 *للتحميل أرسل الأمر مع الرابط:*',
    list,
  ].join('\n');
}
