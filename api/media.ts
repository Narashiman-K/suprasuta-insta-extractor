import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSessionSecret } from './_lib/auth.js';
import { verifyMediaToken } from './_lib/mediaToken.js';
import { applyCors, applySecurityHeaders, envInt, getClientIp, mediaLimiter } from './_lib/security.js';
import { isAllowedInstagramCdnUrl } from './_lib/urlSafety.js';

const MAX_MEDIA_BYTES = 50 * 1024 * 1024; // 50 MB hard cap per item
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

const ALLOWED_MEDIA_MIME_PREFIXES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/apng',
  'video/mp4',
  'video/webm',
];

async function safeCdnFetch(startUrl: string): Promise<Response> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isAllowedInstagramCdnUrl(currentUrl)) {
      throw new Error('Blocked CDN redirect.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
          Referer: 'https://www.instagram.com/',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) throw new Error('Invalid redirect response.');
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      return res;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many CDN redirects.');
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  applySecurityHeaders(res);
  const corsOk = applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(corsOk ? 204 : 403).end();
    return;
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const secret = getSessionSecret();
  if (!secret) {
    res.status(503).json({ error: 'Server secret not configured.' });
    return;
  }

  const rawToken = typeof req.query.token === 'string' ? req.query.token : '';
  const payload = verifyMediaToken(rawToken, secret);
  if (!payload) {
    res.status(403).json({ error: 'Invalid or expired media token.' });
    return;
  }

  const ip = getClientIp(req);
  const limit = envInt('RATE_LIMIT_MEDIA_PER_MIN', 60, 10, 300);
  const rl = mediaLimiter.check(`media:${payload.s}:${ip}`, limit, 60_000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    res.status(429).json({ error: 'Media download rate limit reached.' });
    return;
  }

  const isDownload = req.query.dl === '1';

  try {
    const upstream = await safeCdnFetch(payload.u);
    if (!upstream.ok) {
      res.status(upstream.status === 404 ? 404 : 502).json({ error: 'Upstream media unavailable.' });
      return;
    }

    const contentType = (upstream.headers.get('content-type') ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
    const isAllowedMime = ALLOWED_MEDIA_MIME_PREFIXES.some((prefix) => contentType === prefix);
    if (!isAllowedMime) {
      res.status(415).json({ error: 'Blocked unexpected upstream content type.' });
      return;
    }

    const contentLength = Number.parseInt(upstream.headers.get('content-length') ?? '0', 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_BYTES) {
      res.status(413).json({ error: 'Media file exceeds maximum allowed size (50 MB).' });
      return;
    }

    const reader = upstream.body?.getReader();
    if (!reader) {
      res.status(502).json({ error: 'Empty upstream media stream.' });
      return;
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_MEDIA_BYTES) {
          await reader.cancel();
          res.status(413).json({ error: 'Media file exceeds maximum allowed size (50 MB).' });
          return;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const buffer = Buffer.concat(chunks, total);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(buffer.byteLength));
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${payload.f}"`,
    );
    // Allow short private caching in browser for smooth carousel preview
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(200).send(buffer);
  } catch {
    res.status(502).json({ error: 'Failed to fetch media securely from Instagram CDN.' });
  }
}
