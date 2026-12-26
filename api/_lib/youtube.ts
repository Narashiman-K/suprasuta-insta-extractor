// Public YouTube metadata & HD thumbnail extractor via official YouTube oEmbed API.
// Intentionally does NOT extract direct MP4/audio streams on Vercel serverless (cloud IP blocked / ToS).

import { buildMediaFilename, type NamingTemplate } from './filename.js';
import type { ExtractedPostResult } from './instagram.js';
import { isAllowedMediaCdnUrl, isAllowedYouTubeHostUrl, normalizeYouTubeUrl } from './urlSafety.js';

const FETCH_TIMEOUT_MS = 8_000;
const MAX_JSON_BYTES = 64 * 1024;

export interface YouTubeOEmbedPayload {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
}

export function parseYouTubeOEmbedJson(
  payload: YouTubeOEmbedPayload | null | undefined,
  videoId: string,
  canonicalUrl: string,
  template: NamingTemplate = 'smart_title',
): ExtractedPostResult | null {
  if (!payload || typeof payload !== 'object') return null;
  const title = typeof payload.title === 'string' ? payload.title.slice(0, 500) : '';
  const author = (typeof payload.author_name === 'string' ? payload.author_name : 'youtube')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'youtube';

  const fallbackThumb = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
  const rawThumb = typeof payload.thumbnail_url === 'string' ? payload.thumbnail_url : fallbackThumb;
  const thumbUrl = isAllowedMediaCdnUrl(rawThumb) ? rawThumb : fallbackThumb;
  if (!isAllowedMediaCdnUrl(thumbUrl)) return null;

  const caption = title
    ? `${title}\n\n(Note: YouTube returns public metadata & HD thumbnail only on serverless Vercel.)`
    : 'YouTube video thumbnail & metadata';

  return {
    status: 'ok',
    canonicalUrl,
    shortcode: videoId,
    postKind: 'video',
    username: author,
    caption,
    source: 'og',
    media: [
      {
        kind: 'image',
        url: thumbUrl,
        ext: 'jpg',
        index: 1,
        width: payload.thumbnail_width,
        height: payload.thumbnail_height,
        filename: buildMediaFilename({
          username: author,
          shortcode: videoId,
          caption: title || author,
          index: 1,
          total: 1,
          ext: 'jpg',
          template,
        }),
      },
    ],
  };
}

export async function extractYouTubeMetadata(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const norm = normalizeYouTubeUrl(rawUrl);
  if (!norm.ok || !norm.data) {
    return {
      status: 'invalid_url',
      canonicalUrl: '',
      shortcode: '',
      postKind: 'video',
      username: '',
      caption: '',
      media: [],
      message: norm.error ?? 'Invalid YouTube URL.',
    };
  }

  const { canonicalUrl, shortcode } = norm.data;
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
  if (!isAllowedYouTubeHostUrl(oembedUrl)) {
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'video', username: '', caption: '', media: [], message: 'Blocked by host allowlist.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(oembedUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (res.status === 404 || res.status === 401 || res.status === 403) {
      return {
        status: 'not_found',
        canonicalUrl,
        shortcode,
        postKind: 'video',
        username: '',
        caption: '',
        media: [],
        message: 'YouTube video is private, unlisted, unavailable, or embeds are disabled.',
      };
    }
    if (res.ok) {
      const text = (await res.text()).slice(0, MAX_JSON_BYTES);
      const parsed = parseYouTubeOEmbedJson(JSON.parse(text) as YouTubeOEmbedPayload, shortcode, canonicalUrl, options.template ?? 'smart_title');
      if (parsed) return parsed;
    }
  } catch {
    // fall through
  } finally {
    clearTimeout(timer);
  }

  return {
    status: 'unsupported_on_cloud_ip',
    canonicalUrl,
    shortcode,
    postKind: 'video',
    username: '',
    caption: '',
    media: [],
    message: 'Could not retrieve YouTube metadata/thumbnail for this link.',
  };
}
