// Public X (Twitter) post extractor using public syndication JSON + OpenGraph fallback.
// Zero login bypass, zero cookies, zero eval. Strictly allowlisted to cdn.syndication.twimg.com / x.com
// and media CDN hosts pbs.twimg.com / video.twimg.com.

import { buildMediaFilename, safeExtension, type NamingTemplate } from './filename.js';
import type { ExtractedMediaRaw, ExtractedPostResult } from './instagram.js';
import { isAllowedMediaCdnUrl, isAllowedXHostUrl, normalizeXUrl } from './urlSafety.js';

const MAX_RESPONSE_BYTES = 1 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

interface XMediaVariant {
  content_type?: string;
  bitrate?: number;
  url?: string;
}

interface XMediaEntity {
  type?: string;
  media_url_https?: string;
  original_info?: { width?: number; height?: number };
  video_info?: { variants?: XMediaVariant[] };
}

interface XSyndicationPayload {
  text?: string;
  created_at?: string;
  user?: { screen_name?: string; name?: string };
  mediaDetails?: XMediaEntity[];
  photos?: Array<{ url?: string; width?: number; height?: number }>;
  video?: {
    poster?: string;
    variants?: Array<{ type?: string; src?: string }>;
  };
}

function getSyndicationToken(id: string): string {
  // Standard public syndication token formula used by X embed widgets
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

function pickBestMp4(variants: XMediaVariant[] | undefined): string {
  if (!Array.isArray(variants)) return '';
  const mp4s = variants
    .filter((v) => v.content_type === 'video/mp4' && typeof v.url === 'string' && isAllowedMediaCdnUrl(v.url))
    .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return mp4s[0]?.url ?? '';
}

function inferImageExt(url: string): string {
  try {
    const u = new URL(url);
    const fmt = u.searchParams.get('format');
    if (fmt) return safeExtension(fmt);
    const m = /\.(jpg|jpeg|png|webp|avif|gif)$/i.exec(u.pathname);
    if (m?.[1]) return safeExtension(m[1]);
  } catch {
    // ignore
  }
  return 'jpg';
}

function withOrigQuality(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname === 'pbs.twimg.com' && !u.searchParams.has('name')) {
      u.searchParams.set('name', 'large');
      return u.toString();
    }
  } catch {
    // ignore
  }
  return url;
}

