// Strict URL normalization, tracking-parameter stripping, and SSRF defense-in-depth
// Supports 8 platforms: Instagram, Facebook, X, LinkedIn, Bluesky, Reddit, Pinterest, Threads

const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am']);
const FACEBOOK_HOSTS = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.watch', 'www.fb.watch']);
const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'mobile.x.com']);
const LINKEDIN_HOSTS = new Set(['linkedin.com', 'www.linkedin.com', 'lnkd.in']);
const BLUESKY_HOSTS = new Set(['bsky.app', 'www.bsky.app']);
const REDDIT_HOSTS = new Set(['reddit.com', 'www.reddit.com', 'old.reddit.com', 'np.reddit.com', 'redd.it']);
const PINTEREST_HOSTS = new Set(['pinterest.com', 'www.pinterest.com', 'in.pinterest.com', 'pin.it']);
const THREADS_HOSTS = new Set(['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com']);
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);

const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{5,32}$/;
const IG_PATH_REGEX = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
const FB_ID_REGEX = /^[A-Za-z0-9._-]{4,64}$/;
const X_STATUS_REGEX = /^\/(?:i\/web|[A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/|$)/i;
const LI_POST_REGEX = /^\/posts\/([A-Za-z0-9._%-]{6,120})(?:\/|$)/i;
const LI_FEED_REGEX = /^\/feed\/update\/(urn:li:(?:activity|share|ugcPost):(\d{5,30}))(?:\/|$)/i;
const LI_SHORT_REGEX = /^\/(?:(p|e)\/)?([A-Za-z0-9_-]{4,24})(?:\/|$)/i;
const BSKY_POST_REGEX = /^\/profile\/([A-Za-z0-9.:_-]{3,80})\/post\/([A-Za-z0-9]{8,24})(?:\/|$)/i;
const REDDIT_POST_REGEX = /^\/r\/([A-Za-z0-9_]{2,32})\/comments\/([A-Za-z0-9]{5,12})(?:\/|$)/i;
const REDDIT_SHORT_REGEX = /^\/([A-Za-z0-9]{5,12})(?:\/|$)/i;
const PIN_REGEX = /^\/pin\/(?:[^/]*--)?(\d{6,25})(?:\/|$)/i;
const PIN_SHORT_REGEX = /^\/([A-Za-z0-9_-]{4,24})(?:\/|$)/;
const THREADS_REGEX = /^\/(?:@([A-Za-z0-9._]{1,32})\/)?(?:t|post)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
const YT_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

export type MediaPlatform =
  | 'instagram'
  | 'facebook'
  | 'x'
  | 'linkedin'
  | 'bluesky'
  | 'reddit'
  | 'pinterest'
  | 'threads'
  | 'youtube';

export type InstagramPostKind = 'p' | 'reel' | 'tv' | 'video' | 'watch' | 'share' | 'status' | 'post' | 'pin';

export interface NormalizedInstagramUrl {
  platform: MediaPlatform;
  original: string;
  canonicalUrl: string;
  shortcode: string;
  kind: InstagramPostKind;
  strippedParams: string[];
  /** Extra identifier (e.g., Bluesky handle/DID or Reddit subreddit) */
  owner?: string;
}

export interface UrlValidationResult {
  ok: boolean;
  data?: NormalizedInstagramUrl;
  error?: string;
}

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
    if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff')) return true;
    if (host.startsWith('::ffff:') && isBlockedIpOrHost(host.slice('::ffff:'.length))) return true;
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
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false, error: 'Only HTTPS URLs are allowed.' };
  if (parsed.username || parsed.password) return { ok: false, error: 'URLs containing embedded credentials are blocked.' };
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') return { ok: false, error: 'Non-standard ports are blocked.' };
  if (isBlockedIpOrHost(parsed.hostname.toLowerCase())) return { ok: false, error: 'Blocked host.' };
  return { ok: true, parsed, trimmed };
}

