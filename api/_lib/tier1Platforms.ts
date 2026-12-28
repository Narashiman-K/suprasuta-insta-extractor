// Public extractors for Bluesky, Reddit, Pinterest, and Threads.
// Zero login bypass, zero cookies, zero eval, strict SSRF host/CDN allowlists & bounded reads.

import { buildMediaFilename, safeExtension, type NamingTemplate } from './filename.js';
import { decodeHtmlEntities, type ExtractedMediaRaw, type ExtractedPostResult } from './instagram.js';
import {
  isAllowedBlueskyHostUrl,
  isAllowedMediaCdnUrl,
  isAllowedPinterestHostUrl,
  isAllowedRedditHostUrl,
  isAllowedThreadsHostUrl,
  normalizeBlueskyUrl,
  normalizePinterestUrl,
  normalizeRedditUrl,
  normalizeThreadsUrl,
} from './urlSafety.js';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

function getMetaTag(html: string, property: string): string {
  const esc = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${esc}["'][^>]+content=["']([^"']+)["']`, 'i');
  const m1 = re1.exec(html);
  if (m1?.[1]) return decodeHtmlEntities(m1[1]);
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${esc}["']`, 'i');
  const m2 = re2.exec(html);
  if (m2?.[1]) return decodeHtmlEntities(m2[1]);
  return '';
}

async function boundedText(res: Response, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Upstream response exceeded size limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

async function safePlatformFetch(
  startUrl: string,
  hostCheck: (url: string) => boolean,
  accept = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; url: string; body: string }> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!hostCheck(currentUrl)) throw new Error('Redirect target blocked by SSRF allowlist.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': DESKTOP_UA, Accept: accept, ...extraHeaders },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return { status: res.status, url: currentUrl, body: '' };
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      const body = await boundedText(res);
      return { status: res.status, url: currentUrl, body };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many redirects.');
}

// ---------------------------------------------------------------------------
// 1) BLUESKY (Official public AT Protocol API — zero login walls!)
// ---------------------------------------------------------------------------
export function parseBlueskyThreadJson(
  payload: Record<string, unknown> | null | undefined,
  rkey: string,
  canonicalUrl: string,
  template: NamingTemplate = 'smart_title',
): ExtractedPostResult | null {
  const thread = (payload?.thread ?? null) as Record<string, unknown> | null;
  const post = (thread?.post ?? null) as Record<string, unknown> | null;
  if (!post) return null;

  const author = (post.author ?? {}) as Record<string, unknown>;
  const record = (post.record ?? {}) as Record<string, unknown>;
  const embed = (post.embed ?? {}) as Record<string, unknown>;
  const username = typeof author.handle === 'string' ? author.handle.replace(/\.bsky\.social$/i, '').slice(0, 32) : 'bluesky';
  const caption = typeof record.text === 'string' ? record.text.slice(0, 2200) : '';
  const timestamp = typeof record.createdAt === 'string' ? record.createdAt : undefined;

  const collected: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string }> = [];

  const images = (embed.images ?? ((embed.media as Record<string, unknown> | undefined)?.images)) as
    | Array<Record<string, unknown>>
    | undefined;
  if (Array.isArray(images)) {
    for (const img of images.slice(0, 10)) {
      const full = typeof img.fullsize === 'string' ? img.fullsize : '';
      if (full && isAllowedMediaCdnUrl(full)) {
        collected.push({ kind: 'image', url: full });
      }
    }
  }

  const thumb = typeof embed.thumbnail === 'string' ? embed.thumbnail : '';
  if (collected.length === 0 && thumb && isAllowedMediaCdnUrl(thumb)) {
    collected.push({ kind: 'image', url: thumb });
  }

  if (collected.length === 0) return null;

  const media: ExtractedMediaRaw[] = collected.map((item, idx) => ({
    kind: item.kind,
    url: item.url,
    thumbnailUrl: item.thumbnailUrl,
    ext: item.kind === 'video' ? 'mp4' : 'jpg',
    index: idx + 1,
    filename: buildMediaFilename({
      username,
      shortcode: rkey,
      caption,
      index: idx + 1,
      total: collected.length,
      ext: item.kind === 'video' ? 'mp4' : 'jpg',
      template,
      dateIso: timestamp,
    }),
  }));

  return {
    status: 'ok',
    canonicalUrl,
    shortcode: rkey,
    postKind: 'post',
    username,
    caption,
    timestamp,
    media,
    source: 'embed',
  };
}

