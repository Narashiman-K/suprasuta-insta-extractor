// Client-side Instagram URL parser, tracking-param stripper & deduplicator (mirrors api/_lib/urlSafety.ts)

import type { InstagramPostKind, NormalizedUrl } from './types';

const INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
  'www.instagr.am',
]);

const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{5,32}$/;
const PATH_REGEX = /^\/(?:[A-Za-z0-9._-]{1,32}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})(?:\/|$)/i;

export function normalizeUrlClient(raw: string): { ok: boolean; data?: NormalizedUrl; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Please paste an Instagram post or reel link.' };
  if (trimmed.length > 2048) return { ok: false, error: 'Link is too long.' };

  let candidate = trimmed;
  if (/^(www\.|m\.)?(instagram\.com|instagr\.am)\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only HTTPS Instagram links are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Links with embedded credentials are blocked.' };
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    return { ok: false, error: 'Custom ports are blocked.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!INSTAGRAM_HOSTS.has(host)) {
    return { ok: false, error: 'Only instagram.com and instagr.am links are supported.' };
  }

  const match = PATH_REGEX.exec(parsed.pathname);
  if (!match) {
    return { ok: false, error: 'Link must be a post (/p/), reel (/reel/), or video (/tv/).' };
  }

  const rawKind = (match[1] ?? 'p').toLowerCase();
  const shortcode = match[2] ?? '';
  if (!SHORTCODE_REGEX.test(shortcode)) {
    return { ok: false, error: 'Invalid shortcode.' };
  }

  const kind: InstagramPostKind = rawKind === 'reel' || rawKind === 'reels' ? 'reel' : rawKind === 'tv' ? 'tv' : 'p';
  return {
    ok: true,
    data: {
      original: trimmed,
      canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
      shortcode,
      kind,
      strippedParams: [...parsed.searchParams.keys()],
    },
  };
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
    if (!/instagram\.com|instagr\.am/i.test(cleaned) && !/^https?:\/\//i.test(cleaned)) {
      continue; // Ignore plain prose when user pastes notes containing links
    }
    const res = normalizeUrlClient(cleaned);
    if (!res.ok || !res.data) {
      rejected.push({ input: cleaned.slice(0, 100), error: res.error ?? 'Invalid link' });
      continue;
    }
    if (seen.has(res.data.shortcode)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(res.data.shortcode);
    unique.push(res.data);
    if (unique.length >= maxUrls) break;
  }

  return { unique, duplicatesRemoved, rejected };
}
