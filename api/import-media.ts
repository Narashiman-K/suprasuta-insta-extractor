import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authenticateRequest, getSessionSecret } from './_lib/auth.js';
import { buildMediaFilename, safeExtension, sanitizeSegment, type NamingTemplate } from './_lib/filename.js';
import { signMediaToken } from './_lib/mediaToken.js';
import {
  applyCors,
  applySecurityHeaders,
  envInt,
  extractLimiter,
  getClientIp,
  getJsonBody,
  isCsrfSafe,
} from './_lib/security.js';
import { isAllowedMediaCdnUrl, normalizeMediaUrl, type InstagramPostKind, type MediaPlatform } from './_lib/urlSafety.js';

const VALID_TEMPLATES = new Set<NamingTemplate>([
  'smart_title',
  'smart_user_title',
  'smart_date_title',
  'user_code_index',
  'code_index',
  'date_user_code_index',
]);

const VALID_PLATFORMS = new Set<MediaPlatform>([
  'instagram',
  'facebook',
  'x',
  'linkedin',
  'bluesky',
  'reddit',
  'pinterest',
  'threads',
  'youtube',
]);

interface RawImportItem {
  kind?: unknown;
  url?: unknown;
  ext?: unknown;
}

/**
 * Signed handoff endpoint for the Suprasūtā browser extension -> web app bridge.
 * Receives ONLY already-resolved CDN media URLs (never cookies or session tokens),
 * strictly re-validates every URL against the CDN allowlist, and mints short-lived
 * 15-minute /api/media proxy tokens so preview, ZIP, and MP4->GIF all work seamlessly.
 */
export default function handler(req: VercelRequest, res: VercelResponse): void {
  applySecurityHeaders(res);
  const corsOk = applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(corsOk ? 204 : 403).end();
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if (!isCsrfSafe(req)) {
    res.status(403).json({ error: 'Blocked by CSRF origin policy.' });
    return;
  }

  const session = authenticateRequest(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const secret = getSessionSecret();
  if (!secret) {
    res.status(503).json({ error: 'Server secret not configured.' });
    return;
  }

  const ip = getClientIp(req);
  const limit = envInt('RATE_LIMIT_EXTRACT_PER_MIN', 20, 5, 120);
  const rl = extractLimiter.check(`import:${session.sub}:${ip}`, limit, 60_000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    res.status(429).json({ error: 'Rate limit reached. Please pause briefly.' });
    return;
  }

  const body = getJsonBody(req, 48 * 1024);
  if (!body.ok || !body.data) {
    res.status(400).json({ error: body.error ?? 'Invalid JSON body.' });
    return;
  }

  const rawItems = Array.isArray(body.data.items) ? (body.data.items as RawImportItem[]) : [];
  if (rawItems.length === 0 || rawItems.length > 30) {
    res.status(400).json({ error: 'Provide between 1 and 30 media items.' });
    return;
  }

  const rawTemplate = typeof body.data.namingTemplate === 'string' ? body.data.namingTemplate : 'smart_title';
  const template: NamingTemplate = VALID_TEMPLATES.has(rawTemplate as NamingTemplate)
    ? (rawTemplate as NamingTemplate)
    : 'smart_title';

  const rawUrl = typeof body.data.canonicalUrl === 'string' ? body.data.canonicalUrl : '';
  const normalized = rawUrl ? normalizeMediaUrl(rawUrl) : null;

  const platformRaw = typeof body.data.platform === 'string' ? body.data.platform : '';
  const platform: MediaPlatform =
    normalized?.ok && normalized.data
      ? normalized.data.platform
      : VALID_PLATFORMS.has(platformRaw as MediaPlatform)
        ? (platformRaw as MediaPlatform)
        : 'instagram';

  const postKind: InstagramPostKind = normalized?.ok && normalized.data ? normalized.data.kind : 'reel';
  const canonicalUrl =
    normalized?.ok && normalized.data ? normalized.data.canonicalUrl : 'https://www.instagram.com/';
  const shortcode = sanitizeSegment(
    normalized?.ok && normalized.data
      ? normalized.data.shortcode
      : typeof body.data.shortcode === 'string'
        ? body.data.shortcode
        : 'import',
    'import',
    32,
  );
  const username = sanitizeSegment(
    typeof body.data.username === 'string' ? body.data.username : platform,
    platform,
    32,
  );
  const caption =
    typeof body.data.caption === 'string'
      ? body.data.caption.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 2200)
      : '';

  const validRaw = rawItems
    .map((item) => {
      const kind = item.kind === 'video' ? 'video' : item.kind === 'image' ? 'image' : null;
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      if (!kind || !url || !isAllowedMediaCdnUrl(url)) return null;
      const rawExt = typeof item.ext === 'string' ? item.ext : kind === 'video' ? 'mp4' : 'jpg';
      const ext = safeExtension(rawExt);
      return { kind, url, ext };
    })
    .filter((x): x is { kind: 'image' | 'video'; url: string; ext: string } => x !== null);

  if (validRaw.length === 0) {
    res.status(422).json({
      ok: false,
      error: 'No imported URLs matched the allowed HTTPS CDN list.',
    });
    return;
  }

  const media = validRaw
    .map((item, idx) => {
      const filename = buildMediaFilename({
        username,
        shortcode,
        caption,
        index: idx + 1,
        total: validRaw.length,
        ext: item.ext,
        template,
      });
      const token = signMediaToken(
        { url: item.url, filename, kind: item.kind, user: session.sub },
        secret,
      );
      if (!token) return null;
      return {
        index: idx + 1,
        kind: item.kind,
        ext: item.ext,
        filename,
        previewUrl: `/api/media?token=${encodeURIComponent(token)}&dl=0`,
        downloadUrl: `/api/media?token=${encodeURIComponent(token)}&dl=1`,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  if (media.length === 0) {
    res.status(422).json({ ok: false, error: 'Could not sign media tokens.' });
    return;
  }

  res.status(200).json({
    ok: true,
    status: 'ok',
    platform,
    canonicalUrl,
    shortcode,
    postKind,
    username,
    caption,
    source: 'extension',
    mediaCount: media.length,
    extractedAt: new Date().toISOString(),
    media,
  });
}