export function normalizeInstagramUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  if (!INSTAGRAM_HOSTS.has(pre.parsed.hostname.toLowerCase())) return { ok: false, error: 'Only instagram.com and instagr.am URLs are supported.' };
  const match = IG_PATH_REGEX.exec(pre.parsed.pathname);
  if (!match) return { ok: false, error: 'URL must point to a post (/p/), reel (/reel/), or video (/tv/).' };
  const rawKind = (match[1] ?? 'p').toLowerCase();
  const shortcode = match[2] ?? '';
  if (!SHORTCODE_REGEX.test(shortcode)) return { ok: false, error: 'Invalid Instagram shortcode.' };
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
  if (!FACEBOOK_HOSTS.has(host)) return { ok: false, error: 'Only facebook.com and fb.watch URLs are supported.' };
  const path = pre.parsed.pathname;
  const allParams = [...pre.parsed.searchParams.keys()];
  if (host === 'fb.watch' || host === 'www.fb.watch') {
    const m = /^\/([A-Za-z0-9_-]{4,40})(?:\/|$)/.exec(path);
    if (!m?.[1]) return { ok: false, error: 'Invalid fb.watch link.' };
    return { ok: true, data: { platform: 'facebook', original: pre.trimmed, canonicalUrl: `https://fb.watch/${m[1]}/`, shortcode: m[1], kind: 'watch', strippedParams: allParams } };
  }
  if (/^\/watch\/?$/i.test(path)) {
    const vid = pre.parsed.searchParams.get('v') ?? '';
    if (!/^\d{5,32}$/.test(vid)) return { ok: false, error: 'Facebook watch URL requires a numeric video ID (?v=...).' };
    return { ok: true, data: { platform: 'facebook', original: pre.trimmed, canonicalUrl: `https://www.facebook.com/watch/?v=${vid}`, shortcode: vid, kind: 'watch', strippedParams: allParams.filter((k) => k !== 'v') } };
  }
  const rm = /^\/reel\/([A-Za-z0-9_-]{5,40})(?:\/|$)/i.exec(path);
  if (rm?.[1]) return { ok: true, data: { platform: 'facebook', original: pre.trimmed, canonicalUrl: `https://www.facebook.com/reel/${rm[1]}/`, shortcode: rm[1], kind: 'reel', strippedParams: allParams } };
  const vm = /^\/(?:[A-Za-z0-9._-]{1,64}\/)?videos\/(?:[A-Za-z0-9._-]{1,64}\/)?(\d{5,32})(?:\/|$)/i.exec(path);
  if (vm?.[1]) return { ok: true, data: { platform: 'facebook', original: pre.trimmed, canonicalUrl: `https://www.facebook.com/watch/?v=${vm[1]}`, shortcode: vm[1], kind: 'video', strippedParams: allParams } };
  const sm = /^\/share\/(r|v)\/([A-Za-z0-9_-]{4,48})(?:\/|$)/i.exec(path);
  if (sm?.[1] && sm[2] && FB_ID_REGEX.test(sm[2])) return { ok: true, data: { platform: 'facebook', original: pre.trimmed, canonicalUrl: `https://www.facebook.com/share/${sm[1].toLowerCase()}/${sm[2]}/`, shortcode: sm[2], kind: 'share', strippedParams: allParams } };
  return { ok: false, error: 'URL must point to a Facebook Reel, Watch, Video, or Share link.' };
}

export function normalizeXUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  if (!X_HOSTS.has(pre.parsed.hostname.toLowerCase())) return { ok: false, error: 'Only x.com and twitter.com status links are supported.' };
  const match = X_STATUS_REGEX.exec(pre.parsed.pathname);
  if (!match?.[1]) return { ok: false, error: 'X link must point to a post (/username/status/<id>).' };
  return { ok: true, data: { platform: 'x', original: pre.trimmed, canonicalUrl: `https://x.com/i/status/${match[1]}`, shortcode: match[1], kind: 'status', strippedParams: [...pre.parsed.searchParams.keys()] } };
}

export function normalizeLinkedInUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  const host = pre.parsed.hostname.toLowerCase();
  if (!LINKEDIN_HOSTS.has(host)) return { ok: false, error: 'Only linkedin.com and lnkd.in post links are supported.' };
  const path = pre.parsed.pathname;
  const allParams = [...pre.parsed.searchParams.keys()];
  if (host === 'lnkd.in') {
    const sm = LI_SHORT_REGEX.exec(path);
    if (!sm?.[2]) return { ok: false, error: 'Invalid lnkd.in link.' };
    const prefix = sm[1] ? `${sm[1].toLowerCase()}/` : '';
    return { ok: true, data: { platform: 'linkedin', original: pre.trimmed, canonicalUrl: `https://lnkd.in/${prefix}${sm[2]}`, shortcode: sm[2], kind: 'share', strippedParams: allParams } };
  }
  const fm = LI_FEED_REGEX.exec(path);
  if (fm?.[1] && fm[2]) return { ok: true, data: { platform: 'linkedin', original: pre.trimmed, canonicalUrl: `https://www.linkedin.com/feed/update/${fm[1]}/`, shortcode: fm[2], kind: 'post', strippedParams: allParams } };
  const pm = LI_POST_REGEX.exec(path);
  if (pm?.[1]) {
    const slug = pm[1];
    const idTail = /(?:activity|share|ugcPost)-(\d{5,30})/i.exec(slug)?.[1] ?? slug.slice(-24).replace(/[^a-zA-Z0-9_-]/g, '');
    return { ok: true, data: { platform: 'linkedin', original: pre.trimmed, canonicalUrl: `https://www.linkedin.com/posts/${slug}`, shortcode: idTail || slug.slice(0, 24), kind: 'post', strippedParams: allParams } };
  }
  return { ok: false, error: 'LinkedIn link must point to /posts/... or /feed/update/urn:li:...' };
}

