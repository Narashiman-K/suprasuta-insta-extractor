// Best-effort pure-JS public LinkedIn post media extractor.
// Zero authwall bypass, zero cookies, zero eval.
// Strictly SSRF-protected with manual redirect validation restricted to LinkedIn hosts
// and media CDN hosts media.licdn.com / dms.licdn.com.

import { buildMediaFilename, type NamingTemplate } from './filename.js';
import { decodeHtmlEntities, type ExtractedMediaRaw, type ExtractedPostResult } from './instagram.js';
import { isAllowedLinkedInHostUrl, isAllowedMediaCdnUrl, normalizeLinkedInUrl } from './urlSafety.js';

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const APP_UA = 'SuprasutaMediaExtractor/20261229.7.5 (+https://extract.suprasuta.in)';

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

export function parseLinkedInHtml(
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
  const ogVideo = getMetaTag(html, 'og:video:secure_url') || getMetaTag(html, 'og:video');

  const caption = (ogDesc || ogTitle || '')
    .replace(/\s*\|\s*(?:[\d,.]+\s+comments?\s+on\s+)?LinkedIn\s*$/i, '')
    .trim()
    .slice(0, 2200);
  let username = 'linkedin';
  const authorMatch = /^([A-Za-z0-9 ._-]{2,40})\s+on\s+LinkedIn/i.exec(ogTitle);
  if (authorMatch?.[1]) {
    username = authorMatch[1].trim().replace(/\s+/g, '_').slice(0, 32);
  } else {
    const titleParts = ogTitle.split('|').map((p) => p.trim()).filter(Boolean);
    if (titleParts.length >= 2) {
      const candidate = titleParts[titleParts.length - 1]?.match(/^\d[\d,.]*\s+comments?$/i)
        ? titleParts[titleParts.length - 2]
        : titleParts[titleParts.length - 1];
      if (candidate && !/^linkedin$/i.test(candidate)) {
        username = candidate.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'linkedin';
      }
    }
  }

  const collected: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string }> = [];
  const seen = new Set<string>();

  const add = (kind: 'image' | 'video', rawUrl: string, thumbnailUrl?: string) => {
    const clean = decodeHtmlEntities(rawUrl.replace(/\\\//g, '/').replace(/\\u0026/gi, '&'));
    if (!isAllowedMediaCdnUrl(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    collected.push({
      kind,
      url: clean,
      thumbnailUrl: thumbnailUrl && isAllowedMediaCdnUrl(thumbnailUrl) ? thumbnailUrl : undefined,
    });
  };

  if (ogVideo) add('video', ogVideo, ogImage || undefined);

  // Extract JSON-LD / embedded contentUrl videos if present
  const contentUrlRe = /"contentUrl"\s*:\s*"(https?:[^"]+dms\.licdn\.com[^"]+)"/gi;
  let cm: RegExpExecArray | null;
  while ((cm = contentUrlRe.exec(html)) !== null) {
    if (cm[1]) {
      const lower = cm[1].toLowerCase();
      add(lower.includes('mp4') || lower.includes('video') ? 'video' : 'image', cm[1], ogImage || undefined);
    }
  }

  // Fallback to og:image (ignoring generic LinkedIn logo placeholder)
  if (collected.length === 0 && ogImage && !/static\.licdn\.com|linkedin-bug|og-default/i.test(ogImage)) {
    add('image', ogImage);
  }

  if (collected.length === 0) return null;

  const media: ExtractedMediaRaw[] = collected.slice(0, 12).map((item, idx) => {
    const ext = item.kind === 'video' ? 'mp4' : 'jpg';
    return {
      kind: item.kind,
      url: item.url,
      thumbnailUrl: item.thumbnailUrl,
      ext,
      index: idx + 1,
      filename: buildMediaFilename({
        username,
        shortcode,
        caption,
        index: idx + 1,
        total: Math.min(collected.length, 12),
        ext,
        template,
      }),
    };
  });

  return {
    status: 'ok',
    canonicalUrl,
    shortcode,
    postKind,
    username,
    caption,
    media,
    source: ogVideo ? 'embed' : 'og',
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

async function safeLinkedInFetch(startUrl: string): Promise<{ status: number; url: string; html: string }> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAllowedLinkedInHostUrl(currentUrl)) {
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
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return { status: res.status, url: currentUrl, html: '' };
        const nextUrl = new URL(location, currentUrl).toString();
        if (nextUrl.includes('/authwall') || nextUrl.includes('/login')) {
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

export async function extractLinkedInPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const normalized = normalizeLinkedInUrl(rawUrl);
  if (!normalized.ok || !normalized.data) {
    return {
      status: 'invalid_url',
      canonicalUrl: '',
      shortcode: '',
      postKind: 'post',
      username: '',
      caption: '',
      media: [],
      message: normalized.error ?? 'Invalid LinkedIn URL.',
    };
  }

  const { canonicalUrl, shortcode, kind } = normalized.data;
  const template = options.template ?? 'smart_title';

  try {
    const res = await safeLinkedInFetch(canonicalUrl);
    if (res.status === 429) {
      return {
        status: 'rate_limited',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'LinkedIn rate-limited this cloud IP (HTTP 429). Open the post in Chrome/Edge/Brave and use the Suprasūtā Extension.',
      };
    }
    if (res.status === 401 || res.status === 999 || res.url.includes('/authwall')) {
      return {
        status: 'login_required',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'LinkedIn showed an authwall to this cloud IP. Open the post in Chrome/Edge/Brave and click "Grab Post Media" in the Suprasūtā Extension.',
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
        message: 'LinkedIn post not found or private.',
      };
    }
    if (res.status === 200 && res.html) {
      const resolvedNorm = res.url && res.url !== canonicalUrl ? normalizeLinkedInUrl(res.url) : null;
      const finalUrl = resolvedNorm?.ok && resolvedNorm.data ? resolvedNorm.data.canonicalUrl : canonicalUrl;
      const finalCode = resolvedNorm?.ok && resolvedNorm.data ? resolvedNorm.data.shortcode : shortcode;
      const parsed = parseLinkedInHtml(res.html, finalCode, kind, finalUrl, template);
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
      message: `Unable to fetch LinkedIn post from serverless runtime (${msg}). Try the Chrome/Edge/Brave Extension on the open post tab.`,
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
    message: 'LinkedIn did not expose public media metadata to this cloud IP. Open the post in Chrome/Edge/Brave and use the Suprasūtā Extension.',
  };
}
