// Strict URL normalization, tracking-parameter stripping, and SSRF defense-in-depth
// Supports Instagram, Facebook, X (Twitter), and LinkedIn

const INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
  'www.instagr.am',
]);

const FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'fb.watch',
  'www.fb.watch',
]);

const X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'mobile.x.com',
]);

const LINKEDIN_HOSTS = new Set([
  'linkedin.com',
  'www.linkedin.com',
  'lnkd.in',
]);

const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{5,32}$/;
const IG_PATH_REGEX = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
const FB_ID_REGEX = /^[A-Za-z0-9._-]{4,64}$/;
const X_STATUS_REGEX = /^\/(?:i\/web|[A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/|$)/i;
const LI_POST_REGEX = /^\/posts\/([A-Za-z0-9._%-]{6,120})(?:\/|$)/i;
const LI_FEED_REGEX = /^\/feed\/update\/(urn:li:(?:activity|share|ugcPost):(\d{5,30}))(?:\/|$)/i;
const LI_SHORT_REGEX = /^\/([A-Za-z0-9_-]{4,24})(?:\/|$)/;

export type MediaPlatform = 'instagram' | 'facebook' | 'x' | 'linkedin';
export type InstagramPostKind = 'p' | 'reel' | 'tv' | 'video' | 'watch' | 'share' | 'status' | 'post';

export interface NormalizedInstagramUrl {
  platform: MediaPlatform;
  original: string;
  canonicalUrl: string;
  shortcode: string;
  kind: InstagramPostKind;
  strippedParams: string[];
}

export interface UrlValidationResult {
  ok: boolean;
  data?: NormalizedInstagramUrl;
  error?: string;
}

/**
 * Blocks loopback, RFC1918 private networks, link-local / cloud metadata (169.254.169.254),
 * CGNAT, multicast, IPv6 private/loopback, IPv4-mapped IPv6, and obfuscated numeric IPs.
 */
export function isBlockedIpOrHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').trim();
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
  }

  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) return true;

  const ipv4Parts = host.split('.');
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
    if (ipv4Parts.some((p) => p.length > 1 && p.startsWith('0'))) return true;
    const nums = ipv4Parts.map(Number);
    const [a = -1, b = -1] = nums;
    if (nums.some((n) => n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  if (host.includes(':')) {
    if (host === '::' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
    if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
      return true;
    }
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff')) return true;
    if (host.startsWith('::ffff:')) {
      if (isBlockedIpOrHost(host.slice('::ffff:'.length))) return true;
    }
  }

  return false;
}

function precheckUrl(raw: string): { ok: boolean; parsed?: URL; trimmed?: string; error?: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'URL must be a string.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Empty URL.' };
  if (trimmed.length > 2048) return { ok: false, error: 'URL exceeds maximum length (2048 chars).' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only HTTPS URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs containing embedded credentials are blocked.' };
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    return { ok: false, error: 'Non-standard ports are blocked.' };
  }
  if (isBlockedIpOrHost(parsed.hostname.toLowerCase())) {
    return { ok: false, error: 'Blocked host.' };
  }
  return { ok: true, parsed, trimmed };
}

export function normalizeInstagramUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };

  const host = pre.parsed.hostname.toLowerCase();
  if (!INSTAGRAM_HOSTS.has(host)) {
    return { ok: false, error: 'Only instagram.com and instagr.am post/reel URLs are supported.' };
  }

  const match = IG_PATH_REGEX.exec(pre.parsed.pathname);
  if (!match) {
    return { ok: false, error: 'URL must point to a post (/p/), reel (/reel/), or video (/tv/).' };
  }

  const rawKind = (match[1] ?? 'p').toLowerCase();
  const shortcode = match[2] ?? '';
  if (!SHORTCODE_REGEX.test(shortcode)) {
    return { ok: false, error: 'Invalid Instagram shortcode.' };
  }

  const kind: InstagramPostKind = rawKind === 'reels' || rawKind === 'reel' ? 'reel' : rawKind === 'tv' ? 'tv' : 'p';
  return {
    ok: true,
    data: {
      platform: 'instagram',
      original: pre.trimmed,
      canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
      shortcode,
      kind,
      strippedParams: [...pre.parsed.searchParams.keys()],
    },
  };
}

