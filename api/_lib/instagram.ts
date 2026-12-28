// Best-effort pure-JS public Instagram post/carousel/reel extractor.
// Zero CAPTCHA bypass, zero login-wall evasion, zero eval/DOM execution on server.
// Strictly SSRF-protected with manual redirect validation, bounded reads, and timeouts.

import { buildMediaFilename, safeExtension, type NamingTemplate } from './filename.js';
import {
  isAllowedInstagramCdnUrl,
  isAllowedInstagramHostUrl,
  normalizeInstagramUrl,
  type InstagramPostKind,
} from './urlSafety.js';

export type ExtractStatus =
  | 'ok'
  | 'login_required'
  | 'rate_limited'
  | 'not_found'
  | 'invalid_url'
  | 'unsupported_on_cloud_ip'
  | 'error';

export interface ExtractedMediaRaw {
  kind: 'image' | 'video';
  url: string;
  thumbnailUrl?: string;
  ext: string;
  width?: number;
  height?: number;
  index: number;
  filename: string;
}

export interface ExtractedPostResult {
  status: ExtractStatus;
  canonicalUrl: string;
  shortcode: string;
  postKind: InstagramPostKind;
  username: string;
  caption: string;
  timestamp?: string;
  media: ExtractedMediaRaw[];
  source?: 'embed' | 'og';
  message?: string;
}

const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB cap against decompression / giant HTML DoS
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
}

function unescapeJsonUrl(raw: string): string {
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

function inferExtFromUrl(url: string, kind: 'image' | 'video'): string {
  try {
    const path = new URL(url).pathname.toLowerCase();
    const match = kind === 'video' ? /\.(mp4|webm)$/.exec(path) : /\.(jpg|jpeg|png|webp|avif|gif)$/.exec(path);
    if (match?.[1]) return safeExtension(match[1]);
  } catch {
    // ignore
  }
  return kind === 'video' ? 'mp4' : 'jpg';
}

function dedupeMedia(items: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string; width?: number; height?: number }>): Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string; width?: number; height?: number }> {
  const seen = new Set<string>();
  const out: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string; width?: number; height?: number }> = [];
  for (const item of items) {
    if (!isAllowedInstagramCdnUrl(item.url)) continue;
    // Reject static app asset hosts (JS/CSS bundles) — only keep actual media CDN hosts
    try {
      const host = new URL(item.url).hostname.toLowerCase();
      if (host === 'static.cdninstagram.com' || host.startsWith('static.')) continue;
    } catch {
      continue;
    }
    // Deduplicate by URL path ignoring ephemeral query signatures when possible
    let key = item.url;
    try {
      const u = new URL(item.url);
      key = `${item.kind}:${u.hostname}${u.pathname}`;
    } catch {
      // keep full string
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...item,
      thumbnailUrl: item.thumbnailUrl && isAllowedInstagramCdnUrl(item.thumbnailUrl) ? item.thumbnailUrl : undefined,
    });
  }
  return out;
}

function stripTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
}

/**
 * Parses Instagram public embed HTML (e.g. /p/CODE/embed/captioned/) for single image,
 * multi-image/video carousels, video URLs, username, and caption.
 */
