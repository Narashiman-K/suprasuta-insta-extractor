// Best-effort pure-JS public Facebook Video & Reel extractor.
// Zero CAPTCHA bypass, zero login-wall evasion, zero eval/DOM execution on server.
// Strictly SSRF-protected with manual redirect validation restricted to Facebook domains.

import { buildMediaFilename, type NamingTemplate } from './filename.js';
import { decodeHtmlEntities, type ExtractedMediaRaw, type ExtractedPostResult } from './instagram.js';
import { isAllowedFacebookHostUrl, isAllowedInstagramCdnUrl, normalizeFacebookUrl } from './urlSafety.js';

const MAX_HTML_BYTES = 3.5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const APP_UA = 'SuprasutaMediaExtractor/20261226.7.1';

function unescapeFbJsonUrl(raw: string): string {
  return decodeHtmlEntities(
    raw
      .replace(/\\\\\//g, '/')
      .replace(/\\\//g, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/\\u0025/gi, '%')
      .replace(/\\u003d/gi, '=')
      .replace(/\\u003f/gi, '?'),
  );
}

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

export function parseFacebookHtml(
  html: string,
  shortcode: string,
  postKind: ExtractedPostResult['postKind'],
  canonicalUrl: string,
  template: NamingTemplate = 'smart_title',
): ExtractedPostResult | null {
  if (!html || html.length > MAX_HTML_BYTES + 1024) return null;

  const ogTitle = getMetaTag(html, 'og:title');
  const ogDesc = getMetaTag(html, 'og:description');
  const ogImage = getMetaTag(html, 'og:image');
  const ogUrl = getMetaTag(html, 'og:url');
  const ogVideo = getMetaTag(html, 'og:video:secure_url') || getMetaTag(html, 'og:video');

  const cleanTitle = ogTitle
    .replace(/\s*\|\s*Facebook\s*$/i, '')
    .replace(/^\s*[\d.,KMBkmb]+\s+views?\s*[·•|]\s*[\d.,KMBkmb]+\s+reactions?\s*\|\s*/i, '')
    .trim();
  const caption = (ogDesc || cleanTitle).replace(/\s*\|\s*Facebook\s*$/i, '').trim().slice(0, 2200);

  let username = 'facebook';
  const pageMatch = /facebook\.com\/([A-Za-z0-9._-]{2,40})\/videos\//i.exec(ogUrl);
  if (pageMatch?.[1]) username = pageMatch[1].slice(0, 32);
  const videoCandidates: string[] = [];

  // Prefer HD native URLs when present in public embedded script payloads
  const jsonKeys = [
    'browser_native_hd_url',
    'playable_url_quality_hd',
    'browser_native_sd_url',
    'playable_url',
    'hd_src',
    'sd_src',
  ];
  for (const key of jsonKeys) {
    const re = new RegExp(`"${key}":"((?:\\\\.|[^"\\\\])+)"`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      if (m[1]) {
        const cleaned = unescapeFbJsonUrl(m[1]);
        if (isAllowedInstagramCdnUrl(cleaned)) {
          videoCandidates.push(cleaned);
          break; // Pick first valid HD/SD candidate per priority key
        }
      }
    }
    if (videoCandidates.length > 0) break;
  }

  if (videoCandidates.length === 0 && ogVideo && isAllowedInstagramCdnUrl(ogVideo)) {
    videoCandidates.push(ogVideo);
  }

  const thumb = ogImage && isAllowedInstagramCdnUrl(ogImage) ? ogImage : undefined;

  if (videoCandidates.length === 0 && !thumb) {
    return null;
  }

  const media: ExtractedMediaRaw[] = [];
  if (videoCandidates[0]) {
    media.push({
      kind: 'video',
      url: videoCandidates[0],
      thumbnailUrl: thumb,
      ext: 'mp4',
      index: 1,
      filename: buildMediaFilename({
        username,
        shortcode,
        caption,
        index: 1,
        total: 1,
        ext: 'mp4',
        template,
      }),
    });
  } else if (thumb) {
    media.push({
      kind: 'image',
      url: thumb,
      ext: 'jpg',
      index: 1,
      filename: buildMediaFilename({
        username,
        shortcode,
        caption,
        index: 1,
        total: 1,
        ext: 'jpg',
        template,
      }),
    });
  }

  return {
    status: 'ok',
    canonicalUrl,
    shortcode,
    postKind,
    username,
    caption,
    media,
    source: videoCandidates.length > 0 ? 'embed' : 'og',
  };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return (await response.text()).slice(0, maxBytes);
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
        throw new Error('Upstream response exceeded maximum allowed size.');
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

async function safeFacebookFetch(startUrl: string): Promise<{ status: number; url: string; html: string }> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAllowedFacebookHostUrl(currentUrl)) {
      throw new Error('Redirect target blocked by SSRF allowlist.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': APP_UA,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return { status: res.status, url: currentUrl, html: '' };
        const nextUrl = new URL(location, currentUrl).toString();
        if (nextUrl.includes('/login')) {
          return { status: 401, url: nextUrl, html: '' };
        }
        currentUrl = nextUrl;
        continue;
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
        return { status: res.status, url: currentUrl, html: '' };
      }
      const html = await readBoundedText(res, MAX_HTML_BYTES);
      return { status: res.status, url: currentUrl, html };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many redirects.');
}

export async function extractFacebookPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const normalized = normalizeFacebookUrl(rawUrl);
  if (!normalized.ok || !normalized.data) {
    return {
      status: 'invalid_url',
      canonicalUrl: '',
      shortcode: '',
      postKind: 'watch',
      username: '',
      caption: '',
      media: [],
      message: normalized.error ?? 'Invalid Facebook URL.',
    };
  }

  const { canonicalUrl, shortcode, kind } = normalized.data;
  const template = options.template ?? 'smart_title';

  try {
    const res = await safeFacebookFetch(canonicalUrl);
    if (res.status === 429) {
      return {
        status: 'rate_limited',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Facebook rate-limited this cloud IP (HTTP 429). Open the video in Chrome/Edge/Brave and use the Suprasūtā Extension.',
      };
    }
    if (res.status === 401 || res.url.includes('/login')) {
      return {
        status: 'login_required',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Facebook requested a login wall from this cloud IP. Open the video in Chrome/Edge/Brave and click "Grab Post Media" in the Suprasūtā Extension.',
      };
    }
    if (res.status === 404) {
      return {
        status: 'not_found',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Facebook video not found, deleted, or private.',
      };
    }
    if (res.status === 200 && res.html) {
      const parsed = parseFacebookHtml(res.html, shortcode, kind, canonicalUrl, template);
      if (parsed) return parsed;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return {
      status: 'unsupported_on_cloud_ip',
      canonicalUrl,
      shortcode,
      postKind: kind,
      username: '',
      caption: '',
      media: [],
      message: `Unable to fetch Facebook video from serverless runtime (${msg}). Try the Chrome/Edge/Brave Extension on the open video tab.`,
    };
  }

  return {
    status: 'unsupported_on_cloud_ip',
    canonicalUrl,
    shortcode,
    postKind: kind,
    username: '',
    caption: '',
    media: [],
    message: 'Facebook did not expose public video metadata to this cloud IP. Open the video in Chrome/Edge/Brave and use the Suprasūtā Extension.',
  };
}