export function normalizeFacebookUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };

  const host = pre.parsed.hostname.toLowerCase();
  if (!FACEBOOK_HOSTS.has(host)) {
    return { ok: false, error: 'Only facebook.com and fb.watch video/reel URLs are supported.' };
  }

  const path = pre.parsed.pathname;
  const allParams = [...pre.parsed.searchParams.keys()];

  if (host === 'fb.watch' || host === 'www.fb.watch') {
    const slugMatch = /^\/([A-Za-z0-9_-]{4,40})(?:\/|$)/.exec(path);
    if (!slugMatch?.[1]) return { ok: false, error: 'Invalid fb.watch link.' };
    return {
      ok: true,
      data: {
        platform: 'facebook',
        original: pre.trimmed,
        canonicalUrl: `https://fb.watch/${slugMatch[1]}/`,
        shortcode: slugMatch[1],
        kind: 'watch',
        strippedParams: allParams,
      },
    };
  }

  if (/^\/watch\/?$/i.test(path)) {
    const vid = pre.parsed.searchParams.get('v') ?? '';
    if (!/^\d{5,32}$/.test(vid)) return { ok: false, error: 'Facebook watch URL requires a numeric video ID (?v=...).' };
    return {
      ok: true,
      data: {
        platform: 'facebook',
        original: pre.trimmed,
        canonicalUrl: `https://www.facebook.com/watch/?v=${vid}`,
        shortcode: vid,
        kind: 'watch',
        strippedParams: allParams.filter((k) => k !== 'v'),
      },
    };
  }

  const reelMatch = /^\/reel\/([A-Za-z0-9_-]{5,40})(?:\/|$)/i.exec(path);
  if (reelMatch?.[1]) {
    return {
      ok: true,
      data: {
        platform: 'facebook',
        original: pre.trimmed,
        canonicalUrl: `https://www.facebook.com/reel/${reelMatch[1]}/`,
        shortcode: reelMatch[1],
        kind: 'reel',
        strippedParams: allParams,
      },
    };
  }

  const vidMatch = /^\/(?:[A-Za-z0-9._-]{1,64}\/)?videos\/(?:[A-Za-z0-9._-]{1,64}\/)?(\d{5,32})(?:\/|$)/i.exec(path);
  if (vidMatch?.[1]) {
    return {
      ok: true,
      data: {
        platform: 'facebook',
        original: pre.trimmed,
        canonicalUrl: `https://www.facebook.com/watch/?v=${vidMatch[1]}`,
        shortcode: vidMatch[1],
        kind: 'video',
        strippedParams: allParams,
      },
    };
  }

  const shareMatch = /^\/share\/(r|v)\/([A-Za-z0-9_-]{4,48})(?:\/|$)/i.exec(path);
  if (shareMatch?.[1] && shareMatch[2] && FB_ID_REGEX.test(shareMatch[2])) {
    return {
      ok: true,
      data: {
        platform: 'facebook',
        original: pre.trimmed,
        canonicalUrl: `https://www.facebook.com/share/${shareMatch[1].toLowerCase()}/${shareMatch[2]}/`,
        shortcode: shareMatch[2],
        kind: 'share',
        strippedParams: allParams,
      },
    };
  }

  return { ok: false, error: 'URL must point to a Facebook Reel (/reel/), Watch (/watch/?v=), Video (/videos/), or Share link.' };
}

export function normalizeXUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };

  const host = pre.parsed.hostname.toLowerCase();
  if (!X_HOSTS.has(host)) {
    return { ok: false, error: 'Only x.com and twitter.com status links are supported.' };
  }

  const match = X_STATUS_REGEX.exec(pre.parsed.pathname);
  if (!match?.[1]) {
    return { ok: false, error: 'X link must point to a post (/username/status/<id>).' };
  }
  const id = match[1];
  return {
    ok: true,
    data: {
      platform: 'x',
      original: pre.trimmed,
      canonicalUrl: `https://x.com/i/status/${id}`,
      shortcode: id,
      kind: 'status',
      strippedParams: [...pre.parsed.searchParams.keys()],
    },
  };
}

export function normalizeLinkedInUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };

  const host = pre.parsed.hostname.toLowerCase();
  if (!LINKEDIN_HOSTS.has(host)) {
    return { ok: false, error: 'Only linkedin.com and lnkd.in post links are supported.' };
  }

  const path = pre.parsed.pathname;
  const allParams = [...pre.parsed.searchParams.keys()];

  if (host === 'lnkd.in') {
    const sm = LI_SHORT_REGEX.exec(path);
    if (!sm?.[1]) return { ok: false, error: 'Invalid lnkd.in link.' };
    return {
      ok: true,
      data: {
        platform: 'linkedin',
        original: pre.trimmed,
        canonicalUrl: `https://lnkd.in/${sm[1]}`,
        shortcode: sm[1],
        kind: 'share',
        strippedParams: allParams,
      },
    };
  }

  const feedMatch = LI_FEED_REGEX.exec(path);
  if (feedMatch?.[1] && feedMatch[2]) {
    return {
      ok: true,
      data: {
        platform: 'linkedin',
        original: pre.trimmed,
        canonicalUrl: `https://www.linkedin.com/feed/update/${feedMatch[1]}/`,
        shortcode: feedMatch[2],
        kind: 'post',
        strippedParams: allParams,
      },
    };
  }

  const postMatch = LI_POST_REGEX.exec(path);
  if (postMatch?.[1]) {
    const slug = postMatch[1];
    const idTail = /(?:activity|share|ugcPost)-(\d{5,30})/i.exec(slug)?.[1] ?? slug.slice(-24).replace(/[^a-zA-Z0-9_-]/g, '');
    return {
      ok: true,
      data: {
        platform: 'linkedin',
        original: pre.trimmed,
        canonicalUrl: `https://www.linkedin.com/posts/${slug}`,
        shortcode: idTail || slug.slice(0, 24),
        kind: 'post',
        strippedParams: allParams,
      },
    };
  }

  return { ok: false, error: 'LinkedIn link must point to a post (/posts/... or /feed/update/urn:li:...).' };
}

