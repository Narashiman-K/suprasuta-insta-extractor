// Client-side Instagram & Facebook URL parser, tracking-param stripper & deduplicator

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

const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{5,32}$/;
const IG_PATH_REGEX = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;
const FB_ID_REGEX = /^[A-Za-z0-9._-]{4,64}$/;

export function normalizeUrlClient(raw: string): { ok: boolean; data?: NormalizedUrl; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Please paste an Instagram or Facebook link.' };
  if (trimmed.length > 2048) return { ok: false, error: 'Link is too long.' };

  let candidate = trimmed;
  if (/^(www\.|m\.|web\.)?(instagram\.com|instagr\.am|facebook\.com|fb\.watch)\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only HTTPS Instagram and Facebook links are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Links with embedded credentials are blocked.' };
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    return { ok: false, error: 'Custom ports are blocked.' };
  }

  const host = parsed.hostname.toLowerCase();
  const allParams = [...parsed.searchParams.keys()];

  if (INSTAGRAM_HOSTS.has(host)) {
    const match = IG_PATH_REGEX.exec(parsed.pathname);
    if (!match) {
      return { ok: false, error: 'Instagram link must be a post (/p/), reel (/reel/), or video (/tv/).' };
    }
    const rawKind = (match[1] ?? 'p').toLowerCase();
    const shortcode = match[2] ?? '';
    if (!SHORTCODE_REGEX.test(shortcode)) {
      return { ok: false, error: 'Invalid Instagram shortcode.' };
    }
    const kind: InstagramPostKind = rawKind === 'reel' || rawKind === 'reels' ? 'reel' : rawKind === 'tv' ? 'tv' : 'p';
    return {
      ok: true,
      data: {
        platform: 'instagram' as MediaPlatform,
        original: trimmed,
        canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
        shortcode,
        kind,
        strippedParams: allParams,
      },
    };
  }

  if (FACEBOOK_HOSTS.has(host)) {
    const path = parsed.pathname;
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

    const reelMatch = /^\/reel\/([A-Za-z0-9_-]{5,40})(?:\/|$)/i.exec(path);
    if (reelMatch?.[1]) {
      return {
        ok: true,
        data: {
          platform: 'facebook',
          original: trimmed,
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
          original: trimmed,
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
          original: trimmed,
          canonicalUrl: `https://www.facebook.com/share/${shareMatch[1].toLowerCase()}/${shareMatch[2]}/`,
          shortcode: shareMatch[2],
          kind: 'share',
          strippedParams: allParams,
        },
      };
    }

    return { ok: false, error: 'Facebook link must be a Reel (/reel/), Watch (/watch/?v=), Video (/videos/), or Share link.' };
  }

  return { ok: false, error: 'Only Instagram and Facebook video/post/reel links are supported.' };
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
    if (!/instagram\.com|instagr\.am|facebook\.com|fb\.watch/i.test(cleaned) && !/^https?:\/\//i.test(cleaned)) {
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
