// Client-side Instagram, Facebook, X (Twitter) & LinkedIn URL parser, tracking-param stripper & deduplicator

import type { InstagramPostKind, MediaPlatform, NormalizedUrl } from './types';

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

const LINKEDIN_HOSTS = new Set(['linkedin.com', 'www.linkedin.com', 'lnkd.in']);

const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{5,32}$/;
const IG_PATH_REGEX = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
const FB_ID_REGEX = /^[A-Za-z0-9._-]{4,64}$/;
const X_STATUS_REGEX = /^\/(?:i\/web|[A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/|$)/i;
const LI_POST_REGEX = /^\/posts\/([A-Za-z0-9._%-]{6,120})(?:\/|$)/i;
const LI_FEED_REGEX = /^\/feed\/update\/(urn:li:(?:activity|share|ugcPost):(\d{5,30}))(?:\/|$)/i;
const LI_SHORT_REGEX = /^\/([A-Za-z0-9_-]{4,24})(?:\/|$)/;

export function platformLabel(platform: MediaPlatform | undefined): string {
  switch (platform) {
    case 'facebook':
      return 'Facebook';
    case 'x':
      return 'X';
    case 'linkedin':
      return 'LinkedIn';
    default:
      return 'Instagram';
  }
}

export function platformShort(platform: MediaPlatform | undefined): string {
  switch (platform) {
    case 'facebook':
      return 'FB';
    case 'x':
      return 'X';
    case 'linkedin':
      return 'LI';
    default:
      return 'IG';
  }
}

export function normalizeUrlClient(raw: string): { ok: boolean; data?: NormalizedUrl; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Please paste an Instagram, Facebook, X, or LinkedIn link.' };
  if (trimmed.length > 2048) return { ok: false, error: 'Link is too long.' };

  let candidate = trimmed;
  if (
    /^(www\.|m\.|web\.|mobile\.)?(instagram\.com|instagr\.am|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in)\//i.test(
      candidate,
    )
  ) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only HTTPS links are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Links with embedded credentials are blocked.' };
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    return { ok: false, error: 'Custom ports are blocked.' };
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  const allParams = [...parsed.searchParams.keys()];

  if (INSTAGRAM_HOSTS.has(host)) {
    const match = IG_PATH_REGEX.exec(path);
    if (!match) return { ok: false, error: 'Instagram link must be /p/, /reel/, or /tv/.' };
    const rawKind = (match[1] ?? 'p').toLowerCase();
    const shortcode = match[2] ?? '';
    if (!SHORTCODE_REGEX.test(shortcode)) return { ok: false, error: 'Invalid Instagram shortcode.' };
    const kind: InstagramPostKind = rawKind === 'reel' || rawKind === 'reels' ? 'reel' : rawKind === 'tv' ? 'tv' : 'p';
    return {
      ok: true,
      data: {
        platform: 'instagram',
        original: trimmed,
        canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
        shortcode,
        kind,
        strippedParams: allParams,
      },
    };
  }

  if (FACEBOOK_HOSTS.has(host)) {
    if (host === 'fb.watch' || host === 'www.fb.watch') {
      const m = /^\/([A-Za-z0-9_-]{4,40})(?:\/|$)/.exec(path);
      if (!m?.[1]) return { ok: false, error: 'Invalid fb.watch link.' };
      return {
        ok: true,
        data: {
          platform: 'facebook',
          original: trimmed,
          canonicalUrl: `https://fb.watch/${m[1]}/`,
          shortcode: m[1],
          kind: 'watch',
          strippedParams: allParams,
        },
      };
    }
    if (/^\/watch\/?$/i.test(path)) {
      const vid = parsed.searchParams.get('v') ?? '';
      if (!/^\d{5,32}$/.test(vid)) return { ok: false, error: 'Facebook watch URL needs ?v=<id>.' };
      return {
        ok: true,
        data: {
          platform: 'facebook',
          original: trimmed,
          canonicalUrl: `https://www.facebook.com/watch/?v=${vid}`,
          shortcode: vid,
          kind: 'watch',
          strippedParams: allParams.filter((k) => k !== 'v'),
        },
      };
    }
    const rm = /^\/reel\/([A-Za-z0-9_-]{5,40})(?:\/|$)/i.exec(path);
    if (rm?.[1]) {
      return {
        ok: true,
        data: {
          platform: 'facebook',
          original: trimmed,
          canonicalUrl: `https://www.facebook.com/reel/${rm[1]}/`,
          shortcode: rm[1],
          kind: 'reel',
          strippedParams: allParams,
        },
      };
    }
    const vm = /^\/(?:[A-Za-z0-9._-]{1,64}\/)?videos\/(?:[A-Za-z0-9._-]{1,64}\/)?(\d{5,32})(?:\/|$)/i.exec(path);
    if (vm?.[1]) {
      return {
        ok: true,
        data: {
          platform: 'facebook',
          original: trimmed,
          canonicalUrl: `https://www.facebook.com/watch/?v=${vm[1]}`,
          shortcode: vm[1],
          kind: 'video',
          strippedParams: allParams,
        },
      };
    }
    const sm = /^\/share\/(r|v)\/([A-Za-z0-9_-]{4,48})(?:\/|$)/i.exec(path);
    if (sm?.[1] && sm[2] && FB_ID_REGEX.test(sm[2])) {
      return {
        ok: true,
        data: {
          platform: 'facebook',
          original: trimmed,
          canonicalUrl: `https://www.facebook.com/share/${sm[1].toLowerCase()}/${sm[2]}/`,
          shortcode: sm[2],
          kind: 'share',
          strippedParams: allParams,
        },
      };
    }
    return { ok: false, error: 'Facebook link must be /reel/, /watch/?v=, /videos/, or /share/r|v/.' };
  }

  if (X_HOSTS.has(host)) {
    const m = X_STATUS_REGEX.exec(path);
    if (!m?.[1]) return { ok: false, error: 'X link must be /username/status/<id>.' };
    return {
      ok: true,
      data: {
        platform: 'x',
        original: trimmed,
        canonicalUrl: `https://x.com/i/status/${m[1]}`,
        shortcode: m[1],
        kind: 'status',
        strippedParams: allParams,
      },
    };
  }

  if (LINKEDIN_HOSTS.has(host)) {
    if (host === 'lnkd.in') {
      const sm = LI_SHORT_REGEX.exec(path);
      if (!sm?.[1]) return { ok: false, error: 'Invalid lnkd.in link.' };
      return {
        ok: true,
        data: {
          platform: 'linkedin',
          original: trimmed,
          canonicalUrl: `https://lnkd.in/${sm[1]}`,
          shortcode: sm[1],
          kind: 'share',
          strippedParams: allParams,
        },
      };
    }
    const fm = LI_FEED_REGEX.exec(path);
    if (fm?.[1] && fm[2]) {
      return {
        ok: true,
        data: {
          platform: 'linkedin',
          original: trimmed,
          canonicalUrl: `https://www.linkedin.com/feed/update/${fm[1]}/`,
          shortcode: fm[2],
          kind: 'post',
          strippedParams: allParams,
        },
      };
    }
    const pm = LI_POST_REGEX.exec(path);
    if (pm?.[1]) {
      const slug = pm[1];
      const idTail = /(?:activity|share|ugcPost)-(\d{5,30})/i.exec(slug)?.[1] ?? slug.slice(-24).replace(/[^a-zA-Z0-9_-]/g, '');
      return {
        ok: true,
        data: {
          platform: 'linkedin',
          original: trimmed,
          canonicalUrl: `https://www.linkedin.com/posts/${slug}`,
          shortcode: idTail || slug.slice(0, 24),
          kind: 'post',
          strippedParams: allParams,
        },
      };
    }
    return { ok: false, error: 'LinkedIn link must be /posts/... or /feed/update/urn:li:...' };
  }

  return { ok: false, error: 'Supported platforms: Instagram, Facebook, X (Twitter), and LinkedIn.' };
}