export function normalizeMediaUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed) return { ok: false, error: pre.error };
  const host = pre.parsed.hostname.toLowerCase();
  if (INSTAGRAM_HOSTS.has(host)) return normalizeInstagramUrl(raw);
  if (FACEBOOK_HOSTS.has(host)) return normalizeFacebookUrl(raw);
  if (X_HOSTS.has(host)) return normalizeXUrl(raw);
  if (LINKEDIN_HOSTS.has(host)) return normalizeLinkedInUrl(raw);
  return { ok: false, error: 'Supported platforms: Instagram, Facebook, X (Twitter), and LinkedIn.' };
}

/**
 * Strictly validates that an extracted media URL belongs to an allowlisted platform CDN over HTTPS.
 * Prevents SSRF / open-proxy abuse if upstream markup is spoofed or tampered with.
 */
export function isAllowedInstagramCdnUrl(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (isBlockedIpOrHost(host)) return false;
  if (host === 'static.cdninstagram.com' || host.startsWith('static.')) return false;

  return (
    host === 'cdninstagram.com' ||
    host.endsWith('.cdninstagram.com') ||
    host === 'fbcdn.net' ||
    host.endsWith('.fbcdn.net') ||
    host === 'pbs.twimg.com' ||
    host === 'video.twimg.com' ||
    host === 'media.licdn.com' ||
    host === 'dms.licdn.com'
  );
}

export const isAllowedMediaCdnUrl = isAllowedInstagramCdnUrl;

export function isAllowedInstagramHostUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    return !isBlockedIpOrHost(host) && INSTAGRAM_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function isAllowedFacebookHostUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    return !isBlockedIpOrHost(host) && FACEBOOK_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function isAllowedXHostUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    return !isBlockedIpOrHost(host) && (X_HOSTS.has(host) || host === 'cdn.syndication.twimg.com');
  } catch {
    return false;
  }
}

export function isAllowedLinkedInHostUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    return !isBlockedIpOrHost(host) && LINKEDIN_HOSTS.has(host);
  } catch {
    return false;
  }
}

export interface BatchExtractionResult {
  unique: NormalizedInstagramUrl[];
  duplicatesRemoved: number;
  rejected: Array<{ input: string; error: string }>;
}

export function extractMediaUrlsFromText(text: string, maxUrls = 100): BatchExtractionResult {
  const safeText = typeof text === 'string' ? text.slice(0, 200_000) : '';
  const urlCandidates = safeText.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];

  const bareMatches = safeText
    .split(/[\s,;]+/)
    .filter((token) =>
      /^(www\.|m\.|web\.|mobile\.)?(instagram\.com|instagr\.am|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in)\//i.test(
        token,
      ),
    )
    .map((token) => `https://${token}`);

  const candidates = [...urlCandidates, ...bareMatches];
  const seen = new Set<string>();
  const unique: NormalizedInstagramUrl[] = [];
  const rejected: Array<{ input: string; error: string }> = [];
  let duplicatesRemoved = 0;

  for (const candidate of candidates) {
    const cleaned = candidate.replace(/[),.;!?]+$/, '');
    const res = normalizeMediaUrl(cleaned);
    if (!res.ok || !res.data) {
      rejected.push({ input: cleaned.slice(0, 120), error: res.error ?? 'Invalid URL' });
      continue;
    }
    const dedupeKey = `${res.data.platform}:${res.data.shortcode}`;
    if (seen.has(dedupeKey)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(dedupeKey);
    unique.push(res.data);
    if (unique.length >= maxUrls) break;
  }

  return { unique, duplicatesRemoved, rejected };
}

export const extractInstagramUrlsFromText = extractMediaUrlsFromText;