export function normalizeBlueskyUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  if (!BLUESKY_HOSTS.has(pre.parsed.hostname.toLowerCase())) return { ok: false, error: 'Only bsky.app post links are supported.' };
  const m = BSKY_POST_REGEX.exec(pre.parsed.pathname);
  if (!m?.[1] || !m[2]) return { ok: false, error: 'Bluesky link must be /profile/<handle>/post/<id>.' };
  return {
    ok: true,
    data: {
      platform: 'bluesky',
      original: pre.trimmed,
      canonicalUrl: `https://bsky.app/profile/${m[1]}/post/${m[2]}`,
      shortcode: m[2],
      owner: m[1],
      kind: 'post',
      strippedParams: [...pre.parsed.searchParams.keys()],
    },
  };
}

export function normalizeRedditUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  const host = pre.parsed.hostname.toLowerCase();
  if (!REDDIT_HOSTS.has(host)) return { ok: false, error: 'Only reddit.com and redd.it post links are supported.' };
  const allParams = [...pre.parsed.searchParams.keys()];
  if (host === 'redd.it') {
    const sm = REDDIT_SHORT_REGEX.exec(pre.parsed.pathname);
    if (!sm?.[1]) return { ok: false, error: 'Invalid redd.it link.' };
    return { ok: true, data: { platform: 'reddit', original: pre.trimmed, canonicalUrl: `https://www.reddit.com/comments/${sm[1]}/`, shortcode: sm[1], kind: 'post', strippedParams: allParams } };
  }
  const m = REDDIT_POST_REGEX.exec(pre.parsed.pathname);
  if (!m?.[1] || !m[2]) return { ok: false, error: 'Reddit link must be /r/<subreddit>/comments/<id>/.' };
  return {
    ok: true,
    data: {
      platform: 'reddit',
      original: pre.trimmed,
      canonicalUrl: `https://www.reddit.com/r/${m[1]}/comments/${m[2]}/`,
      shortcode: m[2],
      owner: m[1],
      kind: 'post',
      strippedParams: allParams,
    },
  };
}

export function normalizePinterestUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  const host = pre.parsed.hostname.toLowerCase();
  if (!PINTEREST_HOSTS.has(host)) return { ok: false, error: 'Only pinterest.com and pin.it links are supported.' };
  const allParams = [...pre.parsed.searchParams.keys()];
  if (host === 'pin.it') {
    const sm = PIN_SHORT_REGEX.exec(pre.parsed.pathname);
    if (!sm?.[1]) return { ok: false, error: 'Invalid pin.it link.' };
    return { ok: true, data: { platform: 'pinterest', original: pre.trimmed, canonicalUrl: `https://pin.it/${sm[1]}`, shortcode: sm[1], kind: 'share', strippedParams: allParams } };
  }
  const m = PIN_REGEX.exec(pre.parsed.pathname);
  if (!m?.[1]) return { ok: false, error: 'Pinterest link must point to /pin/<id>/.' };
  return { ok: true, data: { platform: 'pinterest', original: pre.trimmed, canonicalUrl: `https://www.pinterest.com/pin/${m[1]}/`, shortcode: m[1], kind: 'pin', strippedParams: allParams } };
}

export function normalizeThreadsUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  if (!THREADS_HOSTS.has(pre.parsed.hostname.toLowerCase())) return { ok: false, error: 'Only threads.net and threads.com post links are supported.' };
  const m = THREADS_REGEX.exec(pre.parsed.pathname);
  if (!m?.[2]) return { ok: false, error: 'Threads link must point to /@user/post/<code>.' };
  const userPart = m[1] ? `@${m[1]}/` : '';
  return {
    ok: true,
    data: {
      platform: 'threads',
      original: pre.trimmed,
      canonicalUrl: `https://www.threads.net/${userPart}post/${m[2]}`,
      shortcode: m[2],
      owner: m[1],
      kind: 'post',
      strippedParams: [...pre.parsed.searchParams.keys()],
    },
  };
}

