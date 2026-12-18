import { writeSystemLog } from '../db.ts';

export interface DownloadedMediaItem {
  kind: 'video' | 'image';
  buffer: Buffer;
  mime: string;
}

export type SocialDownloadResult =
  | {
      ok: true;
      platform: 'tiktok' | 'instagram';
      items: DownloadedMediaItem[];
      caption: string;
    }
  | {
      ok: false;
      message: string;
    };

const MAX_MEDIA_BYTES = 45 * 1024 * 1024; // 45 MB safe WhatsApp cap
const FETCH_TIMEOUT_MS = 25_000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

type FetchLike = typeof fetch;
let socialFetchOverride: FetchLike | null = null;

export function registerSocialFetchOverride(fn: FetchLike | null): void {
  socialFetchOverride = fn;
}

function getFetchFn(): FetchLike {
  return socialFetchOverride ?? fetch;
}

export function extractFirstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s<>"'`]+/i);
  if (!m) return null;
  return m[0].replace(/[),.;!?]+$/, '');
}

function isPrivateOrUnsafeHost(hostname: string): boolean {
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

function isAllowedTiktokHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (isPrivateOrUnsafeHost(host)) return false;
  return host === 'tiktok.com' || host.endsWith('.tiktok.com');
}

function isAllowedInstagramHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (isPrivateOrUnsafeHost(host)) return false;
  return (
    host === 'instagram.com' ||
    host.endsWith('.instagram.com') ||
    host === 'instagr.am' ||
    host.endsWith('.instagr.am')
  );
}

export function validateTiktokUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; message: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, message: '❌ يرجى إرسال رابط تيك توك يبدأ بـ https://' };
    }
    if (!isAllowedTiktokHost(parsed.hostname)) {
      return { ok: false, message: '❌ هذا الرابط ليس رابط تيك توك صالح.' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, message: '❌ صيغة رابط تيك توك غير صالحة.' };
  }
}

export function validateInstagramUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; message: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, message: '❌ يرجى إرسال رابط إنستغرام يبدأ بـ https://' };
    }
    if (!isAllowedInstagramHost(parsed.hostname)) {
      return { ok: false, message: '❌ هذا الرابط ليس رابط إنستغرام صالح.' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, message: '❌ صيغة رابط إنستغرام غير صالحة.' };
  }
}

export function extractInstagramShortcode(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const m = parsed.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

async function resolveSafeRedirects(
  initialUrl: string,
  hostCheck: (host: string) => boolean,
): Promise<string> {
  const fetchFn = getFetchFn();
  let current = initialUrl;
  for (let hop = 0; hop < 5; hop += 1) {
    const parsed = new URL(current);
    if (!hostCheck(parsed.hostname)) {
      throw new Error('نطاق الرابط غير مسموح.');
    }
    const resp = await fetchFn(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': BROWSER_UA },
      signal: AbortSignal.timeout(12_000),
    });
    const loc = resp.headers.get('location');
    if (resp.status >= 300 && resp.status < 400 && loc) {
      const nextUrl = new URL(loc, current).toString();
      const nextParsed = new URL(nextUrl);
      if (!hostCheck(nextParsed.hostname)) {
        break;
      }
      current = nextUrl;
      continue;
    }
    break;
  }
  return current;
}

