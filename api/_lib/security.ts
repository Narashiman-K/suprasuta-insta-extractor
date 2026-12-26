// Security middleware helpers: headers, strict CORS, CSRF checks, bounded body parsing, sliding-window rate limiter

import type { VercelRequest, VercelResponse } from '@vercel/node';

export function applySecurityHeaders(res: VercelResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

export function getAllowedOrigins(req: VercelRequest): Set<string> {
  const allowed = new Set<string>();
  const host = typeof req.headers.host === 'string' ? req.headers.host : '';
  const proto = req.headers['x-forwarded-proto'] === 'https' || process.env.VERCEL ? 'https' : 'http';
  if (host) {
    allowed.add(`${proto}://${host}`);
  }
  const extra = process.env.ALLOWED_EXTENSION_ORIGINS ?? '';
  for (const item of extra.split(',')) {
    const trimmed = item.trim();
    if (/^(chrome|moz|edge)-extension:\/\/[a-p0-9-]+$/i.test(trimmed)) {
      allowed.add(trimmed);
    }
  }
  return allowed;
}

export function applyCors(req: VercelRequest, res: VercelResponse): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (!origin) return true;

  const allowed = getAllowedOrigins(req);
  if (allowed.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    return true;
  }
  return false;
}

export function isCsrfSafe(req: VercelRequest): boolean {
  // Requests using Authorization Bearer token (extension) are not vulnerable to cookie CSRF
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  if (authHeader.startsWith('Bearer ')) return true;

  const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : '';
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site' && fetchSite !== 'none') {
    return false;
  }

  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (origin) {
    return getAllowedOrigins(req).has(origin);
  }
  return true;
}

export function getClientIp(req: VercelRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0]?.trim().slice(0, 64) || 'unknown';
  }
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.length > 0) {
    return realIp.trim().slice(0, 64);
  }
  return req.socket?.remoteAddress?.slice(0, 64) || 'unknown';
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxKeys: number;

  constructor(maxKeys = 5000) {
    this.maxKeys = maxKeys;
  }

  check(key: string, limit: number, windowMs: number, now = Date.now()): { allowed: boolean; remaining: number; resetAt: number } {
    const cutoff = now - windowMs;
    const prev = this.hits.get(key) ?? [];
    const active = prev.filter((t) => t > cutoff);

    if (active.length >= limit) {
      this.hits.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        resetAt: (active[0] ?? now) + windowMs,
      };
    }

    active.push(now);
    // Bound map memory so attackers cannot OOM with rotating keys
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey !== undefined) this.hits.delete(oldestKey);
    }
    this.hits.set(key, active);

    return {
      allowed: true,
      remaining: Math.max(0, limit - active.length),
      resetAt: (active[0] ?? now) + windowMs,
    };
  }
}

export const loginLimiter = new RateLimiter();
export const extractLimiter = new RateLimiter();
export const mediaLimiter = new RateLimiter();

export function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function getJsonBody(req: VercelRequest, maxBytes = 64 * 1024): { ok: boolean; data?: Record<string, unknown>; error?: string } {
  const contentLength = Number.parseInt(String(req.headers['content-length'] ?? '0'), 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, error: 'Request payload too large.' };
  }
  const body = req.body;
  if (body === undefined || body === null) return { ok: true, data: {} };
  if (typeof body === 'string') {
    if (body.length > maxBytes) return { ok: false, error: 'Request payload too large.' };
    try {
      const parsed: unknown = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Expected a JSON object.' };
      }
      return { ok: true, data: parsed as Record<string, unknown> };
    } catch {
      return { ok: false, error: 'Invalid JSON body.' };
    }
  }
  if (typeof body === 'object' && !Array.isArray(body)) {
    const approxSize = JSON.stringify(body).length;
    if (approxSize > maxBytes) return { ok: false, error: 'Request payload too large.' };
    return { ok: true, data: body as Record<string, unknown> };
  }
  return { ok: false, error: 'Unsupported request body.' };
}

export function isHttpsRequest(req: VercelRequest): boolean {
  if (req.headers['x-forwarded-proto'] === 'https') return true;
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') return true;
  return false;
}