export function parseMultipleUrlsClient(text: string, maxUrls = 100): {
  unique: NormalizedUrl[];
  duplicatesRemoved: number;
  rejected: Array<{ input: string; error: string }>;
} {
  const safe = text.slice(0, 200_000);
  const tokens = safe.split(/[\s,;]+/).filter(Boolean);
  const seen = new Set<string>();
  const unique: NormalizedUrl[] = [];
  const rejected: Array<{ input: string; error: string }> = [];
  let duplicatesRemoved = 0;

  for (const token of tokens) {
    const cleaned = token.replace(/^[("'<>]+|[)"'<>.,;!?]+$/g, '');
    if (!cleaned) continue;
    if (
      !/instagram\.com|instagr\.am|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in/i.test(cleaned) &&
      !/^https?:\/\//i.test(cleaned)
    ) {
      continue;
    }
    const res = normalizeUrlClient(cleaned);
    if (!res.ok || !res.data) {
      rejected.push({ input: cleaned.slice(0, 100), error: res.error ?? 'Invalid link' });
      continue;
    }
    const key = `${res.data.platform}:${res.data.shortcode}`;
    if (seen.has(key)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(key);
    unique.push(res.data);
    if (unique.length >= maxUrls) break;
  }

  return { unique, duplicatesRemoved, rejected };
}
