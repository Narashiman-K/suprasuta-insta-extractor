import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authenticateRequest, getSessionSecret } from './_lib/auth.js';
import { extractFacebookPost } from './_lib/facebook.js';
import type { NamingTemplate } from './_lib/filename.js';
import { extractInstagramPost } from './_lib/instagram.js';
import { extractLinkedInPost } from './_lib/linkedin.js';
import { signMediaToken } from './_lib/mediaToken.js';
import { extractBlueskyPost, extractPinterestPost, extractRedditPost, extractThreadsPost } from './_lib/tier1Platforms.js';
import { extractXPost } from './_lib/x.js';
import { extractYouTubeMetadata } from './_lib/youtube.js';
import { normalizeMediaUrl } from './_lib/urlSafety.js';
import {
  applyCors,
  applySecurityHeaders,
  envInt,
  extractLimiter,
  getClientIp,
  getJsonBody,
  isCsrfSafe,
} from './_lib/security.js';

const VALID_TEMPLATES = new Set<NamingTemplate>([
  'smart_title',
  'smart_user_title',
  'smart_date_title',
  'user_code_index',
  'code_index',
  'date_user_code_index',
]);

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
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
  const rl = extractLimiter.check(`extract:${session.sub}:${ip}`, limit, 60_000);
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    res.status(429).json({ error: 'Rate limit reached. Please pause briefly before extracting more links.' });
    return;
  }

  const body = getJsonBody(req, 16 * 1024);
  if (!body.ok || !body.data) {
    res.status(400).json({ error: body.error ?? 'Invalid JSON body.' });
    return;
  }

  const url = typeof body.data.url === 'string' ? body.data.url : '';
  const rawTemplate = typeof body.data.namingTemplate === 'string' ? body.data.namingTemplate : 'smart_title';
  const template: NamingTemplate = VALID_TEMPLATES.has(rawTemplate as NamingTemplate)
    ? (rawTemplate as NamingTemplate)
    : 'smart_title';

  const normalized = normalizeMediaUrl(url);
  if (!normalized.ok || !normalized.data) {
    res.status(400).json({
      ok: false,
      status: 'invalid_url',
      error: normalized.error ?? 'Only Instagram and Facebook post/video/reel URLs are supported.',
    });
    return;
  }

  const platform = normalized.data.platform;
  const result =
    platform === 'facebook'
      ? await extractFacebookPost(normalized.data.canonicalUrl, { template })
      : platform === 'x'
        ? await extractXPost(normalized.data.canonicalUrl, { template })
        : platform === 'linkedin'
          ? await extractLinkedInPost(normalized.data.canonicalUrl, { template })
          : platform === 'bluesky'
            ? await extractBlueskyPost(normalized.data.canonicalUrl, { template })
            : platform === 'reddit'
              ? await extractRedditPost(normalized.data.canonicalUrl, { template })
              : platform === 'pinterest'
                ? await extractPinterestPost(normalized.data.canonicalUrl, { template })
                : platform === 'threads'
                  ? await extractThreadsPost(normalized.data.canonicalUrl, { template })
                  : platform === 'youtube'
                    ? await extractYouTubeMetadata(normalized.data.canonicalUrl, { template })
                    : await extractInstagramPost(normalized.data.canonicalUrl, { template });
  if (result.status !== 'ok') {
    const statusCode =
      result.status === 'invalid_url'
        ? 400
        : result.status === 'rate_limited'
          ? 429
          : result.status === 'not_found'
            ? 404
            : 422;
    res.status(statusCode).json({
      ok: false,
      status: result.status,
      canonicalUrl: result.canonicalUrl,
      shortcode: result.shortcode,
      error: result.message ?? 'Could not extract media from this link.',
    });
    return;
  }

  const media = result.media
    .map((item) => {
      const token = signMediaToken(
        { url: item.url, filename: item.filename, kind: item.kind, user: session.sub },
        secret,
      );
      if (!token) return null;

      const thumbToken = item.thumbnailUrl
        ? signMediaToken(
            {
              url: item.thumbnailUrl,
              filename: item.filename.replace(/\.mp4$/, '_thumb.jpg'),
              kind: 'image',
              user: session.sub,
            },
            secret,
          )
        : null;

      return {
        index: item.index,
        kind: item.kind,
        ext: item.ext,
        width: item.width,
        height: item.height,
        filename: item.filename,
        previewUrl: `/api/media?token=${encodeURIComponent(token)}&dl=0`,
        downloadUrl: `/api/media?token=${encodeURIComponent(token)}&dl=1`,
        thumbnailUrl: thumbToken ? `/api/media?token=${encodeURIComponent(thumbToken)}&dl=0` : undefined,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  if (media.length === 0) {
    res.status(422).json({
      ok: false,
      status: 'unsupported_on_cloud_ip',
      canonicalUrl: result.canonicalUrl,
      shortcode: result.shortcode,
      error: 'Media URLs failed CDN allowlist validation.',
    });
    return;
  }

  res.status(200).json({
    ok: true,
    status: 'ok',
    platform,
    canonicalUrl: result.canonicalUrl,
    shortcode: result.shortcode,
    postKind: result.postKind,
    username: result.username,
    caption: result.caption,
    timestamp: result.timestamp,
    source: result.source,
    mediaCount: media.length,
    extractedAt: new Date().toISOString(),
    media,
  });
}