export async function extractBlueskyPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const norm = normalizeBlueskyUrl(rawUrl);
  if (!norm.ok || !norm.data || !norm.data.owner) {
    return { status: 'invalid_url', canonicalUrl: '', shortcode: '', postKind: 'post', username: '', caption: '', media: [], message: norm.error ?? 'Invalid Bluesky URL.' };
  }
  const { canonicalUrl, shortcode, owner } = norm.data;
  const atUri = `at://${owner}/app.bsky.feed.post/${shortcode}`;
  const apiUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=0`;
  try {
    const res = await safePlatformFetch(apiUrl, isAllowedBlueskyHostUrl, 'application/json');
    if (res.status === 200 && res.body) {
      const parsed = parseBlueskyThreadJson(JSON.parse(res.body) as Record<string, unknown>, shortcode, canonicalUrl, options.template ?? 'smart_title');
      if (parsed) return parsed;
    }
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'post', username: '', caption: '', media: [], message: 'No downloadable images found on this Bluesky post.' };
  } catch (err) {
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'post', username: '', caption: '', media: [], message: `Bluesky lookup failed: ${err instanceof Error ? err.message : 'network error'}` };
  }
}

// ---------------------------------------------------------------------------
// 2) REDDIT (Public .json — single images, multi-image galleries & videos!)
// ---------------------------------------------------------------------------
export function parseRedditJson(
  payload: unknown,
  postId: string,
  canonicalUrl: string,
  template: NamingTemplate = 'smart_title',
): ExtractedPostResult | null {
  if (!Array.isArray(payload) || !payload[0]) return null;
  const firstListing = payload[0] as Record<string, unknown>;
  const children = (((firstListing.data as Record<string, unknown> | undefined)?.children) ?? []) as Array<Record<string, unknown>>;
  const data = (children[0]?.data ?? null) as Record<string, unknown> | null;
  if (!data) return null;

  const username = typeof data.author === 'string' ? data.author.slice(0, 32) : 'reddit';
  const title = typeof data.title === 'string' ? data.title : '';
  const caption = title.slice(0, 2200);
  const timestamp = typeof data.created_utc === 'number' ? new Date(data.created_utc * 1000).toISOString() : undefined;

  const collected: Array<{ kind: 'image' | 'video'; url: string; ext: string }> = [];

  // Multi-image gallery
  const galleryItems = ((data.gallery_data as Record<string, unknown> | undefined)?.items ?? []) as Array<Record<string, unknown>>;
  const metaMap = (data.media_metadata ?? {}) as Record<string, Record<string, unknown>>;
  if (galleryItems.length > 0) {
    for (const item of galleryItems.slice(0, 20)) {
      const id = typeof item.media_id === 'string' ? item.media_id : '';
      const meta = metaMap[id];
      const src = (meta?.s ?? {}) as Record<string, unknown>;
      const rawUrl = typeof src.u === 'string' ? decodeHtmlEntities(src.u) : typeof src.gif === 'string' ? decodeHtmlEntities(src.gif) : '';
      if (rawUrl && isAllowedMediaCdnUrl(rawUrl)) {
        const mime = typeof meta?.m === 'string' ? meta.m : 'image/jpeg';
        collected.push({ kind: 'image', url: rawUrl, ext: safeExtension(mime) });
      }
    }
  }

  // Direct Reddit video (fallback_url)
  if (collected.length === 0) {
    const redditVideo = (((data.secure_media as Record<string, unknown> | undefined)?.reddit_video) ??
      ((data.media as Record<string, unknown> | undefined)?.reddit_video)) as Record<string, unknown> | undefined;
    const fallbackUrl = typeof redditVideo?.fallback_url === 'string' ? decodeHtmlEntities(redditVideo.fallback_url) : '';
    if (fallbackUrl && isAllowedMediaCdnUrl(fallbackUrl)) {
      collected.push({ kind: 'video', url: fallbackUrl, ext: 'mp4' });
    }
  }

  // Direct single i.redd.it image
  if (collected.length === 0) {
    const directUrl = typeof data.url_overridden_by_dest === 'string' ? data.url_overridden_by_dest : typeof data.url === 'string' ? data.url : '';
    if (directUrl && isAllowedMediaCdnUrl(directUrl)) {
      const m = /\.(jpg|jpeg|png|webp|avif|gif|mp4|webm)(?:\?|$)/i.exec(directUrl);
      const ext = m?.[1] ? safeExtension(m[1]) : 'jpg';
      collected.push({ kind: ext === 'mp4' || ext === 'webm' ? 'video' : 'image', url: directUrl, ext });
    }
  }

  if (collected.length === 0) return null;

  const media: ExtractedMediaRaw[] = collected.map((item, idx) => ({
    kind: item.kind,
    url: item.url,
    ext: item.ext,
    index: idx + 1,
    filename: buildMediaFilename({
      username,
      shortcode: postId,
      caption,
      index: idx + 1,
      total: collected.length,
      ext: item.ext,
      template,
      dateIso: timestamp,
    }),
  }));

  return { status: 'ok', canonicalUrl, shortcode: postId, postKind: 'post', username, caption, timestamp, media, source: 'embed' };
}

export async function extractRedditPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const norm = normalizeRedditUrl(rawUrl);
  if (!norm.ok || !norm.data) {
    return { status: 'invalid_url', canonicalUrl: '', shortcode: '', postKind: 'post', username: '', caption: '', media: [], message: norm.error ?? 'Invalid Reddit URL.' };
  }
  const { canonicalUrl, shortcode } = norm.data;
  const jsonUrl = `${canonicalUrl.replace(/\/$/, '')}.json?raw_json=1`;
  try {
    const res = await safePlatformFetch(jsonUrl, isAllowedRedditHostUrl, 'application/json', {
      'User-Agent': 'SuprasutaMediaExtractor/20261226.4.0 (personal study tool)',
    });
    if (res.status === 429 || res.status === 403) {
      return { status: 'rate_limited', canonicalUrl, shortcode, postKind: 'post', username: '', caption: '', media: [], message: 'Reddit blocked the cloud IP. Open the post in Chrome/Edge/Brave and use the Suprasūtā Extension.' };
    }
    if (res.status === 200 && res.body) {
      const parsed = parseRedditJson(JSON.parse(res.body), shortcode, canonicalUrl, options.template ?? 'smart_title');
      if (parsed) return parsed;
    }
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'post', username: '', caption: '', media: [], message: 'No downloadable Reddit image/gallery/video found. Try the Browser Extension on the open tab.' };
  } catch (err) {
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'post', username: '', caption: '', media: [], message: `Reddit fetch failed (${err instanceof Error ? err.message : 'network'}). Try the Browser Extension.` };
  }
}

// ---------------------------------------------------------------------------
// 3) PINTEREST (High-res images & pin videos)
// ---------------------------------------------------------------------------
export function parsePinterestHtml(
  html: string,
  pinId: string,
  canonicalUrl: string,
  template: NamingTemplate = 'smart_title',
): ExtractedPostResult | null {
  if (!html || html.length > MAX_BODY_BYTES + 1024) return null;
  const ogTitle = getMetaTag(html, 'og:title');
  const ogDesc = getMetaTag(html, 'og:description');
  const ogImage = getMetaTag(html, 'og:image');
  const ogVideo = getMetaTag(html, 'og:video:secure_url') || getMetaTag(html, 'og:video');
  const caption = (ogTitle || ogDesc || '').replace(/\s*\|\s*Pinterest\s*$/i, '').trim().slice(0, 2200);

  const collected: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string }> = [];
  const vidMatch = /"(https:\/\/v1\.pinimg\.com\/videos\/[^"]+\.mp4)"/i.exec(html);
  const videoUrl = vidMatch?.[1] ? decodeHtmlEntities(vidMatch[1]) : ogVideo;
  if (videoUrl && isAllowedMediaCdnUrl(videoUrl)) {
    collected.push({ kind: 'video', url: videoUrl, thumbnailUrl: ogImage && isAllowedMediaCdnUrl(ogImage) ? ogImage : undefined });
  } else if (ogImage && isAllowedMediaCdnUrl(ogImage)) {
    collected.push({ kind: 'image', url: ogImage });
  }

  if (collected.length === 0) return null;
  const media: ExtractedMediaRaw[] = collected.map((item, idx) => ({
    kind: item.kind,
    url: item.url,
    thumbnailUrl: item.thumbnailUrl,
    ext: item.kind === 'video' ? 'mp4' : 'jpg',
    index: idx + 1,
    filename: buildMediaFilename({
      username: 'pinterest',
      shortcode: pinId,
      caption,
      index: idx + 1,
      total: collected.length,
      ext: item.kind === 'video' ? 'mp4' : 'jpg',
      template,
    }),
  }));

  return { status: 'ok', canonicalUrl, shortcode: pinId, postKind: 'pin', username: 'pinterest', caption, media, source: 'og' };
}

export async function extractPinterestPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const norm = normalizePinterestUrl(rawUrl);
  if (!norm.ok || !norm.data) {
    return { status: 'invalid_url', canonicalUrl: '', shortcode: '', postKind: 'pin', username: '', caption: '', media: [], message: norm.error ?? 'Invalid Pinterest URL.' };
  }
  const { canonicalUrl, shortcode } = norm.data;
  try {
    const res = await safePlatformFetch(canonicalUrl, isAllowedPinterestHostUrl);
    if (res.status === 200 && res.body) {
      const parsed = parsePinterestHtml(res.body, shortcode, canonicalUrl, options.template ?? 'smart_title');
      if (parsed) return parsed;
    }
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'pin', username: '', caption: '', media: [], message: 'Pinterest did not expose public media metadata. Open the pin in Chrome/Edge/Brave and use the Extension.' };
  } catch (err) {
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'pin', username: '', caption: '', media: [], message: `Pinterest fetch failed (${err instanceof Error ? err.message : 'network'}). Try the Extension.` };
  }
}

// ---------------------------------------------------------------------------
// 4) THREADS (Reuses Meta CDN allowlist: *.cdninstagram.com / *.fbcdn.net)
// ---------------------------------------------------------------------------
export function parseThreadsHtml(
  html: string,
  shortcode: string,
  canonicalUrl: string,
  owner?: string,
  template: NamingTemplate = 'smart_title',
): ExtractedPostResult | null {
  if (!html || html.length > MAX_BODY_BYTES + 1024) return null;
  const ogTitle = getMetaTag(html, 'og:title');
  const ogDesc = getMetaTag(html, 'og:description');
  const ogImage = getMetaTag(html, 'og:image');
  const ogVideo = getMetaTag(html, 'og:video:secure_url') || getMetaTag(html, 'og:video');
  const username = owner || 'threads';
  const caption = (ogDesc || ogTitle || '').trim().slice(0, 2200);

  const collected: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string }> = [];
  if (ogVideo && isAllowedMediaCdnUrl(ogVideo)) {
    collected.push({ kind: 'video', url: ogVideo, thumbnailUrl: ogImage && isAllowedMediaCdnUrl(ogImage) ? ogImage : undefined });
  } else if (ogImage && isAllowedMediaCdnUrl(ogImage)) {
    collected.push({ kind: 'image', url: ogImage });
  }
  if (collected.length === 0) return null;

  const media: ExtractedMediaRaw[] = collected.map((item, idx) => ({
    kind: item.kind,
    url: item.url,
    thumbnailUrl: item.thumbnailUrl,
    ext: item.kind === 'video' ? 'mp4' : 'jpg',
    index: idx + 1,
    filename: buildMediaFilename({
      username,
      shortcode,
      caption,
      index: idx + 1,
      total: collected.length,
      ext: item.kind === 'video' ? 'mp4' : 'jpg',
      template,
    }),
  }));

  return { status: 'ok', canonicalUrl, shortcode, postKind: 'post', username, caption, media, source: 'og' };
}

export async function extractThreadsPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const norm = normalizeThreadsUrl(rawUrl);
  if (!norm.ok || !norm.data) {
    return { status: 'invalid_url', canonicalUrl: '', shortcode: '', postKind: 'post', username: '', caption: '', media: [], message: norm.error ?? 'Invalid Threads URL.' };
  }
  const { canonicalUrl, shortcode, owner } = norm.data;
  try {
    const res = await safePlatformFetch(canonicalUrl, isAllowedThreadsHostUrl);
    if (res.status === 200 && res.body) {
      const parsed = parseThreadsHtml(res.body, shortcode, canonicalUrl, owner, options.template ?? 'smart_title');
      if (parsed) return parsed;
    }
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'post', username: '', caption: '', media: [], message: 'Threads returned a JS shell/login wall to Vercel. Open the post in Chrome/Edge/Brave and use the Extension.' };
  } catch (err) {
    return { status: 'unsupported_on_cloud_ip', canonicalUrl, shortcode, postKind: 'post', username: '', caption: '', media: [], message: `Threads fetch failed (${err instanceof Error ? err.message : 'network'}). Try the Extension.` };
  }
}