export function normalizeYouTubeUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed || !pre.trimmed) return { ok: false, error: pre.error };
  const host = pre.parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return { ok: false, error: 'Only youtube.com and youtu.be links are supported.' };
  const allParams = [...pre.parsed.searchParams.keys()];
  let id = '';
  let kind: InstagramPostKind = 'video';

  if (host === 'youtu.be') {
    id = pre.parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
  } else if (/^\/shorts\//i.test(pre.parsed.pathname)) {
    id = pre.parsed.pathname.split('/')[2] ?? '';
    kind = 'reel';
  } else if (/^\/embed\//i.test(pre.parsed.pathname)) {
    id = pre.parsed.pathname.split('/')[2] ?? '';
  } else {
    id = pre.parsed.searchParams.get('v') ?? '';
  }

  if (!YT_ID_REGEX.test(id)) {
    return { ok: false, error: 'YouTube URL must contain a valid 11-character video ID.' };
  }

  return {
    ok: true,
    data: {
      platform: 'youtube',
      original: pre.trimmed,
      canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
      shortcode: id,
      kind,
      strippedParams: allParams.filter((k) => k !== 'v'),
    },
  };
}

export function normalizeMediaUrl(raw: string): UrlValidationResult {
  const pre = precheckUrl(raw);
  if (!pre.ok || !pre.parsed) return { ok: false, error: pre.error };
  const host = pre.parsed.hostname.toLowerCase();
  if (INSTAGRAM_HOSTS.has(host)) return normalizeInstagramUrl(raw);
  if (FACEBOOK_HOSTS.has(host)) return normalizeFacebookUrl(raw);
  if (X_HOSTS.has(host)) return normalizeXUrl(raw);
  if (LINKEDIN_HOSTS.has(host)) return normalizeLinkedInUrl(raw);
  if (BLUESKY_HOSTS.has(host)) return normalizeBlueskyUrl(raw);
  if (REDDIT_HOSTS.has(host)) return normalizeRedditUrl(raw);
  if (PINTEREST_HOSTS.has(host)) return normalizePinterestUrl(raw);
  if (THREADS_HOSTS.has(host)) return normalizeThreadsUrl(raw);
  if (YOUTUBE_HOSTS.has(host)) return normalizeYouTubeUrl(raw);
  return { ok: false, error: 'Supported: IG, FB, X, LinkedIn, Bluesky, Reddit, Pinterest, Threads & YouTube (local yt-dlp commands).' };
}

/**
 * Strictly validates that an extracted media URL belongs to an allowlisted platform CDN over HTTPS.
 */
export function isAllowedInstagramCdnUrl(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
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
    host === 'dms.licdn.com' ||
    host === 'cdn.bsky.app' ||
    host === 'video.bsky.app' ||
    host === 'i.redd.it' ||
    host === 'preview.redd.it' ||
    host === 'v.redd.it' ||
    host === 'i.pinimg.com' ||
    host === 'v1.pinimg.com' ||
    host === 'v.pinimg.com' ||
    host === 'i.ytimg.com' ||
    host === 'img.youtube.com'
  );
}

export const isAllowedMediaCdnUrl = isAllowedInstagramCdnUrl;

function checkAllowedHost(raw: string, allowedSet: Set<string>): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    return !isBlockedIpOrHost(host) && allowedSet.has(host);
  } catch {
    return false;
  }
}

export const isAllowedInstagramHostUrl = (raw: string) => checkAllowedHost(raw, INSTAGRAM_HOSTS);
export const isAllowedFacebookHostUrl = (raw: string) => checkAllowedHost(raw, FACEBOOK_HOSTS);
export const isAllowedXHostUrl = (raw: string) => checkAllowedHost(raw, new Set([...X_HOSTS, 'cdn.syndication.twimg.com']));
export const isAllowedLinkedInHostUrl = (raw: string) => checkAllowedHost(raw, LINKEDIN_HOSTS);
export const isAllowedBlueskyHostUrl = (raw: string) => checkAllowedHost(raw, new Set([...BLUESKY_HOSTS, 'public.api.bsky.app']));
export const isAllowedRedditHostUrl = (raw: string) => checkAllowedHost(raw, REDDIT_HOSTS);
export const isAllowedPinterestHostUrl = (raw: string) => checkAllowedHost(raw, PINTEREST_HOSTS);
export const isAllowedThreadsHostUrl = (raw: string) => checkAllowedHost(raw, THREADS_HOSTS);
export const isAllowedYouTubeHostUrl = (raw: string) => checkAllowedHost(raw, YOUTUBE_HOSTS);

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
      /^(www\.|m\.|web\.|mobile\.|old\.|in\.)?(instagram\.com|instagr\.am|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in|bsky\.app|reddit\.com|redd\.it|pinterest\.com|pin\.it|threads\.net|threads\.com|youtube\.com|youtu\.be)\//i.test(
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