async function downloadMediaBuffer(
  mediaUrl: string,
  expectedKind: 'video' | 'image',
): Promise<DownloadedMediaItem> {
  const parsed = new URL(mediaUrl);
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || isPrivateOrUnsafeHost(parsed.hostname)) {
    throw new Error('مصدر الوسائط غير صالح.');
  }

  const fetchFn = getFetchFn();
  let current = parsed.toString();
  let resp: Response | null = null;

  for (let hop = 0; hop < 5; hop += 1) {
    const curParsed = new URL(current);
    if (isPrivateOrUnsafeHost(curParsed.hostname)) {
      throw new Error('وجهة التحويل غير آمنة.');
    }
    resp = await fetchFn(current, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': BROWSER_UA,
        accept: expectedKind === 'video' ? 'video/*,*/*;q=0.8' : 'image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const loc = resp.headers.get('location');
    if (resp.status >= 300 && resp.status < 400 && loc) {
      current = new URL(loc, current).toString();
      continue;
    }
    break;
  }

  if (!resp || !resp.ok) {
    throw new Error(`فشل تنزيل الملف (HTTP ${resp?.status ?? 'ERR'})`);
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    throw new Error('المصدر لم يرجع ملف وسائط مباشر.');
  }

  const contentLen = Number.parseInt(resp.headers.get('content-length') || '0', 10);
  if (Number.isFinite(contentLen) && contentLen > MAX_MEDIA_BYTES) {
    throw new Error('حجم الملف أكبر من الحد المسموح لواتساب (45 ميجابايت).');
  }

  const ab = await resp.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length < 512) {
    throw new Error('الملف المستلم فارغ أو تالف.');
  }
  if (buf.length > MAX_MEDIA_BYTES) {
    throw new Error('حجم الملف أكبر من الحد المسموح لواتساب (45 ميجابايت).');
  }

  const mime =
    expectedKind === 'video'
      ? contentType.startsWith('video/')
        ? contentType.split(';')[0].trim()
        : 'video/mp4'
      : contentType.startsWith('image/')
        ? contentType.split(';')[0].trim()
        : 'image/jpeg';

  return { kind: expectedKind, buffer: buf, mime };
}

function unescapeJsonUrl(raw: string): string {
  return raw
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');
}