export function parseEmbedHtml(
  html: string,
  shortcode: string,
  postKind: InstagramPostKind,
  template: NamingTemplate = 'user_code_index',
): ExtractedPostResult | null {
  if (!html || html.length > MAX_HTML_BYTES + 1024) return null;

  const canonicalUrl = `https://www.instagram.com/${postKind}/${shortcode}/`;
  let username = '';
  let caption = '';
  let timestamp: string | undefined;
  const collected: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string; width?: number; height?: number }> = [];

  // Strategy 1: Parse embedded `contextJSON` payload if present (carousels + videos!)
  const contextMatch = /"contextJSON":"((?:\\.|[^"\\])*)"/.exec(html);
  if (contextMatch?.[1]) {
    try {
      const unescaped = JSON.parse(`"${contextMatch[1]}"`) as string;
      const parsed = JSON.parse(unescaped) as Record<string, unknown>;
      const context = (parsed.context ?? parsed) as Record<string, unknown>;
      const media = (context.media ?? parsed.gql_data ?? null) as Record<string, unknown> | null;
      const shortcodeMedia = (media?.shortcode_media ?? media) as Record<string, unknown> | null;

      if (shortcodeMedia && typeof shortcodeMedia === 'object') {
        const owner = shortcodeMedia.owner as Record<string, unknown> | undefined;
        if (typeof owner?.username === 'string') username = owner.username.slice(0, 40);

        const captionEdges = ((shortcodeMedia.edge_media_to_caption as Record<string, unknown> | undefined)?.edges ?? []) as Array<Record<string, unknown>>;
        const firstCaptionNode = captionEdges[0]?.node as Record<string, unknown> | undefined;
        if (typeof firstCaptionNode?.text === 'string') {
          caption = firstCaptionNode.text.slice(0, 2200);
        }

        if (typeof shortcodeMedia.taken_at_timestamp === 'number') {
          timestamp = new Date(shortcodeMedia.taken_at_timestamp * 1000).toISOString();
        }

        const sidecarEdges = ((shortcodeMedia.edge_sidecar_to_children as Record<string, unknown> | undefined)?.edges ?? []) as Array<Record<string, unknown>>;
        if (sidecarEdges.length > 0) {
          for (const edge of sidecarEdges.slice(0, 30)) {
            const node = edge.node as Record<string, unknown> | undefined;
            if (!node) continue;
            const isVideo = Boolean(node.is_video);
            const vUrl = typeof node.video_url === 'string' ? node.video_url : '';
            const dUrl = typeof node.display_url === 'string' ? node.display_url : '';
            const dims = node.dimensions as Record<string, unknown> | undefined;
            if (isVideo && vUrl) {
              collected.push({
                kind: 'video',
                url: vUrl,
                thumbnailUrl: dUrl || undefined,
                width: typeof dims?.width === 'number' ? dims.width : undefined,
                height: typeof dims?.height === 'number' ? dims.height : undefined,
              });
            } else if (dUrl) {
              collected.push({
                kind: 'image',
                url: dUrl,
                width: typeof dims?.width === 'number' ? dims.width : undefined,
                height: typeof dims?.height === 'number' ? dims.height : undefined,
              });
            }
          }
        } else {
          const isVideo = Boolean(shortcodeMedia.is_video);
          const vUrl = typeof shortcodeMedia.video_url === 'string' ? shortcodeMedia.video_url : '';
          const dUrl = typeof shortcodeMedia.display_url === 'string' ? shortcodeMedia.display_url : '';
          const dims = shortcodeMedia.dimensions as Record<string, unknown> | undefined;
          if (isVideo && vUrl) {
            collected.push({
              kind: 'video',
              url: vUrl,
              thumbnailUrl: dUrl || undefined,
              width: typeof dims?.width === 'number' ? dims.width : undefined,
              height: typeof dims?.height === 'number' ? dims.height : undefined,
            });
          } else if (dUrl) {
            collected.push({
              kind: 'image',
              url: dUrl,
              width: typeof dims?.width === 'number' ? dims.width : undefined,
              height: typeof dims?.height === 'number' ? dims.height : undefined,
            });
          }
        }
      }
    } catch {
      // Fall through to HTML marker parsing
    }
  }

  // Strategy 2: Parse embed DOM markup fallback (EmbeddedMediaImage, video tags, UsernameText, Caption)
  if (!username) {
    const uMatch = /class="UsernameText"[^>]*>([^<]+)</i.exec(html);
    if (uMatch?.[1]) username = stripTags(uMatch[1]).slice(0, 40);
  }
  if (!caption) {
    const cMatch = /<div[^>]*class="Caption"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
    if (cMatch?.[1]) {
      caption = stripTags(cMatch[1]).slice(0, 2200);
    }
  }

  if (collected.length === 0) {
    // Video URLs in embedded script JSON
    const vidRegex = /"video_url":"((?:\\.|[^"\\])+)"/g;
    let vm: RegExpExecArray | null;
    while ((vm = vidRegex.exec(html)) !== null) {
      if (vm[1]) collected.push({ kind: 'video', url: unescapeJsonUrl(vm[1]) });
    }

    // EmbeddedMediaImage src
    const imgRegex = /<img[^>]*class="[^"]*EmbeddedMediaImage[^"]*"[^>]*src="([^"]+)"/gi;
    let im: RegExpExecArray | null;
    while ((im = imgRegex.exec(html)) !== null) {
      if (im[1]) collected.push({ kind: 'image', url: decodeHtmlEntities(im[1]) });
    }

    // display_url fallback in embedded scripts
    if (collected.length === 0) {
      const dispRegex = /"display_url":"((?:\\.|[^"\\])+)"/g;
      let dm: RegExpExecArray | null;
      while ((dm = dispRegex.exec(html)) !== null) {
        if (dm[1]) collected.push({ kind: 'image', url: unescapeJsonUrl(dm[1]) });
      }
    }
  }

  const deduped = dedupeMedia(collected);
  if (deduped.length === 0) return null;

  const finalUser = username || 'instagram';
  const media: ExtractedMediaRaw[] = deduped.map((item, idx) => {
    const ext = inferExtFromUrl(item.url, item.kind);
    return {
      kind: item.kind,
      url: item.url,
      thumbnailUrl: item.thumbnailUrl,
      width: item.width,
      height: item.height,
      ext,
      index: idx + 1,
      filename: buildMediaFilename({
        username: finalUser,
        shortcode,
        caption,
        index: idx + 1,
        total: deduped.length,
        ext,
        template,
        dateIso: timestamp,
      }),
    };
  });

  return {
    status: 'ok',
    canonicalUrl,
    shortcode,
    postKind,
    username: finalUser,
    caption,
    timestamp,
    media,
    source: 'embed',
  };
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

