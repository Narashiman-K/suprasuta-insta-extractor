// Short-lived HMAC-signed media proxy tokens — prevents /api/media from acting as an open SSRF proxy.

import { signToken, verifyToken } from './auth.js';
import { safeExtension, sanitizeSegment } from './filename.js';
import { isAllowedInstagramCdnUrl } from './urlSafety.js';

export const MEDIA_TOKEN_TTL_SECONDS = 60 * 15; // 15 minutes

export interface MediaTokenPayload {
  u: string; // Validated Instagram/Meta CDN URL
  f: string; // Sanitized download filename
  m: 'image' | 'video';
  s: string; // Authenticated user email
  exp: number;
}

export function signMediaToken(
  params: { url: string; filename: string; kind: 'image' | 'video'; user: string },
  secret: string,
  ttlSeconds = MEDIA_TOKEN_TTL_SECONDS,
): string | null {
  if (!isAllowedInstagramCdnUrl(params.url)) return null;
  const dot = params.filename.lastIndexOf('.');
  const stem = dot > 0 ? params.filename.slice(0, dot) : params.filename;
  const ext = dot > 0 ? params.filename.slice(dot + 1) : params.kind === 'video' ? 'mp4' : 'jpg';
  const safeFile = `${sanitizeSegment(stem, 'media', 80)}.${safeExtension(ext)}`;

  const payload: MediaTokenPayload = {
    u: params.url,
    f: safeFile,
    m: params.kind,
    s: params.user,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  return signToken(payload, secret);
}

export function verifyMediaToken(token: string, secret: string): MediaTokenPayload | null {
  const payload = verifyToken<MediaTokenPayload>(token, secret);
  if (!payload) return null;
  if (typeof payload.u !== 'string' || !isAllowedInstagramCdnUrl(payload.u)) return null;
  if (payload.m !== 'image' && payload.m !== 'video') return null;

  const dot = (payload.f ?? '').lastIndexOf('.');
  const stem = dot > 0 ? payload.f.slice(0, dot) : payload.f;
  const ext = dot > 0 ? payload.f.slice(dot + 1) : payload.m === 'video' ? 'mp4' : 'jpg';

  return {
    ...payload,
    f: `${sanitizeSegment(stem, 'media', 80)}.${safeExtension(ext)}`,
  };
}
