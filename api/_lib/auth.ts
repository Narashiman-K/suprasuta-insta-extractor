// Invite-only authentication using scrypt password hashes + HMAC-SHA256 signed HttpOnly cookies
// Zero external database required — configured via SESSION_SECRET & APP_USERS_JSON env vars.

import crypto from 'node:crypto';
import type { VercelRequest } from '@vercel/node';

export const SESSION_COOKIE_NAME = 'suprasuta_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours
export const EXTENSION_TOKEN_TTL_SECONDS = 60 * 60 * 24; // 24 hours

export interface InviteUser {
  email: string;
  name: string;
  hash: string;
}

export interface SessionPayload {
  sub: string;
  name: string;
  scope: 'web' | 'ext';
  iat: number;
  exp: number;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('base64url');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64url');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1] ?? '';
  const expectedB64 = parts[2] ?? '';
  if (!salt || !expectedB64) return false;

  try {
    const expected = Buffer.from(expectedB64, 'base64url');
    const actual = crypto.scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1 });
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function signToken<T extends object>(payload: T, secret: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function verifyToken<T extends { exp?: number }>(token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): T | null {
  if (typeof token !== 'string' || typeof secret !== 'string' || secret.length < 16) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;

  const encodedPayload = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  if (!encodedPayload || !sigB64) return null;

  try {
    const expectedSig = crypto.createHmac('sha256', secret).update(encodedPayload).digest();
    const actualSig = Buffer.from(sigB64, 'base64url');
    if (expectedSig.length !== actualSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

    const decoded = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as T;
    if (!decoded || typeof decoded !== 'object') return null;
    if (typeof decoded.exp === 'number' && decoded.exp < nowSec) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function getSessionSecret(): string | null {
  const secret = process.env.SESSION_SECRET ?? '';
  if (secret.length < 24) return null;
  return secret;
}

export function parseConfiguredUsers(): InviteUser[] {
  const raw = process.env.APP_USERS_JSON ?? '';
  if (!raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((u): u is InviteUser => {
        return (
          Boolean(u) &&
          typeof u === 'object' &&
          typeof (u as InviteUser).email === 'string' &&
          typeof (u as InviteUser).hash === 'string' &&
          (u as InviteUser).hash.startsWith('scrypt$')
        );
      })
      .map((u) => ({
        email: u.email.trim().toLowerCase(),
        name: typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 60) : 'Member',
        hash: u.hash,
      }));
  } catch {
    return [];
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function createSessionCookie(token: string, isSecure: boolean, maxAge = SESSION_TTL_SECONDS): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(isSecure: boolean): string {
  return createSessionCookie('', isSecure, 0);
}

export function authenticateRequest(req: VercelRequest): SessionPayload | null {
  const secret = getSessionSecret();
  if (!secret) return null;

  // Check Bearer token first (browser extension)
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    const payload = verifyToken<SessionPayload>(bearer, secret);
    if (payload && payload.sub && payload.scope === 'ext') return payload;
    return null;
  }

  // Otherwise check HttpOnly session cookie
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const payload = verifyToken<SessionPayload>(rawToken, secret);
  if (payload && payload.sub && payload.scope === 'web') return payload;
  return null;
}