/**
 * Fallback parser for OpenGraph metadata on public post pages.
 */
export function parseOgMetadataHtml(
  html: string,
  shortcode: string,
  postKind: InstagramPostKind,
  template: NamingTemplate = 'user_code_index',
): ExtractedPostResult | null {
  if (!html || html.length > MAX_HTML_BYTES + 1024) return null;

  const canonicalUrl = `https://www.instagram.com/${postKind}/${shortcode}/`;
  const ogVideo = getMetaTag(html, 'og:video') || getMetaTag(html, 'og:video:secure_url');
  const ogImage = getMetaTag(html, 'og:image');
  const ogTitle = getMetaTag(html, 'og:title');
  const ogDesc = getMetaTag(html, 'og:description');

  const collected: Array<{ kind: 'image' | 'video'; url: string; thumbnailUrl?: string }> = [];
  if (ogVideo) collected.push({ kind: 'video', url: ogVideo, thumbnailUrl: ogImage || undefined });
  else if (ogImage) collected.push({ kind: 'image', url: ogImage });

  const deduped = dedupeMedia(collected);
  if (deduped.length === 0) return null;

  // Attempt to pull username from "@handle" or "Name (@handle)" in og:title/description
  let username = 'instagram';
  const handleMatch = /\(@([A-Za-z0-9._]{1,30})\)/.exec(`${ogTitle} ${ogDesc}`) ?? /@([A-Za-z0-9._]{1,30})/.exec(ogTitle);
  if (handleMatch?.[1]) username = handleMatch[1];

  const caption = ogDesc.slice(0, 2200);
  const media: ExtractedMediaRaw[] = deduped.map((item, idx) => {
    const ext = inferExtFromUrl(item.url, item.kind);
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
        total: deduped.length,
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
    source: 'og',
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

async function safeInstagramFetch(startUrl: string): Promise<{ status: number; url: string; html: string }> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAllowedInstagramHostUrl(currentUrl)) {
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
          'User-Agent': DESKTOP_UA,
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return { status: res.status, url: currentUrl, html: '' };
        const nextUrl = new URL(location, currentUrl).toString();
        if (nextUrl.includes('/accounts/login')) {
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

export async function extractInstagramPost(
  rawUrl: string,
  options: { template?: NamingTemplate } = {},
): Promise<ExtractedPostResult> {
  const normalized = normalizeInstagramUrl(rawUrl);
  if (!normalized.ok || !normalized.data) {
    return {
      status: 'invalid_url',
      canonicalUrl: '',
      shortcode: '',
      postKind: 'p',
      username: '',
      caption: '',
      media: [],
      message: normalized.error ?? 'Invalid Instagram URL.',
    };
  }

  const { canonicalUrl, shortcode, kind } = normalized.data;
  const template = options.template ?? 'user_code_index';

  // 1) Try public embed/captioned endpoint first (works best without login wall & exposes carousels)
  const embedUrl = `https://www.instagram.com/${kind}/${shortcode}/embed/captioned/`;
  try {
    const embedRes = await safeInstagramFetch(embedUrl);
    if (embedRes.status === 429) {
      return {
        status: 'rate_limited',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Instagram rate-limited this server IP (HTTP 429). Wait a moment or use the Chrome/Edge/Brave Extension directly on the open post tab.',
      };
    }
    if (embedRes.status === 404) {
      return {
        status: 'not_found',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Post not found, deleted, or private.',
      };
    }
    if (embedRes.status === 200 && embedRes.html) {
      const parsed = parseEmbedHtml(embedRes.html, shortcode, kind, template);
      if (parsed && parsed.media.length > 0) return parsed;
    }
  } catch {
    // Continue to OG fallback
  }

  // 2) Try OpenGraph metadata on the canonical post page
  try {
    const pageRes = await safeInstagramFetch(canonicalUrl);
    if (pageRes.status === 429) {
      return {
        status: 'rate_limited',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Instagram rate-limited this server IP (HTTP 429). Use the Browser Extension directly on the open post tab.',
      };
    }
    if (pageRes.status === 401 || pageRes.url.includes('/accounts/login')) {
      return {
        status: 'login_required',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Instagram requested a login wall from this cloud IP. Open the post in Chrome/Edge/Brave and click "Grab Active Post" in the Suprasūtā Extension.',
      };
    }
    if (pageRes.status === 404) {
      return {
        status: 'not_found',
        canonicalUrl,
        shortcode,
        postKind: kind,
        username: '',
        caption: '',
        media: [],
        message: 'Post not found or unavailable.',
      };
    }
    if (pageRes.status === 200 && pageRes.html) {
      const parsed = parseOgMetadataHtml(pageRes.html, shortcode, kind, template);
      if (parsed && parsed.media.length > 0) {
        const hasVideo = parsed.media.some((m) => m.kind === 'video');
        // Never pretend a Reel's static poster thumbnail JPEG is the actual MP4 video!
        if ((kind === 'reel' || kind === 'tv') && !hasVideo) {
          return {
            status: 'unsupported_on_cloud_ip',
            canonicalUrl,
            shortcode,
            postKind: kind,
            username: parsed.username,
            caption: parsed.caption,
            media: [],
            message:
              'Instagram withheld the MP4 video stream for this Reel from the cloud server (it only exposed the poster thumbnail JPEG). Use the Chrome/Edge/Brave Extension on the open Reel tab, or run the yt-dlp command below on your computer to download the real MP4.',
          };
        }
        return parsed;
      }

      if (pageRes.html.includes('login_page') || pageRes.html.includes('/accounts/login')) {
        return {
          status: 'login_required',
          canonicalUrl,
          shortcode,
          postKind: kind,
          username: '',
          caption: '',
          media: [],
          message: 'Instagram returned a login wall to the serverless IP. Use the companion Browser Extension on the open Instagram tab.',
        };
      }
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
      message: `Unable to fetch directly from serverless runtime (${msg}). Try the Chrome/Edge/Brave Extension on the open post tab.`,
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
    message: 'Instagram did not expose public media metadata to the cloud IP. Use the companion Browser Extension on the open post tab for reliable extraction.',
  };
}