function buildSuccessCaption(platform: 'tiktok' | 'instagram', title?: string): string {
  const cleanTitle = (title || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const label = platform === 'tiktok' ? '🎵 تيك توك بدون علامة مائية' : '📸 إنستغرام بدون علامة مائية';
  return cleanTitle ? `${label}\n📝 ${cleanTitle}\n👑 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹` : `${label}\n👑 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹`;
}

export async function downloadTiktokNoWatermark(rawUrl: string): Promise<SocialDownloadResult> {
  const check = validateTiktokUrl(rawUrl);
  if (!check.ok) return check;

  const fetchFn = getFetchFn();
  let targetUrl = check.url;

  // Resolve short vm.tiktok.com / vt.tiktok.com links safely if needed
  try {
    const parsed = new URL(targetUrl);
    if (parsed.hostname.startsWith('vm.') || parsed.hostname.startsWith('vt.') || targetUrl.includes('/t/')) {
      targetUrl = await resolveSafeRedirects(targetUrl, isAllowedTiktokHost);
    }
  } catch {
    // proceed with original url if short-link resolution fails transiently
  }

  // Strategy 1: TikWM no-watermark API (hdplay / play / slideshow images)
  try {
    const form = new URLSearchParams({ url: targetUrl, hd: '1' });
    const apiResp = await fetchFn('https://www.tikwm.com/api/', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'user-agent': BROWSER_UA,
        accept: 'application/json',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (apiResp.ok) {
      const json = (await apiResp.json()) as {
        code?: number;
        msg?: string;
        data?: {
          title?: string;
          hdplay?: string;
          play?: string;
          images?: string[];
        };
      };

      const data = json?.data;
      if (json?.code === 0 && data) {
        const resolveTikwmMedia = (u: string) =>
          u.startsWith('http://') || u.startsWith('https://') ? u : `https://www.tikwm.com${u.startsWith('/') ? u : `/${u}`}`;

        if (Array.isArray(data.images) && data.images.length > 0) {
          const items: DownloadedMediaItem[] = [];
          for (const imgUrl of data.images.slice(0, 6)) {
            items.push(await downloadMediaBuffer(resolveTikwmMedia(imgUrl), 'image'));
          }
          if (items.length > 0) {
            return {
              ok: true,
              platform: 'tiktok',
              items,
              caption: buildSuccessCaption('tiktok', data.title),
            };
          }
        }

        const noWmCandidates = [data.hdplay, data.play].filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0,
        );
        for (const cand of noWmCandidates) {
          try {
            const media = await downloadMediaBuffer(resolveTikwmMedia(cand), 'video');
            return {
              ok: true,
              platform: 'tiktok',
              items: [media],
              caption: buildSuccessCaption('tiktok', data.title),
            };
          } catch {
            // try next candidate (e.g. play after hdplay)
          }
        }
      }
    }
  } catch (err) {
    writeSystemLog('warn', 'social', 'TikWM lookup failed, trying fallback', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Strategy 2: Direct TikTok page rehydration JSON fallback
  try {
    const pageResp = await fetchFn(targetUrl, {
      headers: {
        'user-agent': BROWSER_UA,
        'accept-language': 'en-US,en;q=0.9,ar;q=0.8',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (pageResp.ok) {
      const html = await pageResp.text();
      const jsonMatch = html.match(
        /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i,
      );
      if (jsonMatch?.[1]) {
        const parsed = JSON.parse(jsonMatch[1]) as {
          __DEFAULT_SCOPE__?: {
            'webapp.video-detail'?: {
              itemInfo?: {
                itemStruct?: {
                  desc?: string;
                  video?: {
                    playAddr?: string;
                    bitrateInfo?: Array<{ PlayAddr?: { UrlList?: string[] } }>;
                  };
                };
              };
            };
          };
        };
        const item = parsed.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
        const candidates: string[] = [];
        if (item?.video?.playAddr) candidates.push(item.video.playAddr);
        const firstUrl = item?.video?.bitrateInfo?.[0]?.PlayAddr?.UrlList?.[0];
        if (firstUrl) candidates.push(firstUrl);

        for (const cand of candidates) {
          try {
            const media = await downloadMediaBuffer(unescapeJsonUrl(cand), 'video');
            return {
              ok: true,
              platform: 'tiktok',
              items: [media],
              caption: buildSuccessCaption('tiktok', item?.desc),
            };
          } catch {
            // continue
          }
        }
      }
    }
  } catch (err) {
    writeSystemLog('warn', 'social', 'TikTok page fallback failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    ok: false,
    message: '❌ تعذر تنزيل فيديو تيك توك حالياً. تأكد من أن الفيديو عام والرابط صحيح وحاول مرة أخرى.',
  };
}

interface IgMediaNode {
  is_video?: boolean;
  video_url?: string;
  display_url?: string;
  edge_sidecar_to_children?: {
    edges?: Array<{
      node?: {
        is_video?: boolean;
        video_url?: string;
        display_url?: string;
      };
    }>;
  };
  edge_media_to_caption?: {
    edges?: Array<{ node?: { text?: string } }>;
  };
}

async function materializeInstagramNode(node: IgMediaNode): Promise<SocialDownloadResult | null> {
  const captionText = node.edge_media_to_caption?.edges?.[0]?.node?.text;
  const items: DownloadedMediaItem[] = [];

  const children = node.edge_sidecar_to_children?.edges;
  if (Array.isArray(children) && children.length > 0) {
    for (const edge of children.slice(0, 6)) {
      const child = edge?.node;
      if (!child) continue;
      if (child.is_video && child.video_url) {
        items.push(await downloadMediaBuffer(unescapeJsonUrl(child.video_url), 'video'));
      } else if (child.display_url) {
        items.push(await downloadMediaBuffer(unescapeJsonUrl(child.display_url), 'image'));
      }
    }
  } else if (node.is_video && node.video_url) {
    items.push(await downloadMediaBuffer(unescapeJsonUrl(node.video_url), 'video'));
  } else if (node.display_url) {
    items.push(await downloadMediaBuffer(unescapeJsonUrl(node.display_url), 'image'));
  }

  if (items.length === 0) return null;
  return {
    ok: true,
    platform: 'instagram',
    items,
    caption: buildSuccessCaption('instagram', captionText),
  };
}

export async function downloadInstagramNoWatermark(rawUrl: string): Promise<SocialDownloadResult> {
  const check = validateInstagramUrl(rawUrl);
  if (!check.ok) return check;

  const fetchFn = getFetchFn();
  let canonicalUrl = check.url;
  let shortcode = extractInstagramShortcode(canonicalUrl);

  if (!shortcode) {
    try {
      canonicalUrl = await resolveSafeRedirects(canonicalUrl, isAllowedInstagramHost);
      shortcode = extractInstagramShortcode(canonicalUrl);
    } catch {
      // ignore redirect failure
    }
  }

  if (!shortcode) {
    return {
      ok: false,
      message: '❌ يرجى إرسال رابط منشور أو ريلز إنستغرام صالح (مثال: https://www.instagram.com/reel/...).',
    };
  }

  // Strategy 1: Instagram Web GraphQL endpoint (returns clean HD video_url / display_url / carousel)
  const docIds = ['10015901848480474', '8845758582119845'];
  for (const docId of docIds) {
    try {
      const body = new URLSearchParams({
        variables: JSON.stringify({ shortcode }),
        doc_id: docId,
      });
      const resp = await fetchFn('https://www.instagram.com/api/graphql', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': BROWSER_UA,
          'x-ig-app-id': '936619743392459',
          'x-asbd-id': '129477',
          accept: 'application/json',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: {
            xdt_shortcode_media?: IgMediaNode;
            shortcode_media?: IgMediaNode;
          };
        };
        const node = json?.data?.xdt_shortcode_media || json?.data?.shortcode_media;
        if (node) {
          const materialized = await materializeInstagramNode(node);
          if (materialized) return materialized;
        }
      }
    } catch (err) {
      writeSystemLog('warn', 'social', 'Instagram GraphQL lookup failed', {
        docId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Strategy 2: Instagram Embed HTML extraction
  const embedUrls = [
    `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
    `https://www.instagram.com/reel/${shortcode}/embed/captioned/`,
  ];
  for (const embedUrl of embedUrls) {
    try {
      const resp = await fetchFn(embedUrl, {
        headers: {
          'user-agent': BROWSER_UA,
          'accept-language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) continue;
      const html = await resp.text();

      const videoMatches = [...html.matchAll(/"video_url"\s*:\s*"([^"]+)"/g)].map((m) =>
        unescapeJsonUrl(m[1]),
      );
      if (videoMatches.length > 0) {
        const media = await downloadMediaBuffer(videoMatches[0], 'video');
        return {
          ok: true,
          platform: 'instagram',
          items: [media],
          caption: buildSuccessCaption('instagram'),
        };
      }

      const imgJsonMatches = [...html.matchAll(/"display_url"\s*:\s*"([^"]+)"/g)].map((m) =>
        unescapeJsonUrl(m[1]),
      );
      if (imgJsonMatches.length > 0) {
        const media = await downloadMediaBuffer(imgJsonMatches[0], 'image');
        return {
          ok: true,
          platform: 'instagram',
          items: [media],
          caption: buildSuccessCaption('instagram'),
        };
      }

      const embeddedTagMatch = html.match(/class="EmbeddedMediaImage"[^>]+src="([^"]+)"/i);
      if (embeddedTagMatch?.[1]) {
        const media = await downloadMediaBuffer(unescapeJsonUrl(embeddedTagMatch[1]), 'image');
        return {
          ok: true,
          platform: 'instagram',
          items: [media],
          caption: buildSuccessCaption('instagram'),
        };
      }
    } catch {
      // try next embed URL
    }
  }

  return {
    ok: false,
    message:
      '❌ تعذر تنزيل المحتوى من إنستغرام حالياً. تأكد من أن الحساب عام والرابط لمنشور أو ريلز صالح.',
  };
}