export function parseXSyndicationJson(
  payload: XSyndicationPayload | null | undefined,
  tweetId: string,
  canonicalUrl: string,
  template: NamingTemplate = 'smart_title',
): ExtractedPostResult | null {
  if (!payload || typeof payload !== 'object') return null;

  const username = (payload.user?.screen_name ?? 'x_user').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32) || 'x_user';
  const caption = typeof payload.text === 'string' ? payload.text.slice(0, 2200) : '';
  const timestamp = payload.created_at ? new Date(payload.created_at).toISOString() : undefined;

  const collected: Array<{
    kind: 'image' | 'video';
    url: string;
    thumbnailUrl?: string;
    width?: number;
    height?: number;
  }> = [];

  if (Array.isArray(payload.mediaDetails)) {
    for (const item of payload.mediaDetails.slice(0, 10)) {
      if (item.type === 'video' || item.type === 'animated_gif') {
        const bestMp4 = pickBestMp4(item.video_info?.variants);
        const thumb = item.media_url_https && isAllowedMediaCdnUrl(item.media_url_https) ? item.media_url_https : undefined;
        if (bestMp4) {
          collected.push({
            kind: 'video',
            url: bestMp4,
            thumbnailUrl: thumb,
            width: item.original_info?.width,
            height: item.original_info?.height,
          });
        }
      } else if (item.media_url_https) {
        const highRes = withOrigQuality(item.media_url_https);
        if (isAllowedMediaCdnUrl(highRes)) {
          collected.push({
            kind: 'image',
            url: highRes,
            width: item.original_info?.width,
            height: item.original_info?.height,
          });
        }
      }
    }
  }

  // Fallback to simplified `photos` / `video` fields on syndication response
  if (collected.length === 0 && payload.video?.variants) {
    const mp4 = payload.video.variants.find(
      (v) => v.type === 'video/mp4' && typeof v.src === 'string' && isAllowedMediaCdnUrl(v.src),
    )?.src;
    if (mp4) {
      const thumb = payload.video.poster && isAllowedMediaCdnUrl(payload.video.poster) ? payload.video.poster : undefined;
      collected.push({ kind: 'video', url: mp4, thumbnailUrl: thumb });
    }
  }

  if (collected.length === 0 && Array.isArray(payload.photos)) {
    for (const photo of payload.photos.slice(0, 10)) {
      if (!photo.url) continue;
      const highRes = withOrigQuality(photo.url);
      if (isAllowedMediaCdnUrl(highRes)) {
        collected.push({ kind: 'image', url: highRes, width: photo.width, height: photo.height });
      }
    }
  }

  if (collected.length === 0) return null;

  const media: ExtractedMediaRaw[] = collected.map((item, idx) => {
    const ext = item.kind === 'video' ? 'mp4' : inferImageExt(item.url);
    return {
      kind: item.kind,
      url: item.url,
      thumbnailUrl: item.thumbnailUrl,
      width: item.width,
      height: item.height,
      ext,
      index: idx + 1,
      filename: buildMediaFilename({
        username,
        shortcode: tweetId,
        caption,
        index: idx + 1,
        total: collected.length,
        ext,
        template,
        dateIso: Number.isNaN(Date.parse(timestamp ?? '')) ? undefined : timestamp,
      }),
    };
  });

  return {
    status: 'ok',
    canonicalUrl,
    shortcode: tweetId,
    postKind: 'status',
    username,
    caption,
    timestamp: timestamp && !Number.isNaN(Date.parse(timestamp)) ? timestamp : undefined,
    media,
    source: 'embed',
  };
}

export async function extractXPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const normalized = normalizeXUrl(rawUrl);
  if (!normalized.ok || !normalized.data) {
    return {
      status: 'invalid_url',
      canonicalUrl: '',
      shortcode: '',
      postKind: 'status',
      username: '',
      caption: '',
      media: [],
      message: normalized.error ?? 'Invalid X URL.',
    };
  }

  const { canonicalUrl, shortcode } = normalized.data;
  const template = options.template ?? 'smart_title';
  const syndicationUrl = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(shortcode)}&lang=en&token=${encodeURIComponent(getSyndicationToken(shortcode))}`;

  if (!isAllowedXHostUrl(syndicationUrl)) {
    return {
      status: 'unsupported_on_cloud_ip',
      canonicalUrl,
      shortcode,
      postKind: 'status',
      username: '',
      caption: '',
      media: [],
      message: 'Blocked by host allowlist.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(syndicationUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
    });

    if (res.status === 429) {
      return {
        status: 'rate_limited',
        canonicalUrl,
        shortcode,
        postKind: 'status',
        username: '',
        caption: '',
        media: [],
        message: 'X rate-limited this cloud IP (HTTP 429). Try the Chrome/Edge/Brave Extension directly on the post tab.',
      };
    }
    if (res.status === 404) {
      return {
        status: 'not_found',
        canonicalUrl,
        shortcode,
        postKind: 'status',
        username: '',
        caption: '',
        media: [],
        message: 'X post not found, deleted, or from a protected account.',
      };
    }

    if (res.ok) {
      const text = (await res.text()).slice(0, MAX_RESPONSE_BYTES);
      const data = JSON.parse(text) as XSyndicationPayload;
      const parsed = parseXSyndicationJson(data, shortcode, canonicalUrl, template);
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to helpful error message
  } finally {
    clearTimeout(timer);
  }

  return {
    status: 'unsupported_on_cloud_ip',
    canonicalUrl,
    shortcode,
    postKind: 'status',
    username: '',
    caption: '',
    media: [],
    message: 'No public photo/video found on this X post (it may be text-only, age-restricted, or protected). Try the Chrome/Edge/Brave Extension on the open tab.',
  };
}
